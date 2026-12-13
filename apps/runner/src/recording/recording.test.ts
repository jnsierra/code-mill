import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RunnerRecordingJob } from '@code-mill/core';
import { FakeSandboxDriver, spawnProcess } from '@code-mill/sandbox';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NoRepo } from '../repo-mirror.js';
import { Runner } from '../runner.js';
import { FakeControlPlane } from '../testing.js';
import { FAKE_DEVICE, FAKE_REPO_FILES, FakeRecordingHost, fakeRecipe } from './fake.js';
import { FingerprintStore, nativeFingerprint } from './fingerprint.js';
import { HostRecordingHost } from './host.js';
import { parseRecordingRecipes } from './recipe.js';
import {
  cleanupRecordingLeftovers,
  recordingBaseEnv,
  runRecording,
  type RecordingEnvironment,
} from './recording.js';
import { InvalidTestError, resolveTestFile } from './test-file.js';

let root: string;
let credentials: string;
let counter = 0;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'code-mill-grabacion-'));
  credentials = join(root, 'credenciales.env');
  // Valores de mentira: lo que se comprueba es que no salgan en los eventos.
  await writeFile(
    credentials,
    'E2E_USER=persona.prueba@example.com\nE2E_PASSWORD="clave-de-mentira-123"\nCORTO=ab\n',
  );
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeJob(overrides: Partial<RunnerRecordingJob> = {}): RunnerRecordingJob {
  counter += 1;
  return {
    kind: 'recording',
    runId: `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`,
    attempt: 1,
    project: {
      name: 'demo',
      repoName: 'principal',
      repoUrl: 'https://github.com/example/demo.git',
      gitAccount: null,
      defaultBranch: 'main',
      forbiddenBranches: [],
    },
    test: 'inicio.yaml',
    source: 'base',
    workBranch: null,
    bundle: null,
    nativeBuild: null,
    maxDurationSeconds: 2700,
    ...overrides,
  };
}

function setup(host = new FakeRecordingHost(), extra: Partial<RecordingEnvironment> = {}) {
  const controlPlane = new FakeControlPlane();
  const env: RecordingEnvironment = {
    controlPlane,
    host,
    recipes: { demo: fakeRecipe(credentials) },
    rootDir: join(root, 'grabaciones'),
    baseEnv: recordingBaseEnv({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/prueba',
      RUNNER_TOKEN: 'cmr_no-debe-pasar',
      CODE_MILL_URL: 'http://127.0.0.1:3100',
      AWS_SECRET_ACCESS_KEY: 'tampoco',
    }),
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
    log: () => undefined,
    ...extra,
  };
  const record = async (job = makeJob()) => {
    const running = runRecording(job, env);
    await running.done;
    return { job, finished: controlPlane.finished.get(job.runId) };
  };
  const texts = (runId: string) =>
    (controlPlane.events.get(runId) ?? []).map((event) => JSON.stringify(event.payload));
  return { controlPlane, host, env, record, texts };
}

