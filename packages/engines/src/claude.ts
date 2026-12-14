import type { RunnerEvent, RunnerMcpServer } from '@code-mill/core';
import {
  asNumber,
  asRecord,
  checkedMcpBlockedArgs,
  checkedToolNames,
  modelArgs,
  parseJsonLine,
  rateLimitWindow,
  toText,
  type EngineAdapter,
  type EngineCommandInput,
  type EngineOutcome,
  type EngineOutputParser,
} from './adapter.js';

/** Texto de un `tool_result`: puede venir como cadena o como lista de bloques. */
function resultText(content: unknown): string {
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        const record = asRecord(block);
        return record.type === 'text' ? toText(record.text) : `[${toText(record.type)}]`;
      })
      .join('\n');
  }
  return toText(content);
}

/** Nombres de los servidores MCP que anuncia el motor al arrancar, si los anuncia. */
function mcpServerNames(servers: unknown): string[] | undefined {
  if (!Array.isArray(servers)) return undefined;
  return servers.map((server) => toText(asRecord(server).name));
}

/**
 * Ventanas de límite de la suscripción que Claude informa en `rate_limit_info`: una por clave de
 * `unifiedWindows` (`five_hour`, `seven_day`…), con su utilización. Sin ellas, la ventana única
 * de `rateLimitType`. Es lo único que se toma del evento: nada de texto libre.
 */
function rateLimitEvents(info: Record<string, unknown>): RunnerEvent[] {
  const unified = asRecord(info.unifiedWindows);
  const windows = Object.entries(unified)
    .slice(0, 8)
    .map(([name, value]) => rateLimitWindow(name, asRecord(value)));
  if (windows.length === 0) windows.push(rateLimitWindow(info.rateLimitType, info));
  const valid = windows.filter((window) => window !== null);
  return valid.length === 0 ? [] : [{ type: 'rate_limit', payload: { windows: valid } }];
}

class ClaudeParser implements EngineOutputParser {
  private outcome: EngineOutcome | null = null;

  push(line: string): RunnerEvent[] {
    const event = parseJsonLine(line);
    if (!event) return [{ type: 'log', payload: { stream: 'stdout', text: line } }];

    switch (event.type) {
      case 'system':
        if (event.subtype !== 'init') return [];
        return [
          {
            type: 'log',
            payload: {
              text: `Claude Code ${toText(event.claude_code_version)} con el modelo ${toText(event.model)}`,
              model: event.model,
              skills: event.skills,
              // Debe ser una lista vacía: el comando arranca sin servidores MCP.
              mcpServers: mcpServerNames(event.mcp_servers),
              // Las bloqueadas con `--disallowedTools` no deben estar aquí.
              tools: Array.isArray(event.tools) ? event.tools.map(toText) : undefined,
            },
          },
        ];
      case 'assistant':
        return this.blocks(event).flatMap((block): RunnerEvent[] => {
          if (block.type === 'text' && toText(block.text).trim() !== '') {
            return [{ type: 'message', payload: { text: toText(block.text) } }];
          }
          if (block.type === 'tool_use') {
            return [
              { type: 'tool_use', payload: { id: block.id, name: block.name, input: block.input } },
            ];
          }
          return []; // razonamiento y otros bloques internos
        });
      case 'user':
        // Los bloques de texto del turno "user" son contenido que inyecta el propio motor
        // (por ejemplo el cuerpo de una skill); solo interesan los resultados de herramientas.
        return this.blocks(event)
          .filter((block) => block.type === 'tool_result')
          .map((block) => ({
            type: 'tool_result' as const,
            payload: {
              toolUseId: block.tool_use_id,
              content: resultText(block.content),
              isError: block.is_error === true,
            },
          }));
      case 'result':
        return this.result(event);
      case 'rate_limit_event':
        return rateLimitEvents(asRecord(event.rate_limit_info));
      default:
        return []; // avisos internos
    }
  }

  finish(exitCode: number): { events: RunnerEvent[]; outcome: EngineOutcome } {
    if (this.outcome === null) {
      const error = `Claude terminó sin dar un resultado (código de salida ${exitCode})`;
      return {
        events: [{ type: 'error', payload: { message: error } }],
        outcome: { ok: false, error },
      };
    }
    if (this.outcome.ok && exitCode !== 0) {
      const error = `Claude terminó con código de salida ${exitCode}`;
      return {
        events: [{ type: 'error', payload: { message: error } }],
        outcome: { ...this.outcome, ok: false, error },
      };
    }
    return { events: [], outcome: this.outcome };
  }

  private blocks(event: Record<string, unknown>): Record<string, unknown>[] {
    const content = asRecord(event.message).content;
    if (typeof content === 'string') return [{ type: 'text', text: content }];
    return Array.isArray(content) ? content.map(asRecord) : [];
  }

