import type { SlackThreadMessage } from '@code-mill/core';

export interface SlackPost {
  channel: string;
  threadTs: string;
  /** Texto plano: lo que se ve en las notificaciones y si Slack no acepta `markdown`. */
  text: string;
  /** El mismo contenido en Markdown estándar, para respuestas de un motor. */
  markdown?: string;
}

/** Un bloque de Block Kit. Los arma `questions.ts`; aquí solo se transportan. */
export type SlackBlock = Record<string, unknown>;

export interface SlackBlocksPost {
  channel: string;
  threadTs: string;
  /** Texto plano: lo que se ve en las notificaciones. */
  text: string;
  blocks: SlackBlock[];
}

export interface SlackMessageUpdate {
  channel: string;
  /** El mensaje a reemplazar. */
  ts: string;
  text: string;
  blocks: SlackBlock[];
}

/** Varios archivos que se publican juntos, en un solo mensaje. */
export interface SlackFilesUpload {
  channel: string;
  threadTs: string;
  /** Texto que acompaña a los archivos. Vacío: van solos. */
  text: string;
  files: { filename: string; path: string }[];
}

/**
 * Slack respondió que no: el archivo no cabe, el tipo no se admite, falta un permiso, el canal
 * no existe. Reintentar no cambia nada. Cualquier otro error (red, límite de peticiones) se
 * toma por pasajero.
 */
export class SlackRejectedError extends Error {
  constructor(
    /** Código que dio Slack, por ejemplo `file_too_large` o `missing_scope`. */
    readonly reason: string,
  ) {
    super(`Slack rechazó la petición: ${reason}`);
    this.name = 'SlackRejectedError';
  }
}

/** Lo que code-mill usa de la API de Slack con el token del bot de un agente. */
export interface SlackApi {
  postMessage(post: SlackPost): Promise<void>;
  /** Publica un mensaje con bloques (los botones de una pregunta) y devuelve cuál fue. */
  postBlocks(post: SlackBlocksPost): Promise<{ ts: string }>;
  /** Reemplaza el contenido de un mensaje propio. */
  updateMessage(update: SlackMessageUpdate): Promise<void>;
  addReaction(channel: string, ts: string, name: string): Promise<void>;
  /** Mensajes de un hilo, del más antiguo al más reciente. */
  threadMessages(channel: string, threadTs: string): Promise<SlackThreadMessage[]>;
  uploadFile(file: {
    channel: string;
    threadTs: string;
    filename: string;
    path: string;
  }): Promise<void>;
  /**
   * Sube varios archivos al hilo como un solo mensaje, con su texto: o salen todos o no sale
   * ninguno. Lanza `SlackRejectedError` si Slack los rechaza.
   */
  uploadFiles(upload: SlackFilesUpload): Promise<void>;
}

/** Evento tal como llega por Socket Mode: el identificador del sobre y su contenido. */
export interface SlackEnvelope {
  eventId: string;
  event: unknown;
}

/** La pulsación de un botón, tal como llega por Socket Mode. Todo es dato: solo se compara. */
export interface SlackAction {
  userId: string;
  channel: string;
  /** Mensaje que lleva el botón. */
  messageTs: string;
  blockId: string;
  actionId: string;
  value: string;
}
