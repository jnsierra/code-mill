import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SANDBOX_NAME_PREFIX, buildRunPrompt, type Engine, type RunnerJob } from '@code-mill/core';
import { SbxDriver, spawnProcess } from '@code-mill/sandbox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runJob } from './job.js';
import { RepoMirror } from './repo-mirror.js';
import { FakeControlPlane } from './testing.js';

/*
 * Prueba real: crea un Docker Sandbox, corre el motor de verdad y gasta tokens. Solo corre a
 * pedido, con `pnpm test:sbx`. Necesita `sbx` con sesión y las credenciales de cada motor
 * (`sbx secret ls` debe mostrar anthropic y openai) y acceso a github.com.
 */
const enabled = process.env.SBX_INTEGRATION === '1';

const SKILL_MD = `---
name: explorar-repo
description: Recorre un repositorio que no conoces y resume qué hace. Úsala antes de responder preguntas generales sobre el proyecto.
---

# Explorar un repositorio

1. Lee el README si existe.
2. Lista la raíz y revisa los últimos commits con \`git log --oneline -5\`.

Responde qué hace el proyecto en una o dos frases.
`;

function job(engine: Engine, model: string): RunnerJob {
  const runId = crypto.randomUUID();
  return {
    runId,
    attempt: 1,
    sandboxName: `${SANDBOX_NAME_PREFIX}${runId}`,
    project: {
      name: 'ejemplo',
      repoUrl: 'https://github.com/octocat/Hello-World.git',
      defaultBranch: 'master',
      allowedNetworkHosts: [],
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
      forbiddenCommitPrefixes: [],
    },
    repoAccess: 'read',
    workBranch: null,
    agentName: 'agente-question',
    engine,
    model,
    prompt: buildRunPrompt({
      rolePrompt:
        'Respondes preguntas sobre el repositorio en el que estás. No modifiques el repo.',
      instruction:
        '¿Qué hace este repo? Usa la skill explorar-repo y deja además tu respuesta en un archivo respuesta.md dentro de la carpeta de artefactos.',
    }),
    maxDurationSeconds: 240,
    maxTurns: 15,
    skills: [
      {
        name: 'explorar-repo',
        version: 1,
        files: [{ path: 'SKILL.md', contentBase64: Buffer.from(SKILL_MD).toString('base64') }],
      },
    ],
  };
}

