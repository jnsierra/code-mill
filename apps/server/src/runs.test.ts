import { MAX_RUN_ATTEMPTS, RUNNER_LOST_AFTER_SECONDS, type RunnerJob } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { asc, eq } from 'drizzle-orm';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { HttpError } from './http-error.js';
import { createRun as createRunDirect, recoverLostRuns } from './runs/service.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, runEvents, runSkills, runners, runs, settings, skillVersions } = schema;

let ctx: TestContext;
let admin: LoggedIn;
/** Superadmin: lo global (proyectos, runners, ajustes, usuarios). */
let root: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let agentId: string;
let projectId: string;
/** Ruta del repo principal del proyecto de pruebas: ahí viven las barreras del push y la cuenta de git. */
const defaultRepoUrl = async () =>
  `/api/projects/${projectId}/repos/${await ctx.defaultRepoId(projectId)}`;
let skillId: string;

interface TestRunner {
  id: string;
  token: string;
  call(path: string, payload?: object): Promise<LightMyRequestResponse>;
  claim(): Promise<RunnerJob | null>;
}

let runnerCounter = 0;
async function createRunner(capacity = 1): Promise<TestRunner> {
  runnerCounter += 1;
  const created = await root.request({
    method: 'POST',
    url: '/api/runners',
    payload: { name: `runner-${runnerCounter}` },
  });
  expect(created.statusCode).toBe(201);
  const { runner, token } = created.json<{ runner: { id: string }; token: string }>();
  const call = (path: string, payload: object = {}) =>
    ctx.app.inject({
      method: 'POST',
      url: `/api/runner/${path}`,
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  const registered = await call('register', { driver: 'fake', capacity });
  expect(registered.statusCode).toBe(200);
  return {
    id: runner.id,
    token,
    call,
    claim: async () => (await call('claim')).json<{ job: RunnerJob | null }>().job,
  };
}

async function createRun(instruction = 'Explica el README'): Promise<string> {
  const response = await operador.request({
    method: 'POST',
    url: `${ctx.projectApi}/runs`,
    payload: { agentId, instruction },
  });
  expect(response.statusCode).toBe(201);
  return response.json<{ run: { id: string } }>().run.id;
}

const statusOf = async (id: string) =>
  (await ctx.database.db.select().from(runs).where(eq(runs.id, id)))[0];

const eventsOf = async (id: string) =>
  ctx.database.db
    .select({ seq: runEvents.seq, type: runEvents.type, payload: runEvents.payload })
    .from(runEvents)
    .where(eq(runEvents.runId, id))
    .orderBy(asc(runEvents.seq));

async function setSetting(key: 'max_concurrent_runs' | 'paused', value: unknown): Promise<void> {
  await ctx.database.db.update(settings).set({ value }).where(eq(settings.key, key));
}

/** Simula que un runner lleva rato sin latir. */
async function silence(runnerId: string): Promise<void> {
  await ctx.database.db
    .update(runners)
    .set({ lastHeartbeatAt: new Date(Date.now() - (RUNNER_LOST_AFTER_SECONDS + 5) * 1000) })
    .where(eq(runners.id, runnerId));
}

beforeAll(async () => {
  ctx = await createTestContext();
  await ctx.database.db
    .insert(settings)
    .values([
      { key: 'max_concurrent_runs', value: 4 },
      { key: 'paused', value: false },
    ])
    .onConflictDoNothing();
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
      allowedNetworkHosts: ['registry.npmjs.org'],
    },
  });
  expect(project.statusCode).toBe(200);
  projectId = project.json<{ project: { id: string } }>().project.id;

  const skill = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/skills`,
    payload: {
      skillMd: '---\nname: explorar\ndescription: Explora el repo\n---\nLee el README.\n',
      files: [{ path: 'notas/guia.md', contentBase64: Buffer.from('guía').toString('base64') }],
    },
  });
  expect(skill.statusCode).toBe(201);
  skillId = skill.json<{ skill: { id: string } }>().skill.id;

  const agent = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/agents`,
    payload: {
      name: 'agente-cola',
      description: '',
      engine: 'claude',
      model: 'sonnet',
      rolePrompt: 'Eres un agente de prueba.',
      maxDurationSeconds: 600,
      maxTurns: 20,
      skills: [{ skillId, version: null }],
    },
  });
  expect(agent.statusCode).toBe(201);
  agentId = agent.json<{ agentId: string }>().agentId;
});

afterAll(async () => {
  await ctx.destroy();
});

beforeEach(async () => {
  // Cada prueba empieza sin ejecuciones ni runners de la anterior.
  await ctx.database.db.delete(runs);
  await ctx.database.db.delete(runners);
  await setSetting('max_concurrent_runs', 4);
  await setSetting('paused', false);
});

