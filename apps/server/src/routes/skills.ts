import {
  restoreSkillRequestSchema,
  saveSkillRequestSchema,
  type SkillDetailResponse,
  type SkillSummary,
} from '@code-mill/core';
import { PROJECT_API_PREFIX } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import { isForeignKeyViolation } from '../pg-errors.js';
import { readSkillArchive, writeSkillArchive } from '../skills/archive.js';
import { createSkillSaver } from '../skills/save.js';
import { describeVersion, latestVersion, loadContent, resolveFiles } from '../skills/service.js';
import { idParamsSchema } from './params.js';

const { agentVersionSkills, agentVersions, agents, skillVersions, skills, users } = schema;

/** Cuerpo máximo de las rutas que reciben una skill entera (los adjuntos viajan en base64 o zip). */
const SKILL_BODY_LIMIT = 12 * 1024 * 1024;

const versionParamsSchema = z.object({ id: z.uuid(), version: z.coerce.number().int().min(1) });
const exportQuerySchema = z.object({ version: z.coerce.number().int().min(1).optional() });

/*
 * Las subconsultas van en SQL literal con alias propios: dentro de un `select` de una sola tabla
 * Drizzle escribe las columnas sin calificar, y una subconsulta correlacionada las resolvería mal.
 */

/** Condición: la fila de `agent_versions` es la versión vigente de su agente. */
const isCurrentAgentVersion = sql`
  "agent_versions"."version" = (
    select max(v.version) from agent_versions v where v.agent_id = "agent_versions"."agent_id"
  )`;

const P = PROJECT_API_PREFIX;

