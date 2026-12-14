import type { RunnerEvent } from '@code-mill/core';
import {
  asNumber,
  asRecord,
  modelArgs,
  parseJsonLine,
  toText,
  type EngineAdapter,
  type EngineOutcome,
  type EngineOutputParser,
} from './adapter.js';

/** Texto con que Codex rechaza una ejecución cuando la suscripción llegó a su límite. */
const USAGE_LIMIT_MESSAGE = /usage limit/i;

class CodexParser implements EngineOutputParser {
  private completed = false;
  private failure: string | null = null;
  private lastMessage = '';

  push(line: string): RunnerEvent[] {
    const event = parseJsonLine(line);
    if (!event) return [{ type: 'log', payload: { stream: 'stdout', text: line } }];

    switch (event.type) {
      case 'thread.started':
        return [{ type: 'log', payload: { text: 'Codex iniciado', threadId: event.thread_id } }];
      case 'item.started':
        return this.item(asRecord(event.item), 'started');
      case 'item.completed':
        return this.item(asRecord(event.item), 'completed');
      case 'turn.completed': {
        this.completed = true;
        const usage = asRecord(event.usage);
        return [
          {
            type: 'usage',
            payload: {
              inputTokens: asNumber(usage.input_tokens),
              outputTokens: asNumber(usage.output_tokens),
              cacheReadTokens: asNumber(usage.cached_input_tokens),
              cacheWriteTokens: asNumber(usage.cache_write_input_tokens),
            },
          },
        ];
      }
      case 'turn.failed': {
        const message = toText(asRecord(event.error).message) || 'Codex informó un fallo';
        this.failure = message;
        return [
          { type: 'error', payload: { message } },
          // Codex no informa el uso mientras anda bien: solo se ve cuando rechaza por el límite.
          ...(USAGE_LIMIT_MESSAGE.test(message)
            ? [
                {
                  type: 'rate_limit' as const,
                  payload: { windows: [{ window: 'limit', status: 'rejected' }] },
                },
              ]
            : []),
        ];
      }
      case 'error':
        // No es un fallo: Codex lo emite también cuando reintenta una conexión y sigue.
        return [{ type: 'log', payload: { level: 'warn', text: toText(event.message) } }];
      default:
        return []; // turn.started y otros avisos sin contenido
    }
  }

  finish(exitCode: number): { events: RunnerEvent[]; outcome: EngineOutcome } {
    const error =
      this.failure ??
      (exitCode !== 0
        ? `Codex terminó con código de salida ${exitCode}`
        : this.completed
          ? null
          : 'Codex terminó sin completar el turno');
    if (error !== null) {
      // `turn.failed` ya dejó su evento de error.
      const events: RunnerEvent[] =
        this.failure === null ? [{ type: 'error', payload: { message: error } }] : [];
      return { events, outcome: { ok: false, error } };
    }
    // Codex no tiene un evento de resultado: su respuesta es el último mensaje del agente.
    return {
      events: [{ type: 'result', payload: { text: this.lastMessage } }],
      outcome: { ok: true },
    };
  }

  private item(item: Record<string, unknown>, phase: 'started' | 'completed'): RunnerEvent[] {
    const id = item.id;
    switch (item.type) {
      case 'agent_message':
        if (phase !== 'completed') return [];
        this.lastMessage = toText(item.text);
        return [{ type: 'message', payload: { text: this.lastMessage } }];
      case 'command_execution':
        return phase === 'started'
          ? [{ type: 'tool_use', payload: { id, name: 'shell', input: { command: item.command } } }]
          : [
              {
                type: 'tool_result',
                payload: {
                  toolUseId: id,
                  content: toText(item.aggregated_output),
                  isError: item.exit_code !== 0,
                  exitCode: item.exit_code,
                },
              },
            ];
      case 'mcp_tool_call':
        return phase === 'started'
          ? [
              {
                type: 'tool_use',
                payload: {
                  id,
                  name: `${toText(item.server)}.${toText(item.tool)}`,
                  input: item.arguments,
                },
              },
            ]
          : [
              {
                type: 'tool_result',
                payload: {
                  toolUseId: id,
                  content: toText(item.result ?? item.error),
                  isError: item.status === 'failed',
                },
              },
            ];
      case 'file_change':
        if (phase !== 'completed') return [];
        return [
          {
            type: 'tool_use',
            payload: { id, name: 'file_change', input: { changes: item.changes } },
          },
        ];
      case 'web_search':
        if (phase !== 'completed') return [];
        return [
          { type: 'tool_use', payload: { id, name: 'web_search', input: { query: item.query } } },
        ];
      case 'error':
        return [{ type: 'log', payload: { level: 'warn', text: toText(item.message) } }];
      default:
        return []; // razonamiento, listas de tareas
    }
  }
}

export const codexAdapter: EngineAdapter = {
  engine: 'codex',
  skillsDir: '/home/agent/.agents/skills',
  // Codex no tiene un tope de turnos: el límite que aplica es el tiempo máximo de la ejecución.
  // `disallowedTools` no se usa: `codex exec` (0.172) no tiene una lista de herramientas por
  // nombre, solo `--enable`/`--disable` de características enteras (`features.<nombre>`), que no
  // son herramientas. El panel dice que el campo solo aplica a Claude.
  buildCommand: ({ prompt, model }) => [
    'codex',
    'exec',
    '--json',
    '--dangerously-bypass-approvals-and-sandbox', // solo dentro del sandbox
    // Sin servidores MCP: `sbx` configura en el sandbox una pasarela MCP del host
    // (`mcp-gateway`) con la que el motor podría buscar y agregar servidores.
    '-c',
    'mcp_servers.mcp-gateway.enabled=false',
    ...modelArgs(model),
    '--',
    prompt,
  ],
  // Sin MCP en esta versión: la sintaxis de encabezados de `-c mcp_servers.*` no está verificada
  // y el plano de control rechaza un agente Codex con servidores MCP.
  mcpConfig: () => null,
  createParser: () => new CodexParser(),
};
