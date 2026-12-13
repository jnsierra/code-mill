import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import type { RunnerRecordingJob } from '@code-mill/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packBundle } from '../bundle-archive.js';
import { FakeControlPlane } from '../testing.js';
import {
  FAKE_BRANCH_COMMIT,
  FAKE_DEVICE,
  FAKE_REPO_FILES,
  FakeRecordingHost,
  fakeRecipe,
} from './fake.js';
import { FingerprintStore, nativeChanges, nativeFingerprint } from './fingerprint.js';
import { recordingBaseEnv, runRecording, type RecordingEnvironment } from './recording.js';

/*
 * Grabación del branch del requerimiento (fase 21): del branch solo se usa el bundle (que se
 * sirve como archivos, sin Metro); de su clon se leen el commit y la huella de lo nativo. La
 * prueba sale siempre del branch base. Lo nativo del branch solo se compila con la autorización
 * dada en Slack.
 */

let root: string;
let credentials: string;
let counter = 0;
const BUNDLE_ID = '11111111-1111-4111-8111-111111111111';
const BRANCH = 'code-mill/abcd1234';

beforeEach(async () => {
  // Sin enlaces en la ruta (en macOS, `/var` es un enlace a `/private/var`): así la carpeta que
  // dice el servidor del bundle, que va sin enlaces, se puede comparar con la de trabajo.
  root = await realpath(await mkdtemp(join(tmpdir(), 'code-mill-grabacion-branch-')));
  credentials = join(root, 'credenciales.env');
  await writeFile(credentials, 'E2E_USER=persona.prueba@example.com\n');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function bundleArchive(commit = FAKE_BRANCH_COMMIT): Buffer {
  return packBundle(
    new Map([
      ['main.jsbundle', Buffer.from('// bundle del agente\n')],
      ['assets/src/img/logo@2x.png', Buffer.from('png')],
    ]),
    { commit, branch: BRANCH },
  );
}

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
    source: 'branch',
    workBranch: BRANCH,
    bundle: { artifactId: BUNDLE_ID, step: 'desarrollar', sizeBytes: 1024 },
    nativeBuild: null,
    maxDurationSeconds: 2700,
    ...overrides,
  };
}

/**
 * Lo que cambia el agente en su branch: JavaScript, la prueba que se graba (que no se usa: sale
 * del base) y una prueba nueva que el base no tiene.
 */
const JS_ONLY = {
  ...FAKE_REPO_FILES,
  'app/src/App.tsx': 'export default function App() { return "nuevo"; }\n',
  'app/e2e/inicio.yaml': 'appId: ${APP_ID}\n---\n- launchApp\n- assertVisible: nuevo\n',
  'app/e2e/nueva.yaml': 'appId: ${APP_ID}\n---\n- evalScript: ${output.x = 1}\n',
};
/** Y además lo nativo. */
const NATIVE = { ...JS_ONLY, 'app/ios/Podfile.lock': 'PODS: [algo-nuevo]\n' };

function setup(options: ConstructorParameters<typeof FakeRecordingHost>[0] = {}) {
  const host = new FakeRecordingHost(options);
  const controlPlane = new FakeControlPlane();
  controlPlane.inputFiles.set(BUNDLE_ID, bundleArchive());
  const recipe = fakeRecipe(credentials);
  const env: RecordingEnvironment = {
    controlPlane,
    host,
    recipes: { demo: recipe },
    rootDir: join(root, 'grabaciones'),
    baseEnv: recordingBaseEnv({ PATH: '/usr/bin:/bin', HOME: '/Users/prueba' }),
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
    log: () => undefined,
  };
  const store = new FingerprintStore(join(env.rootDir, 'huellas.json'));
  const key = FingerprintStore.key('demo', FAKE_DEVICE, recipe.appId);
  /** Huella de lo nativo del branch base de `FAKE_REPO_FILES`. */
  const baseFingerprint = async () => {
    const dir = join(root, 'base-de-referencia');
    for (const [path, content] of Object.entries(FAKE_REPO_FILES)) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    return nativeFingerprint(dir, recipe.fingerprint, recipe.fingerprintExclude);
  };
  /** La app instalada en el simulador es la del branch base. */
  const installBase = async () => {
    await store.set(key, await baseFingerprint());
  };
  const record = async (job = makeJob()) => {
    const running = runRecording(job, env);
    await running.done;
    return { job, finished: controlPlane.finished.get(job.runId) };
  };
  const texts = (runId: string) =>
    (controlPlane.events.get(runId) ?? []).map((event) => JSON.stringify(event.payload)).join('\n');
  const workDirOf = (job: RunnerRecordingJob) => join(env.rootDir, 'work', job.runId);
  return {
    host,
    controlPlane,
    env,
    store,
    key,
    baseFingerprint,
    installBase,
    record,
    texts,
    workDirOf,
  };
}

