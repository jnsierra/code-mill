import { cp, mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  EngineCredential,
  ExecOptions,
  ExecResult,
  SandboxDriver,
  SandboxInfo,
  SandboxSecret,
  SandboxSpec,
} from './driver.js';

/** Lo que un guion de ejecución falsa tiene a mano. */
export interface FakeExecContext {
  sandbox: string;
  argv: readonly string[];
  /** Variables de entorno que se pasaron a este comando. */
  env: Readonly<Record<string, string>>;
  /** Escribe en la salida estándar del comando. */
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Espera; se rechaza de inmediato si el sandbox se elimina mientras tanto. */
  sleep: (ms: number) => Promise<void>;
}

/** Comportamiento de `exec` en el driver falso. Devuelve el código de salida. */
export type FakeExecScript = (context: FakeExecContext) => Promise<number>;

export interface FakeDriverOptions {
  /** Qué hace cada `exec`. Por defecto escribe tres líneas y termina bien. */
  script?: FakeExecScript;
  /**
   * Carpeta del host donde el driver deja lo que se copia a cada sandbox, para poder mirarlo.
   * Sin ella, `copyIn` solo se anota.
   */
  rootDir?: string;
  /** Borra de `rootDir` los archivos de un sandbox al eliminarlo, como haría uno de verdad. */
  cleanOnRemove?: boolean;
  /** Milisegundos que tarda `create`. */
  createDelayMs?: number;
  /**
   * Lo que responde `git` dentro del sandbox, para recoger el bundle: `git status --porcelain`
   * (vacío por defecto) y `git rev-parse` (el mismo commit para todo, por defecto).
   */
  git?: { status?: string; head?: string; branchHead?: string };
}

class SandboxRemovedError extends Error {}

interface FakeSandbox {
  spec: SandboxSpec;
  /** Se dispara al eliminar el sandbox: interrumpe lo que esté corriendo. */
  abort: AbortController;
  copies: { hostPath: string; sandboxPath: string }[];
}

const defaultScript: FakeExecScript = async ({ stdout, sleep }) => {
  for (const line of ['preparando', 'trabajando', 'listo']) {
    stdout(`${line}\n`);
    await sleep(5);
  }
  return 0;
};

/**
 * Driver de mentira: no crea ningún sandbox. Sirve para probar el runner y el protocolo sin
 * `sbx` ni motores, y registra todo lo que se le pide.
 */
export class FakeSandboxDriver implements SandboxDriver {
  readonly kind = 'fake';
  /** Historial de llamadas, en orden: `create cm-1`, `exec cm-1 …`, `remove cm-1`. */
  readonly calls: string[] = [];
  /** Argumentos de cada `git config` que se pidió, tras `git config`. */
  readonly gitConfig: (readonly string[])[] = [];
  /** Lo que se pidió al crear cada sandbox, en orden (también los que ya se eliminaron). */
  readonly created: SandboxSpec[] = [];
  private readonly sandboxes = new Map<string, FakeSandbox>();
  /** Secretos registrados por sandbox. Sobreviven a `remove`, como en `sbx`, hasta `clearSecrets`. */
  readonly secrets = new Map<string, SandboxSecret[]>();

  /**
   * Credenciales de motor registradas por sandbox. Como en `sbx`, se pueden registrar para un
   * sandbox que no existe y sobreviven a `remove` hasta `clearSecrets`.
   */
  readonly engineCredentials = new Map<string, EngineCredential[]>();

  constructor(private readonly options: FakeDriverOptions = {}) {}

  /** Cambia el guion de las ejecuciones siguientes. */
  setScript(script: FakeExecScript): void {
    this.options.script = script;
  }

  /** Lo que se copió a un sandbox que sigue existiendo. */
  copiesOf(name: string): { hostPath: string; sandboxPath: string }[] {
    return this.sandboxes.get(name)?.copies ?? [];
  }

  setSecret(name: string, secret: SandboxSecret): Promise<void> {
    // El valor no se anota en el historial.
    this.calls.push(`setSecret ${name} ${secret.host} ${secret.header}`);
    this.requireSandbox(name);
    this.secrets.set(name, [...(this.secrets.get(name) ?? []), secret]);
    return Promise.resolve();
  }

  setEngineCredential(name: string, credential: EngineCredential): Promise<void> {
    // El valor no se anota en el historial. Como en `sbx`, no hace falta que el sandbox exista.
    this.calls.push(`setEngineCredential ${name} ${credential.service}`);
    this.engineCredentials.set(name, [...(this.engineCredentials.get(name) ?? []), credential]);
    return Promise.resolve();
  }

  clearSecrets(name: string): Promise<void> {
    this.calls.push(`clearSecrets ${name}`);
    this.secrets.delete(name);
    this.engineCredentials.delete(name);
    return Promise.resolve();
  }

  secretScopes(): Promise<string[]> {
    return Promise.resolve([
      ...new Set([...this.secrets.keys(), ...this.engineCredentials.keys()]),
    ]);
  }

