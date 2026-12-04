import { describe, expect, it } from 'vitest';
import {
  CLAUDE_HOST_ACCOUNT_TOOLS,
  agentVersionInputSchema,
  disallowedToolsSchema,
  engineToolNameSchema,
} from './api.js';

describe('herramientas bloqueadas de un agente', () => {
  const version = {
    engine: 'claude',
    model: 'sonnet',
    rolePrompt: 'rol',
    maxDurationSeconds: 60,
    maxTurns: 5,
  };

  it('si no vienen, no se bloquea ninguna: lo de antes sigue igual', () => {
    expect(agentVersionInputSchema.parse(version).disallowedTools).toEqual([]);
  });

  it('se guardan sin repetir y en orden, para comparar versiones', () => {
    expect(
      agentVersionInputSchema.parse({
        ...version,
        disallowedTools: [' WebSearch', 'CronCreate', 'WebSearch'],
      }).disallowedTools,
    ).toEqual(['CronCreate', 'WebSearch']);
  });

  it('las sugeridas son nombres válidos', () => {
    for (const tool of CLAUDE_HOST_ACCOUNT_TOOLS) {
      expect(engineToolNameSchema.safeParse(tool).success, tool).toBe(true);
    }
  });

  it('rechaza lo que podría leerse como opción, como lista o como regla con patrón', () => {
    for (const bad of ['', '-x', '--model=opus', 'A,B', 'Web Search', 'Bash(git *)', 'a\nb']) {
      expect(engineToolNameSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    expect(
      disallowedToolsSchema.safeParse(Array.from({ length: 51 }, (_, i) => `T${i}`)).success,
    ).toBe(false);
  });
});