describe('grabación del branch: solo JavaScript', () => {
  it('sirve el bundle del sandbox sin Metro, sin instalar ni compilar nada, con la prueba del base', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    await t.installBase();
    const { job, finished } = await t.record();

    expect(finished).toEqual({
      status: 'succeeded',
      recording: { video: true, nativeChanges: [], truncated: false },
    });
    // Ni dependencias, ni Metro, ni compilar: solo el simulador, la prueba y el video.
    expect(t.host.steps()).toEqual([
      'xcrun simctl',
      'xcrun simctl',
      'correr.sh --app-id',
      'xcrun simctl',
      'ffprobe -v',
      'ffmpeg -nostdin',
      'xcrun simctl',
    ]);
    expect(t.host.metroStops).toBe(0);
    const workDir = t.workDirOf(job);
    // Nada corre en la copia del branch.
    for (const call of t.host.calls) {
      expect(call.cwd.startsWith(join(workDir, 'branch') + sep)).toBe(false);
      expect(call.argv.join(' ')).not.toContain(join(workDir, 'branch'));
    }
    // El branch se sacó del remoto, pero la prueba que corre es la del base, aunque el branch
    // tenga otra con el mismo nombre.
    expect(t.host.branchCheckouts).toEqual([{ branch: BRANCH, target: join(workDir, 'branch') }]);
    const test = t.host.calls.find((call) => call.argv[0]?.endsWith('/correr.sh'));
    expect(test?.argv[0]).toBe(join(workDir, 'repo', 'app', 'e2e', 'correr.sh'));
    expect(test?.argv.at(-1)).toBe(join(workDir, 'repo', 'app', 'e2e', 'inicio.yaml'));
    expect(t.host.testContents).toEqual([FAKE_REPO_FILES['app/e2e/inicio.yaml']]);
    expect(t.host.testContents).not.toContain(JS_ONLY['app/e2e/inicio.yaml']);

    // El bundle, servido en el puerto de Metro con la carpeta de la app del base, y cerrado.
    const [server] = t.host.bundleServers;
    expect(server?.port).toBe(8081);
    expect(server?.projectRoots).toEqual([join(workDir, 'repo', 'app')]);
    expect([...(server?.bundle.files.keys() ?? [])].sort()).toEqual([
      'assets/src/img/logo@2x.png',
      'main.jsbundle',
    ]);
    expect(server?.stopped).toBe(true);
    expect(t.controlPlane.downloads).toEqual([{ runId: job.runId, artifactId: BUNDLE_ID }]);
    expect(t.controlPlane.artifacts.map((artifact) => artifact.name)).toContain('grabacion.mp4');
    expect(await readdir(join(t.env.rootDir, 'work'))).toEqual([]);
    expect(t.texts(job.runId)).toContain('solo se carga su JavaScript');
  });

  it('si la app instalada no es la del base, compila el base (nunca el branch) y sirve el bundle', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    const { job, finished } = await t.record();
    expect(finished?.status).toBe('succeeded');
    const workDir = t.workDirOf(job);
    const yarn = t.host.calls.filter((call) => call.argv[0] === 'yarn');
    expect(yarn.map((call) => call.argv[1])).toEqual(['install', 'app:run']);
    for (const call of yarn) expect(call.cwd).toBe(join(workDir, 'repo', 'app'));
    // Ni Metro: el bundle ya estaba servido mientras compilaba.
    expect(t.host.steps()).not.toContain('yarn start');
    // La huella guardada es la del base.
    expect(await t.store.get(t.key)).toBe(await t.baseFingerprint());
  });
});