describe.skipIf(!enabled)('ejecución real en Docker Sandboxes', () => {
  let workDir: string;
  const driver = new SbxDriver();
  const ours = async () =>
    (await driver.list()).filter((sandbox) => sandbox.name.startsWith(SANDBOX_NAME_PREFIX));

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'code-mill-sbx-'));
  });
  afterAll(async () => {
    for (const sandbox of await ours()) await driver.remove(sandbox.name);
    await rm(workDir, { recursive: true, force: true });
  });

  const run = async (target: RunnerJob) => {
    const controlPlane = new FakeControlPlane();
    await runJob(target, {
      controlPlane,
      driver,
      repos: new RepoMirror(join(workDir, 'repos')),
      workDir: join(workDir, 'runs'),
      sandbox: { memory: '4g', cpus: 2 },
      log: (message) => {
        console.log(message);
      },
    }).done;
    const events = controlPlane.events.get(target.runId) ?? [];
    console.log(
      events
        .map((event) => `${event.type.padEnd(11)} ${JSON.stringify(event.payload).slice(0, 160)}`)
        .join('\n'),
    );
    return { controlPlane, events };
  };

  it('Claude responde una pregunta sobre el repo usando la skill, y no queda sandbox', async () => {
    const target = job('claude', 'sonnet');
    const { controlPlane, events } = await run(target);

    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    expect(controlPlane.finished.get(target.runId)?.costUsd).toBeGreaterThan(0);
    const skillUse = events.find(
      (event) => event.type === 'tool_use' && event.payload.name === 'Skill',
    );
    expect(skillUse?.payload.input).toMatchObject({ skill: 'explorar-repo' });
    // El login de Claude del host no debe traer al sandbox los conectores de esa cuenta.
    const init = events.find((event) => event.type === 'log' && 'mcpServers' in event.payload);
    expect(init?.payload.mcpServers).toEqual([]);
    const result = events.find((event) => event.type === 'result');
    expect(String(result?.payload.text)).toMatch(/hello world/i);
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toContain('respuesta.md');
    expect(await ours()).toEqual([]);
  }, 300_000);

  it('Codex responde una pregunta sobre el repo leyendo la skill, y no queda sandbox', async () => {
    const target = job('codex', 'default');
    const { controlPlane, events } = await run(target);

    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    const readsSkill = events.some(
      (event) =>
        event.type === 'tool_use' &&
        JSON.stringify(event.payload).includes('.agents/skills/explorar-repo/SKILL.md'),
    );
    expect(readsSkill).toBe(true);
    const result = events.find((event) => event.type === 'result');
    expect(String(result?.payload.text)).toMatch(/hello world/i);
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toContain('respuesta.md');
    expect(await ours()).toEqual([]);
  }, 300_000);

  describe('branches y push, contra un remoto local', () => {
    const LOCAL_URL = 'https://example.com/origen.git';
    let origin: string;
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=prueba', '-c', 'user.email=prueba@example.com', ...args],
        { cwd, stdio: 'pipe' },
      )
        .toString()
        .trim();

    beforeAll(async () => {
      origin = join(workDir, 'origen.git');
      const seed = join(workDir, 'semilla');
      execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch', 'main', origin]);
      git(workDir, 'clone', '--quiet', origin, seed);
      await writeFile(join(seed, 'README.md'), '# Proyecto de prueba\n');
      git(seed, 'add', '.');
      git(seed, 'commit', '--quiet', '-m', 'inicio');
      git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    });

    /** El remoto es una carpeta local: se salta solo la validación de la URL. */
    const runLocal = async (target: RunnerJob) => {
      const controlPlane = new FakeControlPlane();
      await runJob(target, {
        controlPlane,
        driver,
        repos: new RepoMirror(join(workDir, 'repos-locales'), (command, args, options) =>
          spawnProcess(
            command,
            args.map((arg) => (arg === LOCAL_URL ? origin : arg)),
            options,
          ),
        ),
        workDir: join(workDir, 'runs'),
        sandbox: { memory: '4g', cpus: 2 },
        log: (message) => {
          console.log(message);
        },
      }).done;
      const events = controlPlane.events.get(target.runId) ?? [];
      console.log(
        events
          .map((event) => `${event.type.padEnd(11)} ${JSON.stringify(event.payload).slice(0, 160)}`)
          .join('\n'),
      );
      return { controlPlane, events };
    };

    const localJob = (repoAccess: 'read' | 'write'): RunnerJob => {
      const target = job('claude', 'sonnet');
      const workBranch = repoAccess === 'write' ? `code-mill/${target.runId.slice(0, 8)}` : null;
      return {
        ...target,
        project: { ...target.project, name: 'local', repoUrl: LOCAL_URL, defaultBranch: 'main' },
        repoAccess,
        workBranch,
        skills: [],
        prompt: buildRunPrompt({
          rolePrompt: 'Haces cambios pequeños en el repositorio en el que estás.',
          instruction:
            'Crea un archivo NOTAS.md con la línea "hola desde el sandbox" y haz un commit con el asunto "agrega notas".',
          writeBranch: workBranch,
        }),
      };
    };

    it('una ejecución que escribe deja su commit en code-mill/<id> del remoto', async () => {
      const target = localJob('write');
      const main = git(origin, 'rev-parse', 'refs/heads/main');
      const { controlPlane, events } = await runLocal(target);

      expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
      const push = events.find((event) => event.type === 'push');
      expect(push?.payload).toMatchObject({ status: 'pushed', branch: target.workBranch });
      expect(git(origin, 'show', `refs/heads/${target.workBranch ?? ''}:NOTAS.md`)).toMatch(
        /hola desde el sandbox/,
      );
      expect(git(origin, 'rev-parse', 'refs/heads/main')).toBe(main);
      expect(await ours()).toEqual([]);
    }, 300_000);

    it('una ejecución de solo lectura no sube nada aunque el agente haga commits', async () => {
      const target = localJob('read');
      const before = git(origin, 'for-each-ref');
      const { controlPlane, events } = await runLocal(target);

      expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
      expect(events.some((event) => event.type === 'push')).toBe(false);
      expect(git(origin, 'for-each-ref')).toBe(before);
      expect(await ours()).toEqual([]);
    }, 300_000);
  });

  it('al superar el tiempo máximo elimina el sandbox y lo informa', async () => {
    const target = { ...job('claude', 'sonnet'), maxDurationSeconds: 12 };
    target.prompt = buildRunPrompt({
      rolePrompt: 'Sigues las instrucciones al pie de la letra.',
      instruction: 'Ejecuta el comando `sleep 120` y después di "listo".',
    });
    const started = Date.now();
    const { controlPlane } = await run(target);
    expect(controlPlane.finished.get(target.runId)).toEqual({
      status: 'timed_out',
      error: 'Superó el tiempo máximo de 12 s',
    });
    expect(Date.now() - started).toBeLessThan(40_000);
    expect(await ours()).toEqual([]);
  }, 120_000);
});
