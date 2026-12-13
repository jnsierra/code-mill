import { lstat, mkdir, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import {
  MAX_NATIVE_CHANGES,
  MAX_NATIVE_CHANGE_CHARS,
  RECORDING_LIMITS,
  type RunnerFinishRequest,
  type RunnerRecordingJob,
  compareText,
} from '@code-mill/core';
import { MAX_ARTIFACT_BYTES } from '../artifacts.js';
import {
  BundleError,
  MAX_BUNDLE_BYTES,
  unpackBundle,
  type UnpackedBundle,
} from '../bundle-archive.js';
import { RunNotOwnedError, type ControlPlane } from '../control-plane.js';
import { EventSender } from '../event-sender.js';
import { storeEvidence } from '../evidence.js';
import { finishWithRetry, uploadArtifactWithRetry, type RunningJob } from '../job.js';
import type { BundleServer } from './bundle-server.js';
import { FingerprintStore, nativeChanges, nativeFingerprint } from './fingerprint.js';
import {
  RECORDER_BUSY,
  type BackgroundProcess,
  type HostCommandOptions,
  type RecordingHost,
} from './host.js';
import {
  expandArgument,
  expandCommand,
  type RecipeValues,
  type RecordingRecipe,
  type RecordingRecipes,
} from './recipe.js';
import { InvalidTestError, resolveTestFile } from './test-file.js';

/*
 * Grabación en el host (regla 10): un paso Grabación corre en el Mac del runner una prueba de
 * Maestro del branch base, según la receta del proyecto, y devuelve el video y pantallazos como
 * artefactos de su ejecución. Lo que corre en el host es código del branch base y lo que la
 * receta dice; del plano de control solo llega el nombre de la prueba, que se valida antes de
 * ejecutar nada.
 *
 * Pase lo que pase (termina, falla, se cancela o vence) se detienen la prueba, el servidor de
 * JavaScript y la app, se matan los procesos que sigan usando la carpeta de trabajo y se borra
 * esa carpeta, antes de informar el final: el equivalente a eliminar el sandbox (regla 6).
 */

export interface RecordingEnvironment {
  controlPlane: ControlPlane;
  host: RecordingHost;
  recipes: RecordingRecipes;
  /** Solo con el driver falso: la receta de un proyecto que no tiene una propia. */
  fallbackRecipe?: RecordingRecipe;
  /** Carpeta de las grabaciones en el host: `work/<ejecución>` y la huella instalada. */
  rootDir: string;
  /**
   * Entorno base de todo proceso de la grabación, ya filtrado (`recordingBaseEnv`): sin el
   * token del runner ni nada que no haga falta.
   */
  baseEnv: Readonly<Record<string, string>>;
  ffmpeg: string;
  ffprobe: string;
  /**
   * Carpeta de evidencias del host (`RUNNER_EVIDENCE_DIR`), o `null`. Si hay, una grabación que
   * termina bien deja en ella su video y sus pantallazos (los mismos que sube).
   */
  evidenceDir?: string | null;
  log: (message: string) => void;
  /** Para las pruebas: tiempos más cortos que los de `RECORDING_LIMITS`. */
  limits?: Partial<{
    quickMs: number;
    rebuildMs: number;
    nativeBuildMs: number;
    videoSeconds: number;
    metroStartMs: number;
    maxVideoBytes: number;
  }>;
}

type StopReason = 'cancel' | 'lost' | 'timeout' | 'shutdown';

/** El paso falla por esto; el mensaje va al panel y al hilo tal cual. */
class RecordingFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RecordingFailure';
  }
}

/** Variables del runner que pasan a los procesos de una grabación. Todo lo demás se descarta. */
const INHERITED_ENV = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'DEVELOPER_DIR',
] as const;

/**
 * El entorno base de los procesos de una grabación: solo `INHERITED_ENV`. El token del runner,
 * la dirección del plano de control y cualquier otra variable del runner no llegan al código
 * del repo.
 */
export function recordingBaseEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of INHERITED_ENV) {
    const value = env[name];
    if (value !== undefined) result[name] = value;
  }
  return result;
}

/**
 * Valores del archivo de credenciales (líneas `CLAVE=valor`), para que no aparezcan en los
 * eventos. Solo se leen aquí, en el host, y nunca salen: ni a los eventos ni a los artefactos.
 */
async function secretValues(path: string): Promise<string[] | null> {
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text === null) return null;
  const values = new Set<string>();
  for (const line of text.split('\n')) {
    const match = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(.*)$/.exec(line);
    let value = (match?.[1] ?? '').trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    // Un valor muy corto taparía letras sueltas de cualquier línea; no son secretos.
    if (value.length >= 4) values.add(value);
  }
  // Primero los largos: uno puede contener a otro.
  return [...values].sort((a, b) => b.length - a.length);
}

/** Líneas de un proceso que llegan a los eventos; las demás se cuentan y se omiten. */
const MAX_LINES_PER_PROCESS = 400;
const MAX_SCREENSHOTS = 18;

