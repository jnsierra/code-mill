import {
  addSlackChannelRequestSchema,
  addSlackUserRequestSchema,
  createProjectRequestSchema,
  gitAccountProblem,
  updateProjectRequestSchema,
  type Project,
  type ProjectDetailResponse,
  type User,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { idParamsSchema } from './params.js';

const { projects, projectSlackChannels, projectSlackUsers } = schema;

const childParamsSchema = z.object({ id: z.uuid(), childId: z.uuid() });

/** Campos cuyo cambio se anota en auditoría con el valor anterior y el nuevo. */
const TRACKED = [
  'name',
  'repoUrl',
  'defaultBranch',
  'defaultEngine',
  'allowedNetworkHosts',
  'forbiddenBranches',
  'protectedPaths',
  'forbiddenCommitPrefixes',
  'gitAuthorName',
  'gitAuthorEmail',
  'gitAccount',
] as const;

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Proyectos: rutas globales. Cada persona ve solo los suyos (un superadmin, todos) y solo un
 * `superadmin` los crea, edita o desactiva, y cambia sus canales y usuarios de Slack. Los datos
 * de un proyecto (agentes, skills, ejecuciones…) no están aquí: van bajo `/api/p/:projectId`.
 */
export function registerProjectRoutes(app: FastifyInstance, db: Db): void {
  async function loadDetail(id: string): Promise<ProjectDetailResponse> {
    const [project] = await db.select().from(projects).where(eq(projects.id, id));
    if (!project) throw new HttpError(404, 'not_found', 'El proyecto no existe');
    const [slackChannels, slackUsers] = await Promise.all([
      db
        .select()
        .from(projectSlackChannels)
        .where(eq(projectSlackChannels.projectId, id))
        .orderBy(asc(projectSlackChannels.createdAt), asc(projectSlackChannels.id)),
      db
        .select()
        .from(projectSlackUsers)
        .where(eq(projectSlackUsers.projectId, id))
        .orderBy(asc(projectSlackUsers.createdAt), asc(projectSlackUsers.id)),
    ]);
    return { project, slackChannels, slackUsers };
  }

  /** Proyectos que puede ver quien llama: los de su membresía, o todos si es superadmin. */
  function visibleTo(user: User): SQL | undefined {
    if (user.isSuperadmin) return undefined;
    // SQL con alias propio: una subconsulta correlacionada no debe depender de cómo califica
    // Drizzle las columnas (ver routes/skills.ts).
    return sql`exists (select 1 from project_members pm
      where pm.project_id = "projects"."id" and pm.user_id = ${user.id})`;
  }

  app.get('/api/projects', { config: { access: 'lector' } }, async (request) => {
    const rows = await db
      .select({
        project: projects,
        slackChannelCount: sql<number>`(select count(*)::int from project_slack_channels c where c.project_id = "projects"."id")`,
        slackUserCount: sql<number>`(select count(*)::int from project_slack_users u where u.project_id = "projects"."id")`,
      })
      .from(projects)
      .where(visibleTo(requireAuth(request).user))
      .orderBy(asc(projects.name));
    return {
      projects: rows.map(({ project, ...counts }) => ({ ...project, ...counts })),
    };
  });

  app.get('/api/projects/:id', { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    // Quien no es miembro recibe el mismo 404 que con un proyecto que no existe.
    const [visible] = await db
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, id), visibleTo(requireAuth(request).user)));
    if (!visible) throw new HttpError(404, 'not_found', 'El proyecto no existe');
    return loadDetail(id);
  });

  app.post('/api/projects', { config: { access: 'superadmin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const body = createProjectRequestSchema.parse(request.body);

    let project: Project;
    try {
      project = await db.transaction(async (tx) => {
        const [row] = await tx.insert(projects).values(body).returning();
        if (!row) throw new Error('no se pudo crear el proyecto');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: row.id,
          action: 'project.create',
          entityType: 'project',
          entityId: row.id,
          details: { ...body },
        });
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un proyecto con ese nombre');
      }
      throw error;
    }
    return reply.code(201).send({ project });
  });

  app.patch('/api/projects/:id', { config: { access: 'superadmin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const body = updateProjectRequestSchema.parse(request.body);

    try {
      await db.transaction(async (tx) => {
        const [current] = await tx.select().from(projects).where(eq(projects.id, id)).for('update');
        if (!current) throw new HttpError(404, 'not_found', 'El proyecto no existe');
        // La URL y la cuenta pueden llegar por separado: se comprueban con la fila resultante.
        const problem = gitAccountProblem(
          body.repoUrl ?? current.repoUrl,
          body.gitAccount === undefined ? current.gitAccount : body.gitAccount,
        );
        if (problem !== null) throw new HttpError(400, 'invalid_request', problem);

        const changes: Record<string, { from: unknown; to: unknown }> = {};
        for (const field of TRACKED) {
          const next = body[field];
          if (next !== undefined && !sameValue(next, current[field])) {
            changes[field] = { from: current[field], to: next };
          }
        }
        const activeChanges = body.active !== undefined && body.active !== current.active;
        if (Object.keys(changes).length === 0 && !activeChanges) return;

        // Sin las claves ausentes: `undefined` no es "dejar como está" para Drizzle con tipos exactos.
        const set = Object.fromEntries(
          Object.entries(body).filter(([, value]) => value !== undefined),
        ) as Partial<Project>;
        await tx.update(projects).set(set).where(eq(projects.id, id));

        if (Object.keys(changes).length > 0) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: id,
            action: 'project.update',
            entityType: 'project',
            entityId: id,
            details: { name: current.name, changes },
          });
        }
        if (activeChanges) {
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: id,
            action: body.active === true ? 'project.activate' : 'project.deactivate',
            entityType: 'project',
            entityId: id,
            details: { name: current.name },
          });
        }
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un proyecto con ese nombre');
      }
      throw error;
    }
    return loadDetail(id);
  });

  // ---------- Canales de Slack asociados ----------

  app.post(
    '/api/projects/:id/slack-channels',
    { config: { access: 'superadmin' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = addSlackChannelRequestSchema.parse(request.body);

      try {
        await db.transaction(async (tx) => {
          const [project] = await tx.select().from(projects).where(eq(projects.id, id));
          if (!project) throw new HttpError(404, 'not_found', 'El proyecto no existe');
          await tx.insert(projectSlackChannels).values({
            projectId: id,
            slackChannelId: body.slackChannelId,
            name: body.name === undefined || body.name === '' ? null : body.name,
          });
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: id,
            action: 'project.slack_channel_add',
            entityType: 'project',
            entityId: id,
            details: { name: project.name, slackChannelId: body.slackChannelId },
          });
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new HttpError(
            409,
            'conflict',
            'Ese canal ya está asociado a un proyecto; un canal pertenece a uno solo',
          );
        }
        throw error;
      }
      return reply.code(201).send(await loadDetail(id));
    },
  );

  app.delete(
    '/api/projects/:id/slack-channels/:childId',
    { config: { access: 'superadmin' } },
    async (request) => {
      const actor = requireAuth(request).user;
      const { id, childId } = childParamsSchema.parse(request.params);

      await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(projectSlackChannels)
          .where(and(eq(projectSlackChannels.id, childId), eq(projectSlackChannels.projectId, id)))
          .returning();
        if (!removed) throw new HttpError(404, 'not_found', 'Ese canal no está en el proyecto');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: id,
          action: 'project.slack_channel_remove',
          entityType: 'project',
          entityId: id,
          details: { slackChannelId: removed.slackChannelId },
        });
      });
      return loadDetail(id);
    },
  );

  // ---------- Usuarios de Slack permitidos ----------

  app.post(
    '/api/projects/:id/slack-users',
    { config: { access: 'superadmin' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = addSlackUserRequestSchema.parse(request.body);

      try {
        await db.transaction(async (tx) => {
          const [project] = await tx.select().from(projects).where(eq(projects.id, id));
          if (!project) throw new HttpError(404, 'not_found', 'El proyecto no existe');
          await tx.insert(projectSlackUsers).values({
            projectId: id,
            slackUserId: body.slackUserId,
            name: body.name === undefined || body.name === '' ? null : body.name,
          });
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: id,
            action: 'project.slack_user_add',
            entityType: 'project',
            entityId: id,
            details: { name: project.name, slackUserId: body.slackUserId },
          });
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new HttpError(409, 'conflict', 'Ese usuario ya está permitido en el proyecto');
        }
        throw error;
      }
      return reply.code(201).send(await loadDetail(id));
    },
  );

  app.delete(
    '/api/projects/:id/slack-users/:childId',
    { config: { access: 'superadmin' } },
    async (request) => {
      const actor = requireAuth(request).user;
      const { id, childId } = childParamsSchema.parse(request.params);

      await db.transaction(async (tx) => {
        const [removed] = await tx
          .delete(projectSlackUsers)
          .where(and(eq(projectSlackUsers.id, childId), eq(projectSlackUsers.projectId, id)))
          .returning();
        if (!removed) throw new HttpError(404, 'not_found', 'Ese usuario no está en el proyecto');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: id,
          action: 'project.slack_user_remove',
          entityType: 'project',
          entityId: id,
          details: { slackUserId: removed.slackUserId },
        });
      });
      return loadDetail(id);
    },
  );
}
