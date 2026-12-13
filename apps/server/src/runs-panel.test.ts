import type { AddressInfo } from 'node:net';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SESSION_COOKIE } from './auth/sessions.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, runners, runs, settings } = schema;

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let agentId: string;
let runner: { id: string; call(path: string, payload?: object): Promise<LightMyRequestResponse> };

interface SseMessage {
  id?: string;
  event?: string;
  data?: { seq?: number; type?: string; status?: string; payload?: Record<string, unknown> };
}

/** Parte un cuerpo SSE en mensajes; ignora comentarios y la línea `retry`. */
function parseSse(text: string): SseMessage[] {
  return text
    .split('\n\n')
    .map((block) => {
      const message: SseMessage = {};
      for (const line of block.split('\n')) {
        if (line.startsWith('id: ')) message.id = line.slice(4);
        if (line.startsWith('event: ')) message.event = line.slice(7);
        if (line.startsWith('data: '))
          message.data = JSON.parse(line.slice(6)) as NonNullable<SseMessage['data']>;
      }
      return message;
    })
    .filter((message) => message.event !== undefined);
}

async function launch(instruction = 'Explica el README', by: LoggedIn = operador): Promise<string> {
  const response = await by.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs`,
    payload: { agentId, instruction, origin: 'panel' },
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ run: { id: string } }>().run.id;
}

const log = (text: string) => ({ type: 'log', payload: { text } });

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
  root = await ctx.loginAs('superadmin');
  operador = await ctx.loginAs('operador');
  lector = await ctx.loginAs('lector');

  await ctx.setDefaultRepo(ctx.projectId, { repoUrl: 'https://github.com/example/demo.git' });
  const project = await root.request({
    method: 'PATCH',
    url: `/api/projects/${ctx.projectId}`,
    payload: {
      name: 'demo',
    },
  });
  expect(project.statusCode, project.body).toBe(200);
  const agent = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: {
      name: 'agente-panel',
      engine: 'claude',
      model: 'sonnet',
      rolePrompt: 'Eres un agente de prueba.',
      maxDurationSeconds: 600,
      maxTurns: 20,
      skills: [],
    },
  });
  agentId = agent.json<{ agentId: string }>().agentId;
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  await ctx.database.db.delete(runs);
  await ctx.database.db.delete(runners);
  await ctx.database.db.delete(settings);
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: 'r1' },
  });
  const body = created.json<{ runner: { id: string }; token: string }>();
  runner = {
    id: body.runner.id,
    call: (path, payload = {}) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/runner/${path}`,
        headers: { authorization: `Bearer ${body.token}` },
        payload,
      }),
  };
  await runner.call('register', { driver: 'fake', capacity: 4 });
});