describe('grabación: camino feliz', () => {
  it('la primera vez compila; graba la prueba y sube su video y pantallazos, sin el del ingreso', async () => {
    const { controlPlane, host, env, record, texts } = setup(
      new FakeRecordingHost({ testOutput: ['== ingreso', '    OK', 'RESULTADO: OK'] }),
    );
    const { job, finished } = await record();

    expect(finished).toEqual({
      status: 'succeeded',
      recording: { video: true, nativeChanges: [], truncated: false },
    });
    expect(host.steps()).toEqual([
      'xcrun simctl',
      'xcrun simctl',
      'yarn install',
      'yarn start',
      'yarn app:run',
      'correr.sh --app-id',
      'xcrun simctl',
      'ffprobe -v',
      'ffmpeg -nostdin',
      'xcrun simctl',
    ]);
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toEqual([
      'grabacion.mp4',
      'pantalla-01.png',
      'pantalla-02.png',
      'pantalla-03.png',
    ]);
    // El video del ingreso nunca sale.
    expect(controlPlane.artifacts.some((artifact) => artifact.text.includes('ingreso'))).toBe(
      false,
    );

    // La prueba recibe su ruta absoluta dentro de la carpeta de pruebas del clon.
    const workDir = join(env.rootDir, 'work', job.runId);
    const test = host.calls.find((call) => call.argv[0]?.endsWith('/correr.sh'));
    expect(test?.argv).toEqual([
      join(workDir, 'repo', 'app', 'e2e', 'correr.sh'),
      '--app-id',
      'com.example.app.dev',
      '--device',
      FAKE_DEVICE,
      join(workDir, 'repo', 'app', 'e2e', 'inicio.yaml'),
    ]);
    expect(test?.cwd).toBe(join(workDir, 'repo', 'app'));

    // Todos los procesos con un entorno mínimo: sin el token ni nada más del runner.
    for (const call of host.calls) {
      expect(Object.keys(call.env).sort(), call.argv.join(' ')).toEqual(
        call.argv[0] === 'xcrun' && call.argv[2] === 'terminate' && call.cwd === '/'
          ? ['HOME', 'PATH']
          : ['E2E_ENV_FILE', 'E2E_RESULTADOS', 'HOME', 'PATH', 'TMPDIR'],
      );
    }
    expect(test?.env).toMatchObject({
      E2E_ENV_FILE: credentials,
      E2E_RESULTADOS: join(workDir, 'resultados'),
      TMPDIR: join(workDir, 'tmp'),
    });

    // Limpieza: Metro detenido, app cerrada y carpeta borrada.
    expect(host.metroRunning).toBe(false);
    expect(await readdir(join(env.rootDir, 'work'))).toEqual([]);
    expect(texts(job.runId).join('\n')).toContain('primera grabación en este runner');
  });

  it('la siguiente no recompila si lo nativo no cambió, y sí si cambió', async () => {
    const { host, record } = setup();
    await record();
    const builds = () => host.steps().filter((step) => step === 'yarn app:run').length;
    expect(builds()).toBe(1);

    const second = await record();
    expect(second.finished?.status).toBe('succeeded');
    expect(builds()).toBe(1);

    // Cambia un archivo nativo del branch base: se recompila.
    host.options.files = { ...FAKE_REPO_FILES, 'app/ios/Podfile.lock': 'PODS: [nuevo]\n' };
    await record();
    expect(builds()).toBe(2);
    // Cambiar JavaScript no recompila.
    host.options.files = {
      ...FAKE_REPO_FILES,
      'app/ios/Podfile.lock': 'PODS: [nuevo]\n',
      'app/src/App.tsx': 'otra cosa\n',
    };
    await record();
    expect(builds()).toBe(2);
  });

  it('si la app no está instalada en el simulador, compila aunque la huella coincida', async () => {
    const { host, record } = setup();
    await record();
    host.options.installed = false;
    await record();
    expect(host.steps().filter((step) => step === 'yarn app:run')).toHaveLength(2);
  });
});

describe('grabación: la prueba se valida antes de ejecutar nada', () => {
  it.each([
    ['no existe', 'no/existe.yaml', /no existe en la carpeta de pruebas/],
    ['sale de la carpeta', '../package.json', /Nombre de prueba inválido/],
    ['parece una opción', '-rf', /Nombre de prueba inválido/],
    ['otra extensión', 'correr.sh', /extensión admitida/],
    ['es una carpeta', 'auth.yaml', /no existe/],
  ])('%s', async (_label, test, message) => {
    const { host, record, controlPlane } = setup();
    const { finished } = await record(makeJob({ test }));
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(message);
    // Nada: ni simulador, ni dependencias, ni Metro, ni la prueba, ni cerrar la app.
    expect(host.calls).toEqual([]);
    expect(host.killed).toEqual([]);
    expect(controlPlane.artifacts).toEqual([]);
  });

  it('un proyecto sin receta no graba', async () => {
    const { host, record } = setup();
    const { finished } = await record(makeJob({ project: { ...makeJob().project, name: 'otro' } }));
    expect(finished).toMatchObject({ status: 'failed' });
    expect(finished?.error).toMatch(/no tiene receta de grabación/);
    expect(host.checkouts).toEqual([]);
    expect(host.calls).toEqual([]);
  });

  it('sin el archivo de credenciales no se prepara nada', async () => {
    await rm(credentials);
    const { host, record } = setup();
    const { finished } = await record();
    expect(finished?.error).toMatch(/archivo de credenciales/);
    expect(host.checkouts).toEqual([]);
    expect(host.calls).toEqual([]);
  });
});