/** Un archivo `.mp4` que dejó la prueba, con su fecha. */
async function findVideos(dir: string): Promise<{ path: string; mtimeMs: number }[]> {
  const found: { path: string; mtimeMs: number }[] = [];
  const walk = async (current: string, depth: number): Promise<void> => {
    if (depth > 4) return;
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path, depth + 1);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith('.mp4')) {
        found.push({ path, mtimeMs: (await stat(path)).mtimeMs });
      }
    }
  };
  await walk(dir, 0);
  return found;
}

export function runRecording(job: RunnerRecordingJob, env: RecordingEnvironment): RunningJob {
  const { controlPlane, host } = env;
  const limits = {
    quickMs: RECORDING_LIMITS.quickSeconds * 1000,
    rebuildMs: RECORDING_LIMITS.rebuildSeconds * 1000,
    nativeBuildMs: RECORDING_LIMITS.nativeBuildSeconds * 1000,
    videoSeconds: RECORDING_LIMITS.videoSeconds,
    metroStartMs: 120_000,
    maxVideoBytes: MAX_ARTIFACT_BYTES,
    ...env.limits,
  };
  const log = (message: string) => {
    env.log(`[${job.runId.slice(0, 8)}] ${message}`);
  };
  const aborter = new AbortController();
  let stopReason: StopReason | null = null;
  const stopped = (): StopReason | null => stopReason;
  let rebuilding = false;
  const stop = (reason: StopReason) => {
    if (stopReason !== null) return;
    stopReason = reason;
    log(`deteniendo la grabación: ${reason}`);
    aborter.abort();
  };
  const events = new EventSender(controlPlane, job.runId, stop, log);
  const workDir = join(env.rootDir, 'work', job.runId);
  const store = new FingerprintStore(join(env.rootDir, 'huellas.json'));
  const recipe = Object.hasOwn(env.recipes, job.project.name)
    ? env.recipes[job.project.name]
    : env.fallbackRecipe;

  // Lo que no puede aparecer en los eventos: los valores de las credenciales de pruebas.
  let secrets: string[] = [];
  const redact = (text: string): string =>
    secrets.reduce((current, secret) => current.split(secret).join('[oculto]'), text);
  const info = (text: string) => {
    events.push('log', { source: 'grabacion', text: redact(text) });
  };

  /** Tiempo máximo vigente: 10 minutos, o 40 si hay que recompilar. Cuenta desde el inicio. */
  const startedAt = Date.now();
  let timer: NodeJS.Timeout | null = null;
  const arm = (totalMs: number) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(
      () => {
        stop('timeout');
      },
      Math.max(0, startedAt + totalMs - Date.now()),
    );
  };
  /** Compila lo nativo del branch del requerimiento, con autorización: su propio tope. */
  let nativeBuilding = false;
  const currentLimitMs = () =>
    nativeBuilding ? limits.nativeBuildMs : rebuilding ? limits.rebuildMs : limits.quickMs;
  const remainingMs = () => Math.max(1000, startedAt + currentLimitMs() - Date.now());

  const background: BackgroundProcess[] = [];
  /** El servidor del bundle de una grabación del branch del requerimiento. */
  let bundleServer: BundleServer | null = null;
  /**
   * Se pone justo antes de la primera orden al host. Antes de eso (prueba inválida, sin receta o
   * sin credenciales) no se ejecutó nada, y la limpieza tampoco ejecuta nada.
   */
  let touchedHost = false;

  const execute = async (): Promise<RunnerFinishRequest> => {
    if (recipe === undefined) {
      throw new RecordingFailure(
        `El proyecto ${job.project.name} no tiene receta de grabación en este runner: no puede grabar`,
      );
    }
    const found = await secretValues(recipe.credentialsFile);
    if (found === null) {
      throw new RecordingFailure(
        `No se encuentra el archivo de credenciales de pruebas de la receta (${recipe.credentialsFile})`,
      );
    }
    secrets = found;
    const fromBranch = job.source === 'branch';

    // 1. El código del branch base, en una carpeta de trabajo propia. De él sale todo lo que
    // corre en el host: el script de la prueba, sus subflujos y, si hace falta, la app.
    await rm(workDir, { recursive: true, force: true });
    await mkdir(workDir, { recursive: true });
    const repoDir = join(workDir, 'repo');
    const results = join(workDir, 'resultados');
    const tmp = join(workDir, 'tmp');
    const output = join(workDir, 'salida');
    for (const dir of [results, tmp, output]) await mkdir(dir, { recursive: true });
    info(`grabación de ${job.test}: preparando el branch base ${job.project.defaultBranch}`);
    const commit = await host.checkoutBase(job.project, repoDir, aborter.signal);
    if (stopped() !== null) return stoppedResult();
    info(`branch base en ${commit.slice(0, 12)}`);
    /** El commit que se graba: el del base o, con `source: branch`, el del branch. */
    let recordedCommit = commit;

    // 2. La prueba: un archivo de la carpeta de pruebas del branch base. Si no, nada se ejecuta.
    // También al grabar el branch del requerimiento: la prueba, sus subflujos y el script salen
    // siempre del base, y de ese branch solo se usa el bundle (regla 10). Se resuelve antes de
    // sacar el branch, así que una prueba que solo está en él falla sin tocar nada más.
    let testPath: string;
    try {
      testPath = await resolveTestFile(repoDir, recipe.testsDir, job.test, recipe.testExtensions);
    } catch (error) {
      if (!fromBranch || !(error instanceof InvalidTestError)) throw error;
      throw new InvalidTestError(
        `${error.message}. Al grabar el branch del requerimiento la prueba sale siempre del branch base ${job.project.defaultBranch}: debe existir en él (la del branch del agente no se usa)`,
      );
    }

    // 2b. Con `source: branch`, el branch del requerimiento y el bundle que generó su agente.
    // Del branch solo se ejecuta el bundle, que se sirve como bytes. El clon del branch sirve para
    // comprobar que el bundle es de su commit y para comparar la huella de lo nativo (se leen
    // sus archivos, no se interpretan); su código nativo solo se compila con la autorización
    // dada en Slack. Nada más de ese clon corre ni se lee como prueba.
    let branchDir: string | null = null;
    let bundle: UnpackedBundle | null = null;
    if (fromBranch) {
      if (job.workBranch === null || job.bundle === null) {
        throw new RecordingFailure('La grabación del branch no dice qué branch ni qué bundle');
      }
      branchDir = join(workDir, 'branch');
      info(`branch del requerimiento ${job.workBranch}`);
      const branchCommit = await host.checkoutBranch(
        job.project,
        job.workBranch,
        branchDir,
        aborter.signal,
      );
      if (stopped() !== null) return stoppedResult();
      info(`branch del requerimiento en ${branchCommit.slice(0, 12)}`);
      recordedCommit = branchCommit;
      const archive = await controlPlane.downloadInputFile(
        job.runId,
        job.bundle.artifactId,
        MAX_BUNDLE_BYTES,
      );
      try {
        bundle = await unpackBundle(archive, join(workDir, 'bundle'));
      } catch (error) {
        if (!(error instanceof BundleError)) throw error;
        throw new RecordingFailure(`El bundle de JavaScript no se puede usar: ${error.message}`);
      }
      if (bundle.manifest.commit !== branchCommit) {
        throw new RecordingFailure(
          `El bundle de JavaScript es del commit ${bundle.manifest.commit.slice(0, 12)} y el branch ${job.workBranch} está en ${branchCommit.slice(0, 12)}: el branch cambió después de generarlo`,
        );
      }
      info(
        `bundle de JavaScript del paso "${job.bundle.step}": ${String(bundle.files.size)} archivos, commit ${bundle.manifest.commit.slice(0, 12)}`,
      );
    }

    const appDirIn = async (root: string): Promise<string> => {
      const dir = resolve(root, recipe.appDir);
      const appInfo = await lstat(dir).catch(() => null);
      if (appInfo?.isDirectory() !== true || (dir !== root && !dir.startsWith(root + sep))) {
        throw new RecordingFailure(`El repo no tiene la carpeta de la app ${recipe.appDir}`);
      }
      return dir;
    };
    const appDir = await appDirIn(repoDir);

    const state = await controlPlane.started(job.runId);
    if (state.stop) stop('cancel');
    if (stopped() !== null) return stoppedResult();

    const values: RecipeValues = {
      appId: recipe.appId,
      device: recipe.device,
      brand: recipe.brand,
      environment: recipe.environment,
      credentialsFile: recipe.credentialsFile,
      repo: repoDir,
      results,
    };
    const processEnv: Record<string, string> = {
      ...env.baseEnv,
      TMPDIR: tmp,
      ...Object.fromEntries(
        Object.entries(recipe.env).map(([key, value]) => [key, expandArgument(value, values)]),
      ),
    };
    /** Dónde corre un comando: la copia del base o, solo para compilarla, la del branch. */
    interface Place {
      repo: string;
      app: string;
    }
    const base: Place = { repo: repoDir, app: appDir };
    /** Un programa con ruta es del repo y se busca en la carpeta de la app, sin salir del repo. */
    const program = (argv: string[], place: Place = base): string[] => {
      const [first, ...rest] = argv;
      if (first === undefined) throw new RecordingFailure('La receta tiene un comando vacío');
      if (!first.includes('/')) return argv;
      const absolute = resolve(place.app, first);
      if (!absolute.startsWith(place.repo + sep)) {
        throw new RecordingFailure(`La receta nombra un programa fuera del repo: ${first}`);
      }
      return [absolute, ...rest];
    };
    const options = (
      label: string,
      extra: Partial<HostCommandOptions> = {},
    ): HostCommandOptions => {
      let count = 0;
      return {
        cwd: appDir,
        env: processEnv,
        signal: aborter.signal,
        onLine: (line, stream) => {
          count += 1;
          if (count <= MAX_LINES_PER_PROCESS) {
            events.push('log', {
              source: label,
              ...(stream === 'stderr' ? { stream } : {}),
              text: redact(line),
            });
          } else if (count === MAX_LINES_PER_PROCESS + 1) {
            info(`${label}: se omiten las líneas siguientes`);
          }
        },
        ...extra,
      };
    };
    const capture = async (
      argv: string[],
      label: string,
    ): Promise<{ code: number; out: string }> => {
      const lines: string[] = [];
      const code = await host.run(argv, {
        ...options(label),
        onLine: (line) => lines.push(line),
        timeoutMs: 60_000,
      });
      return { code, out: lines.join('\n') };
    };
    const check = () => {
      if (stopped() !== null) throw new StoppedSignal();
    };
    /** Instala dependencias y compila la app de una copia del repo, con los comandos de la receta. */
    const compile = async (place: Place, label: string): Promise<void> => {
      const placeValues = { ...values, repo: place.repo };
      for (const command of recipe.install) {
        const code = await host.run(
          program(expandCommand(command, placeValues), place),
          options(`instalar${label}`, { cwd: place.app, timeoutMs: remainingMs() }),
        );
        check();
        if (code !== 0) {
          throw new RecordingFailure(
            `No se pudieron instalar las dependencias${label} (código ${String(code)})`,
          );
        }
      }
      for (const command of recipe.build) {
        const code = await host.run(
          program(expandCommand(command, placeValues), place),
          options(`compilar${label}`, { cwd: place.app, timeoutMs: remainingMs() }),
        );
        check();
        if (code !== 0) {
          throw new RecordingFailure(`No se pudo compilar la app${label} (código ${String(code)})`);
        }
      }
    };

    // 3. El simulador de la receta, encendido. Desde aquí se ejecutan cosas en el host.
    touchedHost = true;
    const booted = await capture(['xcrun', 'simctl', 'list', 'devices', 'booted'], 'simulador');
    check();
    if (booted.code !== 0 || !booted.out.toUpperCase().includes(recipe.device.toUpperCase())) {
      throw new RecordingFailure(
        `El simulador ${recipe.device} de la receta no está encendido (xcrun simctl list devices booted)`,
      );
    }

    // 4. Huella de lo nativo: ¿sirve la app instalada? Con el branch del requerimiento, además,
    // ¿cambia lo nativo respecto del base? Eso nunca se compara con la app instalada.
    const fingerprint = await nativeFingerprint(
      repoDir,
      recipe.fingerprint,
      recipe.fingerprintExclude,
    );
    let changes: string[] = [];
    if (branchDir !== null) {
      changes = await nativeChanges(
        repoDir,
        branchDir,
        recipe.fingerprint,
        recipe.fingerprintExclude,
      );
      if (changes.length > 0 && job.nativeBuild === null) {
        // Compilar código del agente en el host exige un sí en Slack (regla 10): aquí se para,
        // sin instalar ni compilar nada, y el flujo pregunta.
        info(
          `el branch cambia lo nativo (${String(changes.length)} ${
            changes.length === 1 ? 'archivo' : 'archivos'
          }): no se compila sin autorización`,
        );
        for (const file of changes.slice(0, 30)) info(`  cambió ${file}`);
        return {
          status: 'succeeded',
          recording: {
            video: false,
            nativeChanges: changes
              .slice(0, MAX_NATIVE_CHANGES)
              .map((file) => file.slice(0, MAX_NATIVE_CHANGE_CHARS)),
            truncated: changes.length > MAX_NATIVE_CHANGES,
          },
        };
      }
    }
    // 4b. El grabador de video del simulador, libre. Si una corrida anterior lo cortó a
    // destiempo, el simulador conserva su grabación abierta y toda grabación nueva falla con
    // "already in progress": la prueba pasaría sin video. Se sabe antes de instalar, compilar o
    // correr nada del repo.
    const recorder = await host.checkRecorder(
      recipe.device,
      join(tmp, 'sonda-grabador.mp4'),
      options('grabador', { timeoutMs: 30_000 }),
    );
    check();
    if (recorder.state === 'busy') {
      throw new RecordingFailure(
        `El simulador tiene una grabación abierta de una corrida anterior; reinícialo (Device > Restart) y vuelve a lanzar${
          recorder.detail ? ` (${recorder.detail})` : ''
        }`,
      );
    }
    if (recorder.state === 'unknown') {
      info(`no se pudo comprobar el grabador del simulador (${recorder.detail}); se sigue`);
    }

    const nativeBuild = branchDir !== null && changes.length > 0 && job.nativeBuild !== null;
    const key = FingerprintStore.key(job.project.name, recipe.device, recipe.appId);
    const installed = await store.get(key);
    const container = await capture(
      ['xcrun', 'simctl', 'get_app_container', recipe.device, recipe.appId],
      'simulador',
    );
    check();
    if (nativeBuild) {
      rebuilding = true;
      nativeBuilding = true;
      arm(limits.nativeBuildMs);
      info(
        `el branch cambia lo nativo (${String(changes.length)} archivos) y ${job.nativeBuild?.approvedBy ?? ''} autorizó en Slack compilarlo en el host`,
      );
    } else {
      rebuilding = container.code !== 0 || installed !== fingerprint;
      if (rebuilding) {
        arm(limits.rebuildMs);
        info(
          container.code !== 0
            ? 'la app no está instalada en el simulador: se compila el branch base'
            : installed === null
              ? 'no hay huella de la app instalada (primera grabación en este runner): se compila el branch base'
              : 'cambió lo nativo del branch base desde la última compilación: se compila',
        );
      } else {
        info(
          branchDir === null
            ? 'lo nativo no cambió: solo se carga el JavaScript'
            : 'el branch no cambia lo nativo y la app instalada sirve: solo se carga su JavaScript',
        );
      }
    }

    // 5. El servidor de JavaScript, en un puerto que nadie más use. Del branch base, Metro; del
    // branch del requerimiento, el bundle de su sandbox, servido como archivos.
    const port = recipe.metro.port;
    if ((await host.probe(port)) !== null) {
      throw new RecordingFailure(
        `El puerto ${String(port)} ya tiene un servidor (¿un Metro abierto a mano?): deténlo antes de grabar`,
      );
    }
    if (bundle !== null) {
      let asked = false;
      let missing = 0;
      try {
        bundleServer = await host.serveBundle(bundle, port, (kind, path) => {
          if (kind === 'bundle' && !asked) {
            asked = true;
            info('la app pidió el bundle de JavaScript');
          } else if (kind === 'missing' && missing < 20) {
            missing += 1;
            info(`la app pidió ${path.slice(0, 200)}, que el servidor del bundle no tiene`);
          }
        });
      } catch (error) {
        throw new RecordingFailure(
          `No se pudo servir el bundle en el puerto ${String(port)}: ${(error as Error).message}`,
        );
      }
      bundleServer.setProjectRoot(await projectRoot(appDir));
      info(`bundle servido en el puerto ${String(port)} (sin Metro)`);
    } else {
      // Dependencias, para Metro y para compilar.
      for (const command of recipe.install) {
        const code = await host.run(
          program(expandCommand(command, values)),
          options('instalar', { timeoutMs: remainingMs() }),
        );
        check();
        if (code !== 0) {
          throw new RecordingFailure(
            `No se pudieron instalar las dependencias (código ${String(code)})`,
          );
        }
      }
      const metro = host.start(
        program(expandCommand(recipe.metro.command, values)),
        options('metro'),
      );
      background.push(metro);
      const metroState = { exited: false };
      void metro.done.then(() => {
        metroState.exited = true;
      });
      const metroDeadline = Date.now() + limits.metroStartMs;
      for (;;) {
        check();
        const status = await host.probe(port);
        if (status?.includes('packager-status:running') === true) break;
        if (metroState.exited)
          throw new RecordingFailure('El servidor de JavaScript terminó al arrancar');
        if (Date.now() > metroDeadline) {
          throw new RecordingFailure(
            `El servidor de JavaScript no respondió en el puerto ${String(port)} a tiempo`,
          );
        }
        await sleep(500, aborter.signal);
      }
      info(`servidor de JavaScript listo en el puerto ${String(port)}`);
    }

    // 6. Compilar. Lo nativo del branch, solo con la autorización; si no, el base, solo si la
    // app instalada no es la suya.
    if (nativeBuild && branchDir !== null) {
      // La app instalada deja de ser la del base: hasta reinstalarla, no se sabe cuál es.
      await store.set(key, null);
      const branchApp: Place = { repo: branchDir, app: await appDirIn(branchDir) };
      bundleServer?.setProjectRoot(await projectRoot(branchApp.app));
      await compile(branchApp, ' del branch');
      bundleServer?.setProjectRoot(await projectRoot(appDir));
      info('app del branch del requerimiento compilada e instalada');
    } else if (rebuilding) {
      // La app instalada va a cambiar: hasta que la compilación termine bien, no se sabe cuál es.
      await store.set(key, null);
      if (bundle !== null) {
        await compile(base, '');
      } else {
        // Con Metro las dependencias ya están instaladas.
        for (const command of recipe.build) {
          const code = await host.run(
            program(expandCommand(command, values)),
            options('compilar', { timeoutMs: remainingMs() }),
          );
          check();
          if (code !== 0) {
            throw new RecordingFailure(`No se pudo compilar la app (código ${String(code)})`);
          }
        }
      }
      await store.set(key, fingerprint);
      info('app compilada e instalada');
    }

    // 7. La prueba: el ingreso y la prueba, con su video. Corre siempre en la copia del base.
    info(`corriendo la prueba ${job.test}`);
    /** La salida de la prueba dijo que el grabador del simulador estaba ocupado. */
    let recorderBusySeen = false;
    const testOptions = options('prueba', { timeoutMs: remainingMs() });
    const testCode = await host.run(
      program(expandCommand(recipe.test.command, { ...values, test: testPath })),
      {
        ...testOptions,
        onLine: (line, stream) => {
          if (RECORDER_BUSY.test(line)) recorderBusySeen = true;
          testOptions.onLine?.(line, stream);
        },
      },
    );
    check();
    await stopApp(recipe.device, recipe.appId, processEnv, appDir);

    try {
      // 8. Video y pantallazos.
      const videoDir = expandArgument(recipe.test.videoDir, values);
      const excluded = new Set(recipe.test.excludeVideos);
      const videos = (await findVideos(videoDir))
        .filter((video) => !excluded.has(basename(video.path)))
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      const failure =
        testCode === 0 ? null : `La prueba ${job.test} falló (código ${String(testCode)})`;
      const [video] = videos;
      if (video === undefined) {
        throw new RecordingFailure(failure ?? noVideoMessage(job.test, recorderBusySeen));
      }
      if (videos.length > 1)
        info(`la prueba dejó ${String(videos.length)} videos: se toma el último`);
      const media = await prepareVideo(video.path, output, options, check);
      const shots = await screenshots(media, output, recipe.screenshotEverySeconds, options, check);
      const retry = { stopped, log };
      await uploadArtifactWithRetry(
        controlPlane,
        job.runId,
        'grabacion.mp4',
        await readFile(media),
        retry,
      );
      info(`artefacto: grabacion.mp4 (${String((await stat(media)).size)} bytes)`);
      for (const shot of shots) {
        await uploadArtifactWithRetry(
          controlPlane,
          job.runId,
          basename(shot),
          await readFile(shot),
          retry,
        );
      }
      if (shots.length > 0) info(`artefactos: ${String(shots.length)} pantallazos`);
      if (failure !== null) throw new RecordingFailure(failure);
      // La prueba pasó: el mismo video y los mismos pantallazos, a la carpeta de evidencias.
      if (env.evidenceDir != null && stopped() === null) {
        await keepEvidence(env.evidenceDir, recordedCommit, media, shots);
      }
    } finally {
      // 9. Tras compilar lo nativo del branch, se vuelve a instalar la app del base, haya
      // pasado o no la prueba, para que la siguiente grabación parta de un estado conocido.
      // Cancelada o vencida no: la huella guardada queda vacía y la siguiente compila.
      if (nativeBuild && stopped() === null) await reinstallBase(compile, base, key, fingerprint);
    }
    return {
      status: 'succeeded',
      recording: {
        video: true,
        nativeChanges: nativeBuild ? changes.slice(0, MAX_NATIVE_CHANGES) : [],
        truncated: nativeBuild && changes.length > MAX_NATIVE_CHANGES,
      },
    };
  };

  /**
   * Copia la evidencia de una grabación que terminó bien. Solo lo que se subió como artefacto:
   * nunca un video de `excludeVideos` ni nada del archivo de credenciales. Si falla, la
   * grabación vale igual y queda un aviso.
   */
  const keepEvidence = async (
    root: string,
    recordedCommit: string,
    video: string,
    shots: readonly string[],
  ): Promise<void> => {
    try {
      const target = await storeEvidence({
        root,
        project: job.project.name,
        test: job.test,
        commit: recordedCommit,
        origin: job.source,
        branch: job.source === 'branch' ? job.workBranch : job.project.defaultBranch,
        runId: job.runId,
        video,
        screenshots: shots.map((shot) => ({ path: shot, name: basename(shot) })),
      });
      info(`evidencia guardada en el host: ${target}`);
    } catch (error) {
      events.push('log', {
        source: 'grabacion',
        level: 'warn',
        text: redact(`no se pudo guardar la evidencia en el host: ${(error as Error).message}`),
      });
    }
  };

  /** Vuelve a dejar la app del branch base en el simulador. Si no puede, la siguiente compila. */
  const reinstallBase = async (
    compile: (place: { repo: string; app: string }, label: string) => Promise<void>,
    base: { repo: string; app: string },
    key: string,
    fingerprint: string,
  ): Promise<void> => {
    if (recipe === undefined) return;
    info('reinstalando la app del branch base');
    // Mientras tanto la app no carga el bundle del branch.
    bundleServer?.setServing(false);
    bundleServer?.setProjectRoot(await projectRoot(base.app));
    try {
      await compile(base, ' del branch base');
      await stopApp(recipe.device, recipe.appId, env.baseEnv, base.app);
      await store.set(key, fingerprint);
      info('app del branch base reinstalada');
    } catch (error) {
      if (error instanceof StoppedSignal) throw error;
      events.push('log', {
        source: 'grabacion',
        level: 'warn',
        text: redact(
          `no se pudo reinstalar la app del branch base (${(error as Error).message}): la siguiente grabación la compila`,
        ),
      });
    }
  };

  /** Recorta a 5 minutos y, si pesa más del tope, recomprime una vez. */
  const prepareVideo = async (
    source: string,
    output: string,
    options: (label: string) => HostCommandOptions,
    check: () => void,
  ): Promise<string> => {
    let current = source;
    const lines: string[] = [];
    await host.run(
      [
        env.ffprobe,
        '-v',
        'error',
        '-show_entries',
        'format=duration',
        '-of',
        'default=noprint_wrappers=1:nokey=1',
        '--',
        current,
      ],
      { ...options('ffprobe'), onLine: (line) => lines.push(line), timeoutMs: 60_000 },
    );
    check();
    const duration = Number(lines[0] ?? 'NaN');
    if (Number.isFinite(duration) && duration > limits.videoSeconds) {
      const cut = join(output, 'recortado.mp4');
      const code = await host.run(
        [
          env.ffmpeg,
          '-nostdin',
          '-y',
          '-loglevel',
          'error',
          '-i',
          current,
          '-t',
          String(limits.videoSeconds),
          '-c',
          'copy',
          cut,
        ],
        { ...options('ffmpeg'), timeoutMs: 120_000 },
      );
      check();
      if (code !== 0)
        throw new RecordingFailure(`No se pudo recortar el video (código ${String(code)})`);
      info(
        `el video duraba ${String(Math.round(duration))} s: se recortó a ${String(limits.videoSeconds)} s`,
      );
      current = cut;
    }
    const size = (await stat(current)).size;
    if (size <= limits.maxVideoBytes) return current;
    const smaller = join(output, 'recomprimido.mp4');
    info(`el video pesa ${mib(size)}: se recomprime una vez`);
    const code = await host.run(
      [
        env.ffmpeg,
        '-nostdin',
        '-y',
        '-loglevel',
        'error',
        '-i',
        current,
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '30',
        '-vf',
        'scale=trunc(iw/4)*2:-2',
        '-an',
        '-movflags',
        '+faststart',
        smaller,
      ],
      { ...options('ffmpeg'), timeoutMs: 10 * 60_000 },
    );
    check();
    if (code !== 0)
      throw new RecordingFailure(`No se pudo recomprimir el video (código ${String(code)})`);
    const after = (await stat(smaller).catch(() => null))?.size ?? Infinity;
    if (after > limits.maxVideoBytes) {
      throw new RecordingFailure(
        `El video pesa ${mib(after)} aun recomprimido, y el máximo es ${mib(limits.maxVideoBytes)}: no se entrega`,
      );
    }
    info(`video recomprimido: ${mib(after)}`);
    return smaller;
  };

  /** Pantallazos a intervalos, sacados del video de la prueba (nunca del ingreso). */
  const screenshots = async (
    video: string,
    output: string,
    every: number,
    options: (label: string) => HostCommandOptions,
    check: () => void,
  ): Promise<string[]> => {
    const dir = join(output, 'pantallazos');
    await mkdir(dir, { recursive: true });
    const code = await host.run(
      [
        env.ffmpeg,
        '-nostdin',
        '-y',
        '-loglevel',
        'error',
        '-i',
        video,
        '-vf',
        `fps=1/${String(every)}`,
        '-frames:v',
        String(MAX_SCREENSHOTS),
        join(dir, 'pantalla-%02d.png'),
      ],
      { ...options('ffmpeg'), timeoutMs: 120_000 },
    );
    check();
    if (code !== 0) {
      info(`no se pudieron sacar los pantallazos (código ${String(code)})`);
      return [];
    }
    const names = (await readdir(dir).catch(() => []))
      .filter((name) => /^pantalla-\d{2}\.png$/.test(name))
      .sort(compareText)
      .slice(0, MAX_SCREENSHOTS);
    const files: string[] = [];
    for (const name of names) {
      const path = join(dir, name);
      const found = await lstat(path);
      if (found.isFile() && found.size <= MAX_ARTIFACT_BYTES) files.push(path);
    }
    return files;
  };

  /** Cierra la app en el simulador. No falla: es limpieza. */
  const stopApp = async (
    device: string,
    appId: string,
    processEnv: Readonly<Record<string, string>>,
    cwd: string,
  ): Promise<void> => {
    await host
      .run(['xcrun', 'simctl', 'terminate', device, appId], {
        cwd,
        env: processEnv,
        signal: AbortSignal.timeout(30_000),
        timeoutMs: 30_000,
      })
      .catch(() => undefined);
  };

  const stoppedResult = (): RunnerFinishRequest =>
    stopped() === 'timeout'
      ? {
          status: 'timed_out',
          error: `La grabación superó su tiempo máximo (${String(
            Math.round(currentLimitMs() / 60_000),
          )} min ${
            nativeBuilding
              ? 'compilando el branch y reinstalando el base'
              : rebuilding
                ? 'con recompilar'
                : 'sin recompilar'
          })`,
        }
      : { status: 'cancelled' };

  /** Limpieza garantizada: procesos, app y carpeta. */
  const cleanup = async (): Promise<void> => {
    await Promise.all(background.map((process) => process.stop().catch(() => 0)));
    await bundleServer?.stop().catch(() => undefined);
    if (recipe !== undefined && touchedHost) {
      await stopApp(recipe.device, recipe.appId, env.baseEnv, '/');
      await killLeftovers(host, workDir);
    }
    await rm(workDir, { recursive: true, force: true }).catch((error: unknown) => {
      log(`no se pudo borrar la carpeta de la grabación: ${(error as Error).message}`);
    });
  };

  const run = async (): Promise<void> => {
    arm(limits.quickMs);
    let result: RunnerFinishRequest;
    try {
      result = await execute();
    } catch (error) {
      if (error instanceof RunNotOwnedError) stopReason = 'lost';
      if (stopped() === 'cancel' || stopped() === 'timeout') {
        result = stoppedResult();
      } else if (error instanceof RecordingFailure || error instanceof InvalidTestError) {
        result = { status: 'failed', error: redact(error.message) };
      } else {
        result = {
          status: 'failed',
          error: redact(`Falló la grabación en el runner: ${(error as Error).message}`),
        };
      }
      if (result.status === 'failed') log(result.error ?? '');
    } finally {
      if (timer) clearTimeout(timer);
    }
    // Antes de informar el final: nada de la grabación sigue corriendo.
    aborter.abort();
    await cleanup();

    if (stopped() === 'lost') {
      log('la grabación ya no es de este runner; no se informa nada más');
      return;
    }
    try {
      await events.close();
      if (stopped() === 'shutdown') {
        await controlPlane.release(job.runId);
        log('devuelta a la cola');
      } else {
        // Con reintentos: si no se pudiera informar, la grabación volvería a la cola y se
        // repetiría entera.
        await finishWithRetry(controlPlane, job.runId, result, log);
        log(`grabación terminada: ${result.status}`);
      }
    } catch (error) {
      log(`no se pudo cerrar la grabación: ${(error as Error).message}`);
    }
  };

  return { runId: job.runId, stop, done: run() };
}

