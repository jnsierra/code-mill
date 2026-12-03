import type { RunStatus, RunSummary } from '@code-mill/core';

export const RUN_STATUS_LABELS: Record<RunStatus, string> = {
  queued: 'en cola',
  preparing: 'preparando',
  running: 'en curso',
  cancelling: 'cancelando',
  succeeded: 'terminada',
  failed: 'fallida',
  cancelled: 'cancelada',
  timed_out: 'tiempo agotado',
};

/** Clase de la insignia de cada estado. */
export const RUN_STATUS_BADGES: Record<RunStatus, string> = {
  queued: 'wait',
  preparing: 'live',
  running: 'live',
  cancelling: 'wait',
  succeeded: 'ok',
  failed: 'bad',
  cancelled: 'off',
  timed_out: 'bad',
};

export const ORIGIN_LABELS: Record<RunSummary['origin'], string> = {
  slack: 'Slack',
  panel: 'panel',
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