describe('resolveTestFile', () => {
  let repo: string;
  beforeEach(async () => {
    repo = join(root, 'repo');
    await mkdir(join(repo, 'app', 'e2e', 'auth'), { recursive: true });
    await writeFile(join(repo, 'app', 'e2e', 'auth', 'ayuda.yaml'), 'x');
    await writeFile(join(root, 'fuera.yaml'), 'x');
  });

  it('devuelve la ruta absoluta de un archivo de la carpeta', async () => {
    await expect(resolveTestFile(repo, 'app/e2e', 'auth/ayuda.yaml', ['.yaml'])).resolves.toBe(
      join(repo, 'app', 'e2e', 'auth', 'ayuda.yaml'),
    );
  });

  it('rechaza un enlace simbólico, aunque apunte a un archivo de verdad', async () => {
    await symlink(join(root, 'fuera.yaml'), join(repo, 'app', 'e2e', 'enlace.yaml'));
    await expect(resolveTestFile(repo, 'app/e2e', 'enlace.yaml', ['.yaml'])).rejects.toThrow(
      /enlace simbólico/,
    );
    await symlink(root, join(repo, 'app', 'e2e', 'carpeta'));
    await expect(resolveTestFile(repo, 'app/e2e', 'carpeta/fuera.yaml', ['.yaml'])).rejects.toThrow(
      InvalidTestError,
    );
  });

  it('rechaza una carpeta de pruebas que es un enlace', async () => {
    await mkdir(join(root, 'otro'), { recursive: true });
    await symlink(join(repo, 'app', 'e2e'), join(repo, 'app', 'pruebas'));
    await expect(
      resolveTestFile(repo, 'app/pruebas', 'auth/ayuda.yaml', ['.yaml']),
    ).rejects.toThrow(/enlace simbólico/);
  });

  it.each(['../fuera.yaml', 'auth/../../../fuera.yaml', '/etc/hosts.yaml', 'auth//ayuda.yaml'])(
    'rechaza %s',
    async (name) => {
      await expect(resolveTestFile(repo, 'app/e2e', name, ['.yaml'])).rejects.toThrow(
        InvalidTestError,
      );
    },
  );
});

describe('grabación: cancelar y vencer', () => {
  it('cancelar a mitad de la prueba detiene todo, mata lo que quede y borra la carpeta', async () => {
    const job = makeJob();
    const workDir = join(root, 'grabaciones', 'work', job.runId);
    const host = new FakeRecordingHost({ hangTest: true, leftovers: new Map([[workDir, [4242]]]) });
    const { controlPlane, env } = setup(host);
    const running = runRecording(job, env);
    await expect.poll(() => host.testStarted).toBe(true);
    running.stop('cancel');
    await running.done;

    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    expect(host.testSignal?.aborted).toBe(true);
    expect(host.metroRunning).toBe(false);
    expect(host.killed).toEqual([4242]);
    expect(host.steps().at(-1)).toBe('xcrun simctl');
    expect(host.calls.at(-1)?.argv).toEqual([
      'xcrun',
      'simctl',
      'terminate',
      FAKE_DEVICE,
      'com.example.app.dev',
    ]);
    expect(await readdir(join(env.rootDir, 'work'))).toEqual([]);
    expect(controlPlane.artifacts).toEqual([]);
  });

  it('al cancelar, el barrido de procesos llega después de que la prueba y Metro terminaron', async () => {
    // La prueba tarda en cerrar (su `trap` detiene la grabación del simulador con SIGINT): el
    // barrido, que mata con SIGKILL, no puede adelantarse a ese cierre.
    const job = makeJob();
    const workDir = join(root, 'grabaciones', 'work', job.runId);
    const host = new FakeRecordingHost({
      hangTest: true,
      testStopDelayMs: 200,
      leftovers: new Map([[workDir, [4243]]]),
    });
    const { controlPlane, env } = setup(host);
    const running = runRecording(job, env);
    await expect.poll(() => host.testStarted).toBe(true);
    running.stop('cancel');
    await running.done;
    expect(controlPlane.finished.get(job.runId)).toEqual({ status: 'cancelled' });
    // Prueba y Metro reciben la señal a la vez y cierran cada uno a su ritmo; el barrido, al
    // final de los dos.
    expect([...host.timeline].sort()).toEqual(['barrido', 'metro detenido', 'prueba terminada']);
    expect(host.timeline.at(-1)).toBe('barrido');
    expect(host.killed).toEqual([4243]);
  });

  it('vence a los 10 minutos sin recompilar (aquí, unos milisegundos)', async () => {
    const host = new FakeRecordingHost();
    const { record, env } = setup(host, {});
    await record(); // primera: compila
    host.options.hangTest = true;
    env.limits = { quickMs: 300, rebuildMs: 60_000 };
    const { finished } = await record();
    expect(finished).toEqual({
      status: 'timed_out',
      error: expect.stringMatching(/tiempo máximo .*sin recompilar/) as unknown,
    });
    expect(host.metroRunning).toBe(false);
  });

  it('con recompilación el tope es el largo', async () => {
    const host = new FakeRecordingHost({ hangTest: true });
    const { record, env } = setup(host, { limits: { quickMs: 100, rebuildMs: 400 } });
    const started = Date.now();
    const { finished } = await record();
    expect(finished?.status).toBe('timed_out');
    expect(finished?.error).toMatch(/con recompilar/);
    expect(Date.now() - started).toBeGreaterThanOrEqual(350);
    expect(env.limits?.rebuildMs).toBe(400);
  });
});

