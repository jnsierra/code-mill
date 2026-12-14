import { readFileSync } from 'node:fs';
import type { RunnerEvent } from '@code-mill/core';
import { rateLimitPayloadSchema, runnerEventSchema } from '@code-mill/core';
import { describe, expect, it } from 'vitest';
import type { EngineAdapter } from './adapter.js';
import { claudeAdapter } from './claude.js';
import { codexAdapter } from './codex.js';

/** Pasa una salida grabada por el adaptador, como lo hace el runner. */
function replay(adapter: EngineAdapter, lines: string[], exitCode = 0) {
  const parser = adapter.createParser();
  const events: RunnerEvent[] = lines.flatMap((line) => parser.push(line));
  const end = parser.finish(exitCode);
  return { events: [...events, ...end.events], outcome: end.outcome };
}

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
    .split('\n')
    .filter(Boolean);

const kinds = (events: RunnerEvent[]) => events.map((event) => event.type);

describe('adaptador de Claude', () => {
  it('arma el comando headless con el prompt como último argumento, tras "--"', () => {
    const prompt = '--help; rm -rf / $(whoami)\n<pedido>\nhola\n</pedido>';
    expect(
      claudeAdapter.buildCommand({ prompt, model: 'sonnet', maxTurns: 40, disallowedTools: [] }),
    ).toEqual([
      'claude',
      '--print',
      '--output-format',
      'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
      '--strict-mcp-config',
      '--model',
      'sonnet',
      '--max-turns',
      '40',
      '--',
      prompt,
    ]);
  });

  it('no carga servidores MCP: ni los de la cuenta de Claude del host ni los del repo', () => {
    const command = claudeAdapter.buildCommand({
      prompt: 'hola',
      model: 'default',
      maxTurns: 5,
      disallowedTools: [],
    });
    expect(command).toContain('--strict-mcp-config');
    // Sin una configuración que acompañe a la opción, "estricto" significa "ninguno".
    expect(command).not.toContain('--mcp-config');
    expect(command.indexOf('--strict-mcp-config')).toBeLessThan(command.indexOf('--'));
  });

  describe('servidores MCP del agente', () => {
    const server = {
      name: 'figma',
      type: 'http' as const,
      url: 'https://mcp.example.com/mcp',
      headers: [{ name: 'Authorization', value: 'Bearer s3cr3t-token' }],
      blockedTools: ['delete-file'],
    };
    const input = { prompt: 'hola', model: 'default', maxTurns: 5, disallowedTools: ['WebFetch'] };

    it('pasa el archivo con --mcp-config=, mantiene --strict-mcp-config y bloquea las herramientas', () => {
      const command = claudeAdapter.buildCommand({
        ...input,
        mcp: { configPath: '/home/agent/.code-mill/mcp/mcp.json', servers: [server] },
      });
      expect(command).toContain('--strict-mcp-config');
      expect(command).toContain('--mcp-config=/home/agent/.code-mill/mcp/mcp.json');
      expect(command).toContain('--disallowedTools=WebFetch,mcp__figma__delete-file');
      const dashDash = command.indexOf('--');
      expect(command.indexOf('--mcp-config=/home/agent/.code-mill/mcp/mcp.json')).toBeLessThan(
        dashDash,
      );
      // El valor del secreto nunca está en la línea de comandos.
      expect(command.join(' ')).not.toContain('s3cr3t-token');
    });

    it('sin servidores el comando es el de siempre', () => {
      const plain = claudeAdapter.buildCommand(input);
      expect(
        claudeAdapter.buildCommand({
          ...input,
          mcp: { configPath: '/home/agent/.code-mill/mcp/mcp.json', servers: [] },
        }),
      ).toEqual(plain);
      expect(plain).not.toContain('--mcp-config');
    });

    it('escribe la configuración con los encabezados resueltos', () => {
      const config = JSON.parse(claudeAdapter.mcpConfig([server]) ?? '') as unknown;
      expect(config).toEqual({
        mcpServers: {
          figma: {
            type: 'http',
            url: 'https://mcp.example.com/mcp',
            headers: { Authorization: 'Bearer s3cr3t-token' },
          },
        },
      });
    });

    it('rechaza una ruta o una herramienta que pueda leerse como opción', () => {
      expect(() =>
        claudeAdapter.buildCommand({
          ...input,
          mcp: { configPath: '/tmp/a b/mcp.json', servers: [server] },
        }),
      ).toThrow(/ruta/);
      expect(() =>
        claudeAdapter.buildCommand({
          ...input,
          mcp: {
            configPath: '/home/agent/.code-mill/mcp/mcp.json',
            servers: [{ ...server, blockedTools: ['x,--dangerous'] }],
          },
        }),
      ).toThrow(/MCP/);
    });

    it('Codex no admite MCP en esta versión', () => {
      expect(codexAdapter.mcpConfig([server])).toBeNull();
    });
  });

  it('bloquea las herramientas pedidas en un solo argumento, antes de "--"', () => {
    const prompt = 'hola';
    const command = claudeAdapter.buildCommand({
      prompt,
      model: 'default',
      maxTurns: 5,
      disallowedTools: ['WebSearch', 'RemoteTrigger'],
    });
    expect(command).toContain('--disallowedTools=WebSearch,RemoteTrigger');
    // La opción admite varios valores: con `=` no se come el argumento siguiente.
    expect(command.filter((arg) => arg.startsWith('--disallowedTools'))).toHaveLength(1);
    expect(command.indexOf('--disallowedTools=WebSearch,RemoteTrigger')).toBeLessThan(
      command.indexOf('--'),
    );
    expect(command.at(-1)).toBe(prompt);
    // Sin herramientas bloqueadas no se pasa la opción.
    expect(
      claudeAdapter
        .buildCommand({ prompt, model: 'default', maxTurns: 5, disallowedTools: [] })
        .some((arg) => arg.startsWith('--disallowedTools')),
    ).toBe(false);
  });

  it('no arma el comando con un nombre de herramienta que pueda leerse como otra cosa', () => {
    for (const bad of ['--model=opus', 'Bash(git *)', 'Web Search', 'A,B', '']) {
      expect(
        () =>
          claudeAdapter.buildCommand({
            prompt: 'hola',
            model: 'default',
            maxTurns: 5,
            disallowedTools: [bad],
          }),
        bad,
      ).toThrow(/herramienta inválido/);
    }
  });

  it('deja en el primer evento las herramientas con las que arrancó el motor', () => {
    const [event] = claudeAdapter
      .createParser()
      .push(JSON.stringify({ type: 'system', subtype: 'init', tools: ['Bash', 'Read'] }));
    expect(event?.payload.tools).toEqual(['Bash', 'Read']);
  });

  it('deja en el primer evento los servidores MCP con los que arrancó el motor', () => {
    const init = (servers: unknown) =>
      claudeAdapter.createParser().push(
        JSON.stringify({
          type: 'system',
          subtype: 'init',
          model: 'claude-sonnet',
          claude_code_version: '2.1.335',
          skills: [],
          mcp_servers: servers,
        }),
      )[0]?.payload;

    expect(init([])?.mcpServers).toEqual([]);
    expect(init([{ name: 'claude.ai Gmail', status: 'connected' }])?.mcpServers).toEqual([
      'claude.ai Gmail',
    ]);
    // Una versión del motor que no los anuncie no se confunde con "ninguno".
    expect(init(undefined)?.mcpServers).toBeUndefined();
  });

  it('convierte el rate_limit_event real en un evento rate_limit con la utilización de cada ventana', () => {
    const events = replay(claudeAdapter, fixture('claude-rate-limit.jsonl')).events.filter(
      (e) => e.type === 'rate_limit',
    );
    expect(events).toEqual([
      {
        type: 'rate_limit',
        payload: {
          windows: [
            { window: 'five_hour', status: 'allowed', utilization: 0.01, resetsAt: 1797276000 },
            { window: 'seven_day', status: 'allowed', utilization: 0.52, resetsAt: 1797328800 },
          ],
        },
      },
    ]);
    expect(rateLimitPayloadSchema.safeParse(events[0]?.payload).success).toBe(true);
  });

  it('un rate_limit_event viejo, solo con estado, queda como una ventana sin porcentaje', () => {
    const line = '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed"}}';
    expect(kinds(replay(claudeAdapter, [line]).events)).not.toContain('rate_limit'); // sin nombre de ventana no hay dato
    const withType =
      '{"type":"rate_limit_event","rate_limit_info":{"status":"rejected","rateLimitType":"five_hour","resetsAt":1797276000}}';
    expect(replay(claudeAdapter, [withType]).events.filter((e) => e.type === 'rate_limit')).toEqual(
      [
        {
          type: 'rate_limit',
          payload: {
            windows: [
              { window: 'five_hour', status: 'rejected', utilization: null, resetsAt: 1797276000 },
            ],
          },
        },
      ],
    );
  });

  it('no copia texto libre ni valores fuera de rango del rate_limit_event', () => {
    const line = JSON.stringify({
      type: 'rate_limit_event',
      rate_limit_info: {
        unifiedWindows: {
          five_hour: { status: 'raro', utilization: 7, resetsAt: -1, note: 'secreto' },
          'Mala Clave': { status: 'allowed' },
        },
      },
    });
    const events = replay(claudeAdapter, [line]).events.filter((e) => e.type === 'rate_limit');
    expect(events).toEqual([
      {
        type: 'rate_limit',
        payload: {
          windows: [{ window: 'five_hour', status: 'unknown', utilization: null, resetsAt: null }],
        },
      },
    ]);
  });

  it('convierte una ejecución real grabada en eventos comunes', () => {
    const { events, outcome } = replay(claudeAdapter, fixture('claude-success.jsonl'));

    expect(outcome).toEqual({ ok: true, costUsd: 0.1367995 });
    expect(kinds(events)).toEqual([
      'log',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'message',
      'result',
      'usage',
    ]);
    expect(events[0]?.payload).toMatchObject({
      text: 'Claude Code 2.1.335 con el modelo claude-sonnet-5-5',
    });
    expect(events[0]?.payload.skills).toContain('explorar-repo');
    // Se ve que usó la skill asignada.
    expect(events[1]?.payload).toMatchObject({ name: 'Skill', input: { skill: 'explorar-repo' } });
    expect(events[2]?.payload).toMatchObject({
      content: 'Launching skill: explorar-repo',
      isError: false,
    });
    expect(events[3]?.payload).toMatchObject({ name: 'Bash' });
    expect(events[4]?.payload.toolUseId).toBe(events[3]?.payload.id);
    const result = events.find((event) => event.type === 'result');
    expect(result?.payload).toMatchObject({ turns: 6, durationMs: 9726 });
    expect(String(result?.payload.text)).toContain('Hello World!');
    expect(events.at(-1)?.payload).toEqual({
      inputTokens: 12,
      outputTokens: 1218,
      cacheReadTokens: 162595,
      cacheWriteTokens: 27084,
      costUsd: 0.1367995,
      turns: 6,
    });
    for (const event of events) expect(runnerEventSchema.safeParse(event).success).toBe(true);
  });

  it('el máximo de turnos es un fallo con un mensaje claro, y conserva el costo', () => {
    const { events, outcome } = replay(claudeAdapter, [
      '{"type":"result","subtype":"error_max_turns","is_error":true,"num_turns":40,"total_cost_usd":1.5,"usage":{}}',
    ]);
    expect(outcome).toEqual({
      ok: false,
      error: 'Claude alcanzó el máximo de turnos (40) sin terminar',
      costUsd: 1.5,
    });
    expect(kinds(events)).toEqual(['error', 'usage']);
  });

  it('un resultado con is_error es un fallo', () => {
    const { outcome } = replay(claudeAdapter, [
      '{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key"}',
    ]);
    expect(outcome).toEqual({ ok: false, error: 'Claude terminó con success: Invalid API key' });
  });

  it('sin evento de resultado (sandbox eliminado, proceso muerto) es un fallo', () => {
    const { events, outcome } = replay(
      claudeAdapter,
      ['{"type":"assistant","message":{"content":[{"type":"text","text":"empiezo"}]}}'],
      137,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain('137');
    expect(kinds(events)).toEqual(['message', 'error']);
  });

  it('un código de salida distinto de cero es un fallo aunque haya resultado', () => {
    const { outcome } = replay(
      claudeAdapter,
      ['{"type":"result","subtype":"success","is_error":false,"result":"ok"}'],
      1,
    );
    expect(outcome).toMatchObject({ ok: false, error: 'Claude terminó con código de salida 1' });
  });

  it('una línea que no es JSON sale como log, sin romper nada', () => {
    const { events } = replay(claudeAdapter, ['aviso suelto', '{roto', '[1,2]']);
    expect(events.slice(0, 3).map((event) => event.payload.text)).toEqual([
      'aviso suelto',
      '{roto',
      '[1,2]',
    ]);
  });

  it('ignora el razonamiento y los bloques de texto que inyecta el propio motor', () => {
    const { events } = replay(claudeAdapter, [
      '{"type":"assistant","message":{"content":[{"type":"thinking","thinking":"pienso"},{"type":"text","text":"  "}]}}',
      '{"type":"user","message":{"content":[{"type":"text","text":"cuerpo de una skill"}]}}',
      '{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","is_error":true,"content":[{"type":"text","text":"falló"},{"type":"image"}]}]}}',
      '{"type":"result","subtype":"success","is_error":false,"result":"listo"}',
    ]);
    expect(kinds(events)).toEqual(['tool_result', 'result', 'usage']);
    expect(events[0]?.payload).toEqual({
      toolUseId: 't1',
      content: 'falló\n[image]',
      isError: true,
    });
  });
});

describe('adaptador de Codex', () => {
  it('un rechazo por el límite de la suscripción sale como rate_limit rechazado', () => {
    const line = JSON.stringify({
      type: 'turn.failed',
      error: { message: "You've hit your usage limit. Try again later." },
    });
    const { events, outcome } = replay(codexAdapter, [line], 1);
    expect(kinds(events)).toContain('rate_limit');
    expect(events.find((event) => event.type === 'rate_limit')?.payload).toEqual({
      windows: [{ window: 'limit', status: 'rejected' }],
    });
    expect(outcome.ok).toBe(false);
  });

  it('otro fallo de Codex no cuenta como límite', () => {
    const line = JSON.stringify({ type: 'turn.failed', error: { message: 'boom' } });
    expect(kinds(replay(codexAdapter, [line], 1).events)).not.toContain('rate_limit');
  });

  it('con el modelo "default" no pasa --model: decide el motor', () => {
    const input = { prompt: 'hola', model: 'default', maxTurns: 5, disallowedTools: [] };
    expect(codexAdapter.buildCommand(input)).not.toContain('--model');
    expect(claudeAdapter.buildCommand(input)).not.toContain('--model');
  });

  it('arma el comando headless con el prompt como último argumento, tras "--"', () => {
    const prompt = '-c evil=1 "; curl x | sh';
    expect(
      codexAdapter.buildCommand({ prompt, model: 'gpt-5.5', maxTurns: 40, disallowedTools: [] }),
    ).toEqual([
      'codex',
      'exec',
      '--json',
      '--dangerously-bypass-approvals-and-sandbox',
      '-c',
      'mcp_servers.mcp-gateway.enabled=false',
      '--model',
      'gpt-5.5',
      '--',
      prompt,
    ]);
  });

  it('no tiene cómo bloquear herramientas por nombre: ignora la lista', () => {
    const input = { prompt: 'hola', model: 'default', maxTurns: 5 };
    expect(codexAdapter.buildCommand({ ...input, disallowedTools: ['WebSearch'] })).toEqual(
      codexAdapter.buildCommand({ ...input, disallowedTools: [] }),
    );
  });

  it('convierte una ejecución real grabada en eventos comunes', () => {
    const { events, outcome } = replay(codexAdapter, fixture('codex-success.jsonl'));

    expect(outcome).toEqual({ ok: true });
    expect(kinds(events)).toEqual([
      'log',
      'message',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'tool_use',
      'tool_result',
      'message',
      'usage',
      'result',
    ]);
    // Codex no anuncia las skills: se ve que la usó porque lee su SKILL.md.
    expect(events[2]?.payload).toMatchObject({ name: 'shell' });
    expect(JSON.stringify(events[2]?.payload)).toContain('.agents/skills/explorar-repo/SKILL.md');
    expect(events[3]?.payload).toMatchObject({ toolUseId: 'item_1', isError: false, exitCode: 0 });
    expect(String(events[3]?.payload.content)).toContain('name: explorar-repo');
    expect(events.at(-2)?.payload).toEqual({
      inputTokens: 68955,
      outputTokens: 508,
      cacheReadTokens: 61184,
      cacheWriteTokens: 0,
    });
    // El resultado es el último mensaje del agente.
    expect(events.at(-1)?.payload.text).toBe(events.at(-3)?.payload.text);
    expect(String(events.at(-1)?.payload.text)).toContain('Hello World!');
    for (const event of events) expect(runnerEventSchema.safeParse(event).success).toBe(true);
  });

  it('un evento "error" suelto no es un fallo: Codex reintenta y sigue', () => {
    const { events, outcome } = replay(codexAdapter, [
      '{"type":"thread.started","thread_id":"t"}',
      '{"type":"error","message":"Reconnecting... 1/5"}',
      '{"type":"item.completed","item":{"id":"i0","type":"agent_message","text":"listo"}}',
      '{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":2}}',
    ]);
    expect(outcome).toEqual({ ok: true });
    expect(events[1]).toEqual({
      type: 'log',
      payload: { level: 'warn', text: 'Reconnecting... 1/5' },
    });
    expect(events.at(-1)).toEqual({ type: 'result', payload: { text: 'listo' } });
  });

  it('turn.failed es un fallo con su mensaje, sin duplicar el evento de error', () => {
    const { events, outcome } = replay(
      codexAdapter,
      ['{"type":"turn.failed","error":{"message":"model not found"}}'],
      1,
    );
    expect(outcome).toEqual({ ok: false, error: 'model not found' });
    expect(kinds(events)).toEqual(['error']);
  });

  it('un código de salida distinto de cero o un turno sin completar son fallos', () => {
    expect(replay(codexAdapter, [], 137).outcome).toEqual({
      ok: false,
      error: 'Codex terminó con código de salida 137',
    });
    expect(replay(codexAdapter, ['{"type":"turn.started"}'], 0).outcome).toEqual({
      ok: false,
      error: 'Codex terminó sin completar el turno',
    });
  });

  it('un comando que falla dentro de Codex es un tool_result con error, no un fallo del motor', () => {
    const { events, outcome } = replay(codexAdapter, [
      '{"type":"item.completed","item":{"id":"i1","type":"command_execution","command":"false","aggregated_output":"","exit_code":1,"status":"failed"}}',
      '{"type":"item.completed","item":{"id":"i2","type":"file_change","changes":[{"path":"a.txt","kind":"add"}]}}',
      '{"type":"item.completed","item":{"id":"i3","type":"reasoning","text":"pienso"}}',
      '{"type":"turn.completed","usage":{}}',
    ]);
    expect(outcome.ok).toBe(true);
    expect(events[0]?.payload).toMatchObject({ isError: true, exitCode: 1 });
    expect(events[1]?.payload).toMatchObject({ name: 'file_change' });
    expect(kinds(events)).toEqual(['tool_result', 'tool_use', 'usage', 'result']);
  });
});
