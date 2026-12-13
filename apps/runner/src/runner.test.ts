import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FLOW_FEEDBACK_REPORT_ARTIFACT,
  buildFlowFeedbackInstruction,
  buildRunPrompt,
  flowFeedbackReportSchema,
  type RunnerJob,
} from '@code-mill/core';
import { FakeSandboxDriver, type FakeExecScript } from '@code-mill/sandbox';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { unpackBundle } from './bundle-archive.js';
import { FAKE_BRANCH_COMMIT } from './recording/fake.js';
import { fakeEngineScript, outputSchemaInPrompt } from './fake-engine.js';
import { ControlPlaneError, RunNotOwnedError } from './control-plane.js';
import type { EngineProfile, EngineProfiles } from './engine-profiles.js';
import { VERIFY_PUSH_MARGIN_SECONDS, runJob } from './job.js';
import {
  NoRepo,
  RepoMirror,
  type CheckoutProject,
  type PushOutcome,
  type RepoJob,
  type RepoSource,
} from './repo-mirror.js';
import { Runner } from './runner.js';
import { FakeControlPlane } from './testing.js';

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
      repoName: 'principal',
      repoUrl: 'https://github.com/example/demo.git',
      gitAccount: null,
      engineProfile: null,
      defaultBranch: 'main',
      allowedNetworkHosts: [],
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
      forbiddenCommitPrefixes: [],
      gitAuthor: { name: 'code-mill', email: 'code-mill@localhost' },
    },
    repoAccess: 'read',
    workBranch: null,
    agentName: 'agente',
    engine: 'claude',
    model: 'sonnet',
    prompt: 'Rol\n<pedido>\nhola; rm -rf /\n</pedido>',
    maxDurationSeconds: 60,
    maxTurns: 10,
    disallowedTools: [],
    mcpServers: [],
    externalApis: [],
    structuredOutput: false,
    verify: [],
    bundle: false,
    evidence: false,
    referenceRepos: [],
    inputFiles: [],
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

const say = (text: string) =>
  `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } })}\n`;
const RESULT = `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, result: 'respuesta', total_cost_usd: 0.25, usage: {} })}\n`;

/** Un motor que responde enseguida, con el formato de Claude. */
const quickScript: FakeExecScript = async ({ stdout, sleep }) => {
  stdout(say('preparando'));
  await sleep(5);
  stdout(say('listo'));
  stdout(RESULT);
  return 0;
};

const slowScript: FakeExecScript = async ({ stdout, sleep }) => {
  stdout(say('empiezo'));
  await sleep(60_000);
  stdout(say('nunca llego'));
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
  repos: new NoRepo('/srv/repos'),
  sandbox: { memory: '4g', cpus: 2 },
  log: () => undefined,
});

/** Fuente de repos de mentira: anota cuándo se le pide subir y responde lo que se le diga. */
class FakeRepos implements RepoSource {
  delivered: { job: RepoJob; sandboxAlive: boolean }[] = [];
  constructor(
    private readonly driver: FakeSandboxDriver,
    private readonly onDeliver: (signal: AbortSignal) => Promise<PushOutcome>,
  ) {}

  use<T>(job: RepoJob, fn: (repoDir: string) => Promise<T>): Promise<T> {
    return fn(`/srv/repos/${job.project.name}`);
  }
  async deliver(job: RepoJob, signal: AbortSignal): Promise<PushOutcome> {
    const alive = (await this.driver.list()).some((sandbox) => sandbox.name === job.sandboxName);
    this.delivered.push({ job, sandboxAlive: alive });
    this.driver.calls.push(`deliver ${job.sandboxName}`);
    return this.onDeliver(signal);
  }
  syncReference(): Promise<{ commit: string; changed: boolean }> {
    return Promise.resolve({ commit: '0'.repeat(40), changed: false });
  }
}

const PUSHED: PushOutcome = {
  status: 'pushed',
  branch: 'code-mill/abc12345',
  from: null,
  to: 'a'.repeat(40),
  commitCount: 1,
  commits: [{ sha: 'a'.repeat(40), subject: 'cambio' }],
};
const writeJob = (overrides: Partial<RunnerJob> = {}) =>
  makeJob({ repoAccess: 'write', workBranch: 'code-mill/abc12345', ...overrides });
/** Espera a que la ejecución se detenga, como hace el espejo mientras no empezó el push. */
const untilAborted = (signal: AbortSignal) =>
  new Promise<PushOutcome>((resolve) => {
    signal.addEventListener('abort', () => {
      resolve({ status: 'aborted' });
    });
  });

describe('cuenta de git del proyecto', () => {
  it('si el runner no tiene el perfil, falla antes de clonar y sin crear el sandbox', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const gitCalls: string[][] = [];
    const repos = new RepoMirror(join(workDir, 'repos'), (_command, args) => {
      gitCalls.push([...args]);
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
    });
    const job = makeJob({
      project: {
        ...makeJob().project,
        repoUrl: 'git@github.com:example/demo.git',
        gitAccount: 'banco',
      },
    });
    await runJob(job, { ...env(driver), repos }).done;
    const finished = controlPlane.finished.get(job.runId);
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/cuenta de git "banco".*RUNNER_GIT_ACCOUNTS/);
    expect(gitCalls).toEqual([]);
    expect(driver.calls.filter((call) => call.startsWith('create'))).toEqual([]);
  });
});