describe('crear una ejecución', () => {
  it('queda en cola con la versión vigente del agente y de sus skills, y se audita', async () => {
    const id = await createRun('  Explica el README  ');
    const run = await statusOf(id);
    expect(run).toMatchObject({
      status: 'queued',
      origin: 'api',
      instruction: 'Explica el README',
    });
    expect(run?.requestedByUserId).toBe(operador.user.id);

    const used = await ctx.database.db
      .select({ version: skillVersions.version })
      .from(runSkills)
      .innerJoin(skillVersions, eq(skillVersions.id, runSkills.skillVersionId))
      .where(eq(runSkills.runId, id));
    expect(used).toEqual([{ version: 1 }]);
    expect(await eventsOf(id)).toEqual([{ seq: 1, type: 'status', payload: { status: 'queued' } }]);

    const audits = await ctx.database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ action: 'run.create', actorUserId: operador.user.id });
  });

  it('editar la skill después no cambia lo que la ejecución ya tiene asignado', async () => {
    const id = await createRun();
    const edited = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/skills/${skillId}/versions`,
      payload: {
        skillMd: '---\nname: explorar\ndescription: Explora el repo\n---\nVersión nueva.\n',
        files: [],
      },
    });
    expect(edited.statusCode).toBeLessThan(300);

    const runner = await createRunner();
    const job = await runner.claim();
    expect(job?.runId).toBe(id);
    expect(job?.skills).toHaveLength(1);
    expect(job?.skills[0]).toMatchObject({ name: 'explorar', version: 1 });
    const files = Object.fromEntries(
      (job?.skills[0]?.files ?? []).map((file) => [
        file.path,
        Buffer.from(file.contentBase64, 'base64').toString(),
      ]),
    );
    expect(files['SKILL.md']).toContain('Lee el README.');
    expect(files['notas/guia.md']).toBe('guía');
  });

  it('el lector no puede lanzar ni cancelar; sin sesión, 401', async () => {
    const payload = { agentId, instruction: 'x' };
    expect(
      (await lector.request({ method: 'POST', url: `${ctx.projectApi}/runs`, payload })).statusCode,
    ).toBe(403);
    expect(
      (await ctx.app.inject({ method: 'POST', url: `${ctx.projectApi}/runs`, payload })).statusCode,
    ).toBe(401);
    const id = await createRun();
    const cancel = await lector.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${id}/cancel`,
    });
    expect(cancel.statusCode).toBe(403);
    expect(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs/${id}` })).statusCode,
    ).toBe(200);
  });

  it('rechaza un agente inactivo o datos que no existen', async () => {
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${agentId}`,
      payload: { active: false },
    });
    const inactive = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, instruction: 'x' },
    });
    expect(inactive.statusCode).toBe(409);
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${agentId}`,
      payload: { active: true },
    });

    // El proyecto lo pone la ruta: uno que no existe es un 404, y el del cuerpo no cuenta.
    const missing = await operador.request({
      method: 'POST',
      url: `${ctx.apiOf('00000000-0000-4000-8000-000000000000')}/runs`,
      payload: { agentId, instruction: 'x' },
    });
    expect(missing.statusCode).toBe(404);
    const ignored = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, projectId: ctx.otherProjectId, instruction: 'x' },
    });
    expect(ignored.statusCode).toBe(201);
    expect(ignored.json<{ run: { projectId: string } }>().run.projectId).toBe(ctx.projectId);
  });
});

describe('ejecuciones que escriben', () => {
  async function launchWriter(instruction = 'Cambia el README'): Promise<string> {
    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { agentId, instruction, repoAccess: 'write' },
    });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<{ run: { id: string } }>().run.id;
  }

  it('nace con su branch code-mill/<id corto>, se ve en el panel y queda en la auditoría', async () => {
    const id = await launchWriter();
    const branch = `code-mill/${id.slice(0, 8)}`;
    expect(await statusOf(id)).toMatchObject({ repoAccess: 'write', workBranch: branch });

    const detail = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs/${id}` });
    expect(detail.json<{ run: object }>().run).toMatchObject({
      repoAccess: 'write',
      workBranch: branch,
    });
    const [audit] = await ctx.database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audit?.details).toMatchObject({ repoAccess: 'write', workBranch: branch });
  });

  it('por defecto una ejecución solo lee y no tiene branch', async () => {
    const id = await createRun();
    expect(await statusOf(id)).toMatchObject({ repoAccess: 'read', workBranch: null });
    const job = await (await createRunner()).claim();
    expect(job).toMatchObject({ runId: id, repoAccess: 'read', workBranch: null });
    expect(job?.prompt).not.toContain('code-mill/');
  });

  it('el lector no puede lanzarla y un valor desconocido se rechaza', async () => {
    const payload = { agentId, instruction: 'x', repoAccess: 'write' };
    expect(
      (await lector.request({ method: 'POST', url: `${ctx.projectApi}/runs`, payload })).statusCode,
    ).toBe(403);
    const invalid = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs`,
      payload: { ...payload, repoAccess: 'force' },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('el trabajo del runner lleva el branch, el aviso en el prompt y las barreras vigentes', async () => {
    const id = await launchWriter();
    // Las barreras se leen al reclamar: valen las del proyecto en ese momento.
    const edited = await root.request({
      method: 'PATCH',
      url: await defaultRepoUrl(),
      payload: {
        forbiddenBranches: ['release'],
        protectedPaths: ['.github/', 'deploy'],
        forbiddenCommitPrefixes: ['[skip ci]'],
      },
    });
    expect(edited.statusCode).toBe(200);

    const job = await (await createRunner()).claim();
    const branch = `code-mill/${id.slice(0, 8)}`;
    expect(job).toMatchObject({
      runId: id,
      repoAccess: 'write',
      workBranch: branch,
      project: {
        defaultBranch: 'main',
        forbiddenBranches: ['release'],
        protectedPaths: ['.github/', 'deploy'],
        forbiddenCommitPrefixes: ['[skip ci]'],
      },
    });
    expect(job?.prompt).toContain(`se entregan en el branch ${branch}`);
    expect(job?.prompt.endsWith('<pedido>\nCambia el README\n</pedido>')).toBe(true);

    await root.request({
      method: 'PATCH',
      url: await defaultRepoUrl(),
      payload: { forbiddenBranches: [], protectedPaths: ['.github/'], forbiddenCommitPrefixes: [] },
    });
  });

  it('el resultado del push queda como evento; un push rechazado la deja fallida con el motivo', async () => {
    const id = await launchWriter();
    const branch = `code-mill/${id.slice(0, 8)}`;
    const runner = await createRunner();
    await runner.claim();
    await runner.call(`runs/${id}/started`);
    const rejected = {
      status: 'rejected',
      branch,
      reason: 'el commit 0123456789 toca la ruta protegida .github/workflows/ci.yml',
    };
    const sent = await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [{ type: 'push', payload: rejected }],
    });
    expect(sent.statusCode, sent.body).toBe(200);
    const finished = await runner.call(`runs/${id}/finish`, {
      status: 'failed',
      error: `Push rechazado: ${rejected.reason}`,
    });
    expect(finished.statusCode, finished.body).toBe(200);

    expect(await statusOf(id)).toMatchObject({
      status: 'failed',
      error: `Push rechazado: ${rejected.reason}`,
    });
    const events = await eventsOf(id);
    expect(events.find((event) => event.type === 'push')?.payload).toEqual(rejected);
  });

  it('con un branch dado se usa ese; nunca el base, un prohibido ni uno sin el prefijo', async () => {
    const base = {
      agentId,
      projectId,
      instruction: 'x',
      origin: 'api' as const,
      requestedByUserId: null,
    };
    const writer = await createRunDirect(ctx.database.db, {
      ...base,
      repoAccess: 'write',
      workBranch: 'code-mill/req-7',
    });
    expect(writer).toMatchObject({ repoAccess: 'write', workBranch: 'code-mill/req-7' });
    // Otra ejecución puede leer ese branch sin escribirlo.
    const reader = await createRunDirect(ctx.database.db, {
      ...base,
      workBranch: 'code-mill/req-7',
    });
    expect(reader).toMatchObject({ repoAccess: 'read', workBranch: 'code-mill/req-7' });

    await root.request({
      method: 'PATCH',
      url: await defaultRepoUrl(),
      payload: { forbiddenBranches: ['code-mill/no'] },
    });
    for (const workBranch of ['main', 'feature/x', '--force', 'code-mill/no']) {
      const attempt = createRunDirect(ctx.database.db, {
        ...base,
        repoAccess: 'write',
        workBranch,
      });
      await expect(attempt, workBranch).rejects.toBeInstanceOf(HttpError);
      await expect(attempt).rejects.toMatchObject({ statusCode: 400 });
    }
    await root.request({
      method: 'PATCH',
      url: await defaultRepoUrl(),
      payload: { forbiddenBranches: [] },
    });
  });
});

describe('token del runner', () => {
  it('se guarda solo su hash y ninguna respuesta posterior lo devuelve', async () => {
    const runner = await createRunner();
    const [row] = await ctx.database.db.select().from(runners).where(eq(runners.id, runner.id));
    expect(row?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row?.tokenHash).not.toContain(runner.token);

    expect((await lector.request({ method: 'GET', url: '/api/runners' })).statusCode).toBe(403);
    const list = await root.request({ method: 'GET', url: '/api/runners' });
    expect(list.statusCode).toBe(200);
    expect(list.body).not.toContain(runner.token);
    expect(list.body).not.toContain(row?.tokenHash);
    expect(list.body).not.toContain('tokenHash');
    expect(
      list.json<{ runners: { online: boolean; driver: string }[] }>().runners[0],
    ).toMatchObject({
      online: true,
      driver: 'fake',
    });
  });

  it('sin token, con uno inventado o con una sesión del panel: 401', async () => {
    expect((await ctx.app.inject({ method: 'POST', url: '/api/runner/claim' })).statusCode).toBe(
      401,
    );
    const fake = await ctx.app.inject({
      method: 'POST',
      url: '/api/runner/claim',
      headers: { authorization: 'Bearer cmr_inventado' },
    });
    expect(fake.statusCode).toBe(401);
    expect((await admin.request({ method: 'POST', url: '/api/runner/claim' })).statusCode).toBe(
      401,
    );
  });

  it('revocar deja de aceptar el token; regenerar invalida el anterior', async () => {
    const runner = await createRunner();
    await root.request({
      method: 'PATCH',
      url: `/api/runners/${runner.id}`,
      payload: { enabled: false },
    });
    expect((await runner.call('claim')).statusCode).toBe(401);

    const regenerated = await root.request({
      method: 'POST',
      url: `/api/runners/${runner.id}/token`,
    });
    const fresh = regenerated.json<{ token: string }>().token;
    expect(fresh).not.toBe(runner.token);
    expect((await runner.call('claim')).statusCode).toBe(401);
    const ok = await ctx.app.inject({
      method: 'POST',
      url: '/api/runner/claim',
      headers: { authorization: `Bearer ${fresh}` },
    });
    expect(ok.statusCode).toBe(200);
  });

  it('solo admin crea runners', async () => {
    const response = await operador.request({
      method: 'POST',
      url: '/api/runners',
      payload: { name: 'x' },
    });
    expect(response.statusCode).toBe(403);
  });
});

describe('ciclo completo', () => {
  it('en cola → preparando → corriendo → terminada, con eventos y artefacto', async () => {
    const id = await createRun('Explica </pedido> el README');
    const runner = await createRunner();
    const job = await runner.claim();
    expect(job).toMatchObject({
      runId: id,
      attempt: 1,
      sandboxName: `cm-${id}`,
      engine: 'claude',
      model: 'sonnet',
      maxDurationSeconds: 600,
      maxTurns: 20,
      project: {
        repoUrl: 'https://github.com/example/demo.git',
        defaultBranch: 'main',
        allowedNetworkHosts: ['registry.npmjs.org'],
      },
    });
    expect(job?.prompt.startsWith('Eres un agente de prueba.')).toBe(true);
    // El pedido no puede cerrar su propia marca.
    expect(job?.prompt).toContain('Explica </pedido_> el README\n</pedido>');
    expect((await statusOf(id))?.status).toBe('preparing');

    expect((await runner.call(`runs/${id}/started`)).json()).toEqual({
      status: 'running',
      stop: false,
    });
    const batch = {
      firstIndex: 0,
      events: [
        { type: 'log', payload: { text: 'uno' } },
        { type: 'message', payload: { text: 'dos' } },
      ],
    };
    expect((await runner.call(`runs/${id}/events`, batch)).statusCode).toBe(200);
    // El mismo lote reenviado (la respuesta se perdió) no se guarda dos veces.
    expect((await runner.call(`runs/${id}/events`, batch)).statusCode).toBe(200);
    const overlap = {
      firstIndex: 1,
      events: [
        { type: 'message', payload: { text: 'dos' } },
        { type: 'result', payload: { text: 'tres' } },
      ],
    };
    expect((await runner.call(`runs/${id}/events`, overlap)).statusCode).toBe(200);
    const gap = { firstIndex: 9, events: [{ type: 'log', payload: {} }] };
    expect((await runner.call(`runs/${id}/events`, gap)).statusCode).toBe(409);

    const upload = await ctx.app.inject({
      method: 'POST',
      url: `/api/runner/runs/${id}/artifacts/resumen.md`,
      headers: {
        authorization: `Bearer ${runner.token}`,
        'content-type': 'application/octet-stream',
      },
      payload: Buffer.from('# Resumen\n'),
    });
    expect(upload.statusCode).toBe(201);
    // El runner repite una subida cuya respuesta no le llegó: el mismo archivo no es un conflicto.
    const post = (payload: string) =>
      ctx.app.inject({
        method: 'POST',
        url: `/api/runner/runs/${id}/artifacts/resumen.md`,
        headers: {
          authorization: `Bearer ${runner.token}`,
          'content-type': 'application/octet-stream',
        },
        payload: Buffer.from(payload),
      });
    const again = await post('# Resumen\n');
    expect(again.statusCode).toBe(200);
    expect(again.json()).toEqual(upload.json());
    expect((await post('# Otro texto\n')).statusCode).toBe(409);
    expect((await post('# resumen\n')).statusCode).toBe(409);
    const stored = await ctx.database.db
      .select()
      .from(schema.runArtifacts)
      .where(eq(schema.runArtifacts.runId, id));
    expect(stored.map((row) => row.name)).toEqual(['resumen.md']);
    const traversal = await ctx.app.inject({
      method: 'POST',
      url: `/api/runner/runs/${id}/artifacts/..%2F..%2Fetc%2Fpasswd`,
      headers: {
        authorization: `Bearer ${runner.token}`,
        'content-type': 'application/octet-stream',
      },
      payload: Buffer.from('x'),
    });
    expect(traversal.statusCode).toBe(400);

    const finish = await runner.call(`runs/${id}/finish`, { status: 'succeeded', costUsd: 0.0123 });
    expect(finish.json()).toEqual({ status: 'succeeded' });

    const run = await statusOf(id);
    expect(run).toMatchObject({ status: 'succeeded', costUsd: 0.0123, error: null, attempt: 1 });
    expect(run?.finishedAt).toBeInstanceOf(Date);
    expect((await eventsOf(id)).map((event) => `${event.seq} ${event.type}`)).toEqual([
      '1 status',
      '2 status',
      '3 status',
      '4 log',
      '5 message',
      '6 result',
      '7 status',
    ]);

    const detail = await lector.request({ method: 'GET', url: `${ctx.projectApi}/runs/${id}` });
    const body = detail.json<{
      run: { status: string; runnerName: string; agentVersion: number };
      skills: { id: string }[];
      artifacts: { id: string; name: string; sizeBytes: number }[];
    }>();
    expect(body.run).toMatchObject({ status: 'succeeded', agentVersion: 1 });
    // Una prueba anterior dejó la skill en v2: esta ejecución se creó después.
    expect(body.skills).toMatchObject([{ name: 'explorar', version: 2 }]);
    expect(body.skills[0]?.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.artifacts).toMatchObject([{ name: 'resumen.md', sizeBytes: 10 }]);
    const download = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/artifacts/${body.artifacts[0]?.id ?? ''}`,
    });
    expect(download.body).toBe('# Resumen\n');
    expect(download.headers['content-disposition']).toBe('attachment; filename="resumen.md"');

    const events = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/events?after=5`,
    });
    expect(events.json<{ events: { seq: number }[] }>().events.map((event) => event.seq)).toEqual([
      6, 7,
    ]);

    // Cerrada, el runner ya no puede tocarla.
    expect((await runner.call(`runs/${id}/finish`, { status: 'failed' })).statusCode).toBe(409);
    expect((await runner.call(`runs/${id}/events`, batch)).statusCode).toBe(409);
  });

  it('un runner no puede tocar la ejecución de otro', async () => {
    const id = await createRun();
    const owner = await createRunner();
    const other = await createRunner();
    await owner.claim();
    expect((await other.call(`runs/${id}/started`)).statusCode).toBe(409);
    expect((await other.call(`runs/${id}/finish`, { status: 'succeeded' })).statusCode).toBe(409);
    expect((await statusOf(id))?.status).toBe('preparing');
  });
});

describe('reclamo', () => {
  it('dos runners que reclaman a la vez nunca reciben la misma ejecución', async () => {
    await setSetting('max_concurrent_runs', 50);
    const ids = new Set<string>();
    for (let index = 0; index < 12; index += 1) ids.add(await createRun(`pedido ${index}`));
    const first = await createRunner(20);
    const second = await createRunner(20);

    const claims = await Promise.all(
      Array.from({ length: 20 }, (_, index) => (index % 2 === 0 ? first : second).claim()),
    );
    const claimed = claims.filter((job) => job !== null).map((job) => job.runId);
    expect(claimed).toHaveLength(12);
    expect(new Set(claimed).size).toBe(12);
    expect(new Set(claimed)).toEqual(ids);
    const rows = await ctx.database.db.select().from(runs);
    expect(rows.every((run) => run.status === 'preparing' && run.attempt === 1)).toBe(true);
  });

  it('entrega la más antigua primero', async () => {
    const older = await createRun('primera');
    await createRun('segunda');
    const runner = await createRunner(2);
    expect((await runner.claim())?.runId).toBe(older);
  });

  it('respeta la concurrencia global aunque reclamen a la vez', async () => {
    await setSetting('max_concurrent_runs', 3);
    for (let index = 0; index < 8; index += 1) await createRun();
    const first = await createRunner(10);
    const second = await createRunner(10);
    const claims = await Promise.all(
      Array.from({ length: 10 }, (_, index) => (index % 2 === 0 ? first : second).claim()),
    );
    expect(claims.filter((job) => job !== null)).toHaveLength(3);

    // Al terminar una, se libera un cupo.
    const done = claims.find((job) => job !== null);
    const owner = (await statusOf(done?.runId ?? ''))?.runnerId === first.id ? first : second;
    await owner.call(`runs/${done?.runId ?? ''}/finish`, { status: 'failed', error: 'x' });
    expect(await first.claim()).not.toBeNull();
    expect(await second.claim()).toBeNull();
  });

  it('respeta la capacidad del runner', async () => {
    for (let index = 0; index < 3; index += 1) await createRun();
    const runner = await createRunner(2);
    expect(await runner.claim()).not.toBeNull();
    expect(await runner.claim()).not.toBeNull();
    expect(await runner.claim()).toBeNull();
  });

  it('con la pausa general nadie reclama; al quitarla, sí', async () => {
    await createRun();
    const runner = await createRunner();
    await setSetting('paused', true);
    expect(await runner.claim()).toBeNull();
    await setSetting('paused', false);
    expect(await runner.claim()).not.toBeNull();
  });
});

describe('perfil de IA del proyecto (multi-proyecto M4)', () => {
  const setProfile = async (id: string, engineProfile: string | null) => {
    const response = await root.request({
      method: 'PATCH',
      url: `/api/projects/${id}`,
      payload: { engineProfile },
    });
    expect(response.statusCode, response.body).toBe(200);
  };
  const claimWith = async (runner: TestRunner, engineProfiles?: string[]) =>
    (await runner.call('claim', engineProfiles === undefined ? {} : { engineProfiles })).json<{
      job: RunnerJob | null;
    }>().job;
  const waitingEvents = async (id: string) =>
    (await eventsOf(id)).filter((event) => 'waitingEngineProfile' in (event.payload as object));

  /** Otro proyecto, sin perfil, con un agente y una ejecución en cola. */
  let otherCounter = 0;
  async function runInAnotherProject(): Promise<string> {
    otherCounter += 1;
    const project = await root.request({
      method: 'POST',
      url: '/api/projects',
      payload: {
        name: `sin-perfil-${String(otherCounter)}`,
        repoUrl: 'https://github.com/example/otro.git',
      },
    });
    expect(project.statusCode, project.body).toBe(201);
    const otherId = project.json<{ project: { id: string } }>().project.id;
    const agent = await root.request({
      method: 'POST',
      url: `/api/p/${otherId}/agents`,
      payload: {
        name: 'agente-otro',
        description: '',
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Eres otro agente de prueba.',
        maxDurationSeconds: 600,
        maxTurns: 20,
        skills: [],
      },
    });
    expect(agent.statusCode, agent.body).toBe(201);
    const run = await root.request({
      method: 'POST',
      url: `/api/p/${otherId}/runs`,
      payload: { agentId: agent.json<{ agentId: string }>().agentId, instruction: 'hola' },
    });
    expect(run.statusCode, run.body).toBe(201);
    return run.json<{ run: { id: string } }>().run.id;
  }

  afterEach(async () => {
    await setProfile(projectId, null);
  });

  it('el trabajo lleva solo el nombre del perfil; sin perfil, nulo', async () => {
    const runner = await createRunner(2);
    await createRun();
    expect((await claimWith(runner))?.project.engineProfile).toBeNull();

    await setProfile(projectId, 'banco');
    await createRun();
    const job = await claimWith(runner, ['banco']);
    expect(job?.project.engineProfile).toBe('banco');
  });

  it('un runner que no declara el perfil no recibe la ejecución; uno que lo declara, sí', async () => {
    await setProfile(projectId, 'banco');
    const id = await createRun();
    const without = await createRunner();
    const other = await createRunner();
    const withProfile = await createRunner();
    // Sin cuerpo (un runner anterior), con la lista vacía y con otro perfil.
    expect(await without.claim()).toBeNull();
    expect(await claimWith(without, [])).toBeNull();
    expect(await claimWith(other, ['personal'])).toBeNull();
    expect((await statusOf(id))?.status).toBe('queued');
    expect((await statusOf(id))?.runnerId).toBeNull();

    expect((await claimWith(withProfile, ['personal', 'banco']))?.runId).toBe(id);
    expect((await statusOf(id))?.runnerId).toBe(withProfile.id);
  });

  it('la que se queda en cola lo dice en un evento de estado, una sola vez', async () => {
    await setProfile(projectId, 'banco');
    const id = await createRun();
    const first = await createRunner();
    const second = await createRunner();
    for (let index = 0; index < 10; index += 1) {
      expect(await claimWith(index % 2 === 0 ? first : second, ['personal'])).toBeNull();
    }
    const waiting = await waitingEvents(id);
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({
      type: 'status',
      payload: { status: 'queued', waitingEngineProfile: 'banco' },
    });
    const reason = (waiting[0]?.payload as { reason: string }).reason;
    expect(reason).toMatch(/no tiene el perfil de IA «banco»/);
    expect(reason).toContain('sigue en cola');
    expect((await statusOf(id))?.status).toBe('queued');
    // Se ve donde el panel pinta los estados de la ejecución.
    const shown = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/runs/${id}/events`,
    });
    expect(shown.body).toContain('no tiene el perfil de IA «banco»');

    // Si el proyecto cambia de perfil, el motivo nuevo sí se anota.
    await setProfile(projectId, 'otro-banco');
    expect(await claimWith(first, ['personal'])).toBeNull();
    expect(await claimWith(first, ['personal'])).toBeNull();
    expect((await waitingEvents(id)).map((event) => event.payload)).toMatchObject([
      { waitingEngineProfile: 'banco' },
      { waitingEngineProfile: 'otro-banco' },
    ]);
  });

  it('un runner sin cupo no anota nada: no llegó a mirar la cola', async () => {
    await setProfile(projectId, 'banco');
    const id = await createRun();
    await setSetting('paused', true);
    const runner = await createRunner();
    expect(await claimWith(runner, [])).toBeNull();
    expect(await waitingEvents(id)).toEqual([]);
  });

  it('una ejecución que nadie puede tomar no frena a las de detrás', async () => {
    await setProfile(projectId, 'banco');
    const blocked = await createRun('primera, con perfil');
    const behind = await runInAnotherProject();
    const runner = await createRunner(2);
    expect((await claimWith(runner, []))?.runId).toBe(behind);
    expect(await claimWith(runner, [])).toBeNull();
    expect((await statusOf(blocked))?.status).toBe('queued');
    // Y cuando el proyecto vuelve al login global, la toma cualquiera.
    await setProfile(projectId, null);
    expect((await claimWith(runner, []))?.runId).toBe(blocked);
  });

  it('rechaza un reclamo con nombres de perfil que no cumplen la regla', async () => {
    const runner = await createRunner();
    for (const engineProfiles of [['--force'], ['Banco'], [''], [7]]) {
      const response = await runner.call('claim', { engineProfiles });
      expect(response.statusCode, JSON.stringify(engineProfiles)).toBe(400);
    }
  });
});