describe('grabación: fallos', () => {
  it('si la prueba falla, sube igual su video y el paso falla', async () => {
    const { controlPlane, record } = setup(new FakeRecordingHost({ codes: { test: 1 } }));
    const { finished } = await record();
    expect(finished).toEqual({
      status: 'failed',
      error: 'La prueba inicio.yaml falló (código 1)',
    });
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toContain('grabacion.mp4');
  });

  it('no compila: el paso falla y la huella guardada no queda como buena', async () => {
    const host = new FakeRecordingHost({ codes: { build: 65 } });
    const { record, env } = setup(host);
    const { finished } = await record();
    expect(finished?.error).toBe('No se pudo compilar la app (código 65)');
    const store = new FingerprintStore(join(env.rootDir, 'huellas.json'));
    expect(await store.get(FingerprintStore.key('demo', FAKE_DEVICE, 'com.example.app.dev'))).toBe(
      null,
    );
    expect(host.steps()).not.toContain('correr.sh --app-id');
  });

  it('el grabador del simulador está ocupado: falla sin instalar, compilar ni correr la prueba', async () => {
    const host = new FakeRecordingHost({
      recorder: {
        state: 'busy',
        detail: 'Error starting video recorder: A recording is already in progress',
      },
    });
    const { record, controlPlane, env } = setup(host);
    const { job, finished } = await record();
    expect(finished).toEqual({
      status: 'failed',
      error:
        'El simulador tiene una grabación abierta de una corrida anterior; reinícialo (Device > Restart) y vuelve a lanzar (Error starting video recorder: A recording is already in progress)',
    });
    // Se comprobó tras ver que el simulador está encendido y antes de todo lo demás.
    expect(host.recorderProbes).toEqual([
      {
        device: FAKE_DEVICE,
        file: join(env.rootDir, 'work', job.runId, 'tmp', 'sonda-grabador.mp4'),
        stepsBefore: ['xcrun simctl'],
      },
    ]);
    expect(host.testStarted).toBe(false);
    expect(host.steps()).not.toContain('yarn install');
    expect(host.steps()).not.toContain('yarn start');
    expect(host.steps()).not.toContain('yarn app:run');
    expect(controlPlane.artifacts).toEqual([]);
  });

  it('si no se sabe si el grabador está libre, avisa y graba igual', async () => {
    const { record, texts } = setup(
      new FakeRecordingHost({ recorder: { state: 'unknown', detail: 'código 1: otra cosa' } }),
    );
    const { job, finished } = await record();
    expect(finished?.status).toBe('succeeded');
    expect(texts(job.runId).join('\n')).toContain('no se pudo comprobar el grabador');
  });

  it('la prueba pasa sin video: el error sugiere el grabador ocupado', async () => {
    const quiet = setup(new FakeRecordingHost({ noVideo: true }));
    expect((await quiet.record()).finished).toEqual({
      status: 'failed',
      error: expect.stringMatching(
        /^La prueba inicio\.yaml pasó pero no dejó video\. Causa probable: el grabador del simulador está ocupado.*Device > Restart/,
      ) as unknown,
    });
    // Si la salida de la prueba lo dijo, el mensaje lo afirma.
    const busy = setup(
      new FakeRecordingHost({
        noVideo: true,
        testOutput: [
          'Error starting video recorder: Error Domain=NSPOSIXErrorDomain Code=16 "Resource busy" A recording is already in progress',
          'RESULTADO: OK',
        ],
      }),
    );
    expect((await busy.record()).finished?.error).toMatch(
      /pasó pero no dejó video: el grabador del simulador está ocupado por una grabación abierta.*Device > Restart/,
    );
  });

  it('el simulador de la receta no está encendido', async () => {
    const { record, host } = setup(new FakeRecordingHost({ booted: [] }));
    const { finished } = await record();
    expect(finished?.error).toMatch(/no está encendido/);
    expect(host.steps()).not.toContain('yarn start');
  });

  it('el puerto de Metro ya está ocupado', async () => {
    const { record, host } = setup(new FakeRecordingHost({ portTaken: true }));
    const { finished } = await record();
    expect(finished?.error).toMatch(/puerto 8081 ya tiene un servidor/);
    expect(host.steps()).not.toContain('yarn start');
  });

  it('Metro no responde a tiempo', async () => {
    const { record } = setup(new FakeRecordingHost({ metroNeverReady: true }), {
      limits: { metroStartMs: 50 },
    });
    const { finished } = await record();
    expect(finished?.error).toMatch(/no respondió en el puerto 8081/);
  });
});

