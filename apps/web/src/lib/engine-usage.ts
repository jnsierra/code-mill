import {
  ENGINE_USAGE_STALE_HOURS,
  type EngineAccountUsage,
  type RateLimitStatus,
} from '@code-mill/core';
import type { StatusTone } from './runs.js';

type UsageWindow = EngineAccountUsage['windows'][number];

export const RATE_LIMIT_STATUS_LABELS: Record<RateLimitStatus, string> = {
  allowed: 'Con cupo',
  allowed_warning: 'Cerca del límite',
  rejected: 'Límite alcanzado',
  unknown: 'Sin clasificar',
};

export const RATE_LIMIT_STATUS_TONES: Record<RateLimitStatus, StatusTone> = {
  allowed: 'done',
  allowed_warning: 'timeout',
  rejected: 'failed',
  unknown: 'cancelled',
};

const WINDOW_LABELS: Record<string, string> = {
  five_hour: 'Sesión de 5 horas',
  seven_day: 'Semana (7 días)',
  seven_day_opus: 'Semana (7 días), Opus',
  seven_day_sonnet: 'Semana (7 días), Sonnet',
  limit: 'Límite de la suscripción',
};

export function windowLabel(window: string): string {
  return WINDOW_LABELS[window] ?? window.replaceAll('_', ' ');
}

export function accountLabel(profile: string | null): string {
  return profile === null ? 'Login global de sbx' : `Perfil «${profile}»`;
}

/** Porcentaje entero usado, o `null` si el motor no lo dio. */
export function utilizationPercent(window: UsageWindow): number | null {
  return window.utilization === null ? null : Math.round(window.utilization * 100);
}

/**
 * Por qué un dato ya no es de fiar: la ventana se reinició después de verla (el porcentaje real
 * es otro) o hace más de `ENGINE_USAGE_STALE_HOURS` horas que ninguna ejecución lo informa.
 */
export function staleReason(window: UsageWindow, now: number): 'reset' | 'old' | null {
  if (window.resetsAt !== null && window.resetsAt.getTime() <= now) return 'reset';
  if (now - window.observedAt.getTime() > ENGINE_USAGE_STALE_HOURS * 3_600_000) return 'old';
  return null;
}
