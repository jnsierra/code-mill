import {
  DEFAULT_PROJECT_REPO_NAME,
  DEFAULT_PROTECTED_PATHS,
  type CreateProjectRepoRequest,
  type ProjectRepo,
  type ProjectRepoKind,
} from '@code-mill/core';

/*
 * Lo que hace el formulario de un repo de un proyecto, sin React: la forma del borrador y su ida
 * y vuelta con la API. Lo usan el alta de un proyecto (su repo principal) y la pestaña «Repos».
 */

export interface RepoFormValues {
  name: string;
  kind: ProjectRepoKind;
  repoUrl: string;
  defaultBranch: string;
  /** Una entrada por línea. */
  forbiddenBranches: string;
  protectedPaths: string;
  forbiddenCommitPrefixes: string;
  /** Vacío: sin cuenta propia. */
  gitAccount: string;
}

/** Borrador de un repo nuevo. El primero de un proyecto propone el nombre «principal». */
export function emptyRepo(name = ''): RepoFormValues {
  return {
    name,
    kind: 'work',
    repoUrl: '',
    defaultBranch: 'main',
    forbiddenBranches: '',
    protectedPaths: DEFAULT_PROTECTED_PATHS.join('\n'),
    forbiddenCommitPrefixes: '',
    gitAccount: '',
  };
}

export const EMPTY_DEFAULT_REPO: RepoFormValues = emptyRepo(DEFAULT_PROJECT_REPO_NAME);

/** Una entrada por línea, sin las vacías. */
export function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/** La cuenta de git del formulario: vacía es `null`, que quita la cuenta. */
export function gitAccountOf(values: RepoFormValues): string | null {
  const account = values.gitAccount.trim();
  return account === '' ? null : account;
}

export function toRepoRequest(values: RepoFormValues): CreateProjectRepoRequest {
  return {
    name: values.name.trim(),
    kind: values.kind,
    repoUrl: values.repoUrl.trim(),
    defaultBranch: values.defaultBranch.trim(),
    forbiddenBranches: lines(values.forbiddenBranches),
    protectedPaths: lines(values.protectedPaths),
    forbiddenCommitPrefixes: lines(values.forbiddenCommitPrefixes),
    gitAccount: gitAccountOf(values),
  };
}

/** Lo que muestra el formulario para un repo que ya existe. */
export function repoFormValues(repo: ProjectRepo): RepoFormValues {
  return {
    name: repo.name,
    kind: repo.kind,
    repoUrl: repo.repoUrl,
    defaultBranch: repo.defaultBranch,
    forbiddenBranches: repo.forbiddenBranches.join('\n'),
    protectedPaths: repo.protectedPaths.join('\n'),
    forbiddenCommitPrefixes: repo.forbiddenCommitPrefixes.join('\n'),
    gitAccount: repo.gitAccount ?? '',
  };
}

/** Texto de cada tipo de repo, para la lista y el selector. */
export const REPO_KIND_LABELS: Record<ProjectRepoKind, string> = {
  work: 'trabajo',
  reference: 'referencia',
};
