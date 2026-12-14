import type { RunnerJob } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { engineUsage, runners, runs } = schema;

let ctx: TestContext;
let root: LoggedIn;
let admin: LoggedIn;
let operador: LoggedIn;
let agentId: string;

interface TestRunner {
  call(path: string, payload?: object): Promise<LightMyRequestResponse>;
  claim(): Promise<RunnerJob | null>;
}

let counter = 0;
async function createRunner(): Promise<TestRunner> {
  counter += 1;
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: `runner-uso-${counter}` },
  });
  const { token } = created.json<{ token: string }>();
  const call = (path: string, payload: object = {}) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/runner/${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  await call('register', { driver: 'fake', capacity: 1 });
  return {
    call,
    claim: async () =>
      (await call('claim', { kinds: ['agent'], engineProfiles: ['banco'] })).json<{
        job: RunnerJob | null;
      }>().job,
  };
}

/** Una ejecución en manos de un runner, lista para recibir eventos. */
async function startedRun(): Promise<{ id: string; runner: TestRunner }> {
  const response = await operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs`,
    payload: { agentId, instruction: 'Explica el README' },
  });
  expect(response.statusCode).toBe(201);
  const id = response.json<{ run: { id: string } }>().run.id;
  const runner = await createRunner();
  expect(await runner.claim()).not.toBeNull();
  await runner.call(`runs/${id}/started`);
  return { id, runner };
}

const rateLimit = (windows: object[]) => ({ type: 'rate_limit', payload: { windows } });
const usage = async () =>
  (await root.request({ method: 'GET', url: '/api/engine-usage' })).json<{
    accounts: {
      profile: string | null;
      engine: string;
      windows: { window: string; status: string; utilization: number | null }[];
    }[];
  }>().accounts;

beforeAll(async () => {
  ctx = await createTestContext();
  root = await ctx.loginAs('superadmin');
  admin = await ctx.loginAs('admin');
  operador = await ctx.loginAs('operador');
  await ctx.setDefaultRepo(ctx.projectId, { repoUrl: 'https://github.com/example/demo.git' });
  const agent = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: {
      name: 'agente-uso',
      description: '',
      engine: 'claude',
      model: 'sonnet',
      rolePrompt: 'Eres un agente de prueba.',
      maxDurationSeconds: 600,
      maxTurns: 20,
      skills: [],
    },
  });
  expect(agent.statusCode).toBe(201);
  agentId = agent.json<{ agentId: string }>().agentId;
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  await ctx.database.db.delete(engineUsage);
  await ctx.database.db.delete(runs);
  await ctx.database.db.delete(runners);
  await root.request({
    method: 'PATCH',
    url: `/api/projects/${ctx.projectId}`,
    payload: { engineProfile: null },
  });
});

describe('uso de las cuentas de IA (pasivo)', () => {
  it('guarda lo que informa el motor en la cuenta global y lo muestra con su motor', async () => {
    const { id, runner } = await startedRun();
    const sent = await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [
        rateLimit([
          { window: 'five_hour', status: 'allowed', utilization: 0.01, resetsAt: 1797276000 },
          { window: 'seven_day', status: 'allowed_warning', utilization: 0.9, resetsAt: null },
        ]),
      ],
    });
    expect(sent.statusCode, sent.body).toBe(200);

    const claude = (await usage()).find((a) => a.profile === null && a.engine === 'claude');
    expect(claude?.windows.map((w) => [w.window, w.status, w.utilization])).toEqual([
      ['five_hour', 'allowed', 0.01],
      ['seven_day', 'allowed_warning', 0.9],
    ]);
    // Codex no ha informado nada: la cuenta sale igual, sin ventanas.
    expect(
      (await usage()).find((a) => a.profile === null && a.engine === 'codex')?.windows,
    ).toEqual([]);
  });

  it('atribuye el dato al perfil de IA del proyecto, no al login global', async () => {
    const patch = await root.request({
      method: 'PATCH',
      url: `/api/projects/${ctx.projectId}`,
      payload: { engineProfile: 'banco' },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    const { id, runner } = await startedRun();
    await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [rateLimit([{ window: 'five_hour', status: 'rejected' }])],
    });
    const accounts = await usage();
    expect(accounts.find((a) => a.profile === 'banco' && a.engine === 'claude')?.windows).toEqual([
      expect.objectContaining({ window: 'five_hour', status: 'rejected', utilization: null }),
    ]);
    expect(accounts.find((a) => a.profile === null && a.engine === 'claude')?.windows).toEqual([]);
  });

  it('una foto nueva reemplaza a la anterior y un evento mal formado se ignora sin fallar', async () => {
    const { id, runner } = await startedRun();
    const sent = await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [
        rateLimit([{ window: 'five_hour', status: 'allowed', utilization: 0.2 }]),
        { type: 'rate_limit', payload: { windows: [{ window: 'Mala Clave', status: 'x' }] } },
        rateLimit([{ window: 'five_hour', status: 'allowed_warning', utilization: 0.8 }]),
      ],
    });
    expect(sent.statusCode, sent.body).toBe(200);
    const rows = await ctx.database.db
      .select()
      .from(engineUsage)
      .where(eq(engineUsage.window, 'five_hour'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'allowed_warning', utilization: 0.8, profile: '' });
    expect(rows[0]?.runId).toBe(id);
  });

  it('no deja pisar con una foto más vieja', async () => {
    const { id, runner } = await startedRun();
    await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [rateLimit([{ window: 'seven_day', status: 'allowed', utilization: 0.3 }])],
    });
    // Una ventana ya guardada con una fecha futura gana a la que llega después.
    await ctx.database.db
      .update(engineUsage)
      .set({ observedAt: new Date(Date.now() + 3_600_000), utilization: 0.5 });
    await runner.call(`runs/${id}/events`, {
      firstIndex: 1,
      events: [rateLimit([{ window: 'seven_day', status: 'allowed', utilization: 0.4 }])],
    });
    const [row] = await ctx.database.db.select().from(engineUsage);
    expect(row?.utilization).toBe(0.5);
  });

  it('solo un superadmin la consulta', async () => {
    expect((await admin.request({ method: 'GET', url: '/api/engine-usage' })).statusCode).toBe(403);
    expect((await root.request({ method: 'GET', url: '/api/engine-usage' })).statusCode).toBe(200);
  });
});