describe('flujo de eventos (SSE)', () => {
  it('de una ejecución terminada entrega todos los eventos en orden y cierra con "end"', async () => {
    const id = await launch();
    await runner.call('claim');
    await runner.call(`runs/${id}/started`);
    await runner.call(`runs/${id}/events`, { firstIndex: 0, events: [log('uno'), log('dos')] });
    await runner.call(`runs/${id}/finish`, { status: 'succeeded' });

    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/stream`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/event-stream; charset=utf-8');
    expect(response.headers['cache-control']).toBe('no-store, no-transform');
    expect(response.body.startsWith('retry: 2000\n\n')).toBe(true);

    const messages = parseSse(response.body);
    const events = messages.filter((message) => message.event === 'run-event');
    expect(events.map((message) => message.id)).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(events.map((message) => message.data?.type)).toEqual([
      'status',
      'status',
      'status',
      'log',
      'log',
      'status',
    ]);
    expect(events[3]?.data).toMatchObject({ seq: 4, payload: { text: 'uno' } });
    expect(messages.at(-1)).toEqual({ event: 'end', data: { status: 'succeeded' } });
  });

  it('reanuda desde Last-Event-ID o desde ?after=, sin repetir lo ya recibido', async () => {
    const id = await launch();
    await runner.call('claim');
    await runner.call(`runs/${id}/started`);
    await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [log('a'), log('b'), log('c')],
    });
    await runner.call(`runs/${id}/finish`, { status: 'failed', error: 'x' });

    const ids = (response: LightMyRequestResponse) =>
      parseSse(response.body)
        .filter((message) => message.event === 'run-event')
        .map((message) => message.id);

    const resumed = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/stream`,
      headers: { 'last-event-id': '4' },
    });
    expect(ids(resumed)).toEqual(['5', '6', '7']);
    const after = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/stream?after=6`,
    });
    expect(ids(after)).toEqual(['7']);
    // Con todo ya recibido solo llega el cierre.
    const done = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/stream?after=7`,
    });
    expect(parseSse(done.body)).toEqual([{ event: 'end', data: { status: 'failed' } }]);
    // Una cabecera que no es un número se ignora.
    const junk = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/stream`,
      headers: { 'last-event-id': 'abc' },
    });
    expect(ids(junk)).toHaveLength(7);
  });

  it('en vivo: los eventos llegan a medida que el runner los envía, y el flujo cierra al terminar', async () => {
    const id = await launch();
    await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = ctx.app.server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${ctx.projectApi}/runs/${id}/stream`, {
      headers: { cookie: `${SESSION_COOKIE}=${lector.token}` },
    });
    expect(response.status).toBe(200);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('sin cuerpo');
    const decoder = new TextDecoder();
    let buffer = '';
    let finished = false;
    /** Lee hasta que el flujo haya entregado `count` eventos o se cierre. */
    const readUntil = async (count: number) => {
      const seen = () => parseSse(buffer).filter((message) => message.event === 'run-event');
      while (seen().length < count && !finished) {
        const chunk = await reader.read();
        if (chunk.done) finished = true;
        else buffer += decoder.decode(chunk.value as Uint8Array, { stream: true });
      }
      return seen().map((message) => `${message.id} ${message.data?.type}`);
    };

    expect(await readUntil(1)).toEqual(['1 status']); // en cola: el flujo queda abierto
    await runner.call('claim');
    await runner.call(`runs/${id}/started`);
    expect(await readUntil(3)).toEqual(['1 status', '2 status', '3 status']);
    expect(finished).toBe(false);

    await runner.call(`runs/${id}/events`, { firstIndex: 0, events: [log('primero')] });
    expect((await readUntil(4)).at(-1)).toBe('4 log');
    await runner.call(`runs/${id}/events`, { firstIndex: 1, events: [log('segundo')] });
    expect((await readUntil(5)).at(-1)).toBe('5 log');
    expect(finished).toBe(false);

    await runner.call(`runs/${id}/finish`, { status: 'succeeded' });
    await readUntil(99); // hasta que el servidor cierre
    expect(finished).toBe(true);
    expect(parseSse(buffer).at(-1)).toEqual({ event: 'end', data: { status: 'succeeded' } });
    expect(parseSse(buffer).filter((message) => message.event === 'run-event')).toHaveLength(6);
  });

  it('sin sesión 401, y una ejecución que no existe 404, como JSON', async () => {
    const id = await launch();
    const anonymous = await ctx.app.inject({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/stream`,
    });
    expect(anonymous.statusCode).toBe(401);
    const missing = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/00000000-0000-4000-8000-000000000000/stream`,
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'not_found' });
  });
});

