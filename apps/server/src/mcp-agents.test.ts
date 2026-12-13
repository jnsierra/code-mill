import { agentPreviewResponseSchema, type RunnerJob } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, runEvents, runs, runners } = schema;

const TOKEN = 'tok-ultra-secreto-123';
const URL_MCP = 'https://mcp.example.com/mcp';

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let lector: LoggedIn;
let operador: LoggedIn;
let projectId: string;
let secretId: string;
let counter = 0;
let runnerToken: string;

const baseAgent = () => ({
  name: `agente-mcp-${(counter += 1)}`,
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: 'Eres un agente de prueba.',
  maxDurationSeconds: 600,
  maxTurns: 20,
});
const mcp = (over: Record<string, unknown> = {}) => ({
  name: 'figma',
  type: 'http',
  url: URL_MCP,
  headers: [{ name: 'Authorization', secretId, prefix: 'Bearer ' }],
  blockedTools: ['delete-file'],
  ...over,
});

async function createAgent(extra: Record<string, unknown> = {}) {
  const response = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: { ...baseAgent(), mcpServers: [mcp()], ...extra },
  });
  return response;
}
const idOf = (response: { json: () => unknown }) =>
  (response.json() as { agentId: string }).agentId;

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
  const secret = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/secrets`,
    payload: { name: 'figma-token', value: TOKEN },
  });
  secretId = secret.json<{ secret: { id: string } }>().secret.id;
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

describe('versión de agente con MCP', () => {
  it('guarda la referencia al secreto y ninguna respuesta del panel lleva su valor', async () => {
    const created = await createAgent();
    expect(created.statusCode).toBe(201);
    const id = idOf(created);

    const bodies = [
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` })).body,
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/preview` })).body,
      (await admin.request({ method: 'GET', url: `${ctx.projectApi}/secrets` })).body,
      (await admin.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).body,
    ];
    for (const body of bodies) expect(body).not.toContain(TOKEN);

    const detail = (
      await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` })
    ).json<{
      current: { mcpServers: { name: string; headers: { secretId: string }[] }[] };
    }>();
    expect(detail.current.mcpServers[0]?.headers[0]?.secretId).toBe(secretId);

    const preview = agentPreviewResponseSchema.parse(
      (
        await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}/preview` })
      ).json(),
    );
    expect(preview.mcpServers).toEqual([
      {
        name: 'figma',
        type: 'http',
        kind: 'generic',
        url: URL_MCP,
        headers: ['Authorization'],
        blockedTools: ['delete-file'],
      },
    ]);

    const entries = await ctx.database.db.select().from(auditLog);
    expect(JSON.stringify(entries)).not.toContain(TOKEN);
    // Las entradas del agente llevan solo el nombre del servidor, no la referencia al secreto.
    const agentEntries = entries.filter((entry) => entry.action.startsWith('agent.'));
    expect(agentEntries.length).toBeGreaterThan(0);
    expect(JSON.stringify(agentEntries)).not.toContain(secretId);
    expect(JSON.stringify(agentEntries)).toContain('figma');
  });

  it('rechaza Codex, un secreto que no existe y un servidor inválido', async () => {
    const codex = await createAgent({ engine: 'codex', model: 'default' });
    expect(codex.statusCode).toBe(400);
    expect(codex.json<{ error: string }>().error).toMatch(/Claude/);

    const missing = await createAgent({
      mcpServers: [mcp({ headers: [{ name: 'Authorization', secretId: crypto.randomUUID() }] })],
    });
    expect(missing.statusCode).toBe(400);

    expect(
      (await createAgent({ mcpServers: [mcp({ url: 'http://x.example.com' })] })).statusCode,
    ).toBe(400);
  });

  it('solo un admin lo cambia; guardar lo mismo es 409; restaurar conserva los servidores', async () => {
    const created = baseAgent();
    const id = idOf(
      await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/agents`,
        payload: { ...created, mcpServers: [mcp()] },
      }),
    );
    const payload = { ...created, mcpServers: [mcp()] };
    const url = `${ctx.projectApi}/agents/${id}/versions`;

    expect((await operador.request({ method: 'POST', url, payload })).statusCode).toBe(403);
    expect((await admin.request({ method: 'POST', url, payload })).statusCode).toBe(409);

    const current = async () =>
      (await admin.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` })).json<{
        current: { version: number; mcpServers: { name: string }[] };
      }>().current;

    // Quitar los servidores crea la versión 2; restaurar la 1 los devuelve en la 3.
    expect(
      (await admin.request({ method: 'POST', url, payload: { ...payload, mcpServers: [] } }))
        .statusCode,
    ).toBe(201);
    expect(await current()).toMatchObject({ version: 2, mcpServers: [] });
    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/restore`,
      payload: { version: 1 },
    });
    expect(restored.statusCode).toBe(201);
    const after = await current();
    expect(after.version).toBe(3);
    expect(after.mcpServers.map((server) => server.name)).toEqual(['figma']);
  });
});

