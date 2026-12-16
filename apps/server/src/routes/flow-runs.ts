import {
  PROJECT_API_PREFIX,
  fileDeliverySchema,
  flowDefinitionSchema,
  flowRunListQuerySchema,
  launchFlowRunRequestSchema,
  type FlowRunDetailResponse,
  type FlowRunStepFileView,
  type FlowRunStepView,
  type FlowRunSummary,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { createFlowRun, pushedRepos, requestFlowCancel } from '../flows/service.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import type { DbOrTx } from '../skills/service.js';
import { idParamsSchema } from './params.js';

const {
  agentVersions,
  agents,
  flowRunEvents,
  flowRunSteps,
  flowRuns,
  flowVersions,
  flows,
  projects,
  runArtifacts,
  runs,
  users,
} = schema;

/**
 * Título del caso: el campo `titulo` de la salida de algún paso de la corrida (en `desarrollo-jira`
 * lo deja el paso `caso`). SQL escrito a mano porque Drizzle deja sin calificar las columnas de
 * una subconsulta correlacionada.
 */
const caseTitle = sql<string | null>`(
  select s.output ->> 'titulo' from flow_run_steps s
  where s.flow_run_id = ${flowRuns.id} and jsonb_typeof(s.output -> 'titulo') = 'string'
  order by s.created_at, s.id limit 1
)`;

/** Escapa lo que `LIKE` toma como comodín: lo que escribe una persona se busca tal cual. */
function likeContains(text: string): string {
  return `%${text.replace(/[\\%_]/g, '\\$&')}%`;
}

/** La condición de la búsqueda libre de la lista (ver `flowRunListQuerySchema.q`). */
function searchCondition(q: string): SQL | undefined {
  const withoutPrefix = q.replace(/^code-mill\//i, '');
  return or(
    ilike(flowRuns.instruction, likeContains(q)),
    ilike(flowRuns.branchName, likeContains(q)),
    ilike(sql`${flowRuns.id}::text`, `${withoutPrefix.replace(/[\\%_]/g, '\\$&')}%`),
    sql`exists (
      select 1 from flow_run_steps s
      where s.flow_run_id = ${flowRuns.id}
        and jsonb_typeof(s.output -> 'titulo') = 'string'
        and s.output ->> 'titulo' ilike ${likeContains(q)}
    )`,
  );
}

/** Que no exista otra corrida más reciente del mismo pedido en el proyecto. */
const isLatestOfCase = sql`not exists (
  select 1 from flow_runs newer
  where newer.project_id = ${flowRuns.projectId}
    and lower(btrim(newer.instruction)) = lower(btrim(${flowRuns.instruction}))
    and (newer.created_at, newer.id) > (${flowRuns.createdAt}, ${flowRuns.id})
)`;

const summaryColumns = {
  caseTitle,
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

/** La corrida, si es del proyecto; si no, el mismo 404 que si no existiera. */
async function loadFlowRunSummary(
  db: DbOrTx,
  projectId: string,
  id: string,
): Promise<FlowRunSummary> {
  const [flowRun] = await selectFlowRuns(
    db,
    inProject(flowRuns, projectId, eq(flowRuns.id, id)),
    1,
  );
  if (!flowRun) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
  return flowRun;
}

const P = PROJECT_API_PREFIX;

/**
 * Ejecuciones de flujo de un proyecto: todos sus miembros las ven; un `operador` las lanza y las
 * cancela. Pasos, eventos y archivos se leen después de encontrar la corrida en el proyecto.
 */
export function registerFlowRunRoutes(app: FastifyInstance, db: Db): void {
  app.get(`${P}/flow-runs`, { config: { access: 'lector' } }, async (request) => {
    const query = flowRunListQuerySchema.parse(request.query);
    const where = inProject(
      flowRuns,
      requireProject(request).id,
      query.status ? eq(flowRuns.status, query.status) : undefined,
      query.agentId ? eq(flowRuns.agentId, query.agentId) : undefined,
      query.flowId ? eq(flowRuns.flowId, query.flowId) : undefined,
      query.q ? searchCondition(query.q) : undefined,
      query.latestPerCase ? isLatestOfCase : undefined,
    );
    return { flowRuns: await selectFlowRuns(db, where, query.limit) };
  });

  app.post(`${P}/flow-runs`, { config: { access: 'operador' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const body = launchFlowRunRequestSchema.parse(request.body);
    // El agente de cara tiene que ser del proyecto de la ruta; el de otro proyecto no existe.
    const [agent] = await db
      .select({ id: agents.id })
      .from(agents)
      .where(inProject(agents, projectId, eq(agents.id, body.agentId)));
    if (!agent) throw new HttpError(400, 'invalid_request', 'El agente no existe');
    const flowRun = await createFlowRun(db, { ...body, projectId, requestedByUserId: actor.id });
    return reply.code(201).send({ flowRun: await loadFlowRunSummary(db, projectId, flowRun.id) });
  });

  app.get(
    `${P}/flow-runs/:id`,
    { config: { access: 'lector' } },
    async (request): Promise<FlowRunDetailResponse> => {
      const { id } = idParamsSchema.parse(request.params);
      const flowRun = await loadFlowRunSummary(db, requireProject(request).id, id);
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
      // El motor de cada versión de agente que resolvió la ejecución.
      const versionIds = Object.values(stored.resolved.agents).map((item) => item.agentVersionId);
      const engines =
        versionIds.length === 0
          ? []
          : await db
              .select({ id: agentVersions.id, engine: agentVersions.engine })
              .from(agentVersions)
              .where(inArray(agentVersions.id, versionIds));
      const engineByVersion = new Map(engines.map((row) => [row.id, row.engine]));
      // Los archivos que dejó cada ejecución: los artefactos de los pasos.
      const stepFiles =
        runIds.length === 0
          ? []
          : await db
              .select({
                id: runArtifacts.id,
                runId: runArtifacts.runId,
                name: runArtifacts.name,
                contentType: runArtifacts.contentType,
                sizeBytes: runArtifacts.sizeBytes,
              })
              .from(runArtifacts)
              .where(inArray(runArtifacts.runId, runIds))
              .orderBy(asc(runArtifacts.name));
      const filesOf = (runId: string | null): FlowRunStepFileView[] =>
        runId === null ? [] : stepFiles.filter((file) => file.runId === runId);
      const steps: FlowRunStepView[] = definition.steps.map((step) => {
        // Las vueltas del paso, de la primera a la última. La pregunta que abre una Revisión al
        // llegar a su máximo lleva la clave de la Revisión y otro tipo: va aparte.
        const own = rows
          .filter((candidate) => candidate.stepKey === step.key && candidate.type === step.type)
          .sort((left, right) => left.iteration - right.iteration);
        const row = own.at(-1);
        // La de una Grabación del branch, cuando cambió lo nativo, también.
        const question =
          step.type === 'review' || step.type === 'recording'
            ? rows.find(
                (candidate) => candidate.stepKey === step.key && candidate.type === 'question',
              )
            : undefined;
        const rounds = own.map((round) => {
          const run = round.runId === null ? undefined : runById.get(round.runId);
          return {
            iteration: round.iteration,
            status: round.status,
            runId: round.runId,
            runStatus: run?.status ?? null,
            costUsd: run?.costUsd ?? null,
            input: round.input,
            output: round.output,
            error: round.error,
            files: filesOf(round.runId),
            startedAt: round.createdAt,
            finishedAt: round.finishedAt,
          };
        });
        // Una Entrega de archivos no tiene ejecución: sus archivos son los que entrega.
        const delivered = fileDeliverySchema.safeParse(row?.input);
        const files = delivered.success
          ? delivered.data.files.map((file) => ({
              id: file.artifactId,
              runId: file.runId,
              name: file.name,
              contentType: file.contentType,
              sizeBytes: file.sizeBytes,
            }))
          : filesOf(row?.runId ?? null);
        const costs = rounds.flatMap((round) => (round.costUsd === null ? [] : [round.costUsd]));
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
          engine:
            resolved === undefined ? null : (engineByVersion.get(resolved.agentVersionId) ?? null),
          repoAccess:
            step.type === 'agent' ? step.config.repoAccess : step.type === 'review' ? 'read' : null,
          status: row?.status ?? null,
          runId: row?.runId ?? null,
          runStatus: run?.status ?? null,
          costUsd: costs.length === 0 ? null : costs.reduce((sum, cost) => sum + cost, 0),
          input: row?.input ?? null,
          output: row?.output ?? null,
          error: row?.error ?? null,
          waitingUntil: row?.waitingUntil ?? null,
          answeredBySlackUserId: row?.answeredBySlackUserId ?? null,
          answeredBySlackUserName: row?.answeredBySlackUserName ?? null,
          startedAt: own[0]?.createdAt ?? null,
          finishedAt: row?.finishedAt ?? null,
          files,
          rounds,
          maxRounds: step.type === 'review' ? step.config.maxRounds : null,
          reviewQuestion:
            question === undefined
              ? null
              : {
                  status: question.status,
                  input: question.input,
                  output: question.output,
                  error: question.error,
                  waitingUntil: question.waitingUntil,
                  answeredBySlackUserId: question.answeredBySlackUserId,
                  answeredBySlackUserName: question.answeredBySlackUserName,
                  startedAt: question.createdAt,
                  finishedAt: question.finishedAt,
                },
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
      return { flowRun, steps, events, pushedRepos: await pushedRepos(db, id) };
    },
  );

  app.post(`${P}/flow-runs/:id/cancel`, { config: { access: 'operador' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const projectId = requireProject(request).id;
    await loadFlowRunSummary(db, projectId, id); // de otro proyecto: 404, sin tocarla
    await requestFlowCancel(db, id, actor.id);
    return { flowRun: await loadFlowRunSummary(db, projectId, id) };
  });
}
