import { projectDetailResponseSchema, projectListResponseSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog } = schema;

let ctx: TestContext;
/** Superadmin: los proyectos son globales y solo él los crea y los cambia. */
let admin: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let counter = 0;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('superadmin');
  operador = await ctx.loginAs('operador');
  lector = await ctx.loginAs('lector');
});

afterAll(async () => {
  await ctx.destroy();
});

const valid = () => ({
  name: `proyecto-${(counter += 1)}`,
  repoUrl: 'https://github.com/octocat/Hello-World.git',
});

async function createProject(overrides: Record<string, unknown> = {}) {
  const response = await admin.request({
    method: 'POST',
    url: '/api/projects',
    payload: { ...valid(), ...overrides },
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ project: { id: string; name: string } }>().project;
}

function audit(entityId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(auditLog.id);
}

describe('proyectos', () => {
  it('crea con valores por defecto y lo audita', async () => {
    const project = await createProject({
      allowedNetworkHosts: ['API.example.com', '*.npmjs.org'],
    });
    const detail = projectDetailResponseSchema.parse(
      (await admin.request({ method: 'GET', url: `/api/projects/${project.id}` })).json(),
    );

    expect(detail.project).toMatchObject({
      defaultBranch: 'main',
      defaultEngine: 'claude',
      allowedNetworkHosts: ['api.example.com', '*.npmjs.org'],
      active: true,
    });
    expect((await audit(project.id)).map((entry) => entry.action)).toEqual(['project.create']);
  });

  it('lista con el número de canales y usuarios', async () => {
    const project = await createProject();
    await admin.request({
      method: 'POST',
      url: `${ctx.apiOf(project.id)}/slack-channels`,
      payload: { slackChannelId: 'C0LISTA0001' },
    });
    const list = projectListResponseSchema.parse(
      (await admin.request({ method: 'GET', url: '/api/projects' })).json(),
    );

    expect(list.projects.find((item) => item.id === project.id)).toMatchObject({
      slackChannelCount: 1,
      slackUserCount: 0,
    });
  });

  it('rechaza un nombre repetido', async () => {
    const project = await createProject();
    const response = await admin.request({
      method: 'POST',
      url: '/api/projects',
      payload: { ...valid(), name: project.name },
    });

    expect(response.statusCode).toBe(409);
  });

  it.each([
    ['opción de git', { repoUrl: '--upload-pack=touch /tmp/x' }],
    ['transporte ext', { repoUrl: 'ext::sh -c "id"' }],
    ['ruta local', { repoUrl: '/etc/passwd' }],
    ['file://', { repoUrl: 'file:///etc' }],
    ['http sin TLS', { repoUrl: 'http://example.com/repo.git' }],
    ['rama que parece opción', { defaultBranch: '--force' }],
    ['rama con ..', { defaultBranch: 'a..b' }],
    ['motor desconocido', { defaultEngine: 'gpt' }],
    ['host con esquema', { allowedNetworkHosts: ['https://example.com'] }],
    ['host con espacios', { allowedNetworkHosts: ['example.com; rm -rf /'] }],
    ['nombre con barra', { name: '../otro' }],
  ])('rechaza %s', async (_name, overrides) => {
    const response = await admin.request({
      method: 'POST',
      url: '/api/projects',
      payload: { ...valid(), ...overrides },
    });

    expect(response.statusCode, response.body).toBe(400);
  });

  it.each([
    ['branch prohibido que parece opción', { forbiddenBranches: ['--delete'] }],
    ['ruta protegida absoluta', { protectedPaths: ['/etc'] }],
    ['ruta protegida que sale del repo', { protectedPaths: ['../otro'] }],
    ['ruta protegida con patrón', { protectedPaths: ['*.yml'] }],
    ['prefijo de commit con salto de línea', { forbiddenCommitPrefixes: ['a\nb'] }],
    ['autor que parece opción', { gitAuthorName: '--global' }],
    ['autor con salto de línea', { gitAuthorName: 'Ana\n[user]' }],
    ['correo de autor con espacio', { gitAuthorEmail: 'ana @example.com' }],
    ['correo de autor que parece opción', { gitAuthorEmail: '-c@x' }],
  ])('rechaza %s, al crear y al editar', async (_name, overrides) => {
    const created = await admin.request({
      method: 'POST',
      url: '/api/projects',
      payload: { ...valid(), ...overrides },
    });
    expect(created.statusCode, created.body).toBe(400);

    const project = await createProject();
    const edited = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: overrides,
    });
    expect(edited.statusCode, edited.body).toBe(400);
  });

  it('nace con el autor de commits por defecto, que se edita y se audita', async () => {
    const project = await createProject();
    const before = projectDetailResponseSchema.parse(
      (await admin.request({ method: 'GET', url: `/api/projects/${project.id}` })).json(),
    );
    expect(before.project).toMatchObject({
      gitAuthorName: 'code-mill',
      gitAuthorEmail: 'code-mill@localhost',
    });

    const changes = { gitAuthorName: 'Fábrica de Ana', gitAuthorEmail: 'fabrica@example.com' };
    const edited = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: changes,
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(projectDetailResponseSchema.parse(edited.json()).project).toMatchObject(changes);
    expect((await audit(project.id))[1]?.details).toMatchObject({
      changes: {
        gitAuthorName: { from: 'code-mill', to: 'Fábrica de Ana' },
        gitAuthorEmail: { from: 'code-mill@localhost', to: 'fabrica@example.com' },
      },
    });
  });

  it('nace sin cuenta de git; se pone, se cambia y se quita, y se audita', async () => {
    const ssh = 'git@github.com:example/demo.git';
    const project = await createProject({ repoUrl: ssh });
    const detail = async () =>
      projectDetailResponseSchema.parse(
        (await admin.request({ method: 'GET', url: `/api/projects/${project.id}` })).json(),
      ).project;
    expect((await detail()).gitAccount).toBeNull();

    const patch = (payload: Record<string, unknown>) =>
      admin.request({ method: 'PATCH', url: `/api/projects/${project.id}`, payload });
    expect((await patch({ gitAccount: 'personal' })).statusCode).toBe(200);
    expect((await detail()).gitAccount).toBe('personal');
    expect((await patch({ gitAccount: null })).statusCode).toBe(200);
    expect((await detail()).gitAccount).toBeNull();

    const entries = await audit(project.id);
    expect(entries.map((entry) => entry.details)).toMatchObject([
      { gitAccount: null },
      { changes: { gitAccount: { from: null, to: 'personal' } } },
      { changes: { gitAccount: { from: 'personal', to: null } } },
    ]);
  });

  it('nace sin perfil de IA; se pone, se cambia y se quita, y se audita solo el nombre', async () => {
    const project = await createProject();
    const detail = async () =>
      projectDetailResponseSchema.parse(
        (await admin.request({ method: 'GET', url: `/api/projects/${project.id}` })).json(),
      ).project;
    expect((await detail()).engineProfile).toBeNull();

    const patch = (payload: Record<string, unknown>) =>
      admin.request({ method: 'PATCH', url: `/api/projects/${project.id}`, payload });
    expect((await patch({ engineProfile: 'banco' })).statusCode).toBe(200);
    expect((await detail()).engineProfile).toBe('banco');
    // Editar otro campo no lo toca.
    expect((await patch({ defaultBranch: 'develop' })).statusCode).toBe(200);
    expect((await detail()).engineProfile).toBe('banco');
    expect((await patch({ engineProfile: null })).statusCode).toBe(200);
    expect((await detail()).engineProfile).toBeNull();

    const entries = await audit(project.id);
    expect(entries.map((entry) => entry.details)).toMatchObject([
      { engineProfile: null },
      { changes: { engineProfile: { from: null, to: 'banco' } } },
      { changes: { defaultBranch: { to: 'develop' } } },
      { changes: { engineProfile: { from: 'banco', to: null } } },
    ]);

    const created = await createProject({ engineProfile: 'personal' });
    expect(
      (await admin.request({ method: 'GET', url: `/api/projects/${created.id}` })).json<{
        project: { engineProfile: string | null };
      }>().project.engineProfile,
    ).toBe('personal');
  });

  it('rechaza un perfil de IA que no sea un nombre, al crear y al editar', async () => {
    const project = await createProject();
    for (const engineProfile of ['--global', 'Banco', 'a b', '', 'x'.repeat(33), '/etc/passwd']) {
      const created = await admin.request({
        method: 'POST',
        url: '/api/projects',
        payload: { ...valid(), engineProfile },
      });
      expect(created.statusCode, engineProfile).toBe(400);
      const patched = await admin.request({
        method: 'PATCH',
        url: `/api/projects/${project.id}`,
        payload: { engineProfile },
      });
      expect(patched.statusCode, engineProfile).toBe(400);
    }
  });

  it('crea con cuenta de git y la deja en la auditoría', async () => {
    const project = await createProject({
      repoUrl: 'ssh://git@github.com/example/demo.git',
      gitAccount: 'banco',
    });
    const detail = projectDetailResponseSchema.parse(
      (await admin.request({ method: 'GET', url: `/api/projects/${project.id}` })).json(),
    );
    expect(detail.project.gitAccount).toBe('banco');
    expect((await audit(project.id))[0]?.details).toMatchObject({ gitAccount: 'banco' });
  });

  it('rechaza una cuenta de git inválida o con URL https, también por separado al editar', async () => {
    for (const payload of [
      { ...valid(), repoUrl: 'git@github.com:example/demo.git', gitAccount: '--upload-pack=x' },
      { ...valid(), gitAccount: 'banco' },
    ]) {
      const response = await admin.request({ method: 'POST', url: '/api/projects', payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }

    const https = await createProject();
    const withAccount = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${https.id}`,
      payload: { gitAccount: 'banco' },
    });
    expect(withAccount.statusCode, withAccount.body).toBe(400);
    expect(withAccount.json<{ error: string }>().error).toMatch(/ssh/);

    const ssh = await createProject({
      repoUrl: 'git@github.com:example/demo.git',
      gitAccount: 'banco',
    });
    const toHttps = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${ssh.id}`,
      payload: { repoUrl: 'https://github.com/example/demo.git' },
    });
    expect(toHttps.statusCode, toHttps.body).toBe(400);
    // Cambiar a https y quitar la cuenta a la vez sí vale.
    const both = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${ssh.id}`,
      payload: { repoUrl: 'https://github.com/example/demo.git', gitAccount: null },
    });
    expect(both.statusCode, both.body).toBe(200);
    // Los rechazos no escribieron auditoría.
    expect((await audit(https.id)).map((entry) => entry.action)).toEqual(['project.create']);
  });

  it('nace con .github/ protegida; las barreras del push se editan y se auditan', async () => {
    const project = await createProject();
    const before = projectDetailResponseSchema.parse(
      (await admin.request({ method: 'GET', url: `/api/projects/${project.id}` })).json(),
    );
    expect(before.project).toMatchObject({
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
      forbiddenCommitPrefixes: [],
    });

    const changes = {
      forbiddenBranches: ['release', 'produccion'],
      protectedPaths: ['.github/', 'deploy'],
      forbiddenCommitPrefixes: ['[skip ci]', 'release:'],
    };
    const denied = await operador.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: changes,
    });
    expect(denied.statusCode).toBe(403);
    const edited = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: changes,
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(projectDetailResponseSchema.parse(edited.json()).project).toMatchObject(changes);

    const entries = await audit(project.id);
    expect(entries.map((entry) => entry.action)).toEqual(['project.create', 'project.update']);
    expect(entries[1]?.details).toMatchObject({
      changes: {
        forbiddenBranches: { from: [], to: ['release', 'produccion'] },
        protectedPaths: { from: ['.github/'], to: ['.github/', 'deploy'] },
        forbiddenCommitPrefixes: { from: [], to: ['[skip ci]', 'release:'] },
      },
    });

    // Quitar la protección por defecto es una decisión explícita del administrador.
    const cleared = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { protectedPaths: [] },
    });
    expect(projectDetailResponseSchema.parse(cleared.json()).project.protectedPaths).toEqual([]);
  });

  it.each([
    'https://github.com/org/repo.git',
    'ssh://git@github.com/org/repo.git',
    'git@github.com:org/repo.git',
  ])('acepta %s', async (repoUrl) => {
    await createProject({ repoUrl });
  });

  it('edita, audita solo lo que cambió y desactiva', async () => {
    const project = await createProject();
    const edited = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { defaultBranch: 'develop', defaultEngine: 'claude' },
    });
    expect(edited.statusCode).toBe(200);
    expect(projectDetailResponseSchema.parse(edited.json()).project.defaultBranch).toBe('develop');

    const off = await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { active: false },
    });
    expect(projectDetailResponseSchema.parse(off.json()).project.active).toBe(false);

    const entries = await audit(project.id);
    expect(entries.map((entry) => entry.action)).toEqual([
      'project.create',
      'project.update',
      'project.deactivate',
    ]);
    expect(entries[1]?.details).toMatchObject({
      changes: { defaultBranch: { from: 'main', to: 'develop' } },
    });
    expect(Object.keys((entries[1]?.details as { changes: object }).changes)).toEqual([
      'defaultBranch',
    ]);
  });

  it('un cambio sin cambios no escribe auditoría', async () => {
    const project = await createProject();
    await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { defaultBranch: 'main' },
    });

    expect(await audit(project.id)).toHaveLength(1);
  });

  it('responde 404 si no existe', async () => {
    const id = '00000000-0000-4000-8000-000000000000';
    expect((await lector.request({ method: 'GET', url: `/api/projects/${id}` })).statusCode).toBe(
      404,
    );
    expect(
      (
        await admin.request({
          method: 'PATCH',
          url: `/api/projects/${id}`,
          payload: { active: false },
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('canales y usuarios de Slack', () => {
  it('asocia y quita canales; un canal pertenece a un solo proyecto', async () => {
    const first = await createProject();
    const second = await createProject();
    const added = await admin.request({
      method: 'POST',
      url: `${ctx.apiOf(first.id)}/slack-channels`,
      payload: { slackChannelId: 'C0C9LQHURJS', name: 'agente-poc' },
    });
    expect(added.statusCode).toBe(201);
    const detail = projectDetailResponseSchema.parse(added.json());
    expect(detail.slackChannels).toMatchObject([
      { slackChannelId: 'C0C9LQHURJS', name: 'agente-poc' },
    ]);

    const stolen = await admin.request({
      method: 'POST',
      url: `${ctx.apiOf(second.id)}/slack-channels`,
      payload: { slackChannelId: 'C0C9LQHURJS' },
    });
    expect(stolen.statusCode).toBe(409);

    // No se puede quitar a través de otro proyecto.
    const channelId = detail.slackChannels[0]?.id ?? '';
    const wrong = await admin.request({
      method: 'DELETE',
      url: `${ctx.apiOf(second.id)}/slack-channels/${channelId}`,
    });
    expect(wrong.statusCode).toBe(404);

    const removed = await admin.request({
      method: 'DELETE',
      url: `${ctx.apiOf(first.id)}/slack-channels/${channelId}`,
    });
    expect(projectDetailResponseSchema.parse(removed.json()).slackChannels).toHaveLength(0);
    expect((await audit(first.id)).map((entry) => entry.action)).toEqual([
      'project.create',
      'project.slack_channel_add',
      'project.slack_channel_remove',
    ]);
  });

  it('permite y quita usuarios; no repite el mismo en un proyecto', async () => {
    const project = await createProject();
    const url = `${ctx.apiOf(project.id)}/slack-users`;
    const added = await admin.request({
      method: 'POST',
      url,
      payload: { slackUserId: 'U0123ABCDEF' },
    });
    expect(added.statusCode).toBe(201);
    expect(
      (await admin.request({ method: 'POST', url, payload: { slackUserId: 'U0123ABCDEF' } }))
        .statusCode,
    ).toBe(409);

    const userRow = projectDetailResponseSchema.parse(added.json()).slackUsers[0]?.id ?? '';
    const removed = await admin.request({ method: 'DELETE', url: `${url}/${userRow}` });
    expect(projectDetailResponseSchema.parse(removed.json()).slackUsers).toHaveLength(0);
    expect((await audit(project.id)).map((entry) => entry.action)).toEqual([
      'project.create',
      'project.slack_user_add',
      'project.slack_user_remove',
    ]);
  });

  it.each([
    ['slack-channels', { slackChannelId: '#general' }],
    ['slack-channels', { slackChannelId: 'U0123ABCDEF' }],
    ['slack-users', { slackUserId: '@alguien' }],
  ])('rechaza identificadores con otra forma en %s', async (path, payload) => {
    const project = await createProject();
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.apiOf(project.id)}/${path}`,
      payload,
    });

    expect(response.statusCode).toBe(400);
  });
});

