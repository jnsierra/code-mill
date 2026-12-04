import { z } from 'zod';

/**
 * Estados de una ejecución de flujo.
 *
 * - `running`: hay un paso en marcha o listo para arrancar.
 * - `waiting_answer`: hay una Pregunta abierta en el hilo.
 * - `waiting_emulator`: lo único pendiente es una grabación en cola.
 * - `cancelling`: se pidió cancelar; falta que termine la ejecución activa.
 * - `succeeded`, `failed`, `cancelled`, `timed_out`: finales.
 *
 * `waiting_answer` lo usa el paso Pregunta: el flujo queda así mientras lo único en marcha sean
 * preguntas abiertas. `waiting_emulator` llega con el paso Grabación.
 */
export const FLOW_RUN_STATUSES = [
  'running',
  'waiting_answer',
  'waiting_emulator',
  'cancelling',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export const flowRunStatusSchema = z.enum(FLOW_RUN_STATUSES);
export type FlowRunStatus = z.infer<typeof flowRunStatusSchema>;

export const ACTIVE_FLOW_RUN_STATUSES = [
  'running',
  'waiting_answer',
  'waiting_emulator',
  'cancelling',
] as const satisfies readonly FlowRunStatus[];

export const TERMINAL_FLOW_RUN_STATUSES = [
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const satisfies readonly FlowRunStatus[];

export const FLOW_RUN_TRANSITIONS: Readonly<Record<FlowRunStatus, readonly FlowRunStatus[]>> = {
  running: ['waiting_answer', 'waiting_emulator', 'cancelling', 'succeeded', 'failed', 'timed_out'],
  waiting_answer: ['running', 'cancelling', 'timed_out'],
  waiting_emulator: ['running', 'cancelling', 'timed_out'],
  cancelling: ['cancelled', 'failed'],
  succeeded: [],
  failed: [],
  cancelled: [],
  timed_out: [],
};

export function isTerminalFlowRunStatus(status: FlowRunStatus): boolean {
  return (TERMINAL_FLOW_RUN_STATUSES as readonly FlowRunStatus[]).includes(status);
}

export function canTransitionFlowRun(from: FlowRunStatus, to: FlowRunStatus): boolean {
  return FLOW_RUN_TRANSITIONS[from].includes(to);
}

export class InvalidFlowRunTransitionError extends Error {
  constructor(
    readonly from: FlowRunStatus,
    readonly to: FlowRunStatus,
  ) {
    super(`Transición de ejecución de flujo inválida: ${from} → ${to}`);
    this.name = 'InvalidFlowRunTransitionError';
  }
}

export function assertFlowRunTransition(from: FlowRunStatus, to: FlowRunStatus): void {
  if (!canTransitionFlowRun(from, to)) throw new InvalidFlowRunTransitionError(from, to);
}

/**
 * Estados de un paso dentro de una ejecución de flujo. Un paso solo tiene fila desde que
 * arranca: uno al que el flujo todavía no llegó, o por el que no pasó, no tiene estado.
 */
export const FLOW_STEP_STATUSES = [
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export const flowStepStatusSchema = z.enum(FLOW_STEP_STATUSES);
export type FlowStepStatus = z.infer<typeof flowStepStatusSchema>;