describe('grabación del branch: cambia lo nativo', () => {
  it('sin autorización no compila ni graba: informa los archivos nativos cambiados', async () => {
    const t = setup({ branchFiles: NATIVE });
    await t.installBase();
    const before = await t.store.get(t.key);
    const { job, finished } = await t.record();

    expect(finished).toEqual({
      status: 'succeeded',
      recording: { video: false, nativeChanges: ['app/ios/Podfile.lock'], truncated: false },
    });
    // Solo se miró el simulador: nada de dependencias, servidor, prueba ni video.
    expect(t.host.steps()).toEqual(['xcrun simctl', 'xcrun simctl']);
    expect(t.host.bundleServers).toEqual([]);
    expect(t.host.testStarted).toBe(false);
    expect(t.controlPlane.artifacts).toEqual([]);
    // La app instalada sigue siendo la del base.
    expect(await t.store.get(t.key)).toBe(before);
    expect(t.texts(job.runId)).toContain('no se compila sin autorización');
  });

  it('con la autorización de Slack compila el branch, graba y vuelve a instalar la app del base', async () => {
    const t = setup({ branchFiles: NATIVE });
    await t.installBase();
    const baseFingerprint = await t.store.get(t.key);
    const { job, finished } = await t.record(makeJob({ nativeBuild: { approvedBy: 'Ana' } }));

    expect(finished).toEqual({
      status: 'succeeded',
      recording: { video: true, nativeChanges: ['app/ios/Podfile.lock'], truncated: false },
    });
    const workDir = t.workDirOf(job);
    const yarn = t.host.calls
      .filter((call) => call.argv[0] === 'yarn')
      .map((call) => `${call.argv[1] ?? ''} @ ${call.cwd.slice(workDir.length + 1)}`);
    expect(yarn).toEqual([
      'install @ branch/app',
      'app:run @ branch/app',
      'install @ repo/app',
      'app:run @ repo/app',
    ]);
    // La prueba corre después de compilar el branch y antes de reinstalar el base.
    const order = t.host.calls.map((call) =>
      call.argv[0]?.endsWith('/correr.sh') ? 'prueba' : (call.argv[1] ?? ''),
    );
    expect(order.indexOf('prueba')).toBeGreaterThan(order.indexOf('app:run'));
    expect(order.lastIndexOf('app:run')).toBeGreaterThan(order.indexOf('prueba'));
    // El servidor dice la carpeta de la app que se compila, y deja de servir el bundle del
    // branch mientras se reinstala el base.
    const [server] = t.host.bundleServers;
    expect(server?.projectRoots).toEqual([
      join(workDir, 'repo', 'app'),
      join(workDir, 'branch', 'app'),
      join(workDir, 'repo', 'app'),
      join(workDir, 'repo', 'app'),
    ]);
    expect(server?.serving).toEqual([false]);
    // Al final, la app instalada vuelve a ser la del base.
    expect(await t.store.get(t.key)).toBe(baseFingerprint);
    const log = t.texts(job.runId);
    expect(log).toContain('Ana autorizó en Slack compilarlo en el host');
    expect(log).toContain('app del branch base reinstalada');
  });

  it('si la prueba falla, también reinstala la app del base', async () => {
    const t = setup({ branchFiles: NATIVE, codes: { test: 1 } });
    await t.installBase();
    const baseFingerprint = await t.store.get(t.key);
    const { finished } = await t.record(makeJob({ nativeBuild: { approvedBy: 'Ana' } }));
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/falló \(código 1\)/);
    expect(t.host.steps().filter((step) => step === 'yarn app:run')).toHaveLength(2);
    expect(await t.store.get(t.key)).toBe(baseFingerprint);
  });

  it('si no puede reinstalar el base, la grabación vale y la siguiente compila', async () => {
    const t = setup({
      branchFiles: NATIVE,
      buildCode: (cwd) => (cwd.includes(`${sep}repo${sep}`) ? 2 : 0),
    });
    await t.installBase();
    const { job, finished } = await t.record(makeJob({ nativeBuild: { approvedBy: 'Ana' } }));
    expect(finished?.status).toBe('succeeded');
    expect(await t.store.get(t.key)).toBeNull();
    expect(t.texts(job.runId)).toContain('la siguiente grabación la compila');
  });

  it('cancelar mientras compila el branch no reinstala, y deja la huella vacía', async () => {
    const t = setup({ branchFiles: NATIVE, delayMs: 50 });
    await t.installBase();
    const job = makeJob({ nativeBuild: { approvedBy: 'Ana' } });
    const running = runRecording(job, {
      controlPlane: t.controlPlane,
      host: t.host,
      recipes: { demo: fakeRecipe(credentials) },
      rootDir: t.env.rootDir,
      baseEnv: t.env.baseEnv,
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      log: () => undefined,
    });
    await expect
      .poll(() => t.host.calls.some((call) => call.argv[1] === 'app:run'), { timeout: 5000 })
      .toBe(true);
    running.stop('cancel');
    await running.done;
    expect(t.controlPlane.finished.get(job.runId)?.status).toBe('cancelled');
    expect(t.host.testStarted).toBe(false);
    expect(await t.store.get(t.key)).toBeNull();
    expect(t.host.bundleServers[0]?.stopped).toBe(true);
    expect(await readdir(join(t.env.rootDir, 'work'))).toEqual([]);
  });
});

