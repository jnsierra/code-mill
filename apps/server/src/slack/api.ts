import type { SlackThreadMessage } from '@code-mill/core';

export interface SlackPost {
  channel: string;
  threadTs: string;
  /** Texto plano: lo que se ve en las notificaciones y si Slack no acepta `markdown`. */
  text: string;
  /** El mismo contenido en Markdown estándar, para respuestas de un motor. */
  markdown?: string;
}

/** Lo que code-mill usa de la API de Slack con el token del bot de un agente. */
export interface SlackApi {
  postMessage(post: SlackPost): Promise<void>;
  addReaction(channel: string, ts: string, name: string): Promise<void>;
  /** Mensajes de un hilo, del más antiguo al más reciente. */
  threadMessages(channel: string, threadTs: string): Promise<SlackThreadMessage[]>;
  uploadFile(file: {
    channel: string;
    threadTs: string;
    filename: string;
    path: string;
  }): Promise<void>;
}

/** Evento tal como llega por Socket Mode: el identificador del sobre y su contenido. */
export interface SlackEnvelope {
  eventId: string;
  event: unknown;
}
