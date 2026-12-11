import { readFile } from 'node:fs/promises';
import {
  PROJECT_API_PREFIX,
  SKILL_IMPROVER_AGENT_NAME,
  SKILL_PROPOSAL_ARTIFACT,
  applySkillImprovementRequestSchema,
  buildSkillImprovementInstruction,
  isTerminalRunStatus,
  parseSkillMd,
  proposeSkillImprovementRequestSchema,
  summarizeRunEvents,
  type ImprovementEventLine,
  type SkillImprovementView,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import { idParamsSchema } from '../routes/params.js';
import type { ArtifactStore } from '../runs/artifacts.js';
import { createRun } from '../runs/service.js';
import { createSkillSaver } from './save.js';
import { latestVersion } from './service.js';

const {
  agents,
  runArtifacts,
  runEvents,
  runSkills,
  runs,
  skillImprovements,
  skillVersions,
  skills,
} = schema;

/** Cuántos eventos finales de la ejecución se leen para armar el resumen. */
const EVENTS_READ = 400;
/** Tope de lo que se lee de un artefacto propuesto; mayor que cualquier SKILL.md razonable. */
const MAX_PROPOSAL_BYTES = 1024 * 1024;

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined || value === null ? '' : JSON.stringify(value);
}

/** El texto de un evento para el resumen: lo que hizo el agente, no su contenido completo. */
function eventLine(type: string, payload: Record<string, unknown>): ImprovementEventLine {
  if (type === 'tool_use') return { type, text: `${text(payload.name)} ${text(payload.input)}` };
  if (type === 'error') return { type, text: text(payload.message) };
  return { type, text: text(payload.text) };
}

const P = PROJECT_API_PREFIX;

/**
 * Mejora de skills: operador propone, admin decide (los dos, del proyecto). La IA nunca escribe
 * una versión. Una mejora es del proyecto de la ejecución que analiza.
 */
