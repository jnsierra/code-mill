import {
  createProjectRepoRequestSchema,
  projectRepoSchema,
  type ProjectRepo,
} from '@code-mill/core';
import { describe, expect, it } from 'vitest';
import { EMPTY_DEFAULT_REPO, emptyRepo, repoFormValues, toRepoRequest } from './repo-draft.js';

const repo: ProjectRepo = projectRepoSchema.parse({
  id: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  name: 'backend',
  kind: 'reference',
  repoUrl: 'git@github.com:org/backend.git',
  defaultBranch: 'develop',
  forbiddenBranches: ['release', 'produccion'],
  protectedPaths: ['.github/', 'infra/'],
  forbiddenCommitPrefixes: ['[skip ci]'],
  gitAccount: 'banco',
  isDefault: false,
  active: true,
  createdAt: new Date(),
  updatedAt: new Date(),
});

describe('borrador de un repo', () => {
  it('un repo guardado va al formulario y vuelve igual', () => {
    expect(toRepoRequest(repoFormValues(repo))).toEqual({
      name: 'backend',
      kind: 'reference',
      repoUrl: 'git@github.com:org/backend.git',
      defaultBranch: 'develop',
      forbiddenBranches: ['release', 'produccion'],
      protectedPaths: ['.github/', 'infra/'],
      forbiddenCommitPrefixes: ['[skip ci]'],
      gitAccount: 'banco',
    });
  });

  it('las listas se leen una por línea, sin vacías, y la cuenta vacía es null', () => {
    const request = toRepoRequest({
      ...emptyRepo('web'),
      repoUrl: ' https://example.com/web.git ',
      forbiddenBranches: 'release\n\n  qa  \n',
      gitAccount: '  ',
    });
    expect(request.forbiddenBranches).toEqual(['release', 'qa']);
    expect(request.repoUrl).toBe('https://example.com/web.git');
    expect(request.gitAccount).toBeNull();
  });

  it('el borrador del repo principal, con una URL, pasa el esquema de la API', () => {
    const request = toRepoRequest({ ...EMPTY_DEFAULT_REPO, repoUrl: 'https://example.com/r.git' });
    const parsed = createProjectRepoRequestSchema.parse(request);
    expect(parsed.name).toBe('principal');
    expect(parsed.kind).toBe('work');
    expect(parsed.protectedPaths).toEqual(['.github/']);
  });
});