describe('grabación: el video', () => {
  it('si pesa más del tope, se recomprime una vez', async () => {
    const { controlPlane, host, record } = setup(
      new FakeRecordingHost({ videoBytes: 3000, recompressedBytes: 1000 }),
      { limits: { maxVideoBytes: 2500 } },
    );
    const { finished } = await record();
    expect(finished?.status).toBe('succeeded');
    const video = controlPlane.artifacts.find((artifact) => artifact.name === 'grabacion.mp4');
    expect(video?.text.length).toBe(1000);
    expect(host.calls.filter((call) => call.argv.includes('libx264'))).toHaveLength(1);
  });

  it('si aún recomprimido no cabe, el paso falla y no se sube', async () => {
    const { controlPlane, record } = setup(
      new FakeRecordingHost({ videoBytes: 3000, recompressedBytes: 2600 }),
      { limits: { maxVideoBytes: 2500 } },
    );
    const { finished } = await record();
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/aun recomprimido.*no se entrega/);
    expect(controlPlane.artifacts).toEqual([]);
  });

  it('un video de más de 5 minutos se recorta', async () => {
    const { host, record } = setup(new FakeRecordingHost({ videoSeconds: 412 }));
    const { finished } = await record();
    expect(finished?.status).toBe('succeeded');
    const cut = host.calls.find((call) => call.argv.includes('-t'));
    expect(cut?.argv).toEqual(expect.arrayContaining(['-t', '300', '-c', 'copy']));
  });
});

describe('grabación: credenciales', () => {
  it('los valores del archivo de credenciales no aparecen en los eventos', async () => {
    const host = new FakeRecordingHost({
      testOutput: [
        'ingresando con persona.prueba@example.com',
        'contraseña: clave-de-mentira-123',
        'ab no se oculta: es muy corto',
      ],
      codes: { test: 1 },
    });
    const { record, texts } = setup(host);
    const { job, finished } = await record();
    const all = [...texts(job.runId), finished?.error ?? ''].join('\n');
    expect(all).not.toContain('persona.prueba@example.com');
    expect(all).not.toContain('clave-de-mentira-123');
    expect(all).toContain('ingresando con [oculto]');
    expect(all).toContain('ab no se oculta');
  });

  it('el entorno base solo deja pasar lo imprescindible', () => {
    expect(
      recordingBaseEnv({
        PATH: '/usr/bin',
        HOME: '/h',
        LANG: 'es_ES.UTF-8',
        RUNNER_TOKEN: 'cmr_x',
        CODE_MILL_URL: 'http://x',
        NODE_OPTIONS: '--require /tmp/x.js',
      }),
    ).toEqual({ PATH: '/usr/bin', HOME: '/h', LANG: 'es_ES.UTF-8' });
  });
});

describe('restos de una grabación anterior', () => {
  it('al arrancar mata los procesos, cierra la app y borra la carpeta', async () => {
    const rootDir = join(root, 'grabaciones');
    const leftover = join(rootDir, 'work', 'vieja');
    await mkdir(join(leftover, 'repo'), { recursive: true });
    const host = new FakeRecordingHost({ leftovers: new Map([[`${leftover}/repo`, [11, 12]]]) });
    const logs: string[] = [];
    await cleanupRecordingLeftovers(
      host,
      rootDir,
      { demo: fakeRecipe(credentials) },
      { PATH: '/usr/bin' },
      (message) => logs.push(message),
    );
    expect(host.killed).toEqual([11, 12]);
    expect(host.calls.map((call) => call.argv.join(' '))).toEqual([
      `xcrun simctl terminate ${FAKE_DEVICE} com.example.app.dev`,
    ]);
    await expect(readdir(join(rootDir, 'work'))).rejects.toThrow();
    expect(logs[0]).toMatch(/restos de una grabación anterior: 2 procesos, 1 carpetas/);
  });

  it('sin restos no hace nada', async () => {
    const host = new FakeRecordingHost();
    await cleanupRecordingLeftovers(host, join(root, 'nada'), {}, {}, () => undefined);
    expect(host.calls).toEqual([]);
  });
});

describe('huella de lo nativo', () => {
  it('cambia con el contenido de lo nativo y no con lo excluido', async () => {
    const repo = join(root, 'repo');
    await mkdir(join(repo, 'ios', 'build'), { recursive: true });
    await writeFile(join(repo, 'ios', 'Podfile.lock'), 'uno');
    await writeFile(join(repo, 'package.json'), '{}');
    const paths = ['ios', 'package.json', 'no-existe'];
    const first = await nativeFingerprint(repo, paths, ['ios/build']);
    await writeFile(join(repo, 'ios', 'build', 'algo.o'), 'binario');
    expect(await nativeFingerprint(repo, paths, ['ios/build'])).toBe(first);
    await writeFile(join(repo, 'ios', 'Podfile.lock'), 'dos');
    expect(await nativeFingerprint(repo, paths, ['ios/build'])).not.toBe(first);
  });
});