describe('una ejecución que escribe', () => {
  it('sube el branch después del motor y antes de eliminar el sandbox, y lo deja en un evento', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = writeJob();
    await runJob(job, { ...env(driver), repos }).done;

    expect(driver.calls.slice(-4)).toEqual([
      `exec ${job.sandboxName} claude`,
      `copyOut ${job.sandboxName} /home/agent/artifacts`,
      `deliver ${job.sandboxName}`,
      `remove ${job.sandboxName}`,
    ]);
    expect(repos.delivered).toHaveLength(1);
    expect(repos.delivered[0]?.sandboxAlive).toBe(true);
    expect(repos.delivered[0]?.job).toMatchObject({
      runId: job.runId,
      workBranch: 'code-mill/abc12345',
    });
    expect(controlPlane.events.get(job.runId)?.at(-1)).toEqual({ type: 'push', payload: PUSHED });
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded', costUsd: 0.25 });
  });

  describe('con comandos de verificación', () => {
    const VERIFY = [
      { name: 'tipos', run: ['pnpm', 'typecheck'], timeoutSeconds: 300 },
      { name: 'pruebas', run: ['pnpm', 'test', '--run'], timeoutSeconds: 900 },
    ];
    /** Con tiempo de sobra: el del trabajo de ejemplo (60 s) no deja correr ningún comando. */
    const verifyJob = (overrides: Partial<RunnerJob> = {}) =>
      writeJob({ verify: VERIFY, maxDurationSeconds: 3600, ...overrides });
    /** El motor responde como siempre; cada comando de verificación sale con su código. */
    const verifying =
      (codes: Record<string, number>): FakeExecScript =>
      async (context) => {
        if (context.argv[0] !== 'timeout') return quickScript(context);
        const program = context.argv.slice(6).join(' ');
        context.stdout(`salida de ${program}\n`);
        context.stderr('aviso\n');
        return codes[program] ?? 0;
      };

    it('los corre en el repo, detrás de timeout, después del motor y antes del push', async () => {
      const driver = new FakeSandboxDriver({ script: verifying({}) });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const calls: { argv: readonly string[]; cwd: string | undefined; env: unknown }[] = [];
      const exec = driver.exec.bind(driver);
      driver.exec = (name, argv, options) => {
        if (argv[0] === 'timeout') calls.push({ argv, cwd: options?.cwd, env: options?.env });
        return exec(name, argv, options);
      };
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      expect(calls).toEqual([
        {
          argv: ['timeout', '-s', 'TERM', '-k', '10', '300', 'pnpm', 'typecheck'],
          cwd: '/srv/repos/demo',
          env: undefined,
        },
        {
          argv: ['timeout', '-s', 'TERM', '-k', '10', '900', 'pnpm', 'test', '--run'],
          cwd: '/srv/repos/demo',
          env: undefined,
        },
      ]);
      // Antes de correrlos mira el estado del repo (`git`): eso no es parte del orden.
      expect(driver.calls.filter((call) => !call.endsWith(' git')).slice(-5)).toEqual([
        `copyOut ${job.sandboxName} /home/agent/artifacts`,
        `exec ${job.sandboxName} timeout`,
        `exec ${job.sandboxName} timeout`,
        `deliver ${job.sandboxName}`,
        `remove ${job.sandboxName}`,
      ]);
      const finished = controlPlane.finished.get(job.runId);
      expect(finished?.status).toBe('succeeded');
      expect(finished?.verification).toMatchObject([
        { name: 'tipos', exitCode: 0, timedOut: false, tail: 'salida de pnpm typecheck\naviso\n' },
        { name: 'pruebas', exitCode: 0, timedOut: false },
      ]);
    });

    it('se detiene en el primero que falla, y el branch sube igual', async () => {
      const driver = new FakeSandboxDriver({ script: verifying({ 'pnpm typecheck': 2 }) });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      const finished = controlPlane.finished.get(job.runId);
      expect(finished?.status).toBe('succeeded');
      expect(finished?.verification).toMatchObject([
        { name: 'tipos', exitCode: 2, timedOut: false },
      ]);
      expect(repos.delivered).toHaveLength(1);
      expect(controlPlane.kinds(job.runId)).toContain('push');
    });

    it('un comando que timeout corta queda como vencido', async () => {
      const driver = new FakeSandboxDriver({ script: verifying({ 'pnpm typecheck': 124 }) });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      expect(controlPlane.finished.get(job.runId)?.verification).toMatchObject([
        { name: 'tipos', exitCode: 124, timedOut: true },
      ]);
    });

    it('un comando que el plano de control mandó mal no se ejecuta', async () => {
      const driver = new FakeSandboxDriver({ script: verifying({}) });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob({
        verify: [{ name: 'malo', run: ['--version'], timeoutSeconds: 300 }],
      });
      await runJob(job, { ...env(driver), repos }).done;

      expect(driver.calls.filter((call) => call.endsWith(' timeout'))).toEqual([]);
      expect(controlPlane.finished.get(job.runId)?.verification).toEqual([
        {
          name: 'malo',
          exitCode: 126,
          timedOut: false,
          durationMs: 0,
          tail: 'el comando no es válido',
        },
      ]);
    });

    it('con cambios sin commit no corre nada: se verifica lo que se sube', async () => {
      const driver = new FakeSandboxDriver({
        script: verifying({}),
        git: { status: ' M src/a.ts\n?? nuevo.ts\n' },
      });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      expect(driver.calls.filter((call) => call.endsWith(' timeout'))).toEqual([]);
      expect(controlPlane.finished.get(job.runId)?.verification).toEqual([
        {
          name: 'tipos',
          exitCode: 126,
          timedOut: false,
          durationMs: 0,
          tail: 'quedaron cambios sin commit en el repo (2 archivos)',
        },
      ]);
      // Lo que sí tiene commit sube igual.
      expect(repos.delivered).toHaveLength(1);
    });

    it('fuera del branch del requerimiento tampoco corre nada', async () => {
      const driver = new FakeSandboxDriver({
        script: verifying({}),
        git: { head: 'a'.repeat(40), branchHead: 'b'.repeat(40) },
      });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      expect(driver.calls.filter((call) => call.endsWith(' timeout'))).toEqual([]);
      expect(controlPlane.finished.get(job.runId)?.verification).toMatchObject([
        {
          name: 'tipos',
          exitCode: 126,
          tail: 'el repo del sandbox no está en el branch code-mill/abc12345',
        },
      ]);
    });

    it('un comando no se lleva el tiempo que la ejecución necesita para subir el branch', async () => {
      const driver = new FakeSandboxDriver({ script: verifying({}) });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const seconds: number[] = [];
      const exec = driver.exec.bind(driver);
      driver.exec = (name, argv, options) => {
        if (argv[0] === 'timeout') seconds.push(Number(argv[5]));
        return exec(name, argv, options);
      };
      // Quedan unos 240 s; menos el margen del push, menos que los 300 y 900 pedidos.
      const job = writeJob({
        verify: VERIFY,
        maxDurationSeconds: 240 + VERIFY_PUSH_MARGIN_SECONDS,
      });
      await runJob(job, { ...env(driver), repos }).done;

      expect(seconds).toHaveLength(2);
      for (const value of seconds) {
        expect(value).toBeGreaterThan(200);
        expect(value).toBeLessThanOrEqual(240);
      }
      expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    });

    it('sin tiempo para correrlo queda como vencido, y el branch sube', async () => {
      const driver = new FakeSandboxDriver({ script: verifying({}) });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = writeJob({ verify: VERIFY, maxDurationSeconds: VERIFY_PUSH_MARGIN_SECONDS + 5 });
      await runJob(job, { ...env(driver), repos }).done;

      expect(driver.calls.filter((call) => call.endsWith(' timeout'))).toEqual([]);
      expect(controlPlane.finished.get(job.runId)).toMatchObject({
        status: 'succeeded',
        verification: [{ name: 'tipos', exitCode: 124, timedOut: true, durationMs: 0 }],
      });
      expect(repos.delivered).toHaveLength(1);
    });

    it('la salida se guarda sin caracteres que la base no admite', async () => {
      const dirty: FakeExecScript = (context) => {
        if (context.argv[0] !== 'timeout') return quickScript(context);
        context.stdout('antes\u0000después \ud83d');
        return Promise.resolve(1);
      };
      const driver = new FakeSandboxDriver({ script: dirty });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      expect(controlPlane.finished.get(job.runId)?.verification).toMatchObject([
        { name: 'tipos', exitCode: 1, tail: 'antesdespués \ufffd' },
      ]);
    });

    it('cancelar mientras corre un comando no sube nada e informa cancelled', async () => {
      let commandRunning = false;
      const hanging: FakeExecScript = async (context) => {
        if (context.argv[0] !== 'timeout') return quickScript(context);
        commandRunning = true;
        await context.sleep(60_000);
        return 0;
      };
      const driver = new FakeSandboxDriver({ script: hanging });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      const running = runJob(job, { ...env(driver), repos });
      await until(() => commandRunning);
      running.stop('cancel');
      await running.done;

      expect(repos.delivered).toEqual([]);
      expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
      expect(driver.calls.at(-1)).toBe(`remove ${job.sandboxName}`);
    });

    it('si el motor falla no se verifica nada', async () => {
      const failing: FakeExecScript = (context) => {
        if (context.argv[0] !== 'timeout') context.stdout(say('no pude'));
        return Promise.resolve(context.argv[0] === 'timeout' ? 0 : 1);
      };
      const driver = new FakeSandboxDriver({ script: failing });
      const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
      const job = verifyJob();
      await runJob(job, { ...env(driver), repos }).done;

      expect(driver.calls.filter((call) => call.endsWith(' timeout'))).toEqual([]);
      expect(controlPlane.finished.get(job.runId)?.status).toBe('failed');
    });
  });

  it('una ejecución de solo lectura no trae nada del sandbox', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    // Aunque tenga branch: leer el branch de otro no es escribirlo.
    const job = makeJob({ workBranch: 'code-mill/abc12345' });
    await runJob(job, { ...env(driver), repos }).done;

    expect(repos.delivered).toEqual([]);
    expect(controlPlane.kinds(job.runId)).not.toContain('push');
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded', costUsd: 0.25 });
  });

  it('un push rechazado deja la ejecución fallida con el motivo, y el sandbox se elimina', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const rejected: PushOutcome = {
      status: 'rejected',
      branch: 'code-mill/abc12345',
      reason: 'el commit 0123456789 toca la ruta protegida .github/workflows/ci.yml',
    };
    const job = writeJob();
    await runJob(job, {
      ...env(driver),
      repos: new FakeRepos(driver, () => Promise.resolve(rejected)),
    }).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'failed',
      error: 'Push rechazado: el commit 0123456789 toca la ruta protegida .github/workflows/ci.yml',
      costUsd: 0.25,
    });
    expect(controlPlane.events.get(job.runId)?.at(-1)).toEqual({ type: 'push', payload: rejected });
    expect(driver.calls.at(-1)).toBe(`remove ${job.sandboxName}`);
    expect(await driver.list()).toEqual([]);
  });

  it('sin commits nuevos termina bien y lo dice', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const unchanged: PushOutcome = { status: 'unchanged', branch: 'code-mill/abc12345' };
    const job = writeJob();
    await runJob(job, {
      ...env(driver),
      repos: new FakeRepos(driver, () => Promise.resolve(unchanged)),
    }).done;
    expect(controlPlane.events.get(job.runId)?.at(-1)).toEqual({
      type: 'push',
      payload: unchanged,
    });
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
  });

  it('si git falla al subir, la ejecución falla con ese error y conserva el costo', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = writeJob();
    await runJob(job, {
      ...env(driver),
      repos: new FakeRepos(driver, () => Promise.reject(new Error('git fetch falló (código 128)'))),
    }).done;
    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'failed',
      error: 'No se pudo subir el branch code-mill/abc12345: git fetch falló (código 128)',
      costUsd: 0.25,
    });
    expect(controlPlane.kinds(job.runId)).not.toContain('push');
    expect(await driver.list()).toEqual([]);
  });

  it('si el motor falla, no se sube nada', async () => {
    const driver = new FakeSandboxDriver({ script: () => Promise.resolve(2) });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = writeJob();
    await runJob(job, { ...env(driver), repos }).done;
    expect(repos.delivered).toEqual([]);
    expect(controlPlane.finished.get(job.runId)?.status).toBe('failed');
    expect(controlPlane.kinds(job.runId)).not.toContain('push');
  });

  it('cancelar antes de que empiece el push no sube nada e informa cancelled', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new FakeRepos(driver, untilAborted);
    const job = writeJob();
    const running = runJob(job, { ...env(driver), repos });
    await until(() => repos.delivered.length === 1);
    running.stop('cancel');
    await running.done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(controlPlane.kinds(job.runId)).not.toContain('push');
    expect(await driver.list()).toEqual([]);
  });

  it('si vence el tiempo mientras espera para subir, no sube nada e informa timed_out', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new FakeRepos(driver, untilAborted);
    const job = writeJob({ maxDurationSeconds: 0.2 });
    await runJob(job, { ...env(driver), repos }).done;

    expect(repos.delivered).toHaveLength(1);
    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'timed_out',
      error: 'Superó el tiempo máximo de 0.2 s',
    });
    expect(controlPlane.kinds(job.runId)).not.toContain('push');
    expect(await driver.list()).toEqual([]);
  });

  it('si se cancela con el push ya en marcha, el push termina y queda en un evento', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    let finishPush: (outcome: PushOutcome) => void = () => undefined;
    // El push no se corta a la mitad: ignora la señal y termina.
    const repos = new FakeRepos(
      driver,
      () =>
        new Promise<PushOutcome>((resolve) => {
          finishPush = resolve;
        }),
    );
    const job = writeJob();
    const running = runJob(job, { ...env(driver), repos });
    await until(() => repos.delivered.length === 1);
    running.stop('cancel');
    finishPush(PUSHED);
    await running.done;

    expect(controlPlane.events.get(job.runId)?.at(-1)).toEqual({ type: 'push', payload: PUSHED });
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(await driver.list()).toEqual([]);
  });
});