/**
 * La prueba pasó y no hay video. Casi siempre es el grabador del simulador ocupado por una
 * grabación que quedó abierta: el script lo ignora y la prueba sigue sin grabar.
 */
export function noVideoMessage(test: string, recorderBusySeen: boolean): string {
  return recorderBusySeen
    ? `La prueba ${test} pasó pero no dejó video: el grabador del simulador está ocupado por una grabación abierta de una corrida anterior (la salida de la prueba dice "already in progress"); reinicia el simulador (Device > Restart) y vuelve a lanzar`
    : `La prueba ${test} pasó pero no dejó video. Causa probable: el grabador del simulador está ocupado por una grabación que quedó abierta (busca "already in progress" en el log de la prueba); si es así, reinicia el simulador (Device > Restart) y vuelve a lanzar`;
}

/** Se detuvo a propósito: `run` lo convierte en `cancelled` o `timed_out`. */
class StoppedSignal extends Error {
  constructor() {
    super('detenida');
    this.name = 'StoppedSignal';
  }
}

/**
 * La carpeta de la app como la ve `react-native run-ios`: su `process.cwd()`, sin enlaces. La
 * compara con la cabecera de `/status`; si no coincide, abriría otro Metro por su cuenta.
 */
async function projectRoot(dir: string): Promise<string> {
  return realpath(dir).catch(() => dir);
}

