import { agentPreviewResponseSchema, type RunnerJob } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, runEvents, runs, runners } = schema;

const TOKEN = 'figd_tok-ultra-secreto-123';

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let lector: LoggedIn;
let operador: LoggedIn;
let projectId: string;
let secretId: string;
let skillId: string;
let otherSkillId: string;
let counter = 0;
let runnerToken: string;

const baseAgent = () => ({
  name: `agente-api-${(counter += 1)}`,
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: 'Eres un agente de prueba.',
  maxDurationSeconds: 600,
  maxTurns: 20,
});
const api = (over: Record<string, unknown> = {}) => ({
  name: 'figma',
  host: 'api.figma.com',
  header: 'X-Figma-Token',
  secretId,
  env: 'FIGMA_TOKEN',
  skillId,
  ...over,
});
const withApi = (over: Record<string, unknown> = {}) => ({
  externalApis: [api()],
  skills: [{ skillId, version: null }],
  ...over,
});

const createAgent = (extra: Record<string, unknown> = withApi()) =>
  admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: { ...baseAgent(), ...extra },
  });
const idOf = (response: { json: () => unknown }) =>
  (response.json() as { agentId: string }).agentId;
const errorOf = (response: { json: () => unknown }) => (response.json() as { error: string }).error;

async function setHosts(hosts: string[]) {
  const response = await root.request({
    method: 'PATCH',
    url: `/api/projects/${projectId}`,
    payload: { allowedNetworkHosts: hosts },
  });
  expect(response.statusCode).toBe(200);
}

const claim = () =>
  ctx.app.inject({
    method: 'POST',
    url: '/api/runner/claim',
    headers: { authorization: `Bearer ${runnerToken}` },
    payload: {},
  });
const launch = (agentId: string) =>
  operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs`,
    payload: { agentId, instruction: 'Haz algo', origin: 'panel' },
  });
const createSecret = async (name: string, value: string) =>
  (
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name, value },
    })
  ).json<{
    secret: { id: string };
  }>().secret.id;

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
  root = await ctx.loginAs('superadmin');
  lector = await ctx.loginAs('lector');
  operador = await ctx.loginAs('operador');
  await ctx.setDefaultRepo(ctx.projectId, { repoUrl: 'https://github.com/example/demo.git' });
  const project = await root.request({
    method: 'PATCH',
    url: `/api/projects/${ctx.projectId}`,
    payload: {
      name: 'demo',
    },
  });
  projectId = project.json<{ project: { id: string } }>().project.id;
  secretId = await createSecret('figma-token', TOKEN);
  const createSkill = async (name: string) =>
    (
      await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/skills`,
        payload: {
          skillMd: `---\nname: ${name}\ndescription: Skill de prueba ${name}.\n---\n\n# ${name}\n`,
          files: [],
        },
      })
    ).json<{ skill: { id: string } }>().skill.id;
  skillId = await createSkill('leer-figma');
  otherSkillId = await createSkill('otra-skill');
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  await ctx.database.db.delete(runs);
  await ctx.database.db.delete(runners);
  await setHosts([]);
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: 'r' },
  });
  runnerToken = created.json<{ token: string }>().token;
  await ctx.app.inject({
    method: 'POST',
    url: '/api/runner/register',
    headers: { authorization: `Bearer ${runnerToken}` },
    payload: { driver: 'fake', capacity: 4 },
  });
});

