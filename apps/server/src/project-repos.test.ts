import {
  MAX_PROJECT_REPOS,
  projectDetailResponseSchema,
  projectRepoResponseSchema,
  type ProjectRepo,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, projectRepos } = schema;

let ctx: TestContext;
/** Superadmin: los repos son datos del proyecto en sí y solo él los cambia. */
let root: LoggedIn;
let admin: LoggedIn;
let lector: LoggedIn;
let counter = 0;

beforeAll(async () => {
  ctx = await createTestContext();
  root = await ctx.loginAs('superadmin');
  admin = await ctx.loginAs('admin');
  lector = await ctx.loginAs('lector');
});

afterAll(async () => {
  await ctx.destroy();
});

async function createProject(overrides: Record<string, unknown> = {}): Promise<string> {
  const response = await root.request({
    method: 'POST',
    url: '/api/projects',
    payload: {
      name: `con-repos-${(counter += 1)}`,
      repoUrl: 'https://github.com/example/principal.git',
      ...overrides,
    },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ project: { id: string } }>().project.id;
}

const reposUrl = (projectId: string) => `/api/projects/${projectId}/repos`;

async function addRepo(projectId: string, payload: Record<string, unknown>): Promise<ProjectRepo> {
  const response = await root.request({ method: 'POST', url: reposUrl(projectId), payload });
  expect(response.statusCode, response.body).toBe(201);
  return projectRepoResponseSchema.parse(response.json()).repo;
}

function patchRepo(projectId: string, repoId: string, payload: Record<string, unknown>) {
  return root.request({ method: 'PATCH', url: `${reposUrl(projectId)}/${repoId}`, payload });
}

async function reposOf(projectId: string, as: LoggedIn = root): Promise<ProjectRepo[]> {
  const response = await as.request({ method: 'GET', url: `/api/projects/${projectId}` });
  expect(response.statusCode, response.body).toBe(200);
  return projectDetailResponseSchema.parse(response.json()).repos;
}

function audit(entityId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(auditLog.id);
}

describe('repos de un proyecto', () => {
  it('se agregan varios, cada uno con su cuenta, y salen con el principal primero', async () => {
    const projectId = await createProject({ repoName: 'backend' });
    const web = await addRepo(projectId, {
      name: 'web',
      repoUrl: 'git@github.com:example/web.git',
      defaultBranch: 'develop',
      gitAccount: 'banco',
      forbiddenBranches: ['release'],
    });
    const docs = await addRepo(projectId, {
      name: 'design-system',
      kind: 'reference',
      repoUrl: 'ssh://git@gitlab.example.com/otra/design-system.git',
      gitAccount: 'personal',
    });

    expect(web).toMatchObject({
      projectId,
      kind: 'work',
      defaultBranch: 'develop',
      gitAccount: 'banco',
      forbiddenBranches: ['release'],
      protectedPaths: ['.github/'],
      isDefault: false,
      active: true,
    });
    expect(docs).toMatchObject({ kind: 'reference', gitAccount: 'personal', isDefault: false });
    expect((await reposOf(projectId)).map((repo) => [repo.name, repo.isDefault])).toEqual([
      ['backend', true],
      ['design-system', false],
      ['web', false],
    ]);

    const [entry] = await audit(web.id);
    expect(entry).toMatchObject({
      action: 'project_repo.create',
      entityType: 'project_repo',
      projectId,
      details: { name: 'web', gitAccount: 'banco' },
    });
  });

  it('un miembro del proyecto los ve; solo un superadmin los crea o los cambia', async () => {
    const [principal] = await reposOf(ctx.projectId, lector);
    expect(principal).toMatchObject({ name: 'principal', isDefault: true });
    if (!principal) throw new Error('el proyecto de pruebas no tiene repo principal');

    const payload = { name: 'otro', repoUrl: 'https://example.com/otro.git' };
    for (const person of [admin, lector]) {
      const created = await person.request({
        method: 'POST',
        url: reposUrl(ctx.projectId),
        payload,
      });
      expect(created.statusCode).toBe(403);
      const patched = await person.request({
        method: 'PATCH',
        url: `${reposUrl(ctx.projectId)}/${principal.id}`,
        payload: { defaultBranch: 'develop' },
      });
      expect(patched.statusCode).toBe(403);
    }
    expect(await reposOf(ctx.projectId)).toHaveLength(1);
  });

  it('el nombre es único por proyecto, y el mismo nombre vale en otro', async () => {
    const one = await createProject();
    const other = await createProject();
    await addRepo(one, { name: 'web', repoUrl: 'https://example.com/web.git' });
    await addRepo(other, { name: 'web', repoUrl: 'https://example.com/web.git' });

    const repeated = await root.request({
      method: 'POST',
      url: reposUrl(one),
      payload: { name: 'web', repoUrl: 'https://example.com/web2.git' },
    });
    expect(repeated.statusCode).toBe(409);
    const [principal] = await reposOf(one);
    const renamed = await patchRepo(one, principal?.id ?? '', { name: 'web' });
    expect(renamed.statusCode).toBe(409);
  });

  it.each([
    ['nombre que parece opción', { name: '--upload-pack=x' }],
    ['nombre con barra', { name: '../otro' }],
    ['nombre con mayúsculas', { name: 'Web' }],
    ['nombre que es un punto', { name: '.' }],
    ['tipo desconocido', { kind: 'espejo' }],
    ['URL que es una opción de git', { repoUrl: '--upload-pack=touch /tmp/x' }],
    ['transporte ext', { repoUrl: 'ext::sh -c "id"' }],
    ['ruta local', { repoUrl: '/etc/passwd' }],
    ['rama que parece opción', { defaultBranch: '--force' }],
    ['branch prohibido que parece opción', { forbiddenBranches: ['--delete'] }],
    ['ruta protegida que sale del repo', { protectedPaths: ['../otro'] }],
    ['prefijo de commit con salto de línea', { forbiddenCommitPrefixes: ['a\nb'] }],
    ['cuenta de git que parece opción', { gitAccount: '--global' }],
  ])('rechaza %s, al crear y al editar', async (_name, overrides) => {
    const projectId = await createProject({ repoUrl: 'git@github.com:example/principal.git' });
    const created = await root.request({
      method: 'POST',
      url: reposUrl(projectId),
      payload: { name: 'web', repoUrl: 'git@github.com:example/web.git', ...overrides },
    });
    expect(created.statusCode, created.body).toBe(400);

    const [principal] = await reposOf(projectId);
    const edited = await patchRepo(projectId, principal?.id ?? '', overrides);
    expect(edited.statusCode, edited.body).toBe(400);
    expect(await reposOf(projectId)).toHaveLength(1);
  });

  it('una cuenta de git solo vale con URL ssh, también cuando llegan por separado', async () => {
    const projectId = await createProject();
    const https = await root.request({
      method: 'POST',
      url: reposUrl(projectId),
      payload: { name: 'web', repoUrl: 'https://example.com/web.git', gitAccount: 'banco' },
    });
    expect(https.statusCode, https.body).toBe(400);

    const [principal] = await reposOf(projectId);
    const principalId = principal?.id ?? '';
    const withAccount = await patchRepo(projectId, principalId, { gitAccount: 'banco' });
    expect(withAccount.statusCode, withAccount.body).toBe(400);
    expect(withAccount.json<{ error: string }>().error).toMatch(/ssh/);

    const ssh = await addRepo(projectId, {
      name: 'web',
      repoUrl: 'git@github.com:example/web.git',
      gitAccount: 'banco',
    });
    const toHttps = await patchRepo(projectId, ssh.id, { repoUrl: 'https://example.com/web.git' });
    expect(toHttps.statusCode, toHttps.body).toBe(400);
    // Cambiar a https y quitar la cuenta a la vez sí vale.
    const both = await patchRepo(projectId, ssh.id, {
      repoUrl: 'https://example.com/web.git',
      gitAccount: null,
    });
    expect(both.statusCode, both.body).toBe(200);
    expect(projectRepoResponseSchema.parse(both.json()).repo).toMatchObject({
      repoUrl: 'https://example.com/web.git',
      gitAccount: null,
    });
    // Los rechazos no escribieron auditoría.
    expect(await audit(principalId)).toHaveLength(0);
  });

  it('las barreras del push se editan por repo y se audita solo lo que cambió', async () => {
    const projectId = await createProject();
    const [principal] = await reposOf(projectId);
    const principalId = principal?.id ?? '';
    const web = await addRepo(projectId, { name: 'web', repoUrl: 'https://example.com/web.git' });

    const changes = {
      forbiddenBranches: ['release', 'produccion'],
      protectedPaths: ['.github/', 'deploy'],
      forbiddenCommitPrefixes: ['[skip ci]', 'release:'],
    };
    const edited = await patchRepo(projectId, principalId, {
      ...changes,
      defaultBranch: 'main',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(projectRepoResponseSchema.parse(edited.json()).repo).toMatchObject(changes);
    // El otro repo conserva las suyas.
    expect((await reposOf(projectId)).find((repo) => repo.id === web.id)).toMatchObject({
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
      forbiddenCommitPrefixes: [],
    });

    const entries = await audit(principalId);
    expect(entries.map((entry) => entry.action)).toEqual(['project_repo.update']);
    expect(entries[0]?.projectId).toBe(projectId);
    expect(entries[0]?.details).toEqual({
      name: 'principal',
      changes: {
        forbiddenBranches: { from: [], to: ['release', 'produccion'] },
        protectedPaths: { from: ['.github/'], to: ['.github/', 'deploy'] },
        forbiddenCommitPrefixes: { from: [], to: ['[skip ci]', 'release:'] },
      },
    });

    // Sin cambios no hay otra entrada.
    expect((await patchRepo(projectId, principalId, { defaultBranch: 'main' })).statusCode).toBe(
      200,
    );
    expect(await audit(principalId)).toHaveLength(1);
    // Quitar la protección por defecto es una decisión explícita.
    const cleared = await patchRepo(projectId, principalId, { protectedPaths: [] });
    expect(projectRepoResponseSchema.parse(cleared.json()).repo.protectedPaths).toEqual([]);
  });

  it('cambiar el principal suelta al anterior; el principal no se desactiva ni pasa a referencia', async () => {
    const projectId = await createProject();
    const [principal] = await reposOf(projectId);
    const principalId = principal?.id ?? '';
    const web = await addRepo(projectId, { name: 'web', repoUrl: 'https://example.com/web.git' });
    const docs = await addRepo(projectId, {
      name: 'docs',
      kind: 'reference',
      repoUrl: 'https://example.com/docs.git',
    });

    for (const payload of [{ active: false }, { kind: 'reference' }]) {
      const response = await patchRepo(projectId, principalId, payload);
      expect(response.statusCode, JSON.stringify(payload)).toBe(409);
    }
    // Uno de referencia o inactivo no puede ser el principal.
    expect((await patchRepo(projectId, docs.id, { isDefault: true })).statusCode).toBe(409);
    expect((await patchRepo(projectId, web.id, { active: false })).statusCode).toBe(200);
    expect((await patchRepo(projectId, web.id, { isDefault: true })).statusCode).toBe(409);
    expect((await reposOf(projectId)).filter((repo) => repo.isDefault)).toMatchObject([
      { id: principalId },
    ]);

    // Activarlo y hacerlo principal en la misma petición sí vale.
    const promoted = await patchRepo(projectId, web.id, { active: true, isDefault: true });
    expect(promoted.statusCode, promoted.body).toBe(200);
    const after = await reposOf(projectId);
    expect(after.filter((repo) => repo.isDefault).map((repo) => repo.name)).toEqual(['web']);
    expect(after[0]?.name).toBe('web');
    expect((await audit(web.id)).at(-1)?.details).toMatchObject({ becomesDefault: true });
    // El anterior ya se puede desactivar.
    expect((await patchRepo(projectId, principalId, { active: false })).statusCode).toBe(200);
  });

  it('un repo de otro proyecto no existe para esta ruta', async () => {
    const one = await createProject();
    const other = await createProject();
    const foreign = await addRepo(other, { name: 'web', repoUrl: 'https://example.com/web.git' });

    const response = await patchRepo(one, foreign.id, { defaultBranch: 'develop' });
    const missing = await patchRepo(one, '00000000-0000-4000-8000-000000000000', {
      defaultBranch: 'develop',
    });
    expect(response.statusCode).toBe(404);
    expect(response.body).toBe(missing.body);
    const [untouched] = await ctx.database.db
      .select()
      .from(projectRepos)
      .where(and(eq(projectRepos.projectId, other), eq(projectRepos.id, foreign.id)));
    expect(untouched?.defaultBranch).toBe('main');

    const noProject = await root.request({
      method: 'POST',
      url: reposUrl('00000000-0000-4000-8000-000000000000'),
      payload: { name: 'web', repoUrl: 'https://example.com/web.git' },
    });
    expect(noProject.statusCode).toBe(404);
  });

  it(`un proyecto admite ${MAX_PROJECT_REPOS} repos como mucho`, async () => {
    const projectId = await createProject();
    for (let index = 1; index < MAX_PROJECT_REPOS; index += 1) {
      await addRepo(projectId, {
        name: `repo-${index}`,
        kind: 'reference',
        repoUrl: `https://example.com/repo-${index}.git`,
      });
    }
    const extra = await root.request({
      method: 'POST',
      url: reposUrl(projectId),
      payload: { name: 'uno-mas', repoUrl: 'https://example.com/mas.git' },
    });
    expect(extra.statusCode).toBe(409);
    expect(await reposOf(projectId)).toHaveLength(MAX_PROJECT_REPOS);
  });
});