describe('grabación del branch: lo que se rechaza', () => {
  it('un bundle de otro commit no se sirve ni se ejecuta nada', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    t.controlPlane.inputFiles.set(BUNDLE_ID, bundleArchive('d'.repeat(40)));
    const { finished } = await t.record();
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/el branch cambió después de generarlo/);
    expect(t.host.calls).toEqual([]);
  });

  it('un bundle que no se puede abrir', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    t.controlPlane.inputFiles.set(BUNDLE_ID, Buffer.from('esto no es un tar'));
    const { finished } = await t.record();
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/El bundle de JavaScript no se puede usar/);
    expect(t.host.calls).toEqual([]);
  });

  it('una prueba que no está en ningún branch', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    const { finished } = await t.record(makeJob({ test: 'auth/no-esta.yaml' }));
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/no existe en la carpeta de pruebas/);
    expect(t.host.calls).toEqual([]);
  });

  it('una prueba que solo está en el branch del agente falla sin lanzar nada en el host', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    await t.installBase();
    const { job, finished } = await t.record(makeJob({ test: 'nueva.yaml' }));
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(
      /no existe en la carpeta de pruebas \(app\/e2e\) del branch base/,
    );
    expect(finished?.error).toMatch(
      /la prueba sale siempre del branch base main: debe existir en él/,
    );
    // Ningún proceso, ni siquiera el simulador; ni se sacó el branch ni se bajó el bundle.
    expect(t.host.calls).toEqual([]);
    expect(t.host.testStarted).toBe(false);
    expect(t.host.branchCheckouts).toEqual([]);
    expect(t.controlPlane.downloads).toEqual([]);
    expect(t.host.bundleServers).toEqual([]);
    expect(await readdir(join(t.env.rootDir, 'work'))).toEqual([]);
    expect(t.texts(job.runId)).not.toContain('branch del requerimiento en');
  });

  it('sin branch o sin bundle no graba', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    const { finished } = await t.record(makeJob({ bundle: null }));
    expect(finished?.error).toMatch(/no dice qué branch ni qué bundle/);
    expect(t.host.calls).toEqual([]);
  });

  it('si el puerto de Metro está ocupado, no graba', async () => {
    const t = setup({ branchFiles: JS_ONLY, bundlePortTaken: true });
    await t.installBase();
    const { finished } = await t.record();
    expect(finished?.status).toBe('failed');
    expect(finished?.error).toMatch(/No se pudo servir el bundle en el puerto 8081/);
    expect(t.host.testStarted).toBe(false);
  });

  it('deja en el log lo que la app pidió y el bundle no tiene', async () => {
    const t = setup({
      branchFiles: JS_ONLY,
      appRequests: [
        { kind: 'bundle', path: '/index.bundle' },
        { kind: 'missing', path: '/hot' },
      ],
    });
    await t.installBase();
    const { job } = await t.record();
    const log = t.texts(job.runId);
    expect(log).toContain('la app pidió el bundle de JavaScript');
    expect(log).toContain('la app pidió /hot, que el servidor del bundle no tiene');
  });
});

