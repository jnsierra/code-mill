import type { RunStatus, RunSummary } from '@code-mill/core';

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'En cola',
  preparing: 'Preparando',
  running: 'En curso',
  cancelling: 'Cancelando',
  succeeded: 'Terminada',
  failed: 'Fallida',
  cancelled: 'Cancelada',
  timed_out: 'Tiempo agotado',
};

/** Tonos de color del sistema visual (`--st-<tono>` en `tokens.css`). */
export type StatusTone =
  'queued' | 'preparing' | 'running' | 'done' | 'failed' | 'cancelled' | 'timeout';

/** Tono de cada estado. `cancelling` es una espera: comparte tono con "en cola". */
export const RUN_STATUS_TONES: Record<RunStatus, StatusTone> = {
  queued: 'queued',
  preparing: 'preparing',
  running: 'running',
  cancelling: 'queued',
  succeeded: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  timed_out: 'timeout',
};

export const ORIGIN_LABELS: Record<RunSummary['origin'], string> = {
  slack: 'Slack',
  panel: 'Panel',
  api: 'API',
};

/** `1 min 05 s`, `42 s`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = String(seconds % 60).padStart(2, '0');
  if (minutes < 60) return `${minutes} min ${rest} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

/** Cuánto lleva o cuánto duró: desde que un runner la tomó hasta que terminó (o hasta ahora). */
export function runDuration(run: RunSummary, now: number): string {
  const start = run.startedAt ?? run.claimedAt;
  if (!start) return '—';
  return formatDuration((run.finishedAt?.getTime() ?? now) - start.getTime());
}

/** `04:12`, `1:02:07`: tiempo transcurrido, para la línea de tiempo. */
export function formatClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (value: number) => String(value).padStart(2, '0');
  const hours = Math.floor(seconds / 3600);
  const rest = `${pad(Math.floor((seconds % 3600) / 60))}:${pad(seconds % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
}

/** `hace 4 s`, `hace 6 min`, `hace 3 h`, `hace 2 d`. */
export function formatAgo(date: Date, now: number): string {
  const seconds = Math.max(0, Math.round((now - date.getTime()) / 1000));
  if (seconds < 60) return `hace ${seconds} s`;
  if (seconds < 3600) return `hace ${Math.floor(seconds / 60)} min`;
  if (seconds < 86_400) return `hace ${Math.floor(seconds / 3600)} h`;
  return `hace ${Math.floor(seconds / 86_400)} d`;
}

export function formatCost(costUsd: number | null): string {
  if (costUsd === null) return '—';
  return `US$ ${costUsd.toFixed(costUsd < 1 ? 4 : 2)}`;
}

/** Texto corto de una instrucción, para una celda de tabla. */
export function excerpt(text: string, max = 90): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Fecha de un `<input type="date">` (día local) como instante: su inicio o su final. */
export function dayBoundary(value: string, edge: 'start' | 'end'): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