/** Mata todo proceso del host que siga usando la carpeta de trabajo de una grabación. */
export async function killLeftovers(host: RecordingHost, dir: string): Promise<number> {
  const pids = await host.processesWith(dir).catch(() => []);
  for (const pid of pids) host.kill(pid);
  return pids.length;
}

/**
 * Al arrancar el runner: si quedó algo de una grabación anterior (el runner murió a mitad),
 * se matan sus procesos, se cierra la app de cada receta y se borra la carpeta de trabajo.
 */
export async function cleanupRecordingLeftovers(
  host: RecordingHost,
  rootDir: string,
  recipes: RecordingRecipes,
  baseEnv: Readonly<Record<string, string>>,
  log: (message: string) => void,
): Promise<void> {
  const work = join(rootDir, 'work');
  const leftovers = await readdir(work).catch(() => []);
  const killed = await killLeftovers(host, `${work}${sep}`);
  if (leftovers.length === 0 && killed === 0) return;
  log(
    `restos de una grabación anterior: ${String(killed)} procesos, ${String(leftovers.length)} carpetas`,
  );
  for (const recipe of Object.values(recipes)) {
    await host
      .run(['xcrun', 'simctl', 'terminate', recipe.device, recipe.appId], {
        cwd: '/',
        env: baseEnv,
        signal: AbortSignal.timeout(30_000),
        timeoutMs: 30_000,
      })
      .catch(() => 0);
  }
  await rm(work, { recursive: true, force: true });
}

function mib(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} MiB`;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
  });
}
