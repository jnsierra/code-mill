import { spawn } from 'node:child_process';
import { posix } from 'node:path';
import type { ExecOptions, ExecResult, SandboxDriver, SandboxInfo, SandboxSpec } from './driver.js';

/** Resultado de un proceso del host. */
export interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface ProcessOptions {
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  /** Milisegundos tras los que el proceso se mata. Sin valor, no hay tope. */
  timeoutMs?: number;
  /** Para cortar el proceso desde fuera. */
  signal?: AbortSignal;
  /** Carpeta de trabajo del proceso. */
  cwd?: string;
  /**
   * Entorno completo del proceso. Sin valor hereda el del runner, que lleva su token: para
   * código de un repo hay que pasar uno explícito y mínimo.
   */
  env?: Readonly<Record<string, string>>;
  /**
   * `true`: el proceso arranca en un grupo propio, y cortarlo corta también a sus hijos (un
   * script que lanza otros programas). Al terminar el principal, lo que quede del grupo se mata.
   */
  processGroup?: boolean;
  /**
   * Al cortar (señal o tope), primero se pide terminar con `graceSignal` y, si en este tiempo no
   * terminó, se mata con SIGKILL. Sin valor, SIGKILL directo. Le da a un script la ocasión de
   * correr su limpieza (`trap`). En grupo, durante la gracia lo que quede del grupo no se mata
   * al terminar el principal: tiene el resto de la gracia para cerrar (lo que el script lanzó de
   * fondo, como una grabación del simulador que solo se cierra bien con SIGINT).
   */
  killGraceMs?: number;
  /** La señal con que se pide terminar durante la gracia. Por defecto, SIGTERM. */
  graceSignal?: NodeJS.Signals;
}

/** Ejecuta un programa del host con sus argumentos en lista. Las pruebas lo sustituyen. */
export type ProcessRunner = (
  command: string,
  args: readonly string[],
  options?: ProcessOptions,
) => Promise<ProcessResult>;

const MAX_CAPTURE = 256 * 1024;

/**
 * `spawn` sin shell: cada argumento llega al programa tal cual, sin que nada lo interprete.
 * La entrada estándar queda cerrada (equivale a `</dev/null`).
 */
export const spawnProcess: ProcessRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const group = options.processGroup === true;
    const child = spawn(command, [...args], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.env === undefined ? {} : { env: { ...options.env } }),
      detached: group,
    });
    /** Envía una señal al proceso, o a todo su grupo. Si ya no existe, no pasa nada. */
    const send = (signal: NodeJS.Signals) => {
      try {
        if (group && child.pid !== undefined) process.kill(-child.pid, signal);
        else child.kill(signal);
      } catch {
        // Ya terminó.
      }
    };
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (options.onStdout) options.onStdout(chunk);
      else if (stdout.length < MAX_CAPTURE) stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      options.onStderr?.(chunk);
      if (stderr.length < MAX_CAPTURE) stderr += chunk;
    });
    let grace: NodeJS.Timeout | null = null;
    /** Corte con gracia en curso: desde la primera señal hasta el final. */
    let graceful = false;
    const kill = () => {
      if (options.killGraceMs === undefined || options.killGraceMs <= 0) {
        send('SIGKILL');
        return;
      }
      if (graceful) return;
      graceful = true;
      send(options.graceSignal ?? 'SIGTERM');
      grace = setTimeout(() => {
        send('SIGKILL');
      }, options.killGraceMs);
    };
    const timer = options.timeoutMs === undefined ? null : setTimeout(kill, options.timeoutMs);
    options.signal?.addEventListener('abort', kill, { once: true });
    if (options.signal?.aborted === true) kill();
    child.on('error', (error) => {
      if (timer) clearTimeout(timer);
      if (grace) clearTimeout(grace);
      reject(error);
    });
    // Lo que el principal dejó corriendo en su grupo no sigue vivo: además, mientras viva
    // tendría abierta la salida y `close` no llegaría nunca. Durante un corte con gracia no se
    // mata en el acto: el resto del grupo tiene lo que quede de la gracia, y el SIGKILL llega
    // al vencerla.
    child.on('exit', () => {
      if (group && !graceful) send('SIGKILL');
    });
    child.on('close', (code, signal) => {
      const finish = () => {
        if (timer) clearTimeout(timer);
        if (grace) clearTimeout(grace);
        options.signal?.removeEventListener('abort', kill);
        // Muerto por una señal: 128 + número, como hace un shell. SIGKILL es 137.
        resolve({
          exitCode: code ?? (signal === 'SIGKILL' ? 137 : signal === 'SIGINT' ? 130 : 143),
          stdout,
          stderr,
        });
      };
      // En un corte con gracia, no se da por terminado hasta que el grupo entero terminó (o
      // vence la gracia y se mata): quien espera puede limpiar después sin cortar a nadie.
      if (group && graceful && child.pid !== undefined) {
        void waitGroupGone(child.pid, (options.killGraceMs ?? 0) + 2000).then(finish);
      } else {
        finish();
      }
    });
  });

