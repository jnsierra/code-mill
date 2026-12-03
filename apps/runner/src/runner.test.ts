import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerEvent, RunnerFinishRequest, RunnerJob } from '@code-mill/core';
import { FakeSandboxDriver, type FakeExecScript } from '@code-mill/sandbox';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ControlPlaneError, RunNotOwnedError, type ControlPlane } from './control-plane.js';
import { runJob } from './job.js';
import { Runner } from './runner.js';

let counter = 0;
function makeJob(overrides: Partial<RunnerJob> = {}): RunnerJob {
  counter += 1;
  const runId = `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  return {
    runId,
    attempt: 1,
    sandboxName: `cm-${runId}`,
    project: {
      name: 'demo',
      repoUrl: 'https://github.com/example/demo.git',
      defaultBranch: 'main',
      allowedNetworkHosts: [],
    },
    agentName: 'agente',
    engine: 'claude',
    model: 'sonnet',
    prompt: 'Rol\n<pedido>\nhola; rm -rf /\n</pedido>',
    maxDurationSeconds: 60,
    maxTurns: 10,
    skills: [
      {
        name: 'explorar',
        version: 1,
        files: [
          { path: 'SKILL.md', contentBase64: Buffer.from('# skill').toString('base64') },
          { path: 'notas/guia.md', contentBase64: Buffer.from('guía').toString('base64') },
        ],
      },
    ],
    ...overrides,
  };
}

/** Plano de control en memoria: guarda lo que el runner le informa. */
class FakeControlPlane implements ControlPlane {
  queue: RunnerJob[] = [];
  events = new Map<string, RunnerEvent[]>();
  finished = new Map<string, RunnerFinishRequest>();
  released: string[] = [];
  heartbeats: string[][] = [];
  registrations = 0;
  /** Ejecuciones que el siguiente latido ordena detener. */
  stopOrders: string[] = [];
  /** Ejecuciones que ya no son de este runner: toda llamada sobre ellas da 409. */
  notOwned = new Set<string>();
  failEventsTimes = 0;
  revoked = false;

  register() {
    this.registrations += 1;
    return Promise.resolve({ name: 'runner-prueba', heartbeatSeconds: 5 });
  }
  heartbeat(activeRunIds: string[]) {
    if (this.revoked) return Promise.reject(new ControlPlaneError(401, 'revocado'));
    this.heartbeats.push(activeRunIds);
    return Promise.resolve(this.stopOrders.filter((id) => activeRunIds.includes(id)));
  }
  claim() {
    return Promise.resolve(this.queue.shift() ?? null);
  }
  started(runId: string) {
    this.assertOwned(runId);
    return Promise.resolve({ status: 'running' as const, stop: false });
  }
  sendEvents(runId: string, firstIndex: number, events: RunnerEvent[]) {
    this.assertOwned(runId);
    if (this.failEventsTimes > 0) {
      this.failEventsTimes -= 1;
      return Promise.reject(new Error('red caída'));
    }
    const stored = this.events.get(runId) ?? [];
    if (firstIndex !== stored.length) throw new Error(`lote fuera de orden: ${firstIndex}`);
    this.events.set(runId, [...stored, ...events]);
    return Promise.resolve({ status: 'running' as const, stop: false });
  }
  uploadArtifact() {
    return Promise.resolve();
  }
  finish(runId: string, result: RunnerFinishRequest) {
    this.assertOwned(runId);
    this.finished.set(runId, result);
    return Promise.resolve();
  }
  release(runId: string) {
    this.released.push(runId);
    return Promise.resolve();
  }
  texts(runId: string): unknown[] {
    return (this.events.get(runId) ?? []).map((event) => event.payload.text);
  }
  private assertOwned(runId: string) {
    if (this.notOwned.has(runId)) throw new RunNotOwnedError(runId);
  }
}

const slowScript: FakeExecScript = async ({ stdout, sleep }) => {
  stdout('empiezo\n');
  await sleep(60_000);
  stdout('nunca llego\n');
  return 0;
};

const until = async (condition: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('la condición no se cumplió a tiempo');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

let workDir: string;
let sandboxRoot: string;
let controlPlane: FakeControlPlane;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'code-mill-runner-'));
  sandboxRoot = await mkdtemp(join(tmpdir(), 'code-mill-sandboxes-'));
  controlPlane = new FakeControlPlane();
});

afterEach(async () => {
  await rm(workDir, { recursive: true, force: true });
  await rm(sandboxRoot, { recursive: true, force: true });
});

const env = (driver: FakeSandboxDriver) => ({
  controlPlane,
  driver,
  workDir,
  log: () => undefined,
});

describe('un trabajo', () => {
  it('crea el sandbox, copia las skills, envía la salida como eventos y lo elimina', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot });
    const job = makeJob();
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded' });
    expect(controlPlane.texts(job.runId)).toEqual(['preparando', 'trabajando', 'listo']);
    expect(driver.calls).toEqual([
      `create ${job.sandboxName}`,
      `copyIn ${job.sandboxName} /home/agent/.claude/skills/explorar`,
      `exec ${job.sandboxName} claude`,
      `remove ${job.sandboxName}`,
    ]);
    const copied = join(sandboxRoot, job.sandboxName, 'home/agent/.claude/skills/explorar');
    expect(await readFile(join(copied, 'SKILL.md'), 'utf8')).toBe('# skill');
    expect(await readFile(join(copied, 'notas/guia.md'), 'utf8')).toBe('guía');
    expect(await driver.list()).toEqual([]);
    // No queda nada de la ejecución en la carpeta de trabajo.
    expect(await readdir(workDir)).toEqual([]);
  });

  it('el prompt viaja como un solo argumento, tal cual', async () => {
    let seen: readonly string[] = [];
    const driver = new FakeSandboxDriver({
      script: ({ argv }) => {
        seen = argv;
        return Promise.resolve(0);
      },
    });
    const job = makeJob();
    await runJob(job, env(driver)).done;
    expect(seen).toEqual(['claude', '-p', job.prompt]);
  });

  it('las skills de codex van a su propia carpeta', async () => {
    const driver = new FakeSandboxDriver();
    const job = makeJob({ engine: 'codex' });
    await runJob(job, env(driver)).done;
    expect(driver.calls[1]).toBe(`copyIn ${job.sandboxName} /home/agent/.agents/skills/explorar`);
  });

  it('un código de salida distinto de cero es un fallo, y el sandbox se elimina', async () => {
    const driver = new FakeSandboxDriver({ script: () => Promise.resolve(2) });
    const job = makeJob();
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'failed',
      error: 'El motor terminó con código 2',
    });
    expect(await driver.list()).toEqual([]);
  });

  it('si el driver lanza un error, falla y el sandbox se elimina igual', async () => {
    const driver = new FakeSandboxDriver({
      script: () => Promise.reject(new Error('se rompió el driver')),
    });
    const job = makeJob();
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: 'Falló el runner: se rompió el driver',
    });
    expect(driver.calls.at(-1)).toBe(`remove ${job.sandboxName}`);
    expect(await driver.list()).toEqual([]);
  });

  it('una skill con una ruta que sale de su carpeta no se escribe y la ejecución falla', async () => {
    const driver = new FakeSandboxDriver();
    const job = makeJob({
      skills: [
        { name: 'mala', version: 1, files: [{ path: '../../fuera.txt', contentBase64: 'eA==' }] },
      ],
    });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('failed');
    expect(await readdir(workDir)).toEqual([]);
    expect(await driver.list()).toEqual([]);
  });

  it('al superar el tiempo máximo elimina el sandbox e informa timed_out', async () => {
    const driver = new FakeSandboxDriver({ script: slowScript });
    const job = makeJob({ maxDurationSeconds: 0.05 });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'timed_out',
      error: 'Superó el tiempo máximo de 0.05 s',
    });
    expect(controlPlane.texts(job.runId)).toEqual(['empiezo']);
    expect(await driver.list()).toEqual([]);
  });

  it('cancelar elimina el sandbox e informa cancelled', async () => {
    const driver = new FakeSandboxDriver({ script: slowScript });
    const job = makeJob();
    const running = runJob(job, env(driver));
    await until(() => driver.calls.some((call) => call.startsWith('exec')));
    running.stop('cancel');
    await running.done;
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(await driver.list()).toEqual([]);
  });

  it('si la ejecución ya no es suya, elimina el sandbox y no informa nada', async () => {
    const driver = new FakeSandboxDriver({ script: slowScript });
    const job = makeJob();
    const running = runJob(job, env(driver));
    await until(() => driver.calls.some((call) => call.startsWith('exec')));
    controlPlane.notOwned.add(job.runId);
    await running.done; // el envío de eventos recibe el 409 y corta
    expect(controlPlane.finished.size).toBe(0);
    expect(controlPlane.released).toEqual([]);
    expect(await driver.list()).toEqual([]);
  });

  it('si un envío de eventos falla, se reintenta sin perder ni duplicar', async () => {
    controlPlane.failEventsTimes = 2;
    const driver = new FakeSandboxDriver();
    const job = makeJob();
    await runJob(job, env(driver)).done;
    expect(controlPlane.texts(job.runId)).toEqual(['preparando', 'trabajando', 'listo']);
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded' });
  });
});

describe('el runner', () => {
  const makeRunner = (driver: FakeSandboxDriver, capacity = 2) =>
    new Runner({
      controlPlane,
      driver,
      driverName: 'fake',
      capacity,
      workDir,
      pollMs: 10,
      heartbeatMs: 15,
    });

  it('al arrancar se registra y elimina los sandboxes huérfanos, solo los suyos', async () => {
    const driver = new FakeSandboxDriver();
    driver.addOrphan('cm-viejo-1');
    driver.addOrphan('cm-viejo-2');
    driver.addOrphan('otro-proyecto');
    const runner = makeRunner(driver);
    await runner.start();
    expect(controlPlane.registrations).toBe(1);
    expect((await driver.list()).map((sandbox) => sandbox.name)).toEqual(['otro-proyecto']);
    await runner.stop();
  });

  it('reclama, ejecuta y cierra lo que hay en la cola', async () => {
    const jobs = [makeJob(), makeJob(), makeJob()];
    controlPlane.queue.push(...jobs);
    const driver = new FakeSandboxDriver();
    const runner = makeRunner(driver);
    await runner.start();
    await until(() => controlPlane.finished.size === 3);
    await runner.stop();
    expect(
      [...controlPlane.finished.values()].every((result) => result.status === 'succeeded'),
    ).toBe(true);
    expect(await driver.list()).toEqual([]);
  });

  it('nunca corre más ejecuciones a la vez que su capacidad', async () => {
    let running = 0;
    let peak = 0;
    const driver = new FakeSandboxDriver({
      script: async ({ sleep }) => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(30);
        running -= 1;
        return 0;
      },
    });
    controlPlane.queue.push(makeJob(), makeJob(), makeJob(), makeJob(), makeJob());
    const runner = makeRunner(driver, 2);
    await runner.start();
    await until(() => controlPlane.finished.size === 5);
    await runner.stop();
    expect(peak).toBe(2);
  });

  it('el latido informa lo que corre y una orden de cancelar detiene la ejecución', async () => {
    const job = makeJob();
    controlPlane.queue.push(job);
    const driver = new FakeSandboxDriver({ script: slowScript });
    const runner = makeRunner(driver);
    await runner.start();
    await until(() => controlPlane.heartbeats.some((ids) => ids.includes(job.runId)));
    controlPlane.stopOrders.push(job.runId);
    await until(() => controlPlane.finished.has(job.runId));
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(await driver.list()).toEqual([]);
    await runner.stop();
  });

  it('al detenerse elimina los sandboxes y devuelve las ejecuciones a la cola', async () => {
    const job = makeJob();
    controlPlane.queue.push(job);
    const driver = new FakeSandboxDriver({ script: slowScript });
    const runner = makeRunner(driver);
    await runner.start();
    await until(() => driver.calls.some((call) => call.startsWith('exec')));
    await runner.stop();
    expect(controlPlane.released).toEqual([job.runId]);
    expect(controlPlane.finished.size).toBe(0);
    expect(await driver.list()).toEqual([]);
  });

  it('si le revocan el token, elimina sus sandboxes y se detiene', async () => {
    const job = makeJob();
    controlPlane.queue.push(job);
    const driver = new FakeSandboxDriver({ script: slowScript });
    const runner = makeRunner(driver);
    await runner.start();
    await until(() => driver.calls.some((call) => call.startsWith('exec')));
    controlPlane.revoked = true;
    await until(() => driver.calls.some((call) => call.startsWith('remove')));
    await until(() => runner.activeRunIds.length === 0);
    expect(await driver.list()).toEqual([]);
    expect(controlPlane.finished.size).toBe(0);
  });
});
