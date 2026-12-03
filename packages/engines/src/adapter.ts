import type { Engine, RunnerEvent } from '@code-mill/core';

export interface EngineCommandInput {
  /** Prompt completo. Va como un solo argumento del comando. */
  prompt: string;
  model: string;
  maxTurns: number;
}

/** Cómo terminó el motor, según su propia salida y su código de salida. */
export interface EngineOutcome {
  ok: boolean;
  /** Por qué falló, en una frase. */
  error?: string;
  costUsd?: number;
}

/** Convierte la salida de un motor, línea a línea, en eventos comunes. */
export interface EngineOutputParser {
  /** Una línea completa de la salida estándar. */
  push(line: string): RunnerEvent[];
  /** Fin de la salida: los eventos que falten y el veredicto. */
  finish(exitCode: number): { events: RunnerEvent[]; outcome: EngineOutcome };
}

export interface EngineAdapter {
  readonly engine: Engine;
  /** Carpeta del sandbox donde el motor busca skills. Está fuera del repo. */
  readonly skillsDir: string;
  /** Comando headless, como lista de argumentos. Nunca se arma una línea de shell. */
  buildCommand(input: EngineCommandInput): string[];
  createParser(): EngineOutputParser;
}

/** Modelo con el que el motor decide por su cuenta: no se le pasa ninguno. */
export const DEFAULT_MODEL = 'default';

export function modelArgs(model: string): string[] {
  return model === DEFAULT_MODEL ? [] : ['--model', model];
}

/** Texto de un valor cualquiera, para mostrarlo en un evento. */
export function toText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return JSON.stringify(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Línea de salida como objeto JSON, o `null` si no lo es. */
export function parseJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
