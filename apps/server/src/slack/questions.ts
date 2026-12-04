import {
  SLACK_STATUS_PREFIX,
  escapeSlackText,
  questionStepInputSchema,
  questionStepOutputSchema,
  type FlowRunStep,
  type QuestionStepInput,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, eq, isNull } from 'drizzle-orm';
import { stepFailure } from '../flows/service.js';
import type { SlackApi, SlackBlock } from './api.js';

/*
 * Cómo se ve en Slack un paso Pregunta: el mensaje con sus botones mientras está abierta, y el
 * mismo mensaje sin botones, diciendo qué se eligió y quién, cuando se cierra.
 *
 * El botón lleva el valor de su opción y el bloque, la fila del paso. Al volver, ninguno de los
 * dos se da por bueno: `handler.ts` busca el paso y `answerFlowQuestion` compara el valor con
 * las opciones guardadas.
 */

const { flowRunSteps } = schema;

const QUESTION_BLOCK_PREFIX = 'cm_question:';
const ANSWER_ACTION_PREFIX = 'cm_answer_';
/** Las acciones que `bolt.ts` escucha: los botones de una pregunta. */
export const QUESTION_ACTION_PATTERN = /^cm_answer_\d+$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLACK_USER_ID = /^[UW][A-Z0-9]{2,20}$/;

/** La fila del paso que nombra el bloque de un botón, o `null` si no es de una pregunta. */
export function questionStepIdOf(blockId: string): string | null {
  if (!blockId.startsWith(QUESTION_BLOCK_PREFIX)) return null;
  const id = blockId.slice(QUESTION_BLOCK_PREFIX.length);
  return UUID.test(id) ? id : null;
}

const section = (text: string): SlackBlock => ({
  type: 'section',
  text: { type: 'mrkdwn', text },
});

/** El mensaje de una pregunta abierta: su texto y un botón por opción. */
export function openQuestionBlocks(stepId: string, input: QuestionStepInput): SlackBlock[] {
  return [
    section(input.text),
    {
      type: 'actions',
      block_id: `${QUESTION_BLOCK_PREFIX}${stepId}`,
      elements: input.options.map((option, index) => ({
        type: 'button',
        action_id: `${ANSWER_ACTION_PREFIX}${index}`,
        text: { type: 'plain_text', text: option.label, emoji: true },
        value: option.value,
      })),
    },
  ];
}

type ClosedStep = Pick<
  FlowRunStep,
  'status' | 'stepKey' | 'type' | 'input' | 'output' | 'error' | 'answeredBySlackUserId'
>;

interface ClosedQuestion {
  /** El texto de la pregunta, o vacío si la fila no lo tiene. */
  question: string;
  /** Cómo se cerró, para poner debajo de la pregunta en lugar de los botones. */
  line: string;
  /** Aviso aparte en el hilo, además de actualizar el mensaje. */
  notice: string | null;
  /** Aviso si no hay mensaje que actualizar (la pregunta nunca llegó a publicarse). */
  fallbackNotice: string | null;
}

