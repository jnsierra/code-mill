import {
  createUserRequestSchema,
  resetPasswordRequestSchema,
  updateUserRequestSchema,
  type User,
  type UserListResponse,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, eq, ne } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth } from '../auth/access-control.js';
import { hashPassword } from '../auth/passwords.js';
import { publicUserColumns } from '../auth/sessions.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';

const { sessions, users } = schema;

const paramsSchema = z.object({ id: z.uuid() });

/**
 * Rutas de administración de usuarios. Son globales y de `superadmin`; dejan rastro en auditoría
 * sin proyecto. Qué proyectos ve cada persona se decide en los miembros de cada proyecto.
 */
export function registerUserRoutes(app: FastifyInstance, db: Db): void {
  app.get(
    '/api/users',
    { config: { access: 'superadmin' } },
    async (): Promise<UserListResponse> => {
      const rows = await db
        .select(publicUserColumns)
        .from(users)
        .orderBy(asc(users.createdAt), asc(users.id));
      return { users: rows };
    },
  );

  app.post('/api/users', { config: { access: 'superadmin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const body = createUserRequestSchema.parse(request.body);
    const passwordHash = await hashPassword(body.password);

    let created: User | undefined;
    try {
      created = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(users)
          .values({
            email: body.email,
            name: body.name,
            isSuperadmin: body.isSuperadmin,
            passwordHash,
          })
          .returning(publicUserColumns);
        if (!row) throw new Error('no se pudo crear el usuario');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: null,
          action: 'user.create',
          entityType: 'user',
          entityId: row.id,
          details: { email: row.email, name: row.name, isSuperadmin: row.isSuperadmin },
        });
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un usuario con ese correo');
      }
      throw error;
    }
    return reply.code(201).send({ user: created });
  });

  app.patch('/api/users/:id', { config: { access: 'superadmin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = paramsSchema.parse(request.params);
    const body = updateUserRequestSchema.parse(request.body);

    const user = await db.transaction(async (tx) => {
      // Se bloquean primero los superadmin activos y siempre en el mismo orden: así dos
      // cambios simultáneos no pueden dejar el sistema sin ninguno ni bloquearse entre sí.
      const activeAdmins = await tx
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.isSuperadmin, true), eq(users.active, true)))
        .orderBy(asc(users.id))
        .for('update');
      const [target] = await tx
        .select(publicUserColumns)
        .from(users)
        .where(eq(users.id, id))
        .for('update');
      if (!target) throw new HttpError(404, 'not_found', 'El usuario no existe');

      const nextSuperadmin = body.isSuperadmin ?? target.isSuperadmin;
      const nextActive = body.active ?? target.active;
      const roleChanges = nextSuperadmin !== target.isSuperadmin;
      const activeChanges = nextActive !== target.active;
      if (!roleChanges && !activeChanges) return target;

      const isActiveAdmin = target.isSuperadmin && target.active;
      const staysActiveAdmin = nextSuperadmin && nextActive;
      if (isActiveAdmin && !staysActiveAdmin && activeAdmins.length <= 1) {
        throw new HttpError(
          409,
          'last_admin',
          'Es el último superadmin activo: no se puede desactivar ni dejar de serlo',
        );
      }

      const [updated] = await tx
        .update(users)
        .set({ isSuperadmin: nextSuperadmin, active: nextActive })
        .where(eq(users.id, id))
        .returning(publicUserColumns);
      if (!updated) throw new Error('no se pudo actualizar el usuario');

      if (roleChanges) {
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: null,
          action: nextSuperadmin ? 'user.grant_superadmin' : 'user.revoke_superadmin',
          entityType: 'user',
          entityId: id,
          details: { email: target.email },
        });
      }
      if (activeChanges) {
        // Desactivar cierra de inmediato las sesiones abiertas de ese usuario.
        const closed = nextActive
          ? []
          : await tx.delete(sessions).where(eq(sessions.userId, id)).returning({ id: sessions.id });
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: null,
          action: nextActive ? 'user.activate' : 'user.deactivate',
          entityType: 'user',
          entityId: id,
          details: nextActive
            ? { email: target.email }
            : { email: target.email, sessionsClosed: closed.length },
        });
      }
      return updated;
    });

    return { user };
  });

  app.put(
    '/api/users/:id/password',
    { config: { access: 'superadmin' } },
    async (request, reply) => {
      const auth = requireAuth(request);
      const actor = auth.user;
      const { id } = paramsSchema.parse(request.params);
      const body = resetPasswordRequestSchema.parse(request.body);
      const passwordHash = await hashPassword(body.password);

      await db.transaction(async (tx) => {
        const [target] = await tx
          .update(users)
          .set({ passwordHash })
          .where(eq(users.id, id))
          .returning({ id: users.id, email: users.email });
        if (!target) throw new HttpError(404, 'not_found', 'El usuario no existe');

        // Cierra todas sus sesiones; si quien cambia es el mismo superadmin, conserva la actual.
        const own = actor.id === id;
        const closed = await tx
          .delete(sessions)
          .where(
            own
              ? and(eq(sessions.userId, id), ne(sessions.id, auth.sessionId))
              : eq(sessions.userId, id),
          )
          .returning({ id: sessions.id });
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: null,
          action: 'user.reset_password',
          entityType: 'user',
          entityId: id,
          details: { email: target.email, sessionsClosed: closed.length },
        });
      });
      return reply.code(204).send();
    },
  );
}