  private result(event: Record<string, unknown>): RunnerEvent[] {
    const usage = asRecord(event.usage);
    const costUsd = asNumber(event.total_cost_usd);
    const turns = asNumber(event.num_turns);
    const events: RunnerEvent[] = [];
    const ok = event.subtype === 'success' && event.is_error !== true;

    if (ok) {
      this.outcome = { ok: true, ...(costUsd === undefined ? {} : { costUsd }) };
      events.push({
        type: 'result',
        payload: { text: toText(event.result), turns, durationMs: asNumber(event.duration_ms) },
      });
    } else {
      const error = describeFailure(event);
      this.outcome = { ok: false, error, ...(costUsd === undefined ? {} : { costUsd }) };
      events.push({ type: 'error', payload: { message: error, subtype: event.subtype } });
    }
    events.push({
      type: 'usage',
      payload: {
        inputTokens: asNumber(usage.input_tokens),
        outputTokens: asNumber(usage.output_tokens),
        cacheReadTokens: asNumber(usage.cache_read_input_tokens),
        cacheWriteTokens: asNumber(usage.cache_creation_input_tokens),
        costUsd,
        turns,
      },
    });
    return events;
  }
}

function describeFailure(event: Record<string, unknown>): string {
  if (event.subtype === 'error_max_turns') {
    return `Claude alcanzó el máximo de turnos (${toText(event.num_turns)}) sin terminar`;
  }
  const detail = toText(event.result).trim();
  const kind = toText(event.subtype) || 'error';
  return detail === '' ? `Claude terminó con ${kind}` : `Claude terminó con ${kind}: ${detail}`;
}

/**
 * Herramientas que esta versión del agente no puede usar, y las de sus servidores MCP que se
 * bloquean. La opción admite varios valores seguidos, así que va en un solo argumento con `=` y
 * los nombres separados por comas: nunca se come el argumento siguiente. Sin ninguna no se pasa.
 */
function disallowedToolsArgs(
  tools: readonly string[],
  servers: readonly RunnerMcpServer[],
): string[] {
  const names = [...checkedToolNames(tools), ...checkedMcpBlockedArgs(servers)];
  return names.length === 0 ? [] : [`--disallowedTools=${names.join(',')}`];
}

/** Archivo de configuración que lee `--mcp-config`: la forma `{ mcpServers: { <nombre>: {...} } }`. */
function claudeMcpConfig(servers: readonly RunnerMcpServer[]): string {
  const config: Record<string, unknown> = {};
  for (const server of servers) {
    config[server.name] = {
      type: server.type,
      url: server.url,
      ...(server.headers.length === 0
        ? {}
        : { headers: Object.fromEntries(server.headers.map((h) => [h.name, h.value])) }),
    };
  }
  return JSON.stringify({ mcpServers: config }, null, 2);
}

/** La ruta del archivo va en un solo argumento con `=`: solo caracteres de una ruta simple. */
const MCP_CONFIG_PATH = /^\/[A-Za-z0-9._/-]{1,200}$/;

function mcpConfigArgs(mcp: EngineCommandInput['mcp']): string[] {
  if (!mcp || mcp.servers.length === 0) return [];
  if (!MCP_CONFIG_PATH.test(mcp.configPath) || mcp.configPath.includes('..')) {
    throw new Error(`ruta de configuración MCP inválida: ${JSON.stringify(mcp.configPath)}`);
  }
  return [`--mcp-config=${mcp.configPath}`];
}

export const claudeAdapter: EngineAdapter = {
  engine: 'claude',
  skillsDir: '/home/agent/.claude/skills',
  buildCommand: ({ prompt, model, maxTurns, disallowedTools, mcp }) => [
    'claude',
    '--print',
    '--output-format',
    'stream-json',
    '--verbose', // obligatorio con stream-json
    '--dangerously-skip-permissions', // solo dentro del sandbox
    // Solo los servidores MCP del agente: el login de Claude del host trae al sandbox los
    // conectores de esa cuenta (correo, documentos, Figma) y el motor los usaría con permisos
    // omitidos. Con esta opción solo se cargan los de `--mcp-config` (ninguno si el agente no
    // tiene), tampoco los de un `.mcp.json` del repo. No la quites nunca.
    '--strict-mcp-config',
    ...mcpConfigArgs(mcp),
    ...disallowedToolsArgs(disallowedTools, mcp?.servers ?? []),
    ...modelArgs(model),
    '--max-turns',
    String(maxTurns),
    // Tras `--` nada se lee como opción, aunque el prompt empiece con un guion.
    '--',
    prompt,
  ],
  mcpConfig: claudeMcpConfig,
  createParser: () => new ClaudeParser(),
};
