import { randomUUID } from 'node:crypto';
import {
  ACTIVE_FLOW_RUN_STATUSES,
  BUNDLE_ARTIFACT_NAME,
  FILE_DELIVERY_TIMEOUT_SECONDS,
  FLOW_LIMITS,
  NATIVE_BUILD_ANSWERS,
  NATIVE_BUILD_QUESTION_TIMEOUT_SECONDS,
  OVERSIZED_ARTIFACT_EVENT_KEY,
  REVIEW_QUESTION_ANSWERS,
  REVIEW_QUESTION_TIMEOUT_SECONDS,
  assertFlowRunTransition,
  buildFlowDeliveryText,
  buildFlowQuestionText,
  buildFlowStepInstruction,
  conditionStepOutputSchema,
  escapeSlackText,
  fileDeliverySchema,
  flowDefinitionSchema,
  formatFileSize,
  flowExecutionProblems,
  flowReachability,
  isTerminalFlowRunStatus,
  isTerminalRunStatus,
  oversizedArtifactSchema,
  questionStepInputSchema,
  questionStepOutputSchema,
  recordingStepInputSchema,
  recordingStepOutputSchema,
  recordingTestNameProblem,
  reviewStepOutputSchema,
  selectFlowStepInputs,
  shortIdOf,
  workBranchName,
  workBranchProblem,
  type ConditionStepOutput,
  type DeliveryFile,
  type FileDelivery,
  type FlowDefinition,
  type FlowOutputValue,
  type FlowRun,
  type FlowRunResolved,
  type FlowRunStatus,
  type FlowStep,
  type FlowStepInputData,
  type FlowStepInputs,
  type FlowStepStatus,
  type QuestionOption,
  type QuestionStepInput,
  type QuestionStepOutput,
  type RecordingStepInput,
  type RepoAccess,
  type RunOrigin,
  type RunStatus,
  FLOW_QUESTION_MAX_CHARS,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import { latestAgentVersion, resolveAgentSkills } from '../agents/service.js';
import { recordAudit } from '../audit.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { findProjectRepoByName, loadDefaultRepo } from '../projects/repos.js';
import {
  createRecordingRun,
  createRun,
  requestCancel,
  type Transactional,
} from '../runs/service.js';
import type { DbOrTx } from '../skills/service.js';
import { checkFlowDefinition, latestFlowVersion, summarizeFlowProblems } from './definitions.js';

/*
 * Estados de una ejecución de flujo y el motor que la hace avanzar. Todo cambio de
 * `flow_runs.status` y de `flow_run_steps` pasa por aquí, igual que los de una ejecución pasan
 * por `runs/service.ts`.
 *
 * El motor no guarda nada en memoria: cada pasada lee la definición y las filas de los pasos, y
 * decide de nuevo. Por eso sobrevive a un reinicio de `app`. Quien avanza un flujo tiene
 * bloqueada su fila (`FOR UPDATE`), así que dos pasadas no avanzan el mismo flujo a la vez; ese
 * mismo bloqueo es el candado de escritura: bajo él se comprueba que no haya otro paso que
 * escribe en marcha antes de arrancar uno.
 */

const {
  agents,
  flowRunEvents,
  flowRunSteps,
  flowRuns,
  flowVersions,
  flows,
  projectRepos,
  projects,
  runArtifacts,
  runEvents,
  runs,
} = schema;

type FlowRunRow = typeof flowRuns.$inferSelect;
type StepRow = typeof flowRunSteps.$inferSelect;
/** Una transacción: consultas y puntos de guardado. */
type Tx = DbOrTx & Transactional;

/** Tope de vueltas de una pasada. Cada vuelta cierra o arranca algo, así que sobra. */
const MAX_PASSES = FLOW_LIMITS.maxSteps * 3 + 10;

async function addEvent(
  tx: DbOrTx,
  flowRunId: string,
  /** `warning`: un aviso que no cambia ningún estado, solo queda en la bitácora. */
  type: 'status' | 'step' | 'warning',
  payload: Record<string, unknown>,
): Promise<void> {
  await tx.insert(flowRunEvents).values({ flowRunId, type, payload });
}

/** Cambia el estado del flujo validando la transición y lo deja en la bitácora. */
async function transitionFlow(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  to: FlowRunStatus,
  detail: { error?: string | null; reason?: string } = {},
): Promise<FlowRunRow> {
  assertFlowRunTransition(flowRun.status, to);
  const [row] = await tx
    .update(flowRuns)
    .set({
      status: to,
      ...(detail.error === undefined ? {} : { error: detail.error }),
      ...(isTerminalFlowRunStatus(to) ? { finishedAt: new Date() } : {}),
    })
    .where(eq(flowRuns.id, flowRun.id))
    .returning();
  if (!row) throw new Error(`la ejecución de flujo ${flowRun.id} ya no existe`);
  await addEvent(tx, flowRun.id, 'status', {
    status: to,
    from: flowRun.status,
    ...(detail.reason === undefined ? {} : { reason: detail.reason }),
    ...(detail.error == null ? {} : { error: detail.error }),
  });
  return row;
}

async function closeStep(
  tx: DbOrTx,
  row: StepRow,
  status: Exclude<FlowStepStatus, 'running'>,
  result: { output?: Record<string, unknown> | null; error?: string | null } = {},
  detail: Record<string, unknown> = {},
): Promise<void> {
  const error = status === 'succeeded' ? null : (result.error ?? null);
  await tx
    .update(flowRunSteps)
    .set({ status, output: result.output ?? null, error, finishedAt: new Date() })
    .where(eq(flowRunSteps.id, row.id));
  await addEvent(tx, row.flowRunId, 'step', {
    step: row.stepKey,
    status,
    ...roundOf(row),
    ...(row.runId === null ? {} : { runId: row.runId }),
    ...(error === null ? {} : { error }),
    ...detail,
  });
}

/** La vuelta, para la bitácora. La primera no se nombra: casi ningún paso da más de una. */
const roundOf = (row: Pick<StepRow, 'iteration'>): { iteration?: number } =>
  row.iteration > 1 ? { iteration: row.iteration } : {};

/**
 * Cierra una Pregunta solo si sigue abierta. La actualización es condicional: quien llega
 * primero (una respuesta, el vencimiento o una cancelación) la cierra, y los demás no cuentan.
 */
async function closeQuestion(
  tx: DbOrTx,
  row: StepRow,
  status: Exclude<FlowStepStatus, 'running'>,
  result: { output?: QuestionStepOutput; error?: string; answeredBy?: string } = {},
  detail: Record<string, unknown> = {},
): Promise<StepRow | null> {
  const error = status === 'succeeded' ? null : (result.error ?? null);
  const [closed] = await tx
    .update(flowRunSteps)
    .set({
      status,
      output: result.output ?? null,
      error,
      answeredBySlackUserId: result.answeredBy ?? null,
      answeredBySlackUserName: null,
      finishedAt: new Date(),
    })
    .where(and(eq(flowRunSteps.id, row.id), eq(flowRunSteps.status, 'running')))
    .returning();
  if (!closed) return null;
  await addEvent(tx, row.flowRunId, 'step', {
    step: row.stepKey,
    status,
    ...(error === null ? {} : { error }),
    ...detail,
  });
  return closed;
}

// ---------- Crear ----------

export interface NewFlowRun {
  /** Agente de cara: se lanza el flujo que tiene asignado. */
  agentId: string;
  projectId: string;
  instruction: string;
  origin: RunOrigin;
  requestedByUserId: string | null;
  /** Hilo de Slack donde se pidió. Obligatorio con `origin: 'slack'`. */
  slack?: { channelId: string; threadTs: string; userId: string };
}

/**
 * Crea la ejecución del flujo asignado a un agente y arranca su primer paso. Vuelve a validar la
 * definición contra los agentes de hoy (los pasos los citan por nombre), y deja registradas la
 * versión del flujo, la de cada agente y la de cada skill: lo que se edite después no cambia lo
 * que esta ejecución va a usar. También fija el branch del requerimiento.
 */
export async function createFlowRun(db: Db, input: NewFlowRun, now = new Date()): Promise<FlowRun> {
  try {
    return await insertFlowRun(db, input, now);
  } catch (error) {
    // El índice único de la base garantiza un solo flujo activo por hilo y por agente de cara.
    if (input.slack !== undefined && isUniqueViolation(error)) {
      throw new HttpError(409, 'conflict', 'Este agente ya tiene un flujo en curso en este hilo');
    }
    throw error;
  }
}

async function insertFlowRun(db: Db, input: NewFlowRun, now: Date): Promise<FlowRun> {
  return db.transaction(async (tx) => {
    // El agente de cara tiene que ser del proyecto de la corrida. La base no lo impide (la clave
    // compuesta se quitó para respetar las corridas viejas), así que se exige aquí para toda
    // corrida nueva, venga del panel, de la API o de Slack. Uno de otro proyecto no existe.
    const [agent] = await tx
      .select()
      .from(agents)
      .where(and(eq(agents.projectId, input.projectId), eq(agents.id, input.agentId)));
    if (!agent) {
      throw new HttpError(400, 'invalid_request', 'El agente no existe en este proyecto');
    }
    if (!agent.active) {
      throw new HttpError(409, 'conflict', `El agente ${agent.name} está inactivo`);
    }
    if (agent.flowId === null) {
      throw new HttpError(
        400,
        'invalid_request',
        `El agente ${agent.name} no tiene un flujo asignado`,
      );
    }
    // El flujo asignado, también en el proyecto (lo garantiza además `agents_project_flow_fk`).
    const [flow] = await tx
      .select()
      .from(flows)
      .where(and(eq(flows.projectId, agent.projectId), eq(flows.id, agent.flowId)));
    if (!flow) throw new Error(`el agente ${agent.id} apunta a un flujo que no existe`);
    if (!flow.active) throw new HttpError(409, 'conflict', `El flujo ${flow.name} está inactivo`);
    const [project] = await tx.select().from(projects).where(eq(projects.id, input.projectId));
    if (!project) throw new HttpError(400, 'invalid_request', 'El proyecto no existe');
    if (!project.active) {
      throw new HttpError(409, 'conflict', `El proyecto ${project.name} está inactivo`);
    }

    const version = await latestFlowVersion(tx, flow.id);
    if (!version) throw new Error(`el flujo ${flow.id} no tiene versiones`);
    const checked = await checkFlowDefinition(tx, flow.projectId, version.definition);
    const problems =
      checked.definition === null
        ? checked.problems
        : [...checked.problems, ...flowExecutionProblems(checked.definition)];
    if (checked.definition === null || problems.length > 0) {
      throw new HttpError(
        409,
        'conflict',
        `El flujo ${flow.name} (v${version.version}) no se puede ejecutar. ${summarizeFlowProblems(problems)}`,
      );
    }
    const definition = checked.definition;

    // Regla 4: la versión de cada agente y de cada skill queda resuelta aquí.
    const resolved: FlowRunResolved = { agents: {} };
    for (const step of definition.steps) {
      if (step.type !== 'agent' && step.type !== 'review') continue;
      if (Object.hasOwn(resolved.agents, step.config.agent)) continue;
      // Los pasos citan agentes por nombre, y un nombre se repite entre proyectos: se resuelven
      // en el proyecto del flujo, el mismo contra el que se acaba de validar la definición.
      const [stepAgent] = await tx
        .select()
        .from(agents)
        .where(and(eq(agents.projectId, flow.projectId), eq(agents.name, step.config.agent)));
      const agentVersion = stepAgent ? await latestAgentVersion(tx, stepAgent.id) : undefined;
      if (!stepAgent || !agentVersion) {
        throw new Error(`el agente ${step.config.agent} pasó la validación y no existe`);
      }
      const skills = await resolveAgentSkills(tx, agentVersion.id);
      resolved.agents[step.config.agent] = {
        agentId: stepAgent.id,
        agentVersionId: agentVersion.id,
        version: agentVersion.version,
        skills: skills.map((skill) => ({
          skillId: skill.skillId,
          name: skill.name,
          skillVersionId: skill.skillVersionId,
          version: skill.version,
        })),
      };
    }

    // El id se genera aquí porque el branch del requerimiento sale de él.
    const id = randomUUID();
    const branchName = workBranchName(shortIdOf(id));
    const repo = await loadDefaultRepo(tx, project.id);
    if (!repo) throw new Error(`el proyecto ${project.id} no tiene repo principal`);
    const branchProblem = workBranchProblem(branchName, repo);
    if (branchProblem !== null) {
      throw new HttpError(400, 'invalid_request', `Branch de trabajo inválido: ${branchProblem}`);
    }
    const seconds = definition.maxDurationSeconds ?? FLOW_LIMITS.defaultDurationSeconds;

    const [flowRun] = await tx
      .insert(flowRuns)
      .values({
        id,
        flowId: flow.id,
        flowVersionId: version.id,
        agentId: agent.id,
        projectId: project.id,
        origin: input.origin,
        instruction: input.instruction,
        requestedByUserId: input.requestedByUserId,
        branchName,
        resolved,
        maxCostUsd: definition.maxCostUsd ?? null,
        deadlineAt: new Date(now.getTime() + seconds * 1000),
        ...(input.slack === undefined
          ? {}
          : {
              slackChannelId: input.slack.channelId,
              slackThreadTs: input.slack.threadTs,
              slackUserId: input.slack.userId,
            }),
      })
      .returning();
    if (!flowRun) throw new Error('no se pudo crear la ejecución del flujo');
    await addEvent(tx, id, 'status', { status: flowRun.status });
    await recordAudit(tx, {
      actorUserId: input.requestedByUserId,
      projectId: flowRun.projectId,
      action: 'flow_run.create',
      entityType: 'flow_run',
      entityId: id,
      details: {
        flow: flow.name,
        flowVersion: version.version,
        agent: agent.name,
        project: project.name,
        origin: input.origin,
        branch: branchName,
        agents: Object.fromEntries(
          Object.entries(resolved.agents).map(([name, entry]) => [name, entry.version]),
        ),
        ...(input.slack === undefined
          ? {}
          : { slackChannel: input.slack.channelId, slackUser: input.slack.userId }),
      },
    });
    return advance(tx, flowRun, now, input.requestedByUserId);
  });
}

// ---------- Cancelar ----------

/**
 * Pide cancelar. Cancela las ejecuciones activas de sus pasos con `requestCancel`; el flujo queda
 * en `cancelling` hasta que todas terminen (y sus sandboxes estén eliminados) y entonces pasa a
 * `cancelled`. Si no había ninguna en manos de un runner, se cancela en el acto.
 */
export async function requestFlowCancel(
  db: Db,
  flowRunId: string,
  actorUserId: string | null,
  now = new Date(),
  /** Quien lo pidió en el hilo, si la orden vino de Slack. */
  slackUserId?: string,
): Promise<FlowRun> {
  return db.transaction(async (tx) => {
    const [found] = await tx
      .select()
      .from(flowRuns)
      .where(eq(flowRuns.id, flowRunId))
      .for('update');
    if (!found) throw new HttpError(404, 'not_found', 'La ejecución del flujo no existe');
    if (isTerminalFlowRunStatus(found.status)) {
      throw new HttpError(409, 'conflict', 'La ejecución del flujo ya terminó');
    }
    let flowRun = found;
    if (flowRun.status !== 'cancelling') {
      flowRun = await transitionFlow(tx, flowRun, 'cancelling', {
        reason: slackUserId === undefined ? 'cancelada por un usuario' : 'cancelada desde Slack',
      });
      await recordAudit(tx, {
        actorUserId,
        projectId: flowRun.projectId,
        action: 'flow_run.cancel',
        entityType: 'flow_run',
        entityId: flowRun.id,
        details: {
          from: found.status,
          ...(slackUserId === undefined ? {} : { slackUser: slackUserId }),
        },
      });
    }
    return advance(tx, flowRun, now, actorUserId);
  });
}

// ---------- Responder una pregunta ----------

export interface QuestionAnswer {
  /** La fila del paso Pregunta. */
  stepId: string;
  /** Valor de la opción elegida. Solo se compara con las opciones de la pregunta. */
  value: string;
  /** Usuario de Slack que respondió. Que esté permitido en el proyecto lo comprueba quien llama. */
  slackUserId: string;
  /** Su nombre visible, si Slack lo dio. `null`: el panel muestra el identificador. */
  slackUserName?: string | null;
  via: 'button' | 'text';
}

export interface AcceptedAnswer {
  step: FlowRunStepRow;
  option: QuestionOption;
}

export type FlowRunStepRow = StepRow;

/**
 * Acepta la respuesta a una Pregunta abierta, o devuelve `null` si ya no se puede: la pregunta
 * se respondió, venció o se cerró, el flujo ya no la espera, o el valor no es una de sus
 * opciones. Regla 7: la actualización es condicional sobre el paso, así que de dos respuestas
 * casi simultáneas solo cuenta la primera. La respuesta queda en la bitácora del flujo (regla 8)
 * y como salida del paso.
 */
export async function answerFlowQuestion(
  db: Db,
  answer: QuestionAnswer,
  now = new Date(),
): Promise<AcceptedAnswer | null> {
  const accepted = await db.transaction(async (tx) => {
    const [found] = await tx.select().from(flowRunSteps).where(eq(flowRunSteps.id, answer.stepId));
    if (found?.type !== 'question') return null;
    const input = questionStepInputSchema.safeParse(found.input);
    const option = input.success
      ? input.data.options.find((candidate) => candidate.value === answer.value)
      : undefined;
    if (option === undefined) return null;
    const output: QuestionStepOutput = { respuesta: option.value, via: answer.via };
    const [step] = await tx
      .update(flowRunSteps)
      .set({
        status: 'succeeded',
        output,
        error: null,
        answeredBySlackUserId: answer.slackUserId,
        answeredBySlackUserName: answer.slackUserName ?? null,
        finishedAt: new Date(),
      })
      .where(
        and(
          eq(flowRunSteps.id, found.id),
          eq(flowRunSteps.status, 'running'),
          gt(flowRunSteps.waitingUntil, now),
          // Un flujo que se está cancelando o ya cerró no espera respuestas.
          sql`exists (select 1 from flow_runs fr where fr.id = "flow_run_steps"."flow_run_id" and fr.status in ('running', 'waiting_answer'))`,
        ),
      )
      .returning();
    if (!step) return null;
    await addEvent(tx, step.flowRunId, 'step', {
      step: step.stepKey,
      status: 'succeeded',
      answer: option.value,
      label: option.label,
      via: answer.via,
      slackUser: answer.slackUserId,
      ...((answer.slackUserName ?? null) === null ? {} : { slackUserName: answer.slackUserName }),
    });
    return { step, option };
  });
  if (accepted !== null) {
    try {
      // Para que el flujo siga sin esperar al sondeo.
      await advanceFlowRun(db, accepted.step.flowRunId, now);
    } catch {
      // La respuesta ya quedó guardada: el sondeo del motor reintenta y deja el error en el log.
    }
  }
  return accepted;
}

// ---------- El motor ----------

const usd = (value: number): string => `US$ ${value.toFixed(2)}`;

const STEP_STATUS_OF_RUN: Partial<Record<RunStatus, Exclude<FlowStepStatus, 'running'>>> = {
  succeeded: 'succeeded',
  failed: 'failed',
  cancelled: 'cancelled',
  timed_out: 'timed_out',
};

async function loadDefinition(tx: DbOrTx, flowRun: FlowRunRow): Promise<FlowDefinition> {
  const [version] = await tx
    .select({ definition: flowVersions.definition })
    .from(flowVersions)
    .where(eq(flowVersions.id, flowRun.flowVersionId));
  if (!version) throw new Error(`la ejecución de flujo ${flowRun.id} no tiene su versión`);
  return flowDefinitionSchema.parse(version.definition);
}

/** El costo del flujo es la suma de lo que informaron las ejecuciones de sus pasos. */
async function refreshCost(tx: DbOrTx, flowRun: FlowRunRow): Promise<FlowRunRow> {
  const [sum] = await tx
    .select({ total: sql<string | null>`sum(${runs.costUsd})` })
    .from(runs)
    .innerJoin(flowRunSteps, eq(flowRunSteps.id, runs.flowRunStepId))
    .where(eq(flowRunSteps.flowRunId, flowRun.id));
  const total = sum?.total == null ? null : Number(sum.total);
  if (total === flowRun.costUsd) return flowRun;
  await tx.update(flowRuns).set({ costUsd: total }).where(eq(flowRuns.id, flowRun.id));
  return { ...flowRun, costUsd: total };
}

/** Por qué un paso dejó sin terminar bien al flujo. También es el aviso que va al hilo. */
export function stepFailure(row: Pick<StepRow, 'status' | 'stepKey' | 'error' | 'type'>): string {
  if (row.type === 'question' && row.status === 'timed_out') return questionExpired(row);
  return row.status === 'timed_out'
    ? `El paso "${row.stepKey}" superó su tiempo máximo`
    : `El paso "${row.stepKey}" falló: ${row.error ?? 'sin detalle'}`;
}

const questionExpired = (row: Pick<StepRow, 'stepKey'>): string =>
  `La pregunta "${row.stepKey}" venció sin respuesta`;

const isOpenQuestion = (row: StepRow): boolean =>
  row.status === 'running' && row.type === 'question' && row.runId === null;

/** Una Entrega de archivos que espera a que Slack los reciba. Tampoco usa runner. */
const isOpenDelivery = (row: StepRow): boolean =>
  row.status === 'running' && row.type === 'delivery' && row.runId === null;

/**
 * Los archivos que dejó un paso: los artefactos de su última vuelta que terminó bien. `null` si
 * el paso no corrió (o todavía no terminó bien ninguna vuelta).
 */
async function stepFiles(tx: DbOrTx, rows: StepRow[], key: string): Promise<DeliveryFile[] | null> {
  const runId = stepFilesRun(rows, key);
  if (runId === null) return null;
  const files = await tx
    .select({
      artifactId: runArtifacts.id,
      runId: runArtifacts.runId,
      name: runArtifacts.name,
      sizeBytes: runArtifacts.sizeBytes,
      contentType: runArtifacts.contentType,
    })
    .from(runArtifacts)
    // El bundle de JavaScript es interno: solo lo usa una Grabación del branch.
    .where(and(eq(runArtifacts.runId, runId), ne(runArtifacts.name, BUNDLE_ARTIFACT_NAME)))
    .orderBy(asc(runArtifacts.name));
  return files;
}

/** La ejecución de la que salen los archivos de un paso: la de su última vuelta que terminó bien. */
function stepFilesRun(rows: StepRow[], key: string): string | null {
  const source = rows
    .filter((row) => row.stepKey === key && row.runId !== null && row.status === 'succeeded')
    .sort((left, right) => right.iteration - left.iteration)[0];
  return source?.runId ?? null;
}

/**
 * Archivos que una ejecución quiso dejar y no llegaron a ser artefactos por pesar más del tope.
 * El runner los deja dichos en un evento `log` (`OVERSIZED_ARTIFACT_EVENT_KEY`).
 */
async function oversizedArtifacts(
  tx: DbOrTx,
  runId: string,
): Promise<{ name: string; sizeBytes: number }[]> {
  const events = await tx
    .select({ payload: runEvents.payload })
    .from(runEvents)
    .where(
      and(
        eq(runEvents.runId, runId),
        eq(runEvents.type, 'log'),
        sql`${runEvents.payload} ? ${OVERSIZED_ARTIFACT_EVENT_KEY}`,
      ),
    )
    .orderBy(asc(runEvents.seq));
  return events.flatMap((event) => {
    const parsed = oversizedArtifactSchema.safeParse(event.payload[OVERSIZED_ARTIFACT_EVENT_KEY]);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Los insumos de un paso que corre un agente: el pedido, las salidas y los archivos elegidos. */
async function stepInputs(
  tx: DbOrTx,
  rows: StepRow[],
  inputs: FlowStepInputs,
  request: string,
  outputs: ReadonlyMap<string, FlowOutputValue>,
): Promise<FlowStepInputData> {
  const data = selectFlowStepInputs(inputs, request, outputs);
  const sources = [...new Set(inputs.files.map((input) => input.step))];
  if (sources.length === 0) return data;
  const files: NonNullable<FlowStepInputData['files']> = [];
  for (const step of sources) {
    const found = await stepFiles(tx, rows, step);
    files.push({
      step,
      files:
        found?.map((file) => ({
          artifactId: file.artifactId,
          name: file.name,
          sizeBytes: file.sizeBytes,
        })) ?? null,
    });
  }
  return { ...data, files };
}

/** Por qué los archivos que recibiría un paso pasan de los topes, o `null` si caben. */
function inputFilesProblem(input: FlowStepInputData): string | null {
  const files = (input.files ?? []).flatMap((source) => source.files ?? []);
  if (files.length > FLOW_LIMITS.maxInputFiles) {
    return `El paso recibiría ${files.length} archivos de pasos anteriores y el máximo es ${FLOW_LIMITS.maxInputFiles}`;
  }
  const total = files.reduce((sum, file) => sum + file.sizeBytes, 0);
  if (total > FLOW_LIMITS.maxInputFilesBytes) {
    return `Los archivos que el paso recibiría de pasos anteriores pesan ${formatFileSize(total)} y el máximo es ${formatFileSize(FLOW_LIMITS.maxInputFilesBytes)}`;
  }
  return null;
}

/** De los pasos en marcha, los que son una grabación todavía en cola (sin runner). */
async function queuedRecordingRows(tx: DbOrTx, active: StepRow[]): Promise<Set<string>> {
  const recordings = active.filter((row) => row.type === 'recording' && row.runId !== null);
  if (recordings.length === 0) return new Set();
  const queued = await tx
    .select({ id: runs.id })
    .from(runs)
    .where(
      and(
        inArray(
          runs.id,
          recordings.map((row) => row.runId ?? ''),
        ),
        eq(runs.status, 'queued'),
      ),
    );
  const ids = new Set(queued.map((run) => run.id));
  return new Set(recordings.filter((row) => ids.has(row.runId ?? '')).map((row) => row.id));
}

/** Pide cancelar la ejecución de un paso. `true` si ya quedó cerrada (estaba en cola). */
async function cancelStepRun(
  tx: Tx,
  row: StepRow,
  reason: string,
  actorUserId: string | null,
): Promise<boolean> {
  if (row.runId === null) return false;
  const [run] = await tx.select({ status: runs.status }).from(runs).where(eq(runs.id, row.runId));
  if (!run || isTerminalRunStatus(run.status)) return true;
  if (run.status === 'cancelling') return false;
  const cancelled = await requestCancel(tx, row.runId, actorUserId, reason);
  return isTerminalRunStatus(cancelled.status);
}

/** Un paso Condición: compara un campo de una salida anterior y elige por dónde sigue. */
async function runCondition(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  step: Extract<FlowStep, { type: 'condition' }>,
  outputs: ReadonlyMap<string, FlowOutputValue>,
): Promise<void> {
  const source = outputs.get(step.config.step);
  const value: unknown =
    source !== undefined && Object.hasOwn(source, step.config.field)
      ? source[step.config.field]
      : undefined;
  const index = step.config.branches.findIndex((branch) =>
    branch.values.some((candidate) => candidate === value),
  );
  const next = index >= 0 ? step.config.branches[index]?.next : step.config.otherwise;
  const ref = `${step.config.step}.${step.config.field}`;
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      type: step.type,
      input: value === undefined ? { ref } : { ref, value },
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  if (next === undefined || next.length === 0) {
    await closeStep(tx, row, 'failed', {
      error:
        value === undefined
          ? `No hay valor para "${ref}" (ese paso no corrió o no dejó el campo) y la condición no dice a dónde seguir en ese caso (otherwise).`
          : `Ninguna rama coincide con el valor ${JSON.stringify(value)} de "${ref}" y la condición no dice a dónde seguir en ese caso (otherwise).`,
    });
    return;
  }
  const output: ConditionStepOutput = {
    ...(value === undefined ? {} : { value }),
    branch: index >= 0 ? index : 'otherwise',
    next,
  };
  await closeStep(tx, row, 'succeeded', { output });
}

/**
 * Un paso Entrega: deja armado el mensaje para el hilo. No usa runner ni habla con Slack: quien
 * publica los avisos (`slack/notifier.ts`) lo lleva al hilo por sondeo. Los campos de salidas
 * anteriores entran como dato, escapados. En un flujo que no nació en Slack no hay hilo: la
 * entrega queda solo en la salida del paso.
 *
 * La de texto y la de branch terminan aquí. La de archivos, en un flujo con hilo, queda abierta
 * hasta que Slack los reciba o los rechace (`finishFileDelivery`): si no llegan, el paso falla.
 */
async function runDelivery(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  step: Extract<FlowStep, { type: 'delivery' }>,
  outputs: ReadonlyMap<string, FlowOutputValue>,
  rows: StepRow[],
  now: Date,
): Promise<void> {
  // En una Entrega de branch: los repos en los que la corrida subió trabajo.
  const repos = step.config.kind === 'branch' ? await pushedRepos(tx, flowRun.id) : [];
  const text = buildFlowDeliveryText(step.config, outputs, flowRun.branchName, repos);

  if (step.config.kind !== 'files') {
    const [row] = await tx
      .insert(flowRunSteps)
      .values({ flowRunId: flowRun.id, stepKey: step.key, type: step.type })
      .returning();
    if (!row) throw new Error('no se pudo registrar el paso');
    await closeStep(tx, row, 'succeeded', {
      output: {
        kind: step.config.kind,
        text,
        ...(step.config.kind === 'branch' ? { branch: flowRun.branchName } : {}),
        ...(repos.length > 0 ? { repos } : {}),
      },
    });
    return;
  }

  const source = step.config.step;
  const files = await stepFiles(tx, rows, source);
  const delivery: FileDelivery = { kind: 'files', step: source, text, files: files ?? [] };
  const waits = flowRun.slackThreadTs !== null;
  const waitingUntil = new Date(now.getTime() + FILE_DELIVERY_TIMEOUT_SECONDS * 1000);
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      type: step.type,
      input: { ...delivery },
      ...(waits ? { waitingUntil } : {}),
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  const limit = FLOW_LIMITS.maxDeliveryFileBytes;
  const tooBig = (items: { name: string; sizeBytes: number }[]): string =>
    `No se entregó ningún archivo: ${items
      .map((file) => `${file.name} pesa ${formatFileSize(file.sizeBytes)}`)
      .join(', ')}, y el máximo por archivo es ${formatFileSize(limit)}`;
  // Lo que el paso de origen quiso dejar y no cupo ni como artefacto: la entrega estaría
  // incompleta, así que no sale.
  const sourceRun = stepFilesRun(rows, source);
  const dropped = sourceRun === null ? [] : await oversizedArtifacts(tx, sourceRun);
  if (dropped.length > 0) {
    await closeStep(tx, row, 'failed', { error: tooBig(dropped) });
    return;
  }
  if (files === null || files.length === 0) {
    await closeStep(tx, row, 'failed', {
      error:
        files === null
          ? `No hay archivos que entregar: el paso "${source}" no corrió en esta ejecución`
          : `No hay archivos que entregar: el paso "${source}" no dejó ninguno`,
    });
    return;
  }
  const big = files.filter((file) => file.sizeBytes > limit);
  if (big.length > 0) {
    await closeStep(tx, row, 'failed', { error: tooBig(big) });
    return;
  }
  if (!waits) {
    // Sin hilo no hay dónde subirlos: quedan en la salida del paso, como una entrega de texto.
    await closeStep(tx, row, 'succeeded', { output: { ...delivery } }, { files: files.length });
    return;
  }
  await addEvent(tx, flowRun.id, 'step', {
    step: step.key,
    status: 'running',
    files: files.length,
    waitingUntil: waitingUntil.toISOString(),
  });
}

export type FileDeliveryResult =
  /** `warning`: Slack los recibió, pero algo de lo que vino después merece quedar en la bitácora. */
  { ok: true; warning?: string } | { ok: false; error: string };

/**
 * Cierra una Entrega de archivos abierta: Slack los recibió, o los rechazó. La llama quien
 * publica (`slack/notifier.ts`). La actualización es condicional: si el flujo se canceló o la
 * entrega venció mientras tanto, no cuenta. Bien cerrada, queda marcada como ya publicada (el
 * texto salió junto a los archivos); fallida, su aviso sale por el sondeo como el de cualquier
 * paso. Después el flujo avanza sin esperar al motor.
 */
export async function finishFileDelivery(
  db: Db,
  stepId: string,
  result: FileDeliveryResult,
  now = new Date(),
): Promise<boolean> {
  const closed = await db.transaction(async (tx) => {
    const [found] = await tx.select().from(flowRunSteps).where(eq(flowRunSteps.id, stepId));
    if (found?.type !== 'delivery') return null;
    const delivery = fileDeliverySchema.safeParse(found.input);
    const [step] = await tx
      .update(flowRunSteps)
      .set({
        status: result.ok ? 'succeeded' : 'failed',
        output: result.ok && delivery.success ? { ...delivery.data } : null,
        error: result.ok ? null : result.error,
        finishedAt: new Date(),
        ...(result.ok ? { slackReportedAt: new Date() } : {}),
      })
      .where(and(eq(flowRunSteps.id, found.id), eq(flowRunSteps.status, 'running')))
      .returning();
    if (!step) return null;
    await addEvent(tx, step.flowRunId, 'step', {
      step: step.stepKey,
      status: step.status,
      ...(result.ok
        ? { files: delivery.success ? delivery.data.files.length : 0, published: 'slack' }
        : { error: result.error }),
    });
    if (result.ok && result.warning !== undefined) {
      await addEvent(tx, step.flowRunId, 'warning', {
        step: step.stepKey,
        message: result.warning,
      });
    }
    return step;
  });
  if (closed === null) return false;
  try {
    await advanceFlowRun(db, closed.flowRunId, now);
  } catch {
    // La entrega ya quedó cerrada: el sondeo del motor reintenta y deja el error en el log.
  }
  return true;
}

/** Tope del texto de una Pregunta: el de un bloque de texto de Slack. */
const MAX_QUESTION_CHARS = FLOW_QUESTION_MAX_CHARS;

/**
 * Un paso Pregunta: deja la pregunta abierta, con su texto ya armado y hasta cuándo espera. No
 * habla con Slack: quien publica los avisos (`slack/notifier.ts`) la lleva al hilo con sus
 * botones, y la respuesta entra por `answerFlowQuestion`. Sin hilo no hay a quién preguntar.
 */
async function startQuestion(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  step: Extract<FlowStep, { type: 'question' }>,
  outputs: ReadonlyMap<string, FlowOutputValue>,
  now: Date,
): Promise<void> {
  const text = buildFlowQuestionText(step.config.text, outputs);
  const input: QuestionStepInput = {
    text,
    options: step.config.options.map((option) => ({ value: option.value, label: option.label })),
    ...(step.config.defaultOption === undefined
      ? {}
      : { defaultOption: step.config.defaultOption }),
  };
  const waitingUntil = new Date(now.getTime() + step.config.timeoutSeconds * 1000);
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      type: step.type,
      input: { ...input },
      waitingUntil,
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  if (flowRun.slackThreadTs === null) {
    await closeStep(tx, row, 'failed', {
      error:
        'No hay un hilo de Slack donde preguntar: este flujo no se lanzó desde Slack, y una pregunta solo se responde allí',
    });
    return;
  }
  await addEvent(tx, flowRun.id, 'step', {
    step: step.key,
    status: 'running',
    waitingUntil: waitingUntil.toISOString(),
  });
}

/** Lo que hace falta para correr un agente como paso: lo comparten Agente y Revisión. */
interface AgentRun {
  key: string;
  type: 'agent' | 'review';
  agent: string;
  repoAccess: RepoAccess;
  /** Vuelta del paso, desde 1. */
  iteration: number;
  input: FlowStepInputData;
  /** Repo que nombra el paso (`config.repo`). Sin él decide `createRun`: el del agente o el principal. */
  repoName?: string | undefined;
  /** Una Revisión no elige repo: trabaja sobre el de esta ejecución, la de su autor. */
  repoOfRunId?: string | null | undefined;
}

/**
 * El repo que el motor le fija a la ejecución de un paso, o nada si lo decide `createRun`. Un
 * nombre que ya no existe en el proyecto (el repo se renombró) hace fallar el paso, diciéndolo.
 */
async function stepRepoId(
  tx: DbOrTx,
  projectId: string,
  step: Pick<AgentRun, 'repoName' | 'repoOfRunId'>,
): Promise<{ repoId: string | undefined } | { error: string }> {
  if (step.repoName !== undefined) {
    const repo = await findProjectRepoByName(tx, projectId, step.repoName);
    if (!repo) return { error: `El repo "${step.repoName}" no existe en el proyecto` };
    return { repoId: repo.id };
  }
  if (step.repoOfRunId != null) {
    const [run] = await tx
      .select({ repoId: runs.repoId })
      .from(runs)
      .where(and(eq(runs.projectId, projectId), eq(runs.id, step.repoOfRunId)));
    return { repoId: run?.repoId };
  }
  return { repoId: undefined };
}

/**
 * Corre un agente como paso del flujo: una ejecución normal, con la versión que quedó
 * registrada en el flujo. Sirve al paso Agente, a cada vuelta de una Revisión y a la vuelta de
 * su autor.
 */
async function startAgentRun(tx: Tx, flowRun: FlowRunRow, step: AgentRun): Promise<void> {
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      iteration: step.iteration,
      type: step.type,
      input: { ...step.input },
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  const resolved = Object.hasOwn(flowRun.resolved.agents, step.agent)
    ? flowRun.resolved.agents[step.agent]
    : undefined;
  if (resolved === undefined) {
    await closeStep(tx, row, 'failed', {
      error: `La ejecución del flujo no registró la versión del agente ${step.agent}`,
    });
    return;
  }
  const tooMuch = inputFilesProblem(step.input);
  if (tooMuch !== null) {
    await closeStep(tx, row, 'failed', { error: tooMuch });
    return;
  }
  const repo = await stepRepoId(tx, flowRun.projectId, step);
  if ('error' in repo) {
    await closeStep(tx, row, 'failed', { error: repo.error });
    return;
  }
  try {
    const run = await createRun(tx, {
      agentId: resolved.agentId,
      projectId: flowRun.projectId,
      // Los insumos viajan como dato: `buildRunPrompt` los pone entre las marcas del pedido.
      instruction: buildFlowStepInstruction(step.input),
      origin: flowRun.origin,
      requestedByUserId: flowRun.requestedByUserId,
      repoAccess: step.repoAccess,
      workBranch: flowRun.branchName,
      resolved: {
        agentVersionId: resolved.agentVersionId,
        skillVersionIds: resolved.skills.map((skill) => skill.skillVersionId),
      },
      flowRunStepId: row.id,
      ...(repo.repoId === undefined ? {} : { repoId: repo.repoId }),
    });
    await tx.update(flowRunSteps).set({ runId: run.id }).where(eq(flowRunSteps.id, row.id));
    await addEvent(tx, flowRun.id, 'step', {
      step: step.key,
      status: 'running',
      ...roundOf(row),
      runId: run.id,
    });
  } catch (error) {
    // Agente o proyecto desactivados a mitad del flujo, o un branch que dejó de valer.
    if (!(error instanceof HttpError)) throw error;
    await closeStep(tx, row, 'failed', { error: error.message });
  }
}

/**
 * Nombres de los repos en los que la corrida subió su branch: los de las ejecuciones de sus
 * pasos con un evento `push` de estado `pushed`. El repo sale de la ejecución, que lo fijó el
 * plano de control; del evento, que lo escribe el runner, solo se mira el estado.
 */
export async function pushedRepos(tx: DbOrTx, flowRunId: string): Promise<string[]> {
  const rows = await tx
    .select({ name: projectRepos.name })
    .from(flowRunSteps)
    .innerJoin(runs, eq(runs.id, flowRunSteps.runId))
    .innerJoin(runEvents, eq(runEvents.runId, runs.id))
    .innerJoin(projectRepos, eq(projectRepos.id, runs.repoId))
    .where(
      and(
        eq(flowRunSteps.flowRunId, flowRunId),
        eq(runEvents.type, 'push'),
        sql`${runEvents.payload}->>'status' = 'pushed'`,
      ),
    )
    .orderBy(asc(projectRepos.name));
  return [...new Set(rows.map((row) => row.name))];
}

type RecordingStep = Extract<FlowStep, { type: 'recording' }>;

/**
 * Un paso Grabación: una ejecución `recording` en cola, que toma un runner con cupo de grabación
 * y corre en su host la prueba (regla 10). La prueba es un nombre fijo o el campo de una salida
 * anterior; en los dos casos viaja como dato, y aquí solo se mira su forma.
 *
 * Con `source: branch` se graba el branch del requerimiento: la app carga el bundle de
 * JavaScript que generó, en su sandbox, el último paso que escribió. Si ese paso no lo dejó, el
 * paso falla sin encolar nada.
 */
async function startRecordingRun(
  tx: Tx,
  flowRun: FlowRunRow,
  step: RecordingStep,
  outputs: ReadonlyMap<string, FlowOutputValue>,
  rows: StepRow[],
  writes: (key: string) => boolean,
): Promise<void> {
  let test: unknown = step.config.test;
  let ref: string | null = null;
  if (typeof step.config.test !== 'string') {
    ref = `${step.config.test.step}.${step.config.test.field}`;
    const source = outputs.get(step.config.test.step);
    test =
      source !== undefined && Object.hasOwn(source, step.config.test.field)
        ? source[step.config.test.field]
        : undefined;
  }
  const input: RecordingStepInput = {
    source: step.config.source,
    ...(typeof test === 'string' ? { test } : {}),
    ...(ref === null ? {} : { ref }),
  };
  const [row] = await tx
    .insert(flowRunSteps)
    .values({ flowRunId: flowRun.id, stepKey: step.key, type: step.type, input: { ...input } })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  if (typeof test !== 'string') {
    await closeStep(tx, row, 'failed', {
      error:
        test === undefined
          ? `No hay prueba que grabar: "${ref ?? ''}" no tiene valor (ese paso no corrió o no dejó el campo)`
          : `No hay prueba que grabar: "${ref ?? ''}" no es un texto`,
    });
    return;
  }
  const problem = recordingTestNameProblem(test);
  if (problem !== null) {
    // Un agente puede haber escrito cualquier cosa en ese campo: no se encola nada.
    await closeStep(tx, row, 'failed', { error: `Nombre de prueba inválido: ${problem}` });
    return;
  }
  const named = await stepRepoId(tx, flowRun.projectId, { repoName: step.config.repo });
  if ('error' in named) {
    await closeStep(tx, row, 'failed', { error: named.error });
    return;
  }
  let { repoId } = named;
  if (step.config.source === 'branch') {
    const bundle = await branchBundle(tx, rows, writes, repoId);
    if ('error' in bundle) {
      await closeStep(tx, row, 'failed', { error: bundle.error });
      return;
    }
    // Sin repo en el paso, se graba el del paso que dejó el bundle.
    repoId = bundle.repoId;
    await tx
      .update(flowRunSteps)
      .set({ input: { ...input, files: bundle.files } })
      .where(eq(flowRunSteps.id, row.id));
  }
  await queueRecording(tx, flowRun, row, test, step.config.source, { test }, repoId);
}

/** Encola la ejecución de una vuelta de una Grabación y la ata a su fila. */
async function queueRecording(
  tx: Tx,
  flowRun: FlowRunRow,
  row: StepRow,
  test: string,
  source: RecordingStep['config']['source'],
  detail: Record<string, unknown>,
  /** Repo que se graba. Sin él, el principal del proyecto. */
  repoId?: string,
): Promise<void> {
  try {
    const run = await createRecordingRun(tx, {
      projectId: flowRun.projectId,
      test,
      origin: flowRun.origin,
      requestedByUserId: flowRun.requestedByUserId,
      flowRunStepId: row.id,
      workBranch: source === 'branch' ? flowRun.branchName : null,
      ...(repoId === undefined ? {} : { repoId }),
    });
    await tx.update(flowRunSteps).set({ runId: run.id }).where(eq(flowRunSteps.id, row.id));
    await addEvent(tx, flowRun.id, 'step', {
      step: row.stepKey,
      status: 'running',
      ...roundOf(row),
      runId: run.id,
      ...detail,
    });
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    await closeStep(tx, row, 'failed', { error: error.message });
  }
}

/**
 * El bundle que se graba con `source: branch`: el del último paso que escribió y terminó bien
 * (el que dejó el branch como está). Es un artefacto de su ejecución; viaja al runner por el
 * mismo camino que los archivos entre pasos (`input.files`).
 */
async function branchBundle(
  tx: DbOrTx,
  rows: StepRow[],
  writes: (key: string) => boolean,
  /** Repo que nombra la Grabación. Con él, solo cuentan los pasos que escribieron en ese repo. */
  repoId?: string,
): Promise<
  { files: NonNullable<RecordingStepInput['files']>; repoId: string } | { error: string }
> {
  const candidates = rows.filter(
    (row) =>
      row.type === 'agent' &&
      row.status === 'succeeded' &&
      row.runId !== null &&
      writes(row.stepKey),
  );
  const runIds = candidates.flatMap((row) => (row.runId === null ? [] : [row.runId]));
  const repoOfRun = new Map(
    runIds.length === 0
      ? []
      : (
          await tx
            .select({ id: runs.id, repoId: runs.repoId })
            .from(runs)
            .where(inArray(runs.id, runIds))
        ).map((run) => [run.id, run.repoId] as const),
  );
  const [writer] = candidates
    .filter((row) => repoId === undefined || repoOfRun.get(row.runId ?? '') === repoId)
    .sort(
      (left, right) =>
        (right.finishedAt?.getTime() ?? 0) - (left.finishedAt?.getTime() ?? 0) ||
        right.iteration - left.iteration,
    );
  if (writer?.runId == null) {
    return {
      error:
        'No hay bundle que grabar: ningún paso que escribe terminó bien antes de esta grabación',
    };
  }
  const [artifact] = await tx
    .select({ id: runArtifacts.id, name: runArtifacts.name, sizeBytes: runArtifacts.sizeBytes })
    .from(runArtifacts)
    .where(and(eq(runArtifacts.runId, writer.runId), eq(runArtifacts.name, BUNDLE_ARTIFACT_NAME)));
  if (!artifact) {
    return {
      error: `El paso "${writer.stepKey}", el último que escribió, no dejó el bundle de JavaScript (${BUNDLE_ARTIFACT_NAME}): no hay qué grabar`,
    };
  }
  const writerRepoId = repoOfRun.get(writer.runId);
  if (writerRepoId === undefined) throw new Error(`la ejecución ${writer.runId} no existe`);
  return {
    repoId: writerRepoId,
    files: [
      {
        step: writer.stepKey,
        files: [{ artifactId: artifact.id, name: artifact.name, sizeBytes: artifact.sizeBytes }],
      },
    ],
  };
}

const NATIVE_CHANGES_IN_QUESTION = 15;
/** Lo que la pregunta de lo nativo deja al flujo, como mínimo, para entregar sin video. */
const NATIVE_QUESTION_DEADLINE_MARGIN_MS = 5 * 60 * 1000;

/**
 * El branch del requerimiento cambió lo nativo y la grabación se detuvo antes de compilar:
 * pregunta en el hilo si se compila en el host (regla 10) o se entrega sin video. Es una fila
 * `question` con la clave de la Grabación, como la de una Revisión. Las rutas las escribió un
 * agente: entran escapadas. Si nadie responde, vence con "sin video": compilar exige que alguien
 * lo elija. Espera 24 horas, pero vence 5 minutos antes que el flujo, para que "sin video" llegue
 * a entregar el branch.
 */
async function startNativeQuestion(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  step: RecordingStep,
  last: StepRow,
  now: Date,
): Promise<void> {
  const changes = recordingStepOutputSchema.safeParse(last.output);
  const files = changes.success ? changes.data.cambiosNativos : [];
  const head = `La grabación "${step.key}" se detuvo antes de compilar: el branch ${escapeSlackText(flowRun.branchName)} cambia lo nativo de la app respecto del branch base`;
  const ask =
    'Compilarlo ejecuta en el Mac del runner sus scripts de instalación y de compilación. ¿Lo compilo en el host y grabo, o entrego el branch sin video?';
  const lines = files.slice(0, NATIVE_CHANGES_IN_QUESTION).map((file) => {
    const clean = file.replace(/\s+/g, ' ').trim();
    return `• ${escapeSlackText(clean.length > 200 ? `${clean.slice(0, 200)}…` : clean)}`;
  });
  if (files.length > lines.length) {
    lines.push(`… y ${files.length - lines.length} más (están en el panel).`);
  }
  const room = MAX_QUESTION_CHARS - head.length - ask.length - 10;
  let list = lines.join('\n');
  if (list.length > room) list = `${list.slice(0, room)}…`;
  const input: QuestionStepInput = {
    text: `${head}:\n${list}\n\n${ask}`,
    options: [
      { value: NATIVE_BUILD_ANSWERS.build, label: 'Compilar en el host' },
      { value: NATIVE_BUILD_ANSWERS.skip, label: 'Entregar sin video' },
    ],
    defaultOption: NATIVE_BUILD_ANSWERS.skip,
  };
  // Vence antes que el flujo: así "sin video" alcanza a entregar el branch. Si el flujo ya está
  // por vencer, la pregunta vence enseguida con esa opción.
  const waitingUntil = new Date(
    Math.max(
      now.getTime(),
      Math.min(
        now.getTime() + NATIVE_BUILD_QUESTION_TIMEOUT_SECONDS * 1000,
        flowRun.deadlineAt.getTime() - NATIVE_QUESTION_DEADLINE_MARGIN_MS,
      ),
    ),
  );
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      iteration: last.iteration + 1,
      type: 'question',
      input: { ...input },
      waitingUntil,
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  await addEvent(tx, flowRun.id, 'step', {
    step: step.key,
    status: 'running',
    question: 'native_build',
    nativeChanges: files.length,
    waitingUntil: waitingUntil.toISOString(),
  });
}

/**
 * Se respondió "compilar" en el hilo: otra vuelta de la Grabación, con la misma prueba y el
 * mismo bundle, que compila en el host el código nativo del branch. Lleva quién lo autorizó: el
 * runner lo deja en el log de la grabación y la bitácora del flujo también lo dice.
 */
async function startNativeBuildRecording(
  tx: Tx,
  flowRun: FlowRunRow,
  step: RecordingStep,
  previous: StepRow,
  question: StepRow,
): Promise<void> {
  const parsed = recordingStepInputSchema.safeParse(previous.input);
  const slackUserId = question.answeredBySlackUserId ?? '';
  const slackUserName = question.answeredBySlackUserName;
  const input: RecordingStepInput = {
    ...(parsed.success ? parsed.data : { source: 'branch' as const }),
    nativeBuild: { slackUserId, slackUserName },
  };
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      iteration: question.iteration + 1,
      type: step.type,
      input: { ...input },
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  if (input.test === undefined || input.source !== 'branch') {
    await closeStep(tx, row, 'failed', {
      error: 'La vuelta anterior de la grabación no dejó qué grabar',
    });
    return;
  }
  // Se graba el mismo repo que en la vuelta anterior.
  const sameRepo = await stepRepoId(tx, flowRun.projectId, { repoOfRunId: previous.runId });
  await queueRecording(
    tx,
    flowRun,
    row,
    input.test,
    'branch',
    {
      nativeBuild: {
        slackUser: slackUserId,
        ...(slackUserName === null ? {} : { slackUserName }),
      },
    },
    'error' in sameRepo ? undefined : sameRepo.repoId,
  );
}

type ReviewStep = Extract<FlowStep, { type: 'review' }>;
type AgentStep = Extract<FlowStep, { type: 'agent' }>;

/** Las observaciones que dejó una vuelta de una Revisión. Vacía si aprobó o no hay salida. */
function observationsOf(row: StepRow | undefined): string[] {
  const output = reviewStepOutputSchema.safeParse(row?.output);
  return output.success ? output.data.observaciones : [];
}

/** La vuelta del autor que atendió las observaciones de una vuelta de la Revisión. */
function authorRoundFor(rows: StepRow[], review: ReviewStep, round: number): StepRow | undefined {
  return rows.find((row) => {
    if (row.stepKey !== review.config.reviews || row.type !== 'agent') return false;
    const from = (row.input as { review?: { step?: unknown; round?: unknown } } | null)?.review;
    return from?.step === review.key && from.round === round;
  });
}

const OBSERVATION_CHARS = 400;
const OBSERVATIONS_IN_QUESTION = 10;

/**
 * La pregunta de una Revisión que llegó a su máximo de vueltas con observaciones: seguir con el
 * flujo o cancelarlo. Es una fila `question` más, con la clave de la Revisión: publicarla,
 * responderla, vencerla y cerrarla es lo mismo que con un paso Pregunta. Las observaciones las
 * escribió un agente: entran escapadas, como dato. Sin hilo no hay a quién preguntar y el paso
 * falla con ese motivo.
 */
async function startReviewQuestion(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  step: ReviewStep,
  last: StepRow,
  now: Date,
): Promise<void> {
  const observations = observationsOf(last);
  const reached = `La revisión "${step.key}" llegó a su máximo de ${step.config.maxRounds} ${
    step.config.maxRounds === 1 ? 'vuelta' : 'vueltas'
  } y todavía tiene observaciones`;
  const ask = '¿Sigo con el flujo así, o lo cancelo?';
  const lines = observations.slice(0, OBSERVATIONS_IN_QUESTION).map((item) => {
    const clean = item.replace(/\s+/g, ' ').trim();
    return `• ${escapeSlackText(clean.length > OBSERVATION_CHARS ? `${clean.slice(0, OBSERVATION_CHARS)}…` : clean)}`;
  });
  if (observations.length > lines.length) {
    lines.push(`… y ${observations.length - lines.length} más (están en el panel).`);
  }
  // Se recortan las observaciones, no la pregunta: lo último que se lee es qué hay que decidir.
  const room = MAX_QUESTION_CHARS - reached.length - ask.length - 10;
  let list = lines.join('\n');
  if (list.length > room) list = `${list.slice(0, room)}…`;
  const input: QuestionStepInput = {
    text: `${reached}:\n${list}\n\n${ask}`,
    options: [
      { value: REVIEW_QUESTION_ANSWERS.continue, label: 'Seguir' },
      { value: REVIEW_QUESTION_ANSWERS.cancel, label: 'Cancelar' },
    ],
  };
  const waitingUntil = new Date(now.getTime() + REVIEW_QUESTION_TIMEOUT_SECONDS * 1000);
  const [row] = await tx
    .insert(flowRunSteps)
    .values({
      flowRunId: flowRun.id,
      stepKey: step.key,
      iteration: last.iteration + 1,
      type: 'question',
      input: { ...input },
      waitingUntil,
    })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  if (flowRun.slackThreadTs === null) {
    await closeStep(tx, row, 'failed', {
      error: `${reached}, y no hay un hilo de Slack donde preguntar si se sigue: este flujo no se lanzó desde Slack`,
    });
    return;
  }
  await addEvent(tx, flowRun.id, 'step', {
    step: step.key,
    status: 'running',
    question: 'max_rounds',
    waitingUntil: waitingUntil.toISOString(),
  });
}

/**
 * Una pasada del motor sobre un flujo cuya fila está bloqueada. Recoge los pasos que terminaron,
 * cierra el flujo si toca y arranca los pasos que ya pueden correr.
 *
 * Un paso puede arrancar cuando algún camino abierto llega a él y ningún otro paso pendiente o
 * en marcha puede todavía llegar: así el que recibe varios caminos espera a todos los que se
 * hayan abierto, y no se queda esperando uno que no se tomó.
 */
async function advance(
  tx: Tx,
  initial: FlowRunRow,
  now: Date,
  actorUserId: string | null = null,
): Promise<FlowRunRow> {
  let flowRun = initial;
  if (isTerminalFlowRunStatus(flowRun.status)) return flowRun;
  const definition = await loadDefinition(tx, flowRun);
  const byKey = new Map<string, FlowStep>();
  for (const step of definition.steps) if (!byKey.has(step.key)) byKey.set(step.key, step);
  const reach = flowReachability(definition);
  const writes = (key: string): boolean => {
    const step = byKey.get(key);
    return step?.type === 'agent' && step.config.repoAccess === 'write';
  };
  const [first] = definition.steps;
  if (!first) throw new Error(`el flujo de la ejecución ${flowRun.id} no tiene pasos`);

  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const rows = await tx
      .select()
      .from(flowRunSteps)
      .where(eq(flowRunSteps.flowRunId, flowRun.id))
      .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.id));

    // 1. Pasos cuya ejecución ya terminó.
    let collected = false;
    for (const row of rows) {
      if (isOpenQuestion(row)) {
        // Una pregunta la cierra su respuesta (`answerFlowQuestion`); aquí, solo su vencimiento.
        if (row.waitingUntil !== null && now.getTime() < row.waitingUntil.getTime()) continue;
        const input = questionStepInputSchema.safeParse(row.input);
        const fallback = input.success ? input.data.defaultOption : undefined;
        if (fallback === undefined) {
          await closeQuestion(tx, row, 'timed_out', { error: 'Nadie respondió a tiempo' });
        } else {
          await closeQuestion(
            tx,
            row,
            'succeeded',
            { output: { respuesta: fallback, via: 'default' } },
            { answer: fallback, via: 'default' },
          );
        }
        // Si una respuesta llegó antes, el cierre no contó: la vuelta siguiente lee de nuevo.
        collected = true;
        continue;
      }
      if (isOpenDelivery(row)) {
        // Una Entrega de archivos la cierra quien publica (`finishFileDelivery`); aquí, solo su
        // vencimiento. Sin plazo guardado no hay a quién esperar: vence ya.
        if (row.waitingUntil !== null && now.getTime() < row.waitingUntil.getTime()) continue;
        await closeQuestion(tx, row, 'failed', {
          error: 'Slack no recibió los archivos a tiempo: no se publicó ninguno',
        });
        collected = true;
        continue;
      }
      if (row.status !== 'running' || row.runId === null) continue;
      const [run] = await tx
        .select({ status: runs.status, error: runs.error, output: runs.output })
        .from(runs)
        .where(eq(runs.id, row.runId));
      const status = run ? STEP_STATUS_OF_RUN[run.status] : 'failed';
      if (status === undefined) continue;
      if (row.type === 'review' && status === 'succeeded') {
        // La forma ya la validó `finishRun`; aquí, que unas "observaciones" traigan alguna.
        const verdict = reviewStepOutputSchema.safeParse(run?.output);
        if (verdict.success) {
          await closeStep(
            tx,
            row,
            'succeeded',
            { output: verdict.data },
            { verdict: verdict.data.veredicto, observations: verdict.data.observaciones.length },
          );
        } else {
          await closeStep(tx, row, 'failed', {
            output: run?.output ?? null,
            error:
              verdict.error.issues[0]?.message ??
              'La revisión no dejó un veredicto que se pueda leer',
          });
        }
        collected = true;
        continue;
      }
      // Una grabación deja si hubo video. Sin video y sin hilo donde preguntar, no se compila.
      const recorded =
        row.type === 'recording' && status === 'succeeded'
          ? recordingStepOutputSchema.safeParse(run?.output)
          : null;
      await closeStep(
        tx,
        row,
        status,
        {
          output: run?.output ?? null,
          error: run ? run.error : 'La ejecución del paso ya no existe',
        },
        recorded?.success === true
          ? {
              video: recorded.data.video,
              ...(recorded.data.video === 'sin-video'
                ? {
                    nativeChanges: recorded.data.cambiosNativos.length,
                    ...(flowRun.slackThreadTs === null
                      ? {
                          reason:
                            'cambió lo nativo y no hay un hilo donde preguntar: se entrega sin video',
                        }
                      : {}),
                  }
                : {}),
            }
          : {},
      );
      collected = true;
    }
    if (collected) continue;
    flowRun = await refreshCost(tx, flowRun);

    const active = rows.filter((row) => row.status === 'running');
    // Una pregunta que venció sin opción por defecto no es un fallo: el flujo vence con ella.
    const expired = rows.find((row) => row.type === 'question' && row.status === 'timed_out');
    const failed =
      rows.find(
        (row) => row !== expired && (row.status === 'failed' || row.status === 'timed_out'),
      ) ?? (flowRun.status === 'cancelling' ? expired : undefined);
    const cancelled = rows.find((row) => row.status === 'cancelled');
    const onlyQuestions = active.length > 0 && active.every(isOpenQuestion);
    // Una grabación en cola espera a que un runner con simulador quede libre.
    const queuedRecordings = await queuedRecordingRows(tx, active);
    const onlyQueuedRecordings =
      active.length > 0 && active.every((row) => queuedRecordings.has(row.id));

    // 2. ¿Hay que cerrar el flujo? Solo se cierra cuando ya no queda ninguna ejecución viva.
    let closing: { to: FlowRunStatus; error: string | null; reason: string } | null = null;
    if (flowRun.status === 'cancelling') {
      closing = failed
        ? { to: 'failed', error: stepFailure(failed), reason: 'el flujo se canceló' }
        : { to: 'cancelled', error: null, reason: 'el flujo se canceló' };
    } else if (failed) {
      closing = { to: 'failed', error: stepFailure(failed), reason: 'otro paso del flujo falló' };
    } else if (now.getTime() >= flowRun.deadlineAt.getTime()) {
      // Va antes que el caso siguiente: al vencer, el propio motor cancela los pasos en marcha.
      closing = {
        to: 'timed_out',
        error: 'El flujo superó su tiempo máximo',
        reason: 'el flujo superó su tiempo máximo',
      };
    } else if (expired) {
      closing = {
        to: 'timed_out',
        error: questionExpired(expired),
        reason: 'una pregunta venció sin respuesta',
      };
    } else if (cancelled) {
      // Alguien canceló la ejecución de un paso por su cuenta: equivale a cancelar el flujo.
      flowRun = await transitionFlow(tx, flowRun, 'cancelling', {
        reason: `se canceló la ejecución del paso "${cancelled.stepKey}"`,
      });
      continue;
    }
    // El flujo deja de esperar (una respuesta o el simulador) en cuanto hay otra cosa que hacer.
    // De la espera solo se sale hacia `running`, a cancelar o a vencer.
    const stillWaiting =
      flowRun.status === 'waiting_answer'
        ? onlyQuestions
        : flowRun.status === 'waiting_emulator'
          ? onlyQueuedRecordings
          : false;
    if (
      (flowRun.status === 'waiting_answer' || flowRun.status === 'waiting_emulator') &&
      closing?.to !== 'timed_out' &&
      (closing !== null || !stillWaiting)
    ) {
      flowRun = await transitionFlow(tx, flowRun, 'running', {
        reason:
          closing?.reason ??
          (flowRun.status === 'waiting_answer'
            ? 'la pregunta se cerró'
            : 'un runner tomó la grabación'),
      });
    }
    if (closing !== null) {
      if (active.length === 0) {
        return transitionFlow(tx, flowRun, closing.to, { error: closing.error });
      }
      let closedNow = false;
      for (const row of active) {
        if (isOpenQuestion(row) || isOpenDelivery(row)) {
          // Una pregunta abierta, o una entrega que espera a Slack, se cierra aquí mismo: no
          // hay runner que esperar.
          await closeQuestion(tx, row, 'cancelled', {}, { reason: closing.reason });
          closedNow = true;
          continue;
        }
        closedNow = (await cancelStepRun(tx, row, closing.reason, actorUserId)) || closedNow;
      }
      if (closedNow) continue;
      return flowRun; // falta que el runner elimine los sandboxes
    }

    // 3. Qué pasos están abiertos y cuáles pueden arrancar ya. De un paso que dio varias vueltas
    // cuenta la última (`iteration`; `created_at` no las ordena dentro de una pasada).
    const latest = new Map<string, StepRow>();
    for (const row of rows) {
      const current = latest.get(row.stepKey);
      if (current === undefined || row.iteration > current.iteration) latest.set(row.stepKey, row);
    }
    const done = new Set(latest.keys());
    const outputs = new Map<string, FlowOutputValue>();
    const opened = new Set<string>([first.key]);
    /** Lo que una Revisión con observaciones deja por arrancar: su autor, ella misma o su pregunta. */
    const loops: (
      | { kind: 'author'; review: ReviewStep; author: AgentStep; round: number; last: StepRow }
      | { kind: 'review'; review: ReviewStep; round: number; last: StepRow }
      | { kind: 'question'; review: ReviewStep; last: StepRow }
    )[] = [];
    /**
     * Lo que una Grabación del branch deja por arrancar cuando cambió lo nativo: la pregunta
     * en el hilo o, con "compilar", la vuelta que compila.
     */
    const recordingLoops: (
      | { kind: 'native-question'; recording: RecordingStep; last: StepRow }
      | { kind: 'native-build'; recording: RecordingStep; previous: StepRow; question: StepRow }
    )[] = [];
    let cancelledByAnswer: string | null = null;
    for (const [key, row] of latest) {
      if (row.status !== 'succeeded') continue;
      const step = byKey.get(key);
      if (!step) continue;
      if (step.type === 'condition') {
        for (const next of conditionStepOutputSchema.parse(row.output).next) opened.add(next);
        continue;
      }
      if (step.type === 'recording') {
        const previous = rows.find(
          (other) =>
            other.stepKey === key &&
            other.type === 'recording' &&
            other.iteration === row.iteration - 1,
        );
        if (row.type === 'question') {
          // La pregunta de lo nativo ya tiene respuesta. Solo compila un "compilar" elegido por
          // una persona en Slack (botón o texto): el vencimiento toma "sin video".
          const answer = questionStepOutputSchema.safeParse(row.output);
          const approved =
            answer.success &&
            answer.data.respuesta === NATIVE_BUILD_ANSWERS.build &&
            answer.data.via !== 'default' &&
            row.answeredBySlackUserId !== null;
          if (approved && previous !== undefined) {
            recordingLoops.push({ kind: 'native-build', recording: step, previous, question: row });
            continue;
          }
          for (const next of step.next) opened.add(next);
          if (previous?.output != null) outputs.set(key, previous.output);
          continue;
        }
        const recorded = recordingStepOutputSchema.safeParse(row.output);
        const built = recordingStepInputSchema.safeParse(row.input);
        if (
          recorded.success &&
          recorded.data.video === 'sin-video' &&
          recorded.data.cambiosNativos.length > 0 &&
          !(built.success && built.data.nativeBuild !== undefined) &&
          flowRun.slackThreadTs !== null
        ) {
          // Cambió lo nativo: lo que sigue a la Grabación espera a la respuesta.
          recordingLoops.push({ kind: 'native-question', recording: step, last: row });
          continue;
        }
      }
      if (step.type === 'review') {
        if (row.type === 'question') {
          // La pregunta del máximo de vueltas ya tiene respuesta: seguir, o cancelar el flujo.
          const answer = (row.output as { respuesta?: unknown } | null)?.respuesta;
          if (answer !== REVIEW_QUESTION_ANSWERS.continue) {
            cancelledByAnswer = key;
            continue;
          }
          const last = rows.find(
            (other) =>
              other.stepKey === key &&
              other.type === 'review' &&
              other.iteration === row.iteration - 1,
          );
          for (const next of step.next) opened.add(next);
          if (last?.output != null) outputs.set(key, last.output);
          continue;
        }
        const verdict = reviewStepOutputSchema.safeParse(row.output);
        if (verdict.success && verdict.data.veredicto === 'observaciones') {
          // El trabajo vuelve a su autor; la Revisión todavía no abre lo que le sigue.
          const author = byKey.get(step.config.reviews);
          const again = authorRoundFor(rows, step, row.iteration);
          if (row.iteration >= step.config.maxRounds || author?.type !== 'agent') {
            loops.push({ kind: 'question', review: step, last: row });
          } else if (again === undefined) {
            loops.push({ kind: 'author', review: step, author, round: row.iteration, last: row });
          } else if (again.status === 'succeeded') {
            loops.push({ kind: 'review', review: step, round: row.iteration + 1, last: row });
          }
          continue;
        }
      }
      for (const next of step.next) opened.add(next);
      if (row.output !== null) outputs.set(key, row.output);
    }
    if (cancelledByAnswer !== null) {
      flowRun = await transitionFlow(tx, flowRun, 'cancelling', {
        reason: `se respondió cancelar a la pregunta de la revisión "${cancelledByAnswer}"`,
      });
      continue;
    }
    const waiting = definition.steps
      .map((step) => step.key)
      .filter((key, index, keys) => keys.indexOf(key) === index)
      .filter((key) => opened.has(key) && !done.has(key));
    if (
      waiting.length === 0 &&
      active.length === 0 &&
      loops.length === 0 &&
      recordingLoops.length === 0
    ) {
      return transitionFlow(tx, flowRun, 'succeeded', { error: null });
    }
    // Una vuelta pendiente cuenta como paso vivo: lo que viene después la espera.
    const live = [
      ...waiting,
      ...active.map((row) => row.stepKey),
      ...loops.flatMap((loop) => [loop.review.key, loop.review.config.reviews]),
      ...recordingLoops.map((loop) => loop.recording.key),
    ];
    const startable = waiting.filter(
      (key) => !live.some((other) => other !== key && (reach.get(other)?.has(key) ?? false)),
    );

    // El tope de costo se mira entre pasos: no corta uno en marcha, impide arrancar otro.
    const overCost = flowRun.maxCostUsd !== null && (flowRun.costUsd ?? 0) >= flowRun.maxCostUsd;
    let started = false;
    let blockedByCost = false;
    let writerActive = active.some((row) => row.type !== 'question' && writes(row.stepKey));
    const inputsOf = (inputs: FlowStepInputs) =>
      stepInputs(tx, rows, inputs, flowRun.instruction, outputs);
    const reviewRun = async (review: ReviewStep, round: number, previous: StepRow | undefined) =>
      startAgentRun(tx, flowRun, {
        key: review.key,
        type: 'review',
        agent: review.config.agent,
        // Una Revisión siempre lee: lo que cambie en su sandbox muere con él.
        repoAccess: 'read',
        // Y lee el repo en el que trabajó su autor.
        repoOfRunId: latest.get(review.config.reviews)?.runId,
        iteration: round,
        input: {
          ...(await inputsOf(review.inputs)),
          reviewing: {
            step: review.config.reviews,
            round,
            maxRounds: review.config.maxRounds,
            previous: observationsOf(previous),
          },
        },
      });
    for (const loop of recordingLoops) {
      // Preguntar y grabar no gastan tokens: no los frena el tope de costo.
      if (loop.kind === 'native-question') {
        await startNativeQuestion(tx, flowRun, loop.recording, loop.last, now);
      } else {
        await startNativeBuildRecording(tx, flowRun, loop.recording, loop.previous, loop.question);
      }
      started = true;
    }
    for (const loop of loops) {
      if (loop.kind === 'question') {
        // Preguntar no cuesta: se hace aunque el flujo haya llegado a su tope de costo.
        await startReviewQuestion(tx, flowRun, loop.review, loop.last, now);
        started = true;
        continue;
      }
      if (overCost) {
        blockedByCost = true;
        continue;
      }
      if (loop.kind === 'review') {
        await reviewRun(loop.review, loop.round, loop.last);
        started = true;
        continue;
      }
      const { author, review } = loop;
      if (author.config.repoAccess === 'write' && writerActive) continue;
      const previous = latest.get(author.key);
      await startAgentRun(tx, flowRun, {
        key: author.key,
        type: 'agent',
        agent: author.config.agent,
        repoAccess: author.config.repoAccess,
        repoName: author.config.repo,
        iteration: (previous?.iteration ?? 0) + 1,
        input: {
          ...(await inputsOf(author.inputs)),
          review: {
            step: review.key,
            round: loop.round,
            maxRounds: review.config.maxRounds,
            observations: observationsOf(loop.last),
          },
        },
      });
      writerActive ||= author.config.repoAccess === 'write';
      started = true;
    }
    for (const key of startable) {
      const step = byKey.get(key);
      if (!step) continue;
      if (step.type === 'condition') {
        await runCondition(tx, flowRun, step, outputs);
        started = true;
      } else if (step.type === 'agent') {
        if (overCost) {
          blockedByCost = true;
          continue;
        }
        // Candado de escritura: los pasos que escriben van uno tras otro.
        if (step.config.repoAccess === 'write' && writerActive) continue;
        await startAgentRun(tx, flowRun, {
          key: step.key,
          type: 'agent',
          agent: step.config.agent,
          repoAccess: step.config.repoAccess,
          repoName: step.config.repo,
          iteration: 1,
          input: await inputsOf(step.inputs),
        });
        writerActive ||= step.config.repoAccess === 'write';
        started = true;
      } else if (step.type === 'review') {
        if (overCost) {
          blockedByCost = true;
          continue;
        }
        await reviewRun(step, 1, undefined);
        started = true;
      } else if (step.type === 'delivery') {
        await runDelivery(tx, flowRun, step, outputs, rows, now);
        started = true;
      } else if (step.type === 'question') {
        await startQuestion(tx, flowRun, step, outputs, now);
        started = true;
      } else {
        // Grabación. Grabar no gasta tokens: no lo frena el tope de costo.
        await startRecordingRun(tx, flowRun, step, outputs, rows, writes);
        started = true;
      }
    }
    if (started) continue;
    if (active.length > 0) {
      // Lo único en marcha son preguntas abiertas: el flujo espera una respuesta.
      if (onlyQuestions && flowRun.status === 'running') {
        return transitionFlow(tx, flowRun, 'waiting_answer');
      }
      // Lo único pendiente son grabaciones en cola: el flujo espera al simulador.
      if (onlyQueuedRecordings && flowRun.status === 'running') {
        return transitionFlow(tx, flowRun, 'waiting_emulator');
      }
      return flowRun;
    }
    if (blockedByCost) {
      const error = `El flujo llegó a su tope de costo (${usd(flowRun.costUsd ?? 0)} de ${usd(flowRun.maxCostUsd ?? 0)}) y no arrancó más pasos`;
      return transitionFlow(tx, flowRun, 'failed', { error });
    }
    return transitionFlow(tx, flowRun, 'failed', {
      error: `El flujo quedó sin poder avanzar: esperan ${waiting.map((key) => `"${key}"`).join(', ')}`,
    });
  }
  throw new Error(`la ejecución de flujo ${flowRun.id} no se estabiliza`);
}

/**
 * Avanza un flujo. Devuelve `null` si otra pasada lo tiene tomado o ya no existe: el candado
 * (`FOR UPDATE SKIP LOCKED`) garantiza que dos pasadas no avancen el mismo flujo.
 */
export async function advanceFlowRun(
  db: Db,
  flowRunId: string,
  now = new Date(),
): Promise<FlowRun | null> {
  return db.transaction(async (tx) => {
    const [flowRun] = await tx
      .select()
      .from(flowRuns)
      .where(eq(flowRuns.id, flowRunId))
      .for('update', { skipLocked: true });
    if (!flowRun) return null;
    return advance(tx, flowRun, now);
  });
}

export interface FlowAdvanceResult {
  /** Flujos abiertos que se revisaron. */
  checked: number;
  /** Los que quedaron cerrados en esta pasada. */
  finished: number;
  errors: { flowRunId: string; error: unknown }[];
}

/** Una pasada del motor sobre todos los flujos abiertos. La corre el plano de control por sondeo. */
export async function advanceFlowRuns(db: Db, now = new Date()): Promise<FlowAdvanceResult> {
  const open = await db
    .select({ id: flowRuns.id })
    .from(flowRuns)
    .where(inArray(flowRuns.status, [...ACTIVE_FLOW_RUN_STATUSES]))
    .orderBy(asc(flowRuns.createdAt), asc(flowRuns.id));
  const result: FlowAdvanceResult = { checked: 0, finished: 0, errors: [] };
  for (const { id } of open) {
    try {
      const flowRun = await advanceFlowRun(db, id, now);
      if (flowRun === null) continue;
      result.checked += 1;
      if (isTerminalFlowRunStatus(flowRun.status)) result.finished += 1;
    } catch (error) {
      // Un flujo que falla al avanzar no detiene a los demás.
      result.errors.push({ flowRunId: id, error });
    }
  }
  return result;
}