describe('un trabajo', () => {
  it('crea el sandbox, copia las skills, envía la salida como eventos y lo elimina', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const job = makeJob();
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded', costUsd: 0.25 });
    expect(controlPlane.texts(job.runId)).toEqual(['preparando', 'listo']);
    expect(controlPlane.kinds(job.runId)).toEqual(['message', 'message', 'result', 'usage']);
    expect(driver.calls).toEqual([
      `create ${job.sandboxName}`,
      `copyIn ${job.sandboxName} /home/agent/.claude/skills/explorar`,
      `exec ${job.sandboxName} mkdir`,
      `exec ${job.sandboxName} git`,
      `exec ${job.sandboxName} git`,
      `exec ${job.sandboxName} claude`,
      `copyOut ${job.sandboxName} /home/agent/artifacts`,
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
    expect(seen.at(-1)).toBe(job.prompt);
    expect(seen.at(-2)).toBe('--');
    expect(seen.slice(0, 2)).toEqual(['claude', '--print']);
    expect(seen).toContain('--dangerously-skip-permissions');
    expect(seen.slice(seen.indexOf('--model'), seen.indexOf('--model') + 2)).toEqual([
      '--model',
      'sonnet',
    ]);
    expect(seen.slice(seen.indexOf('--max-turns'), seen.indexOf('--max-turns') + 2)).toEqual([
      '--max-turns',
      '10',
    ]);
  });

  it('las herramientas bloqueadas de la versión llegan al comando del motor', async () => {
    let seen: readonly string[] = [];
    const driver = new FakeSandboxDriver({
      script: ({ argv }) => {
        seen = argv;
        return Promise.resolve(0);
      },
    });
    await runJob(makeJob({ disallowedTools: ['WebSearch', 'CronCreate'] }), env(driver)).done;
    expect(seen).toContain('--disallowedTools=WebSearch,CronCreate');
    expect(seen.at(-1)).toContain('<pedido>');
  });

  describe('servidores MCP', () => {
    const mcpServers = [
      {
        name: 'figma',
        type: 'http' as const,
        url: 'https://mcp.example.com/mcp',
        headers: [{ name: 'Authorization', value: 'Bearer s3cr3t-token' }],
        blockedTools: ['delete-file'],
      },
    ];

    it('escribe la configuración en un archivo del sandbox y el valor del secreto no sale de él', async () => {
      let seen: readonly string[] = [];
      const driver = new FakeSandboxDriver({
        rootDir: sandboxRoot,
        script: ({ argv }) => {
          seen = argv;
          return Promise.resolve(0);
        },
      });
      const job = makeJob({ mcpServers });
      await runJob(job, env(driver)).done;

      expect(seen).toContain('--strict-mcp-config');
      expect(seen).toContain('--mcp-config=/home/agent/.code-mill/mcp/mcp.json');
      expect(seen).toContain('--disallowedTools=mcp__figma__delete-file');
      expect(seen.join(' ')).not.toContain('s3cr3t-token');
      // La copia conserva el dueño del host: el archivo 0600 se le entrega al agente, y antes de
      // que arranque el motor.
      const copied = driver.calls.indexOf(`copyIn ${job.sandboxName} /home/agent/.code-mill/mcp`);
      const owned = driver.calls.indexOf(
        `giveToAgent ${job.sandboxName} /home/agent/.code-mill/mcp`,
      );
      expect(copied).toBeGreaterThanOrEqual(0);
      expect(owned).toBe(copied + 1);

      const file = join(sandboxRoot, job.sandboxName, 'home/agent/.code-mill/mcp/mcp.json');
      expect(await readFile(file, 'utf8')).toContain('Bearer s3cr3t-token');
      // Ni un evento ni lo que quedó en el host llevan el valor.
      expect(JSON.stringify(controlPlane.events.get(job.runId) ?? [])).not.toContain(
        's3cr3t-token',
      );
      expect(JSON.stringify(controlPlane.events.get(job.runId) ?? [])).toContain(
        'mcp: figma (http)',
      );
      expect(await readdir(workDir)).toEqual([]);
    });

    it('sin servidores no escribe nada ni agrega opciones', async () => {
      let seen: readonly string[] = [];
      const driver = new FakeSandboxDriver({
        script: ({ argv }) => {
          seen = argv;
          return Promise.resolve(0);
        },
      });
      const job = makeJob();
      await runJob(job, env(driver)).done;
      expect(seen.some((arg) => arg.startsWith('--mcp-config'))).toBe(false);
      expect(driver.calls.some((call) => call.includes('.code-mill'))).toBe(false);
    });

    it('con un motor que no admite MCP falla antes de arrancarlo y elimina el sandbox', async () => {
      const driver = new FakeSandboxDriver({ script: quickScript });
      const job = makeJob({ engine: 'codex', model: 'default', mcpServers });
      await runJob(job, env(driver)).done;
      expect(controlPlane.finished.get(job.runId)?.status).toBe('failed');
      expect(driver.calls.some((call) => call.startsWith(`exec ${job.sandboxName} codex`))).toBe(
        false,
      );
      expect(await driver.list()).toEqual([]);
    });
  });

  describe('APIs externas', () => {
    const externalApis = [
      {
        name: 'figma',
        host: 'api.figma.com',
        header: 'X-Figma-Token',
        env: 'FIGMA_TOKEN',
        value: 'figd_valor-secreto',
      },
    ];

    it('registra el secreto fuera del sandbox, pasa solo un marcador al motor y lo borra al terminar', async () => {
      let seenEnv: Readonly<Record<string, string>> = {};
      let seenArgv: readonly string[] = [];
      const driver = new FakeSandboxDriver({
        rootDir: sandboxRoot,
        script: (context) => {
          seenArgv = context.argv;
          seenEnv = context.env;
          return quickScript(context);
        },
      });
      let secretsAtFinish = -1;
      const finish = controlPlane.finish.bind(controlPlane);
      controlPlane.finish = async (...args) => {
        secretsAtFinish = (await driver.secretScopes()).length;
        return finish(...args);
      };
      const job = makeJob({ externalApis });
      await runJob(job, env(driver)).done;

      expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
      expect(seenEnv.FIGMA_TOKEN).toMatch(/^cm-api-[0-9a-f]{32}$/);
      // Se registra con el sandbox ya creado y antes del motor.
      const created = driver.calls.indexOf(`create ${job.sandboxName}`);
      const registered = driver.calls.indexOf(
        `setSecret ${job.sandboxName} api.figma.com X-Figma-Token`,
      );
      const engine = driver.calls.indexOf(`exec ${job.sandboxName} claude`);
      expect(created).toBeGreaterThanOrEqual(0);
      expect(registered).toBeGreaterThan(created);
      expect(engine).toBeGreaterThan(registered);
      // El valor no va al motor, a un evento ni a nada que se copie al sandbox.
      expect(seenArgv.join(' ')).not.toContain('figd_valor-secreto');
      expect(JSON.stringify(seenEnv)).not.toContain('figd_valor-secreto');
      expect(driver.calls.join(' ')).not.toContain('figd_valor-secreto');
      const events = JSON.stringify(controlPlane.events.get(job.runId) ?? []);
      expect(events).not.toContain('figd_valor-secreto');
      expect(events).not.toContain(seenEnv.FIGMA_TOKEN);
      expect(events).toContain('apis externas: figma (api.figma.com, variable FIGMA_TOKEN)');
      // Borrado antes de informar el final, y después de eliminar el sandbox.
      expect(secretsAtFinish).toBe(0);
      expect(driver.calls.indexOf(`clearSecrets ${job.sandboxName}`)).toBeGreaterThan(
        driver.calls.indexOf(`remove ${job.sandboxName}`),
      );
      expect(await readdir(workDir)).toEqual([]);
    });

    it('cada ejecución usa un marcador distinto', async () => {
      const seen: string[] = [];
      const driver = new FakeSandboxDriver({
        script: ({ env: commandEnv }) => {
          seen.push(commandEnv.FIGMA_TOKEN ?? '');
          return Promise.resolve(0);
        },
      });
      await runJob(makeJob({ externalApis }), env(driver)).done;
      await runJob(makeJob({ externalApis }), env(driver)).done;
      expect(new Set(seen).size).toBe(2);
    });

    it('sin APIs no registra ni borra nada y el motor no recibe variables', async () => {
      let seenEnv: Readonly<Record<string, string>> = { x: 'y' };
      const driver = new FakeSandboxDriver({
        script: ({ env: commandEnv }) => {
          seenEnv = commandEnv;
          return Promise.resolve(0);
        },
      });
      await runJob(makeJob(), env(driver)).done;
      expect(seenEnv).toEqual({});
      expect(driver.calls.some((call) => call.includes('Secret'))).toBe(false);
    });

    it('si el motor falla, o se cancela a mitad, no queda ningún secreto', async () => {
      const failing = new FakeSandboxDriver({ script: () => Promise.resolve(1) });
      const failed = makeJob({ externalApis });
      await runJob(failed, env(failing)).done;
      expect(controlPlane.finished.get(failed.runId)?.status).toBe('failed');
      expect(await failing.secretScopes()).toEqual([]);

      const slow = new FakeSandboxDriver({
        script: async ({ sleep }) => {
          await sleep(5_000);
          return 0;
        },
      });
      const cancelled = makeJob({ externalApis });
      const running = runJob(cancelled, env(slow));
      while ((await slow.secretScopes()).length === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      running.stop('cancel');
      await running.done;
      expect(controlPlane.finished.get(cancelled.runId)?.status).toBe('cancelled');
      expect(await slow.secretScopes()).toEqual([]);
      expect(await slow.list()).toEqual([]);
    });

    it('si no se puede registrar, la ejecución falla sin arrancar el motor y sin el valor en el error', async () => {
      const driver = new FakeSandboxDriver({ script: quickScript });
      driver.setSecret = () =>
        Promise.reject(new Error('sbx secret set-custom falló (código 1) para api.figma.com'));
      const job = makeJob({ externalApis });
      await runJob(job, env(driver)).done;
      const finished = controlPlane.finished.get(job.runId);
      expect(finished?.status).toBe('failed');
      expect(JSON.stringify(finished)).not.toContain('figd_');
      expect(driver.calls.some((call) => call.startsWith(`exec ${job.sandboxName} claude`))).toBe(
        false,
      );
      expect(await driver.list()).toEqual([]);
    });
  });

  it('fija el autor de los commits del proyecto antes de arrancar el motor', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({
      project: {
        ...makeJob().project,
        gitAuthor: { name: 'Fábrica de Ana', email: 'fabrica@example.com' },
      },
    });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toMatchObject({ status: 'succeeded' });
    expect(driver.gitConfig).toEqual([
      ['--global', 'user.name', 'Fábrica de Ana'],
      ['--global', 'user.email', 'fabrica@example.com'],
    ]);
    const calls = driver.calls.map((call) => call.split(' ').at(-1));
    expect(calls.lastIndexOf('git')).toBeLessThan(calls.indexOf('claude'));
  });

  it('con un autor que podría leerse como opción no arranca el motor', async () => {
    let engineRan = false;
    const driver = new FakeSandboxDriver({
      script: () => {
        engineRan = true;
        return Promise.resolve(0);
      },
    });
    const job = makeJob({
      project: { ...makeJob().project, gitAuthor: { name: '--global', email: 'a@b' } },
    });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/Falló el runner: .*Nombre de autor inválido/s) as unknown,
    });
    expect(engineRan).toBe(false);
    expect(driver.gitConfig).toEqual([]);
    expect(await driver.list()).toEqual([]);
  });

  it('sube como artefactos los archivos normales de la carpeta acordada', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const job = makeJob();
    // Lo que el motor habría dejado en el sandbox.
    const artifacts = join(sandboxRoot, job.sandboxName, 'home/agent/artifacts');
    await mkdir(join(artifacts, 'informes'), { recursive: true });
    await writeFile(join(artifacts, 'respuesta.md'), '# Respuesta');
    await writeFile(join(artifacts, 'informes/detalle final.txt'), 'detalle');
    await symlink('/etc/hosts', join(artifacts, 'enlace'));

    await runJob(job, env(driver)).done;
    expect(controlPlane.artifacts.map(({ runId, name, text }) => ({ runId, name, text }))).toEqual([
      { runId: job.runId, name: 'informes__detalle_final.txt', text: 'detalle' },
      { runId: job.runId, name: 'respuesta.md', text: '# Respuesta' },
    ]);
    const logs = (controlPlane.events.get(job.runId) ?? [])
      .filter((event) => event.type === 'log')
      .map((event) => event.payload.text);
    expect(logs).toContain('artefacto omitido: enlace: no es un archivo normal');
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
  });

  describe('si el plano de control no responde al subir un artefacto', () => {
    const withArtifact = async (driverOptions: { script: typeof quickScript }) => {
      const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, ...driverOptions });
      const job = makeJob({ skills: [] });
      const artifacts = join(sandboxRoot, job.sandboxName, 'home/agent/artifacts');
      await mkdir(artifacts, { recursive: true });
      await writeFile(join(artifacts, 'informe.json'), '{}');
      return { driver, job };
    };
    const logsOf = (runId: string) =>
      (controlPlane.events.get(runId) ?? [])
        .filter((event) => event.type === 'log')
        .map((event) => String(event.payload.text));

    it('reintenta y lo sube una sola vez', async () => {
      const { driver, job } = await withArtifact({ script: quickScript });
      controlPlane.failArtifactTimes = 3;
      await runJob(job, { ...env(driver), artifactRetryDelaysMs: [1, 1, 1, 1] }).done;
      expect(controlPlane.artifactAttempts).toBe(4);
      expect(controlPlane.artifacts.map((artifact) => artifact.name)).toEqual(['informe.json']);
      expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    });

    it('un 5xx también se reintenta; un rechazo (4xx) no', async () => {
      const first = await withArtifact({ script: quickScript });
      controlPlane.failArtifactTimes = 1;
      controlPlane.failArtifactWith = () => new ControlPlaneError(503, 'reiniciando');
      await runJob(first.job, { ...env(first.driver), artifactRetryDelaysMs: [1] }).done;
      expect(controlPlane.artifacts.map((artifact) => artifact.name)).toEqual(['informe.json']);

      const second = await withArtifact({ script: quickScript });
      controlPlane.artifactAttempts = 0;
      controlPlane.failArtifactTimes = 1;
      controlPlane.failArtifactWith = () => new ControlPlaneError(413, 'pesa demasiado');
      await runJob(second.job, { ...env(second.driver), artifactRetryDelaysMs: [1, 1] }).done;
      expect(controlPlane.artifactAttempts).toBe(1);
      expect(logsOf(second.job.runId)).toContain(
        'no se pudieron recoger los artefactos: pesa demasiado',
      );
      expect(controlPlane.finished.get(second.job.runId)?.status).toBe('succeeded');
    });

    it('cuando se acaban los intentos deja el aviso y la ejecución termina igual', async () => {
      const { driver, job } = await withArtifact({ script: quickScript });
      controlPlane.failArtifactTimes = 10;
      await runJob(job, { ...env(driver), artifactRetryDelaysMs: [1, 1] }).done;
      expect(controlPlane.artifactAttempts).toBe(3);
      expect(controlPlane.artifacts).toEqual([]);
      expect(logsOf(job.runId)).toContain('no se pudieron recoger los artefactos: red caída');
      expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
      expect(await driver.list()).toEqual([]);
    });

    it('una ejecución que ya no es de este runner no se reintenta', async () => {
      const { driver, job } = await withArtifact({ script: quickScript });
      const notOwned = controlPlane.notOwned;
      controlPlane.failArtifactWith = () => {
        notOwned.add(job.runId);
        return new RunNotOwnedError(job.runId);
      };
      controlPlane.failArtifactTimes = 1;
      await runJob(job, { ...env(driver), artifactRetryDelaysMs: [1, 1, 1] }).done;
      expect(controlPlane.artifactAttempts).toBe(1);
      expect(controlPlane.finished.has(job.runId)).toBe(false);
      expect(await driver.list()).toEqual([]);
    });

    it('cancelar durante los reintentos no espera a que se acaben', async () => {
      const { driver, job } = await withArtifact({ script: quickScript });
      controlPlane.failArtifactTimes = 10;
      const running = runJob(job, { ...env(driver), artifactRetryDelaysMs: [30, 60_000, 60_000] });
      controlPlane.failArtifactWith = () => {
        running.stop('cancel');
        return new Error('red caída');
      };
      await running.done;
      expect(controlPlane.artifactAttempts).toBe(1);
      expect(controlPlane.finished.get(job.runId)?.status).toBe('cancelled');
      expect(await driver.list()).toEqual([]);
    });
  });

  it('un artefacto de más de 50 MiB se omite y queda dicho como dato, con su nombre y su tamaño', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const job = makeJob({ skills: [] });
    const artifacts = join(sandboxRoot, job.sandboxName, 'home/agent/artifacts');
    await mkdir(join(artifacts, 'videos'), { recursive: true });
    await writeFile(join(artifacts, 'manual.md'), '# Manual');
    // Un archivo disperso: ocupa el tamaño sin escribir 50 MiB en el disco.
    const size = 50 * 1024 * 1024 + 1;
    await writeFile(join(artifacts, 'videos/recorrido.mp4'), '');
    await truncate(join(artifacts, 'videos/recorrido.mp4'), size);

    await runJob(job, env(driver)).done;
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toEqual(['manual.md']);
    const skipped = (controlPlane.events.get(job.runId) ?? []).filter(
      (event) => event.type === 'log' && String(event.payload.text).startsWith('artefacto omitido'),
    );
    expect(skipped.map((event) => event.payload)).toEqual([
      {
        level: 'warn',
        text: 'artefacto omitido: videos/recorrido.mp4: pesa más de 50 MiB',
        oversizedArtifact: { name: 'videos__recorrido.mp4', sizeBytes: size },
      },
    ]);
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
  });

  it('usa el repo que entrega la fuente de repos y los recursos configurados', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const created: unknown[] = [];
    const original = driver.create.bind(driver);
    driver.create = (spec) => {
      created.push(spec);
      return original(spec);
    };
    const job = makeJob();
    job.project.allowedNetworkHosts = ['registry.npmjs.org'];
    await runJob(job, env(driver)).done;
    expect(created).toEqual([
      {
        name: job.sandboxName,
        engine: 'claude',
        repoDir: '/srv/repos/demo',
        memory: '4g',
        cpus: 2,
        allowedNetworkHosts: ['registry.npmjs.org'],
      },
    ]);
  });

  it('las skills de codex van a su propia carpeta', async () => {
    const driver = new FakeSandboxDriver({ script: fakeEngineScript(0) });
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
      error: 'Claude terminó sin dar un resultado (código de salida 2)',
    });
    expect(controlPlane.kinds(job.runId)).toEqual(['error']);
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

  it('cancelar mientras el sandbox se prepara informa cancelled, no un fallo del runner', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    // Como con sbx: copiar a un sandbox que acaban de eliminar falla.
    driver.copyIn = () => Promise.reject(new Error("sbx cp falló: sandbox 'cm-x' not found"));
    const job = makeJob();
    const running = runJob(job, env(driver));
    running.stop('cancel');
    await running.done;
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(await driver.list()).toEqual([]);
  });

  it('si vence el tiempo mientras se prepara, informa timed_out', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript, createDelayMs: 80 });
    const job = makeJob({ maxDurationSeconds: 0.02 });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'timed_out',
      error: 'Superó el tiempo máximo de 0.02 s',
    });
    // El sandbox terminó de crearse después de la orden de detener: igual se elimina.
    expect(driver.calls).toEqual([
      `create ${job.sandboxName}`,
      `remove ${job.sandboxName}`,
      `remove ${job.sandboxName}`,
    ]);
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
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob();
    await runJob(job, env(driver)).done;
    expect(controlPlane.texts(job.runId)).toEqual(['preparando', 'listo']);
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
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
      repos: new NoRepo('/srv/repos'),
      sandbox: { memory: '4g', cpus: 2 },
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

  it('al arrancar borra los secretos de APIs que dejó un runner muerto, solo los suyos', async () => {
    const driver = new FakeSandboxDriver();
    const secret = { host: 'api.figma.com', header: 'X-Figma-Token', placeholder: 'p', value: 'v' };
    // Uno con sandbox, otro de un sandbox que no llegó a crearse y otro ajeno.
    driver.addOrphan('cm-viejo-1');
    driver.secrets.set('cm-viejo-1', [secret]);
    driver.secrets.set('cm-nunca-creado', [secret]);
    driver.secrets.set('otro-proyecto', [secret]);
    const runner = makeRunner(driver);
    await runner.start();
    expect(await driver.secretScopes()).toEqual(['otro-proyecto']);
    await runner.stop();
  });

  it('reclama, ejecuta y cierra lo que hay en la cola', async () => {
    const jobs = [makeJob(), makeJob(), makeJob()];
    controlPlane.queue.push(...jobs);
    const driver = new FakeSandboxDriver({ script: quickScript });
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
      script: async ({ sleep, stdout }) => {
        running += 1;
        peak = Math.max(peak, running);
        await sleep(30);
        running -= 1;
        stdout(RESULT);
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

describe('salida estructurada de un paso de un flujo', () => {
  const OUTPUT_DIR = 'home/agent/salida';
  /** Un motor que, como haría un agente, deja `salida.json` antes de terminar. */
  const writing =
    (content: string | Buffer): FakeExecScript =>
    async (context) => {
      const dir = join(sandboxRoot, context.sandbox, OUTPUT_DIR);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'salida.json'), content);
      return quickScript(context);
    };
  const outputJob = (overrides: Partial<RunnerJob> = {}) =>
    makeJob({ structuredOutput: true, skills: [], ...overrides });

  it('prepara la carpeta, recoge salida.json y lo envía tal cual al cerrar', async () => {
    const text = '{ "tipo": "bug",\n  "resumen": "No paga" }\n';
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: writing(text) });
    let prepared: readonly string[] = [];
    const exec = driver.exec.bind(driver);
    driver.exec = (name, argv, options) => {
      if (argv[0] === 'mkdir') prepared = argv;
      return exec(name, argv, options);
    };
    const job = outputJob();
    await runJob(job, env(driver)).done;

    expect(prepared).toEqual(['mkdir', '-p', '/home/agent/artifacts', '/home/agent/salida']);
    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'succeeded',
      costUsd: 0.25,
      output: text,
    });
    expect(driver.calls).toEqual([
      `create ${job.sandboxName}`,
      `exec ${job.sandboxName} mkdir`,
      `exec ${job.sandboxName} git`,
      `exec ${job.sandboxName} git`,
      `exec ${job.sandboxName} claude`,
      `copyOut ${job.sandboxName} /home/agent/artifacts`,
      `copyOut ${job.sandboxName} /home/agent/salida`,
      `remove ${job.sandboxName}`,
    ]);
    // La salida no es un artefacto: no queda adjunta a la ejecución.
    expect(controlPlane.artifacts).toEqual([]);
    expect(await readdir(workDir)).toEqual([]);
  });

  it('una ejecución suelta no prepara ni recoge esa carpeta', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: writing('{}') });
    const job = makeJob({ skills: [] });
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded', costUsd: 0.25 });
    expect(driver.calls).not.toContain(`copyOut ${job.sandboxName} /home/agent/salida`);
  });

  it('si el agente no dejó el archivo, la ejecución falla', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const job = outputJob();
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'failed',
      error: 'Salida estructurada inválida (salida.json): El agente no dejó el archivo.',
      costUsd: 0.25,
    });
    expect(await driver.list()).toEqual([]);
  });

  it('un archivo de más de 256 KiB no se envía', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: writing(Buffer.alloc(256 * 1024 + 1, 'a')),
    });
    const job = outputJob();
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: 'Salida estructurada inválida (salida.json): Pesa más de 256 KiB.',
    });
    expect(controlPlane.finished.get(job.runId)).not.toHaveProperty('output');
  });

  it('justo en el tope sí se envía', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: writing(Buffer.alloc(256 * 1024, 'a')),
    });
    const job = outputJob();
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.output).toHaveLength(256 * 1024);
  });

  it('un enlace simbólico en su lugar no se lee', async () => {
    const secret = join(workDir, '..', `secreto-${String(Date.now())}.txt`);
    await writeFile(secret, 'credenciales del host');
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: async (context) => {
        const dir = join(sandboxRoot, context.sandbox, OUTPUT_DIR);
        await mkdir(dir, { recursive: true });
        await symlink(secret, join(dir, 'salida.json'));
        return quickScript(context);
      },
    });
    const job = outputJob();
    try {
      await runJob(job, env(driver)).done;
    } finally {
      await rm(secret, { force: true });
    }

    const finished = controlPlane.finished.get(job.runId);
    expect(finished).toMatchObject({
      status: 'failed',
      error: 'Salida estructurada inválida (salida.json): No es un archivo normal.',
    });
    expect(JSON.stringify(finished)).not.toContain('credenciales');
  });

  it('un paso que escribe sube su branch después de recoger la salida', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: writing('{"ok":true}') });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = outputJob({ repoAccess: 'write', workBranch: 'code-mill/abc12345' });
    await runJob(job, { ...env(driver), repos }).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({
      status: 'succeeded',
      costUsd: 0.25,
      output: '{"ok":true}',
    });
    expect(driver.calls.slice(-3)).toEqual([
      `copyOut ${job.sandboxName} /home/agent/salida`,
      `deliver ${job.sandboxName}`,
      `remove ${job.sandboxName}`,
    ]);
  });

  it('sin salida, un paso que escribe no sube nada', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = outputJob({ repoAccess: 'write', workBranch: 'code-mill/abc12345' });
    await runJob(job, { ...env(driver), repos }).done;

    expect(controlPlane.finished.get(job.runId)).toMatchObject({ status: 'failed' });
    expect(repos.delivered).toEqual([]);
    expect(controlPlane.kinds(job.runId)).not.toContain('push');
  });

  it('si el motor falla no se recoge ninguna salida', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: () => Promise.resolve(2),
    });
    const job = outputJob();
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toMatchObject({ status: 'failed' });
    expect(controlPlane.finished.get(job.runId)?.error).not.toMatch(/salida\.json/);
    expect(driver.calls).not.toContain(`copyOut ${job.sandboxName} /home/agent/salida`);
  });
});