describe('lista, lanzar y relanzar', () => {
  it('el origen es panel cuando lo dice el panel y api si no se dice', async () => {
    const fromPanel = await launch();
    const fromApi = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, instruction: 'x' },
    });
    const list = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs` });
    const rows = list.json<{ runs: { id: string; origin: string; requestedByEmail: string }[] }>()
      .runs;
    expect(rows.find((run) => run.id === fromPanel)?.origin).toBe('panel');
    expect(
      rows.find((run) => run.id === fromApi.json<{ run: { id: string } }>().run.id)?.origin,
    ).toBe('api');
    expect(rows[0]?.requestedByEmail).toBe(operador.user.email);
    // Slack no se puede fingir desde la API.
    const slack = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, instruction: 'x', origin: 'slack' },
    });
    expect(slack.statusCode).toBe(400);
  });

  it('filtra por estado, origen, agente y fecha', async () => {
    const first = await launch('uno');
    const second = await launch('dos');
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/runs/${first}/cancel` });
    await ctx.database.db
      .update(runs)
      .set({ createdAt: new Date('2026-01-10T12:00:00Z') })
      .where(eq(runs.id, first));

    const ids = async (query: string) =>
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs?${query}` }))
        .json<{ runs: { id: string }[] }>()
        .runs.map((run) => run.id);

    expect(await ids('status=cancelled')).toEqual([first]);
    expect(await ids('status=queued')).toEqual([second]);
    expect(await ids('origin=panel')).toEqual([second, first]);
    expect(await ids('origin=slack')).toEqual([]);
    expect(await ids(`agentId=${agentId}`)).toHaveLength(2);
    expect(await ids('agentId=00000000-0000-4000-8000-000000000000')).toEqual([]);
    expect(await ids('to=2026-01-31T00:00:00Z')).toEqual([first]);
    expect(await ids('from=2026-01-31T00:00:00Z')).toEqual([second]);
    expect(await ids('from=2026-01-01T00:00:00Z&to=2026-01-31T00:00:00Z&status=cancelled')).toEqual(
      [first],
    );
    const invalid = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs?status=inventado`,
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('relanzar crea otra ejecución igual, en cola, y lo audita; el lector no puede', async () => {
    const original = await launch('Pregunta original');
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/runs/${original}/cancel` });

    const denied = await lector.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${original}/relaunch`,
    });
    expect(denied.statusCode).toBe(403);
    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${original}/relaunch`,
    });
    expect(response.statusCode).toBe(201);
    const run = response.json<{
      run: { id: string; status: string; instruction: string; origin: string };
    }>().run;
    expect(run).toMatchObject({
      status: 'queued',
      instruction: 'Pregunta original',
      origin: 'panel',
    });
    expect(run.id).not.toBe(original);

    const [audit] = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.entityId, run.id));
    expect(audit).toMatchObject({ action: 'run.create', actorUserId: operador.user.id });
    expect(audit?.details).toMatchObject({ relaunchOf: original });
  });
});

describe('relanzar una ejecución que escribe', () => {
  it('la nueva también escribe, en un branch propio', async () => {
    const created = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, instruction: 'Cambia algo', repoAccess: 'write' },
    });
    const original = created.json<{ run: { id: string; workBranch: string } }>().run;
    expect(original.workBranch).toBe(`code-mill/${original.id.slice(0, 8)}`);
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/runs/${original.id}/cancel` });

    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${original.id}/relaunch`,
    });
    expect(response.statusCode).toBe(201);
    const run = response.json<{ run: { id: string; repoAccess: string; workBranch: string } }>()
      .run;
    expect(run.repoAccess).toBe('write');
    expect(run.workBranch).toBe(`code-mill/${run.id.slice(0, 8)}`);
    expect(run.workBranch).not.toBe(original.workBranch);
  });
});

describe('ajustes', () => {
  it('solo admin los lee y los cambia; cada cambio queda auditado con antes y después', async () => {
    expect((await operador.request({ method: 'GET', url: '/api/settings' })).statusCode).toBe(403);
    const denied = await operador.request({
      method: 'PATCH',
      url: '/api/settings',
      payload: { paused: true },
    });
    expect(denied.statusCode).toBe(403);

    const initial = await root.request({ method: 'GET', url: '/api/settings' });
    expect(initial.json()).toEqual({
      settings: { maxConcurrentRuns: 4, paused: false, slackProgressSeconds: 300 },
    });

    const changed = await root.request({
      method: 'PATCH',
      url: '/api/settings',
      payload: { maxConcurrentRuns: 2, paused: true },
    });
    expect(changed.json()).toEqual({
      settings: { maxConcurrentRuns: 2, paused: true, slackProgressSeconds: 300 },
    });
    const partial = await root.request({
      method: 'PATCH',
      url: '/api/settings',
      payload: { paused: false },
    });
    expect(partial.json()).toEqual({
      settings: { maxConcurrentRuns: 2, paused: false, slackProgressSeconds: 300 },
    });

    const audits = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'settings.update'));
    expect(audits.at(-2)?.details).toEqual({
      before: { maxConcurrentRuns: 4, paused: false, slackProgressSeconds: 300 },
      after: { maxConcurrentRuns: 2, paused: true, slackProgressSeconds: 300 },
    });
  });

  it.each([
    ['cero', { maxConcurrentRuns: 0 }],
    ['demasiado', { maxConcurrentRuns: 33 }],
    ['decimal', { maxConcurrentRuns: 1.5 }],
    ['informe demasiado seguido', { slackProgressSeconds: 30 }],
    ['informe demasiado espaciado', { slackProgressSeconds: 3601 }],
    ['texto', { paused: 'sí' }],
    ['vacío', {}],
  ])('rechaza un valor inválido: %s', async (_label, payload) => {
    const response = await root.request({ method: 'PATCH', url: '/api/settings', payload });
    expect(response.statusCode).toBe(400);
  });

  it('con la pausa general las ejecuciones nuevas quedan en cola; al quitarla, salen', async () => {
    await root.request({ method: 'PATCH', url: '/api/settings', payload: { paused: true } });
    const id = await launch();
    expect((await runner.call('claim')).json()).toEqual({ job: null });
    const paused = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs/${id}` });
    expect(paused.json<{ run: { status: string } }>().run.status).toBe('queued');

    await root.request({ method: 'PATCH', url: '/api/settings', payload: { paused: false } });
    expect((await runner.call('claim')).json<{ job: { runId: string } }>().job.runId).toBe(id);
  });

  it('bajar la concurrencia máxima limita los reclamos siguientes', async () => {
    await root.request({
      method: 'PATCH',
      url: '/api/settings',
      payload: { maxConcurrentRuns: 1 },
    });
    await launch();
    await launch();
    expect((await runner.call('claim')).json<{ job: unknown }>().job).not.toBeNull();
    expect((await runner.call('claim')).json()).toEqual({ job: null });
  });
});

