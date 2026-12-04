import { spawnProcess, type ProcessRunner } from '@code-mill/sandbox';
import type { RunnerRecordingJob } from '@code-mill/core';
import type { UnpackedBundle } from '../bundle-archive.js';
import type { RepoMirror } from '../repo-mirror.js';
import { startBundleServer, type BundleRequestKind, type BundleServer } from './bundle-server.js';

export interface HostCommandOptions {
  cwd: string;
  /** Entorno completo y explícito: nunca el del runner, que lleva su token. */
  env: Readonly<Record<string, string>>;
  signal: AbortSignal;
  timeoutMs?: number;
  /** Cada línea de la salida, a medida que llega. */
  onLine?: (line: string, stream: 'stdout' | 'stderr') => void;
}

export interface BackgroundProcess {
  /** Código de salida cuando termina, solo o detenido. */
  done: Promise<number>;
  /** Lo detiene (con su grupo) y espera a que termine. */
  stop(): Promise<number>;
}

/**
 * Lo único que el módulo de grabación sabe del host: sacar el branch base, correr programas con
 * sus argumentos en lista y mirar procesos y puertos locales. Hay una versión real
 * (`HostRecordingHost`) y una falsa para las pruebas (`FakeRecordingHost`).
 */
export interface RecordingHost {
  /** Deja en `target` el código del branch base. Devuelve el commit. */
  checkoutBase(
    project: RunnerRecordingJob['project'],
    target: string,
    signal: AbortSignal,
  ): Promise<string>;
  /**
   * Deja en `target` el código del branch del requerimiento tal como está en el remoto (fase
   * 21). Devuelve el commit.
   */
  checkoutBranch(
    project: RunnerRecordingJob['project'],
    workBranch: string,
    target: string,
    signal: AbortSignal,
  ): Promise<string>;
  /**
   * Sirve a la app, en el puerto de Metro, el bundle que generó el agente en su sandbox (fase
   * 21). Falla si el puerto está ocupado.
   */
  serveBundle(
    bundle: UnpackedBundle,
    port: number,
    onRequest: (kind: BundleRequestKind, path: string) => void,
  ): Promise<BundleServer>;
  /** Corre un programa hasta que termina. Devuelve su código de salida. */
  run(argv: readonly string[], options: HostCommandOptions): Promise<number>;
  /** Arranca un programa de fondo (el servidor de JavaScript). */
  start(argv: readonly string[], options: HostCommandOptions): BackgroundProcess;
  /** Lo que responde `http://127.0.0.1:<puerto>/status`, o `null` si nadie escucha. */
  probe(port: number): Promise<string | null>;
  /** Procesos vivos cuya línea de comando contiene `needle`, sin contar al propio runner. */
  processesWith(needle: string): Promise<number[]>;
  /** Mata un proceso. No falla si ya no existe. */
  kill(pid: number): void;
}

/** Tiempo que se le da a un programa para terminar con orden (su `trap`) antes de matarlo. */
const KILL_GRACE_MS = 10_000;

function lines(onLine: HostCommandOptions['onLine'], stream: 'stdout' | 'stderr') {
  let rest = '';
  return {
    write(chunk: string) {
      const parts = (rest + chunk).split('\n');
      rest = parts.pop() ?? '';
      for (const line of parts) if (line.trim() !== '') onLine?.(line, stream);
    },
    end() {
      if (rest.trim() !== '') onLine?.(rest, stream);
      rest = '';
    },
  };
}

/**
 * El host real. Todo programa corre con `spawnProcess`: sin shell, con los argumentos en lista,
 * en un grupo de procesos propio (cortarlo corta a sus hijos: el script de la prueba lanza
 * Maestro y la grabación del simulador) y con el entorno que se le pasa. `git` solo lo invoca
 * el espejo del repo.
 */
export class HostRecordingHost implements RecordingHost {
  constructor(
    private readonly mirror: Pick<RepoMirror, 'checkoutBase' | 'checkoutBranch'>,
    private readonly spawn: ProcessRunner = spawnProcess,
  ) {}

  checkoutBase(project: RunnerRecordingJob['project'], target: string, signal: AbortSignal) {
    return this.mirror.checkoutBase(project, target, signal);
  }

  checkoutBranch(
    project: RunnerRecordingJob['project'],
    workBranch: string,
    target: string,
    signal: AbortSignal,
  ) {
    return this.mirror.checkoutBranch(project, workBranch, target, signal);
  }

  serveBundle(
    bundle: UnpackedBundle,
    port: number,
    onRequest: (kind: BundleRequestKind, path: string) => void,
  ): Promise<BundleServer> {
    return startBundleServer(bundle, port, onRequest);
  }

  async run(argv: readonly string[], options: HostCommandOptions): Promise<number> {
    const [program, ...args] = argv;
    if (program === undefined) throw new Error('comando vacío');
    const out = lines(options.onLine, 'stdout');
    const err = lines(options.onLine, 'stderr');
    const result = await spawnProcessIn(this.spawn, program, args, {
      cwd: options.cwd,
      env: options.env,
      signal: options.signal,
      processGroup: true,
      killGraceMs: KILL_GRACE_MS,
      ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      onStdout: (chunk) => {
        out.write(chunk);
      },
      onStderr: (chunk) => {
        err.write(chunk);
      },
    });
    out.end();
    err.end();
    return result;
  }

  start(argv: readonly string[], options: HostCommandOptions): BackgroundProcess {
    const own = new AbortController();
    const signal = AbortSignal.any([own.signal, options.signal]);
    const done = this.run(argv, { ...options, signal }).catch(() => 127);
    return {
      done,
      stop: () => {
        own.abort();
        return done;
      },
    };
  }

  async probe(port: number): Promise<string | null> {
    try {
      const response = await fetch(`http://127.0.0.1:${String(port)}/status`, {
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      });
      return (await response.text()).slice(0, 200);
    } catch {
      return null;
    }
  }

  async processesWith(needle: string): Promise<number[]> {
    // `-ww`: la línea de comandos entera. Sin ella, `ps` la corta al ancho de la terminal cuando
    // la salida es una, y una ruta larga de la carpeta de trabajo quedaría fuera.
    // La salida se lee línea a línea, sin guardarla: con líneas enteras, la lista de todo el
    // equipo pasa fácil de lo que `spawnProcess` guarda (256 KiB), y lo que quedara después del
    // corte (los procesos más nuevos, los de la grabación) no se encontraría ni se mataría.
    const found: number[] = [];
    const out = lines((line) => {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (match === null || !(match[2] ?? '').includes(needle)) return;
      const pid = Number(match[1]);
      if (pid !== process.pid && pid > 1) found.push(pid);
    }, 'stdout');
    const result = await this.spawn('ps', ['-A', '-ww', '-o', 'pid=,command='], {
      timeoutMs: 10_000,
      onStdout: (chunk) => {
        out.write(chunk);
      },
    });
    out.end();
    if (result.exitCode !== 0) {
      throw new Error(`ps falló (código ${String(result.exitCode)})`);
    }
    return found;
  }

  kill(pid: number): void {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ya no existe.
    }
  }
}

async function spawnProcessIn(
  spawn: ProcessRunner,
  program: string,
  args: string[],
  options: Parameters<ProcessRunner>[2],
): Promise<number> {
  try {
    return (await spawn(program, args, options)).exitCode;
  } catch (error) {
    // El programa no existe o no se puede ejecutar: como un shell, 127.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 127;
    if ((error as NodeJS.ErrnoException).code === 'EACCES') return 126;
    throw error;
  }
}