describe('archivos de pasos anteriores', () => {
  const ID = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const input = (n: number, step: string, name: string, content: string) => {
    controlPlane.inputFiles.set(ID(n), Buffer.from(content));
    return { artifactId: ID(n), step, name, sizeBytes: content.length };
  };
  /** Un motor que, como haría un agente, lee lo que recibió antes de responder. */
  const reading =
    (seen: Record<string, string>): FakeExecScript =>
    async (context) => {
      const root = join(sandboxRoot, context.sandbox, 'home/agent/insumos');
      for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
        if (!entry.isFile()) continue;
        const path = join(entry.parentPath, entry.name);
        seen[path.slice(root.length + 1)] = await readFile(path, 'utf8');
      }
      return quickScript(context);
    };

  it('los descarga y los copia a la carpeta fija del sandbox antes de arrancar el motor', async () => {
    const seen: Record<string, string> = {};
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: reading(seen) });
    const job = makeJob({
      skills: [],
      inputFiles: [
        input(1, 'capturar', 'inicio.png', 'png-1'),
        input(2, 'capturar', 'pago.png', 'png-2'),
        input(3, 'redactar', 'texto.md', '# Texto'),
      ],
    });
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toMatchObject({ status: 'succeeded' });
    expect(controlPlane.downloads).toEqual([
      { runId: job.runId, artifactId: ID(1) },
      { runId: job.runId, artifactId: ID(2) },
      { runId: job.runId, artifactId: ID(3) },
    ]);
    // Una subcarpeta por paso de origen, fuera del repo.
    expect(seen).toEqual({
      'capturar/inicio.png': 'png-1',
      'capturar/pago.png': 'png-2',
      'redactar/texto.md': '# Texto',
    });
    expect(driver.calls).toEqual([
      `create ${job.sandboxName}`,
      `copyIn ${job.sandboxName} /home/agent/insumos`,
      `exec ${job.sandboxName} mkdir`,
      `exec ${job.sandboxName} git`,
      `exec ${job.sandboxName} git`,
      `exec ${job.sandboxName} claude`,
      `copyOut ${job.sandboxName} /home/agent/artifacts`,
      `remove ${job.sandboxName}`,
    ]);
    const logs = (controlPlane.events.get(job.runId) ?? [])
      .filter((event) => event.type === 'log')
      .map((event) => String(event.payload.text));
    expect(logs).toContain(
      'insumos: 3 archivos en /home/agent/insumos (capturar/inicio.png, capturar/pago.png, redactar/texto.md)',
    );
    // Lo recibido no vuelve como artefacto, y en el host no queda nada.
    expect(controlPlane.artifacts).toEqual([]);
    expect(await readdir(workDir)).toEqual([]);
  });

  it('sin archivos que recibir no descarga ni copia nada', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({ skills: [] });
    await runJob(job, env(driver)).done;
    expect(controlPlane.downloads).toEqual([]);
    expect(driver.calls.some((call) => call.startsWith('copyIn'))).toBe(false);
  });

  it.each([
    ['un paso con una ruta', '../fuera', 'a.txt'],
    ['un paso que no es una clave', 'Capturar', 'a.txt'],
    ['un nombre con una ruta', 'capturar', '../../etc/passwd'],
    ['un nombre con una carpeta', 'capturar', 'sub/a.txt'],
    ['un nombre que parece una opción', 'capturar', '-rf'],
  ])('%s no se escribe: la ejecución falla sin arrancar el motor', async (_case, step, name) => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const job = makeJob({ skills: [], inputFiles: [input(1, step, name, 'x')] });
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: expect.stringContaining('archivo de insumo con nombre inválido') as string,
    });
    expect(controlPlane.downloads).toEqual([]);
    expect(driver.calls).toEqual([`create ${job.sandboxName}`, `remove ${job.sandboxName}`]);
    expect(await readdir(workDir)).toEqual([]);
  });

  it('más archivos que el tope: falla sin descargar ninguno', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({
      skills: [],
      inputFiles: Array.from({ length: 21 }, (_, index) =>
        input(index + 1, 'capturar', `captura-${index}.png`, 'x'),
      ),
    });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: 'Falló el runner: el paso recibe 21 archivos y el máximo es 20',
    });
    expect(controlPlane.downloads).toEqual([]);
    expect(driver.calls.at(-1)).toBe(`remove ${job.sandboxName}`);
  });

  it('un archivo que el plano de control no entrega hace fallar la ejecución', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({
      skills: [],
      inputFiles: [{ artifactId: ID(9), step: 'capturar', name: 'ajeno.png', sizeBytes: 3 }],
    });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: 'Falló el runner: Ese archivo no es un insumo de esta ejecución',
    });
    expect(driver.calls).toEqual([`create ${job.sandboxName}`, `remove ${job.sandboxName}`]);
  });

  it('dos archivos con el mismo paso y nombre no se pisan: falla', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({
      skills: [],
      inputFiles: [input(1, 'capturar', 'a.png', 'uno'), input(2, 'capturar', 'a.png', 'dos')],
    });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('failed');
    expect(driver.calls.some((call) => call.startsWith('exec'))).toBe(false);
  });

  it('si la ejecución ya no es suya al descargar, elimina el sandbox y no informa nada', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({ skills: [], inputFiles: [input(1, 'capturar', 'a.png', 'x')] });
    controlPlane.notOwned.add(job.runId);
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.has(job.runId)).toBe(false);
    expect(driver.calls.at(-1)).toBe(`remove ${job.sandboxName}`);
  });
});

