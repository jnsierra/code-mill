import { spawn } from 'node:child_process';
import { posix } from 'node:path';
import {
  ENGINE_CREDENTIAL_SERVICE_NAMES,
  type EngineCredential,
  type EngineCredentialServiceName,
  type ExecOptions,
  type ExecResult,
  type SandboxDriver,
  type SandboxInfo,
  type SandboxSecret,
  type SandboxSpec,
} from './driver.js';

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
  /**
   * Texto para la entrada estándar del proceso, que después se cierra. Es por donde viaja un
   * secreto: no queda en la lista de procesos. Sin valor, la entrada queda cerrada.
   */
  input?: string;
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
 * La entrada estándar queda cerrada (equivale a `</dev/null`), salvo que se pase `input`.
 */
export const spawnProcess: ProcessRunner = (command, args, options = {}) =>
  new Promise((resolve, reject) => {
    const group = options.processGroup === true;
    const child = spawn(command, [...args], {
      shell: false,
      stdio: [options.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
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
    const { stdout: out, stderr: err } = child;
    if (out === null || err === null) {
      reject(new Error(`no se pudo abrir la salida de ${command}`));
      return;
    }
    if (options.input !== undefined && child.stdin) {
      // Si el programa cierra antes de leer, el error de escritura no debe tumbar al runner.
      child.stdin.on('error', () => undefined);
      child.stdin.end(options.input);
    }
    let stdout = '';
    let stderr = '';
    out.setEncoding('utf8');
    err.setEncoding('utf8');
    out.on('data', (chunk: string) => {
      if (options.onStdout) options.onStdout(chunk);
      else if (stdout.length < MAX_CAPTURE) stdout += chunk;
    });
    err.on('data', (chunk: string) => {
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
/** Lo que acaba en `-e NOMBRE=valor`, `--host`, `--header` y `--placeholder`. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ENV_VALUE = /^[^\0\r\n]{0,1024}$/;
const SECRET_HOST = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/;
const SECRET_HEADER = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const SECRET_PLACEHOLDER = /^[a-z0-9][a-z0-9-]{7,63}$/;

function assertName(name: string): void {
  if (!SANDBOX_NAME.test(name)) throw new Error(`nombre de sandbox inválido: ${name}`);
}

/** `-e NOMBRE=valor` por cada variable, con nombre y valor revisados. */
function envArgs(env: Readonly<Record<string, string>> | undefined): string[] {
  return Object.entries(env ?? {}).flatMap(([name, value]) => {
    if (!ENV_NAME.test(name)) throw new Error(`variable de entorno inválida: ${name}`);
    if (!ENV_VALUE.test(value)) throw new Error(`valor inválido para la variable ${name}`);
    return ['-e', `${name}=${value}`];
  });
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
/** Host que ningún proyecto puede permitir: sirve para preguntar por la política base. */
const NETWORK_PROBE_HOST = 'code-mill-policy-probe.invalid';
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
          ...envArgs(options.env),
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

  async setSecret(name: string, secret: SandboxSecret): Promise<void> {
    assertName(name);
    if (!SECRET_HOST.test(secret.host)) throw new Error(`host de secreto inválido: ${secret.host}`);
    if (!SECRET_HEADER.test(secret.header)) {
      throw new Error(`encabezado de secreto inválido: ${secret.header}`);
    }
    if (!SECRET_PLACEHOLDER.test(secret.placeholder))
      throw new Error('marcador de secreto inválido');
    if (/[\0\r\n]/.test(secret.value))
      throw new Error('el valor del secreto tiene saltos de línea');
    const result = await this.run(
      this.binary,
      [
        '--no-input',
        'secret',
        'set-custom',
        '--sandbox',
        name,
        '--host',
        secret.host,
        '--header',
        secret.header,
        '--placeholder',
        secret.placeholder,
        // El valor va por la entrada estándar: nunca en un argumento.
        '--value-stdin',
      ],
      { timeoutMs: SHORT_TIMEOUT_MS, input: secret.value },
    );
    // La salida de `sbx secret` puede traer parte del valor: no se copia a ningún error.
    if (result.exitCode !== 0) {
      throw new Error(
        `sbx secret set-custom falló (código ${String(result.exitCode)}) para ${secret.host}`,
      );
    }
  }

  async setEngineCredential(name: string, credential: EngineCredential): Promise<void> {
    assertName(name);
    // El servicio acaba como argumento: solo uno de la lista cerrada.
    if (!ENGINE_CREDENTIAL_SERVICE_NAMES.includes(credential.service)) {
      throw new Error('servicio de credencial de motor inválido');
    }
    if (credential.value === '' || /[\0\r\n]/.test(credential.value)) {
      throw new Error('la credencial del motor está vacía o tiene saltos de línea');
    }
    const result = await this.run(
      this.binary,
      // El valor va por la entrada estándar: nunca en un argumento. Siempre con `--sandbox`: sin
      // él se pisaría el login global del host.
      ['--no-input', 'secret', 'set', credential.service, '--sandbox', name],
      { timeoutMs: SHORT_TIMEOUT_MS, input: credential.value },
    );
    // La salida de `sbx secret` puede traer parte del valor: no se copia a ningún error.
    if (result.exitCode !== 0) {
      throw new Error(
        `sbx secret set falló (código ${String(result.exitCode)}) para ${credential.service}`,
      );
    }
  }

  async clearSecrets(name: string): Promise<void> {
    assertName(name);
    const listed = await this.listedSecrets();
    for (const secret of listed.services) {
      if (secret.scope !== name) continue;
      const result = await this.run(
        this.binary,
        // Siempre con `--force` (sin él imprime un prefijo del valor) y con `--sandbox` (sin él
        // borraría el login global).
        ['--no-input', 'secret', 'rm', secret.service, '--sandbox', name, '--force'],
        { timeoutMs: SHORT_TIMEOUT_MS },
      );
      if (result.exitCode !== 0) {
        throw new Error(
          `sbx secret rm falló (código ${String(result.exitCode)}) para ${secret.service} en ${name}`,
        );
      }
    }
    for (const secret of listed.custom) {
      if (secret.scope !== name || !SECRET_PLACEHOLDER.test(secret.placeholder)) continue;
      const result = await this.run(
        this.binary,
        [
          '--no-input',
          'secret',
          'rm',
          '--force',
          '--sandbox',
          name,
          '--placeholder',
          secret.placeholder,
        ],
        { timeoutMs: SHORT_TIMEOUT_MS },
      );
      if (result.exitCode !== 0) {
        throw new Error(`sbx secret rm falló (código ${String(result.exitCode)}) en ${name}`);
      }
    }
  }

  async secretScopes(): Promise<string[]> {
    const listed = await this.listedSecrets();
    return [...new Set([...listed.custom, ...listed.services].map((secret) => secret.scope))];
  }

  /**
   * Secretos con alcance de sandbox: de los de API externa, el sandbox y el marcador; de los de
   * motor, el sandbox y el servicio. Nunca los globales.
   */
  private async listedSecrets(): Promise<{
    custom: { scope: string; placeholder: string }[];
    services: { scope: string; service: EngineCredentialServiceName }[];
  }> {
    const result = await this.run(this.binary, ['--no-input', 'secret', 'ls', '--json'], {
      timeoutMs: SHORT_TIMEOUT_MS,
    });
    // La lista trae los valores a medio tapar: ni ella ni un error suyo salen de aquí.
    if (result.exitCode !== 0) {
      throw new Error(`sbx secret ls falló (código ${String(result.exitCode)})`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(result.stdout.trim() === '' ? '{}' : result.stdout);
    } catch {
      throw new Error('sbx secret ls --json no devolvió JSON');
    }
    // Los globales (`sbx` los lista con el alcance `global`) no son de ningún sandbox y no se
    // tocan: el login de los motores del host es uno de ellos.
    const scoped = (scope: unknown): scope is string =>
      typeof scope === 'string' && scope !== 'global' && SANDBOX_NAME.test(scope);
    const { custom_secrets: customList, secrets: serviceList } = parsed as {
      custom_secrets?: unknown;
      secrets?: unknown;
    };
    const custom = (Array.isArray(customList) ? customList : []).flatMap(
      (item): { scope: string; placeholder: string }[] => {
        const entry = item as { scope?: unknown; placeholder?: unknown };
        if (!scoped(entry.scope) || typeof entry.placeholder !== 'string') return [];
        return [{ scope: entry.scope, placeholder: entry.placeholder }];
      },
    );
    const services = (Array.isArray(serviceList) ? serviceList : []).flatMap(
      (item): { scope: string; service: EngineCredentialServiceName }[] => {
        const entry = item as { scope?: unknown; name?: unknown };
        const service = ENGINE_CREDENTIAL_SERVICE_NAMES.find((known) => known === entry.name);
        if (!scoped(entry.scope) || service === undefined) return [];
        return [{ scope: entry.scope, service }];
      },
    );
    return { custom, services };
  }

  /**
   * Comprueba que la política de red base del host sea denegar todo (`sbx policy init deny-all`).
   * `create` solo suma permisos encima de ella: con una base abierta, un motor con permisos
   * omitidos tendría salida libre a internet. Pregunta por un host que nadie permite (`.invalid`
   * está reservado) y falla si `sbx` lo deja pasar o si no se puede saber.
   */
  async assertNetworkDeniedByDefault(): Promise<void> {
    const result = await this.run(
      this.binary,
      ['--no-input', 'policy', 'check', 'network', '--json', NETWORK_PROBE_HOST],
      { timeoutMs: SHORT_TIMEOUT_MS },
    );
    let allowed: unknown;
    try {
      allowed = (JSON.parse(result.stdout) as { allowed?: unknown }).allowed;
    } catch {
      allowed = undefined;
    }
    // sbx >= 0.55 sale con código 1 cuando deniega: decide el campo `allowed`, no el código.
    if (typeof allowed !== 'boolean') {
      throw new Error(
        'no se pudo comprobar la política de red de sbx (`sbx policy check network`): ' +
          'actualiza sbx y revisa que su servicio esté en marcha',
      );
    }
    if (allowed) {
      throw new Error(
        'la política de red base de sbx no es denegar todo: los sandboxes tendrían salida libre. ' +
          'Corre `sbx policy init deny-all` en este host',
      );
    }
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
