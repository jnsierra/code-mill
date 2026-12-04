import { describe, expect, it } from 'vitest';
import {
  CLAUDE_HOST_ACCOUNT_TOOLS,
  agentVersionInputSchema,
  createProjectRequestSchema,
  disallowedToolsSchema,
  engineToolNameSchema,
  gitAccountProblem,
  gitAccountSchema,
  isSshRepoUrl,
  updateProjectRequestSchema,
} from './api.js';

describe('cuenta de git de un proyecto', () => {
  const ssh = { name: 'demo', repoUrl: 'git@github.com:example/demo.git' };

  it('acepta nombres de perfil cortos en minúsculas', () => {
    for (const good of ['personal', 'banco', 'cuenta-2', 'a', 'a'.repeat(32)]) {
      expect(gitAccountSchema.safeParse(good).success, good).toBe(true);
    }
  });

  it('rechaza lo que podría leerse como opción, ruta o comando', () => {
    for (const bad of [
      '',
      '-personal',
      '--upload-pack=x',
      '2cuentas',
      'Personal',
      'mi_cuenta',
      'mi cuenta',
      '../x',
      'a/b',
      'a;b',
      'a\nb',
      'a'.repeat(33),
    ]) {
      expect(gitAccountSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('un proyecto nuevo no tiene cuenta: usa la config de git del host', () => {
    expect(createProjectRequestSchema.parse(ssh).gitAccount).toBeNull();
    expect(createProjectRequestSchema.parse({ ...ssh, gitAccount: 'banco' }).gitAccount).toBe(
      'banco',
    );
  });

  it('una cuenta solo vale con URL ssh: con https se rechaza', () => {
    expect(isSshRepoUrl('git@github.com:example/demo.git')).toBe(true);
    expect(isSshRepoUrl('ssh://git@github.com/example/demo.git')).toBe(true);
    expect(isSshRepoUrl('https://github.com/example/demo.git')).toBe(false);
    expect(gitAccountProblem('https://github.com/example/demo.git', null)).toBeNull();
    expect(gitAccountProblem('https://github.com/example/demo.git', 'banco')).toMatch(/ssh/);
    const https = createProjectRequestSchema.safeParse({
      name: 'demo',
      repoUrl: 'https://github.com/example/demo.git',
      gitAccount: 'banco',
    });
    expect(https.success).toBe(false);
    expect(https.error?.issues[0]?.path).toEqual(['gitAccount']);
  });

  it('al editar se puede poner, cambiar o quitar (null)', () => {
    expect(updateProjectRequestSchema.parse({ gitAccount: 'personal' })).toEqual({
      gitAccount: 'personal',
    });
    expect(updateProjectRequestSchema.parse({ gitAccount: null })).toEqual({ gitAccount: null });
    expect(updateProjectRequestSchema.safeParse({ gitAccount: '-x' }).success).toBe(false);
  });
});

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
