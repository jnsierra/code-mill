import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FakeSandboxDriver, SbxDriver, spawnProcess } from '@code-mill/sandbox';
import { loadRunnerConfig, type RunnerConfig } from './config.js';
import { HttpControlPlane, type ControlPlane } from './control-plane.js';
import { loadEngineProfiles, type EngineProfiles } from './engine-profiles.js';
import { fakeEngineScript } from './fake-engine.js';
import { loadGitAccounts, type GitAccounts } from './git-accounts.js';
import { FakeRecordingHost, fakeRecipe } from './recording/fake.js';
import { HostRecordingHost, type RecordingHost } from './recording/host.js';
import {
  loadRecordingRecipes,
  type RecordingRecipe,
  type RecordingRecipes,
} from './recording/recipe.js';
import {
  cleanupRecordingLeftovers,
  recordingBaseEnv,
  runRecording,
} from './recording/recording.js';
import { NoRepo, RepoMirror } from './repo-mirror.js';
import { Runner, type Recorder } from './runner.js';

const config = loadRunnerConfig();
const log = (message: string) => {
  console.log(`${new Date().toISOString()} ${message}`);
};

/** Perfiles de cuenta de git: si el archivo falta o no vale, el runner no arranca. */
let gitAccounts: GitAccounts = new Map();
if (config.gitAccountsFile !== null) {
  try {
    gitAccounts = await loadGitAccounts(config.gitAccountsFile);
    log(`cuentas de git: ${[...gitAccounts.keys()].join(', ') || 'ninguna'}`);
  } catch (error) {
    log(`no se pudieron cargar las cuentas de git: ${(error as Error).message}`);
    process.exit(1);
  }
}

if (config.evidenceDir !== null) {
  // La carpeta de evidencias es de la persona: el runner no la crea, solo sus subcarpetas.
  const info = await stat(config.evidenceDir).catch(() => null);
  if (info?.isDirectory() !== true) {
    log(`RUNNER_EVIDENCE_DIR no es una carpeta que exista: ${config.evidenceDir}`);
    process.exit(1);
  }
  log(`evidencias: ${config.evidenceDir}`);
}

if (config.referenceDir !== null) {
  // Igual que la de evidencias: la carpeta es de la persona; el runner solo llena sus subcarpetas.
  const info = await stat(config.referenceDir).catch(() => null);
  if (info?.isDirectory() !== true) {
    log(`RUNNER_REFERENCE_DIR no es una carpeta que exista: ${config.referenceDir}`);
    process.exit(1);
  }
  if (config.referenceDir === config.evidenceDir) {
    log('RUNNER_REFERENCE_DIR y RUNNER_EVIDENCE_DIR no pueden ser la misma carpeta');
    process.exit(1);
  }
  log(`referencia: ${config.referenceDir}`);
}

/**
 * Perfiles de suscripción de IA: si el archivo falta o no vale, el runner no arranca. Aquí no se
 * lee ninguna credencial: solo los nombres y dónde está cada fuente.
 */
let engineProfiles: EngineProfiles = new Map();
if (config.engineProfilesFile !== null) {
  try {
    engineProfiles = await loadEngineProfiles(config.engineProfilesFile, {
      forbiddenDirs: [
        config.workDir,
        ...(config.evidenceDir === null ? [] : [config.evidenceDir]),
        // Ningún archivo de credenciales puede vivir en algo que se monta en un sandbox.
        ...(config.referenceDir === null ? [] : [config.referenceDir]),
      ],
    });
    log(`perfiles de IA: ${[...engineProfiles.keys()].join(', ') || 'ninguno'}`);
  } catch (error) {
    log(`no se pudieron cargar los perfiles de IA: ${(error as Error).message}`);
    process.exit(1);
  }
}

const reposDir = join(config.workDir, 'repos');
const mirror = new RepoMirror(reposDir, undefined, log, undefined, gitAccounts);
// Solo con el driver `fake`: ahí deja el motor simulado lo que un agente dejaría en su sandbox.
const fakeSandboxesDir = join(config.workDir, 'fake-sandboxes');
const controlPlane = new HttpControlPlane(config.baseUrl, config.token);

/**
 * Grabaciones: con `sbx`, el host real con las recetas del archivo; con `fake`, todo simulado.
 * Falla al arrancar si falta algo, en vez de aceptar grabaciones que no puede hacer.
 */
