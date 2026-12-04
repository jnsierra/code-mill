import type { RunnerEvent } from '@code-mill/core';
import {
  asNumber,
  asRecord,
  checkedToolNames,
  modelArgs,
  parseJsonLine,
  toText,
  type EngineAdapter,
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
      default:
        return []; // rate_limit_event y demás avisos internos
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
 * Herramientas que esta versión del agente no puede usar. La opción admite varios valores
 * seguidos, así que va en un solo argumento con `=` y los nombres separados por comas: nunca se
 * come el argumento siguiente. Sin herramientas no se pasa.
 */
function disallowedToolsArgs(tools: readonly string[]): string[] {
  const names = checkedToolNames(tools);
  return names.length === 0 ? [] : [`--disallowedTools=${names.join(',')}`];
}

export const claudeAdapter: EngineAdapter = {
  engine: 'claude',
  skillsDir: '/home/agent/.claude/skills',
  buildCommand: ({ prompt, model, maxTurns, disallowedTools }) => [
    'claude',
    '--print',
    '--output-format',
    'stream-json',
    '--verbose', // obligatorio con stream-json
    '--dangerously-skip-permissions', // solo dentro del sandbox
    // Sin servidores MCP: el login de Claude del host trae al sandbox los conectores de esa
    // cuenta (correo, documentos, Figma) y el motor los usaría con permisos omitidos. Con esta
    // opción y sin `--mcp-config` no se carga ninguno, tampoco los de un `.mcp.json` del repo.
    '--strict-mcp-config',
    ...disallowedToolsArgs(disallowedTools),
    ...modelArgs(model),
    '--max-turns',
    String(maxTurns),
    // Tras `--` nada se lee como opción, aunque el prompt empiece con un guion.
    '--',
    prompt,
  ],
  createParser: () => new ClaudeParser(),
};
