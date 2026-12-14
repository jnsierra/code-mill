import {
  ENGINE_TOOL_NAME_PATTERN,
  MCP_BLOCKED_ARG_PATTERN,
  RATE_LIMIT_STATUSES,
  RATE_LIMIT_WINDOW_PATTERN,
  mcpBlockedToolArg,
  type RateLimitStatus,
  type RateLimitWindow,
  type Engine,
  type RunnerEvent,
  type RunnerMcpServer,
} from '@code-mill/core';

export interface EngineCommandInput {
  /** Prompt completo. Va como un solo argumento del comando. */
  prompt: string;
  model: string;
  maxTurns: number;
  /**
   * Herramientas propias del motor que no puede usar. Vacía: todas. Solo Claude tiene cómo
   * bloquearlas; Codex la ignora.
   */
  disallowedTools: readonly string[];
  /**
   * Servidores MCP del agente y la ruta, dentro del sandbox, del archivo de configuración que el
   * runner escribió con `EngineAdapter.mcpConfig`. Sin él (o sin servidores) el motor arranca sin
   * ninguno.
   */
  mcp?: { configPath: string; servers: readonly RunnerMcpServer[] } | null;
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
  /**
   * Contenido del archivo de configuración MCP del motor, o `null` si el motor no admite MCP en
   * esta versión. Lleva los valores de los encabezados: el runner lo escribe con permisos 0600 y
   * nunca lo pone en un argumento ni en un evento.
   */
  mcpConfig(servers: readonly RunnerMcpServer[]): string | null;
  createParser(): EngineOutputParser;
}

/** Modelo con el que el motor decide por su cuenta: no se le pasa ninguno. */
export const DEFAULT_MODEL = 'default';

export function modelArgs(model: string): string[] {
  return model === DEFAULT_MODEL ? [] : ['--model', model];
}

/**
 * Nombres de herramientas a bloquear, revisados de nuevo antes de llegar a un comando: vienen ya
 * validados del plano de control, pero aquí acaban como argumento. Lanza si alguno no sirve.
 */
export function checkedToolNames(tools: readonly string[]): string[] {
  for (const tool of tools) {
    if (!ENGINE_TOOL_NAME_PATTERN.test(tool)) {
      throw new Error(`nombre de herramienta inválido: ${JSON.stringify(tool)}`);
    }
  }
  return [...tools];
}

/**
 * Argumentos `mcp__<servidor>__<herramienta>` de las herramientas MCP bloqueadas, revisados de
 * nuevo: vienen validados del plano de control, pero aquí acaban en la línea de comandos.
 */
export function checkedMcpBlockedArgs(servers: readonly RunnerMcpServer[]): string[] {
  const args = servers.flatMap((server) =>
    server.blockedTools.map((tool) => mcpBlockedToolArg(server.name, tool)),
  );
  for (const arg of args) {
    if (!MCP_BLOCKED_ARG_PATTERN.test(arg)) {
      throw new Error(`herramienta MCP inválida: ${JSON.stringify(arg)}`);
    }
  }
  return args;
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

/** Estado de una ventana de límite según el motor; lo que no se reconoce queda `unknown`. */
export function rateLimitStatus(value: unknown): RateLimitStatus {
  return (RATE_LIMIT_STATUSES as readonly unknown[]).includes(value)
    ? (value as RateLimitStatus)
    : 'unknown';
}

/**
 * Ventana de límite saneada: solo enumerados y números, nunca texto del motor. `null` si el nombre
 * no sirve. La utilización fuera de 0 a 1 se descarta en vez de recortarla.
 */
export function rateLimitWindow(
  name: unknown,
  info: Record<string, unknown>,
): RateLimitWindow | null {
  if (typeof name !== 'string' || !RATE_LIMIT_WINDOW_PATTERN.test(name)) return null;
  const utilization = asNumber(info.utilization);
  const resetsAt = asNumber(info.resetsAt);
  return {
    window: name,
    status: rateLimitStatus(info.status),
    utilization:
      utilization !== undefined && utilization >= 0 && utilization <= 1 ? utilization : null,
    resetsAt:
      resetsAt !== undefined && Number.isInteger(resetsAt) && resetsAt >= 0 ? resetsAt : null,
  };
}
