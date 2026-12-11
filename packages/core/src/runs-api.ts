import { z } from 'zod';
import { repoAccessSchema } from './branches.js';
import { runOriginSchema } from './enums.js';
import { runStatusSchema } from './run-status.js';
import { runSummarySchema, runnerSummarySchema } from './runner-protocol.js';

/*
 * API del panel para ejecuciones, tablero y ajustes.
 */

/**
 * Lanzar una ejecución. El proyecto lo pone la ruta (`/api/p/:projectId/runs`), no el cuerpo.
 * El panel dice `panel`; un cliente de la API, nada (queda `api`).
 */
export const launchRunRequestSchema = z.object({
  agentId: z.uuid(),
  instruction: z.string().trim().min(1, 'Escribe la instrucción').max(20_000),
  origin: z.enum(['panel', 'api']).default('api'),
  /** `write`: la ejecución trabaja en un branch `code-mill/<id>` nuevo y el runner lo sube. */
  repoAccess: repoAccessSchema.default('read'),
});
export type LaunchRunRequest = z.input<typeof launchRunRequestSchema>;

/** Filtros de la lista de ejecuciones. Las fechas acotan cuándo se creó. */
export const runListQuerySchema = z.object({
  status: runStatusSchema.optional(),
  origin: runOriginSchema.optional(),
  agentId: z.uuid().optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type RunListQuery = z.input<typeof runListQuerySchema>;

// ---------- Flujo en vivo (SSE) ----------

/**
 * `GET /api/p/:projectId/runs/:id/stream` es un flujo SSE. Cada evento de la ejecución llega como un mensaje
 * `run-event` cuyo `id` es su número de orden; al reconectar, el navegador envía ese número en
 * `Last-Event-ID` y el flujo sigue desde ahí. Cuando la ejecución termina y ya se envió todo,
 * llega `end` y el servidor cierra.
 */
export const RUN_STREAM_EVENT = 'run-event';
export const RUN_STREAM_END = 'end';

// ---------- Ajustes ----------

export const MAX_CONCURRENT_RUNS_LIMIT = 32;

/** Informe de avance en Slack: apagado (0) o entre un minuto y una hora. */
export const SLACK_PROGRESS_SECONDS_LIMITS = { min: 60, max: 3600 } as const;

export const settingsResponseSchema = z.object({
  settings: z.object({
    maxConcurrentRuns: z.number().int(),
    paused: z.boolean(),
    slackProgressSeconds: z.number().int(),
  }),
});
export type PanelSettings = z.infer<typeof settingsResponseSchema>['settings'];

export const updateSettingsRequestSchema = z
  .object({
    maxConcurrentRuns: z.number().int().min(1).max(MAX_CONCURRENT_RUNS_LIMIT),
    paused: z.boolean(),
    slackProgressSeconds: z
      .number()
      .int()
      .max(SLACK_PROGRESS_SECONDS_LIMITS.max)
      .refine((value) => value === 0 || value >= SLACK_PROGRESS_SECONDS_LIMITS.min, {
        error: `Pon 0 para apagarlo o al menos ${String(SLACK_PROGRESS_SECONDS_LIMITS.min)} segundos`,
      }),
  })
  .partial()
  .refine((value) => Object.keys(value).length > 0, { error: 'No hay nada que cambiar' });
export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

// ---------- Tablero ----------

export const dashboardQuerySchema = z.object({
  /** Desde cuándo se suma el costo: el panel envía la medianoche local. */
  since: z.coerce.date().optional(),
});

export const dashboardResponseSchema = z.object({
  paused: z.boolean(),
  maxConcurrentRuns: z.number().int(),
  /** Ejecuciones en manos de un runner (`preparing`, `running`, `cancelling`). */
  active: z.array(runSummarySchema),
  /** Ejecuciones esperando runner, la más antigua primero. */
  queued: z.array(runSummarySchema),
  queuedCount: z.number().int(),
  runners: z.array(runnerSummarySchema),
  today: z.object({
    since: z.coerce.date(),
    runs: z.number().int(),
    succeeded: z.number().int(),
    failed: z.number().int(),
    /** Suma de lo que informaron los motores. Codex no informa costo. */
    costUsd: z.number(),
  }),
});
export type DashboardResponse = z.infer<typeof dashboardResponseSchema>;