describe('receta', () => {
  const valid = () => ({ projects: { demo: fakeRecipe('/Users/prueba/.config/e2e/.env') } });

  it('acepta la receta de ejemplo', () => {
    expect(parseRecordingRecipes(valid()).demo?.appId).toBe('com.example.app.dev');
  });

  it.each([
    ['una carpeta de pruebas fuera del repo', { testsDir: '../e2e' }],
    ['un valor reemplazable desconocido', { metro: { command: ['yarn', '{token}'], port: 8081 } }],
    ['un programa que parece opción', { install: [['--help']] }],
    ['un dispositivo que no es un UDID', { device: 'iPhone 17' }],
    ['credenciales con ruta relativa', { credentialsFile: 'e2e/.env' }],
    ['variables del runner', { env: { RUNNER_TOKEN: 'x' } }],
    ['cambiar el PATH', { env: { PATH: '/tmp' } }],
    ['un campo desconocido', { comando: 'rm -rf /' }],
  ])('rechaza %s', (_label, change) => {
    const recipe = { ...valid().projects.demo, ...change };
    expect(() => parseRecordingRecipes({ projects: { demo: recipe } })).toThrow(/receta/);
  });
});

describe('runner con cupo de grabación', () => {
  it('declara el cupo, pide los dos tipos y no toma otra grabación mientras graba', async () => {
    const controlPlane = new FakeControlPlane();
    const recording = makeJob();
    controlPlane.queue.push(recording);
    let release: () => void = () => undefined;
    const started: string[] = [];
    const runner = new Runner({
      controlPlane,
      driver: new FakeSandboxDriver(),
      driverName: 'fake',
      capacity: 2,
      repos: new NoRepo(join(root, 'repos')),
      workDir: join(root, 'runs'),
      sandbox: { memory: '1g', cpus: 1 },
      pollMs: 10,
      heartbeatMs: 60_000,
      recorder: {
        capacity: 1,
        start: (job) => {
          started.push(job.runId);
          return {
            runId: job.runId,
            stop: () => undefined,
            done: new Promise<void>((resolve) => {
              release = resolve;
            }),
          };
        },
        cleanup: () => Promise.resolve(),
      },
    });
    await runner.start();
    await expect.poll(() => started).toEqual([recording.runId]);
    expect(controlPlane.registeredWith).toMatchObject({ capacity: 2, recordingCapacity: 1 });
    expect(controlPlane.claims[0]).toEqual(['agent', 'recording']);
    // Mientras graba, solo pide ejecuciones de agente.
    await expect.poll(() => controlPlane.claims.length).toBeGreaterThan(1);
    expect(controlPlane.claims.at(-1)).toEqual(['agent']);
    expect(runner.activeRunIds).toEqual([recording.runId]);
    release();
    await expect.poll(() => controlPlane.claims.at(-1)).toEqual(['agent', 'recording']);
    await runner.stop();
  });

  it('sin grabador, no declara cupo y no pide grabaciones', async () => {
    const controlPlane = new FakeControlPlane();
    const runner = new Runner({
      controlPlane,
      driver: new FakeSandboxDriver(),
      driverName: 'fake',
      capacity: 1,
      repos: new NoRepo(join(root, 'repos')),
      workDir: join(root, 'runs'),
      sandbox: { memory: '1g', cpus: 1 },
      pollMs: 10,
      heartbeatMs: 60_000,
    });
    await runner.start();
    await expect.poll(() => controlPlane.claims.length).toBeGreaterThan(0);
    expect(controlPlane.registeredWith).toMatchObject({ recordingCapacity: 0 });
    expect(controlPlane.claims.every((kinds) => kinds.join() === 'agent')).toBe(true);
    await runner.stop();
  });
});