describe('motor simulado', () => {
  const schema = {
    type: 'object',
    properties: {
      tipo: { type: 'string', enum: ['feature', 'bug'] },
      puntos: { type: 'integer' },
    },
    required: ['tipo'],
  };
  const prompt = buildRunPrompt({
    rolePrompt: 'Clasificas pedidos. Ejemplo de salida:\n{\n  "no": "es el esquema"\n}\n',
    instruction: 'El botón no responde\n{\n  "type": "object"\n}\n',
    outputSchema: schema,
  });

  it('encuentra en el prompt el esquema de la salida que se pide', () => {
    expect(outputSchemaInPrompt(prompt)).toEqual(schema);
    expect(outputSchemaInPrompt(buildRunPrompt({ rolePrompt: 'Rol.', instruction: 'hola' }))).toBe(
      null,
    );
  });

  it('deja una salida de ejemplo que cumple el esquema, y el runner la recoge', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      cleanOnRemove: true,
      script: fakeEngineScript(0, sandboxRoot),
    });
    const job = makeJob({ structuredOutput: true, skills: [], prompt });
    await runJob(job, env(driver)).done;

    const finished = controlPlane.finished.get(job.runId);
    expect(finished?.status).toBe('succeeded');
    expect(JSON.parse(finished?.output ?? '')).toEqual({ tipo: 'feature', puntos: 0 });
    // Al eliminar el sandbox simulado no queda nada suyo en el disco.
    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it('si el pedido es el análisis de una corrida, deja un informe que cumple el esquema', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      cleanOnRemove: true,
      script: fakeEngineScript(0, sandboxRoot),
    });
    const instruction = buildFlowFeedbackInstruction({
      run: {
        id: '10000000-0000-4000-8000-000000000009',
        flowName: 'demo',
        flowVersion: 1,
        status: 'succeeded',
        instruction: 'Haz algo',
        branch: null,
        steps: [],
      },
      expected: 'una cosa',
      delivered: 'otra',
      artifacts: [],
    });
    const job = makeJob({
      skills: [],
      prompt: buildRunPrompt({ rolePrompt: 'Rol.', instruction }),
    });
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    const report = controlPlane.artifacts.find(
      (artifact) => artifact.name === FLOW_FEEDBACK_REPORT_ARTIFACT,
    );
    expect(flowFeedbackReportSchema.safeParse(JSON.parse(report?.text ?? '')).success).toBe(true);
  });

  it('con la opción de artefactos deja una imagen y un documento que lista lo que recibió', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      cleanOnRemove: true,
      script: fakeEngineScript(0, sandboxRoot, { artifacts: true }),
    });
    controlPlane.inputFiles.set('10000000-0000-4000-8000-000000000001', Buffer.from('png'));
    const job = makeJob({
      skills: [],
      inputFiles: [
        {
          artifactId: '10000000-0000-4000-8000-000000000001',
          step: 'capturar',
          name: 'inicio.png',
          sizeBytes: 3,
        },
      ],
    });
    await runJob(job, env(driver)).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toEqual([
      'simulado.md',
      'simulado.png',
    ]);
    expect(controlPlane.artifacts[0]?.text).toContain('- capturar/inicio.png');
    expect(await readdir(sandboxRoot)).toEqual([]);
  });

  it('sin carpeta de sandboxes se comporta como antes', async () => {
    const driver = new FakeSandboxDriver({ script: fakeEngineScript(0) });
    const job = makeJob({ skills: [], prompt });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded', costUsd: 0 });
  });
});

