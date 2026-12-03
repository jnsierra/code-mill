import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SANDBOX_NAME_PREFIX, buildRunPrompt, type Engine, type RunnerJob } from '@code-mill/core';
import { SbxDriver } from '@code-mill/sandbox';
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
    },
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