describe('servidor MCP de tipo Atlassian', () => {
  const jira = (over: Record<string, unknown> = {}) =>
    mcp({
      name: 'jira',
      kind: 'atlassian',
      url: 'https://mcp.atlassian.com/v2/mcp',
      headers: [{ name: 'Authorization', secretId, prefix: 'Basic ' }],
      blockedTools: [],
      ...over,
    });

  it('con kind atlassian exige host, Authorization y prefijo Basic o Bearer', async () => {
    for (const bad of [
      jira({ url: 'https://mcp.example.com/mcp' }),
      jira({ headers: [] }),
      jira({ headers: [{ name: 'X-Token', secretId, prefix: 'Basic ' }] }),
      jira({ headers: [{ name: 'Authorization', secretId, prefix: 'Token ' }] }),
    ]) {
      const response = await createAgent({ mcpServers: [bad] });
      expect(response.statusCode, JSON.stringify(bad.headers)).toBe(400);
    }
    const ok = await createAgent({ mcpServers: [jira()] });
    expect(ok.statusCode).toBe(201);

    const preview = await admin.request({
      method: 'GET',
      url: `${ctx.projectApi}/agents/${idOf(ok)}/preview`,
    });
    const parsed = agentPreviewResponseSchema.parse(preview.json());
    expect(parsed.mcpServers[0]).toMatchObject({ name: 'jira', kind: 'atlassian' });
  });

  it('con kind generic no valida nada extra (mismo servidor, otro host)', async () => {
    const response = await createAgent({
      mcpServers: [jira({ kind: 'generic', url: 'https://mcp.example.com/mcp', headers: [] })],
    });
    expect(response.statusCode).toBe(201);
  });

  it('cambiar solo el tipo crea versión y repetir lo mismo es 409', async () => {
    const created = baseAgent();
    const id = idOf(
      await admin.request({
        method: 'POST',
        url: `${ctx.projectApi}/agents`,
        payload: { ...created, mcpServers: [jira({ kind: 'generic' })] },
      }),
    );
    const url = `${ctx.projectApi}/agents/${id}/versions`;
    const asAtlassian = { ...created, mcpServers: [jira()] };
    expect((await admin.request({ method: 'POST', url, payload: asAtlassian })).statusCode).toBe(
      201,
    );
    expect((await admin.request({ method: 'POST', url, payload: asAtlassian })).statusCode).toBe(
      409,
    );
  });

  it('una versión guardada antes de existir kind se lee como generic: 409 al repetirla y se restaura', async () => {
    const created = baseAgent();
    const payload = { ...created, mcpServers: [mcp()] };
    const id = idOf(
      await admin.request({ method: 'POST', url: `${ctx.projectApi}/agents`, payload }),
    );
    // Como si la versión viniera de antes del campo: sin `kind` dentro del jsonb.
    await ctx.database.db.execute(
      sql`update agent_versions set mcp_servers = (
            select coalesce(jsonb_agg(elem - 'kind'), '[]'::jsonb)
            from jsonb_array_elements(mcp_servers) elem
          ) where agent_id = ${id}`,
    );
    const url = `${ctx.projectApi}/agents/${id}/versions`;
    expect((await admin.request({ method: 'POST', url, payload })).statusCode).toBe(409);

    expect(
      (await admin.request({ method: 'POST', url, payload: { ...payload, mcpServers: [] } }))
        .statusCode,
    ).toBe(201);
    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/restore`,
      payload: { version: 1 },
    });
    expect(restored.statusCode).toBe(201);
    const detail = await admin.request({ method: 'GET', url: `${ctx.projectApi}/agents/${id}` });
    expect(
      detail.json<{ current: { mcpServers: { name: string }[] } }>().current.mcpServers[0]?.name,
    ).toBe('figma');
  });
});

describe('ejecuciones con MCP', () => {
  async function launch(agentId: string) {
    return operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, instruction: 'Haz algo', origin: 'panel' },
    });
  }

  it('sin el host en la lista de red del proyecto no se crea la ejecución y dice cuál falta', async () => {
    const id = idOf(await createAgent());
    const refused = await launch(id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<{ error: string }>().error).toContain('mcp.example.com (figma)');

    await setHosts(['*.example.com']);
    expect((await launch(id)).statusCode).toBe(201);
  });

  it('el runner recibe el valor del secreto con su prefijo; el panel y los eventos nunca', async () => {
    await setHosts(['mcp.example.com']);
    const id = idOf(await createAgent());
    const run = (await launch(id)).json<{ run: { id: string } }>().run.id;

    const claimed = (await claim()).json<{ job: RunnerJob }>().job;
    expect(claimed.mcpServers).toEqual([
      {
        name: 'figma',
        type: 'http',
        url: URL_MCP,
        headers: [{ name: 'Authorization', value: `Bearer ${TOKEN}` }],
        blockedTools: ['delete-file'],
      },
    ]);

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

  it('un secreto con un valor que no sirve como encabezado falla la ejecución con el motivo, sin el valor', async () => {
    await setHosts(['mcp.example.com']);
    const bad = 'primera-linea\nsegunda-linea';
    const secret = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name: 'con-salto', value: bad },
    });
    const badId = secret.json<{ secret: { id: string } }>().secret.id;
    const id = idOf(
      await createAgent({ mcpServers: [mcp({ headers: [{ name: 'X-Key', secretId: badId }] })] }),
    );
    const run = (
      await operador.request({
        method: 'POST',
        url: `${ctx.projectApi}/runs`,
        payload: { agentId: id, instruction: 'x', origin: 'panel' },
      })
    ).json<{ run: { id: string } }>().run.id;

    expect((await claim()).json<{ job: unknown }>().job).toBeNull();
    const [row] = await ctx.database.db.select().from(runs).where(eq(runs.id, run));
    expect(row?.status).toBe('failed');
    expect(row?.error).toContain('encabezado HTTP');
    expect(JSON.stringify(row)).not.toContain('primera-linea');
    const stored = await ctx.database.db.select().from(runEvents).where(eq(runEvents.runId, run));
    expect(JSON.stringify(stored)).not.toContain('primera-linea');
  });

  it('un agente sin MCP recibe un trabajo sin servidores', async () => {
    const id = idOf(await createAgent({ mcpServers: [] }));
    await launch(id);
    const claimed = (await claim()).json<{ job: RunnerJob }>().job;
    expect(claimed.mcpServers).toEqual([]);
  });

  it('el runner no autenticado no recibe nada', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/runner/claim',
      payload: {},
    });
    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain(TOKEN);
  });
});

describe('secretos usados por MCP', () => {
  it('aparece en usedBy y no se borra mientras la versión vigente lo use', async () => {
    const id = idOf(await createAgent());
    const list = (await admin.request({ method: 'GET', url: `${ctx.projectApi}/secrets` })).json<{
      secrets: { id: string; usedBy: { agentId: string }[] }[];
    }>();
    expect(list.secrets.find((s) => s.id === secretId)?.usedBy.map((u) => u.agentId)).toContain(id);

    const blocked = await admin.request({
      method: 'DELETE',
      url: `${ctx.projectApi}/secrets/${secretId}`,
    });
    expect(blocked.statusCode).toBe(409);
  });

  it('si falta al reclamar, esa ejecución falla con el motivo y no atasca la cola', async () => {
    await setHosts(['mcp.example.com']);
    const extra = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name: 'otro', value: 'otro-valor' },
    });
    const otherId = extra.json<{ secret: { id: string } }>().secret.id;
    const agent = await createAgent({
      mcpServers: [mcp({ headers: [{ name: 'X-Key', secretId: otherId }] })],
    });
    const id = idOf(agent);
    const run = (
      await operador.request({
        method: 'POST',
        url: `${ctx.projectApi}/runs`,
        payload: { agentId: id, instruction: 'x', origin: 'panel' },
      })
    ).json<{ run: { id: string } }>().run.id;

    // Se quita de la versión vigente (nueva versión sin MCP) y se borra el secreto.
    const newer = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${id}/versions`,
      payload: { ...baseAgent(), mcpServers: [] },
    });
    expect(newer.statusCode).toBe(201);
    expect(
      (await admin.request({ method: 'DELETE', url: `${ctx.projectApi}/secrets/${otherId}` }))
        .statusCode,
    ).toBe(204);

    const claimed = await claim();
    expect(claimed.json<{ job: unknown }>().job).toBeNull();
    const [row] = await ctx.database.db.select().from(runs).where(eq(runs.id, run));
    expect(row?.status).toBe('failed');
    expect(row?.error).toContain('MCP');

    // La cola sigue andando: una ejecución nueva se reclama.
    const plain = idOf(await createAgent({ mcpServers: [] }));
    await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId: plain, instruction: 'y', origin: 'panel' },
    });
    expect((await claim()).json<{ job: unknown }>().job).not.toBeNull();
  });
});
