import { z } from 'zod';

/*
 * Reglas de Slack compartidas entre el servidor y el panel: qué texto es un pedido, qué palabra
 * cancela, el estado de la conexión de un agente y el manifiesto de su app.
 */

/** Palabras que, solas en un mensaje del hilo, cancelan la ejecución en curso. */
export const SLACK_CANCEL_WORDS = ['cancelar', 'cancela', 'cancel', 'detener', 'stop'] as const;

/** Con esto empiezan los avisos de estado del agente; no forman parte de la conversación. */
export const SLACK_STATUS_PREFIX = '⚙️';

/** Reacción con la que el agente confirma que recibió un pedido. */
export const SLACK_ACK_REACTION = 'eyes';

/** Slack escapa estos tres caracteres en el texto de los mensajes. */
export function unescapeSlackText(text: string): string {
  return text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
}

/**
 * Escapa un dato para ponerlo en el texto de un mensaje: sin `<` ni `>` no puede formar una
 * mención (`<@U…>`, `<!channel>`) ni un enlace.
 */
export function escapeSlackText(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/** Texto de un mensaje sin la mención al propio agente. */
export function slackRequestText(text: string, botUserId: string): string {
  return unescapeSlackText(text.replaceAll(`<@${botUserId}>`, ' '))
    .replace(/[ \t]+/g, ' ')
    .trim();
}

export function isSlackCancelText(text: string): boolean {
  const word = text
    .trim()
    .toLowerCase()
    .replace(/[.!¡]+/g, '');
  return (SLACK_CANCEL_WORDS as readonly string[]).includes(word);
}

export interface SlackThreadMessage {
  ts: string;
  /** Usuario de Slack que lo escribió; vacío en mensajes de apps. */
  user?: string | undefined;
  /** `true` si lo escribió el propio agente. */
  fromAgent: boolean;
  text: string;
}

const MAX_CONTEXT_MESSAGES = 20;
const MAX_CONTEXT_MESSAGE_CHARS = 3000;

/**
 * Instrucción de una ejecución nacida en un hilo que ya tenía mensajes: la conversación previa
 * y el mensaje nuevo. Todo es texto de Slack: viaja al agente como dato dentro de su pedido.
 */
export function buildThreadInstruction(
  previous: SlackThreadMessage[],
  request: string,
  botUserId: string,
): string {
  const lines = previous
    .map((message) => ({
      ...message,
      text: slackRequestText(message.text, botUserId)
        .split('\n')
        .filter((line) => !line.startsWith(SLACK_STATUS_PREFIX))
        .join('\n')
        .trim(),
    }))
    .filter((message) => message.text !== '')
    .slice(-MAX_CONTEXT_MESSAGES)
    .map((message) => {
      const who = message.fromAgent ? 'agente' : `usuario ${message.user ?? 'desconocido'}`;
      const text =
        message.text.length > MAX_CONTEXT_MESSAGE_CHARS
          ? `${message.text.slice(0, MAX_CONTEXT_MESSAGE_CHARS)}…`
          : message.text;
      return `[${who}]\n${text}`;
    });
  if (lines.length === 0) return request;
  return [
    'Conversación previa en este hilo de Slack, del mensaje más antiguo al más reciente:',
    '',
    lines.join('\n\n'),
    '',
    'Mensaje nuevo, que es lo que debes atender ahora:',
    '',
    request,
  ].join('\n');
}

// ---------- Estado de la conexión ----------

export const SLACK_CONNECTION_STATES = [
  'not_configured', // faltan uno o los dos tokens
  'inactive', // el agente está desactivado
  'connecting',
  'connected',
  'reconnecting',
  'error',
] as const;

export const slackConnectionSchema = z.object({
  state: z.enum(SLACK_CONNECTION_STATES),
  /** Por qué falló la conexión. Nunca contiene un token. */
  error: z.string().nullable(),
  /** Espacio de Slack y usuario del bot, una vez que el token del bot fue aceptado. */
  team: z.string().nullable(),
  botUserId: z.string().nullable(),
  botName: z.string().nullable(),
  since: z.coerce.date().nullable(),
});
export type SlackConnection = z.infer<typeof slackConnectionSchema>;

export const agentSlackResponseSchema = z.object({ slack: slackConnectionSchema });

// ---------- Manifiesto de la app ----------

/** Permisos del bot que usa code-mill. */
export const SLACK_BOT_SCOPES = [
  'app_mentions:read', // recibir las menciones
  'channels:history', // leer el hilo en canales públicos
  'groups:history', // y en canales privados
  'chat:write', // responder
  'files:write', // subir artefactos
  'reactions:write', // confirmar la recepción con una reacción
  'users:read', // el nombre de quien responde una pregunta, para el panel
] as const;

export const SLACK_BOT_EVENTS = ['app_mention', 'message.channels', 'message.groups'] as const;

/**
 * Manifiesto de la app de Slack de un agente, para pegarlo en "Create New App → From a
 * manifest". El token de app (`xapp-…`) no sale del manifiesto: se crea aparte.
 */
export function buildSlackManifest(agentName: string): Record<string, unknown> {
  return {
    display_information: {
      name: agentName,
      description: `Agente ${agentName} de code-mill`,
    },
    features: {
      bot_user: { display_name: agentName, always_online: true },
    },
    oauth_config: { scopes: { bot: [...SLACK_BOT_SCOPES] } },
    settings: {
      event_subscriptions: { bot_events: [...SLACK_BOT_EVENTS] },
      // Los botones de un paso Pregunta. Con Socket Mode no hace falta una URL.
      interactivity: { is_enabled: true },
      org_deploy_enabled: false,
      socket_mode_enabled: true,
      token_rotation_enabled: false,
    },
  };
}

// ---------- Informe de avance de un flujo ----------

/** Lo último que hizo la ejecución de un paso, tal como quedó en sus eventos. */
export type FlowProgressActivity =
  | { kind: 'queued' }
  | { kind: 'preparing' }
  | { kind: 'message'; text: string }
  | { kind: 'tool'; name: string }
  | { kind: 'none' };

export interface FlowProgressStep {
  /** Nombre del paso en la definición, o su clave si no tiene. */
  name: string;
  /** Vuelta del paso: más de 1 cuando una Revisión lo devolvió. */
  iteration: number;
  /** Segundos desde que el paso arrancó. */
  seconds: number;
  activity: FlowProgressActivity;
}

export interface FlowProgress {
  /** Segundos desde que se lanzó el flujo. */
  seconds: number;
  /** Pasos ya terminados bien. */
  finishedSteps: number;
  costUsd: number | null;
  /** Pasos en marcha que corre un runner. */
  steps: readonly FlowProgressStep[];
  /** Avance estimado, de 0 a 100; ausente si no se pudo calcular. */
  percent?: number | undefined;
  /** Inconvenientes de la corrida (vueltas de revisión, pasos fallidos), una línea cada uno. */
  incidents?: readonly string[] | undefined;
}

/** Paso de la definición, lo mínimo que hace falta para estimar el avance. */
export interface ProgressDefinitionStep {
  key: string;
  type: string;
  next?: readonly string[] | undefined;
  /** Solo en Condición: a dónde puede ir. */
  branches?: readonly { next: readonly string[] }[] | undefined;
  otherwise?: readonly string[] | undefined;
}

/**
 * Avance aproximado de un flujo: pasos ya resueltos sobre los que han corrido o aún pueden
 * correr. Lo que queda por delante se sigue desde lo que ya tiene fila: de una Condición ya
 * evaluada solo cuentan las ramas que arrancaron; de una sin evaluar, todas. Las Entregas solo
 * cuentan si ya corrieron, y las Condiciones no cuentan. Es una estimación (una revisión puede
 * dar más vueltas), por eso el texto dice «aprox.».
 */
export function estimateFlowPercent(
  steps: readonly ProgressDefinitionStep[],
  rows: readonly { key: string; status: string }[],
): number | undefined {
  const byKey = new Map(steps.map((step) => [step.key, step]));
  const started = new Set(rows.map((row) => row.key));
  const done = new Set(
    rows.filter((row) => row.status === 'succeeded' || row.status === 'skipped').map((r) => r.key),
  );
  // Un paso con una vuelta en marcha no está resuelto aunque una anterior haya terminado.
  for (const row of rows)
    if (row.status === 'running' || row.status === 'pending') done.delete(row.key);
  const reach = new Set<string>();
  const visit = (key: string): void => {
    if (reach.has(key)) return;
    const step = byKey.get(key);
    if (!step) return;
    reach.add(key);
    if (step.type === 'condition') {
      const targets = [...(step.branches ?? []).flatMap((b) => b.next), ...(step.otherwise ?? [])];
      const chosen = targets.filter((t) => started.has(t));
      for (const t of started.has(key) ? chosen : targets) visit(t);
    } else for (const t of step.next ?? []) visit(t);
  };
  const first = steps[0];
  if (!first) return undefined;
  visit(first.key);
  for (const key of started) visit(key);
  const counted = [...reach].filter((key) => {
    const type = byKey.get(key)?.type;
    if (type === 'condition') return false;
    return type !== 'delivery' || started.has(key);
  });
  if (counted.length === 0) return undefined;
  const resolved = counted.filter((key) => done.has(key)).length;
  return Math.min(99, Math.round((resolved / counted.length) * 100));
}

export const SLACK_STATUS_WORDS = [
  'estado',
  'avance',
  'progreso',
  'status',
  'como va',
  'como vas',
  'como van',
  'como sigue',
  'en que va',
  'en que vas',
  'que tal va',
] as const;

/**
 * Respuesta a un mensaje que no es ninguna orden conocida mientras el flujo corre. Lista lo que
 * el sistema entiende, porque nadie recuerda las frases, y aclara que no hay un LLM leyendo el
 * hilo. `options` son las respuestas de las preguntas abiertas en este momento, si las hay.
 */
export function buildFlowCommandsText(options: readonly string[]): string {
  const quote = (words: readonly string[]) => words.map((word) => `\`${word}\``).join(', ');
  const lines = [
    'No entendí ese mensaje: con un flujo en curso solo reconozco frases fijas, no lo interpreta ningún LLM.',
    `• Ver cómo va (avance, porcentaje aproximado e inconvenientes): ${quote(SLACK_STATUS_WORDS.map((w) => w))}`,
    `• Detenerlo: ${quote(SLACK_CANCEL_WORDS)}`,
  ];
  if (options.length > 0) {
    lines.push(`• Responder lo que te pregunté: pulsa un botón o escribe ${quote(options)}`);
  }
  return lines.join('\n');
}

/**
 * ¿El mensaje pide cómo va el flujo? Se compara el texto entero (sin mención, signos ni
 * tildes) con unas frases fijas: nunca se interpreta ni llega a un LLM.
 */
export function isSlackStatusText(text: string): boolean {
  const clean = text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[¿?¡!.,]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return (SLACK_STATUS_WORDS as readonly string[]).includes(clean);
}

/** Lo máximo que se cita de lo último que dijo el agente. */
export const FLOW_PROGRESS_ACTIVITY_CHARS = 280;

export function formatSlackDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total < 60) return `${String(total)} s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${String(minutes)} min`;
  return `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} min`;
}