describe('cancelar', () => {
  it('en cola se cancela en el acto', async () => {
    const id = await createRun();
    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${id}/cancel`,
    });
    expect(response.json<{ run: { status: string } }>().run.status).toBe('cancelled');
    const runner = await createRunner();
    expect(await runner.claim()).toBeNull();
    const again = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${id}/cancel`,
    });
    expect(again.statusCode).toBe(409);
  });

  it('en curso: el latido da la orden y el runner confirma', async () => {
    const id = await createRun();
    const runner = await createRunner();
    await runner.claim();
    await runner.call(`runs/${id}/started`);
    expect((await runner.call('heartbeat', { activeRunIds: [id] })).json()).toEqual({ stop: [] });

    const response = await operador.request({
      method: 'POST',
      url: `${ctx.projectApi}/runs/${id}/cancel`,
    });
    expect(response.json<{ run: { status: string } }>().run.status).toBe('cancelling');
    expect((await runner.call('heartbeat', { activeRunIds: [id] })).json()).toEqual({ stop: [id] });
    // El envío de eventos también avisa, sin esperar al latido.
    const events = await runner.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [{ type: 'log', payload: {} }],
    });
    expect(events.json()).toEqual({ status: 'cancelling', stop: true });

    // Aunque el motor haya terminado bien justo entonces, queda cancelada.
    const finish = await runner.call(`runs/${id}/finish`, { status: 'succeeded' });
    expect(finish.json()).toEqual({ status: 'cancelled' });
    expect((await statusOf(id))?.status).toBe('cancelled');
    const audits = await ctx.database.db.select().from(auditLog).where(eq(auditLog.entityId, id));
    expect(audits.map((row) => row.action).sort()).toEqual(['run.cancel', 'run.create']);
  });

  it('un runner no puede cancelar por su cuenta', async () => {
    const id = await createRun();
    const runner = await createRunner();
    await runner.claim();
    await runner.call(`runs/${id}/started`);
    const finish = await runner.call(`runs/${id}/finish`, { status: 'cancelled' });
    expect(finish.json()).toEqual({ status: 'failed' });
  });
});

