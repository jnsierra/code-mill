import { createHash } from 'node:crypto';
import { mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { projectBranchSchema, projectRepoUrlSchema, type RunnerJob } from '@code-mill/core';
import { spawnProcess, type ProcessRunner } from '@code-mill/sandbox';

export type JobProject = RunnerJob['project'];

/** De dónde sale la carpeta del repo con la que se crea el sandbox. */
export interface RepoSource {
  /**
   * Deja el repo del proyecto al día y llama a `fn` con su carpeta. Mientras `fn` corre, nadie
   * más actualiza ese repo.
   */
  use<T>(project: JobProject, fn: (repoDir: string) => Promise<T>): Promise<T>;
}

const GIT_TIMEOUT_MS = 10 * 60_000;

/**
 * Espejo local de cada repo de proyecto, en el host del runner. El sandbox se crea con un clon
 * de esta carpeta (`sbx create --clone`), así que el espejo nunca recibe cambios del agente.
 *
 * La URL y la rama vienen del plano de control ya validadas; aquí se validan otra vez porque
 * acaban como argumentos de `git` en el host.
 */
export class RepoMirror implements RepoSource {
  /** Cola por repo: una actualización o creación de sandbox a la vez. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly rootDir: string,
    private readonly run: ProcessRunner = spawnProcess,
    private readonly log: (message: string) => void = () => undefined,
  ) {}

  /** Carpeta del espejo: el nombre del proyecto y una huella de la URL, por si esta cambia. */
  dirFor(project: JobProject): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(project.name)) {
      throw new Error(`nombre de proyecto inválido: ${project.name}`);
    }
    const hash = createHash('sha256').update(project.repoUrl).digest('hex').slice(0, 10);
    return join(this.rootDir, `${project.name}-${hash}`);
  }

  async use<T>(project: JobProject, fn: (repoDir: string) => Promise<T>): Promise<T> {
    const dir = this.dirFor(project);
    const previous = this.queues.get(dir) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        await this.sync(project, dir);
        return fn(dir);
      });
    this.queues.set(dir, next);
    return next;
  }

  private async sync(project: JobProject, dir: string): Promise<void> {
    const url = projectRepoUrlSchema.parse(project.repoUrl);
    const branch = projectBranchSchema.parse(project.defaultBranch);
    const exists = await stat(join(dir, '.git')).then(
      () => true,
      () => false,
    );

    if (!exists) {
      await rm(dir, { recursive: true, force: true });
      await mkdir(this.rootDir, { recursive: true });
      this.log(`clonando ${project.name}`);
      await this.git('clone', ['clone', '--quiet', '--branch', branch, '--', url, dir]);
      return;
    }
    await this.git('fetch', ['-C', dir, 'fetch', '--quiet', '--prune', 'origin']);
    // El espejo queda idéntico a la rama remota: sin cambios locales ni archivos sueltos.
    await this.git('checkout', [
      '-C',
      dir,
      'checkout',
      '--quiet',
      '--force',
      '-B',
      branch,
      `refs/remotes/origin/${branch}`,
    ]);
    await this.git('clean', ['-C', dir, 'clean', '--quiet', '-ffdx']);
  }

  private async git(action: string, args: string[]): Promise<void> {
    const result = await this.run(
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
      { timeoutMs: GIT_TIMEOUT_MS },
    );
    if (result.exitCode !== 0) {
      const detail = result.stderr.trim().split('\n').slice(-2).join(' ');
      throw new Error(`git ${action} falló (código ${result.exitCode}): ${detail}`);
    }
  }
}

/** Para el driver falso: no hay repo que clonar. */
export class NoRepo implements RepoSource {
  constructor(private readonly rootDir: string) {}

  use<T>(project: JobProject, fn: (repoDir: string) => Promise<T>): Promise<T> {
    return fn(join(this.rootDir, project.name));
  }
}
