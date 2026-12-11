import type { RunEventView } from '@code-mill/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendEvent,
  openRunStream,
  type EventSourceLike,
  type StreamState,
} from './run-stream.js';

const event = (seq: number): RunEventView => ({
  seq,
  type: 'log',
  payload: { text: `evento ${seq}` },
  createdAt: new Date(0),
});

describe('appendEvent', () => {
  it('agrega al final los eventos que llegan en orden', () => {
    const events = [1, 2, 3].reduce<RunEventView[]>((all, seq) => appendEvent(all, event(seq)), []);
    expect(events.map((item) => item.seq)).toEqual([1, 2, 3]);
  });

  it('ignora uno repetido tras una reconexión', () => {
    const events = [event(1), event(2)];
    expect(appendEvent(events, event(2))).toBe(events);
    expect(appendEvent(events, event(1))).toBe(events);
  });

  it('coloca en su sitio uno que llega atrasado', () => {
    const events = appendEvent([event(1), event(3)], event(2));
    expect(events.map((item) => item.seq)).toEqual([1, 2, 3]);
  });
});

/** `EventSource` de mentira: la prueba decide qué llega y cuándo. */
class FakeSource implements EventSourceLike {
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  closed = false;
  private readonly listeners = new Map<string, (message: { data: string }) => void>();

  constructor(readonly url: string) {}

  addEventListener(type: string, listener: (message: { data: string }) => void): void {
    this.listeners.set(type, listener);
  }
  close(): void {
    this.closed = true;
    this.readyState = 2;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  emit(seq: number): void {
    const data = JSON.stringify({ ...event(seq), createdAt: '2026-12-03T00:00:00.000Z' });
    this.listeners.get('run-event')?.({ data });
  }
  end(): void {
    this.listeners.get('end')?.({ data: '{"status":"succeeded"}' });
  }
  /** La conexión se cae; `closed` es el caso en que el navegador ya no reintenta. */
  fail(closed: boolean): void {
    this.readyState = closed ? 2 : 0;
    this.onerror?.();
  }
}

describe('openRunStream', () => {
  let sources: FakeSource[];
  let seen: number[];
  let states: StreamState[];
  const open = (maxRetries = 3) =>
    openRunStream('/api/p/proyecto-a/runs/run-1/stream', {
      onEvent: (received) => seen.push(received.seq),
      onState: (state) => states.push(state),
      createSource: (url) => {
        const source = new FakeSource(url);
        sources.push(source);
        return source;
      },
      retryMs: 1000,
      maxRetries,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    sources = [];
    seen = [];
    states = [];
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('entrega los eventos y cierra cuando el servidor avisa que terminó', () => {
    open();
    expect(sources[0]?.url).toBe('/api/p/proyecto-a/runs/run-1/stream');
    sources[0]?.open();
    sources[0]?.emit(1);
    sources[0]?.emit(2);
    sources[0]?.end();
    expect(seen).toEqual([1, 2]);
    expect(states).toEqual(['live', 'ended']);
    expect(sources[0]?.closed).toBe(true);
    // Un error tardío no reabre nada.
    sources[0]?.fail(true);
    vi.advanceTimersByTime(10_000);
    expect(sources).toHaveLength(1);
  });

  it('si la conexión se cae y el navegador reintenta, solo marca "reconectando"', () => {
    open();
    sources[0]?.open();
    sources[0]?.fail(false);
    vi.advanceTimersByTime(10_000);
    expect(states).toEqual(['live', 'reconnecting']);
    expect(sources).toHaveLength(1);
    sources[0]?.open();
    expect(states.at(-1)).toBe('live');
  });

  it('si el servidor responde con error al reconectar, abre otra conexión desde el último evento', () => {
    open();
    sources[0]?.open();
    sources[0]?.emit(1);
    sources[0]?.emit(2);
    sources[0]?.fail(true); // p. ej. 503 mientras el servidor se reinicia
    expect(states.at(-1)).toBe('reconnecting');
    expect(sources).toHaveLength(1);

    vi.advanceTimersByTime(1000);
    expect(sources[1]?.url).toBe('/api/p/proyecto-a/runs/run-1/stream?after=2');
    sources[1]?.fail(true); // sigue caído
    vi.advanceTimersByTime(1000);
    expect(sources[2]?.url).toBe('/api/p/proyecto-a/runs/run-1/stream?after=2');

    sources[2]?.open();
    sources[2]?.emit(3);
    sources[2]?.end();
    expect(seen).toEqual([1, 2, 3]);
    expect(states.at(-1)).toBe('ended');
  });

  it('tras varios intentos seguidos sin éxito se da por perdido', () => {
    open(2);
    sources[0]?.fail(true);
    vi.advanceTimersByTime(1000);
    sources[1]?.fail(true);
    vi.advanceTimersByTime(1000);
    sources[2]?.fail(true);
    vi.advanceTimersByTime(10_000);
    expect(sources).toHaveLength(3);
    expect(states.at(-1)).toBe('lost');
  });

  it('una conexión que vuelve a abrir reinicia la cuenta de intentos', () => {
    open(1);
    sources[0]?.fail(true);
    vi.advanceTimersByTime(1000);
    sources[1]?.open();
    sources[1]?.fail(true);
    vi.advanceTimersByTime(1000);
    expect(sources).toHaveLength(3);
    expect(states.at(-1)).toBe('reconnecting');
  });

  it('al cerrar desde fuera no quedan conexiones ni reintentos pendientes', () => {
    const close = open();
    sources[0]?.fail(true);
    close();
    vi.advanceTimersByTime(10_000);
    expect(sources).toHaveLength(1);
    expect(sources[0]?.closed).toBe(true);
  });
});