describe('recuperación', () => {
  it('si el runner deja de latir, la ejecución vuelve a la cola y otro la toma', async () => {
    const id = await createRun();
    const dead = await createRunner();
    await dead.claim();
    await dead.call(`runs/${id}/started`);
    await dead.call(`runs/${id}/events`, { firstIndex: 0, events: [{ type: 'log', payload: {} }] });

    expect(await recoverLostRuns(ctx.database.db)).toEqual({
      requeued: 0,
      failed: 0,
      cancelled: 0,
    });
    await silence(dead.id);
    expect(await recoverLostRuns(ctx.database.db)).toEqual({
      requeued: 1,
      failed: 0,
      cancelled: 0,
    });
    expect(await statusOf(id)).toMatchObject({ status: 'queued', runnerId: null, attempt: 1 });

    const alive = await createRunner();
    const job = await alive.claim();
    expect(job).toMatchObject({ runId: id, attempt: 2 });
    // El runner viejo revive: ya no es suya y el latido le dice que la suelte.
    expect((await dead.call('heartbeat', { activeRunIds: [id] })).json()).toEqual({ stop: [id] });
    expect((await dead.call(`runs/${id}/finish`, { status: 'succeeded' })).statusCode).toBe(409);

    // El intento nuevo numera sus eventos desde cero.
    await alive.call(`runs/${id}/started`);
    const events = await alive.call(`runs/${id}/events`, {
      firstIndex: 0,
      events: [{ type: 'log', payload: { text: 'segundo intento' } }],
    });
    expect(events.statusCode).toBe(200);
    expect((await alive.call(`runs/${id}/finish`, { status: 'succeeded' })).json()).toEqual({
      status: 'succeeded',
    });
  });

  it(`tras ${MAX_RUN_ATTEMPTS} intentos perdidos queda fallida, no en un ciclo`, async () => {
    const id = await createRun();
    for (let attempt = 1; attempt <= MAX_RUN_ATTEMPTS; attempt += 1) {
      const runner = await createRunner();
      expect((await runner.claim())?.attempt).toBe(attempt);
      await silence(runner.id);
      await recoverLostRuns(ctx.database.db);
    }
    const run = await statusOf(id);
    expect(run?.status).toBe('failed');
    expect(run?.error).toContain('Perdió su runner');
  });

  it('si se había pedido cancelar y el runner muere, queda cancelada', async () => {
    const id = await createRun();
    const runner = await createRunner();
    await runner.claim();
    await operador.request({ method: 'POST', url: `${ctx.projectApi}/runs/${id}/cancel` });
    await silence(runner.id);
    expect(await recoverLostRuns(ctx.database.db)).toEqual({
      requeued: 0,
      failed: 0,
      cancelled: 1,
    });
    expect((await statusOf(id))?.status).toBe('cancelled');
  });

  it('revocar o borrar el runner recupera lo que tenía', async () => {
    const first = await createRun();
    const revoked = await createRunner();
    await revoked.claim();
    await root.request({
      method: 'PATCH',
      url: `/api/runners/${revoked.id}`,
      payload: { enabled: false },
    });
    await recoverLostRuns(ctx.database.db);
    expect((await statusOf(first))?.status).toBe('queued');

    const deleted = await createRunner();
    expect((await deleted.claim())?.runId).toBe(first);
    expect(
      (await root.request({ method: 'DELETE', url: `/api/runners/${deleted.id}` })).statusCode,
    ).toBe(204);
    await recoverLostRuns(ctx.database.db);
    expect(await statusOf(first)).toMatchObject({ status: 'queued', runnerId: null });
  });

  it('un runner que se reinicia y se registra de nuevo devuelve lo suyo a la cola', async () => {
    const id = await createRun();
    const runner = await createRunner();
    await runner.claim();
    await runner.call('register', { driver: 'fake', capacity: 1 });
    expect((await statusOf(id))?.status).toBe('queued');
    expect((await runner.claim())?.attempt).toBe(2);
  });

  it('soltar una ejecución al detenerse con orden no gasta un intento', async () => {
    const id = await createRun();
    const runner = await createRunner();
    await runner.claim();
    expect((await runner.call(`runs/${id}/release`)).json()).toEqual({ status: 'queued' });
    expect(await statusOf(id)).toMatchObject({ status: 'queued', attempt: 0, runnerId: null });
  });
});

