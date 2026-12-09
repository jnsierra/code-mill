import type { FlowFeedbackCauseType, FlowFeedbackPiece } from '@code-mill/core';

/** El tipo de causa, como lo lee una persona. */
export const CAUSE_LABELS: Record<FlowFeedbackCauseType, string> = {
  'regla-en-conflicto': 'Una regla le ganó a otra',
  'dato-no-llego': 'Un dato no llegó o llegó resumido',
  'comprobacion-ausente': 'Nadie lo comprobó',
  'limite-del-sandbox': 'El sandbox no puede hacerlo',
  'no-determinada': 'No se pudo determinar',
};

/** Qué pieza cambiar, como se llama en el panel. */
export const PIECE_LABELS: Record<FlowFeedbackPiece, string> = {
  rol: 'Rol del agente',
  skill: 'Skill',
  flujo: 'Flujo',
  motor: 'code-mill',
  proyecto: 'Proyecto',
};

/** "paso (vuelta N)"; la vuelta solo se dice si no es la primera. */
export function lostStepLabel(step: { paso: string; vuelta: number }): string {
  return step.vuelta > 1 ? `${step.paso} (vuelta ${step.vuelta})` : step.paso;
}
