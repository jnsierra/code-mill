import {
  PROJECT_API_PREFIX,
  addProjectMemberRequestSchema,
  auditListQuerySchema,
  putProjectMemberRequestSchema,
  type AuditListResponse,
  type ProjectMemberListResponse,
  type ProjectMemberView,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, lt, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import type { DbOrTx } from '../skills/service.js';

const { auditLog, projectMembers, users } = schema;

const P = PROJECT_API_PREFIX;

const memberParamsSchema = z.object({ userId: z.uuid() });

/** Lo que sale de un miembro: su usuario sin `password_hash` y su rol en el proyecto. */
const memberColumns = {
  userId: users.id,
  email: users.email,
  name: users.name,
  active: users.active,
  role: projectMembers.role,
  createdAt: projectMembers.createdAt,
};

async function findMember(
  db: DbOrTx,
  projectId: string,
  userId: string,
): Promise<ProjectMemberView | undefined> {
  const [row] = await db
    .select(memberColumns)
    .from(projectMembers)
    .innerJoin(users, eq(users.id, projectMembers.userId))
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
  return row;
}

/**
 * Miembros y auditoría de un proyecto, los dos de su `admin`.
 *
 * Un superadmin entra a todos los proyectos sin ser miembro, pero no cuenta como admin del
 * proyecto a la hora de proteger al último: cada proyecto conserva al menos un miembro `admin`.
 */
export function registerMemberRoutes(app: FastifyInstance, db: Db): void {
  app.get(
    `${P}/members`,
    { config: { access: 'admin' } },
    async (request): Promise<ProjectMemberListResponse> => {
      const members = await db
        .select(memberColumns)
        .from(projectMembers)
        .innerJoin(users, eq(users.id, projectMembers.userId))
        .where(eq(projectMembers.projectId, requireProject(request).id))
        .orderBy(asc(users.email));
      return { members };
    },
  );

  /**
   * Bloquea los miembros `admin` del proyecto, siempre en el mismo orden, y falla si `userId` es
   * el único: así dos cambios simultáneos no dejan el proyecto sin admin.
   */
  async function assertNotLastAdmin(tx: DbOrTx, projectId: string, userId: string): Promise<void> {
    const admins = await tx
      .select({ userId: projectMembers.userId })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.role, 'admin')))
      .orderBy(asc(projectMembers.userId))
      .for('update');
    if (admins.length === 1 && admins[0]?.userId === userId) {
      throw new HttpError(
        409,
        'last_admin',
        'Es el último admin del proyecto: nombra a otro antes de quitarlo o cambiarle el rol',
      );
    }
  }

  /**
   * Agrega a alguien por su correo exacto. Es la puerta de un admin de proyecto, que no ve la
   * lista global de usuarios (`GET /api/users` es de superadmin): no hay búsqueda ni
   * autocompletado, solo "esta dirección, con este rol".
   *
   * Si nadie tiene ese correo responde 404 y lo dice. No se disimula con una respuesta uniforme
   * porque no serviría: quien agrega ve después en la lista de miembros si la persona entró. Lo
   * que un admin de proyecto puede averiguar es si **una** dirección concreta tiene cuenta, una
   * por petición y con el alta auditada; nunca el directorio. No crea usuarios: eso es de un
   * superadmin.
   *
   * A quien ya es miembro no le cambia el rol (409): cambiarlo es el `PUT` de abajo, que protege
   * al último admin.
   */
  app.post(`${P}/members`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const { email, role } = addProjectMemberRequestSchema.parse(request.body);

    const userId = await db.transaction(async (tx) => {
      // Igual que al iniciar sesión: el correo no distingue mayúsculas.
      const [user] = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(sql`lower(${users.email}) = ${email.toLowerCase()}`)
        .orderBy(asc(users.createdAt))
        .limit(1);
      if (!user) {
        throw new HttpError(
          404,
          'not_found',
          'No hay ninguna cuenta con ese correo. Pídele a un superadmin que la cree en Usuarios',
        );
      }
      const inserted = await tx
        .insert(projectMembers)
        .values({ projectId, userId: user.id, role })
        .onConflictDoNothing({ target: [projectMembers.projectId, projectMembers.userId] })
        .returning({ userId: projectMembers.userId });
      if (inserted.length === 0) {
        throw new HttpError(409, 'conflict', 'Esa persona ya es miembro del proyecto');
      }
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId,
        action: 'member.add',
        entityType: 'user',
        entityId: user.id,
        details: { email: user.email, role },
      });
      return user.id;
    });
    const member = await findMember(db, projectId, userId);
    if (!member) throw new Error('el miembro no quedó guardado');
    return reply.code(201).send({ member });
  });

  // Agrega a una persona al proyecto (por su id) o le cambia el rol.
  app.put(`${P}/members/:userId`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const { userId } = memberParamsSchema.parse(request.params);
    const { role } = putProjectMemberRequestSchema.parse(request.body);

    await db.transaction(async (tx) => {
      const [user] = await tx
        .select({ id: users.id, email: users.email })
        .from(users)
        .where(eq(users.id, userId));
      if (!user) throw new HttpError(404, 'not_found', 'El usuario no existe');
      const current = await findMember(tx, projectId, userId);
      if (current?.role === role) return;
      if (current?.role === 'admin') await assertNotLastAdmin(tx, projectId, userId);

      await tx
        .insert(projectMembers)
        .values({ projectId, userId, role })
        .onConflictDoUpdate({
          target: [projectMembers.projectId, projectMembers.userId],
          set: { role },
        });
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId,
        action: current ? 'member.change_role' : 'member.add',
        entityType: 'user',
        entityId: userId,
        details: current
          ? { email: user.email, from: current.role, to: role }
          : { email: user.email, role },
      });
    });
    const member = await findMember(db, projectId, userId);
    if (!member) throw new Error('el miembro no quedó guardado');
    return { member };
  });

  app.delete(`${P}/members/:userId`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const { userId } = memberParamsSchema.parse(request.params);

    await db.transaction(async (tx) => {
      const current = await findMember(tx, projectId, userId);
      if (!current) throw new HttpError(404, 'not_found', 'Esa persona no es miembro del proyecto');
      if (current.role === 'admin') await assertNotLastAdmin(tx, projectId, userId);
      await tx
        .delete(projectMembers)
        .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, userId)));
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId,
        action: 'member.remove',
        entityType: 'user',
        entityId: userId,
        details: { email: current.email, role: current.role },
      });
    });
    return reply.code(204).send();
  });

  // Auditoría del proyecto, de la más nueva a la más vieja. Las acciones globales (usuarios,
  // runners, ajustes, sesiones) no tienen proyecto y no salen aquí.
  app.get(
    `${P}/audit`,
    { config: { access: 'admin' } },
    async (request): Promise<AuditListResponse> => {
      const query = auditListQuerySchema.parse(request.query);
      const entries = await db
        .select()
        .from(auditLog)
        .where(
          inProject(
            auditLog,
            requireProject(request).id,
            query.before === undefined ? undefined : lt(auditLog.id, query.before),
          ),
        )
        .orderBy(desc(auditLog.id))
        .limit(query.limit);
      return { entries };
    },
  );
}