  /** Simula un sandbox que quedó de una corrida anterior del runner. */
  addOrphan(name: string): void {
    this.sandboxes.set(name, {
      spec: { name, engine: 'claude', repoDir: '', memory: '4g', cpus: 2, allowedNetworkHosts: [] },
      abort: new AbortController(),
      copies: [],
    });
  }

  async create(spec: SandboxSpec): Promise<void> {
    this.calls.push(`create ${spec.name}`);
    this.created.push(spec);
    if (this.sandboxes.has(spec.name)) throw new Error(`el sandbox ${spec.name} ya existe`);
    if ((this.options.createDelayMs ?? 0) > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.options.createDelayMs));
    }
    this.sandboxes.set(spec.name, { spec, abort: new AbortController(), copies: [] });
  }

  async exec(
    name: string,
    argv: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    this.calls.push(`exec ${name} ${argv[0] ?? ''}`.trim());
    const sandbox = this.sandboxes.get(name);
    if (!sandbox) return { exitCode: 125 }; // lo mismo que devuelve `sbx exec` si no existe
    // Preparar carpetas y fijar el autor de git no es trabajo del motor: no pasa por el guion.
    if (argv[0] === 'mkdir') return { exitCode: 0 };
    if (argv[0] === 'git' && argv[1] === 'config') {
      this.gitConfig.push(argv.slice(2));
      return { exitCode: 0 };
    }
    if (argv[0] === 'git' && argv[1] === 'status') {
      options.onStdout?.(this.options.git?.status ?? '');
      return { exitCode: 0 };
    }
    if (argv[0] === 'git' && argv[1] === 'rev-parse') {
      const head = this.options.git?.head ?? 'c0ffee'.repeat(6) + 'c0ff';
      const ref = argv.at(-1) ?? '';
      options.onStdout?.(
        `${ref.startsWith('refs/heads/') ? (this.options.git?.branchHead ?? head) : head}\n`,
      );
      return { exitCode: 0 };
    }

    const { signal } = sandbox.abort;
    const context: FakeExecContext = {
      sandbox: name,
      argv,
      env: options.env ?? {},
      stdout: (text) => options.onStdout?.(text),
      stderr: (text) => options.onStderr?.(text),
      sleep: (ms) =>
        new Promise((resolve, reject) => {
          if (signal.aborted) {
            reject(new SandboxRemovedError());
            return;
          }
          const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
          }, ms);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new SandboxRemovedError());
          };
          signal.addEventListener('abort', onAbort, { once: true });
        }),
    };
    try {
      const exitCode = await (this.options.script ?? defaultScript)(context);
      return { exitCode: signal.aborted ? 137 : exitCode };
    } catch (error) {
      if (error instanceof SandboxRemovedError) return { exitCode: 137 };
      throw error;
    }
  }

  async copyIn(name: string, hostPath: string, sandboxPath: string): Promise<void> {
    this.calls.push(`copyIn ${name} ${sandboxPath}`);
    const sandbox = this.requireSandbox(name);
    sandbox.copies.push({ hostPath, sandboxPath });
    if (this.options.rootDir !== undefined) {
      const target = join(this.options.rootDir, name, sandboxPath);
      await mkdir(dirname(target), { recursive: true });
      await cp(hostPath, target, { recursive: true });
    }
  }

  giveToAgent(name: string, sandboxPath: string): Promise<void> {
    this.calls.push(`giveToAgent ${name} ${sandboxPath}`);
    this.requireSandbox(name);
    return Promise.resolve();
  }

  async copyOut(name: string, sandboxPath: string, hostPath: string): Promise<void> {
    this.calls.push(`copyOut ${name} ${sandboxPath}`);
    this.requireSandbox(name);
    await mkdir(hostPath, { recursive: true });
    if (this.options.rootDir === undefined) return;
    const source = join(this.options.rootDir, name, sandboxPath);
    const exists = await readdir(source).then(
      () => true,
      () => false,
    );
    if (exists) await cp(source, hostPath, { recursive: true });
  }

  async remove(name: string): Promise<void> {
    this.calls.push(`remove ${name}`);
    this.sandboxes.get(name)?.abort.abort();
    this.sandboxes.delete(name);
    // El nombre acaba en una ruta que se borra: solo uno que no pueda salir de `rootDir`.
    const safeName = /^[a-z0-9][a-z0-9-]{0,62}$/.test(name);
    if (this.options.rootDir !== undefined && this.options.cleanOnRemove === true && safeName) {
      await rm(join(this.options.rootDir, name), { recursive: true, force: true });
    }
  }

  list(): Promise<SandboxInfo[]> {
    return Promise.resolve(
      [...this.sandboxes.keys()].map((name) => ({ name, status: 'running' as const })),
    );
  }

  private requireSandbox(name: string): FakeSandbox {
    const sandbox = this.sandboxes.get(name);
    if (!sandbox) throw new Error(`el sandbox ${name} no existe`);
    return sandbox;
  }
}
