import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  forbiddenBranchesSchema,
  forbiddenCommitPrefixesSchema,
  forbiddenPrefixOf,
  gitAccountProblem,
  gitAccountSchema,
  isProtectedPath,
  projectBranchSchema,
  projectRepoUrlSchema,
  protectedPathsSchema,
  workBranchProblem,
  workBranchSchema,
  type PushEventPayload,
  type RunnerJob,
} from '@code-mill/core';
import { spawnProcess, type ProcessResult, type ProcessRunner } from '@code-mill/sandbox';
import { gitSshCommand, type GitAccounts } from './git-accounts.js';

export type JobProject = RunnerJob['project'];
/** Lo que hace falta del proyecto para sacar una copia de un branch (grabaciones). */
export type CheckoutProject = Pick<
  JobProject,
  'name' | 'repoUrl' | 'defaultBranch' | 'forbiddenBranches' | 'gitAccount'
>;

/**
 * Entorno de los `git` que hablan con el remoto de un proyecto con cuenta propia. `undefined`:
 * el del runner, sin cambios (la config de git por defecto del host).
 */
type GitEnv = Readonly<Record<string, string>> | undefined;

/** Lo que el espejo necesita saber de un trabajo. */
export type RepoJob = Pick<
  RunnerJob,
  'runId' | 'sandboxName' | 'project' | 'repoAccess' | 'workBranch'
>;

/** Resultado de subir el branch. `aborted`: la ejecución se detuvo antes de empezar el push. */
export type PushOutcome = PushEventPayload | { status: 'aborted' };

/** De dónde sale la carpeta del repo con la que se crea el sandbox, y por dónde sale su trabajo. */
export interface RepoSource {
  /**
   * Deja el repo del proyecto al día, en el branch del trabajo, y llama a `fn` con su carpeta.
   * Mientras `fn` corre, nadie más toca ese repo.
   */
  use<T>(job: RepoJob, fn: (repoDir: string) => Promise<T>): Promise<T>;
  /**
   * Trae del sandbox el branch de una ejecución que escribe y lo sube al remoto si pasa las
   * barreras. Hay que llamarla con el sandbox todavía vivo. `signal` avisa de que la ejecución
   * se detuvo: lo que no haya empezado a subirse ya no se sube.
   */
  deliver(job: RepoJob, signal: AbortSignal): Promise<PushOutcome>;
  /**
   * Deja en `target` una copia al día del branch base de un repo de referencia, de solo consulta.
   * Si `target` ya está en el commit del remoto, no toca nada. La copia nueva se arma en
   * `tmpDir` (misma partición) y se cambia con `rename`: quien esté leyendo `target` nunca ve
   * una copia a medias. En el host no se ejecuta nada del repo.
   */
  syncReference(
    project: CheckoutProject,
    target: string,
    tmpDir: string,
    signal?: AbortSignal,
  ): Promise<{ commit: string; changed: boolean }>;
}

const GIT_TIMEOUT_MS = 10 * 60_000;
/** Tope de lo que se lee de un `git` cuya salida decide algo: si se supera, se rechaza. */
const MAX_OUTPUT_CHARS = 32 * 1024 * 1024;
/** Commits nuevos que se revisan en un push. Con más, se rechaza. */
export const MAX_NEW_COMMITS = 500;
const MAX_EVENT_COMMITS = 50;
const SANDBOX_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40,64}$/;

/** Carpeta con el hook `pre-push` (barrera 2). Sirve igual desde `src/` y desde `dist/`. */
export const DEFAULT_HOOKS_DIR = fileURLToPath(new URL('../hooks', import.meta.url));

class GitError extends Error {
  constructor(
    action: string,
    readonly result: ProcessResult,
  ) {
    super(`git ${action} falló (código ${result.exitCode}): ${tail(result.stderr, 2)}`);
    this.name = 'GitError';
  }
}

function tail(text: string, lines: number): string {
  return text.trim().split('\n').slice(-lines).join(' ').slice(0, 1000);
}

/**
 * Espejo local de cada repo de proyecto, en el host del runner. El sandbox se crea con un clon
 * de esta carpeta (`sbx create --clone`); el trabajo del agente solo vuelve por `deliver`, que
 * lo trae a una referencia aparte y lo sube sin pasar por la carpeta de trabajo del espejo.
 *
 * Es el único lugar que invoca `git`, y por tanto el único que hace push (regla 11). La URL,
 * los branches, las rutas y los prefijos vienen del plano de control ya validados; aquí se
 * validan otra vez porque acaban como argumentos de `git` en el host.
 */
