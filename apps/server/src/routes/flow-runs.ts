import {
  flowDefinitionSchema,
  flowRunListQuerySchema,
  launchFlowRunRequestSchema,
  type FlowRunDetailResponse,
  type FlowRunStepView,
  type FlowRunSummary,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireAuth } from '../auth/access-control.js';
import { createFlowRun, requestFlowCancel } from '../flows/service.js';
import { HttpError } from '../http-error.js';
import type { DbOrTx } from '../skills/service.js';
import { idParamsSchema } from './params.js';

const {
  agents,
  flowRunEvents,
  flowRunSteps,
  flowRuns,
  flowVersions,
  flows,
  projects,
  runs,
  users,
} = schema;

const summaryColumns = {
  id: flowRuns.id,
  status: flowRuns.status,
  origin: flowRuns.origin,
  instruction: flowRuns.instruction,
  flowId: flowRuns.flowId,
  flowName: flows.name,
  flowVersion: flowVersions.version,
  agentId: flowRuns.agentId,
  agentName: agents.name,
  projectId: flowRuns.projectId,
  projectName: projects.name,
  branchName: flowRuns.branchName,
  requestedByEmail: users.email,
  error: flowRuns.error,
  costUsd: flowRuns.costUsd,
  maxCostUsd: flowRuns.maxCostUsd,
  deadlineAt: flowRuns.deadlineAt,
  createdAt: flowRuns.createdAt,
  finishedAt: flowRuns.finishedAt,
};

async function selectFlowRuns(
  db: DbOrTx,
  where: SQL | undefined,
  limit: number,
): Promise<FlowRunSummary[]> {
  return db
    .select(summaryColumns)
    .from(flowRuns)
    .innerJoin(flows, eq(flows.id, flowRuns.flowId))
    .innerJoin(flowVersions, eq(flowVersions.id, flowRuns.flowVersionId))
    .innerJoin(agents, eq(agents.id, flowRuns.agentId))
    .innerJoin(projects, eq(projects.id, flowRuns.projectId))
    .leftJoin(users, eq(users.id, flowRuns.requestedByUserId))
    .where(where)
    .orderBy(desc(flowRuns.createdAt), desc(flowRuns.id))
    .limit(limit);
}

async function loadFlowRunSummary(db: DbOrTx, id: string): Promise<FlowRunSummary> {
  const [flowRun] = await selectFlowRuns(db, eq(flowRuns.id, id), 1);
  if (!flowRun) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
  return flowRun;
}

/** Ejecuciones de flujo: todos los roles las ven; `operador` las lanza y las cancela. */
export function registerFlowRunRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/flow-runs', { config: { access: 'lector' } }, async (request) => {
    const query = flowRunListQuerySchema.parse(request.query);
    const where = and(
      query.status ? eq(flowRuns.status, query.status) : undefined,
      query.agentId ? eq(flowRuns.agentId, query.agentId) : undefined,
      query.projectId ? eq(flowRuns.projectId, query.projectId) : undefined,
      query.flowId ? eq(flowRuns.flowId, query.flowId) : undefined,
    );
    return { flowRuns: await selectFlowRuns(db, where, query.limit) };
  });

  app.post('/api/flow-runs', { config: { access: 'operador' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const body = launchFlowRunRequestSchema.parse(request.body);
    const flowRun = await createFlowRun(db, { ...body, requestedByUserId: actor.id });
    return reply.code(201).send({ flowRun: await loadFlowRunSummary(db, flowRun.id) });
  });

  app.get(
    '/api/flow-runs/:id',
    { config: { access: 'lector' } },
    async (request): Promise<FlowRunDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const flowRun = await loadFlowRunSummary(db, id);
      const [stored] = await db
        .select({ resolved: flowRuns.resolved, definition: flowVersions.definition })
        .from(flowRuns)
        .innerJoin(flowVersions, eq(flowVersions.id, flowRuns.flowVersionId))
        .where(eq(flowRuns.id, id));
      if (!stored) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
      const definition = flowDefinitionSchema.parse(stored.definition);

      const rows = await db
        .select()
        .from(flowRunSteps)
        .where(eq(flowRunSteps.flowRunId, id))
        .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.id));
      const runIds = rows.flatMap((row) => (row.runId === null ? [] : [row.runId]));
      const stepRuns =
        runIds.length === 0
          ? []
          : await db
              .select({ id: runs.id, status: runs.status, costUsd: runs.costUsd })
              .from(runs)
              .where(inArray(runs.id, runIds));
      const runById = new Map(stepRuns.map((run) => [run.id, run]));
      // Hoy cada paso corre una sola vez; si un día repite, se muestra su última vuelta.
      const rowByKey = new Map(rows.map((row) => [row.stepKey, row]));

      const steps: FlowRunStepView[] = definition.steps.map((step) => {
        const row = rowByKey.get(step.key);
        const run = row?.runId == null ? undefined : runById.get(row.runId);
        const agentName =
          step.type === 'agent' || step.type === 'review' ? step.config.agent : null;
        const resolved =
          agentName !== null && Object.hasOwn(stored.resolved.agents, agentName)
            ? stored.resolved.agents[agentName]
            : undefined;
        return {
          key: step.key,
          name: step.name,
          type: step.type,
          agentName,
          agentVersion: resolved?.version ?? null,
          repoAccess: step.type === 'agent' ? step.config.repoAccess : null,
          status: row?.status ?? null,
          runId: row?.runId ?? null,
          runStatus: run?.status ?? null,
          costUsd: run?.costUsd ?? null,
          input: row?.input ?? null,
          output: row?.output ?? null,
          error: row?.error ?? null,
          waitingUntil: row?.waitingUntil ?? null,
          answeredBySlackUserId: row?.answeredBySlackUserId ?? null,
          startedAt: row?.createdAt ?? null,
          finishedAt: row?.finishedAt ?? null,
        };
      });

      const events = await db
        .select({
          id: flowRunEvents.id,
          type: flowRunEvents.type,
          payload: flowRunEvents.payload,
          createdAt: flowRunEvents.createdAt,
        })
        .from(flowRunEvents)
        .where(eq(flowRunEvents.flowRunId, id))
        .orderBy(asc(flowRunEvents.id))
        .limit(1000);
      return { flowRun, steps, events };
    },
  );

  app.post('/api/flow-runs/:id/cancel', { config: { access: 'operador' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    await requestFlowCancel(db, id, actor.id);
    return { flowRun: await loadFlowRunSummary(db, id) };
  });
}