describe('tablero', () => {
  it('muestra activas, cola, runners, pausa y el costo desde la fecha pedida', async () => {
    const done = await launch('terminada');
    await runner.call('claim');
    await runner.call(`runs/${done}/started`);
    await runner.call(`runs/${done}/finish`, { status: 'succeeded', costUsd: 0.25 });
    const failed = await launch('fallida');
    await runner.call('claim');
    await runner.call(`runs/${failed}/finish`, { status: 'failed', error: 'x', costUsd: 0.5 });
    const running = await launch('en curso');
    await runner.call('claim');
    await runner.call(`runs/${running}/started`);
    const waitingOld = await launch('en cola, vieja');
    const waitingNew = await launch('en cola, nueva');
    await root.request({ method: 'PATCH', url: '/api/settings', payload: { paused: true } });
    // Una de otro día no entra en el costo de hoy.
    const old = await launch('de ayer');
    await ctx.database.db
      .update(runs)
      .set({ createdAt: new Date(Date.now() - 48 * 3600 * 1000), status: 'succeeded', costUsd: 9 })
      .where(eq(runs.id, old));

    const since = new Date(Date.now() - 3600 * 1000).toISOString();
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/dashboard?since=${since}`,
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<{
      paused: boolean;
      maxConcurrentRuns: number;
      active: { id: string; status: string }[];
      queued: { id: string }[];
      queuedCount: number;
      runners: { name: string; online: boolean; activeRuns: number; capacity: number }[];
      today: { runs: number; succeeded: number; failed: number; costUsd: number };
    }>();
    expect(body).toMatchObject({ paused: true, maxConcurrentRuns: 4, queuedCount: 2 });
    expect(body.active).toMatchObject([{ id: running, status: 'running' }]);
    expect(body.queued.map((run) => run.id)).toEqual([waitingOld, waitingNew]);
    expect(body.runners).toMatchObject([{ name: 'r1', online: true, activeRuns: 1, capacity: 4 }]);
    expect(body.today).toMatchObject({ runs: 5, succeeded: 1, failed: 1, costUsd: 0.75 });
    expect(response.body).not.toContain('tokenHash');
  });

  it('sin sesión, 401', async () => {
    expect(
      (await ctx.app.inject({ method: 'GET', url: `${ctx.projectApi}/dashboard` })).statusCode,
    ).toBe(401);
  });
});