describe('versión de agente con APIs externas y parámetros', () => {
  it('guarda la referencia al secreto y la skill; ninguna respuesta del panel lleva el valor', async () => {
    const created = await createAgent(
      withApi({ parameters: [{ name: 'sitio_jira', value: 'banco.atlassian.net' }] }),
    );
    expect(created.statusCode).toBe(201);
    const id = idOf(created);

    const bodies = [
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` })).body,
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/preview` })).body,
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/versions/1` }))
        .body,
      (await admin.request({ method: 'GET', url: `${ctx.projectApi}/secrets` })).body,
      (await admin.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).body,
    ];
    for (const body of bodies) expect(body).not.toContain(TOKEN);

    const detail = (
      await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` })
    ).json<{
      current: { externalApis: unknown[]; parameters: unknown[] };
    }>();
    expect(detail.current.externalApis).toEqual([api()]);
    expect(detail.current.parameters).toEqual([
      { name: 'sitio_jira', value: 'banco.atlassian.net' },
    ]);

    const preview = agentPreviewResponseSchema.parse(
      (
        await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/preview` })
      ).json(),
    );
    expect(preview.externalApis).toEqual([
      {
        name: 'figma',
        host: 'api.figma.com',
        header: 'X-Figma-Token',
        env: 'FIGMA_TOKEN',
        skillName: 'leer-figma',
      },
    ]);
    expect(preview.prompt).toContain('- sitio_jira: banco.atlassian.net');
    expect(preview.prompt.startsWith('Eres un agente de prueba.')).toBe(true);

    const entries = await ctx.database.db.select().from(auditLog);
    const agentEntries = entries.filter((entry) => entry.action.startsWith('agent.'));
    expect(JSON.stringify(entries)).not.toContain(TOKEN);
    expect(JSON.stringify(agentEntries)).not.toContain(secretId);
    expect(JSON.stringify(agentEntries)).not.toContain('banco.atlassian.net');
    expect(JSON.stringify(agentEntries)).toContain('figma');
    expect(JSON.stringify(agentEntries)).toContain('sitio_jira');
  });

  it('la skill de una API tiene que estar asignada en la misma versión', async () => {
    const unassigned = await createAgent(withApi({ skills: [] }));
    expect(unassigned.statusCode).toBe(400);
    expect(errorOf(unassigned)).toMatch(/skill que usa la API figma no está asignada/);

    const other = await createAgent(
      withApi({ skills: [{ skillId: otherSkillId, version: null }] }),
    );
    expect(other.statusCode).toBe(400);
  });

  it('rechaza un secreto que no existe, un host de motor y una variable reservada', async () => {
    const missing = await createAgent(
      withApi({ externalApis: [api({ secretId: crypto.randomUUID() })] }),
    );
    expect(missing.statusCode).toBe(400);
    expect(errorOf(missing)).toMatch(/no existe/);
    for (const over of [{ host: 'api.anthropic.com' }, { env: 'PATH' }, { host: '*.figma.com' }]) {
      expect((await createAgent(withApi({ externalApis: [api(over)] }))).statusCode).toBe(400);
    }
  });

  it('con Codex también se guarda', async () => {
    expect((await createAgent(withApi({ engine: 'codex', model: 'default' }))).statusCode).toBe(
      201,
    );
  });

  it('solo un admin lo cambia; guardar lo mismo es 409; un cambio crea versión; restaurar lo conserva', async () => {
    const id = idOf(await createAgent());
    const same = { ...baseAgent(), ...withApi() };
    const save = (who: LoggedIn, payload: Record<string, unknown>) =>
      who.request({ method: 'POST', url: `${ctx.projectApi}/agents/${id}/versions`, payload });

    expect((await save(operador, same)).statusCode).toBe(403);
    expect((await save(admin, same)).statusCode).toBe(409);

    // Cambiar solo la skill de la API, solo un parámetro o quitar todo: cada uno es una versión.
    const twoSkills = [
      { skillId, version: null },
      { skillId: otherSkillId, version: null },
    ];
    expect(
      (
        await save(admin, {
          ...same,
          skills: twoSkills,
          externalApis: [api({ skillId: otherSkillId })],
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await save(admin, { ...same, parameters: [{ name: 'equipo', value: 'DA' }] })).statusCode,
    ).toBe(201);
    expect(
      (await save(admin, { ...same, parameters: [{ name: 'equipo', value: 'DA' }] })).statusCode,
    ).toBe(409);
    expect((await save(admin, baseAgent())).statusCode).toBe(201);

    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/restore`,
      payload: { version: 3 },
    });
    expect(restored.statusCode).toBe(201);
    const detail = (
      await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` })
    ).json<{
      current: { version: number; externalApis: unknown[]; parameters: unknown[] };
    }>();
    expect(detail.current.version).toBe(5);
    expect(detail.current.externalApis).toEqual([api()]);
    expect(detail.current.parameters).toEqual([{ name: 'equipo', value: 'DA' }]);
  });
});

describe('ejecuciones con APIs externas', () => {
  it('sin el host en la lista de red del proyecto no se crea la ejecución y dice cuál falta', async () => {
    const id = idOf(await createAgent());
    const refused = await launch(id);
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused)).toContain('api.figma.com (figma)');

    await setHosts(['api.figma.com']);
    expect((await launch(id)).statusCode).toBe(201);
  });

  it('el runner recibe el valor del secreto y los parámetros en el prompt; el panel y los eventos nunca el valor', async () => {
    await setHosts(['api.figma.com']);
    const id = idOf(
      await createAgent(
        withApi({ parameters: [{ name: 'sitio_jira', value: 'banco.atlassian.net' }] }),
      ),
    );
    const run = (await launch(id)).json<{ run: { id: string } }>().run.id;

    const claimed = (await claim()).json<{ job: RunnerJob }>().job;
    expect(claimed.externalApis).toEqual([
      {
        name: 'figma',
        host: 'api.figma.com',
        header: 'X-Figma-Token',
        env: 'FIGMA_TOKEN',
        value: TOKEN,
      },
    ]);
    expect(claimed.prompt).toContain('- sitio_jira: banco.atlassian.net');
    expect(claimed.prompt).not.toContain(TOKEN);

    const detail = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs/${run}` });
    const events = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${run}/events`,
    });
    expect(detail.body).not.toContain(TOKEN);
    expect(events.body).not.toContain(TOKEN);
    const stored = await ctx.database.db.select().from(runEvents).where(eq(runEvents.runId, run));
    expect(JSON.stringify(stored)).not.toContain(TOKEN);
  });

  it('un agente sin APIs ni parámetros recibe el trabajo de siempre', async () => {
    const id = idOf(await createAgent({}));
    await launch(id);
    const claimed = (await claim()).json<{ job: RunnerJob }>().job;
    expect(claimed.externalApis).toEqual([]);
    expect(claimed.prompt).not.toContain('Parámetros del agente');
    expect(claimed.prompt.startsWith('Eres un agente de prueba.\n\n---\n')).toBe(true);
  });

  it.each([
    ['muy corto', 'corto'],
    ['con salto de línea', 'primera-linea\nsegunda-linea'],
  ])(
    'un secreto %s falla la ejecución con el motivo, sin el valor, y no atasca la cola',
    async (_, bad) => {
      await setHosts(['api.figma.com']);
      const badId = await createSecret(`malo-${String((counter += 1))}`, bad);
      const id = idOf(await createAgent(withApi({ externalApis: [api({ secretId: badId })] })));
      const run = (await launch(id)).json<{ run: { id: string } }>().run.id;

      expect((await claim()).json<{ job: unknown }>().job).toBeNull();
      const [row] = await ctx.database.db.select().from(runs).where(eq(runs.id, run));
      expect(row?.status).toBe('failed');
      expect(row?.error).toContain('API externa');
      expect(row?.error).toContain('figma');
      expect(JSON.stringify(row)).not.toContain(bad);

      const plain = idOf(await createAgent({}));
      await launch(plain);
      expect((await claim()).json<{ job: unknown }>().job).not.toBeNull();
    },
  );
});

describe('secretos y skills usados por una API externa', () => {
  it('el secreto aparece en usedBy y no se borra mientras la versión vigente lo use', async () => {
    const id = idOf(await createAgent());
    const list = (await admin.request({ method: 'GET', url: `${ctx.projectApi}/secrets` })).json<{
      secrets: { id: string; usedBy: { agentId: string }[] }[];
    }>();
    expect(list.secrets.find((s) => s.id === secretId)?.usedBy.map((u) => u.agentId)).toContain(id);
    expect(
      (await admin.request({ method: 'DELETE', url: `${ctx.projectApi}/secrets/${secretId}` }))
        .statusCode,
    ).toBe(409);
  });

  it('la skill de una API no se puede borrar: está asignada al agente', async () => {
    await createAgent();
    expect(
      (await admin.request({ method: 'DELETE', url: `${ctx.projectApi}/skills/${skillId}` }))
        .statusCode,
    ).toBe(409);
  });

  it('si el secreto falta al reclamar, esa ejecución falla con el motivo', async () => {
    await setHosts(['api.figma.com']);
    const otherId = await createSecret('pasajero', 'valor-pasajero-123');
    const id = idOf(await createAgent(withApi({ externalApis: [api({ secretId: otherId })] })));
    const run = (await launch(id)).json<{ run: { id: string } }>().run.id;
    expect(
      (
        await admin.request({
          method: 'POST',
          url: `${ctx.projectApi}/agents/${id}/versions`,
          payload: baseAgent(),
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await admin.request({ method: 'DELETE', url: `${ctx.projectApi}/secrets/${otherId}` }))
        .statusCode,
    ).toBe(204);
    expect((await claim()).json<{ job: unknown }>().job).toBeNull();
    const [row] = await ctx.database.db.select().from(runs).where(eq(runs.id, run));
    expect(row?.status).toBe('failed');
    expect(row?.error).toMatch(/API externa.*figma ya no existe/);
  });
});
