import {
  SLACK_ACK_REACTION,
  SLACK_STATUS_PREFIX,
  buildChannelWithoutProjectText,
  buildFlowCommandsText,
  buildThreadInstruction,
  isSlackCancelText,
  QUICK_REPLY_PATTERN,
  escapeSlackText,
  isSlackStatusText,
  isTerminalFlowRunStatus,
  buildAgentOfAnotherProjectText,
  isTerminalRunStatus,
  matchQuestionOption,
  projectPanelPath,
  questionStepInputSchema,
  slackRequestText,
  type FlowRunStep,
  type QuestionOption,
  trimTrailingSlashes,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { buildProgressSnapshot } from './progress.js';
import { STALL_VALUES, parseQuickBlockId } from './quick.js';
import { answerFlowQuestion, createFlowRun, requestFlowCancel } from '../flows/service.js';
import { HttpError } from '../http-error.js';
import { createRun, requestCancel } from '../runs/service.js';
import type { SlackAction, SlackApi, SlackEnvelope } from './api.js';
import {
  questionStepIdOf,
  reflectClosedQuestion,
  updateClosedQuestionMessage,
} from './questions.js';

const {
  agents,
  flowRunSteps,
  flowRuns,
  projectSlackChannels,
  projectSlackUsers,
  projects,
  runs,
  slackEvents,
} = schema;

/** Lo que interesa de un evento `app_mention` o `message`. El resto de campos se ignora. */
const messageEventSchema = z.object({
  type: z.enum(['app_mention', 'message']),
  subtype: z.string().optional(),
  bot_id: z.string().optional(),
  user: z.string().optional(),
  text: z.string().optional(),
  channel: z.string().min(1),
  ts: z.string().min(1),
  thread_ts: z.string().optional(),
});

export interface SlackHandlerContext {
  db: Db;
  api: SlackApi;
  /** Agente dueño de la app de Slack que recibió el evento. */
  agentId: string;
  botUserId: string;
  /** Dirección del panel, para los enlaces al detalle. */
  panelUrl: string;
  log: { info(data: object, message: string): void; warn(data: object, message: string): void };
}

export type SlackOutcome =
  | { result: 'ignored'; reason: string }
  | { result: 'duplicate' }
  | { result: 'created'; runId: string }
  | { result: 'busy'; runId: string }
  | { result: 'cancel_requested'; runId: string }
  | { result: 'flow_created'; flowRunId: string }
  | { result: 'flow_busy'; flowRunId: string }
  | { result: 'flow_status'; flowRunId: string }
  | { result: 'flow_cancel_requested'; flowRunId: string }
  | { result: 'answered'; flowRunId: string; step: string; answer: string }
  | { result: 'answer_rejected'; flowRunId: string }
  | { result: 'nothing_to_cancel' }
  | { result: 'empty' }
  | { result: 'rejected'; reason: string };

/**
 * Dirección de una ejecución en el panel, dentro de su proyecto: `/p/<proyecto>/ejecuciones/<id>`.
 * Los mensajes publicados antes de multi-proyecto llevan `/ejecuciones/<id>`, sin proyecto: el
 * panel los sigue abriendo (busca en los proyectos de la persona), pero aquí ya no se arman.
 */
export function runUrl(panelUrl: string, projectId: string, runId: string): string {
  return `${trimTrailingSlashes(panelUrl)}${projectPanelPath(projectId)}/ejecuciones/${runId}`;
}

/** Dirección de una corrida de un flujo en el panel, dentro de su proyecto. */
export function flowRunUrl(panelUrl: string, projectId: string, flowRunId: string): string {
  return `${trimTrailingSlashes(panelUrl)}${projectPanelPath(projectId)}/ejecuciones/flujos/${flowRunId}`;
}

async function isAllowedUser(db: Db, projectId: string, slackUserId: string): Promise<boolean> {
  const [allowed] = await db
    .select({ id: projectSlackUsers.id })
    .from(projectSlackUsers)
    .where(
      and(
        eq(projectSlackUsers.projectId, projectId),
        eq(projectSlackUsers.slackUserId, slackUserId),
      ),
    );
  return allowed !== undefined;
}

/** Proyecto al que está asociado un canal de Slack, o `null` si no lo está a ninguno. */
async function channelProjectId(db: Db, slackChannelId: string): Promise<string | null> {
  const [row] = await db
    .select({ projectId: projectSlackChannels.projectId })
    .from(projectSlackChannels)
    .where(eq(projectSlackChannels.slackChannelId, slackChannelId));
  return row?.projectId ?? null;
}

/** Tras aceptar una respuesta, el mensaje pierde los botones sin esperar al sondeo. */
async function showAnswer(
  context: SlackHandlerContext,
  step: FlowRunStep,
  thread: { channel: string; threadTs: string },
): Promise<void> {
  try {
    await reflectClosedQuestion(context, context.api, step, thread);
  } catch (error) {
    // Si falla aquí, lo reintenta quien publica los avisos.
    context.log.warn({ err: error }, 'slack: no se pudo mostrar la respuesta de una pregunta');
  }
}

/** Lo más que se espera a Slack por el nombre de quien respondió antes de seguir sin él. */
export const ANSWERER_NAME_TIMEOUT_MS = 3000;

/** Nombre de quien responde, para mostrarlo en el panel: una línea, sin caracteres de control. */
export function cleanSlackUserName(name: string | null): string | null {
  if (name === null) return null;
  const clean = name
    .replace(/\p{Cc}+/gu, ' ')
    .trim()
    .slice(0, 100);
  return clean === '' ? null : clean;
}

/**
 * Nombre visible de quien responde una pregunta, o `null` si Slack no lo da a tiempo: sin el
 * scope `users:read`, con Slack caído o lento. Nunca lanza: la respuesta vale igual, y el panel
 * muestra el identificador.
 */
async function answererName(context: SlackHandlerContext, userId: string): Promise<string | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const name = await Promise.race([
      context.api.userName(userId),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('Slack no respondió a tiempo'));
        }, ANSWERER_NAME_TIMEOUT_MS);
      }),
    ]);
    return cleanSlackUserName(name);
  } catch (error) {
    context.log.info(
      { slackUser: userId, err: (error as Error).message },
      'slack: no se pudo obtener el nombre de quien respondió, queda su identificador',
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Atiende un botón de respuesta rápida (se publica como mensaje de quien pulsa y sigue el camino
 * de cualquier mensaje) o de un aviso de atasco (seguir esperando o cancelar el flujo). Se
 * comprueba que la ejecución o el flujo sean de este agente y de este canal, que el canal siga
 * siendo del proyecto y que quien pulsa esté permitido.
 */
async function handleQuickAction(
  context: SlackHandlerContext,
  action: SlackAction,
  quick: { kind: 'say' | 'stall'; id: string },
): Promise<SlackOutcome> {
  const { db, agentId } = context;
  const [target] =
    quick.kind === 'say'
      ? await db
          .select({
            agentId: runs.agentId,
            projectId: runs.projectId,
            channel: runs.slackChannelId,
            threadTs: runs.slackThreadTs,
          })
          .from(runs)
          .where(eq(runs.id, quick.id))
      : await db
          .select({
            agentId: flowRuns.agentId,
            projectId: flowRuns.projectId,
            channel: flowRuns.slackChannelId,
            threadTs: flowRuns.slackThreadTs,
          })
          .from(flowRuns)
          .where(eq(flowRuns.id, quick.id));
  if (
    target?.agentId !== agentId ||
    target.channel !== action.channel ||
    target.threadTs === null
  ) {
    return { result: 'ignored', reason: 'unknown_quick_action' };
  }
  if ((await channelProjectId(db, action.channel)) !== target.projectId) {
    return { result: 'ignored', reason: 'channel_of_another_project' };
  }
  if (!(await isAllowedUser(db, target.projectId, action.userId))) {
    context.log.info(
      { slackUser: action.userId, channel: action.channel },
      'slack: usuario no permitido pulsó un botón, se ignora',
    );
    return { result: 'ignored', reason: 'user_not_allowed' };
  }
  const threadTs = target.threadTs;
  const close = async (line: string): Promise<void> => {
    await context.api
      .updateMessage({
        channel: action.channel,
        ts: action.messageTs,
        text: line,
        blocks: [{ type: 'context', elements: [{ type: 'mrkdwn', text: line }] }],
      })
      .catch(() => undefined);
  };

  if (quick.kind === 'stall') {
    if (action.value === STALL_VALUES.cancel) {
      try {
        await requestFlowCancel(db, quick.id, null, new Date(), action.userId);
      } catch (error) {
        if (!(error instanceof HttpError)) throw error; // ya había terminado
      }
      await close(`🛑 Cancelado por <@${action.userId}>`);
      return { result: 'flow_cancel_requested', flowRunId: quick.id };
    }
    if (action.value !== STALL_VALUES.wait) return { result: 'ignored', reason: 'unknown_value' };
    await close(`⏳ Sigo esperando · lo decidió <@${action.userId}>`);
    return { result: 'flow_busy', flowRunId: quick.id };
  }

  if (!QUICK_REPLY_PATTERN.test(action.value)) {
    return { result: 'ignored', reason: 'unknown_value' };
  }
  await close(`✅ *${escapeSlackText(action.value)}* · lo pidió <@${action.userId}>`);
  // Un mensaje de quien pulsa, en el hilo de la ejecución; el id lo hace único por botón.
  return handleSlackEvent(context, {
    eventId: `quick-${action.messageTs}-${action.userId}-${action.value}`,
    event: {
      type: 'message',
      user: action.userId,
      text: action.value,
      channel: action.channel,
      ts: `${String(Math.floor(Date.now() / 1000))}.${String(Date.now() % 1000).padStart(6, '0')}`,
      thread_ts: threadTs,
    },
  });
}

/**
 * Atiende la pulsación de un botón de una pregunta. Nada de lo que trae se da por bueno: el
 * bloque solo dice qué paso buscar, y el valor solo se compara con las opciones guardadas. Vale
 * si quien pulsa está permitido en el proyecto y la pregunta sigue abierta; de dos pulsaciones
 * casi simultáneas cuenta la primera (regla 7).
 */
export async function handleSlackAction(
  context: SlackHandlerContext,
  action: SlackAction,
): Promise<SlackOutcome> {
  const { db, agentId } = context;
  const quick = parseQuickBlockId(action.blockId);
  if (quick !== null) return handleQuickAction(context, action, quick);
  const stepId = questionStepIdOf(action.blockId);
  if (stepId === null) return { result: 'ignored', reason: 'not_a_question' };
  const [found] = await db
    .select({
      step: flowRunSteps,
      flowRunId: flowRuns.id,
      flowAgentId: flowRuns.agentId,
      projectId: flowRuns.projectId,
      channel: flowRuns.slackChannelId,
      threadTs: flowRuns.slackThreadTs,
    })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .where(eq(flowRunSteps.id, stepId));
  // La pregunta tiene que ser de un flujo de este agente y de este canal.
  if (
    found?.step.type !== 'question' ||
    found.flowAgentId !== agentId ||
    found.channel !== action.channel ||
    found.threadTs === null
  ) {
    return { result: 'ignored', reason: 'unknown_question' };
  }
  const thread = { channel: found.channel, threadTs: found.threadTs };
  // El canal tiene que seguir asociado al proyecto del flujo: quien responde se comprueba contra
  // los usuarios permitidos de ese proyecto, y un canal que ya es de otro no vale para eso.
  if ((await channelProjectId(db, action.channel)) !== found.projectId) {
    context.log.info(
      { channel: action.channel, flowRunId: found.flowRunId },
      'slack: botón en un canal que ya no es del proyecto del flujo, se ignora',
    );
    return { result: 'ignored', reason: 'channel_of_another_project' };
  }
  if (!(await isAllowedUser(db, found.projectId, action.userId))) {
    context.log.info(
      { slackUser: action.userId, channel: action.channel, flowRunId: found.flowRunId },
      'slack: usuario no permitido pulsó un botón, se ignora',
    );
    return { result: 'ignored', reason: 'user_not_allowed' };
  }

  const accepted = await answerFlowQuestion(db, {
    stepId,
    value: action.value,
    slackUserId: action.userId,
    slackUserName: await answererName(context, action.userId),
    via: 'button',
  });
  if (accepted === null) {
    // Ya estaba cerrada (otra respuesta, el vencimiento o una cancelación), o el valor no es
    // una opción. Si el mensaje seguía con botones, se le quitan.
    const [current] = await db.select().from(flowRunSteps).where(eq(flowRunSteps.id, stepId));
    if (
      current !== undefined &&
      current.status !== 'running' &&
      current.slackMessageTs === action.messageTs
    ) {
      await updateClosedQuestionMessage(
        context.api,
        current,
        thread.channel,
        action.messageTs,
      ).catch(() => undefined);
    }
    return { result: 'answer_rejected', flowRunId: found.flowRunId };
  }
  await showAnswer(context, accepted.step, thread);
  return {
    result: 'answered',
    flowRunId: found.flowRunId,
    step: accepted.step.stepKey,
    answer: accepted.option.value,
  };
}

/**
 * Atiende un evento de Slack. Nada de lo que trae se ejecuta aquí: el texto solo se compara con
 * la palabra de cancelar y con las opciones de una pregunta abierta, o se guarda como
 * instrucción de una ejecución o de un flujo. Si el
 * agente tiene un flujo asignado, la mención lanza el flujo; sin flujo, una ejecución suelta.
 */
export async function handleSlackEvent(
  context: SlackHandlerContext,
  envelope: SlackEnvelope,
): Promise<SlackOutcome> {
  const { db, api, agentId, botUserId } = context;
  const parsed = messageEventSchema.safeParse(envelope.event);
  if (!parsed.success) return { result: 'ignored', reason: 'unsupported_event' };
  const event = parsed.data;

  // Ediciones, borrados, entradas al canal y mensajes de apps (también los del propio agente).
  if (event.subtype !== undefined || event.bot_id !== undefined) {
    return { result: 'ignored', reason: 'not_a_user_message' };
  }
  if (event.user === undefined || event.user === botUserId) {
    return { result: 'ignored', reason: 'not_a_user_message' };
  }
  const rawText = event.text ?? '';
  const isReply = event.thread_ts !== undefined && event.thread_ts !== event.ts;
  if (event.type === 'message') {
    // Los mensajes sueltos del canal no son para el agente; solo las respuestas en un hilo.
    if (!isReply) return { result: 'ignored', reason: 'not_a_thread_reply' };
    // Una respuesta que menciona al agente llega además como `app_mention`: se atiende allí.
    if (rawText.includes(`<@${botUserId}>`)) {
      return { result: 'ignored', reason: 'handled_as_mention' };
    }
  }

  const [fresh] = await db
    .insert(slackEvents)
    .values({ eventId: envelope.eventId })
    .onConflictDoNothing()
    .returning({ eventId: slackEvents.eventId });
  if (!fresh) return { result: 'duplicate' };

  const [channel] = await db
    .select({ projectId: projectSlackChannels.projectId, projectName: projects.name })
    .from(projectSlackChannels)
    .innerJoin(projects, eq(projects.id, projectSlackChannels.projectId))
    .where(eq(projectSlackChannels.slackChannelId, event.channel));
  if (!channel) {
    // Solo ante una mención directa, para que quien la escribió sepa por qué no pasa nada. Es un
    // texto fijo: del mensaje no se usa nada, y el evento ya quedó deduplicado arriba.
    if (event.type === 'app_mention') {
      try {
        await api.postMessage({
          channel: event.channel,
          threadTs: event.thread_ts ?? event.ts,
          text: `${SLACK_STATUS_PREFIX} ${buildChannelWithoutProjectText(event.channel, context.panelUrl)}`,
        });
      } catch (error) {
        context.log.info(
          { reason: (error as Error).message, channel: event.channel },
          'slack: no se pudo avisar de un canal sin proyecto',
        );
      }
    }
    return { result: 'ignored', reason: 'channel_without_project' };
  }

  if (!(await isAllowedUser(db, channel.projectId, event.user))) {
    context.log.info(
      { slackUser: event.user, channel: event.channel, project: channel.projectName },
      'slack: usuario no permitido, se ignora',
    );
    return { result: 'ignored', reason: 'user_not_allowed' };
  }

  const threadTs = event.thread_ts ?? event.ts;
  // Del hilo solo cuenta lo que es del proyecto del canal: si el canal cambió de proyecto, lo
  // que quedó del anterior no se cancela ni se responde desde aquí.
  const inThread = and(
    eq(runs.projectId, channel.projectId),
    eq(runs.slackChannelId, event.channel),
    eq(runs.slackThreadTs, threadTs),
  );
  const flowInThread = and(
    eq(flowRuns.projectId, channel.projectId),
    eq(flowRuns.slackChannelId, event.channel),
    eq(flowRuns.slackThreadTs, threadTs),
  );
  // En un hilo pueden trabajar varios agentes; cada uno responde solo por lo suyo. Lo último
  // que atendió el hilo puede ser una ejecución suelta o un flujo.
  const [latestRun] = await db
    .select({ agentId: runs.agentId, createdAt: runs.createdAt })
    .from(runs)
    .where(inThread)
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const [latestFlow] = await db
    .select({ agentId: flowRuns.agentId, createdAt: flowRuns.createdAt })
    .from(flowRuns)
    .where(flowInThread)
    .orderBy(desc(flowRuns.createdAt))
    .limit(1);
  const latest =
    latestFlow !== undefined &&
    (latestRun === undefined || latestFlow.createdAt.getTime() >= latestRun.createdAt.getTime())
      ? latestFlow
      : latestRun;
  const [own] = await db
    .select({ id: runs.id, status: runs.status })
    .from(runs)
    .where(and(inThread, eq(runs.agentId, agentId)))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const active = own !== undefined && !isTerminalRunStatus(own.status) ? own : undefined;
  const [ownFlow] = await db
    .select({ id: flowRuns.id, status: flowRuns.status })
    .from(flowRuns)
    .where(and(flowInThread, eq(flowRuns.agentId, agentId)))
    .orderBy(desc(flowRuns.createdAt))
    .limit(1);
  const activeFlow =
    ownFlow !== undefined && !isTerminalFlowRunStatus(ownFlow.status) ? ownFlow : undefined;
  const request = slackRequestText(rawText, botUserId);

  // El agente tiene que ser del proyecto del canal. Uno de otro proyecto no lanza nada aquí: queda
  // en el registro y, solo ante una mención directa, se dice en el hilo con un texto fijo (el
  // evento ya quedó deduplicado arriba). La única excepción es lo que ese agente ya tiene vivo en
  // el hilo: una corrida anterior a multi-proyecto puede tener un agente de cara de otro
  // proyecto, y se le sigue pudiendo cancelar o responder una pregunta. Nunca crea nada nuevo.
  const [agent] = await db
    .select({ projectId: agents.projectId, flowId: agents.flowId })
    .from(agents)
    .where(eq(agents.id, agentId));
  if (agent?.projectId !== channel.projectId && active === undefined && activeFlow === undefined) {
    context.log.info(
      { agentId, channel: event.channel, project: channel.projectName },
      'slack: el agente no es del proyecto del canal, no se lanza nada',
    );
    if (event.type === 'app_mention') {
      try {
        await api.postMessage({
          channel: event.channel,
          threadTs,
          text: `${SLACK_STATUS_PREFIX} ${buildAgentOfAnotherProjectText()}`,
        });
      } catch (error) {
        context.log.info(
          { reason: (error as Error).message, channel: event.channel },
          'slack: no se pudo avisar de un agente de otro proyecto',
        );
      }
    }
    return { result: 'ignored', reason: 'agent_of_another_project' };
  }

  // ¿El texto es, tal cual, una opción de una pregunta abierta del flujo de este agente? No se
  // interpreta: solo se compara con el valor y la etiqueta de cada opción.
  let chosen: { step: FlowRunStep; option: QuestionOption } | undefined;
  if (activeFlow) {
    const open = await db
      .select()
      .from(flowRunSteps)
      .where(
        and(
          eq(flowRunSteps.flowRunId, activeFlow.id),
          eq(flowRunSteps.type, 'question'),
          eq(flowRunSteps.status, 'running'),
        ),
      )
      .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.id));
    for (const step of open) {
      const input = questionStepInputSchema.safeParse(step.input);
      const option = input.success ? matchQuestionOption(input.data.options, request) : null;
      if (option !== null) {
        chosen = { step, option };
        break;
      }
    }
  }

  if (event.type === 'message') {
    const cancelsOwn =
      (active !== undefined || activeFlow !== undefined) && isSlackCancelText(request);
    // Una respuesta sin mención sigue la conversación con el agente que atendió el hilo la
    // última vez; a los demás solo les concierne si es la orden de cancelar lo suyo o la
    // respuesta a una pregunta suya.
    if (!cancelsOwn && chosen === undefined && latest?.agentId !== agentId) {
      return { result: 'ignored', reason: 'thread_of_another_agent' };
    }
  }

  if (activeFlow && chosen) {
    // Va antes que `cancelar`: si una opción se llama así, escribirla responde la pregunta.
    const accepted = await answerFlowQuestion(db, {
      stepId: chosen.step.id,
      value: chosen.option.value,
      slackUserId: event.user,
      slackUserName: await answererName(context, event.user),
      via: 'text',
    });
    // Si otra respuesta llegó antes, esta no cuenta ni se toma por otra cosa.
    if (accepted === null) return { result: 'answer_rejected', flowRunId: activeFlow.id };
    await showAnswer(context, accepted.step, { channel: event.channel, threadTs });
    return {
      result: 'answered',
      flowRunId: activeFlow.id,
      step: accepted.step.stepKey,
      answer: accepted.option.value,
    };
  }

  const reply = (text: string) =>
    api.postMessage({
      channel: event.channel,
      threadTs,
      text: `${SLACK_STATUS_PREFIX} ${text}`,
    });
  if (isSlackCancelText(request)) {
    // Los avisos de que quedaron cancelados los publica quien informa los finales.
    let flowCancelled = false;
    if (activeFlow) {
      try {
        // Cancela el flujo entero: sus pasos en marcha y los que faltaban.
        await requestFlowCancel(db, activeFlow.id, null, new Date(), event.user);
        flowCancelled = true;
      } catch (error) {
        // Terminó justo antes de la orden: ya no hay nada que cancelar.
        if (!(error instanceof HttpError)) throw error;
      }
    }
    if (active) await requestCancel(db, active.id, null);
    if (activeFlow && flowCancelled) {
      return { result: 'flow_cancel_requested', flowRunId: activeFlow.id };
    }
    if (active) return { result: 'cancel_requested', runId: active.id };
    await reply('No hay ninguna ejecución en curso en este hilo.');
    return { result: 'nothing_to_cancel' };
  }

  if (activeFlow && isSlackStatusText(request)) {
    // «¿Cómo va?»: se responde con lo que hay en la base (avance, inconvenientes), sin LLM.
    const [flowRun] = await db.select().from(flowRuns).where(eq(flowRuns.id, activeFlow.id));
    if (flowRun) {
      const snapshot = await buildProgressSnapshot(db, flowRun, new Date());
      await reply(
        `${snapshot.text.replace(`${SLACK_STATUS_PREFIX} `, '')}\n` +
          'Para detenerlo, responde `cancelar`. Si te pregunto algo, contesta con los botones.',
      );
    }
    return { result: 'flow_status', flowRunId: activeFlow.id };
  }

  if (activeFlow) {
    // Con un flujo en curso solo se entienden frases fijas (cancelar, estado, las opciones de
    // una pregunta abierta). Lo demás recibe la lista de lo que sí se entiende, para que nadie
    // tenga que recordarlas.
    const open = await db
      .select()
      .from(flowRunSteps)
      .where(
        and(
          eq(flowRunSteps.flowRunId, activeFlow.id),
          eq(flowRunSteps.type, 'question'),
          eq(flowRunSteps.status, 'running'),
        ),
      );
    const options = open.flatMap((step) => {
      const input = questionStepInputSchema.safeParse(step.input);
      return input.success ? input.data.options.map((option) => option.value) : [];
    });
    await reply(buildFlowCommandsText([...new Set(options)]));
    return { result: 'flow_busy', flowRunId: activeFlow.id };
  }

  if (active) {
    // Sin mención, la gente puede estar conversando en el hilo: no se interrumpe.
    if (event.type === 'app_mention') {
      await reply(
        `Ya tengo una ejecución en curso en este hilo: ${runUrl(context.panelUrl, channel.projectId, active.id)}\n` +
          'Espera a que termine o responde `cancelar` para detenerla.',
      );
    }
    return { result: 'busy', runId: active.id };
  }

  if (request === '') {
    await reply('Dime qué necesitas en el mismo mensaje en que me mencionas.');
    return { result: 'empty' };
  }

  let instruction = request;
  if (isReply) {
    try {
      const messages = await api.threadMessages(event.channel, threadTs);
      const previous = messages.filter((message) => Number(message.ts) < Number(event.ts));
      instruction = buildThreadInstruction(previous, request, botUserId);
    } catch (error) {
      // Sin el historial, el pedido sigue siendo atendible.
      context.log.warn({ err: error }, 'slack: no se pudo leer el hilo');
    }
  }

  // Aquí el agente ya es del proyecto del canal o tenía algo vivo en el hilo, que se atendió
  // arriba; y `createRun` y `createFlowRun` vuelven a exigir que sea del proyecto.
  const slack = { channelId: event.channel, threadTs, userId: event.user };

  let started: SlackOutcome & { result: 'created' | 'flow_created' };
  try {
    if (agent?.flowId != null) {
      // Un agente con flujo siempre lanza su flujo; si no se puede (inactivo, inválido), se
      // dice en el hilo y no se cae a una ejecución suelta.
      const flowRun = await createFlowRun(db, {
        agentId,
        projectId: channel.projectId,
        instruction,
        origin: 'slack',
        requestedByUserId: null,
        slack,
      });
      started = { result: 'flow_created', flowRunId: flowRun.id };
    } else {
      const run = await createRun(db, {
        agentId,
        projectId: channel.projectId,
        instruction,
        origin: 'slack',
        requestedByUserId: null,
        slack,
      });
      started = { result: 'created', runId: run.id };
    }
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    // Agente, proyecto o flujo inactivos, un flujo que no se puede ejecutar, u otro pedido
    // suyo que ganó la carrera por el hilo.
    const what = agent?.flowId != null ? 'lanzar el flujo' : 'crear la ejecución';
    await reply(`No pude ${what}: ${error.message.replace(/\.$/, '')}.`);
    return { result: 'rejected', reason: error.message };
  }

  try {
    await api.addReaction(event.channel, event.ts, SLACK_ACK_REACTION);
  } catch (error) {
    // La app puede no tener `reactions:write`; el aviso de abajo ya confirma la recepción.
    context.log.info({ reason: (error as Error).message }, 'slack: no se pudo reaccionar');
  }
  await reply(
    started.result === 'flow_created'
      ? `Recibido. Puedes seguir el flujo aquí: ${flowRunUrl(context.panelUrl, channel.projectId, started.flowRunId)}`
      : `Recibido. Puedes seguir la ejecución aquí: ${runUrl(context.panelUrl, channel.projectId, started.runId)}`,
  );
  return started;
}
