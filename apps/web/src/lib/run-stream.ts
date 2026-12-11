import {
  RUN_STREAM_END,
  RUN_STREAM_EVENT,
  runEventViewSchema,
  type RunEventView,
} from '@code-mill/core';
import { useEffect, useState } from 'react';
import { useProjectScope } from '../project.js';

/** `lost`: se cortó y no se pudo volver a conectar; hay que recargar. */
export type StreamState = 'connecting' | 'live' | 'reconnecting' | 'ended' | 'lost';

export interface RunStream {
  events: RunEventView[];
  state: StreamState;
}

/** Agrega un evento respetando el orden y sin duplicar (una reconexión puede repetir alguno). */
export function appendEvent(events: RunEventView[], event: RunEventView): RunEventView[] {
  const last = events.at(-1);
  if (last === undefined || event.seq > last.seq) return [...events, event];
  if (events.some((existing) => existing.seq === event.seq)) return events;
  return [...events, event].sort((a, b) => a.seq - b.seq);
}

/** Lo que se usa de `EventSource`; las pruebas ponen uno de mentira. */
export interface EventSourceLike {
  readyState: number;
  onopen: (() => void) | null;
  onerror: (() => void) | null;
  addEventListener(type: string, listener: (message: { data: string }) => void): void;
  close(): void;
}

export interface RunStreamOptions {
  onEvent: (event: RunEventView) => void;
  onState: (state: StreamState) => void;
  createSource?: (url: string) => EventSourceLike;
  /** Espera antes de volver a conectar cuando el navegador ya no lo intenta. */
  retryMs?: number;
  maxRetries?: number;
}

const CLOSED = 2; // EventSource.CLOSED

/**
 * Abre el flujo de eventos de una ejecución y lo mantiene hasta que termine. Devuelve cómo
 * cerrarlo. `streamPath` es la ruta del flujo ya con su proyecto
 * (`/api/p/<proyecto>/runs/<id>/stream`).
 *
 * Si la conexión se cae, `EventSource` reconecta solo y envía `Last-Event-ID`. Pero si al
 * reconectar el servidor responde con un error (por ejemplo 503 mientras se reinicia), el
 * navegador se rinde para siempre: en ese caso se abre una conexión nueva desde el último
 * evento recibido (`?after=`), unas cuantas veces.
 */
export function openRunStream(streamPath: string, options: RunStreamOptions): () => void {
  const createSource =
    options.createSource ?? ((url: string) => new EventSource(url) as unknown as EventSourceLike);
  const retryMs = options.retryMs ?? 3000;
  const maxRetries = options.maxRetries ?? 40;
  let source: EventSourceLike | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastSeq = 0;
  let retries = 0;
  let finished = false;

  const connect = () => {
    timer = null;
    const current = createSource(`${streamPath}${lastSeq > 0 ? `?after=${lastSeq}` : ''}`);
    source = current;
    current.onopen = () => {
      retries = 0;
      options.onState('live');
    };
    current.onerror = () => {
      if (finished) return;
      if (current.readyState !== CLOSED) {
        options.onState('reconnecting'); // el navegador reintenta por su cuenta
        return;
      }
      current.close();
      if (retries >= maxRetries) {
        finished = true;
        options.onState('lost');
        return;
      }
      retries += 1;
      options.onState('reconnecting');
      timer = setTimeout(connect, retryMs);
    };
    current.addEventListener(RUN_STREAM_EVENT, (message) => {
      const parsed = runEventViewSchema.safeParse(JSON.parse(message.data));
      if (!parsed.success) return;
      lastSeq = Math.max(lastSeq, parsed.data.seq);
      options.onEvent(parsed.data);
    });
    current.addEventListener(RUN_STREAM_END, () => {
      finished = true;
      current.close(); // terminó: sin esto, EventSource volvería a conectar
      options.onState('ended');
    });
  };
  connect();

  return () => {
    finished = true;
    if (timer) clearTimeout(timer);
    source?.close();
  };
}

/**
 * Eventos de una ejecución, en vivo: al abrir llega todo lo anterior y después lo nuevo.
 *
 * El componente que lo usa debe llevar un `key` con el proyecto y la ejecución: así, al cambiar de
 * una a otra, empieza vacío. El flujo además se reabre si cambia cualquiera de los dos.
 */
export function useRunStream(runId: string, onStatusChange: () => void): RunStream {
  const scope = useProjectScope();
  const streamPath = scope.api(`/runs/${runId}/stream`);
  const [events, setEvents] = useState<RunEventView[]>([]);
  const [state, setState] = useState<StreamState>('connecting');

  useEffect(
    () =>
      openRunStream(streamPath, {
        onEvent: (event) => {
          setEvents((current) => appendEvent(current, event));
          if (event.type === 'status') onStatusChange();
        },
        onState: (next) => {
          setState(next);
          if (next === 'ended') onStatusChange();
        },
      }),
    // `onStatusChange` no entra en las dependencias: cambiarlo no debe reabrir el flujo.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [streamPath],
  );

  return { events, state };
}
