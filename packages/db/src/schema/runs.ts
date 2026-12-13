import { ACTIVE_RUN_STATUSES, WORK_BRANCH_PREFIX, type RunVerification } from '@code-mill/core';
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
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { users } from './admin.js';
import { agentVersions, agents } from './agents.js';
import { createdAt, primaryId, updatedAt } from './columns.js';
import { repoAccessEnum, runKindEnum, runOriginEnum, runStatusEnum } from './enums.js';
import { flowRunSteps } from './flow-runs.js';
import { projectRepos, projects } from './projects.js';
import { runners } from './runners.js';
import { skillVersions } from './skills.js';

// Lista literal para el predicado de los índices parciales: Postgres no acepta parámetros ahí.
const activeStatuses = sql.raw(ACTIVE_RUN_STATUSES.map((status) => `'${status}'`).join(', '));

export const runs = pgTable(
  'runs',
  {
    id: primaryId(),
    /** `agent`: un agente en un sandbox. `recording`: un paso Grabación, en el host, sin agente. */
    kind: runKindEnum('kind').notNull().default('agent'),
    agentId: uuid('agent_id').references(() => agents.id, { onDelete: 'restrict' }),
    /** Versión exacta del agente con la que corre o corrió. Vacía en una grabación. */
    agentVersionId: uuid('agent_version_id'),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'restrict' }),
    /**
     * Repo del proyecto sobre el que trabaja. Se fija al crearla: cambiar después el repo
     * principal del proyecto no mueve una ejecución que ya existe.
     */
    repoId: uuid('repo_id').notNull(),
    origin: runOriginEnum('origin').notNull(),
    /** Lo que pidió el usuario. Es un dato para el prompt; nunca se ejecuta en el host. */
    instruction: text('instruction').notNull(),
    status: runStatusEnum('status').notNull().default('queued'),
    /** `write`: al terminar, el runner sube el trabajo a `workBranch`. Por defecto solo lee. */
    repoAccess: repoAccessEnum('repo_access').notNull().default('read'),
    /** Branch `code-mill/<id>` sobre el que trabaja. Vacío: el branch base, solo lectura. */
    workBranch: text('work_branch'),
    slackChannelId: text('slack_channel_id'),
    slackThreadTs: text('slack_thread_ts'),
    slackUserId: text('slack_user_id'),
    /** Cuándo se publicó el final en el hilo de Slack. Vacío: todavía falta publicarlo. */
    slackReportedAt: timestamp('slack_reported_at', { withTimezone: true }),
    /** Usuario del panel que la lanzó, si vino del panel o de la API. */
    requestedByUserId: uuid('requested_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    runnerId: uuid('runner_id').references(() => runners.id, { onDelete: 'set null' }),
    /** Veces que un runner la reclamó. Sube si vuelve a la cola porque su runner se perdió. */
    attempt: integer('attempt').notNull().default(0),
    /**
     * Cuántos eventos del runner se aceptaron en el intento actual. Con esto un lote reenviado
     * tras un fallo de red no se guarda dos veces.
     */
    runnerEventCursor: integer('runner_event_cursor').notNull().default(0),
    error: text('error'),
    costUsd: numeric('cost_usd', { precision: 12, scale: 6, mode: 'number' }),
    /**
     * Paso de una ejecución de flujo al que pertenece. Vacío: es una ejecución suelta. Las de
     * un flujo no llevan columnas de Slack: quien publica es el flujo.
     */
    flowRunStepId: uuid('flow_run_step_id').references((): AnyPgColumn => flowRunSteps.id, {
      onDelete: 'restrict',
    }),
    /** Salida estructurada del paso, ya validada contra su esquema. */
    output: jsonb('output').$type<Record<string, unknown>>(),
    /**
     * Resultado de los comandos de verificación de un paso que escribe (fase V1), tal como lo
     * informó el runner y ya validado. Vacío: el paso no declara verificación o no llegó a ella.
     */
    verification: jsonb('verification').$type<RunVerification>(),
    /**
     * Prueba que graba una ejecución `recording`, relativa a la carpeta de pruebas de la receta
     * del runner. Es un dato: el runner la valida antes de ejecutar nada.
     */
    recordingTest: text('recording_test'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
  },
  (t) => [
    // La versión registrada tiene que ser del agente registrado.
    foreignKey({
      name: 'runs_agent_version_fk',
      columns: [t.agentId, t.agentVersionId],
      foreignColumns: [agentVersions.agentId, agentVersions.id],
    }).onDelete('restrict'),
    // El agente de una ejecución es del proyecto de la ejecución (con `agent_id` nulo no aplica).
    foreignKey({
      name: 'runs_project_agent_fk',
      columns: [t.projectId, t.agentId],
      foreignColumns: [agents.projectId, agents.id],
    }).onDelete('restrict'),
    // El repo es del mismo proyecto que la ejecución.
    foreignKey({
      name: 'runs_project_repo_fk',
      columns: [t.projectId, t.repoId],
      foreignColumns: [projectRepos.projectId, projectRepos.id],
    }).onDelete('restrict'),
    // Regla 3: una sola ejecución activa por hilo de Slack y por agente.
    uniqueIndex('runs_one_active_per_slack_thread_agent')
      .on(t.slackChannelId, t.slackThreadTs, t.agentId)
      .where(sql`${t.slackThreadTs} is not null and ${t.status} in (${activeStatuses})`),
    check(
      'runs_slack_thread_complete',
      sql`(${t.slackChannelId} is null) = (${t.slackThreadTs} is null)`,
    ),
    // El paso de un flujo nacido en Slack hereda el origen, pero el hilo lo lleva el flujo.
    check(
      'runs_slack_origin_has_thread',
      sql`${t.origin} <> 'slack' or ${t.slackThreadTs} is not null or ${t.flowRunStepId} is not null`,
    ),
    // Regla 11: lo que escribe tiene su branch, y ese branch siempre lleva el prefijo.
    check(
      'runs_write_has_work_branch',
      sql`${t.repoAccess} <> 'write' or ${t.workBranch} is not null`,
    ),
    check(
      'runs_work_branch_prefix',
      sql`${t.workBranch} is null or ${t.workBranch} like ${sql.raw(`'${WORK_BRANCH_PREFIX}_%'`)}`,
    ),
    check(
      'runs_flow_step_without_slack',
      sql`${t.flowRunStepId} is null or ${t.slackThreadTs} is null`,
    ),
    // Regla 4 y regla 10: una ejecución de agente lleva su versión exacta; una grabación no
    // tiene agente, nombra su prueba, solo lee y siempre es un paso de un flujo. Desde la fase
    // 21 puede llevar el branch del requerimiento: graba lo que escribió un agente.
    check(
      'runs_kind_shape',
      sql`(${t.kind} = 'agent' and ${t.agentId} is not null and ${t.agentVersionId} is not null and ${t.recordingTest} is null) or (${t.kind} = 'recording' and ${t.agentId} is null and ${t.agentVersionId} is null and ${t.recordingTest} is not null and ${t.repoAccess} = 'read' and ${t.flowRunStepId} is not null)`,
    ),
    check('runs_cost_not_negative', sql`${t.costUsd} is null or ${t.costUsd} >= 0`),
    // Reclamo de la cola: la más antigua en espera.
    index('runs_queue_idx')
      .on(t.kind, t.createdAt)
      .where(sql`${t.status} = 'queued'`),
    // Conteo de activas para la concurrencia global y por runner.
    index('runs_active_idx')
      .on(t.runnerId)
      .where(sql`${t.status} in (${activeStatuses})`),
    index('runs_created_at_idx').on(t.createdAt),
    index('runs_agent_id_idx').on(t.agentId),
    index('runs_project_id_idx').on(t.projectId),
    index('runs_flow_run_step_id_idx').on(t.flowRunStepId),
  ],
);

