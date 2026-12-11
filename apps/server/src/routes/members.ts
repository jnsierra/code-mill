import {
  PROJECT_API_PREFIX,
  auditListQuerySchema,
  putProjectMemberRequestSchema,
  type AuditListResponse,
  type ProjectMemberListResponse,
  type ProjectMemberView,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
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

  // Agrega a una persona al proyecto o le cambia el rol.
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