/** Qué decir de una pregunta que ya se cerró. */
export function describeClosedQuestion(step: ClosedStep): ClosedQuestion {
  const input = questionStepInputSchema.safeParse(step.input);
  const question = input.success ? input.data.text : '';
  if (step.status === 'succeeded') {
    const output = questionStepOutputSchema.safeParse(step.output);
    const value = output.success ? output.data.respuesta : '';
    const option = input.success
      ? input.data.options.find((candidate) => candidate.value === value)
      : undefined;
    const label = escapeSlackText(option?.label ?? value);
    if (output.success && output.data.via === 'default') {
      const notice = `${SLACK_STATUS_PREFIX} Nadie respondió la pregunta a tiempo. Sigo con la opción por defecto: "${label}".`;
      return {
        question,
        line: `⏱️ Nadie respondió a tiempo. Se tomó la opción por defecto: *${label}*`,
        notice,
        fallbackNotice: notice,
      };
    }
    const user = step.answeredBySlackUserId;
    const who = user !== null && SLACK_USER_ID.test(user) ? `<@${user}>` : 'alguien del hilo';
    return {
      question,
      line: `✅ *${label}* · respondió ${who}`,
      notice: null,
      fallbackNotice: `${SLACK_STATUS_PREFIX} Respuesta registrada: "${label}" (${who}).`,
    };
  }
  if (step.status === 'timed_out') {
    const notice = `${SLACK_STATUS_PREFIX} ${escapeSlackText(stepFailure(step))}.`;
    return { question, line: '⏱️ Venció sin respuesta', notice, fallbackNotice: notice };
  }
  if (step.status === 'failed') {
    const notice = `${SLACK_STATUS_PREFIX} ${escapeSlackText(stepFailure(step))}`;
    return { question, line: 'Pregunta cerrada sin respuesta', notice, fallbackNotice: notice };
  }
  // Cancelada: el flujo se canceló, falló o venció. De eso avisa el final del flujo.
  return {
    question,
    line: 'Pregunta cerrada sin respuesta',
    notice: null,
    fallbackNotice: null,
  };
}

/** Reemplaza el mensaje de una pregunta cerrada: ya sin botones, con lo que pasó. */
export async function updateClosedQuestionMessage(
  api: SlackApi,
  step: ClosedStep,
  channel: string,
  ts: string,
): Promise<void> {
  const closed = describeClosedQuestion(step);
  await api.updateMessage({
    channel,
    ts,
    text: [closed.question, closed.line].filter((part) => part !== '').join('\n\n'),
    blocks: [
      ...(closed.question === '' ? [] : [section(closed.question)]),
      { type: 'context', elements: [{ type: 'mrkdwn', text: closed.line }] },
    ],
  });
}

export interface QuestionReflectContext {
  db: Db;
  log: { warn(data: object, message: string): void };
}

/**
 * Lleva al hilo el cierre de una pregunta: quita los botones del mensaje, dice qué se eligió y
 * quién y, si venció, lo avisa aparte. Marca antes de publicar, como los demás avisos, para que
 * solo lo haga uno. `false` si Slack falló y hay que reintentar.
 */
export async function reflectClosedQuestion(
  context: QuestionReflectContext,
  api: SlackApi,
  step: FlowRunStep,
  thread: { channel: string; threadTs: string },
): Promise<boolean> {
  const [claimed] = await context.db
    .update(flowRunSteps)
    .set({ slackReportedAt: new Date() })
    .where(and(eq(flowRunSteps.id, step.id), isNull(flowRunSteps.slackReportedAt)))
    .returning();
  if (!claimed) return true; // otro ya lo hizo
  const closed = describeClosedQuestion(claimed);
  let updated = false;
  if (claimed.slackMessageTs !== null) {
    try {
      await updateClosedQuestionMessage(api, claimed, thread.channel, claimed.slackMessageTs);
      updated = true;
    } catch (error) {
      // El mensaje pudo borrarse. Los botones que queden ya no cuentan: el paso está cerrado.
      context.log.warn(
        { err: error, flowRunId: step.flowRunId, step: step.stepKey },
        'slack: no se pudo actualizar el mensaje de una pregunta',
      );
    }
  }
  const notice = updated ? closed.notice : closed.fallbackNotice;
  if (notice === null) return true;
  try {
    await api.postMessage({ channel: thread.channel, threadTs: thread.threadTs, text: notice });
    return true;
  } catch (error) {
    context.log.warn(
      { err: error, flowRunId: step.flowRunId, step: step.stepKey },
      'slack: no se pudo publicar el cierre de una pregunta',
    );
    await context.db
      .update(flowRunSteps)
      .set({ slackReportedAt: null })
      .where(eq(flowRunSteps.id, step.id));
    return false;
  }
}