export class RepoMirror implements RepoSource {
  /** Cola por repo: una actualización, creación de sandbox o push a la vez. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly rootDir: string,
    private readonly run: ProcessRunner = spawnProcess,
    private readonly log: (message: string) => void = () => undefined,
    private readonly hooksDir: string = DEFAULT_HOOKS_DIR,
    /** Perfiles de cuenta de git del host (`RUNNER_GIT_ACCOUNTS`). */
    private readonly accounts: GitAccounts = new Map(),
  ) {}

  /**
   * Carpeta del espejo: el nombre del proyecto y una huella de la URL, por si esta cambia, y de
   * la cuenta de git: la misma URL con dos cuentas no comparte espejo. Sin cuenta, la huella es
   * solo la de la URL, como antes de que existieran las cuentas.
   */
  dirFor(project: Pick<JobProject, 'name' | 'repoUrl'> & { gitAccount?: string | null }): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(project.name)) {
      throw new Error(`nombre de proyecto inválido: ${project.name}`);
    }
    const account = project.gitAccount ?? null;
    const hash = createHash('sha256')
      .update(account === null ? project.repoUrl : `${project.repoUrl}\0cuenta:${account}`)
      .digest('hex')
      .slice(0, 10);
    return join(this.rootDir, `${project.name}-${hash}`);
  }

  /**
   * Entorno de git para la cuenta del proyecto. Falla, antes de tocar nada, si el nombre es
   * inválido, si no casa con la URL o si este runner no tiene ese perfil.
   */
  gitEnvFor(project: Pick<JobProject, 'name' | 'repoUrl' | 'gitAccount'>): GitEnv {
    if (project.gitAccount === null) return undefined;
    const name = gitAccountSchema.parse(project.gitAccount);
    const problem = gitAccountProblem(project.repoUrl, name);
    if (problem !== null) throw new Error(`proyecto ${project.name}: ${problem}`);
    const account = this.accounts.get(name);
    if (account === undefined) {
      throw new Error(
        `el proyecto ${project.name} usa la cuenta de git "${name}", que este runner no tiene en RUNNER_GIT_ACCOUNTS`,
      );
    }
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    env.GIT_SSH_COMMAND = gitSshCommand(account);
    return env;
  }

  /**
   * Falla si el hook de la barrera 2 no está o no es ejecutable: git se salta en silencio un
   * hook así, y el push saldría con una sola barrera.
   */
  async assertHook(): Promise<void> {
    const path = join(this.hooksDir, 'pre-push');
    const info = isAbsolute(this.hooksDir) ? await stat(path).catch(() => null) : null;
    if (!info?.isFile() || (info.mode & 0o111) === 0) {
      throw new Error(`falta el hook pre-push ejecutable en ${this.hooksDir}`);
    }
  }

  async use<T>(job: RepoJob, fn: (repoDir: string) => Promise<T>): Promise<T> {
    const env = this.gitEnvFor(job.project);
    const dir = this.dirFor(job.project);
    return this.enqueue(dir, async () => {
      await this.sync(job, dir, env);
      return fn(dir);
    });
  }

  async deliver(job: RepoJob, signal: AbortSignal): Promise<PushOutcome> {
    const env = this.gitEnvFor(job.project);
    const dir = this.dirFor(job.project);
    return this.enqueue(dir, () => this.push(job, dir, signal, env));
  }

  /**
   * Deja en `target` (una carpeta que no existe) el código del branch base del proyecto, al día
   * con el remoto, para una grabación. Es un clon local del espejo, sin remoto ni hooks, con el
   * commit del base suelto (sin branch): nada de lo que se haga ahí vuelve al espejo, y borrar
   * la carpeta basta para limpiarla. Devuelve el commit.
   */
  async checkoutBase(
    project: CheckoutProject,
    target: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const base = projectBranchSchema.parse(project.defaultBranch);
    return this.checkoutRemote(
      project,
      base,
      target,
      `el branch base ${base} no está en el remoto`,
      signal,
    );
  }

  /**
   * Como `checkoutBase`, pero con el branch del requerimiento (`code-mill/…`) tal como está en el
   * remoto: lo que subió el último paso que escribió, nunca una referencia del sandbox. Es para
   * una grabación del branch (fase 21), que de aquí solo toma la prueba, la huella de lo nativo
   * y, si se autorizó en Slack, lo que hace falta para compilarlo. Devuelve el commit.
   */
  async checkoutBranch(
    project: CheckoutProject,
    workBranch: string,
    target: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const base = projectBranchSchema.parse(project.defaultBranch);
    const branch = workBranchSchema.parse(workBranch);
    const problem = workBranchProblem(branch, {
      defaultBranch: base,
      forbiddenBranches: forbiddenBranchesSchema.parse(project.forbiddenBranches),
    });
    if (problem !== null) throw new Error(`branch del requerimiento inválido: ${problem}`);
    return this.checkoutRemote(
      project,
      branch,
      target,
      `el branch ${branch} no está en el remoto: ningún paso subió commits`,
      signal,
    );
  }

  async syncReference(
    project: CheckoutProject,
    target: string,
    tmpDir: string,
    signal?: AbortSignal,
  ): Promise<{ commit: string; changed: boolean }> {
    const base = projectBranchSchema.parse(project.defaultBranch);
    const url = projectRepoUrlSchema.parse(project.repoUrl);
    if (!isAbsolute(target) || !isAbsolute(tmpDir)) {
      throw new Error('carpeta de referencia inválida');
    }
    const env = this.gitEnvFor(project);
    const dir = this.dirFor(project);
    return this.enqueue(dir, async () => {
      await this.sync(this.readJob(project), dir, env, signal);
      const sha = await this.resolve(dir, `refs/remotes/origin/${base}`, signal);
      if (sha === null) throw new Error(`el branch ${base} no está en el remoto`);
      // Ya está al día: no se toca lo que un sandbox puede estar leyendo.
      const exists = await stat(join(target, '.git')).then(
        () => true,
        () => false,
      );
      if (exists && (await this.resolve(target, 'HEAD', signal)) === sha) {
        return { commit: sha, changed: false };
      }
      const fresh = join(tmpDir, `ref-${randomUUID()}`);
      const old = join(tmpDir, `old-${randomUUID()}`);
      try {
        // Solo el branch base y lo que alcanza: sin `--no-local` el clon enlazaría todos los
        // objetos del espejo, y ahí hay trabajo de otros (branches de requerimientos, lo traído
        // de sandboxes, un push rechazado) que una copia de consulta no debe llevar.
        await this.git(
          'clone',
          [
            'clone',
            '--quiet',
            '--no-local',
            '--no-checkout',
            '--single-branch',
            '--branch',
            base,
            '--',
            dir,
            fresh,
          ],
          signal,
        );
        // Ningún hook del repo corre en el host al sacar los archivos.
        await this.git(
          'checkout',
          [
            '-C',
            fresh,
            '-c',
            'core.hooksPath=/dev/null',
            '-c',
            'advice.detachedHead=false',
            'checkout',
            '--quiet',
            '--detach',
            sha,
          ],
          signal,
        );
        // El origen de la copia es la URL del repo, no la carpeta del espejo en el host.
        await this.git('remote', ['-C', fresh, 'remote', 'set-url', 'origin', url], signal);
        const had = await rename(target, old).then(
          () => true,
          () => false,
        );
        await rename(fresh, target);
        if (had) await rm(old, { recursive: true, force: true });
      } catch (error) {
        await rm(fresh, { recursive: true, force: true });
        throw error;
      }
      return { commit: sha, changed: true };
    });
  }

  /** Un trabajo de solo lectura sobre el branch base: lo que `sync` necesita para poner al día el espejo. */
  private readJob(project: CheckoutProject): RepoJob {
    return {
      runId: '00000000-0000-4000-8000-000000000000',
      sandboxName: '',
      repoAccess: 'read',
      workBranch: null,
      project: {
        allowedNetworkHosts: [],
        protectedPaths: [],
        forbiddenCommitPrefixes: [],
        gitAuthor: { name: 'code-mill', email: 'code-mill@localhost' },
        // Ni una grabación ni una copia de referencia usan motor: no llevan perfil de IA.
        engineProfile: null,
        // Solo es una etiqueta para los mensajes: el espejo se elige por URL y cuenta.
        repoName: 'principal',
        ...project,
      },
    };
  }

  /** Clon local del espejo en `target`, con el commit `sha` suelto y sin hooks. */
  private async cloneAt(
    dir: string,
    target: string,
    sha: string,
    signal?: AbortSignal,
  ): Promise<void> {
    // Clon local: los objetos se enlazan, no se copian. Sin checkout todavía.
    await this.git('clone', ['clone', '--quiet', '--no-checkout', '--', dir, target], signal);
    // Ningún hook del repo corre en el host al sacar los archivos.
    await this.git(
      'checkout',
      [
        '-C',
        target,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'advice.detachedHead=false',
        'checkout',
        '--quiet',
        '--detach',
        sha,
      ],
      signal,
    );
  }

  /** Clon local del espejo en `target`, con el commit de `origin/<branch>` suelto y sin hooks. */
  private async checkoutRemote(
    project: CheckoutProject,
    branch: string,
    target: string,
    missing: string,
    signal?: AbortSignal,
  ): Promise<string> {
    if (!isAbsolute(target)) throw new Error(`carpeta de destino inválida: ${target}`);
    const env = this.gitEnvFor(project);
    const job = this.readJob(project);
    const dir = this.dirFor(project);
    return this.enqueue(dir, async () => {
      await this.sync(job, dir, env);
      const sha = await this.resolve(dir, `refs/remotes/origin/${branch}`, signal);
      if (sha === null) throw new Error(missing);
      await this.cloneAt(dir, target, sha, signal);
      return sha;
    });
  }

  private enqueue<T>(dir: string, task: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(dir) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    this.queues.set(dir, next);
    return next;
  }

  /** El branch de trabajo del job, validado contra el proyecto. `null`: se trabaja en el base. */
  private workBranchOf(job: RepoJob, base: string): string | null {
    if (job.workBranch === null) {
      if (job.repoAccess === 'write') throw new Error('una ejecución que escribe necesita branch');
      return null;
    }
    const branch = workBranchSchema.parse(job.workBranch);
    const problem = workBranchProblem(branch, {
      defaultBranch: base,
      forbiddenBranches: job.project.forbiddenBranches,
    });
    if (problem !== null) throw new Error(`branch de trabajo inválido: ${problem}`);
    return branch;
  }

  private async sync(
    job: RepoJob,
    dir: string,
    env: GitEnv,
    /** Solo la copia de referencia la pasa: traer un repo de consulta se corta al cancelar. */
    signal?: AbortSignal,
  ): Promise<void> {
    const { project } = job;
    const url = projectRepoUrlSchema.parse(project.repoUrl);
    const base = projectBranchSchema.parse(project.defaultBranch);
    const work = this.workBranchOf(job, base);
    const exists = await stat(join(dir, '.git')).then(
      () => true,
      () => false,
    );

    if (!exists) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(this.rootDir, { recursive: true });
      this.log(`clonando ${project.name}`);
      await this.git('clone', ['clone', '--quiet', '--branch', base, '--', url, dir], signal, env);
      if (work === null) return;
    } else {
      await this.git('fetch', ['-C', dir, 'fetch', '--quiet', '--prune', 'origin'], signal, env);
    }

    // El branch del requerimiento sale del remoto si ya existe; si no, nace del base.
    let from = base;
    if (work !== null && (await this.resolve(dir, `refs/remotes/origin/${work}`)) !== null) {
      from = work;
    }
    // El espejo queda idéntico a la rama remota: sin cambios locales ni archivos sueltos.
    await this.git('checkout', [
      '-C',
      dir,
      'checkout',
      '--quiet',
      '--force',
      '-B',
      work ?? base,
      `refs/remotes/origin/${from}`,
    ]);
    await this.git('clean', ['-C', dir, 'clean', '--quiet', '-ffdx']);
  }

  /**
   * Barrera 1 y push. Los commits del agente llegan a `refs/cm-incoming/<ejecución>`, fuera de
   * los branches y de `refs/remotes`, y se suben por su hash: ninguna referencia que el
   * sandbox pueda mover decide qué se sube.
   */
  private async push(
    job: RepoJob,
    dir: string,
    signal: AbortSignal,
    env: GitEnv,
  ): Promise<PushOutcome> {
    if (job.repoAccess !== 'write') {
      throw new Error('solo se sube el trabajo de una ejecución que escribe');
    }
    const { project } = job;
    const base = projectBranchSchema.parse(project.defaultBranch);
    const forbidden = forbiddenBranchesSchema.parse(project.forbiddenBranches);
    const protectedPaths = protectedPathsSchema.parse(project.protectedPaths);
    const prefixes = forbiddenCommitPrefixesSchema.parse(project.forbiddenCommitPrefixes);
    if (!SANDBOX_NAME.test(job.sandboxName)) {
      throw new Error(`nombre de sandbox inválido: ${job.sandboxName}`);
    }
    if (!RUN_ID.test(job.runId)) throw new Error(`id de ejecución inválido: ${job.runId}`);

    const parsed = workBranchSchema.safeParse(job.workBranch);
    const branch = parsed.success ? parsed.data : String(job.workBranch);
    const rejected = (reason: string): PushOutcome => {
      this.log(`push de ${branch} rechazado: ${reason}`);
      return { status: 'rejected', branch, reason };
    };
    const problem = workBranchProblem(branch, {
      defaultBranch: base,
      forbiddenBranches: forbidden,
    });
    if (problem !== null) return rejected(problem);

    // Se lee con una función porque cambia mientras se espera a git.
    const aborted = (): boolean => signal.aborted;
    if (aborted()) return { status: 'aborted' };
    await this.assertHook();
    const incoming = `refs/cm-incoming/${job.runId}`;
    try {
      // Del sandbox solo se trae ese branch, a una referencia propia; `--refmap=` evita que
      // git actualice de paso las referencias de seguimiento del remoto del sandbox.
      const fetched = await this.tryGit(
        [
          '-c',
          'fetch.fsckObjects=true',
          '-C',
          dir,
          'fetch',
          '--quiet',
          '--no-tags',
          '--refmap=',
          '--',
          `sandbox-${job.sandboxName}`,
          `+refs/heads/${branch}:${incoming}`,
        ],
        signal,
      );
      if (aborted()) return { status: 'aborted' };
      if (fetched.exitCode !== 0) {
        if (/couldn't find remote ref/i.test(fetched.stderr)) {
          return rejected(`el sandbox no tiene el branch ${branch}`);
        }
        throw new GitError('fetch del sandbox', fetched);
      }

      // Lo que hay en el remoto ahora mismo: contra eso se mide todo lo demás.
      await this.git('fetch', ['-C', dir, 'fetch', '--quiet', '--prune', 'origin'], signal, env);
      const to = await this.resolve(dir, incoming, signal);
      if (to === null) throw new Error(`no llegó el branch ${branch} del sandbox`);
      const from = await this.resolve(dir, `refs/remotes/origin/${branch}`, signal);
      if (from === to) return { status: 'unchanged', branch };
      if (from !== null) {
        const ancestor = await this.tryGit(
          ['-C', dir, 'merge-base', '--is-ancestor', from, to],
          signal,
        );
        if (ancestor.exitCode === 1) {
          return rejected(`no es un avance rápido sobre lo que hay en el remoto (${branch})`);
        }
        if (ancestor.exitCode !== 0) throw new GitError('merge-base', ancestor);
      }

      // Commits nuevos: los que no están en ningún branch del remoto.
      const fresh = [to, '--not', '--remotes=origin'];
      const count = Number(
        (
          await this.output('rev-list', ['-C', dir, 'rev-list', '--count', ...fresh], signal)
        ).trim(),
      );
      if (!Number.isInteger(count)) throw new Error('git rev-list --count no devolvió un número');
      if (count === 0 && from === null) return { status: 'unchanged', branch };
      if (count > MAX_NEW_COMMITS) {
        return rejected(`${count} commits nuevos; se revisan como mucho ${MAX_NEW_COMMITS}`);
      }
      const listing = await this.output(
        'rev-list',
        ['-C', dir, 'rev-list', '--no-commit-header', '--format=%H%x00%s', ...fresh],
        signal,
      );
      const commits = listing
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => {
          const [sha = '', subject = ''] = line.split('\0');
          if (!SHA.test(sha)) throw new Error('git rev-list devolvió una línea inesperada');
          return { sha, subject };
        });
      if (commits.length !== count) throw new Error('la lista de commits nuevos no cuadra');

      for (const commit of commits) {
        const short = commit.sha.slice(0, 10);
        const prefix = forbiddenPrefixOf(commit.subject, prefixes);
        if (prefix !== null) {
          return rejected(`el asunto del commit ${short} empieza con "${prefix}"`);
        }
        // Sin detección de renombres: mover un archivo fuera de una ruta protegida también cuenta.
        const files = await this.output(
          'diff-tree',
          [
            '-C',
            dir,
            'diff-tree',
            '-r',
            '--root',
            '-c',
            '--no-renames',
            '--no-commit-id',
            '--name-only',
            '-z',
            commit.sha,
          ],
          signal,
        );
        const touched = files.split('\0').find((file) => isProtectedPath(file, protectedPaths));
        if (touched !== undefined) {
          return rejected(`el commit ${short} toca la ruta protegida ${touched}`);
        }
      }

      // Desde aquí no se corta: un push a medias no se puede deshacer, así que termina.
      if (aborted()) return { status: 'aborted' };
      await this.assertHook();
      const pushed = await this.tryGit(
        [
          // Barrera 2: el hook y sus listas se fijan en el comando; el repo no puede cambiarlos.
          '-c',
          `core.hooksPath=${this.hooksDir}`,
          ...[base, ...forbidden].flatMap((name) => ['-c', `codemill.forbiddenbranch=${name}`]),
          ...protectedPaths.flatMap((path) => ['-c', `codemill.protectedpath=${path}`]),
          ...prefixes.flatMap((prefix) => ['-c', `codemill.forbiddenprefix=${prefix}`]),
          '-C',
          dir,
          'push',
          '--quiet',
          // Nada que la configuración del host pueda sumar al push: ni tags ni submódulos.
          '--no-follow-tags',
          '--recurse-submodules=no',
          '--no-signed',
          '--',
          'origin',
          // Refspec explícito, sin `+` ni --force: el remoto solo acepta un avance rápido.
          `${to}:refs/heads/${branch}`,
        ],
        undefined,
        undefined,
        env,
      );
      if (pushed.exitCode !== 0) {
        return rejected(`git push falló (código ${pushed.exitCode}): ${tail(pushed.stderr, 3)}`);
      }
      this.log(`push de ${branch}: ${commits.length} commits (${to.slice(0, 10)})`);
      return {
        status: 'pushed',
        branch,
        from,
        to,
        commitCount: commits.length,
        commits: commits.slice(0, MAX_EVENT_COMMITS),
      };
    } finally {
      await this.tryGit(['-C', dir, 'update-ref', '-d', incoming]).catch(() => undefined);
    }
  }

  /** El commit al que apunta una referencia, o `null` si no existe. */
  private async resolve(dir: string, ref: string, signal?: AbortSignal): Promise<string | null> {
    const result = await this.tryGit(
      ['-C', dir, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
      signal,
    );
    const sha = result.stdout.trim();
    return result.exitCode === 0 && SHA.test(sha) ? sha : null;
  }

  private async git(
    action: string,
    args: string[],
    signal?: AbortSignal,
    env?: GitEnv,
  ): Promise<void> {
    const result = await this.tryGit(args, signal, undefined, env);
    if (result.exitCode !== 0) throw new GitError(action, result);
  }

  /** Salida completa de un `git`. Si no cabe en el tope, falla: nunca decide con media lista. */
  private async output(action: string, args: string[], signal?: AbortSignal): Promise<string> {
    const read = { text: '', overflow: false };
    const result = await this.tryGit(args, signal, (chunk) => {
      if (read.text.length + chunk.length > MAX_OUTPUT_CHARS) read.overflow = true;
      else read.text += chunk;
    });
    if (result.exitCode !== 0) throw new GitError(action, result);
    if (read.overflow) {
      throw new Error(`la salida de git ${action} es demasiado grande para revisarla`);
    }
    return read.text === '' ? result.stdout : read.text;
  }

  private tryGit(
    args: string[],
    signal?: AbortSignal,
    onStdout?: (chunk: string) => void,
    /** Solo en los `git` que hablan con el remoto de un proyecto con cuenta propia. */
    env?: GitEnv,
  ): Promise<ProcessResult> {
    return this.run(
      'git',
      [
        // Sin transportes que ejecuten comandos y sin preguntar credenciales por terminal.
        '-c',
        'protocol.ext.allow=never',
        '-c',
        'protocol.file.allow=user',
        '-c',
        'core.askPass=',
        '-c',
        'credential.interactive=false',
        ...args,
      ],
      {
        timeoutMs: GIT_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
        ...(onStdout ? { onStdout } : {}),
        ...(env ? { env } : {}),
      },
    );
  }
}

/** Para el driver falso: no hay repo que clonar ni a dónde subir. */
export class NoRepo implements RepoSource {
  constructor(private readonly rootDir: string) {}

  use<T>(job: RepoJob, fn: (repoDir: string) => Promise<T>): Promise<T> {
    return fn(join(this.rootDir, job.project.name));
  }

  deliver(job: RepoJob): Promise<PushOutcome> {
    return Promise.resolve({ status: 'unchanged', branch: job.workBranch ?? '' });
  }

  /** Sin repos de verdad: la carpeta queda creada y vacía, para recorrer el camino completo. */
  async syncReference(
    _project: CheckoutProject,
    target: string,
  ): Promise<{ commit: string; changed: boolean }> {
    await mkdir(target, { recursive: true });
    return { commit: '0'.repeat(40), changed: false };
  }
}