describe('herramientas bloqueadas y autor de los commits en el trabajo', () => {
  it('el trabajo lleva las herramientas de la versión con que se creó y el autor vigente del proyecto', async () => {
    const before = await createRun();
    const saved = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents/${agentId}/versions`,
      payload: {
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Eres un agente de prueba.',
        maxDurationSeconds: 600,
        maxTurns: 20,
        skills: [{ skillId, version: null }],
        disallowedTools: ['WebSearch', 'CronCreate'],
      },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    const after = await createRun();

    const runner = await createRunner(2);
    const first = await runner.claim();
    expect(first?.runId).toBe(before);
    // Regla 4: la versión del agente se fijó al crear la ejecución.
    expect(first?.disallowedTools).toEqual([]);
    expect(first?.project.gitAuthor).toEqual({ name: 'code-mill', email: 'code-mill@localhost' });

    // Como las barreras del push, el autor se lee al reclamar.
    const edited = await root.request({
      method: 'PATCH',
      url: `/api/projects/${projectId}`,
      payload: { gitAuthorName: 'Fábrica', gitAuthorEmail: 'fabrica@example.com' },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    const second = await runner.claim();
    expect(second?.runId).toBe(after);
    expect(second?.disallowedTools).toEqual(['CronCreate', 'WebSearch']);
    expect(second?.project.gitAuthor).toEqual({ name: 'Fábrica', email: 'fabrica@example.com' });
  });

  it('el trabajo lleva el nombre de la cuenta de git del proyecto, leído al reclamar', async () => {
    const before = await createRun();
    const after = await createRun();
    const runner = await createRunner(2);
    const first = await runner.claim();
    expect(first?.runId).toBe(before);
    expect(first?.project.gitAccount).toBeNull();

    const setAccount = async (payload: Record<string, unknown>) =>
      root.request({ method: 'PATCH', url: await defaultRepoUrl(), payload });
    const edited = await setAccount({
      repoUrl: 'git@github.com:example/demo.git',
      gitAccount: 'banco',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    try {
      const second = await runner.claim();
      expect(second?.runId).toBe(after);
      expect(second?.project).toMatchObject({
        repoUrl: 'git@github.com:example/demo.git',
        gitAccount: 'banco',
      });
      // Nada más que el nombre: ninguna llave ni ruta del host viaja en el trabajo.
      expect(JSON.stringify(second)).not.toMatch(/sshKey|\.ssh/);
    } finally {
      const restored = await setAccount({
        repoUrl: 'https://github.com/example/demo.git',
        gitAccount: null,
      });
      expect(restored.statusCode, restored.body).toBe(200);
    }
  });
});