describe('nativeChanges', () => {
  it('lista lo agregado, lo quitado y lo cambiado dentro de la huella, sin lo excluido', async () => {
    const write = async (dir: string, files: Record<string, string>) => {
      for (const [path, content] of Object.entries(files)) {
        await mkdir(dirname(join(dir, path)), { recursive: true });
        await writeFile(join(dir, path), content);
      }
    };
    const base = join(root, 'base');
    const branch = join(root, 'branch');
    await write(base, {
      'app/ios/Podfile.lock': 'a',
      'app/ios/Quitado.swift': 'b',
      'app/ios/build/x.o': '1',
      'app/package.json': '{}',
      'app/src/App.tsx': 'x',
    });
    await write(branch, {
      'app/ios/Podfile.lock': 'cambiado',
      'app/ios/Nuevo.swift': 'c',
      'app/ios/build/x.o': '2',
      'app/package.json': '{}',
      'app/src/App.tsx': 'otro',
    });
    expect(
      await nativeChanges(base, branch, ['app/ios', 'app/package.json'], ['app/ios/build']),
    ).toEqual(['app/ios/Nuevo.swift', 'app/ios/Podfile.lock', 'app/ios/Quitado.swift']);
    expect(await nativeChanges(base, base, ['app/ios', 'app/package.json'])).toEqual([]);
  });
});

describe('grabación del branch: la carpeta que dice /status', () => {
  it('va sin enlaces, como el process.cwd() de react-native run-ios', async () => {
    const real = join(root, 'real');
    await mkdir(real, { recursive: true });
    const linked = join(root, 'enlace');
    await symlink(real, linked);
    const t = setup({ branchFiles: JS_ONLY });
    t.env.rootDir = join(linked, 'grabaciones');
    await t.installBase();
    const { job } = await t.record();
    expect(t.host.bundleServers[0]?.projectRoots).toEqual([
      join(real, 'grabaciones', 'work', job.runId, 'repo', 'app'),
    ]);
  });
});

describe('grabación del branch: carpeta de evidencias', () => {
  it('guarda la evidencia con el commit del branch grabado y origen branch', async () => {
    const t = setup({ branchFiles: JS_ONLY });
    await t.installBase();
    const evidence = join(root, 'evidencias');
    await mkdir(evidence);
    t.env.evidenceDir = evidence;
    const { job, finished } = await t.record();
    expect(finished?.status).toBe('succeeded');
    const dir = join(evidence, 'demo', 'inicio.yaml', FAKE_BRANCH_COMMIT);
    expect(JSON.parse(await readFile(join(dir, 'evidencia.json'), 'utf8'))).toMatchObject({
      commit: FAKE_BRANCH_COMMIT,
      origen: 'branch',
      branch: BRANCH,
      idEjecucion: job.runId,
    });
  });
});
