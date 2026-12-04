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