describe('permisos de proyectos', () => {
  it('ni el admin de un proyecto cambia proyectos: es cosa de un superadmin', async () => {
    const project = await createProject();
    const projectAdmin = await ctx.loginAs('admin');
    for (const session of [projectAdmin, operador, lector]) {
      expect((await session.request({ method: 'GET', url: '/api/projects' })).statusCode).toBe(200);
      const attempts = [
        { method: 'POST', url: '/api/projects', payload: valid() },
        { method: 'PATCH', url: `/api/projects/${project.id}`, payload: { active: false } },
      ] as const;
      for (const attempt of attempts) {
        const response = await session.request(attempt);
        expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(403);
      }
    }
    expect(await audit(project.id)).toHaveLength(1);
  });

  it('los canales y usuarios de Slack los cambia el admin del proyecto, y solo del suyo', async () => {
    const project = await createProject();
    const projectAdmin = await ctx.loginAs('admin', { projectId: project.id });
    const api = ctx.apiOf(project.id);

    const channel = await projectAdmin.request({
      method: 'POST',
      url: `${api}/slack-channels`,
      payload: { slackChannelId: 'C0PERMISO01', name: 'del-admin' },
    });
    expect(channel.statusCode, channel.body).toBe(201);
    const user = await projectAdmin.request({
      method: 'POST',
      url: `${api}/slack-users`,
      payload: { slackUserId: 'U0PERMISO01' },
    });
    expect(user.statusCode, user.body).toBe(201);
    const detail = projectDetailResponseSchema.parse(user.json());
    const channelRow = detail.slackChannels[0]?.id ?? '';
    const userRow = detail.slackUsers[0]?.id ?? '';

    // Operador y lector del mismo proyecto: 403. Quien no es miembro (aunque sea admin de otro):
    // el 404 de un proyecto que no existe.
    const attempts = [
      {
        method: 'POST',
        url: `${api}/slack-channels`,
        payload: { slackChannelId: 'C0PERMISO02' },
      },
      { method: 'POST', url: `${api}/slack-users`, payload: { slackUserId: 'U0PERMISO02' } },
      { method: 'DELETE', url: `${api}/slack-channels/${channelRow}` },
      { method: 'DELETE', url: `${api}/slack-users/${userRow}` },
    ] as const;
    const insiders = [
      await ctx.loginAs('operador', { projectId: project.id }),
      await ctx.loginAs('lector', { projectId: project.id }),
    ];
    for (const session of insiders) {
      for (const attempt of attempts) {
        const response = await session.request(attempt);
        expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(403);
      }
    }
    const outsider = await ctx.loginAs('admin');
    for (const attempt of attempts) {
      const response = await outsider.request(attempt);
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    // Un admin de otro proyecto tampoco quita lo de este usando su propia ruta.
    for (const [path, row] of [
      ['slack-channels', channelRow],
      ['slack-users', userRow],
    ] as const) {
      const wrong = await outsider.request({
        method: 'DELETE',
        url: `${ctx.projectApi}/${path}/${row}`,
      });
      expect(wrong.statusCode, path).toBe(404);
    }

    expect(
      (await projectAdmin.request({ method: 'DELETE', url: `${api}/slack-channels/${channelRow}` }))
        .statusCode,
    ).toBe(200);
    expect(
      (await projectAdmin.request({ method: 'DELETE', url: `${api}/slack-users/${userRow}` }))
        .statusCode,
    ).toBe(200);
    expect((await audit(project.id)).map((entry) => entry.action)).toEqual([
      'project.create',
      'project.slack_channel_add',
      'project.slack_user_add',
      'project.slack_channel_remove',
      'project.slack_user_remove',
    ]);
  });

  it('cada persona ve solo sus proyectos; un superadmin, todos', async () => {
    const hidden = await createProject();
    const names = async (session: LoggedIn) =>
      projectListResponseSchema
        .parse((await session.request({ method: 'GET', url: '/api/projects' })).json())
        .projects.map((project) => project.name);

    // Miembros del proyecto A: no saben del B ni de los que crea esta prueba.
    for (const session of [operador, lector]) {
      expect(await names(session)).toEqual(['proyecto-de-pruebas']);
    }
    const inB = await ctx.loginAs('lector', { projectId: ctx.otherProjectId });
    expect(await names(inB)).toEqual(['otro-proyecto-de-pruebas']);
    const all = await names(admin);
    expect(all).toContain(hidden.name);
    expect(all).toContain('proyecto-de-pruebas');
    expect(all).toContain('otro-proyecto-de-pruebas');
  });

  it('el detalle de un proyecto ajeno responde el mismo 404 que uno que no existe', async () => {
    const own = await lector.request({ method: 'GET', url: `/api/projects/${ctx.projectId}` });
    expect(own.statusCode).toBe(200);
    expect(projectDetailResponseSchema.parse(own.json()).project.name).toBe('proyecto-de-pruebas');

    const foreign = await lector.request({
      method: 'GET',
      url: `/api/projects/${ctx.otherProjectId}`,
    });
    const missing = await lector.request({
      method: 'GET',
      url: '/api/projects/00000000-0000-4000-8000-000000000000',
    });
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(missing.body);
    // Un superadmin sí lo ve, sin ser miembro.
    const root = await admin.request({ method: 'GET', url: `/api/projects/${ctx.otherProjectId}` });
    expect(root.statusCode).toBe(200);
  });

  it('la auditoría de un proyecto lleva su project_id', async () => {
    const project = await createProject();
    await admin.request({
      method: 'PATCH',
      url: `/api/projects/${project.id}`,
      payload: { defaultBranch: 'develop' },
    });
    const entries = await audit(project.id);
    expect(entries.map((entry) => [entry.action, entry.projectId])).toEqual([
      ['project.create', project.id],
      ['project.update', project.id],
    ]);
  });

  it('sin sesión responde 401', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/projects' })).statusCode).toBe(401);
  });
});
