import { lstat, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises';
import { basename, join, resolve, sep } from 'node:path';
import {
  RECORDING_LIMITS,
  type RunnerFinishRequest,
  type RunnerRecordingJob,
} from '@code-mill/core';
import { MAX_ARTIFACT_BYTES } from '../artifacts.js';
import { RunNotOwnedError, type ControlPlane } from '../control-plane.js';
import { EventSender } from '../event-sender.js';
import { finishWithRetry, type RunningJob } from '../job.js';
import { FingerprintStore, nativeFingerprint } from './fingerprint.js';
import type { BackgroundProcess, HostCommandOptions, RecordingHost } from './host.js';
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
  log: (message: string) => void;
  /** Para las pruebas: tiempos más cortos que los de `RECORDING_LIMITS`. */
  limits?: Partial<{
    quickMs: number;
    rebuildMs: number;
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
  const remainingMs = () =>
    Math.max(1000, startedAt + (rebuilding ? limits.rebuildMs : limits.quickMs) - Date.now());

  const background: BackgroundProcess[] = [];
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

    // 1. El código del branch base, en una carpeta de trabajo propia.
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

    // 2. La prueba: un archivo de la carpeta de pruebas. Si no, nada se ejecuta.
    const testPath = await resolveTestFile(
      repoDir,
      recipe.testsDir,
      job.test,
      recipe.testExtensions,
    );
    const appDir = resolve(repoDir, recipe.appDir);
    const appInfo = await lstat(appDir).catch(() => null);
    if (
      appInfo?.isDirectory() !== true ||
      (appDir !== repoDir && !appDir.startsWith(repoDir + sep))
    ) {
      throw new RecordingFailure(`El repo no tiene la carpeta de la app ${recipe.appDir}`);
    }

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
    /** Un programa con ruta es del repo y se busca en la carpeta de la app, sin salir del repo. */
    const program = (argv: string[]): string[] => {
      const [first, ...rest] = argv;
      if (first === undefined) throw new RecordingFailure('La receta tiene un comando vacío');
      if (!first.includes('/')) return argv;
      const absolute = resolve(appDir, first);
      if (!absolute.startsWith(repoDir + sep)) {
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

    // 3. El simulador de la receta, encendido. Desde aquí se ejecutan cosas en el host.
    touchedHost = true;
    const booted = await capture(['xcrun', 'simctl', 'list', 'devices', 'booted'], 'simulador');
    check();
    if (booted.code !== 0 || !booted.out.toUpperCase().includes(recipe.device.toUpperCase())) {
      throw new RecordingFailure(
        `El simulador ${recipe.device} de la receta no está encendido (xcrun simctl list devices booted)`,
      );
    }

    // 4. Huella de lo nativo: ¿sirve la app instalada?
    const fingerprint = await nativeFingerprint(
      repoDir,
      recipe.fingerprint,
      recipe.fingerprintExclude,
    );
    const key = FingerprintStore.key(job.project.name, recipe.device, recipe.appId);
    const installed = await store.get(key);
    const container = await capture(
      ['xcrun', 'simctl', 'get_app_container', recipe.device, recipe.appId],
      'simulador',
    );
    check();
    rebuilding = container.code !== 0 || installed !== fingerprint;
    if (rebuilding) {
      arm(limits.rebuildMs);
      info(
        container.code !== 0
          ? 'la app no está instalada en el simulador: se compila'
          : installed === null
            ? 'no hay huella de la app instalada (primera grabación en este runner): se compila'
            : 'cambió lo nativo desde la última compilación: se compila',
      );
    } else {
      info('lo nativo no cambió: solo se carga el JavaScript');
    }

    // 5. Dependencias.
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

    // 6. El servidor de JavaScript, en un puerto que nadie más use.
    const port = recipe.metro.port;
    if ((await host.probe(port)) !== null) {
      throw new RecordingFailure(
        `El puerto ${String(port)} ya tiene un servidor (¿un Metro abierto a mano?): deténlo antes de grabar`,
      );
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

    // 7. Recompilar, solo si cambió la huella.
    if (rebuilding) {
      // La app instalada va a cambiar: hasta que la compilación termine bien, no se sabe cuál es.
      await store.set(key, null);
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
      await store.set(key, fingerprint);
      info('app compilada e instalada');
    }

    // 8. La prueba: el ingreso y la prueba, con su video.
    info(`corriendo la prueba ${job.test}`);
    const testCode = await host.run(
      program(expandCommand(recipe.test.command, { ...values, test: testPath })),
      options('prueba', { timeoutMs: remainingMs() }),
    );
    check();
    await stopApp(recipe.device, recipe.appId, processEnv, appDir);

    // 9. Video y pantallazos.
    const videoDir = expandArgument(recipe.test.videoDir, values);
    const excluded = new Set(recipe.test.excludeVideos);
    const videos = (await findVideos(videoDir))
      .filter((video) => !excluded.has(basename(video.path)))
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    const failure =
      testCode === 0 ? null : `La prueba ${job.test} falló (código ${String(testCode)})`;
    const [video] = videos;
    if (video === undefined) {
      throw new RecordingFailure(failure ?? `La prueba ${job.test} no dejó video`);
    }
    if (videos.length > 1)
      info(`la prueba dejó ${String(videos.length)} videos: se toma el último`);
    const media = await prepareVideo(video.path, output, options, check);
    const shots = await screenshots(media, output, recipe.screenshotEverySeconds, options, check);
    await controlPlane.uploadArtifact(job.runId, 'grabacion.mp4', await readFile(media));
    info(`artefacto: grabacion.mp4 (${String((await stat(media)).size)} bytes)`);
    for (const shot of shots) {
      await controlPlane.uploadArtifact(job.runId, basename(shot), await readFile(shot));
    }
    if (shots.length > 0) info(`artefactos: ${String(shots.length)} pantallazos`);
    if (failure !== null) throw new RecordingFailure(failure);
    return { status: 'succeeded' };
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
      .sort()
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
            Math.round((rebuilding ? limits.rebuildMs : limits.quickMs) / 60_000),
          )} min ${rebuilding ? 'con' : 'sin'} recompilar)`,
        }
      : { status: 'cancelled' };

  /** Limpieza garantizada: procesos, app y carpeta. */
  const cleanup = async (): Promise<void> => {
    await Promise.all(background.map((process) => process.stop().catch(() => 0)));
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

/** Se detuvo a propósito: `run` lo convierte en `cancelled` o `timed_out`. */
class StoppedSignal extends Error {
  constructor() {
    super('detenida');
    this.name = 'StoppedSignal';
  }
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
