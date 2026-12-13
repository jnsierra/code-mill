import {
  MAX_PROJECT_REPOS,
  createProjectRepoRequestSchema,
  createProjectRequestSchema,
  gitAccountProblem,
  updateProjectRepoRequestSchema,
  updateProjectRequestSchema,
  type Project,
  type ProjectDetailResponse,
  type ProjectRepo,
  type User,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { bootstrapProject } from '../projects/bootstrap.js';
import { listProjectRepos } from '../projects/repos.js';
import { idParamsSchema } from './params.js';

const { projects, projectRepos, projectSlackChannels, projectSlackUsers } = schema;

/** Campos del proyecto cuyo cambio se anota en auditoría con el valor anterior y el nuevo. */
const TRACKED = [
  'name',
  'defaultEngine',
  'allowedNetworkHosts',
  'gitAuthorName',
  'gitAuthorEmail',
  'engineProfile',
] as const;

/** Lo mismo, de un repo del proyecto. Son nombres, URL y listas: nada de esto es un secreto. */
const TRACKED_REPO = [
  'name',
  'kind',
  'repoUrl',
  'defaultBranch',
  'forbiddenBranches',
  'protectedPaths',
  'forbiddenCommitPrefixes',
  'gitAccount',
  'active',
] as const;

const repoParamsSchema = z.object({ id: z.uuid(), repoId: z.uuid() });

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** El proyecto con sus canales de Slack asociados y sus usuarios de Slack permitidos. */
export async function loadProjectDetail(db: Db, id: string): Promise<ProjectDetailResponse> {
  const [project] = await db.select().from(projects).where(eq(projects.id, id));
  if (!project) throw new HttpError(404, 'not_found', 'El proyecto no existe');
  const [repos, slackChannels, slackUsers] = await Promise.all([
    listProjectRepos(db, id),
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
  return { project, repos, slackChannels, slackUsers };
}

export interface ProjectRouteOptions {
  /**
   * Carpeta de los datos iniciales. Con ella, un proyecto nuevo nace con sus agentes de sistema
   * (`bootstrapProject`); sin ella (pruebas, o un servidor sin `SEEDS_DIR`) nace vacío.
   */
  seedsDir?: string | undefined;
}

/**
 * Proyectos: rutas globales. Cada persona ve solo los suyos (un superadmin, todos) y solo un
 * `superadmin` los crea, edita o desactiva. Los datos de un proyecto (agentes, skills,
 * ejecuciones…) no están aquí: van bajo `/api/p/:projectId`, y también sus canales y usuarios de
 * Slack (`routes/project-slack.ts`), que administra el `admin` del proyecto.
 */
export function registerProjectRoutes(
  app: FastifyInstance,
  db: Db,
  options: ProjectRouteOptions = {},
): void {
  const loadDetail = (id: string) => loadProjectDetail(db, id);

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
        repoCount: sql<number>`(select count(*)::int from project_repos r where r.project_id = "projects"."id")`,
        defaultRepo: sql<{
          name: string;
          repoUrl: string;
          defaultBranch: string;
        } | null>`(select json_build_object('name', r.name, 'repoUrl', r.repo_url, 'defaultBranch', r.default_branch) from project_repos r where r.project_id = "projects"."id" and r.is_default)`,
      })
      .from(projects)
      .where(visibleTo(requireAuth(request).user))
      .orderBy(asc(projects.name));
    return {
      projects: rows.map(({ project, ...extra }) => ({ ...project, ...extra })),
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
    // Lo que es del repo principal va a su fila; el resto, a la del proyecto.
    const {
      repoName,
      repoUrl,
      defaultBranch,
      forbiddenBranches,
      protectedPaths,
      forbiddenCommitPrefixes,
      gitAccount,
      ...projectValues
    } = body;

    let project: Project;
    try {
      project = await db.transaction(async (tx) => {
        const [row] = await tx.insert(projects).values(projectValues).returning();
        if (!row) throw new Error('no se pudo crear el proyecto');
        await tx.insert(projectRepos).values({
          projectId: row.id,
          name: repoName,
          kind: 'work',
          repoUrl,
          defaultBranch,
          forbiddenBranches,
          protectedPaths,
          forbiddenCommitPrefixes,
          gitAccount,
          isDefault: true,
        });
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: row.id,
          action: 'project.create',
          entityType: 'project',
          entityId: row.id,
          details: { ...body },
        });
        // En la misma transacción: el proyecto nace usable (mejorador y analista) o no nace.
        if (options.seedsDir !== undefined) {
          await bootstrapProject(tx, row.id, { seedsDir: options.seedsDir, actor });
        }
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
          // Un proyecto que estuvo inactivo pudo perderse el alta de los agentes de sistema (el
          // arranque solo atiende a los activos): al reactivarlo recibe los que le falten.
          if (body.active === true && options.seedsDir !== undefined) {
            await bootstrapProject(tx, id, { seedsDir: options.seedsDir, actor });
          }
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

  // ---------- Repos del proyecto ----------
  // Son datos del proyecto en sí (acaban como argumentos de `git` en el runner): de superadmin,
  // como el resto. Quien es miembro los ve en el detalle del proyecto.

  app.post(
    '/api/projects/:id/repos',
    { config: { access: 'superadmin' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = createProjectRepoRequestSchema.parse(request.body);

      let repo: ProjectRepo;
      try {
        repo = await db.transaction(async (tx) => {
          // Con el proyecto bloqueado, el tope no se pasa con dos altas a la vez.
          const [project] = await tx
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.id, id))
            .for('update');
          if (!project) throw new HttpError(404, 'not_found', 'El proyecto no existe');
          const existing = await tx
            .select({ id: projectRepos.id })
            .from(projectRepos)
            .where(eq(projectRepos.projectId, id));
          if (existing.length >= MAX_PROJECT_REPOS) {
            throw new HttpError(
              409,
              'conflict',
              `Un proyecto admite ${MAX_PROJECT_REPOS} repos como mucho`,
            );
          }
          const [row] = await tx
            .insert(projectRepos)
            .values({ ...body, projectId: id })
            .returning();
          if (!row) throw new Error('no se pudo crear el repo');
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: id,
            action: 'project_repo.create',
            entityType: 'project_repo',
            entityId: row.id,
            details: { ...body },
          });
          return row;
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new HttpError(409, 'conflict', 'El proyecto ya tiene un repo con ese nombre');
        }
        throw error;
      }
      return reply.code(201).send({ repo });
    },
  );

  app.patch(
    '/api/projects/:id/repos/:repoId',
    { config: { access: 'superadmin' } },
    async (request) => {
      const actor = requireAuth(request).user;
      const { id, repoId } = repoParamsSchema.parse(request.params);
      const body = updateProjectRepoRequestSchema.parse(request.body);

      try {
        return await db.transaction(async (tx) => {
          // Con el proyecto bloqueado, dos cambios de repo principal a la vez van uno tras otro.
          await tx
            .select({ id: projects.id })
            .from(projects)
            .where(eq(projects.id, id))
            .for('update');
          // El repo se busca dentro del proyecto de la ruta: el de otro proyecto no existe.
          const [current] = await tx
            .select()
            .from(projectRepos)
            .where(and(eq(projectRepos.projectId, id), eq(projectRepos.id, repoId)))
            .for('update');
          if (!current) throw new HttpError(404, 'not_found', 'El repo no existe');

          const next = {
            kind: body.kind ?? current.kind,
            active: body.active ?? current.active,
            isDefault: body.isDefault ?? current.isDefault,
          };
          // La URL y la cuenta pueden llegar por separado: se comprueban con la fila resultante.
          const problem = gitAccountProblem(
            body.repoUrl ?? current.repoUrl,
            body.gitAccount === undefined ? current.gitAccount : body.gitAccount,
          );
          if (problem !== null) throw new HttpError(400, 'invalid_request', problem);
          if (next.isDefault && (next.kind !== 'work' || !next.active)) {
            throw new HttpError(
              409,
              'conflict',
              'El repo principal es de trabajo y está activo: elige antes otro como principal',
            );
          }

          const changes: Record<string, { from: unknown; to: unknown }> = {};
          for (const field of TRACKED_REPO) {
            const value = body[field];
            if (value !== undefined && !sameValue(value, current[field])) {
              changes[field] = { from: current[field], to: value };
            }
          }
          const becomesDefault = body.isDefault === true && !current.isDefault;
          if (Object.keys(changes).length === 0 && !becomesDefault) return { repo: current };

          if (becomesDefault) {
            // Primero se suelta el anterior: el índice único admite un solo principal.
            await tx
              .update(projectRepos)
              .set({ isDefault: false })
              .where(and(eq(projectRepos.projectId, id), projectRepos.isDefault));
          }
          // Sin las claves ausentes: `undefined` no es "dejar como está" para Drizzle.
          const set = Object.fromEntries(
            Object.entries(body).filter(([, value]) => value !== undefined),
          ) as Partial<ProjectRepo>;
          const [repo] = await tx
            .update(projectRepos)
            .set(set)
            .where(eq(projectRepos.id, repoId))
            .returning();
          if (!repo) throw new Error('no se pudo guardar el repo');

          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId: id,
            action: 'project_repo.update',
            entityType: 'project_repo',
            entityId: repoId,
            details: {
              name: current.name,
              changes,
              ...(becomesDefault ? { becomesDefault: true } : {}),
            },
          });
          return { repo };
        });
      } catch (error) {
        if (isUniqueViolation(error)) {
          throw new HttpError(409, 'conflict', 'El proyecto ya tiene un repo con ese nombre');
        }
        throw error;
      }
    },
  );
}
