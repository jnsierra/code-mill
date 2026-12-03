import {
  restoreSkillRequestSchema,
  saveSkillRequestSchema,
  type Skill,
  type SkillDetailResponse,
  type SkillSaveResponse,
  type SkillSummary,
  type User,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { isForeignKeyViolation, isUniqueViolation } from '../pg-errors.js';
import { readSkillArchive, writeSkillArchive, type SkillContent } from '../skills/archive.js';
import {
  describeVersion,
  insertVersion,
  latestVersion,
  loadContent,
  resolveFiles,
  sameContent,
  validateSkillContent,
} from '../skills/service.js';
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

interface SaveOptions {
  /** Skill que se está editando. Sin ella, se busca por el nombre del frontmatter. */
  skillId?: string;
  /** Qué hacer si no se da `skillId` y ya existe una con ese nombre. */
  ifNameExists: 'reject' | 'add-version';
  action: 'skill.create' | 'skill.update' | 'skill.import' | 'skill.restore';
  details?: Record<string, unknown>;
}

/** Skills: cualquier sesión las consulta y exporta; solo `admin` las cambia. */
export function registerSkillRoutes(app: FastifyInstance, db: Db): void {
  /** Único camino por el que nace una versión: crear, editar, importar y restaurar pasan por aquí. */
  async function saveSkill(
    actor: User,
    build: (current: SkillContent | null) => SkillContent,
    options: SaveOptions,
  ): Promise<SkillSaveResponse> {
    try {
      return await db.transaction(async (tx) => {
        let skill: Skill | undefined;

        if (options.skillId !== undefined) {
          [skill] = await tx
            .select()
            .from(skills)
            .where(eq(skills.id, options.skillId))
            .for('update');
          if (!skill) throw new HttpError(404, 'not_found', 'La skill no existe');
        }
        // Para resolver por nombre hace falta leer el frontmatter antes de saber si hay versión previa.
        if (skill === undefined) {
          const { name } = validateSkillContent(build(null));
          [skill] = await tx.select().from(skills).where(eq(skills.name, name)).for('update');
          if (skill && options.ifNameExists === 'reject') {
            throw new HttpError(409, 'conflict', `Ya existe una skill llamada "${name}"`);
          }
        }

        const previousRow = skill ? await latestVersion(tx, skill.id) : undefined;
        const previous = previousRow
          ? await loadContent(tx, previousRow.id, previousRow.skillMd)
          : null;
        const content = build(previous);
        const meta = validateSkillContent(content);

        if (skill && meta.name !== skill.name) {
          throw new HttpError(
            400,
            'invalid_request',
            `El "name" del frontmatter debe seguir siendo "${skill.name}": una skill no se renombra`,
          );
        }
        if (previous && sameContent(previous, content)) {
          throw new HttpError(409, 'conflict', 'No hay cambios respecto a la versión vigente');
        }

        const created = skill === undefined;
        if (skill === undefined) {
          [skill] = await tx
            .insert(skills)
            .values({ name: meta.name, description: meta.description })
            .returning();
          if (!skill) throw new Error('no se pudo crear la skill');
        } else {
          [skill] = await tx
            .update(skills)
            .set({ description: meta.description })
            .where(eq(skills.id, skill.id))
            .returning();
          if (!skill) throw new Error('no se pudo actualizar la skill');
        }

        const version = (previousRow?.version ?? 0) + 1;
        await insertVersion(tx, skill.id, version, content, actor.id);
        await recordAudit(tx, {
          actorUserId: actor.id,
          action: options.action,
          entityType: 'skill',
          entityId: skill.id,
          details: {
            name: skill.name,
            version,
            files: content.files.map((file) => file.path),
            ...options.details,
          },
        });
        return { skill, version, created };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Otra persona guardó esta skill a la vez; recarga');
      }
      throw error;
    }
  }

  async function findVersion(skillId: string, version: number) {
    const [row] = await db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, version)));
    if (!row) throw new HttpError(404, 'not_found', `La skill no tiene la versión ${version}`);
    return row;
  }

  app.get('/api/skills', { config: { access: 'lector' } }, async () => {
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
      .orderBy(asc(skills.name));
    const list: SkillSummary[] = rows.map(({ skill, ...extra }) => ({ ...skill, ...extra }));
    return { skills: list };
  });

  app.get(
    '/api/skills/:id',
    { config: { access: 'lector' } },
    async (request): Promise<SkillDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const [skill] = await db.select().from(skills).where(eq(skills.id, id));
      if (!skill) throw new HttpError(404, 'not_found', 'La skill no existe');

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
    '/api/skills/:id/versions/:version',
    { config: { access: 'lector' } },
    async (request) => {
      const { id, version } = versionParamsSchema.parse(request.params);
      const row = await findVersion(id, version);
      return describeVersion(row, await loadContent(db, row.id, row.skillMd));
    },
  );

  app.get('/api/skills/:id/export', { config: { access: 'lector' } }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = exportQuerySchema.parse(request.query);
    const [skill] = await db.select().from(skills).where(eq(skills.id, id));
    if (!skill) throw new HttpError(404, 'not_found', 'La skill no existe');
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
    '/api/skills',
    { config: { access: 'admin' }, bodyLimit: SKILL_BODY_LIMIT },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const body = saveSkillRequestSchema.parse(request.body);
      const result = await saveSkill(
        actor,
        () => ({ skillMd: body.skillMd, files: resolveFiles(body.files, null) }),
        { ifNameExists: 'reject', action: 'skill.create' },
      );
      return reply.code(201).send(result);
    },
  );

  app.post(
    '/api/skills/:id/versions',
    { config: { access: 'admin' }, bodyLimit: SKILL_BODY_LIMIT },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = saveSkillRequestSchema.parse(request.body);
      const result = await saveSkill(
        actor,
        (current) => ({ skillMd: body.skillMd, files: resolveFiles(body.files, current) }),
        { skillId: id, ifNameExists: 'reject', action: 'skill.update' },
      );
      return reply.code(201).send(result);
    },
  );

  app.post('/api/skills/:id/restore', { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const { version } = restoreSkillRequestSchema.parse(request.body);
    const row = await findVersion(id, version);
    const content = await loadContent(db, row.id, row.skillMd);
    const result = await saveSkill(actor, () => content, {
      skillId: id,
      ifNameExists: 'reject',
      action: 'skill.restore',
      details: { restoredFrom: version },
    });
    return reply.code(201).send(result);
  });

  app.post(
    '/api/skills/import',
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
        ifNameExists: 'add-version',
        action: 'skill.import',
      });
      return reply.code(201).send(result);
    },
  );

  app.delete('/api/skills/:id', { config: { access: 'admin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    try {
      await db.transaction(async (tx) => {
        const last = await latestVersion(tx, id);
        const [removed] = await tx.delete(skills).where(eq(skills.id, id)).returning();
        if (!removed) throw new HttpError(404, 'not_found', 'La skill no existe');
        await recordAudit(tx, {
          actorUserId: actor.id,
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
