import {
  SLACK_ACK_REACTION,
  SLACK_STATUS_PREFIX,
  buildThreadInstruction,
  isSlackCancelText,
  isTerminalRunStatus,
  slackRequestText,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { HttpError } from '../http-error.js';
import { createRun, requestCancel } from '../runs/service.js';
import type { SlackApi, SlackEnvelope } from './api.js';

const { projectSlackChannels, projectSlackUsers, projects, runs, slackEvents } = schema;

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
  | { result: 'nothing_to_cancel' }
  | { result: 'empty' }
  | { result: 'rejected'; reason: string };

export function runUrl(panelUrl: string, runId: string): string {
  return `${panelUrl.replace(/\/+$/, '')}/ejecuciones/${runId}`;
}

/**
 * Atiende un evento de Slack. Nada de lo que trae se ejecuta aquí: el texto solo se compara con
 * la palabra de cancelar o se guarda como instrucción de una ejecución.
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
  if (!channel) return { result: 'ignored', reason: 'channel_without_project' };

  const [allowed] = await db
    .select({ id: projectSlackUsers.id })
    .from(projectSlackUsers)
    .where(
      and(
        eq(projectSlackUsers.projectId, channel.projectId),
        eq(projectSlackUsers.slackUserId, event.user),
      ),
    );
  if (!allowed) {
    context.log.info(
      { slackUser: event.user, channel: event.channel, project: channel.projectName },
      'slack: usuario no permitido, se ignora',
    );
    return { result: 'ignored', reason: 'user_not_allowed' };
  }

  const threadTs = event.thread_ts ?? event.ts;
  const inThread = and(eq(runs.slackChannelId, event.channel), eq(runs.slackThreadTs, threadTs));
  // En un hilo pueden trabajar varios agentes; cada uno responde solo por sus ejecuciones.
  const [latest] = await db
    .select({ agentId: runs.agentId })
    .from(runs)
    .where(inThread)
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const [own] = await db
    .select({ id: runs.id, status: runs.status })
    .from(runs)
    .where(and(inThread, eq(runs.agentId, agentId)))
    .orderBy(desc(runs.createdAt))
    .limit(1);
  const active = own !== undefined && !isTerminalRunStatus(own.status) ? own : undefined;
  const request = slackRequestText(rawText, botUserId);

  if (event.type === 'message') {
    const cancelsOwn = active !== undefined && isSlackCancelText(request);
    // Una respuesta sin mención sigue la conversación con el agente que atendió el hilo la
    // última vez; a los demás solo les concierne si es la orden de cancelar lo suyo.
    if (!cancelsOwn && latest?.agentId !== agentId) {
      return { result: 'ignored', reason: 'thread_of_another_agent' };
    }
  }

  const reply = (text: string) =>
    api.postMessage({
      channel: event.channel,
      threadTs,
      text: `${SLACK_STATUS_PREFIX} ${text}`,
    });
  if (isSlackCancelText(request)) {
    if (!active) {
      await reply('No hay ninguna ejecución en curso en este hilo.');
      return { result: 'nothing_to_cancel' };
    }
    await requestCancel(db, active.id, null);
    // El aviso de que quedó cancelada lo publica quien informa los finales.
    return { result: 'cancel_requested', runId: active.id };
  }

  if (active) {
    // Sin mención, la gente puede estar conversando en el hilo: no se interrumpe.
    if (event.type === 'app_mention') {
      await reply(
        `Ya tengo una ejecución en curso en este hilo: ${runUrl(context.panelUrl, active.id)}\n` +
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

  let runId: string;
  try {
    const run = await createRun(db, {
      agentId,
      projectId: channel.projectId,
      instruction,
      origin: 'slack',
      requestedByUserId: null,
      slack: { channelId: event.channel, threadTs, userId: event.user },
    });
    runId = run.id;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    // Agente o proyecto inactivos, u otra ejecución suya que ganó la carrera por el hilo.
    await reply(`No pude crear la ejecución: ${error.message}.`);
    return { result: 'rejected', reason: error.message };
  }

  try {
    await api.addReaction(event.channel, event.ts, SLACK_ACK_REACTION);
  } catch (error) {
    // La app puede no tener `reactions:write`; el aviso de abajo ya confirma la recepción.
    context.log.info({ reason: (error as Error).message }, 'slack: no se pudo reaccionar');
  }
  await reply(`Recibido. Puedes seguir la ejecución aquí: ${runUrl(context.panelUrl, runId)}`);
  return { result: 'created', runId };
}
