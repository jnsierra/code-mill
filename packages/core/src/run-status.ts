import { z } from 'zod';

/**
 * Estados de una ejecución.
 *
 * - `queued`: en cola, esperando a que un runner la reclame.
 * - `preparing`: un runner la reclamó y está creando el sandbox.
 * - `running`: el motor está trabajando dentro del sandbox.
 * - `cancelling`: se pidió cancelar; el runner aún no confirmó que eliminó el sandbox.
 * - `succeeded`, `failed`, `cancelled`, `timed_out`: finales.
 */
export const RUN_STATUSES = [
  'queued',
  'preparing',
  'running',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export const runStatusSchema = z.enum(RUN_STATUSES);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** Estados que cuentan como "ejecución activa" (ocupan el hilo de Slack y la concurrencia). */
export const ACTIVE_RUN_STATUSES = [
  'queued',
  'preparing',
  'running',
  'cancelling',
] as const satisfies readonly RunStatus[];

/** Estados finales: de aquí no se sale. */
export const TERMINAL_RUN_STATUSES = [
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const satisfies readonly RunStatus[];

/**
 * Transiciones válidas. Las que vuelven a `queued` existen para la recuperación: si el runner
 * deja de latir, su ejecución regresa a la cola.
 */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = {
  queued: ['preparing', 'cancelled'],
  preparing: ['running', 'failed', 'timed_out', 'cancelling', 'queued'],
  running: ['succeeded', 'failed', 'timed_out', 'cancelling', 'queued'],
  cancelling: ['cancelled', 'failed'],
  succeeded: [],
  failed: [],
  cancelled: [],
  timed_out: [],
};

export function isActiveRunStatus(status: RunStatus): boolean {
  return (ACTIVE_RUN_STATUSES as readonly RunStatus[]).includes(status);
}

export function isTerminalRunStatus(status: RunStatus): boolean {
  return (TERMINAL_RUN_STATUSES as readonly RunStatus[]).includes(status);
}

export function canTransitionRun(from: RunStatus, to: RunStatus): boolean {
  return RUN_TRANSITIONS[from].includes(to);
}

export class InvalidRunTransitionError extends Error {
  constructor(
    readonly from: RunStatus,
    readonly to: RunStatus,
  ) {
    super(`Transición de ejecución inválida: ${from} → ${to}`);
    this.name = 'InvalidRunTransitionError';
  }
}

export function assertRunTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransitionRun(from, to)) throw new InvalidRunTransitionError(from, to);
}
