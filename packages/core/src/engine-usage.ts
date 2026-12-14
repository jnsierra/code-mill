import { z } from 'zod';
import { engineSchema } from './enums.js';

/*
 * Uso de las cuentas de IA, en modo pasivo: lo que Claude y Codex informan durante una ejecución
 * real. code-mill no consulta ninguna cuenta ni lee credenciales para saberlo.
 */

/** Estado de una ventana de límite. `unknown`: el motor dijo algo que no reconocemos. */
export const RATE_LIMIT_STATUSES = ['allowed', 'allowed_warning', 'rejected', 'unknown'] as const;
export const rateLimitStatusSchema = z.enum(RATE_LIMIT_STATUSES);
export type RateLimitStatus = z.infer<typeof rateLimitStatusSchema>;

/** Nombre de una ventana (`five_hour`, `seven_day`…): lo pone el motor, así que se acota. */
export const RATE_LIMIT_WINDOW_PATTERN = /^[a-z][a-z0-9_]{0,31}$/;

export const rateLimitWindowSchema = z.object({
  window: z.string().regex(RATE_LIMIT_WINDOW_PATTERN),
  status: rateLimitStatusSchema,
  /** Fracción usada, de 0 a 1. Vacía si el motor no la dio. */
  utilization: z.number().min(0).max(1).nullish(),
  /** Cuándo se reinicia la ventana, en segundos desde 1970. */
  resetsAt: z.number().int().min(0).nullish(),
});
export type RateLimitWindow = z.infer<typeof rateLimitWindowSchema>;

/** Payload del evento `rate_limit`: solo enumerados y números, nunca texto libre del motor. */
export const rateLimitPayloadSchema = z.object({
  windows: z.array(rateLimitWindowSchema).min(1).max(8),
});
export type RateLimitPayload = z.infer<typeof rateLimitPayloadSchema>;

/** Una ventana de una cuenta, tal como la guarda la base: lo último que se vio. */
export const engineUsageSchema = z.object({
  id: z.uuid(),
  /** Nombre del perfil de IA del runner. Vacío: el login global de `sbx`. */
  profile: z.string(),
  engine: engineSchema,
  window: z.string().min(1),
  status: rateLimitStatusSchema,
  utilization: z.number().nullable(),
  resetsAt: z.coerce.date().nullable(),
  observedAt: z.coerce.date(),
  runId: z.uuid().nullable(),
});
export type EngineUsage = z.infer<typeof engineUsageSchema>;

/** Una cuenta con lo último visto de cada motor. */
export const engineAccountUsageSchema = z.object({
  /** `null`: el login global de `sbx`. */
  profile: z.string().nullable(),
  engine: engineSchema,
  windows: z.array(
    engineUsageSchema.pick({
      window: true,
      status: true,
      utilization: true,
      resetsAt: true,
      observedAt: true,
    }),
  ),
});
export type EngineAccountUsage = z.infer<typeof engineAccountUsageSchema>;

export const engineUsageListResponseSchema = z.object({
  accounts: z.array(engineAccountUsageSchema),
});
export type EngineUsageListResponse = z.infer<typeof engineUsageListResponseSchema>;

/** Pasado este tiempo sin verla, una ventana se muestra como dato viejo. */
export const ENGINE_USAGE_STALE_HOURS = 6;