describe('bundle de JavaScript de un paso que escribe (fase 21)', () => {
  const BUNDLE_DIR = 'home/agent/bundle';
  const HEAD = `${'c0ffee'.repeat(6)}c0ff`;
  /** Un motor que, como pide el prompt, deja el bundle y una imagen antes de terminar. */
  const bundling: FakeExecScript = async (context) => {
    if (context.argv[0] === 'claude') {
      const dir = join(sandboxRoot, context.sandbox, BUNDLE_DIR);
      await mkdir(join(dir, 'assets', 'src'), { recursive: true });
      await writeFile(join(dir, 'main.jsbundle'), 'console.log("app");');
      await writeFile(join(dir, 'assets', 'src', 'logo@2x.png'), 'png');
    }
    return quickScript(context);
  };
  const bundleJob = (overrides: Partial<RunnerJob> = {}) =>
    writeJob({ bundle: true, skills: [], ...overrides });

  it('lo recoge antes del push, lo sube como artefacto después, con el commit del branch', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: bundling });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    let prepared: readonly string[] = [];
    const gitCalls: { argv: readonly string[]; cwd: string | undefined }[] = [];
    const exec = driver.exec.bind(driver);
    driver.exec = (name, argv, options) => {
      if (argv[0] === 'mkdir') prepared = argv;
      if (argv[0] === 'git' && argv[1] !== 'config') {
        gitCalls.push({ argv, cwd: options?.cwd });
      }
      return exec(name, argv, options);
    };
    const job = bundleJob();
    await runJob(job, { ...env(driver), repos }).done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'succeeded', costUsd: 0.25 });
    expect(prepared).toEqual(['mkdir', '-p', '/home/agent/artifacts', '/home/agent/bundle']);
    expect(gitCalls).toEqual([
      { argv: ['git', 'status', '--porcelain'], cwd: '/srv/repos/demo' },
      { argv: ['git', 'rev-parse', '--verify', 'HEAD'], cwd: '/srv/repos/demo' },
      {
        argv: ['git', 'rev-parse', '--verify', 'refs/heads/code-mill/abc12345'],
        cwd: '/srv/repos/demo',
      },
    ]);
    expect(driver.calls.slice(-3)).toEqual([
      `copyOut ${job.sandboxName} /home/agent/bundle`,
      `deliver ${job.sandboxName}`,
      `remove ${job.sandboxName}`,
    ]);
    const [artifact] = controlPlane.artifacts;
    expect(artifact?.name).toBe('bundle-js.tar');
    const opened = await unpackBundle(artifact?.content ?? Buffer.alloc(0), join(workDir, 'x'));
    expect(opened.manifest).toEqual({ commit: HEAD, branch: 'code-mill/abc12345' });
    expect([...opened.files.keys()].sort()).toEqual(['assets/src/logo@2x.png', 'main.jsbundle']);
    expect(JSON.stringify(controlPlane.events.get(job.runId))).toContain(
      'bundle de JavaScript: bundle-js.tar (2 archivos',
    );
  });

  it('sin bundle, el paso falla y no sube el branch', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: quickScript });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = bundleJob();
    await runJob(job, { ...env(driver), repos }).done;
    expect(controlPlane.finished.get(job.runId)).toMatchObject({
      status: 'failed',
      error: 'Bundle de JavaScript inválido (/home/agent/bundle): no está main.jsbundle',
    });
    expect(repos.delivered).toEqual([]);
    expect(controlPlane.artifacts).toEqual([]);
  });

  it('con cambios sin commit, el bundle no sería el del branch: falla sin subir', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: bundling,
      git: { status: ' M src/App.tsx\n?? nuevo.ts\n' },
    });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = bundleJob();
    await runJob(job, { ...env(driver), repos }).done;
    expect(controlPlane.finished.get(job.runId)?.error).toMatch(
      /quedaron cambios sin commit en el repo \(2 archivos\)/,
    );
    expect(repos.delivered).toEqual([]);
  });

  it('si el repo no está en el branch del requerimiento, falla sin subir', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: bundling,
      git: { branchHead: 'd'.repeat(40) },
    });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = bundleJob();
    await runJob(job, { ...env(driver), repos }).done;
    expect(controlPlane.finished.get(job.runId)?.error).toMatch(
      /no está en el branch code-mill\/abc12345/,
    );
    expect(repos.delivered).toEqual([]);
  });

  it('un enlace en la carpeta del bundle no se lee', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: async (context) => {
        if (context.argv[0] === 'claude') {
          const dir = join(sandboxRoot, context.sandbox, BUNDLE_DIR);
          await mkdir(dir, { recursive: true });
          await symlink('/etc/hosts', join(dir, 'main.jsbundle'));
        }
        return quickScript(context);
      },
    });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = bundleJob();
    await runJob(job, { ...env(driver), repos }).done;
    expect(controlPlane.finished.get(job.runId)?.error).toMatch(/no es un archivo normal/);
    expect(repos.delivered).toEqual([]);
  });

  it('un artefacto del agente con el nombre del bundle se omite', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: async (context) => {
        if (context.argv[0] === 'claude') {
          const dir = join(sandboxRoot, context.sandbox, 'home/agent/artifacts');
          await mkdir(dir, { recursive: true });
          await writeFile(join(dir, 'bundle-js.tar'), 'falso');
        }
        return quickScript(context);
      },
    });
    const job = makeJob({ skills: [] });
    await runJob(job, env(driver)).done;
    expect(controlPlane.artifacts).toEqual([]);
    expect(JSON.stringify(controlPlane.events.get(job.runId))).toContain('nombre reservado');
  });

  it('un paso que solo lee no genera bundle aunque lo pida', async () => {
    const driver = new FakeSandboxDriver({ rootDir: sandboxRoot, script: bundling });
    const job = makeJob({ bundle: true, skills: [] });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(driver.calls).not.toContain(`copyOut ${job.sandboxName} /home/agent/bundle`);
  });

  it('el motor simulado deja un bundle cuando el prompt lo pide', async () => {
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: fakeEngineScript(0, sandboxRoot),
    });
    const repos = new FakeRepos(driver, () => Promise.resolve(PUSHED));
    const job = bundleJob({
      prompt: buildRunPrompt({ rolePrompt: 'Rol', instruction: 'x', bundle: true }),
    });
    await runJob(job, { ...env(driver), repos }).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toEqual(['bundle-js.tar']);
    // Con el driver falso, el commit del bundle es el que da el host falso de grabación: así un
    // flujo de desarrollo simulado graba su branch sin que el runner lo rechace.
    const opened = await unpackBundle(
      controlPlane.artifacts[0]?.content ?? Buffer.alloc(0),
      join(workDir, 'simulado'),
    );
    expect(opened.manifest.commit).toBe(FAKE_BRANCH_COMMIT);
  });
});

describe('carpeta de evidencias (evidencias del host)', () => {
  const logs = (runId: string) =>
    (controlPlane.events.get(runId) ?? []).map((event) => JSON.stringify(event.payload));

  it('un paso que la pide recibe solo la carpeta de su proyecto, de solo lectura', async () => {
    const root = join(workDir, 'evidencias');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({ evidence: true });
    await runJob(job, { ...env(driver), evidenceDir: root }).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    const real = await realpath(root);
    expect(driver.created[0]?.readOnlyMounts).toEqual([
      { hostPath: join(real, 'demo'), sandboxPath: '/home/agent/evidencias' },
    ]);
    // La subcarpeta del proyecto se creó vacía; la raíz nunca se monta.
    expect(await readdir(root)).toEqual(['demo']);
    expect(logs(job.runId).join('\n')).toContain(
      'evidencias: /home/agent/evidencias (solo lectura',
    );
  });

  it('sin pedirla no se monta nada, aunque el runner tenga la carpeta', async () => {
    const root = join(workDir, 'evidencias');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob();
    await runJob(job, { ...env(driver), evidenceDir: root }).done;
    expect(driver.created[0]?.readOnlyMounts).toBeUndefined();
    expect(await readdir(root)).toEqual([]);
  });

  it('si el runner no tiene carpeta, el paso sigue con una vacía y un aviso', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const mkdirs: (readonly string[])[] = [];
    const exec = driver.exec.bind(driver);
    driver.exec = (name, argv, options) => {
      if (argv[0] === 'mkdir') mkdirs.push(argv);
      return exec(name, argv, options);
    };
    const job = makeJob({ evidence: true });
    await runJob(job, env(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(driver.created[0]?.readOnlyMounts).toBeUndefined();
    expect(mkdirs.some((argv) => argv.includes('/home/agent/evidencias'))).toBe(true);
    expect(logs(job.runId).join('\n')).toMatch(/no tiene RUNNER_EVIDENCE_DIR.*queda vacía/);
  });

  it('si la carpeta del proyecto es un enlace, no la monta', async () => {
    const root = join(workDir, 'evidencias');
    await mkdir(root);
    await mkdir(join(workDir, 'fuera'));
    await symlink(join(workDir, 'fuera'), join(root, 'demo'));
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({ evidence: true });
    await runJob(job, { ...env(driver), evidenceDir: root }).done;
    expect(driver.created[0]?.readOnlyMounts).toBeUndefined();
    expect(logs(job.runId).join('\n')).toMatch(/enlace simbólico.*queda vacía/);
  });
});

describe('carpeta de referencia (los demás repos del proyecto)', () => {
  const logs = (runId: string) =>
    (controlPlane.events.get(runId) ?? []).map((event) => JSON.stringify(event.payload));
  const backend = {
    name: 'backend',
    repoUrl: 'git@github.com:example/backend.git',
    branch: 'develop',
    gitAccount: 'banco',
  };
  const docs = {
    name: 'docs',
    repoUrl: 'https://github.com/example/docs.git',
    branch: 'main',
    gitAccount: null,
  };

  /** Anota qué repos se le pide traer y deja una carpeta por cada uno, como haría el espejo. */
  class ReferenceRepos extends NoRepo {
    synced: { project: unknown; target: string; tmpDir: string }[] = [];
    failing = new Set<string>();
    override async syncReference(
      project: CheckoutProject,
      target: string,
      tmpDir = '',
    ): Promise<{ commit: string; changed: boolean }> {
      this.synced.push({ project, target, tmpDir });
      if (this.failing.has(project.repoUrl)) throw new Error('git fetch falló (código 128)');
      await mkdir(target, { recursive: true });
      return { commit: 'a'.repeat(40), changed: true };
    }
  }

  it('trae cada repo a la carpeta del proyecto y monta solo esa carpeta, de solo lectura', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new ReferenceRepos('/srv/repos');
    const job = makeJob({ referenceRepos: [backend, docs] });
    await runJob(job, { ...env(driver), repos, referenceDir: root }).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    const real = await realpath(root);
    expect(driver.created[0]?.readOnlyMounts).toEqual([
      { hostPath: join(real, 'demo'), sandboxPath: '/home/agent/referencia' },
    ]);
    // Cada repo va con sus datos (URL, branch y nombre de la cuenta) a su carpeta; lo temporal,
    // fuera de la carpeta que se monta.
    expect(repos.synced).toEqual([
      {
        project: {
          name: 'demo',
          repoUrl: backend.repoUrl,
          defaultBranch: 'develop',
          forbiddenBranches: [],
          gitAccount: 'banco',
        },
        target: join(real, 'demo', 'backend'),
        tmpDir: join(real, '.tmp'),
      },
      {
        project: {
          name: 'demo',
          repoUrl: docs.repoUrl,
          defaultBranch: 'main',
          forbiddenBranches: [],
          gitAccount: null,
        },
        target: join(real, 'demo', 'docs'),
        tmpDir: join(real, '.tmp'),
      },
    ]);
    expect((await readdir(join(root, 'demo'))).sort()).toEqual(['backend', 'docs']);
    const text = logs(job.runId).join('\n');
    expect(text).toContain('referencia: backend en aaaaaaaaaa (actualizado)');
    expect(text).toContain('referencia: /home/agent/referencia (solo lectura');
    // Ni la raíz del host ni la llave de nadie salen en un evento.
    expect(text).not.toContain(real);
  });

  it('con evidencias y referencia a la vez, son dos montajes de solo lectura', async () => {
    const reference = join(workDir, 'referencia');
    const evidence = join(workDir, 'evidencias');
    await mkdir(reference);
    await mkdir(evidence);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({ evidence: true, referenceRepos: [docs] });
    await runJob(job, {
      ...env(driver),
      repos: new ReferenceRepos('/srv/repos'),
      evidenceDir: evidence,
      referenceDir: reference,
    }).done;
    expect(driver.created[0]?.readOnlyMounts).toEqual([
      { hostPath: join(await realpath(evidence), 'demo'), sandboxPath: '/home/agent/evidencias' },
      { hostPath: join(await realpath(reference), 'demo'), sandboxPath: '/home/agent/referencia' },
    ]);
  });

  it('un proyecto con un solo repo no monta nada ni crea carpetas, aunque el runner tenga la raíz', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new ReferenceRepos('/srv/repos');
    const job = makeJob();
    await runJob(job, { ...env(driver), repos, referenceDir: root }).done;
    expect(driver.created[0]?.readOnlyMounts).toBeUndefined();
    expect(repos.synced).toEqual([]);
    expect(await readdir(root)).toEqual([]);
  });

  it('un repo que no se puede traer es un aviso: la ejecución sigue, con los demás', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new ReferenceRepos('/srv/repos');
    repos.failing.add(backend.repoUrl);
    const job = makeJob({ referenceRepos: [backend, docs] });
    await runJob(job, { ...env(driver), repos, referenceDir: root }).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(await readdir(join(root, 'demo'))).toEqual(['docs']);
    expect(driver.created[0]?.readOnlyMounts).toHaveLength(1);
    expect(logs(job.runId).join('\n')).toMatch(
      /no se pudo traer un repo de referencia.*código 128/,
    );
  });

  it('lo que el plano de control dice de un repo se valida otra vez: uno inválido no llega a git', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new ReferenceRepos('/srv/repos');
    const job = makeJob({
      referenceRepos: [
        { ...docs, name: '../fuera' },
        { ...docs, name: 'opcion', repoUrl: '--upload-pack=touch /tmp/x' },
        { ...docs, name: 'rama', branch: '--force' },
        { ...docs, name: 'cuenta', gitAccount: '--global' },
        // Una cuenta de git solo vale con URL ssh.
        { ...docs, name: 'https', gitAccount: 'banco' },
        docs,
      ],
    });
    await runJob(job, { ...env(driver), repos, referenceDir: root }).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(repos.synced.map((item) => item.target)).toEqual([
      join(await realpath(root), 'demo', 'docs'),
    ]);
    expect(await readdir(join(root, 'demo'))).toEqual(['docs']);
    expect(await readdir(workDir)).not.toContain('fuera');
    expect(logs(job.runId).filter((text) => text.includes('no se pudo traer'))).toHaveLength(5);
  });

  it('quita de la carpeta lo que ya no es un repo del proyecto, y conserva el repo propio', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(join(root, 'demo', 'retirado'), { recursive: true });
    // El repo propio de esta ejecución: otra ejecución del proyecto lo tiene como referencia.
    await mkdir(join(root, 'demo', 'principal'));
    await writeFile(join(root, 'demo', 'suelto.txt'), 'x');
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = makeJob({ referenceRepos: [docs] });
    await runJob(job, {
      ...env(driver),
      repos: new ReferenceRepos('/srv/repos'),
      referenceDir: root,
    }).done;
    expect((await readdir(join(root, 'demo'))).sort()).toEqual(['docs', 'principal']);
  });

  it('cancelar mientras trae un repo de referencia corta la espera y no crea ningún sandbox', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(root);
    const driver = new FakeSandboxDriver({ script: quickScript });
    let started: () => void = () => undefined;
    const syncing = new Promise<void>((resolve) => {
      started = resolve;
    });
    /** Un `git fetch` que no vuelve hasta que la ejecución se detiene. */
    class SlowRepos extends ReferenceRepos {
      override syncReference(
        _project: CheckoutProject,
        _target: string,
        _tmpDir?: string,
        signal?: AbortSignal,
      ): Promise<{ commit: string; changed: boolean }> {
        started();
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new Error('git fetch se detuvo'));
          });
        });
      }
    }
    const job = makeJob({ referenceRepos: [backend, docs] });
    const running = runJob(job, {
      ...env(driver),
      repos: new SlowRepos('/srv/repos'),
      referenceDir: root,
    });
    await syncing;
    running.stop('cancel');
    await running.done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(driver.created).toEqual([]);
    expect(await driver.list()).toEqual([]);
  });

  it('si el runner no tiene carpeta, la ejecución sigue con una vacía y un aviso', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const mkdirs: (readonly string[])[] = [];
    const exec = driver.exec.bind(driver);
    driver.exec = (name, argv, options) => {
      if (argv[0] === 'mkdir') mkdirs.push(argv);
      return exec(name, argv, options);
    };
    const repos = new ReferenceRepos('/srv/repos');
    const job = makeJob({ referenceRepos: [docs] });
    await runJob(job, { ...env(driver), repos }).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(driver.created[0]?.readOnlyMounts).toBeUndefined();
    expect(repos.synced).toEqual([]);
    expect(mkdirs.some((argv) => argv.includes('/home/agent/referencia'))).toBe(true);
    expect(logs(job.runId).join('\n')).toMatch(/no tiene RUNNER_REFERENCE_DIR.*queda vacía/);
  });

  it('si la carpeta del proyecto es un enlace, no la monta ni trae nada', async () => {
    const root = join(workDir, 'referencia');
    await mkdir(root);
    await mkdir(join(workDir, 'fuera'));
    await symlink(join(workDir, 'fuera'), join(root, 'demo'));
    const driver = new FakeSandboxDriver({ script: quickScript });
    const repos = new ReferenceRepos('/srv/repos');
    const job = makeJob({ referenceRepos: [docs] });
    await runJob(job, { ...env(driver), repos, referenceDir: root }).done;
    expect(driver.created[0]?.readOnlyMounts).toBeUndefined();
    expect(repos.synced).toEqual([]);
    expect(await readdir(join(workDir, 'fuera'))).toEqual([]);
    expect(logs(job.runId).join('\n')).toMatch(/enlace simbólico.*queda vacía/);
  });
});