/** Regla 4: versión exacta de cada skill que recibió la ejecución, ya resuelta "la última". */
export const runSkills = pgTable(
  'run_skills',
  {
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    skillVersionId: uuid('skill_version_id')
      .notNull()
      .references(() => skillVersions.id, { onDelete: 'restrict' }),
  },
  (t) => [primaryKey({ columns: [t.runId, t.skillVersionId] })],
);

export const runEvents = pgTable(
  'run_events',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    /** Orden dentro de la ejecución, desde 1. */
    seq: integer('seq').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    unique('run_events_run_seq_unique').on(t.runId, t.seq),
    check('run_events_seq_positive', sql`${t.seq} > 0`),
  ],
);

export const runArtifacts = pgTable(
  'run_artifacts',
  {
    id: primaryId(),
    runId: uuid('run_id')
      .notNull()
      .references(() => runs.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    contentType: text('content_type').notNull().default('application/octet-stream'),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    /** Clave del contenido en el almacén de artefactos (`ARTIFACTS_DIR`): `<ejecución>/<uuid>`. */
    storageKey: text('storage_key').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    unique('run_artifacts_run_name_unique').on(t.runId, t.name),
    check('run_artifacts_size_not_negative', sql`${t.sizeBytes} >= 0`),
  ],
);