async function buildRecorder(
  settings: RunnerConfig,
  cp: ControlPlane,
): Promise<Recorder | undefined> {
  if (!settings.recording.enabled) return undefined;
  const rootDir = join(settings.workDir, 'recording');
  const baseEnv = recordingBaseEnv();
  let host: RecordingHost;
  let recipes: RecordingRecipes = {};
  let fallbackRecipe: RecordingRecipe | undefined;
  if (settings.driver === 'fake') {
    host = new FakeRecordingHost({ delayMs: Math.min(500, settings.fakeSeconds * 100) });
    // Credenciales de mentira, para que el recorrido sea el de verdad.
    const credentials = join(rootDir, 'credenciales-falsas.env');
    await mkdir(rootDir, { recursive: true });
    await writeFile(credentials, 'E2E_USER=usuario-falso@example.com\n');
    fallbackRecipe = fakeRecipe(credentials);
    if (settings.recording.recipesFile !== null) {
      recipes = await loadRecordingRecipes(settings.recording.recipesFile);
    }
  } else {
    if (process.platform !== 'darwin') throw new Error('grabar necesita macOS (simulador de iOS)');
    if (settings.recording.recipesFile === null) {
      throw new Error('RUNNER_RECORDING=1 necesita RUNNER_RECORDING_RECIPES');
    }
    recipes = await loadRecordingRecipes(settings.recording.recipesFile);
    for (const [program, args] of [
      [settings.recording.ffmpeg, ['-version']],
      [settings.recording.ffprobe, ['-version']],
      ['xcrun', ['simctl', 'help']],
    ] as const) {
      const found = await spawnProcess(program, [...args], { timeoutMs: 30_000 }).catch(() => null);
      if (found?.exitCode !== 0) throw new Error(`grabar necesita ${program} en el PATH`);
    }
    host = new HostRecordingHost(mirror);
  }
  log(
    `grabaciones: activas (${Object.keys(recipes).length} recetas${
      fallbackRecipe === undefined ? '' : ', simuladas'
    })`,
  );
  return {
    capacity: 1,
    start: (job) =>
      runRecording(job, {
        controlPlane: cp,
        host,
        recipes,
        ...(fallbackRecipe === undefined ? {} : { fallbackRecipe }),
        rootDir,
        baseEnv,
        ffmpeg: settings.recording.ffmpeg,
        ffprobe: settings.recording.ffprobe,
        evidenceDir: settings.evidenceDir,
        log,
      }),
    cleanup: () => cleanupRecordingLeftovers(host, rootDir, recipes, baseEnv, log),
  };
}

let recorder: Recorder | undefined;
try {
  recorder = await buildRecorder(config, controlPlane);
} catch (error) {
  log(`no se pudo preparar la grabación: ${(error as Error).message}`);
  process.exit(1);
}

const sbxDriver = config.driver === 'sbx' ? new SbxDriver() : undefined;

const runner = new Runner({
  controlPlane,
  ...(recorder === undefined ? {} : { recorder }),
  ...(sbxDriver !== undefined
    ? { driver: sbxDriver, repos: mirror }
    : {
        driver: new FakeSandboxDriver({
          rootDir: fakeSandboxesDir,
          cleanOnRemove: true,
          script: fakeEngineScript(config.fakeSeconds, fakeSandboxesDir, {
            artifacts: config.fakeArtifacts,
            verifyFails: config.fakeVerifyFails,
          }),
        }),
        repos: new NoRepo(reposDir),
      }),
  driverName: config.driver,
  capacity: config.capacity,
  workDir: join(config.workDir, 'runs'),
  sandbox: config.sandbox,
  evidenceDir: config.evidenceDir,
  referenceDir: config.referenceDir,
  engineProfiles,
  pollMs: config.pollMs,
  log,
});

let closing = false;
function shutdown(signal: string): void {
  if (closing) return;
  closing = true;
  log(`${signal}: deteniendo el runner`);
  runner.stop().then(
    () => process.exit(0),
    (error: unknown) => {
      log(`error al detener: ${(error as Error).message}`);
      process.exit(1);
    },
  );
}
process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});

try {
  // Sin el hook de la barrera 2 el runner no arranca: git se saltaría en silencio un hook ausente.
  if (config.driver === 'sbx') await mirror.assertHook();
  // Ni con la red de los sandboxes abierta: el driver solo suma permisos a una base cerrada.
  await sbxDriver?.assertNetworkDeniedByDefault();
  await runner.start();
  log(`runner en marcha contra ${config.baseUrl}`);
} catch (error) {
  log(`no se pudo arrancar: ${(error as Error).message}`);
  process.exit(1);
}
