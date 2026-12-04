import type {
  FlowRunStatus,
  FlowRunStepView,
  FlowRunSummary,
  FlowStepStatus,
} from '@code-mill/core';
import { formatDuration, type StatusTone } from './runs.js';

export const FLOW_RUN_STATUS_LABELS: Record<FlowRunStatus, string> = {
  running: 'En curso',
  waiting_answer: 'Esperando respuesta',
  waiting_emulator: 'Esperando simulador',
  cancelling: 'Cancelando',
  succeeded: 'Terminado',
  failed: 'Fallido',
  cancelled: 'Cancelado',
  timed_out: 'Tiempo agotado',
};

/** Las esperas comparten tono con "en cola": el flujo no está trabajando. */
export const FLOW_RUN_STATUS_TONES: Record<FlowRunStatus, StatusTone> = {
  running: 'running',
  waiting_answer: 'queued',
  waiting_emulator: 'queued',
  cancelling: 'queued',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  timed_out: 'timeout',
};

export const FLOW_STEP_STATUS_LABELS: Record<FlowStepStatus, string> = {
  running: 'En curso',
  succeeded: 'Terminado',
  failed: 'Fallido',
  cancelled: 'Cancelado',
  timed_out: 'Tiempo agotado',
};

export const FLOW_STEP_STATUS_TONES: Record<FlowStepStatus, StatusTone> = {
  running: 'running',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  timed_out: 'timeout',
};

/** Cuánto lleva o cuánto duró el flujo completo, esperas incluidas. */
export function flowRunDuration(flowRun: FlowRunSummary, now: number): string {
  return formatDuration((flowRun.finishedAt?.getTime() ?? now) - flowRun.createdAt.getTime());
}

/**
 * Qué decir de un paso sin estado: mientras el flujo sigue, todavía puede tocarle; cuando el
 * flujo ya cerró, es que no pasó por él.
 */
export function idleStepLabel(flowFinished: boolean): string {
  return flowFinished ? 'No corrió' : 'Pendiente';
}

/**
 * El estado con que se pinta un paso. Una Revisión que llegó a su máximo con observaciones
 * sigue abierta mientras su pregunta lo esté, y termina como termine la pregunta.
 */
export function shownStepStatus(
  step: Pick<FlowRunStepView, 'status' | 'reviewQuestion'>,
): FlowStepStatus | null {
  return step.reviewQuestion?.status ?? step.status;
}

/**
 * Si el flujo tiene branch que mostrar. Solo sube un branch la ejecución de un paso que escribe
 * (`repoAccess: write`), y los pasos de la vista son los de la versión del flujo que corrió: sin
 * ninguno así, el branch nunca existió ni va a existir. Con el flujo abierto basta que exista
 * ese paso, porque puede tocarle; ya cerrado, tiene que haber corrido (una Condición pudo tomar
 * otra rama). La vista no sabe si el branch está en el remoto: un paso que escribe y corrió pudo
 * no dejar commits.
 */
export function flowRunWritesBranch(
  steps: Pick<FlowRunStepView, 'repoAccess' | 'status'>[],
  flowFinished: boolean,
): boolean {
  return steps.some(
    (step) => step.repoAccess === 'write' && (!flowFinished || step.status !== null),
  );
}
