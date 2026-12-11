import {
  ACTIVE_FLOW_RUN_STATUSES,
  WORK_BRANCH_PREFIX,
  type FlowRunResolved,
} from '@code-mill/core';
import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { agents } from './agents.js';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { flowRunStatusEnum, flowStepStatusEnum, runOriginEnum } from './enums.js';
import { flowVersions, flows } from './flows.js';
import { projects } from './projects.js';
import { runs } from './runs.js';

// Lista literal para el predicado del índice parcial: Postgres no acepta parámetros ahí.
const activeStatuses = sql.raw(ACTIVE_FLOW_RUN_STATUSES.map((status) => `'${status}'`).join(', '));

/** Una ejecución de un flujo: un requerimiento que recorre los pasos de una versión del flujo. */
export const flowRuns = pgTable(
  'flow_runs',
  {
    id: primaryId(),
    flowId: uuid('flow_id')
      .notNull()
      .references(() => flows.id, { onDelete: 'restrict' }),
    /** Versión exacta del flujo con la que corre o corrió. */
    flowVersionId: uuid('flow_version_id').notNull(),
    /** Agente de cara: el que tenía asignado el flujo. */
    agentId: uuid('agent_id')
      .notNull()
      .references(() => agents.id, { onDelete: 'restrict' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    origin: runOriginEnum('origin').notNull(),
    /** El pedido original. Es un dato para los prompts; nunca se ejecuta en el host. */
    instruction: text('instruction').notNull(),
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    status: flowRunStatusEnum('status').notNull().default('running'),
    /** Branch `code-mill/<id>` del requerimiento. Se fija al crear y no cambia. */
    branchName: text('branch_name').notNull(),
    /** Regla 4: versión exacta de cada agente y de cada skill, resuelta al crear. */
    resolved: jsonb('resolved').$type<FlowRunResolved>().notNull(),
    /** Suma del costo de los pasos. */
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }),
    /** Tope de costo; se comprueba entre pasos. Vacío: sin tope. */
    maxCostUsd: numeric('max_cost_usd', { precision: 12, scale: 6, mode: 'number' }),
    /** Hasta cuándo puede correr el flujo completo, esperas incluidas. */
    deadlineAt: timestamp('deadline_at', { withTimezone: true }).notNull(),
    error: text('error'),
    /** Hilo de Slack donde se pidió. Las ejecuciones de sus pasos no llevan estas columnas. */
    slackChannelId: text('slack_channel_id'),
    slackThreadTs: text('slack_thread_ts'),
    slackUserId: text('slack_user_id'),
    /** Cuándo se publicó el final en el hilo de Slack. Vacío: todavía falta publicarlo. */
    slackReportedAt: timestamp('slack_reported_at', { withTimezone: true }),
    /** Cuándo salió en el hilo el último informe de avance. Vacío: todavía ninguno. */
    slackProgressAt: timestamp('slack_progress_at', { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    // Regla 3: un solo flujo activo por hilo de Slack y por agente de cara.
    uniqueIndex('flow_runs_one_active_per_slack_thread_agent')
      .on(t.slackChannelId, t.slackThreadTs, t.agentId)
      .where(sql`${t.slackThreadTs} is not null and ${t.status} in (${activeStatuses})`),
    check(
      'flow_runs_slack_thread_complete',
      sql`(${t.slackChannelId} is null) = (${t.slackThreadTs} is null)`,
    ),
    check(
      'flow_runs_slack_origin_has_thread',
      sql`${t.origin} <> 'slack' or ${t.slackThreadTs} is not null`,
    ),
    // La versión registrada tiene que ser del flujo registrado.
    foreignKey({
      name: 'flow_runs_flow_version_fk',
      columns: [t.flowId, t.flowVersionId],
      foreignColumns: [flowVersions.flowId, flowVersions.id],
    }).onDelete('restrict'),
    // El flujo es del proyecto de la corrida. Del agente de cara no hay clave compuesta: una
    // corrida anterior a multi-proyecto pudo tener uno de otro proyecto y su historia no se
    // reescribe. Que una corrida nueva use un agente de cara de su proyecto lo valida el servicio.
    foreignKey({
      name: 'flow_runs_project_flow_fk',
      columns: [t.projectId, t.flowId],
      foreignColumns: [flows.projectId, flows.id],
    }).onDelete('restrict'),
    check(
      'flow_runs_branch_prefix',
      sql`${t.branchName} like ${sql.raw(`'${WORK_BRANCH_PREFIX}_%'`)}`,
    ),
    check('flow_runs_cost_not_negative', sql`${t.costUsd} is null or ${t.costUsd} >= 0`),
    check('flow_runs_max_cost_positive', sql`${t.maxCostUsd} is null or ${t.maxCostUsd} > 0`),
    check('flow_runs_resolved_object', sql`jsonb_typeof(${t.resolved}) = 'object'`),
    // El motor recorre las que siguen abiertas.
    index('flow_runs_active_idx')
      .on(t.createdAt)
      .where(sql`${t.status} in (${activeStatuses})`),
    index('flow_runs_created_at_idx').on(t.createdAt),
    index('flow_runs_agent_id_idx').on(t.agentId),
    index('flow_runs_project_id_idx').on(t.projectId),
  ],
);

/** Un paso que ya arrancó. Los pasos a los que el flujo no llegó no tienen fila. */
export const flowRunSteps = pgTable(
  'flow_run_steps',
  {
    id: primaryId(),
    flowRunId: uuid('flow_run_id')
      .notNull()
      .references(() => flowRuns.id, { onDelete: 'cascade' }),
    /** Clave del paso en la definición. */
    stepKey: text('step_key').notNull(),
    /** Vuelta del paso, desde 1. */
    iteration: integer('iteration').notNull().default(1),
    type: text('type').notNull(),
    status: flowStepStatusEnum('status').notNull().default('running'),
    /** Ejecución que corre el paso. Vacío si el paso no usa runner. */
    runId: uuid('run_id').references((): AnyPgColumn => runs.id, { onDelete: 'restrict' }),
    /** Lo que recibió: el pedido y las salidas de otros pasos. */
    input: jsonb('input').$type<Record<string, unknown>>(),
    output: jsonb('output').$type<Record<string, unknown>>(),
    error: text('error'),
    /** Cuándo se publicó en el hilo lo que el paso tenía que decir: una entrega o su fallo. */
    slackReportedAt: timestamp('slack_reported_at', { withTimezone: true }),
    /**
     * Pregunta: hasta cuándo espera la respuesta. Entrega de archivos: hasta cuándo espera a que
     * Slack los reciba.
     */
    waitingUntil: timestamp('waiting_until', { withTimezone: true }),
    /**
     * Pregunta: cuándo se publicó en el hilo. Vacío: todavía falta publicarla. Entrega de
     * archivos abierta: la subida está en marcha (se marca antes de subir).
     */
    slackAskedAt: timestamp('slack_asked_at', { withTimezone: true }),
    /** Pregunta: el mensaje de Slack que lleva los botones. */
    slackMessageTs: text('slack_message_ts'),
    /** Pregunta: usuario de Slack que respondió. Vacío si venció o se cerró sin respuesta. */
    answeredBySlackUserId: text('answered_by_slack_user_id'),
    /**
     * Pregunta: nombre de quien respondió, como lo dio Slack al responder. Vacío si no se pudo
     * obtener, o si la respuesta es anterior a esta columna: se muestra el identificador.
     */
    answeredBySlackUserName: text('answered_by_slack_user_name'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    unique('flow_run_steps_step_iteration_unique').on(t.flowRunId, t.stepKey, t.iteration),
    check('flow_run_steps_iteration_positive', sql`${t.iteration} > 0`),
    // Regla 6: toda espera tiene tiempo máximo. Una pregunta abierta no usa runner.
    check(
      'flow_run_steps_question_waits',
      sql`${t.type} <> 'question' or ${t.status} <> 'running' or (${t.waitingUntil} is not null and ${t.runId} is null)`,
    ),
    index('flow_run_steps_run_id_idx').on(t.runId),
  ],
);

/** Bitácora del flujo: cambios de estado del flujo y de sus pasos. */
export const flowRunEvents = pgTable(
  'flow_run_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    flowRunId: uuid('flow_run_id')
      .notNull()
      .references(() => flowRuns.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index('flow_run_events_flow_run_idx').on(t.flowRunId, t.id)],
);