describe('perfil de IA del proyecto (multi-proyecto M4)', () => {
  /** Valores inventados: no son credenciales de nadie. */
  const ANTHROPIC_VALUE = 'cred-inventada-anthropic-0001';
  const OPENAI_VALUE = 'cred-inventada-openai-0002';
  let profilesDir: string;
  let anthropicFile: string;
  let openaiFile: string;
  let engineProfiles: EngineProfiles;

  beforeEach(async () => {
    profilesDir = await mkdtemp(join(tmpdir(), 'code-mill-perfiles-'));
    anthropicFile = join(profilesDir, 'banco.anthropic');
    openaiFile = join(profilesDir, 'banco.openai');
    await writeFile(anthropicFile, `${ANTHROPIC_VALUE}\n`, { mode: 0o600 });
    await writeFile(openaiFile, `${OPENAI_VALUE}\n`, { mode: 0o600 });
    engineProfiles = new Map<string, EngineProfile>([
      ['banco', { anthropic: { file: anthropicFile }, openai: { file: openaiFile } }],
      ['solo-codex', { openai: { command: ['/bin/cat', openaiFile] } }],
    ]);
  });
  afterEach(async () => {
    await rm(profilesDir, { recursive: true, force: true });
  });

  const profileJob = (engineProfile: string | null, overrides: Partial<RunnerJob> = {}) =>
    makeJob({ project: { ...makeJob().project, engineProfile }, ...overrides });
  const profileEnv = (driver: FakeSandboxDriver) => ({ ...env(driver), engineProfiles });
  /** Nada de lo que sale del runner lleva el valor: ni el driver, ni los eventos, ni el cierre. */
  const expectNoLeak = (driver: FakeSandboxDriver, job: RunnerJob, logs: string[] = []) => {
    for (const value of [ANTHROPIC_VALUE, OPENAI_VALUE]) {
      expect(driver.calls.join('\n')).not.toContain(value);
      expect(JSON.stringify(driver.created)).not.toContain(value);
      expect(JSON.stringify(controlPlane.events.get(job.runId) ?? [])).not.toContain(value);
      expect(JSON.stringify(controlPlane.finished.get(job.runId) ?? {})).not.toContain(value);
      expect(JSON.stringify(controlPlane.artifacts)).not.toContain(value);
      expect(logs.join('\n')).not.toContain(value);
    }
  };

  it('registra la credencial del motor solo para su sandbox, antes del motor, y la borra antes de informar', async () => {
    let seenArgv: readonly string[] = [];
    let seenEnv: Readonly<Record<string, string>> = {};
    let registeredDuringEngine: unknown;
    const driver = new FakeSandboxDriver({
      rootDir: sandboxRoot,
      script: (context) => {
        seenArgv = context.argv;
        seenEnv = context.env;
        registeredDuringEngine = driver.engineCredentials.get(context.sandbox);
        return quickScript(context);
      },
    });
    let scopesAtFinish = -1;
    const finish = controlPlane.finish.bind(controlPlane);
    controlPlane.finish = async (...args) => {
      scopesAtFinish = (await driver.secretScopes()).length;
      return finish(...args);
    };
    const logs: string[] = [];
    const job = profileJob('banco');
    await runJob(job, { ...profileEnv(driver), log: (line) => logs.push(line) }).done;

    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    // El valor llegó al proxy (driver), sin el salto de línea del archivo, y solo el de Claude.
    expect(registeredDuringEngine).toEqual([{ service: 'anthropic', value: ANTHROPIC_VALUE }]);
    const created = driver.calls.indexOf(`create ${job.sandboxName}`);
    const registered = driver.calls.indexOf(`setEngineCredential ${job.sandboxName} anthropic`);
    const engine = driver.calls.indexOf(`exec ${job.sandboxName} claude`);
    expect(created).toBeGreaterThanOrEqual(0);
    expect(registered).toBeGreaterThan(created);
    expect(engine).toBeGreaterThan(registered);
    // Ni en los argumentos ni en el entorno del motor, ni en nada que se informe.
    expect(seenArgv.join(' ')).not.toContain(ANTHROPIC_VALUE);
    expect(JSON.stringify(seenEnv)).not.toContain(ANTHROPIC_VALUE);
    expectNoLeak(driver, job, logs);
    const events = JSON.stringify(controlPlane.events.get(job.runId) ?? []);
    expect(events).toContain('perfil de IA: banco (anthropic)');
    // Borrada después de eliminar el sandbox y antes de informar el final.
    expect(scopesAtFinish).toBe(0);
    expect(driver.calls.indexOf(`clearSecrets ${job.sandboxName}`)).toBeGreaterThan(
      driver.calls.indexOf(`remove ${job.sandboxName}`),
    );
    expect(await driver.secretScopes()).toEqual([]);
  });

  it('con Codex registra la de openai, también desde una fuente de programa', async () => {
    const driver = new FakeSandboxDriver({ script: () => Promise.resolve(0) });
    let registered: unknown;
    const set = driver.setEngineCredential.bind(driver);
    driver.setEngineCredential = (name, credential) => {
      registered = credential;
      return set(name, credential);
    };
    const job = profileJob('solo-codex', { engine: 'codex' });
    await runJob(job, profileEnv(driver)).done;
    expect(registered).toEqual({ service: 'openai', value: OPENAI_VALUE });
    expect(driver.calls).toContain(`setEngineCredential ${job.sandboxName} openai`);
    expectNoLeak(driver, job);
    expect(await driver.secretScopes()).toEqual([]);
  });

  it('dos proyectos con perfiles distintos: cada sandbox recibe solo la suya', async () => {
    const otherFile = join(profilesDir, 'personal.anthropic');
    await writeFile(otherFile, 'cred-inventada-personal-0003', { mode: 0o600 });
    engineProfiles = new Map([...engineProfiles, ['personal', { anthropic: { file: otherFile } }]]);
    const seen = new Map<string, unknown>();
    const driver = new FakeSandboxDriver({
      script: async (context) => {
        await context.sleep(20);
        seen.set(context.sandbox, driver.engineCredentials.get(context.sandbox));
        return quickScript(context);
      },
    });
    const first = profileJob('banco');
    const second = profileJob('personal');
    await Promise.all([
      runJob(first, profileEnv(driver)).done,
      runJob(second, profileEnv(driver)).done,
    ]);
    expect(seen.get(first.sandboxName)).toEqual([{ service: 'anthropic', value: ANTHROPIC_VALUE }]);
    expect(seen.get(second.sandboxName)).toEqual([
      { service: 'anthropic', value: 'cred-inventada-personal-0003' },
    ]);
    expect(await driver.secretScopes()).toEqual([]);
  });

  it('sin perfil en el proyecto no registra ni borra nada: el login global de siempre', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = profileJob(null);
    await runJob(job, profileEnv(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
    expect(driver.calls.some((call) => /Secret|Credential/.test(call))).toBe(false);
    expect(JSON.stringify(controlPlane.events.get(job.runId))).not.toContain('perfil de IA');
  });

  it('un perfil que el runner no tiene: falla antes de crear el sandbox y nombra el perfil', async () => {
    for (const profiles of [engineProfiles, undefined]) {
      const driver = new FakeSandboxDriver({ script: quickScript });
      const job = profileJob('otro-banco');
      await runJob(job, { ...env(driver), engineProfiles: profiles }).done;
      const finished = controlPlane.finished.get(job.runId);
      expect(finished?.status).toBe('failed');
      expect(finished?.error).toMatch(
        /no tiene el perfil de IA «otro-banco».*RUNNER_ENGINE_PROFILES/,
      );
      expect(driver.calls.filter((call) => /^(create|exec|setEngine)/.test(call))).toEqual([]);
      expect(driver.created).toEqual([]);
      expect(await driver.secretScopes()).toEqual([]);
      expectNoLeak(driver, job);
    }
  });

  it('un nombre de perfil que no cumple la regla no se busca ni se repite', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    const job = profileJob('--force');
    await runJob(job, profileEnv(driver)).done;
    const finished = controlPlane.finished.get(job.runId);
    expect(finished).toEqual({
      status: 'failed',
      error: 'El proyecto trae un nombre de perfil de IA inválido',
    });
    expect(driver.created).toEqual([]);
  });

  it('si la fuente no se puede leer, falla sin crear el sandbox y sin el valor en el error', async () => {
    await chmod(anthropicFile, 0o644);
    const driver = new FakeSandboxDriver({ script: quickScript });
    const logs: string[] = [];
    const job = profileJob('banco');
    await runJob(job, { ...profileEnv(driver), log: (line) => logs.push(line) }).done;
    const finished = controlPlane.finished.get(job.runId);
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/credencial del perfil de IA «banco» \(anthropic\).*0600/);
    expect(driver.created).toEqual([]);
    expectNoLeak(driver, job, logs);
  });

  it.each([
    ['claude', 'solo-codex', 'anthropic'],
    ['codex', 'solo-anthropic', 'openai'],
  ] as const)(
    'un perfil sin fuente para el motor (%s) falla sin crear el sandbox ni caer al login global',
    async (engine, profile, service) => {
      engineProfiles = new Map([
        ...engineProfiles,
        ['solo-anthropic', { anthropic: { file: anthropicFile } }],
      ]);
      const driver = new FakeSandboxDriver({ script: quickScript });
      const job = profileJob(profile, { engine });
      await runJob(job, profileEnv(driver)).done;
      const finished = controlPlane.finished.get(job.runId);
      expect(finished?.status).toBe('failed');
      expect(finished?.error).toContain(`«${profile}»`);
      expect(finished?.error).toContain(service);
      expect(driver.calls.filter((call) => /^(create|exec|setEngine)/.test(call))).toEqual([]);
      expect(driver.created).toEqual([]);
      expect(await driver.secretScopes()).toEqual([]);
      expect(JSON.stringify(controlPlane.events.get(job.runId) ?? [])).not.toContain(
        'login global',
      );
      expectNoLeak(driver, job);
    },
  );

  it('si el motor falla o se cancela a mitad, no queda la credencial', async () => {
    const failing = new FakeSandboxDriver({ script: () => Promise.resolve(1) });
    const failed = profileJob('banco');
    await runJob(failed, profileEnv(failing)).done;
    expect(controlPlane.finished.get(failed.runId)?.status).toBe('failed');
    expect(await failing.secretScopes()).toEqual([]);
    expectNoLeak(failing, failed);

    const slow = new FakeSandboxDriver({ script: slowScript });
    const cancelled = profileJob('banco');
    const running = runJob(cancelled, profileEnv(slow));
    await until(() =>
      slow.calls.some((call) => call.startsWith(`exec ${cancelled.sandboxName} claude`)),
    );
    expect(await slow.secretScopes()).toEqual([cancelled.sandboxName]);
    running.stop('cancel');
    await running.done;
    expect(controlPlane.finished.get(cancelled.runId)).toEqual({ status: 'cancelled' });
    expect(await slow.secretScopes()).toEqual([]);
    expect(await slow.list()).toEqual([]);
    expectNoLeak(slow, cancelled);
  });

  it('cancelar mientras el sandbox se prepara: no arranca el motor y no queda la credencial', async () => {
    // Se cancela mientras `create` sigue en marcha: la credencial ya se leyó y no se registra.
    const creating = new FakeSandboxDriver({ script: quickScript, createDelayMs: 60 });
    const early = profileJob('banco');
    const first = runJob(early, profileEnv(creating));
    await until(() => creating.calls.includes(`create ${early.sandboxName}`));
    first.stop('cancel');
    await first.done;
    expect(controlPlane.finished.get(early.runId)).toEqual({ status: 'cancelled' });
    expect(creating.calls.some((call) => call.startsWith('setEngineCredential'))).toBe(false);
    expect(creating.calls.some((call) => call.startsWith(`exec ${early.sandboxName} claude`))).toBe(
      false,
    );
    expect(await creating.secretScopes()).toEqual([]);
    expect(await creating.list()).toEqual([]);

    // Se cancela justo mientras se registra: la limpieza del final se la lleva igual.
    const registering = new FakeSandboxDriver({ script: quickScript });
    const set = registering.setEngineCredential.bind(registering);
    let release: () => void = () => undefined;
    let entered = false;
    registering.setEngineCredential = async (name, credential) => {
      entered = true;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return set(name, credential);
    };
    const late = profileJob('banco');
    const second = runJob(late, profileEnv(registering));
    await until(() => entered);
    second.stop('cancel');
    // El borrado que dispara la cancelación corre antes de que el registro termine.
    await until(() => registering.calls.includes(`clearSecrets ${late.sandboxName}`));
    release();
    await second.done;
    expect(controlPlane.finished.get(late.runId)).toEqual({ status: 'cancelled' });
    expect(
      registering.calls.some((call) => call.startsWith(`exec ${late.sandboxName} claude`)),
    ).toBe(false);
    expect(await registering.secretScopes()).toEqual([]);
    expect(await registering.list()).toEqual([]);
    expectNoLeak(registering, late);
  });

  it('un sandbox que no llegó a existir: la credencial registrada se borra igual', async () => {
    // El peor caso que midió la M0: `sbx secret set --sandbox` vale para un sandbox inexistente
    // y `sbx rm` no borra ese secreto. Aquí el sandbox desaparece antes de registrar.
    const driver = new FakeSandboxDriver({ script: quickScript });
    const create = driver.create.bind(driver);
    driver.create = async (spec) => {
      await create(spec);
      await driver.remove(spec.name);
    };
    driver.copyIn = () => Promise.reject(new Error("sbx cp falló: sandbox 'cm-x' not found"));
    const job = profileJob('banco');
    let scopesAtFinish: string[] = ['sin mirar'];
    const finish = controlPlane.finish.bind(controlPlane);
    controlPlane.finish = async (...args) => {
      scopesAtFinish = await driver.secretScopes();
      return finish(...args);
    };
    await runJob(job, profileEnv(driver)).done;
    expect(controlPlane.finished.get(job.runId)?.status).toBe('failed');
    // Se registró para un sandbox que ya no existía…
    expect(driver.calls).toContain(`setEngineCredential ${job.sandboxName} anthropic`);
    // …y aun así no quedó nada al informar el final.
    expect(scopesAtFinish).toEqual([]);
    expect(await driver.secretScopes()).toEqual([]);
    expectNoLeak(driver, job);
  });

  it('si el registro falla, la ejecución falla sin arrancar el motor y sin el valor en el error', async () => {
    const driver = new FakeSandboxDriver({ script: quickScript });
    driver.setEngineCredential = () =>
      Promise.reject(new Error('sbx secret set falló (código 1) para anthropic'));
    const job = profileJob('banco');
    await runJob(job, profileEnv(driver)).done;
    const finished = controlPlane.finished.get(job.runId);
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toContain('sbx secret set falló');
    expect(driver.calls.some((call) => call.startsWith(`exec ${job.sandboxName} claude`))).toBe(
      false,
    );
    expect(driver.calls).toContain(`clearSecrets ${job.sandboxName}`);
    expect(await driver.list()).toEqual([]);
    expectNoLeak(driver, job);
  });

  describe('cuando el motor rechaza la credencial (401)', () => {
    const rejected: FakeExecScript = ({ stdout }) => {
      stdout(
        `${JSON.stringify({ type: 'result', subtype: 'success', is_error: true, num_turns: 0, result: 'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key sk-ant****"}}', total_cost_usd: 0, usage: {} })}\n`,
      );
      return Promise.resolve(1);
    };

    it('con perfil, el error nombra el perfil y el servicio y no repite el texto del motor', async () => {
      const driver = new FakeSandboxDriver({ script: rejected });
      const job = profileJob('banco');
      await runJob(job, profileEnv(driver)).done;
      const finished = controlPlane.finished.get(job.runId);
      expect(finished?.status).toBe('failed');
      expect(finished?.error).toMatch(
        /rechazó la credencial del perfil de IA «banco» \(anthropic\)/,
      );
      expect(finished?.error).toContain('RUNNER_ENGINE_PROFILES');
      expect(finished?.error).not.toContain('sk-ant');
      expectNoLeak(driver, job);
      expect(await driver.secretScopes()).toEqual([]);
    });

    it('también si el motor solo lo dice por la salida de error', async () => {
      const driver = new FakeSandboxDriver({
        script: ({ stderr }) => {
          stderr('unexpected status 401 Unauthorized\n');
          return Promise.resolve(1);
        },
      });
      const job = profileJob('banco', { engine: 'codex' });
      await runJob(job, profileEnv(driver)).done;
      expect(controlPlane.finished.get(job.runId)?.error).toMatch(
        /perfil de IA «banco» \(openai\)/,
      );
    });

    it('sin perfil, o con otro fallo, el error es el del motor', async () => {
      const driver = new FakeSandboxDriver({ script: rejected });
      const global = profileJob(null);
      await runJob(global, profileEnv(driver)).done;
      expect(controlPlane.finished.get(global.runId)?.error).not.toContain('perfil de IA');

      const other = new FakeSandboxDriver({ script: () => Promise.resolve(1) });
      const job = profileJob('banco');
      await runJob(job, profileEnv(other)).done;
      expect(controlPlane.finished.get(job.runId)?.error).not.toContain('perfil de IA');
    });
  });

  describe('el runner', () => {
    const makeRunner = (driver: FakeSandboxDriver, profiles?: EngineProfiles) =>
      new Runner({
        controlPlane,
        driver,
        driverName: 'fake',
        capacity: 2,
        workDir,
        repos: new NoRepo('/srv/repos'),
        sandbox: { memory: '4g', cpus: 2 },
        pollMs: 10,
        heartbeatMs: 15,
        ...(profiles === undefined ? {} : { engineProfiles: profiles }),
      });

    it('declara en cada reclamo los nombres de sus perfiles, nunca las fuentes', async () => {
      const driver = new FakeSandboxDriver({ script: quickScript });
      const job = profileJob('banco');
      controlPlane.queue.push(job);
      const runner = makeRunner(driver, engineProfiles);
      await runner.start();
      await until(() => controlPlane.finished.has(job.runId));
      await runner.stop();
      expect(controlPlane.claimedProfiles[0]).toEqual(['banco', 'solo-codex']);
      expect(JSON.stringify(controlPlane.claimedProfiles)).not.toContain(profilesDir);
      expect(controlPlane.finished.get(job.runId)?.status).toBe('succeeded');
      expect(await driver.secretScopes()).toEqual([]);
    });

    it('sin archivo de perfiles declara una lista vacía', async () => {
      const runner = makeRunner(new FakeSandboxDriver());
      await runner.start();
      await until(() => controlPlane.claimedProfiles.length > 0);
      await runner.stop();
      expect(controlPlane.claimedProfiles[0]).toEqual([]);
    });

    it('al arrancar borra las credenciales de perfil que dejó un runner muerto, solo las suyas', async () => {
      const driver = new FakeSandboxDriver();
      const credential = { service: 'anthropic' as const, value: ANTHROPIC_VALUE };
      driver.addOrphan('cm-viejo-1');
      driver.engineCredentials.set('cm-viejo-1', [credential]);
      driver.engineCredentials.set('cm-nunca-creado', [credential]);
      driver.engineCredentials.set('otro-proyecto', [credential]);
      const runner = makeRunner(driver, engineProfiles);
      await runner.start();
      expect(await driver.secretScopes()).toEqual(['otro-proyecto']);
      await runner.stop();
    });
  });
});
