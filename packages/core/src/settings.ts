import { z } from 'zod';

/**
 * Ajustes globales. Cada uno es una fila de la tabla `settings`: la clave es el nombre del campo
 * y el valor se guarda como JSON.
 */
export const settingsSchema = z.object({
  /** Tope global de ejecuciones simultáneas entre todos los runners. */
  max_concurrent_runs: z.number().int().min(1),
  /** Pausa general: con `true` ningún runner reclama ejecuciones nuevas. */
  paused: z.boolean(),
});
export type Settings = z.infer<typeof settingsSchema>;
export type SettingKey = keyof Settings;

/** Valores con los que arranca una base nueva. 4 es lo que la fase 0 midió para el Mac de 32 GB. */
export const DEFAULT_SETTINGS: Settings = {
  max_concurrent_runs: 4,
  paused: false,
};
