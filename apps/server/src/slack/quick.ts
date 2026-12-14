import { QUICK_REPLIES_MAX, QUICK_REPLY_PATTERN } from '@code-mill/core';
import type { SlackBlock } from './api.js';

/*
 * Botones que no son una pregunta de un flujo: las respuestas rápidas con que un agente termina
 * ("publicar", "ok") y el aviso de un paso atascado ("seguir esperando", "cancelar").
 *
 * El bloque dice de qué se trata (`cm_quick:<tipo>:<id>`) y el botón lleva el valor. Al volver,
 * nada se da por bueno: `handler.ts` busca la ejecución o el flujo, comprueba que sean de este
 * agente y canal y que quien pulsa esté permitido. Una respuesta rápida se publica como si la
 * hubiera escrito quien pulsa, y sigue el camino de cualquier mensaje.
 */

const QUICK_BLOCK_PREFIX = 'cm_quick:';
const QUICK_ACTION_PREFIX = 'cm_quick_';
/** Las acciones que `bolt.ts` escucha además de las de una pregunta. */
export const QUICK_ACTION_PATTERN = /^cm_quick_\d+$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type QuickKind = 'say' | 'stall';
export const STALL_VALUES = { wait: 'seguir', cancel: 'cancelar' } as const;

export function parseQuickBlockId(blockId: string): { kind: QuickKind; id: string } | null {
  if (!blockId.startsWith(QUICK_BLOCK_PREFIX)) return null;
  const [kind, id, ...extra] = blockId.slice(QUICK_BLOCK_PREFIX.length).split(':');
  if ((kind !== 'say' && kind !== 'stall') || id === undefined || extra.length > 0) return null;
  return UUID.test(id) ? { kind, id } : null;
}

const section = (text: string): SlackBlock => ({
  type: 'section',
  text: { type: 'mrkdwn', text },
});

function buttons(
  kind: QuickKind,
  id: string,
  items: readonly { value: string; label: string }[],
): SlackBlock {
  return {
    type: 'actions',
    block_id: `${QUICK_BLOCK_PREFIX}${kind}:${id}`,
    elements: items.slice(0, QUICK_REPLIES_MAX).map((item, index) => ({
      type: 'button',
      action_id: `${QUICK_ACTION_PREFIX}${index}`,
      text: { type: 'plain_text', text: item.label, emoji: true },
      value: item.value,
    })),
  };
}

/** Botones de respuesta rápida de la ejecución `runId`. Solo valen frases cortas y sencillas. */
export function quickReplyBlocks(runId: string, replies: readonly string[]): SlackBlock[] {
  const valid = replies.filter((reply) => QUICK_REPLY_PATTERN.test(reply));
  return [
    section('¿Cómo sigo? Pulsa una opción o escríbela en el hilo.'),
    buttons(
      'say',
      runId,
      valid.map((reply) => ({ value: reply, label: reply })),
    ),
  ];
}

/** Aviso de un paso que lleva mucho en marcha, con la decisión de seguir esperando o cancelar. */
export function stallBlocks(flowRunId: string, text: string): SlackBlock[] {
  return [
    section(text),
    buttons('stall', flowRunId, [
      { value: STALL_VALUES.wait, label: 'Seguir esperando' },
      { value: STALL_VALUES.cancel, label: 'Cancelar el flujo' },
    ]),
  ];
}

/** El mismo mensaje ya atendido: sin botones y con lo que se decidió. */
export function answeredQuickBlocks(text: string, line: string): SlackBlock[] {
  return [section(text), { type: 'context', elements: [{ type: 'mrkdwn', text: line }] }];
}
