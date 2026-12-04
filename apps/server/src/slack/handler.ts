import {
  SLACK_ACK_REACTION,
  SLACK_STATUS_PREFIX,
  buildThreadInstruction,
  isSlackCancelText,
  isTerminalFlowRunStatus,
  isTerminalRunStatus,
  slackRequestText,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { createFlowRun, requestFlowCancel } from '../flows/service.js';
import { HttpError } from '../http-error.js';
import { createRun, requestCancel } from '../runs/service.js';
import type { SlackApi, SlackEnvelope } from './api.js';

const { agents, flowRuns, projectSlackChannels, projectSlackUsers, projects, runs, slackEvents } =
  schema;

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
  | { result: 'flow_cancel_requested'; flowRunId: string }
  | { result: 'nothing_to_cancel' }
  | { result: 'empty' }
  | { result: 'rejected'; reason: string };

export function runUrl(panelUrl: string, runId: string): string {
  return `${panelUrl.replace(/\/+$/, '')}/ejecuciones/${runId}`;
}

export function flowRunUrl(panelUrl: string, flowRunId: string): string {
  return `${panelUrl.replace(/\/+$/, '')}/ejecuciones/flujos/${flowRunId}`;
}

/**
 * Atiende un evento de Slack. Nada de lo que trae se ejecuta aquí: el texto solo se compara con
 * la palabra de cancelar o se guarda como instrucción de una ejecución o de un flujo. Si el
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
  const flowInThread = and(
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

  if (event.type === 'message') {
    const cancelsOwn =
      (active !== undefined || activeFlow !== undefined) && isSlackCancelText(request);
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

  if (activeFlow) {
    // Con un flujo en curso, un mensaje solo puede cancelarlo. La respuesta sin mención se
    // ignora: la gente puede estar conversando en el hilo.
    if (event.type === 'app_mention') {
      await reply(
        `Ya tengo un flujo en curso en este hilo: ${flowRunUrl(context.panelUrl, activeFlow.id)}\n` +
          'Espera a que termine o responde `cancelar` para detenerlo.',
      );
    }
    return { result: 'flow_busy', flowRunId: activeFlow.id };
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

  const [agent] = await db
    .select({ flowId: agents.flowId })
    .from(agents)
    .where(eq(agents.id, agentId));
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
      ? `Recibido. Puedes seguir el flujo aquí: ${flowRunUrl(context.panelUrl, started.flowRunId)}`
      : `Recibido. Puedes seguir la ejecución aquí: ${runUrl(context.panelUrl, started.runId)}`,
  );
  return started;
}