/** Skills de un proyecto: cualquier miembro las consulta y exporta; solo su `admin` las cambia. */
export function registerSkillRoutes(app: FastifyInstance, db: Db): void {
  const saveSkill = createSkillSaver(db);

  /** La skill, si es del proyecto; si no, el mismo 404 que si no existiera. */
  async function findSkill(projectId: string, id: string) {
    const [skill] = await db
      .select()
      .from(skills)
      .where(inProject(skills, projectId, eq(skills.id, id)));
    if (!skill) throw new HttpError(404, 'not_found', 'La skill no existe');
    return skill;
  }

  /** Versión de una skill que ya se encontró en el proyecto (`findSkill`). */
  async function findVersion(skillId: string, version: number) {
    const [row] = await db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, version)));
    if (!row) throw new HttpError(404, 'not_found', `La skill no tiene la versión ${version}`);
    return row;
  }

  app.get(`${P}/skills`, { config: { access: 'lector' } }, async (request) => {
    const projectId = requireProject(request).id;
    const rows = await db
      .select({
        skill: skills,
        latestVersion: sql<number>`(select coalesce(max(sv.version), 0)::int from skill_versions sv where sv.skill_id = "skills"."id")`,
        agentCount: sql<number>`(
          select count(*)::int from agent_version_skills avs
          join agent_versions av on av.id = avs.agent_version_id
          where avs.skill_id = "skills"."id"
            and av.version = (select max(v.version) from agent_versions v where v.agent_id = av.agent_id))`,
      })
      .from(skills)
      .where(inProject(skills, projectId))
      .orderBy(asc(skills.name));
    const list: SkillSummary[] = rows.map(({ skill, ...extra }) => ({ ...skill, ...extra }));
    return { skills: list };
  });

  app.get(
    `${P}/skills/:id`,
    { config: { access: 'lector' } },
    async (request): Promise<SkillDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const skill = await findSkill(requireProject(request).id, id);

      const versions = await db
        .select({
          id: skillVersions.id,
          version: skillVersions.version,
          createdAt: skillVersions.createdAt,
          skillMd: skillVersions.skillMd,
          createdByEmail: users.email,
          fileCount: sql<number>`(select count(*)::int from skill_files f where f.skill_version_id = "skill_versions"."id")`,
        })
        .from(skillVersions)
        .leftJoin(users, eq(users.id, skillVersions.createdByUserId))
        .where(eq(skillVersions.skillId, id))
        .orderBy(desc(skillVersions.version));
      const [current] = versions;
      if (!current) throw new Error(`la skill ${id} no tiene versiones`);

      const usage = await db
        .select({
          agentId: agents.id,
          agentName: agents.name,
          agentVersion: agentVersions.version,
          pinnedVersion: skillVersions.version,
        })
        .from(agentVersionSkills)
        .innerJoin(agentVersions, eq(agentVersions.id, agentVersionSkills.agentVersionId))
        .innerJoin(agents, eq(agents.id, agentVersions.agentId))
        .leftJoin(skillVersions, eq(skillVersions.id, agentVersionSkills.skillVersionId))
        .where(and(eq(agentVersionSkills.skillId, id), isCurrentAgentVersion))
        .orderBy(asc(agents.name));

      return {
        skill,
        versions: versions.map((row) => ({
          id: row.id,
          version: row.version,
          createdAt: row.createdAt,
          createdByEmail: row.createdByEmail,
          fileCount: row.fileCount,
        })),
        current: describeVersion(current, await loadContent(db, current.id, current.skillMd)),
        agents: usage,
      };
    },
  );

  app.get(
    `${P}/skills/:id/versions/:version`,
    { config: { access: 'lector' } },
    async (request) => {
      const { id, version } = versionParamsSchema.parse(request.params);
      await findSkill(requireProject(request).id, id);
      const row = await findVersion(id, version);
      return describeVersion(row, await loadContent(db, row.id, row.skillMd));
    },
  );

  app.get(`${P}/skills/:id/export`, { config: { access: 'lector' } }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = exportQuerySchema.parse(request.query);
    const skill = await findSkill(requireProject(request).id, id);
    const row =
      query.version === undefined
        ? await latestVersion(db, id)
        : await findVersion(id, query.version);
    if (!row) throw new Error(`la skill ${id} no tiene versiones`);

    const archive = writeSkillArchive(skill.name, await loadContent(db, row.id, row.skillMd));
    return reply
      .header('content-type', 'application/zip')
      .header('content-disposition', `attachment; filename="${skill.name}-v${row.version}.zip"`)
      .send(archive);
  });

  app.post(
    `${P}/skills`,
    { config: { access: 'admin' }, bodyLimit: SKILL_BODY_LIMIT },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const body = saveSkillRequestSchema.parse(request.body);
      const result = await saveSkill(
        actor,
        () => ({ skillMd: body.skillMd, files: resolveFiles(body.files, null) }),
        { projectId: requireProject(request).id, ifNameExists: 'reject', action: 'skill.create' },
      );
      return reply.code(201).send(result);
    },
  );

  app.post(
    `${P}/skills/:id/versions`,
    { config: { access: 'admin' }, bodyLimit: SKILL_BODY_LIMIT },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = saveSkillRequestSchema.parse(request.body);
      const result = await saveSkill(
        actor,
        (current) => ({ skillMd: body.skillMd, files: resolveFiles(body.files, current) }),
        {
          projectId: requireProject(request).id,
          skillId: id,
          ifNameExists: 'reject',
          action: 'skill.update',
        },
      );
      return reply.code(201).send(result);
    },
  );

  app.post(`${P}/skills/:id/restore`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { version } = restoreSkillRequestSchema.parse(request.body);
    const projectId = requireProject(request).id;
    await findSkill(projectId, id);
    const row = await findVersion(id, version);
    const content = await loadContent(db, row.id, row.skillMd);
    const result = await saveSkill(actor, () => content, {
      projectId,
      skillId: id,
      ifNameExists: 'reject',
      action: 'skill.restore',
      details: { restoredFrom: version },
    });
    return reply.code(201).send(result);
  });

  app.post(
    `${P}/skills/import`,
    { config: { access: 'admin' }, bodyLimit: SKILL_BODY_LIMIT },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      if (!Buffer.isBuffer(request.body)) {
        throw new HttpError(
          400,
          'invalid_request',
          'Envía el zip con content-type application/zip',
        );
      }
      const content = readSkillArchive(request.body);
      const result = await saveSkill(actor, () => content, {
        projectId: requireProject(request).id,
        ifNameExists: 'add-version',
        action: 'skill.import',
      });
      return reply.code(201).send(result);
    },
  );

  app.delete(`${P}/skills/:id`, { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const projectId = requireProject(request).id;
    try {
      await db.transaction(async (tx) => {
        const last = await latestVersion(tx, id);
        const [removed] = await tx
          .delete(skills)
          .where(inProject(skills, projectId, eq(skills.id, id)))
          .returning();
        if (!removed) throw new HttpError(404, 'not_found', 'La skill no existe');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId,
          action: 'skill.delete',
          entityType: 'skill',
          entityId: id,
          details: { name: removed.name, versions: last?.version ?? 0 },
        });
      });
    } catch (error) {
      if (isForeignKeyViolation(error)) {
        throw new HttpError(
          409,
          'conflict',
          'No se puede borrar: está asignada a un agente (en alguna de sus versiones) o la usó una ejecución',
        );
      }
      throw error;
    }
    return reply.code(204).send();
  });
}
