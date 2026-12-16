import { readFile } from 'node:fs/promises';
import {
  FLOW_FEEDBACK_MATERIAL_FOLDER,
  FLOW_FEEDBACK_MATERIAL_PREFIX,
  FLOW_TEST_GUIDE_AGENT_NAME,
  FLOW_TEST_GUIDE_ARTIFACT,
  FLOW_TEST_GUIDE_LIMITS,
  PROJECT_API_PREFIX,
  TEST_GUIDE_STEP_ID_PATTERN,
  buildTestGuideInstruction,
  buildTestGuideMaterial,
  isTerminalFlowRunStatus,
  isTerminalRunStatus,
  markTestGuideStepRequestSchema,
  testGuideSchema,
  type FlowFeedbackInputFile,
  type RunStatus,
  type TestGuide,
  type TestGuideResults,
  type TestGuideView,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import { idParamsSchema } from '../routes/params.js';
import { contentTypeFor } from '../routes/runner-protocol.js';
import type { ArtifactStore } from '../runs/artifacts.js';
import { createRun } from '../runs/service.js';
import { loadFeedbackRun, loadSecretValues } from './feedback.js';

const { agents, flowRunTestGuides, flowRuns, runArtifacts, runs, users } = schema;

const markParamsSchema = z.object({
  id: z.uuid(),
  guideId: z.uuid(),
  stepId: z.string().regex(TEST_GUIDE_STEP_ID_PATTERN),
});

/**
 * Guía de pruebas de una corrida: un operador la pide y un agente de solo lectura la redacta
 * leyendo el caso y el branch; la persona marca cada paso. Nadie ejecuta nada desde aquí.
 */
export function registerFlowRunTestGuideRoutes(
  app: FastifyInstance,
  db: Db,
  artifacts: ArtifactStore,
  secretsKey: Buffer,
): void {
  async function readGuide(
    generationRunId: string,
    status: RunStatus,
  ): Promise<{ guide: TestGuide | null; guideProblem: string | null }> {
    const problem = (guideProblem: string) => ({ guide: null, guideProblem });
    if (!isTerminalRunStatus(status)) return { guide: null, guideProblem: null };
    if (status !== 'succeeded') {
      return problem('La ejecución del agente no terminó bien y no dejó guía');
    }
    const [artifact] = await db
      .select()
      .from(runArtifacts)
      .where(
        and(
          eq(runArtifacts.runId, generationRunId),
          eq(runArtifacts.name, FLOW_TEST_GUIDE_ARTIFACT),
        ),
      );
    if (!artifact) return problem(`La ejecución terminó sin dejar ${FLOW_TEST_GUIDE_ARTIFACT}`);
    if (artifact.sizeBytes > FLOW_TEST_GUIDE_LIMITS.maxGuideBytes) {
      return problem(`${FLOW_TEST_GUIDE_ARTIFACT} pesa demasiado para ser una guía`);
    }
    let raw: unknown;
    try {
      raw = JSON.parse((await readFile(artifacts.pathOf(artifact.storageKey))).toString('utf8'));
    } catch {
      return problem(`${FLOW_TEST_GUIDE_ARTIFACT} no es JSON válido`);
    }
    const parsed = testGuideSchema.safeParse(raw);
    if (!parsed.success) {
      const [issue] = parsed.error.issues;
      const where = issue === undefined ? '' : issue.path.join('.');
      return problem(
        `La guía no tiene la forma esperada${where === '' ? '' : ` (campo "${where}")`}`,
      );
    }
    return { guide: parsed.data, guideProblem: null };
  }

  interface Row {
    guide: typeof flowRunTestGuides.$inferSelect;
    createdByEmail: string | null;
    runStatus: RunStatus;
    costUsd: number | null;
  }

  async function buildView(row: Row): Promise<TestGuideView> {
    const { guide } = row;
    const read = await readGuide(guide.generationRunId, row.runStatus);
    // Solo se muestran las marcas de pasos que la guía todavía tiene.
    const known = new Set(read.guide?.pasos.map((step) => step.id));
    const results: TestGuideResults = Object.fromEntries(
      Object.entries(guide.results).filter(([id]) => known.has(id)),
    );
    return {
      id: guide.id,
      flowRunId: guide.flowRunId,
      generationRunId: guide.generationRunId,
      createdByEmail: row.createdByEmail,
      createdAt: guide.createdAt,
      runStatus: row.runStatus,
      costUsd: row.costUsd,
      ...read,
      results,
    };
  }

  const selectRows = () =>
    db
      .select({
        guide: flowRunTestGuides,
        createdByEmail: users.email,
        runStatus: runs.status,
        costUsd: runs.costUsd,
      })
      .from(flowRunTestGuides)
      .innerJoin(runs, eq(runs.id, flowRunTestGuides.generationRunId))
      .leftJoin(users, eq(users.id, flowRunTestGuides.createdByUserId));

  async function requireFlowRun(projectId: string, id: string) {
    const [flowRun] = await db
      .select({ status: flowRuns.status })
      .from(flowRuns)
      .where(inProject(flowRuns, projectId, eq(flowRuns.id, id)));
    if (!flowRun) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
    return flowRun;
  }

  // Pedir la guía: una ejecución normal del agente, de solo lectura, con el material de la corrida
  // como archivos de entrada y el branch de la corrida como repositorio.
  app.post(
    `${PROJECT_API_PREFIX}/flow-runs/:id/test-guide`,
    { config: { access: 'operador' } },
    async (request, reply) => {
      const actor = requireAuth(request).user;
      const { id } = idParamsSchema.parse(request.params);
      const projectId = requireProject(request).id;

      const flowRun = await requireFlowRun(projectId, id);
      if (!isTerminalFlowRunStatus(flowRun.status)) {
        throw new HttpError(409, 'conflict', 'La ejecución del flujo todavía no terminó');
      }
      const [guideAgent] = await db
        .select()
        .from(agents)
        .where(inProject(agents, projectId, eq(agents.name, FLOW_TEST_GUIDE_AGENT_NAME)));
      if (!guideAgent?.active) {
        throw new HttpError(
          409,
          'conflict',
          `Falta el agente "${FLOW_TEST_GUIDE_AGENT_NAME}" en este proyecto o está inactivo: créalo o actívalo en Agentes`,
        );
      }

      const data = await loadFeedbackRun(db, projectId, id);
      if (!data) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
      const secretValues = await loadSecretValues(db, secretsKey, projectId, id);
      const files = buildTestGuideMaterial(data, secretValues);
      const instruction = buildTestGuideInstruction({ run: data, secretValues });

      const saved: string[] = [];
      let guideId: string;
      try {
        guideId = await db.transaction(async (tx) => {
          // Con la corrida bloqueada, dos peticiones a la vez no lanzan dos guías.
          await tx
            .select({ id: flowRuns.id })
            .from(flowRuns)
            .where(eq(flowRuns.id, id))
            .for('update');
          const earlier = await tx
            .select({ status: runs.status })
            .from(flowRunTestGuides)
            .innerJoin(runs, eq(runs.id, flowRunTestGuides.generationRunId))
            .where(eq(flowRunTestGuides.flowRunId, id));
          if (earlier.some((item) => !isTerminalRunStatus(item.status))) {
            throw new HttpError(
              409,
              'conflict',
              'Ya se está armando una guía de esta ejecución: espera a que termine',
            );
          }
          const run = await createRun(tx, {
            agentId: guideAgent.id,
            projectId,
            instruction,
            origin: 'panel',
            requestedByUserId: actor.id,
            repoAccess: 'read',
            // Solo si algún paso lo subió: un branch que no existe en el remoto se clona, en
            // silencio, como el branch base.
            ...(data.branch === null ? {} : { workBranch: data.branch.name }),
            // Y del repo en el que se subió, no del que tenga asignado el agente.
            ...(data.branchRepoId === null ? {} : { repoId: data.branchRepoId }),
          });
          // El material queda como artefacto de la propia ejecución: la ruta de insumos del
          // runner sigue sirviendo solo artefactos de una lista guardada.
          const inputFiles: FlowFeedbackInputFile[] = [];
          for (const file of files) {
            const content = Buffer.from(file.content, 'utf8');
            const storageKey = await artifacts.save(run.id, content);
            saved.push(storageKey);
            const [artifact] = await tx
              .insert(runArtifacts)
              .values({
                runId: run.id,
                name: `${FLOW_FEEDBACK_MATERIAL_PREFIX}${file.name}`,
                sizeBytes: content.length,
                storageKey,
                contentType: contentTypeFor(file.name),
              })
              .returning({ id: runArtifacts.id });
            if (!artifact) throw new Error('no se pudo guardar el material de la guía');
            inputFiles.push({
              artifactId: artifact.id,
              step: FLOW_FEEDBACK_MATERIAL_FOLDER,
              name: file.name,
              sizeBytes: content.length,
            });
          }
          const [row] = await tx
            .insert(flowRunTestGuides)
            .values({
              flowRunId: id,
              generationRunId: run.id,
              inputFiles,
              createdByUserId: actor.id,
            })
            .returning({ id: flowRunTestGuides.id });
          if (!row) throw new Error('no se pudo guardar la guía');
          await recordAudit(tx, {
            actorUserId: actor.id,
            projectId,
            action: 'flow_run_test_guide.create',
            entityType: 'flow_run_test_guide',
            entityId: row.id,
            details: { flowRun: id, generationRun: run.id, files: inputFiles.length },
          });
          return row.id;
        });
      } catch (error) {
        await Promise.all(saved.map((key) => artifacts.remove(key)));
        throw error;
      }
      const [row] = await selectRows().where(eq(flowRunTestGuides.id, guideId));
      if (!row) throw new Error(`la guía ${guideId} quedó incompleta`);
      return reply.code(201).send({ guide: await buildView(row) });
    },
  );

  // Las guías de una corrida, la más reciente primero.
  app.get(
    `${PROJECT_API_PREFIX}/flow-runs/:id/test-guide`,
    { config: { access: 'lector' } },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      await requireFlowRun(requireProject(request).id, id);
      const rows = await selectRows()
        .where(eq(flowRunTestGuides.flowRunId, id))
        .orderBy(desc(flowRunTestGuides.createdAt), asc(flowRunTestGuides.id));
      return { guides: await Promise.all(rows.map(buildView)) };
    },
  );

  // Marcar un paso de la guía (o quitar la marca). Va paso por paso: dos personas marcando pasos
  // distintos no se pisan.
  app.put(
    `${PROJECT_API_PREFIX}/flow-runs/:id/test-guide/:guideId/steps/:stepId`,
    { config: { access: 'operador' } },
    async (request) => {
      const actor = requireAuth(request).user;
      const { id, guideId, stepId } = markParamsSchema.parse(request.params);
      const body = markTestGuideStepRequestSchema.parse(request.body);
      const projectId = requireProject(request).id;
      await requireFlowRun(projectId, id);

      const [found] = await selectRows().where(
        and(eq(flowRunTestGuides.id, guideId), eq(flowRunTestGuides.flowRunId, id)),
      );
      if (!found) throw new HttpError(404, 'not_found', 'La guía no existe');
      const { guide } = await readGuide(found.guide.generationRunId, found.runStatus);
      if (!guide) throw new HttpError(409, 'conflict', 'La guía todavía no está lista');
      if (!guide.pasos.some((step) => step.id === stepId)) {
        throw new HttpError(404, 'not_found', 'El paso no existe en la guía');
      }

      await db.transaction(async (tx) => {
        const [locked] = await tx
          .select({ results: flowRunTestGuides.results })
          .from(flowRunTestGuides)
          .where(eq(flowRunTestGuides.id, guideId))
          .for('update');
        if (!locked) throw new HttpError(404, 'not_found', 'La guía no existe');
        // Se reconstruye el objeto sin el paso: así quitar una marca no borra una clave dinámica.
        const others = Object.entries(locked.results).filter(([id]) => id !== stepId);
        const results: TestGuideResults = Object.fromEntries(
          body.resultado === null
            ? others
            : [...others, [stepId, { resultado: body.resultado, nota: body.nota }]],
        );
        await tx
          .update(flowRunTestGuides)
          .set({ results })
          .where(eq(flowRunTestGuides.id, guideId));
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId,
          action: 'flow_run_test_guide.mark',
          entityType: 'flow_run_test_guide',
          entityId: guideId,
          // Sin la nota: puede llevar datos del caso.
          details: { flowRun: id, step: stepId, resultado: body.resultado },
        });
      });
      const [row] = await selectRows().where(eq(flowRunTestGuides.id, guideId));
      if (!row) throw new Error(`la guía ${guideId} desapareció`);
      return { guide: await buildView(row) };
    },
  );
}
