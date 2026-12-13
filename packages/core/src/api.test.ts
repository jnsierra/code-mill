import { describe, expect, it } from 'vitest';
import {
  CLAUDE_HOST_ACCOUNT_TOOLS,
  GIT_ACCOUNT_PATTERN,
  agentVersionInputSchema,
  createProjectRequestSchema,
  disallowedToolsSchema,
  engineProfileSchema,
  engineToolNameSchema,
  gitAccountProblem,
  gitAccountSchema,
  isSshRepoUrl,
  updateProjectRepoRequestSchema,
  updateProjectRequestSchema,
} from './api.js';
import { ENGINE_PROFILE_PATTERN } from './enums.js';
import {
  ENGINE_CREDENTIAL_SERVICES,
  MAX_ENGINE_PROFILES,
  runnerClaimRequestSchema,
} from './runner-protocol.js';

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

  it('al editar un repo se puede poner, cambiar o quitar (null)', () => {
    expect(updateProjectRepoRequestSchema.parse({ gitAccount: 'personal' })).toEqual({
      gitAccount: 'personal',
    });
    expect(updateProjectRepoRequestSchema.parse({ gitAccount: null })).toEqual({
      gitAccount: null,
    });
    expect(updateProjectRepoRequestSchema.safeParse({ gitAccount: '-x' }).success).toBe(false);
  });

  it('la cuenta de git ya no es un dato del proyecto: editarlo solo con ella no es un cambio', () => {
    expect(updateProjectRequestSchema.safeParse({ gitAccount: 'personal' }).success).toBe(false);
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

describe('perfil de IA de un proyecto (multi-proyecto M4)', () => {
  const project = { name: 'demo', repoUrl: 'https://github.com/example/demo.git' };

  it('misma regla que la cuenta de git: un nombre corto que no se lee como opción ni ruta', () => {
    expect(ENGINE_PROFILE_PATTERN.source).toBe(GIT_ACCOUNT_PATTERN.source);
    for (const good of ['personal', 'banco', 'perfil-2', 'a', 'a'.repeat(32)]) {
      expect(engineProfileSchema.safeParse(good).success, good).toBe(true);
    }
    for (const bad of [
      '',
      '-x',
      '--global',
      '2perfiles',
      'Banco',
      'a_b',
      'a b',
      '../x',
      'a/b',
      'a\nb',
      'a'.repeat(33),
    ]) {
      expect(engineProfileSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('un proyecto nuevo no tiene perfil; se pone al crear o al editar, y `null` lo quita', () => {
    expect(createProjectRequestSchema.parse(project).engineProfile).toBeNull();
    expect(
      createProjectRequestSchema.parse({ ...project, engineProfile: 'banco' }).engineProfile,
    ).toBe('banco');
    expect(updateProjectRequestSchema.parse({ engineProfile: null })).toEqual({
      engineProfile: null,
    });
    expect(updateProjectRequestSchema.safeParse({ engineProfile: '--global' }).success).toBe(false);
    // No depende de la URL: vale con https.
    expect(
      createProjectRequestSchema.safeParse({ ...project, engineProfile: 'banco' }).success,
    ).toBe(true);
  });

  it('el reclamo declara nombres de perfil válidos; sin la lista, ninguno', () => {
    expect(runnerClaimRequestSchema.parse({})).toEqual({ kinds: ['agent'], engineProfiles: [] });
    expect(runnerClaimRequestSchema.parse({ engineProfiles: ['banco'] }).engineProfiles).toEqual([
      'banco',
    ]);
    expect(runnerClaimRequestSchema.safeParse({ engineProfiles: ['--force'] }).success).toBe(false);
    expect(
      runnerClaimRequestSchema.safeParse({
        engineProfiles: Array.from({ length: MAX_ENGINE_PROFILES + 1 }, (_, i) => `p${String(i)}`),
      }).success,
    ).toBe(false);
  });

  it('cada motor tiene su servicio de credencial', () => {
    expect(ENGINE_CREDENTIAL_SERVICES).toEqual({ claude: 'anthropic', codex: 'openai' });
  });
});
