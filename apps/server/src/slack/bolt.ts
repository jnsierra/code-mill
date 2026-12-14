import { App, LogLevel, SocketModeReceiver, type Logger } from '@slack/bolt';
import { ErrorCode, WebClient, type KnownBlock } from '@slack/web-api';
import { createReadStream } from 'node:fs';
import { SlackRejectedError, type SlackApi } from './api.js';
import { QUESTION_ACTION_PATTERN } from './questions.js';
import { QUICK_ACTION_PATTERN } from './quick.js';

const BUTTON_ACTION_PATTERN = new RegExp(
  `${QUESTION_ACTION_PATTERN.source}|${QUICK_ACTION_PATTERN.source}`,
);
import type { SlackConnect } from './manager.js';
import { uploadedFileIds, waitForFilesInThread } from './upload-wait.js';

interface Log {
  warn(data: object, message: string): void;
}

/** Bolt escribe en consola por defecto; aquí solo pasan sus avisos y errores, al log del servidor. */
function boltLogger(log: Log, agentName: string): Logger {
  const forward = (...parts: unknown[]) => {
    log.warn({ agent: agentName }, `slack: ${parts.map(String).join(' ').slice(0, 500)}`);
  };
  return {
    debug: () => undefined,
    info: () => undefined,
    warn: forward,
    error: forward,
    setLevel: () => undefined,
    getLevel: () => LogLevel.WARN,
    setName: () => undefined,
  };
}

/** Sin esto Slack agrega una tarjeta de vista previa por cada enlace de la respuesta. */
const NO_PREVIEWS = { unfurl_links: false, unfurl_media: false } as const;

/** `SlackApi` sobre el cliente web de Slack. */
export function webSlackApi(client: WebClient, botUserId?: string): SlackApi {
  return {
    async postMessage({ channel, threadTs, text, markdown }) {
      if (markdown !== undefined) {
        try {
          await client.chat.postMessage({
            channel,
            thread_ts: threadTs,
            text,
            blocks: [{ type: 'markdown', text: markdown }],
            ...NO_PREVIEWS,
          });
          return;
        } catch {
          // Si Slack no acepta el bloque, el mensaje sale igual como texto plano.
        }
      }
      await client.chat.postMessage({ channel, thread_ts: threadTs, text, ...NO_PREVIEWS });
    },
    async postBlocks({ channel, threadTs, text, blocks }) {
      const response = await client.chat.postMessage({
        channel,
        thread_ts: threadTs,
        text,
        blocks: blocks as unknown as KnownBlock[],
        ...NO_PREVIEWS,
      });
      if (response.ts === undefined) throw new Error('Slack no devolvió el mensaje publicado');
      return { ts: response.ts };
    },
    async updateMessage({ channel, ts, text, blocks }) {
      await client.chat.update({
        channel,
        ts,
        text,
        blocks: blocks as unknown as KnownBlock[],
      });
    },
    async addReaction(channel, ts, name) {
      await client.reactions.add({ channel, timestamp: ts, name });
    },
    async threadMessages(channel, threadTs) {
      const response = await client.conversations.replies({ channel, ts: threadTs, limit: 100 });
      return (response.messages ?? []).flatMap((message) =>
        message.ts === undefined
          ? []
          : [
              {
                ts: message.ts,
                user: message.user,
                fromAgent:
                  message.bot_id !== undefined ||
                  (botUserId !== undefined && message.user === botUserId),
                text: message.text ?? '',
              },
            ],
      );
    },
    async userName(userId) {
      const { user } = await client.users.info({ user: userId });
      const candidates = [user?.profile?.display_name, user?.profile?.real_name, user?.real_name];
      return candidates.map((name) => name?.trim() ?? '').find((name) => name !== '') ?? null;
    },
    async uploadFile({ channel, threadTs, filename, path }) {
      await client.filesUploadV2({
        channel_id: channel,
        thread_ts: threadTs,
        filename,
        file: createReadStream(path),
      });
    },
    async uploadFiles({ channel, threadTs, text, files }) {
      try {
        // Un solo `files.completeUploadExternal` comparte todos los archivos en un mensaje: si
        // alguno no sube, no se publica nada.
        const since = new Date();
        const response = await client.filesUploadV2({
          channel_id: channel,
          thread_ts: threadTs,
          ...(text === '' ? {} : { initial_comment: text }),
          file_uploads: files.map((file) => ({
            filename: file.filename,
            file: createReadStream(file.path),
          })),
        });
        // Slack publica el mensaje un momento después de aceptar la subida: sin esta espera,
        // lo que se publique a continuación (el final del flujo) sale antes que los archivos.
        const inThread = await waitForFilesInThread(
          (query) => client.conversations.replies(query),
          { channel, threadTs, fileIds: uploadedFileIds(response), since },
        );
        return { inThread };
      } catch (error) {
        const { code, data } = error as { code?: unknown; data?: { error?: unknown } };
        if (code === ErrorCode.PlatformError) {
          throw new SlackRejectedError(typeof data?.error === 'string' ? data.error : 'error');
        }
        throw error;
      }
    },
  };
}

export function createWebSlackApi(botToken: string): SlackApi {
  return webSlackApi(new WebClient(botToken));
}

const START_TIMEOUT_MS = 20_000;

/** Conexión real: una app de Bolt en Socket Mode. */
export function boltConnect(log: Log): SlackConnect {
  return async (options) => {
    const logger = boltLogger(log, options.agentName);
    const receiver = new SocketModeReceiver({ appToken: options.appToken, logger });
    const app = new App({ token: options.botToken, receiver, logger });

    // Valida el token del bot y dice quién es; con uno malo falla aquí, antes de abrir nada.
    const auth = await app.client.auth.test();
    if (auth.user_id === undefined) throw new Error('Slack no devolvió el usuario del bot');
    const botUserId = auth.user_id;

    app.event('app_mention', async ({ event, body }) => {
      options.onEvent({ eventId: body.event_id, event });
      await Promise.resolve();
    });
    app.event('message', async ({ event, body }) => {
      options.onEvent({ eventId: body.event_id, event });
      await Promise.resolve();
    });
    // Los botones de una pregunta, de una respuesta rápida o de un aviso de atasco. Se confirma la recepción a Slack y se pasa como dato.
    app.action(BUTTON_ACTION_PATTERN, async ({ ack, body, action }) => {
      await ack();
      if (body.type !== 'block_actions' || !('block_id' in action)) return;
      if (action.type !== 'button') return;
      const channel = body.channel?.id;
      const messageTs = body.message?.ts;
      if (channel === undefined || messageTs === undefined) return;
      options.onAction({
        userId: body.user.id,
        channel,
        messageTs,
        blockId: action.block_id,
        actionId: action.action_id,
        value: action.value ?? '',
      });
    });
    app.error(async (error) => {
      log.warn({ agent: options.agentName }, `slack: ${error.message.slice(0, 300)}`);
      await Promise.resolve();
    });
    receiver.client.on('connected', () => {
      options.onState('connected');
    });
    receiver.client.on('reconnecting', () => {
      options.onState('reconnecting');
    });

    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        app.start(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new Error('Slack no respondió al abrir la conexión'));
          }, START_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      await app.stop().catch(() => undefined);
      throw error;
    } finally {
      clearTimeout(timer);
    }

    return {
      api: webSlackApi(app.client, botUserId),
      botUserId,
      botName: auth.user ?? null,
      team: auth.team ?? null,
      stop: async () => {
        await app.stop();
      },
    };
  };
}
