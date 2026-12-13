import { rm } from 'node:fs/promises';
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

/** Lo que se sabe del grabador de video del simulador antes de la prueba. */
export type RecorderState =
  | { state: 'free' }
  /** Ya hay una grabación abierta en el simulador (quedó de una corrida cortada a destiempo). */
  | { state: 'busy'; detail: string }
  /** La sonda falló por otro motivo: no se sabe, y la grabación sigue. */
  | { state: 'unknown'; detail: string };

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
  /**
   * Comprueba que el grabador de video del simulador esté libre: arranca un momento
   * `simctl io <udid> recordVideo` a `file` (dentro de la carpeta de trabajo), lo detiene con
   * SIGINT y borra el archivo. Si sale con "already in progress" (código 16), hay una grabación
   * abierta de una corrida anterior y la prueba no dejaría video.
   */
  checkRecorder(device: string, file: string, options: HostCommandOptions): Promise<RecorderState>;
  /** Lo que responde `http://127.0.0.1:<puerto>/status`, o `null` si nadie escucha. */
  probe(port: number): Promise<string | null>;
  /** Procesos vivos cuya línea de comando contiene `needle`, sin contar al propio runner. */
  processesWith(needle: string): Promise<number[]>;
  /** Mata un proceso. No falla si ya no existe. */
  kill(pid: number): void;
}

/** Tiempo que se le da a un programa para terminar con orden (su `trap`) antes de matarlo. */
const KILL_GRACE_MS = 10_000;
/**
 * La señal con que se pide terminar a todo programa de una grabación: SIGINT, como un Ctrl-C en
 * la terminal, para la que están hechos los scripts del proyecto, Metro, yarn y ffmpeg. No
 * SIGTERM: le llega a todo el grupo, y `simctl io recordVideo` (que el script lanza de fondo)
 * solo cierra la grabación dentro del simulador con SIGINT; con SIGTERM muere y la deja
 * abierta, y desde entonces toda grabación del simulador falla con "already in progress".
 */
const GRACE_SIGNAL = 'SIGINT';
/** Cuánto graba la sonda del grabador si no avisa antes de que empezó. */
const RECORDER_PROBE_MS = 1500;
/** Lo que dice `simctl io recordVideo` cuando el simulador ya tiene una grabación abierta. */
export const RECORDER_BUSY = /already in progress|Resource busy/i;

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
      graceSignal: GRACE_SIGNAL,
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

  async checkRecorder(
    device: string,
    file: string,
    options: HostCommandOptions,
  ): Promise<RecorderState> {
    const own = new AbortController();
    const output: string[] = [];
    // Se detiene en cuanto dice que empezó a grabar o, si no lo dice, al rato. Con SIGINT, como
    // todo (`run`): así cierra su grabación; el SIGKILL de los 10 s queda de respaldo.
    const timer = setTimeout(() => {
      own.abort();
    }, RECORDER_PROBE_MS);
    let code: number;
    try {
      code = await this.run(
        ['xcrun', 'simctl', 'io', device, 'recordVideo', '--codec', 'h264', '--force', file],
        {
          ...options,
          signal: AbortSignal.any([own.signal, options.signal]),
          timeoutMs: 30_000,
          onLine: (line, stream) => {
            output.push(line);
            options.onLine?.(line, stream);
            if (/recording started/i.test(line)) own.abort();
          },
        },
      );
    } finally {
      clearTimeout(timer);
      await rm(file, { force: true }).catch(() => undefined);
    }
    const detail = (output.at(-1) ?? '').slice(0, 300);
    if (code === 16 || output.some((line) => RECORDER_BUSY.test(line))) {
      return { state: 'busy', detail };
    }
    // Si no cerró con SIGINT y hubo que matarlo, la sonda misma pudo dejar la grabación abierta.
    if (own.signal.aborted && code === 137) {
      return { state: 'busy', detail: 'la comprobación no cerró con SIGINT y hubo que matarla' };
    }
    if (own.signal.aborted) return { state: 'free' };
    return { state: 'unknown', detail: `código ${String(code)}${detail ? `: ${detail}` : ''}` };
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
      const entry = parsePsLine(line);
      if (!entry?.command.includes(needle)) return;
      if (entry.pid !== process.pid && entry.pid > 1) found.push(entry.pid);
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

/**
 * Una línea de `ps -o pid=,command=`: el pid (con espacios delante, porque `ps` lo alinea), espacio
 * y la línea de comandos. `null` si la línea no tiene esa forma.
 */
export function parsePsLine(line: string): { pid: number; command: string } | null {
  const text = line.trimStart();
  const space = text.search(/\s/);
  if (space <= 0) return null;
  const digits = text.slice(0, space);
  if (!/^\d+$/.test(digits)) return null;
  return { pid: Number(digits), command: text.slice(space).trimStart() };
}