export function registerSkillImprovementRoutes(
  app: FastifyInstance,
  db: Db,
  artifacts: ArtifactStore,
): void {
  const saveSkill = createSkillSaver(db);

  /** La mejora, si la ejecución que analiza es del proyecto; si no, como si no existiera. */
  async function findImprovement(projectId: string, id: string) {
    const [found] = await db
      .select({ row: skillImprovements })
      .from(skillImprovements)
      .innerJoin(runs, eq(runs.id, skillImprovements.runId))
      .where(inProject(runs, projectId, eq(skillImprovements.id, id)));
    if (!found) throw new HttpError(404, 'not_found', 'La mejora no existe');
    return found.row;
  }

  async function loadView(projectId: string, id: string): Promise<SkillImprovementView> {
    return buildView(projectId, await findImprovement(projectId, id));
  }

  /**
   * La vista de una mejora. La skill y la ejecución del mejorador se leen dentro del proyecto:
   * una mejora no muestra el contenido de una skill ni el artefacto de una ejecución de otro.
   */
  async function buildView(
    projectId: string,
    row: typeof skillImprovements.$inferSelect,
  ): Promise<SkillImprovementView> {
    const [skill] = await db
      .select()
      .from(skills)
      .where(inProject(skills, projectId, eq(skills.id, row.skillId)));
    const [base] = await db
      .select()
      .from(skillVersions)
      .where(
        and(eq(skillVersions.id, row.baseSkillVersionId), eq(skillVersions.skillId, row.skillId)),
      );
    const current = await latestVersion(db, row.skillId);
    const [run] = await db
      .select({ status: runs.status, error: runs.error })
      .from(runs)
      .where(inProject(runs, projectId, eq(runs.id, row.improvementRunId)));
    if (!skill || !base || !current || !run)
      throw new Error(`la mejora ${row.id} quedó incompleta`);

    let proposedSkillMd: string | null = null;
    let proposalProblem: string | null = null;
    if (row.status === 'proposed' && isTerminalRunStatus(run.status)) {
      if (run.status !== 'succeeded') {
        proposalProblem = 'La ejecución del mejorador no terminó bien y no dejó propuesta';
      } else {
        const [artifact] = await db
          .select()
          .from(runArtifacts)
          .where(
            and(
              eq(runArtifacts.runId, row.improvementRunId),
              eq(runArtifacts.name, SKILL_PROPOSAL_ARTIFACT),
            ),
          );
        if (!artifact) {
          proposalProblem = `La ejecución terminó sin dejar ${SKILL_PROPOSAL_ARTIFACT}`;
        } else if (artifact.sizeBytes > MAX_PROPOSAL_BYTES) {
          proposalProblem = `${SKILL_PROPOSAL_ARTIFACT} pesa demasiado para ser una skill`;
        } else {
          const candidate = (await readFile(artifacts.pathOf(artifact.storageKey))).toString(
            'utf8',
          );
          const parsed = parseSkillMd(candidate);
          if (!parsed.ok) proposalProblem = `La propuesta no es una skill válida: ${parsed.error}`;
          else if (parsed.name !== skill.name) {
            proposalProblem = `La propuesta cambia el nombre ("${parsed.name}"): una skill no se renombra`;
          } else proposedSkillMd = candidate;
        }
      }
    }

    return {
      id: row.id,
      runId: row.runId,
      improvementRunId: row.improvementRunId,
      skillId: row.skillId,
      skillName: skill.name,
      baseVersion: base.version,
      currentVersion: current.version,
      feedback: row.feedback,
      status: row.status,
      appliedVersion: row.appliedVersion,
      createdAt: row.createdAt,
      runStatus: run.status,
      proposedSkillMd,
      proposalProblem,
      currentSkillMd: current.skillMd,
    };
  }

  // Proponer: una ejecución normal del agente mejorador, con el proyecto de la ejecución analizada.
  app.post(
    `${P}/runs/:id/skill-improvements`,
    { config: { access: 'operador' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const body = proposeSkillImprovementRequestSchema.parse(request.body);
      const projectId = requireProject(request).id;

      const [analyzed] = await db
        .select()
        .from(runs)
        .where(inProject(runs, projectId, eq(runs.id, id)));
      if (!analyzed) throw new HttpError(404, 'not_found', 'La ejecución no existe');
      if (!isTerminalRunStatus(analyzed.status)) {
        throw new HttpError(409, 'conflict', 'La ejecución todavía no terminó');
      }
      const [used] = await db
        .select({ versionId: skillVersions.id })
        .from(runSkills)
        .innerJoin(skillVersions, eq(skillVersions.id, runSkills.skillVersionId))
        .where(and(eq(runSkills.runId, id), eq(skillVersions.skillId, body.skillId)));
      if (!used) throw new HttpError(404, 'not_found', 'La ejecución no usó esa skill');

      const [improver] = await db
        .select()
        .from(agents)
        .where(inProject(agents, projectId, eq(agents.name, SKILL_IMPROVER_AGENT_NAME)));
      if (!improver?.active) {
        throw new HttpError(
          409,
          'conflict',
          `Falta el agente "${SKILL_IMPROVER_AGENT_NAME}" en este proyecto o está inactivo: créalo o actívalo en Agentes`,
        );
      }
      const [skill] = await db
        .select()
        .from(skills)
        .where(inProject(skills, projectId, eq(skills.id, body.skillId)));
      const current = await latestVersion(db, body.skillId);
      if (!skill || !current) throw new HttpError(404, 'not_found', 'La skill no existe');

      const recent = await db
        .select({ type: runEvents.type, payload: runEvents.payload })
        .from(runEvents)
        .where(eq(runEvents.runId, id))
        .orderBy(desc(runEvents.seq))
        .limit(EVENTS_READ);
      const lines = recent.reverse().map((event) => eventLine(event.type, event.payload));
      const instruction = buildSkillImprovementInstruction({
        skillName: skill.name,
        skillMd: current.skillMd,
        feedback: body.feedback,
        eventsSummary: summarizeRunEvents(lines),
      });

      const improvementId = await db.transaction(async (tx) => {
        const run = await createRun(tx, {
          agentId: improver.id,
          projectId,
          instruction,
          origin: 'panel',
          requestedByUserId: actor.id,
          repoAccess: 'read',
        });
        const [row] = await tx
          .insert(skillImprovements)
          .values({
            runId: id,
            improvementRunId: run.id,
            skillId: skill.id,
            baseSkillVersionId: used.versionId,
            feedback: body.feedback,
            createdByUserId: actor.id,
          })
          .returning({ id: skillImprovements.id });
        if (!row) throw new Error('no se pudo crear la mejora');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId,
          action: 'skill_improvement.propose',
          entityType: 'skill_improvement',
          entityId: row.id,
          details: { skill: skill.name, run: id, improvementRun: run.id },
        });
        return row.id;
      });
      return reply.code(201).send({ improvement: await loadView(projectId, improvementId) });
    },
  );

  app.get(`${P}/runs/:id/skill-improvements`, { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const projectId = requireProject(request).id;
    // La ejecución tiene que ser del proyecto; la de otro, como si no existiera.
    const [run] = await db
      .select({ id: runs.id })
      .from(runs)
      .where(inProject(runs, projectId, eq(runs.id, id)));
    if (!run) throw new HttpError(404, 'not_found', 'La ejecución no existe');
    const rows = await db
      .select({ row: skillImprovements })
      .from(skillImprovements)
      .innerJoin(runs, eq(runs.id, skillImprovements.runId))
      .where(inProject(runs, projectId, eq(skillImprovements.runId, id)))
      .orderBy(asc(skillImprovements.createdAt));
    return { improvements: await Promise.all(rows.map(({ row }) => buildView(projectId, row))) };
  });

  app.get(`${P}/skill-improvements/:id`, { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return { improvement: await loadView(requireProject(request).id, id) };
  });

  app.post(
    `${P}/skill-improvements/:id/apply`,
    { config: { access: 'admin' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const { expectedCurrentVersion } = applySkillImprovementRequestSchema.parse(request.body);
      const projectId = requireProject(request).id;
      const view = await loadView(projectId, id);
      if (view.status !== 'proposed') {
        throw new HttpError(409, 'conflict', `La mejora ya está "${view.status}"`);
      }
      const proposed = view.proposedSkillMd;
      if (proposed === null) {
        throw new HttpError(409, 'conflict', view.proposalProblem ?? 'Todavía no hay propuesta');
      }

      const result = await saveSkill(
        actor,
        // Los adjuntos no los toca la IA: se conservan los de la versión vigente.
        (current) => ({ skillMd: proposed, files: current?.files ?? [] }),
        {
          projectId,
          skillId: view.skillId,
          ifNameExists: 'reject',
          action: 'skill.update',
          details: { source: 'ai', improvementId: id },
          onSaved: async (tx, saved) => {
            // Con la skill bloqueada, `saved.version` es la vigente + 1: si no es la que el admin
            // revisó, alguien la cambió en medio y la revisión ya no vale.
            if (saved.version !== expectedCurrentVersion + 1) {
              throw new HttpError(
                409,
                'conflict',
                `La skill cambió: ya está en la versión ${saved.version - 1} y revisaste la ${expectedCurrentVersion}`,
              );
            }
            const updated = await tx
              .update(skillImprovements)
              .set({ status: 'applied', appliedVersion: saved.version, decidedByUserId: actor.id })
              .where(and(eq(skillImprovements.id, id), eq(skillImprovements.status, 'proposed')))
              .returning({ id: skillImprovements.id });
            if (updated.length === 0) {
              throw new HttpError(409, 'conflict', 'La mejora ya fue decidida');
            }
            await recordAudit(tx, {
              actorUserId: actor.id,
              projectId,
              action: 'skill_improvement.apply',
              entityType: 'skill_improvement',
              entityId: id,
              details: { skill: view.skillName, version: saved.version },
            });
          },
        },
      );
      return reply.code(201).send({ ...result, improvement: await loadView(projectId, id) });
    },
  );

  app.post(
    `${P}/skill-improvements/:id/reject`,
    { config: { access: 'admin' } },
    async (request) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const projectId = requireProject(request).id;
      // Antes de tocar nada: la mejora tiene que ser de este proyecto.
      await findImprovement(projectId, id);
      await db.transaction(async (tx) => {
        const updated = await tx
          .update(skillImprovements)
          .set({ status: 'rejected', decidedByUserId: actor.id })
          .where(and(eq(skillImprovements.id, id), eq(skillImprovements.status, 'proposed')))
          .returning({ id: skillImprovements.id });
        if (updated.length === 0) {
          const [exists] = await tx
            .select({ id: skillImprovements.id })
            .from(skillImprovements)
            .where(eq(skillImprovements.id, id));
          if (!exists) throw new HttpError(404, 'not_found', 'La mejora no existe');
          throw new HttpError(409, 'conflict', 'La mejora ya fue decidida');
        }
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId,
          action: 'skill_improvement.reject',
          entityType: 'skill_improvement',
          entityId: id,
          details: {},
        });
      });
      return { improvement: await loadView(projectId, id) };
    },
  );
}
