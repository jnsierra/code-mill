import type { ProjectRepo } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, asc, desc, eq } from 'drizzle-orm';
import type { DbOrTx } from '../skills/service.js';

const { projectRepos } = schema;

/**
 * El repo principal de un proyecto: sobre el que trabaja una ejecución cuando nada dice otro.
 * Todo proyecto tiene uno (nace con él y la base no deja quitarlo sin poner otro), así que su
 * falta es un dato roto y no un caso de uso: quien llama decide con qué error responde.
 */
export async function loadDefaultRepo(db: DbOrTx, projectId: string): Promise<ProjectRepo | null> {
  const [repo] = await db
    .select()
    .from(projectRepos)
    .where(and(eq(projectRepos.projectId, projectId), projectRepos.isDefault));
  return repo ?? null;
}

/** Todos los repos de un proyecto, activos o no: el principal primero y el resto por nombre. */
export async function listProjectRepos(db: DbOrTx, projectId: string): Promise<ProjectRepo[]> {
  return db
    .select()
    .from(projectRepos)
    .where(eq(projectRepos.projectId, projectId))
    .orderBy(desc(projectRepos.isDefault), asc(projectRepos.name));
}

/** Un repo del proyecto por su id; el de otro proyecto es uno que no existe (`null`). */
export async function loadProjectRepo(
  db: DbOrTx,
  projectId: string,
  repoId: string,
): Promise<ProjectRepo | null> {
  const [repo] = await db
    .select()
    .from(projectRepos)
    .where(and(eq(projectRepos.projectId, projectId), eq(projectRepos.id, repoId)));
  return repo ?? null;
}

/** Un repo del proyecto por su nombre, que es como lo cita un paso de un flujo. */
export async function findProjectRepoByName(
  db: DbOrTx,
  projectId: string,
  name: string,
): Promise<ProjectRepo | null> {
  const [repo] = await db
    .select()
    .from(projectRepos)
    .where(and(eq(projectRepos.projectId, projectId), eq(projectRepos.name, name)));
  return repo ?? null;
}

/** `null` si en el repo puede trabajar una ejecución, o el motivo, para mostrar a una persona. */
export function workRepoProblem(repo: ProjectRepo): string | null {
  if (!repo.active) return `El repo ${repo.name} está inactivo`;
  if (repo.kind !== 'work') return `El repo ${repo.name} es de referencia: solo se consulta`;
  return null;
}

/** Lo que el runner necesita para traer un repo a la carpeta de referencia. Sin credenciales. */
export interface ReferenceRepo {
  name: string;
  repoUrl: string;
  branch: string;
  gitAccount: string | null;
}

/**
 * Los repos que una ejecución recibe de solo lectura: todos los activos del proyecto, de trabajo
 * o de referencia, menos aquel sobre el que trabaja (ese ya es su clon).
 */
export async function referenceReposFor(
  db: DbOrTx,
  projectId: string,
  ownRepoId: string | null,
): Promise<ReferenceRepo[]> {
  const repos = await listProjectRepos(db, projectId);
  return repos
    .filter((repo) => repo.active && repo.id !== ownRepoId)
    .map((repo) => ({
      name: repo.name,
      repoUrl: repo.repoUrl,
      branch: repo.defaultBranch,
      gitAccount: repo.gitAccount,
    }))
    .sort((left, right) => left.name.localeCompare(right.name));
}

/**
 * Lo mismo para una vista previa, que no tiene ejecución: el repo propio es el que nombra el
 * paso, si no el del agente, si no el principal. Así lo que se ve es lo que se ejecutaría.
 */
export async function previewReferenceRepos(
  db: DbOrTx,
  projectId: string,
  own: { repoName?: string | undefined; agentRepoId: string | null },
): Promise<ReferenceRepo[]> {
  const named =
    own.repoName === undefined ? null : await findProjectRepoByName(db, projectId, own.repoName);
  const ownRepoId = named?.id ?? own.agentRepoId ?? (await loadDefaultRepo(db, projectId))?.id;
  return referenceReposFor(db, projectId, ownRepoId ?? null);
}