/** Espera a que no quede ningún proceso del grupo, hasta `maxMs`. */
async function waitGroupGone(pgid: number, maxMs: number): Promise<void> {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    try {
      process.kill(-pgid, 0);
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

export class SbxError extends Error {
  constructor(
    action: string,
    readonly result: ProcessResult,
  ) {
    const detail = (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' ');
    super(`sbx ${action} falló (código ${result.exitCode}): ${detail}`);
    this.name = 'SbxError';
  }
}

/** Lo que `sbx` acepta como nombre y que además es seguro como argumento. */
const SANDBOX_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const NETWORK_HOST = /^(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/;
const MEMORY = /^\d{1,4}[mg]$/;

function assertName(name: string): void {
  if (!SANDBOX_NAME.test(name)) throw new Error(`nombre de sandbox inválido: ${name}`);
}

function assertSandboxPath(path: string): void {
  if (!path.startsWith('/') || path.includes(':') || posix.normalize(path) !== path) {
    throw new Error(`ruta de sandbox inválida: ${path}`);
  }
}

function assertHostPath(path: string): void {
  // Con dos puntos `sbx cp` lo leería como SANDBOX:RUTA; con guion, como una opción.
  if (!path.startsWith('/') || path.includes(':'))
    throw new Error(`ruta del host inválida: ${path}`);
}

/**
 * Una carpeta de solo lectura como workspace extra de `sbx create` (`PATH:TARGET:ro`). Las dos
 * rutas absolutas, normalizadas y sin dos puntos: `sbx` parte el argumento por ellos.
 */
function readOnlyWorkspace(mount: { hostPath: string; sandboxPath: string }): string {
  assertHostPath(mount.hostPath);
  if (posix.normalize(mount.hostPath) !== mount.hostPath || mount.hostPath === '/') {
    throw new Error(`ruta del host inválida: ${mount.hostPath}`);
  }
  assertSandboxPath(mount.sandboxPath);
  if (mount.sandboxPath === '/') throw new Error(`ruta de sandbox inválida: ${mount.sandboxPath}`);
  return `${mount.hostPath}:${mount.sandboxPath}:ro`;
}

export interface SbxDriverOptions {
  /** Ejecutable de `sbx`. Por defecto, el del PATH. */
  binary?: string;
  run?: ProcessRunner;
  /** Tope para crear un sandbox; la primera vez descarga la imagen del motor. */
  createTimeoutMs?: number;
}

const SHORT_TIMEOUT_MS = 120_000;
/** Tras eliminar un sandbox, lo que se espera a que su `sbx exec` del host termine solo. */
const EXEC_GRACE_MS = 10_000;

/**
 * Sandboxes de Docker Sandboxes, manejados con el CLI `sbx`. Cada llamada es un proceso con
 * sus argumentos en lista; ningún valor pasa por un shell del host.
 */
export class SbxDriver implements SandboxDriver {
  readonly kind = 'sbx';
  private readonly binary: string;
  private readonly run: ProcessRunner;
  private readonly createTimeoutMs: number;
  /** `sbx exec` en curso por sandbox, para cortarlos si no terminan tras eliminarlo. */
  private readonly running = new Map<string, Set<AbortController>>();

  constructor(options: SbxDriverOptions = {}) {
    this.binary = options.binary ?? 'sbx';
    this.run = options.run ?? spawnProcess;
    this.createTimeoutMs = options.createTimeoutMs ?? 10 * 60_000;
  }

  async create(spec: SandboxSpec): Promise<void> {
    assertName(spec.name);
    assertHostPath(spec.repoDir);
    if (!MEMORY.test(spec.memory)) throw new Error(`memoria inválida: ${spec.memory}`);
    if (!Number.isInteger(spec.cpus) || spec.cpus < 1 || spec.cpus > 64) {
      throw new Error(`cpus inválido: ${spec.cpus}`);
    }
    for (const host of spec.allowedNetworkHosts) {
      if (!NETWORK_HOST.test(host)) throw new Error(`host de red inválido: ${host}`);
    }
    const mounts = (spec.readOnlyMounts ?? []).map(readOnlyWorkspace);

    await this.sbx(
      'create',
      [
        '--no-input',
        'create',
        '--no-progress',
        '--name',
        spec.name,
        // Trabaja sobre un clon dentro del sandbox: el repo del host no se toca.
        '--clone',
        // Sin el almacén de skills de sbx, para poder copiar las del agente.
        '--skills=off',
        '--memory',
        spec.memory,
        '--cpus',
        String(spec.cpus),
        spec.engine,
        spec.repoDir,
        // Workspaces extra, siempre de solo lectura (la carpeta de evidencias del proyecto).
        ...mounts,
      ],
      this.createTimeoutMs,
    );
    // La política base del host es deny-all: aquí solo se suma lo que el proyecto permite. Las
    // reglas son del sandbox y desaparecen con él.
    for (const host of spec.allowedNetworkHosts) {
      await this.sbx('policy allow network', [
        '--no-input',
        'policy',
        'allow',
        'network',
        '--sandbox',
        spec.name,
        host,
      ]);
    }
  }

  async exec(
    name: string,
    argv: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    assertName(name);
    if (argv.length === 0) throw new Error('exec sin comando');
    const abort = new AbortController();
    const set = this.running.get(name) ?? new Set();
    this.running.set(name, set);
    set.add(abort);
    try {
      const result = await this.run(
        this.binary,
        [
          'exec',
          ...(options.cwd === undefined ? [] : ['--workdir', options.cwd]),
          name,
          // Tras `--` todo es el comando del sandbox, aunque algún argumento empiece con guion.
          '--',
          ...argv,
        ],
        {
          ...(options.onStdout ? { onStdout: options.onStdout } : {}),
          ...(options.onStderr ? { onStderr: options.onStderr } : {}),
          signal: abort.signal,
        },
      );
      return { exitCode: result.exitCode };
    } finally {
      set.delete(abort);
      if (set.size === 0) this.running.delete(name);
    }
  }

  async copyIn(name: string, hostPath: string, sandboxPath: string): Promise<void> {
    assertName(name);
    assertHostPath(hostPath);
    assertSandboxPath(sandboxPath);
    // `sbx cp` crea el destino pero no las carpetas que lo contienen.
    const parent = await this.exec(name, ['mkdir', '-p', posix.dirname(sandboxPath)]);
    if (parent.exitCode !== 0) {
      throw new Error(`no se pudo crear ${posix.dirname(sandboxPath)} en el sandbox ${name}`);
    }
    await this.sbx('cp', ['cp', hostPath, `${name}:${sandboxPath}`]);
  }

  async giveToAgent(name: string, sandboxPath: string): Promise<void> {
    assertName(name);
    assertSandboxPath(sandboxPath);
    // `-R` no sigue enlaces simbólicos; `agent:` usa el grupo principal del usuario.
    await this.sbx('chown', [
      'exec',
      '-u',
      'root',
      name,
      '--',
      'chown',
      '-R',
      'agent:',
      sandboxPath,
    ]);
  }

  async copyOut(name: string, sandboxPath: string, hostPath: string): Promise<void> {
    assertName(name);
    assertHostPath(hostPath);
    assertSandboxPath(sandboxPath);
    await this.sbx('cp', ['cp', `${name}:${sandboxPath}`, hostPath]);
  }

  async remove(name: string): Promise<void> {
    assertName(name);
    const result = await this.run(this.binary, ['--no-input', 'rm', '--force', name], {
      timeoutMs: SHORT_TIMEOUT_MS,
    });
    // Eliminar corta lo que corre dentro, pero el `sbx exec` del host puede tardar en notarlo.
    const pending = this.running.get(name);
    if (pending && pending.size > 0) {
      const timer = setTimeout(() => {
        for (const abort of pending) abort.abort();
      }, EXEC_GRACE_MS);
      timer.unref();
    }
    if (result.exitCode !== 0 && !/not found/i.test(result.stderr + result.stdout)) {
      throw new SbxError('rm', result);
    }
  }

  async list(): Promise<SandboxInfo[]> {
    const result = await this.sbx('ls', ['ls', '--json']);
    const parsed: unknown = JSON.parse(result.stdout.trim() === '' ? '[]' : result.stdout);
    if (!Array.isArray(parsed)) throw new Error('sbx ls --json no devolvió una lista');
    return parsed.flatMap((item): SandboxInfo[] => {
      const entry = item as { name?: unknown; status?: unknown };
      if (typeof entry.name !== 'string') return [];
      return [{ name: entry.name, status: entry.status === 'running' ? 'running' : 'stopped' }];
    });
  }

  private async sbx(
    action: string,
    args: readonly string[],
    timeoutMs = SHORT_TIMEOUT_MS,
  ): Promise<ProcessResult> {
    const result = await this.run(this.binary, args, { timeoutMs });
    if (result.exitCode !== 0) throw new SbxError(action, result);
    return result;
  }
}