function activityText(activity: FlowProgressActivity): string {
  switch (activity.kind) {
    case 'queued':
      return 'en cola, esperando un runner';
    case 'preparing':
      return 'preparando el sandbox';
    case 'message': {
      // Lo dijo un agente: es un dato. Una sola línea, recortada y sin poder mencionar a nadie.
      const line = activity.text.replace(/\s+/g, ' ').trim();
      if (line === '') return 'trabajando';
      const cut =
        line.length > FLOW_PROGRESS_ACTIVITY_CHARS
          ? `${line.slice(0, FLOW_PROGRESS_ACTIVITY_CHARS)}…`
          : line;
      return `«${escapeSlackText(cut)}»`;
    }
    case 'tool': {
      const name = activity.name.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 60);
      return name === '' ? 'trabajando' : `usando ${name}`;
    }
    case 'none':
      return 'trabajando';
  }
}

/**
 * Aviso para quien menciona a un agente en un canal que no está asociado a ningún proyecto. Texto
 * fijo: no lleva nada del mensaje. El identificador del canal solo se muestra si tiene la forma
 * de uno de Slack.
 */
export function buildChannelWithoutProjectText(channelId: string, panelUrl: string): string {
  const id = /^[CG][A-Z0-9]{6,20}$/.test(channelId) ? ` (ID \`${channelId}\`)` : '';
  return (
    `Este canal${id} no está asociado a ningún proyecto, así que no puedo atender el pedido. ` +
    `Un administrador lo asocia en el panel, en Proyectos → Canales de Slack: ${panelUrl}/proyectos`
  );
}