describe('HostRecordingHost, con procesos de verdad', () => {
  const mirror = {
    checkoutBase: () => Promise.reject(new Error('no se usa')),
    checkoutBranch: () => Promise.reject(new Error('no se usa')),
  };

  it('corre sin shell, con el entorno que se le da, y entrega las líneas', async () => {
    const host = new HostRecordingHost(mirror);
    const lines: string[] = [];
    const code = await host.run(
      ['/bin/sh', '-c', 'echo "$SOLO $RUNNER_TOKEN"; echo error >&2; exit 3'],
      {
        cwd: root,
        env: { PATH: '/usr/bin:/bin', SOLO: 'esto' },
        signal: new AbortController().signal,
        onLine: (line, stream) => lines.push(`${stream}: ${line}`),
      },
    );
    expect(code).toBe(3);
    expect(lines).toEqual(['stdout: esto ', 'stderr: error']);
    expect(
      await host.run(['/no/existe'], {
        cwd: root,
        env: {},
        signal: new AbortController().signal,
      }),
    ).toBe(127);
  });

  it('encuentra un proceso aunque la lista de procesos pase de lo que se guarda de una salida', async () => {
    // Con las líneas de comando enteras, `ps` del equipo pasa de 256 KiB; el proceso buscado,
    // el más nuevo, sale al final. Aquí `ps` es un programa que imprime 1 MiB y después la línea.
    const host = new HostRecordingHost(mirror, (_command, _args, options) =>
      spawnProcess(
        '/bin/sh',
        [
          '-c',
          'i=0; while [ $i -lt 8000 ]; do printf "%s 1 %0120d\\n" $((i + 100)) 0; i=$((i + 1)); done; echo "424242 /bin/sh -c sleep 30 /trabajo/marca-final"',
        ],
        options,
      ),
    );
    expect(await host.processesWith('/trabajo/marca-final')).toEqual([424242]);
  });

  it('si ps falla, no responde que no hay procesos', async () => {
    const host = new HostRecordingHost(mirror, (_command, _args, options) =>
      spawnProcess('/bin/sh', ['-c', 'echo "123 marca"; exit 1'], options),
    );
    await expect(host.processesWith('marca')).rejects.toThrow(/ps falló/);
  });

  it('cortar un programa le pide terminar con SIGINT, no con SIGTERM', async () => {
    const host = new HostRecordingHost(mirror);
    const controller = new AbortController();
    const lines: string[] = [];
    const code = await host.run(
      [
        '/bin/sh',
        '-c',
        'trap "echo INT; exit 4" INT; trap "echo TERM; exit 5" TERM; echo listo; while true; do sleep 0.05; done',
      ],
      {
        cwd: root,
        env: { PATH: '/usr/bin:/bin' },
        signal: controller.signal,
        onLine: (line) => {
          lines.push(line);
          if (line === 'listo') controller.abort();
        },
      },
    );
    expect(code).toBe(4);
    expect(lines).toEqual(['listo', 'INT']);
  });

  describe('comprobación del grabador del simulador', () => {
    /** Un `spawn` que hace de `xcrun simctl io … recordVideo` y anota lo que recibe. */
    const fakeSimctl = (script: string, seen: { args: readonly string[]; signal?: string }[]) =>
      new HostRecordingHost(mirror, (command, args, options) => {
        const call: { args: readonly string[]; signal?: string } = { args: [command, ...args] };
        seen.push(call);
        options?.signal?.addEventListener('abort', () => {
          call.signal = options.graceSignal ?? 'SIGTERM';
        });
        return spawnProcess('/bin/sh', ['-c', script], options);
      });
    const probeOptions = () => ({
      cwd: root,
      env: { PATH: '/usr/bin:/bin' },
      signal: new AbortController().signal,
    });

    it('libre: arranca a grabar, se detiene con SIGINT y borra el archivo', async () => {
      const seen: { args: readonly string[]; signal?: string }[] = [];
      const file = join(root, 'sonda.mp4');
      await writeFile(file, 'restos');
      const host = fakeSimctl(
        'trap "exit 0" INT; echo "Recording started" >&2; while true; do sleep 0.05; done',
        seen,
      );
      expect(await host.checkRecorder(FAKE_DEVICE, file, probeOptions())).toEqual({
        state: 'free',
      });
      expect(seen).toEqual([
        {
          args: [
            'xcrun',
            'simctl',
            'io',
            FAKE_DEVICE,
            'recordVideo',
            '--codec',
            'h264',
            '--force',
            file,
          ],
          signal: 'SIGINT',
        },
      ]);
      await expect(readFile(file)).rejects.toThrow();
    });

    it('ocupado: "already in progress" con código 16', async () => {
      const seen: { args: readonly string[]; signal?: string }[] = [];
      const host = fakeSimctl(
        'echo "Error starting video recorder: Code=16 \\"Resource busy\\" A recording is already in progress" >&2; exit 16',
        seen,
      );
      const state = await host.checkRecorder(FAKE_DEVICE, join(root, 'sonda.mp4'), probeOptions());
      expect(state.state).toBe('busy');
      expect(state.state === 'busy' && state.detail).toMatch(/already in progress/);
    });

    it('si la sonda no cierra con SIGINT y hay que matarla, no se da por libre', async () => {
      const host = new HostRecordingHost(mirror, (_command, _args, options) =>
        spawnProcess(
          '/bin/sh',
          ['-c', 'trap "" INT; echo "Recording started" >&2; while true; do sleep 0.05; done'],
          { ...options, killGraceMs: 200 },
        ),
      );
      const state = await host.checkRecorder(FAKE_DEVICE, join(root, 'sonda.mp4'), probeOptions());
      expect(state).toEqual({
        state: 'busy',
        detail: 'la comprobación no cerró con SIGINT y hubo que matarla',
      });
    });

    it('otro fallo no se toma por ocupado', async () => {
      const host = fakeSimctl('echo "Invalid device" >&2; exit 1', []);
      expect(
        await host.checkRecorder(FAKE_DEVICE, join(root, 'sonda.mp4'), probeOptions()),
      ).toEqual({ state: 'unknown', detail: 'código 1: Invalid device' });
    });
  });

  it('un proceso de fondo se encuentra por su carpeta y se detiene con sus hijos', async () => {
    const host = new HostRecordingHost(mirror);
    const marker = join(root, 'work', 'marca');
    await mkdir(marker, { recursive: true });
    const background = host.start(['/bin/sh', '-c', `sleep 30 & sleep 31; echo ${marker}`], {
      cwd: marker,
      env: { PATH: '/usr/bin:/bin' },
      signal: new AbortController().signal,
    });
    // Cada consulta lanza un `ps`: con la corrida completa en paralelo, arrancar el proceso y
    // listarlo puede tardar más que el segundo que espera `expect.poll` por defecto.
    const wait = { timeout: 15_000, interval: 100 };
    await expect.poll(() => host.processesWith(marker), wait).toHaveLength(1);
    await background.stop();
    await expect.poll(() => host.processesWith(marker), wait).toEqual([]);
    expect(await host.probe(1)).toBeNull();
  }, 40_000);
});

