import { lstat, mkdir, readdir, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PROJECT_REPO_NAME_PATTERN,
  evidenceProjectProblem,
  gitAccountProblem,
  gitAccountSchema,
  projectBranchSchema,
  projectRepoUrlSchema,
  type RunnerJob,
} from '@code-mill/core';

/*
 * Carpeta de referencia del host (`RUNNER_REFERENCE_DIR`): `<raíz>/<proyecto>/<repo>/`, una copia
 * del branch base de cada uno de los demás repos del proyecto. La mantiene el runner (los `git`
 * los hace `RepoMirror.syncReference`) y cada ejecución de agente recibe la carpeta de su
 * proyecto, de solo lectura.
 *
 * Como en evidencias: nunca se monta la raíz, ningún tramo puede ser un enlace simbólico (el
 * montaje expondría lo que apunta) y lo nuevo se arma en `<raíz>/.tmp/`, fuera de toda carpeta de
 * proyecto, y se cambia con `rename`. Del plano de control llegan nombres, URL y branch; todo se
 * valida aquí otra vez porque acaba como carpeta del host y como argumento de `git`.
 */

/** Carpeta temporal dentro de la raíz: misma partición que el destino, para que `rename` sirva. */
export const REFERENCE_TMP_DIR = '.tmp';

export type ReferenceRepoJob = RunnerJob['referenceRepos'][number];

/** Crea (si falta) una carpeta que no puede ser un enlace ni otra cosa que una carpeta. */
async function ensureRealDir(path: string): Promise<void> {
  let info = await lstat(path).catch(() => null);
  if (info === null) {
    try {
      await mkdir(path);
      return;
    } catch (error) {
      // Otra ejecución la creó a la vez: se vuelve a mirar qué es.
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      info = await lstat(path);
    }
  }
  if (info.isSymbolicLink()) throw new Error(`${path} es un enlace simbólico`);
  if (!info.isDirectory()) throw new Error(`${path} no es una carpeta`);
}

/** Las dos carpetas de un proyecto: la que se monta y la temporal, hermana suya en la raíz. */
export interface ReferenceDirs {
  /** `<raíz>/<proyecto>`: lo único que se monta en el sandbox. */
  projectDir: string;
  /** `<raíz>/.tmp`: donde se arma cada copia nueva antes de cambiarla. */
  tmpDir: string;
}

/**
 * La carpeta de referencia de un proyecto. Si falta, se crea vacía; nunca se acepta un enlace ni
 * se devuelve la raíz.
 */
export async function projectReferenceDirs(root: string, project: string): Promise<ReferenceDirs> {
  const problem = evidenceProjectProblem(project);
  if (problem !== null) throw new Error(problem);
  const resolved = await realpath(root).catch(() => null);
  if (resolved === null) throw new Error(`la carpeta de referencia ${root} no existe`);
  if (!(await lstat(resolved)).isDirectory()) {
    throw new Error(`la carpeta de referencia ${root} no es una carpeta`);
  }
  const projectDir = join(resolved, project);
  const tmpDir = join(resolved, REFERENCE_TMP_DIR);
  await ensureRealDir(projectDir);
  await ensureRealDir(tmpDir);
  return { projectDir, tmpDir };
}

/** Un repo de referencia ya validado: sus datos sirven como carpeta y como argumentos de `git`. */
export interface CheckedReferenceRepo {
  name: string;
  repoUrl: string;
  branch: string;
  gitAccount: string | null;
}

/**
 * Valida lo que el plano de control dice de un repo de referencia. Lanza con el motivo; el
 * mensaje nombra el repo solo si su nombre tiene forma de nombre.
 */
export function checkReferenceRepo(repo: ReferenceRepoJob): CheckedReferenceRepo {
  if (!PROJECT_REPO_NAME_PATTERN.test(repo.name)) throw new Error('nombre de repo inválido');
  const url = projectRepoUrlSchema.safeParse(repo.repoUrl);
  if (!url.success) throw new Error(`la URL del repo ${repo.name} no es válida`);
  const branch = projectBranchSchema.safeParse(repo.branch);
  if (!branch.success) throw new Error(`el branch del repo ${repo.name} no es válido`);
  let gitAccount: string | null = null;
  if (repo.gitAccount !== null) {
    const account = gitAccountSchema.safeParse(repo.gitAccount);
    if (!account.success) throw new Error(`la cuenta de git del repo ${repo.name} no es válida`);
    gitAccount = account.data;
  }
  const problem = gitAccountProblem(url.data, gitAccount);
  if (problem !== null) throw new Error(`repo ${repo.name}: ${problem}`);
  return { name: repo.name, repoUrl: url.data, branch: branch.data, gitAccount };
}

/**
 * Quita de la carpeta del proyecto lo que ya no es un repo suyo (uno desactivado o renombrado):
 * un agente no debe seguir leyendo código que el proyecto retiró. Solo mira los hijos directos;
 * un enlace se quita como enlace, sin seguirlo.
 */
export async function pruneReference(projectDir: string, keep: ReadonlySet<string>): Promise<void> {
  for (const entry of await readdir(projectDir, { withFileTypes: true })) {
    if (keep.has(entry.name)) continue;
    await rm(join(projectDir, entry.name), { recursive: true, force: true });
  }
}