/**
 * Informe de avance de un flujo en marcha, para su hilo. Lo arma el plano de control con lo que
 * ya está en la base; lo que venga de un agente (su último mensaje) va citado y escapado.
 */
export function buildFlowProgressText(progress: FlowProgress): string {
  const facts = [
    'Avance',
    formatSlackDuration(progress.seconds),
    progress.finishedSteps === 1
      ? '1 paso terminado'
      : `${String(progress.finishedSteps)} pasos terminados`,
    progress.costUsd === null ? '' : `US$ ${progress.costUsd.toFixed(2)}`,
    progress.percent === undefined ? '' : `~${String(progress.percent)} % (aprox.)`,
  ].filter((fact) => fact !== '');
  const lines = progress.steps.map((step) => {
    const round = step.iteration > 1 ? ` (vuelta ${String(step.iteration)})` : '';
    return `• ${escapeSlackText(step.name)}${round} · ${formatSlackDuration(step.seconds)} · ${activityText(step.activity)}`;
  });
  const incidents = (progress.incidents ?? []).map((line) => `⚠️ ${escapeSlackText(line)}`);
  return [`${SLACK_STATUS_PREFIX} ${facts.join(' · ')}`, ...lines, ...incidents].join('\n');
}

/**
 * Aviso para quien menciona a un agente en un canal que es de otro proyecto que el agente. Texto
 * fijo: no lleva nada del mensaje ni nombra ningún proyecto (quien lo lee puede no ser miembro
 * del otro).
 */