describe('grabación: carpeta de evidencias del host', () => {
  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await walk(path)).map((p) => `${entry.name}/${p}`));
      else out.push(entry.name);
    }
    return out;
  };

  it('al pasar la prueba copia el video subido y sus pantallazos, nunca el del ingreso', async () => {
    const evidence = join(root, 'evidencias');
    await mkdir(evidence);
    const { controlPlane, record, texts } = setup(undefined, { evidenceDir: evidence });
    const { job, finished } = await record(makeJob({ test: 'auth/ayuda.yaml' }));
    expect(finished?.status).toBe('succeeded');

    const commit = 'f'.repeat(40);
    expect((await walk(evidence)).sort()).toEqual(
      [
        `demo/auth/ayuda.yaml/${commit}/evidencia.json`,
        `demo/auth/ayuda.yaml/${commit}/grabacion.mp4`,
        `demo/auth/ayuda.yaml/${commit}/pantalla-01.png`,
        `demo/auth/ayuda.yaml/${commit}/pantalla-02.png`,
        `demo/auth/ayuda.yaml/${commit}/pantalla-03.png`,
      ].sort(),
    );
    const dir = join(evidence, 'demo', 'auth', 'ayuda.yaml', commit);
    // El mismo video que se subió como artefacto.
    const uploaded = controlPlane.artifacts.find((artifact) => artifact.name === 'grabacion.mp4');
    expect(await readFile(join(dir, 'grabacion.mp4'))).toEqual(uploaded?.content);
    expect(JSON.parse(await readFile(join(dir, 'evidencia.json'), 'utf8'))).toMatchObject({
      prueba: 'auth/ayuda.yaml',
      commit,
      origen: 'base',
      branch: 'main',
      idEjecucion: job.runId,
    });
    // Ni el ingreso ni nada de las credenciales.
    for (const file of await walk(evidence)) {
      const text = await readFile(join(evidence, file), 'utf8').catch(() => '');
      expect(text).not.toContain('ingreso con datos de la cuenta');
      expect(text).not.toContain('clave-de-mentira-123');
    }
    expect(texts(job.runId).join('\n')).toContain('evidencia guardada en el host');
  });

  it('si la prueba falla no copia nada', async () => {
    const evidence = join(root, 'evidencias');
    await mkdir(evidence);
    const { record } = setup(new FakeRecordingHost({ codes: { test: 1 } }), {
      evidenceDir: evidence,
    });
    const { finished } = await record();
    expect(finished?.status).toBe('failed');
    expect(await readdir(evidence)).toEqual([]);
  });

  it('si copiar falla, la grabación vale igual y queda un aviso', async () => {
    const { record, texts } = setup(undefined, { evidenceDir: join(root, 'no-existe') });
    const { job, finished } = await record();
    expect(finished?.status).toBe('succeeded');
    const warning = (controlPlaneEvents: string[]) =>
      controlPlaneEvents.find((text) => text.includes('no se pudo guardar la evidencia'));
    expect(warning(texts(job.runId))).toMatch(/"level":"warn"/);
  });

  it('sin carpeta de evidencias no copia nada', async () => {
    const { record, texts } = setup();
    const { job, finished } = await record();
    expect(finished?.status).toBe('succeeded');
    expect(texts(job.runId).join('\n')).not.toContain('evidencia');
  });
});
