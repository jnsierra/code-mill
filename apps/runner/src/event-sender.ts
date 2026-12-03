import type { RunnerEvent } from '@code-mill/core';
import { RunNotOwnedError, type ControlPlane } from './control-plane.js';

const MAX_BATCH = 200;
const FLUSH_INTERVAL_MS = 500;
/** Un evento más grande que esto se recorta: es un log, no un almacén. */
const MAX_TEXT_CHARS = 16_000;

function clip(value: unknown): unknown {
  if (typeof value === 'string' && value.length > MAX_TEXT_CHARS) {
    return `${value.slice(0, MAX_TEXT_CHARS)}… [recortado: ${value.length} caracteres]`;
  }
  if (Array.isArray(value)) return value.map(clip);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clip(item)]));
  }
  return value;
}

/**
 * Junta los eventos de una ejecución y los envía por lotes, en orden. Si un envío falla, el
 * lote se reintenta con la misma posición, así que el plano de control no lo guarda dos veces.
 */
export class EventSender {
  private readonly pending: RunnerEvent[] = [];
  /** Posición del primer evento pendiente dentro del intento. */
  private sent = 0;
  private flushing: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly controlPlane: ControlPlane,
    private readonly runId: string,
    /** Se llama cuando el plano de control pide detener, o la ejecución ya no es nuestra. */
    private readonly onStop: (reason: 'cancel' | 'lost') => void,
    private readonly log: (message: string) => void,
  ) {}

  push(type: RunnerEvent['type'], payload: Record<string, unknown>): void {
    if (this.closed) return;
    this.pending.push({ type, payload: clip(payload) as Record<string, unknown> });
    if (this.pending.length >= MAX_BATCH) void this.flush();
    else
      this.timer ??= setTimeout(() => {
        this.timer = null;
        void this.flush();
      }, FLUSH_INTERVAL_MS);
  }

  /** Envía lo pendiente. No lanza: un fallo de red se reintenta en el siguiente envío. */
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /** Último envío, con reintentos, antes de cerrar la ejecución. */
  async close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    for (let attempt = 0; attempt < 5 && this.pending.length > 0 && !this.closed; attempt += 1) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      await this.flush();
    }
    this.closed = true;
  }

  private async drain(): Promise<void> {
    while (this.pending.length > 0 && !this.closed) {
      const batch = this.pending.slice(0, MAX_BATCH);
      try {
        const state = await this.controlPlane.sendEvents(this.runId, this.sent, batch);
        this.pending.splice(0, batch.length);
        this.sent += batch.length;
        if (state.stop) this.onStop('cancel');
      } catch (error) {
        if (error instanceof RunNotOwnedError) {
          this.closed = true;
          this.pending.length = 0;
          this.onStop('lost');
          return;
        }
        this.log(`no se pudieron enviar ${batch.length} eventos: ${(error as Error).message}`);
        return;
      }
    }
  }
}
