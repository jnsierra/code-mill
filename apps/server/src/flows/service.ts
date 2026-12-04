import { randomUUID } from 'node:crypto';
import {
  ACTIVE_FLOW_RUN_STATUSES,
  FLOW_LIMITS,
  FLOW_STEP_TYPE_LABELS,
  assertFlowRunTransition,
  buildFlowStepInstruction,
  conditionStepOutputSchema,
  escapeSlackText,
  flowDefinitionSchema,
  flowExecutionProblems,
  flowReachability,
  isTerminalFlowRunStatus,
  isTerminalRunStatus,
  questionStepInputSchema,
  renderFlowText,
  selectFlowStepInputs,
  shortIdOf,
  workBranchName,
  workBranchProblem,
  type ConditionStepOutput,
  type FlowDefinition,
  type FlowOutputValue,
  type FlowRun,
  type FlowRunResolved,
  type FlowRunStatus,
  type FlowStep,
  type FlowStepStatus,
  type QuestionOption,
  type QuestionStepInput,
  type QuestionStepOutput,
  type RunOrigin,
  type RunStatus,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { latestAgentVersion, resolveAgentSkills } from '../agents/service.js';
import { recordAudit } from '../audit.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import { createRun, requestCancel, type Transactional } from '../runs/service.js';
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

const { agents, flowRunEvents, flowRunSteps, flowRuns, flowVersions, flows, projects, runs } =
  schema;

type FlowRunRow = typeof flowRuns.$inferSelect;
type StepRow = typeof flowRunSteps.$inferSelect;
/** Una transacción: consultas y puntos de guardado. */
type Tx = DbOrTx & Transactional;

/** Tope de vueltas de una pasada. Cada vuelta cierra o arranca algo, así que sobra. */
const MAX_PASSES = FLOW_LIMITS.maxSteps * 3 + 10;

async function addEvent(
  tx: DbOrTx,
  flowRunId: string,
  type: 'status' | 'step',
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
): Promise<void> {
  const error = status === 'succeeded' ? null : (result.error ?? null);
  await tx
    .update(flowRunSteps)
    .set({ status, output: result.output ?? null, error, finishedAt: new Date() })
    .where(eq(flowRunSteps.id, row.id));
  await addEvent(tx, row.flowRunId, 'step', {
    step: row.stepKey,
    status,
    ...(row.runId === null ? {} : { runId: row.runId }),
    ...(error === null ? {} : { error }),
  });
}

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
    const [agent] = await tx.select().from(agents).where(eq(agents.id, input.agentId));
    if (!agent) throw new HttpError(400, 'invalid_request', 'El agente no existe');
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
    const [flow] = await tx.select().from(flows).where(eq(flows.id, agent.flowId));
    if (!flow) throw new Error(`el agente ${agent.id} apunta a un flujo que no existe`);
    if (!flow.active) throw new HttpError(409, 'conflict', `El flujo ${flow.name} está inactivo`);
    const [project] = await tx.select().from(projects).where(eq(projects.id, input.projectId));
    if (!project) throw new HttpError(400, 'invalid_request', 'El proyecto no existe');
    if (!project.active) {
      throw new HttpError(409, 'conflict', `El proyecto ${project.name} está inactivo`);
    }

    const version = await latestFlowVersion(tx, flow.id);
    if (!version) throw new Error(`el flujo ${flow.id} no tiene versiones`);
    const checked = await checkFlowDefinition(tx, version.definition);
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
      if (step.type !== 'agent' || Object.hasOwn(resolved.agents, step.config.agent)) continue;
      const [stepAgent] = await tx.select().from(agents).where(eq(agents.name, step.config.agent));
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
    const branchProblem = workBranchProblem(branchName, project);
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

/** Tope del mensaje de una Entrega. Slack corta los textos mucho más arriba. */
const MAX_DELIVERY_CHARS = 11_000;

/**
 * Un paso Entrega: deja armado el mensaje para el hilo. No usa runner ni habla con Slack: el
 * paso termina aquí, y quien publica los avisos (`slack/notifier.ts`) lo lleva al hilo por
 * sondeo. Los campos de salidas anteriores entran como dato, escapados. En un flujo que no
 * nació en Slack no hay hilo: el texto queda solo en la salida del paso.
 */
async function runDelivery(
  tx: DbOrTx,
  flowRun: FlowRunRow,
  step: Extract<FlowStep, { type: 'delivery' }>,
  outputs: ReadonlyMap<string, FlowOutputValue>,
): Promise<void> {
  const [row] = await tx
    .insert(flowRunSteps)
    .values({ flowRunId: flowRun.id, stepKey: step.key, type: step.type })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  if (step.config.kind === 'files') {
    // `createFlowRun` ya lo rechaza; esto cubre una versión guardada antes de esa regla.
    await closeStep(tx, row, 'failed', { error: 'Todavía no se pueden entregar archivos' });
    return;
  }
  const rendered =
    step.config.text === undefined
      ? ''
      : renderFlowText(step.config.text, outputs, escapeSlackText);
  const parts =
    step.config.kind === 'branch' ? [rendered, `Branch: \`${flowRun.branchName}\``] : [rendered];
  let text = parts.filter((part) => part.trim() !== '').join('\n\n');
  if (text.length > MAX_DELIVERY_CHARS) text = `${text.slice(0, MAX_DELIVERY_CHARS)}…`;
  await closeStep(tx, row, 'succeeded', {
    output: {
      kind: step.config.kind,
      text,
      ...(step.config.kind === 'branch' ? { branch: flowRun.branchName } : {}),
    },
  });
}

/** Tope del texto de una Pregunta: el de un bloque de texto de Slack. */
const MAX_QUESTION_CHARS = 2900;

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
  let text = renderFlowText(step.config.text, outputs, escapeSlackText);
  if (text.length > MAX_QUESTION_CHARS) text = `${text.slice(0, MAX_QUESTION_CHARS)}…`;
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

/** Un paso Agente: una ejecución normal, con la versión que quedó registrada en el flujo. */
async function startAgentStep(
  tx: Tx,
  flowRun: FlowRunRow,
  step: Extract<FlowStep, { type: 'agent' }>,
  outputs: ReadonlyMap<string, FlowOutputValue>,
): Promise<void> {
  const input = selectFlowStepInputs(step.inputs, flowRun.instruction, outputs);
  const [row] = await tx
    .insert(flowRunSteps)
    .values({ flowRunId: flowRun.id, stepKey: step.key, type: step.type, input: { ...input } })
    .returning();
  if (!row) throw new Error('no se pudo registrar el paso');
  const resolved = Object.hasOwn(flowRun.resolved.agents, step.config.agent)
    ? flowRun.resolved.agents[step.config.agent]
    : undefined;
  if (resolved === undefined) {
    await closeStep(tx, row, 'failed', {
      error: `La ejecución del flujo no registró la versión del agente ${step.config.agent}`,
    });
    return;
  }
  try {
    const run = await createRun(tx, {
      agentId: resolved.agentId,
      projectId: flowRun.projectId,
      // Los insumos viajan como dato: `buildRunPrompt` los pone entre las marcas del pedido.
      instruction: buildFlowStepInstruction(input),
      origin: flowRun.origin,
      requestedByUserId: flowRun.requestedByUserId,
      repoAccess: step.config.repoAccess,
      workBranch: flowRun.branchName,
      resolved: {
        agentVersionId: resolved.agentVersionId,
        skillVersionIds: resolved.skills.map((skill) => skill.skillVersionId),
      },
      flowRunStepId: row.id,
    });
    await tx.update(flowRunSteps).set({ runId: run.id }).where(eq(flowRunSteps.id, row.id));
    await addEvent(tx, flowRun.id, 'step', { step: step.key, status: 'running', runId: run.id });
  } catch (error) {
    // Agente o proyecto desactivados a mitad del flujo, o un branch que dejó de valer.
    if (!(error instanceof HttpError)) throw error;
    await closeStep(tx, row, 'failed', { error: error.message });
  }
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
      if (row.status !== 'running' || row.runId === null) continue;
      const [run] = await tx
        .select({ status: runs.status, error: runs.error, output: runs.output })
        .from(runs)
        .where(eq(runs.id, row.runId));
      const status = run ? STEP_STATUS_OF_RUN[run.status] : 'failed';
      if (status === undefined) continue;
      await closeStep(tx, row, status, {
        output: run?.output ?? null,
        error: run ? run.error : 'La ejecución del paso ya no existe',
      });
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
    // El flujo deja de esperar respuestas en cuanto hay otra cosa que hacer. De la espera solo
    // se sale hacia `running`, a cancelar o a vencer.
    if (
      flowRun.status === 'waiting_answer' &&
      closing?.to !== 'timed_out' &&
      (closing !== null || !onlyQuestions)
    ) {
      flowRun = await transitionFlow(tx, flowRun, 'running', {
        reason: closing?.reason ?? 'la pregunta se cerró',
      });
    }
    if (closing !== null) {
      if (active.length === 0) {
        return transitionFlow(tx, flowRun, closing.to, { error: closing.error });
      }
      let closedNow = false;
      for (const row of active) {
        if (isOpenQuestion(row)) {
          // Una pregunta abierta se cierra aquí mismo: no hay runner que esperar.
          await closeQuestion(tx, row, 'cancelled', {}, { reason: closing.reason });
          closedNow = true;
          continue;
        }
        closedNow = (await cancelStepRun(tx, row, closing.reason, actorUserId)) || closedNow;
      }
      if (closedNow) continue;
      return flowRun; // falta que el runner elimine los sandboxes
    }

    // 3. Qué pasos están abiertos y cuáles pueden arrancar ya.
    const done = new Set(rows.map((row) => row.stepKey));
    const outputs = new Map<string, FlowOutputValue>();
    const opened = new Set<string>([first.key]);
    for (const row of rows) {
      if (row.status !== 'succeeded') continue;
      const step = byKey.get(row.stepKey);
      if (!step) continue;
      if (step.type === 'condition') {
        for (const key of conditionStepOutputSchema.parse(row.output).next) opened.add(key);
      } else {
        for (const key of step.next) opened.add(key);
        if (row.output !== null) outputs.set(row.stepKey, row.output);
      }
    }
    const waiting = definition.steps
      .map((step) => step.key)
      .filter((key, index, keys) => keys.indexOf(key) === index)
      .filter((key) => opened.has(key) && !done.has(key));
    if (waiting.length === 0 && active.length === 0) {
      return transitionFlow(tx, flowRun, 'succeeded', { error: null });
    }
    const live = [...waiting, ...active.map((row) => row.stepKey)];
    const startable = waiting.filter(
      (key) => !live.some((other) => other !== key && (reach.get(other)?.has(key) ?? false)),
    );

    // El tope de costo se mira entre pasos: no corta uno en marcha, impide arrancar otro.
    const overCost = flowRun.maxCostUsd !== null && (flowRun.costUsd ?? 0) >= flowRun.maxCostUsd;
    let started = false;
    let blockedByCost = false;
    let writerActive = active.some((row) => writes(row.stepKey));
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
        await startAgentStep(tx, flowRun, step, outputs);
        writerActive ||= step.config.repoAccess === 'write';
        started = true;
      } else if (step.type === 'delivery') {
        await runDelivery(tx, flowRun, step, outputs);
        started = true;
      } else if (step.type === 'question') {
        await startQuestion(tx, flowRun, step, outputs, now);
        started = true;
      } else {
        // `createFlowRun` ya los rechaza; esto cubre una versión guardada antes de esa regla.
        const [row] = await tx
          .insert(flowRunSteps)
          .values({ flowRunId: flowRun.id, stepKey: step.key, type: step.type })
          .returning();
        if (!row) throw new Error('no se pudo registrar el paso');
        await closeStep(tx, row, 'failed', {
          error: `Los pasos de tipo ${FLOW_STEP_TYPE_LABELS[step.type]} todavía no se pueden ejecutar`,
        });
        started = true;
      }
    }
    if (started) continue;
    if (active.length > 0) {
      // Lo único en marcha son preguntas abiertas: el flujo espera una respuesta.
      if (onlyQuestions && flowRun.status === 'running') {
        return transitionFlow(tx, flowRun, 'waiting_answer');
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