export function buildAgentOfAnotherProjectText(): string {
  return (
    'Este canal es de un proyecto distinto del mío, así que aquí no puedo atender pedidos. ' +
    'Menciona a un agente del proyecto de este canal, o pide a un administrador que revise a qué proyecto está asociado.'
  );
}

// ---------- Botones de respuesta rápida y aviso de atasco ----------

/** Un paso que lleva tanto como esto en marcha avisa en el hilo (y otra vez por cada múltiplo). */
export const SLACK_STALL_SECONDS = 90 * 60;

/** Lo máximo de botones de respuesta rápida en un mensaje. */
export const QUICK_REPLIES_MAX = 4;

/** Una respuesta rápida es una frase corta y sencilla: se publica como mensaje de quien pulsa. */
export const QUICK_REPLY_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,29}$/u;

const QUICK_REPLIES_LINE = /^[ \t]*Respuestas r[aá]pidas:[ \t]*(.+?)[ \t]*$/imu;

/**
 * Si el último mensaje de un agente trae la línea `Respuestas rápidas: publicar | ajustar`, la
 * separa del texto y devuelve las respuestas válidas (hasta `QUICK_REPLIES_MAX`, sin repetir).
 * Lo que no sea una frase corta se descarta: nunca se convierte en botón texto arbitrario.
 */
export function parseQuickReplies(text: string): { text: string; replies: string[] } {
  const match = QUICK_REPLIES_LINE.exec(text);
  if (!match) return { text, replies: [] };
  const replies: string[] = [];
  for (const raw of (match[1] ?? '').split('|')) {
    const reply = raw.trim().replace(/[`*_.]+/g, '');
    if (QUICK_REPLY_PATTERN.test(reply) && !replies.includes(reply)) replies.push(reply);
  }
  const rest = text
    .replace(match[0], '')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
  return { text: rest, replies: replies.slice(0, QUICK_REPLIES_MAX) };
}
