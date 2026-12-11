import {
  agentDetailResponseSchema,
  agentListResponseSchema,
  flowDetailResponseSchema,
  flowListResponseSchema,
  flowSaveResponseSchema,
  flowVersionContentSchema,
  parseFlowFile,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog, flowVersions } = schema;

let ctx: TestContext;
let admin: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let counter = 0;
const agentIds = new Map<string, string>();

beforeAll(async () => {
  ctx = await createTestContext();
  admin = await ctx.loginAs('admin');
  operador = await ctx.loginAs('operador');
  lector = await ctx.loginAs('lector');

  for (const name of ['clasificador', 'desarrollador', 'revisor', 'retirado', 'de-cara']) {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: {
        name,
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Eres un agente de prueba.',
        maxDurationSeconds: 900,
        maxTurns: 40,
      },
    });
    expect(response.statusCode, response.body).toBe(201);
    agentIds.set(name, response.json<{ agentId: string }>().agentId);
  }
  await patchAgent('retirado', { active: false });
});

afterAll(async () => {
  await ctx.destroy();
});

function agentId(name: string): string {
  const id = agentIds.get(name);
  if (id === undefined) throw new Error(`no hay agente ${name}`);
  return id;
}

function patchAgent(name: string, payload: Record<string, unknown>) {
  return admin.request({
    method: 'PATCH',
    url: `${ctx.projectApi}/agents/${agentId(name)}`,
    payload,
  });
}

/** Un flujo con los seis tipos de paso. */
const sixTypes = () => ({
  steps: [
    {
      key: 'clasificar',
      type: 'agent',
      config: {
        agent: 'clasificador',
        output: {
          type: 'object',
          properties: {
            tipo: { type: 'string', enum: ['ayuda', 'desarrollo'] },
            prueba: { type: 'string' },
          },
          required: ['tipo'],
        },
      },
      next: ['decidir'],
    },
    {
      key: 'decidir',
      type: 'condition',
      config: {
        step: 'clasificar',
        field: 'tipo',
        branches: [{ values: ['desarrollo'], next: ['implementar'] }],
        otherwise: ['preguntar'],
      },
    },
    {
      key: 'implementar',
      type: 'agent',
      config: { agent: 'desarrollador', repoAccess: 'write' },
      inputs: { outputs: [{ step: 'clasificar' }] },
      next: ['revisar'],
    },
    {
      key: 'revisar',
      type: 'review',
      config: { agent: 'revisor', reviews: 'implementar', maxRounds: 3 },
      next: ['entregar-branch'],
    },
    { key: 'entregar-branch', type: 'delivery', config: { kind: 'branch' } },
    {
      key: 'preguntar',
      type: 'question',
      config: {
        text: '¿Grabo un video?',
        options: [
          { value: 'si', label: 'Sí' },
          { value: 'no', label: 'No' },
        ],
        timeoutSeconds: 3600,
      },
      next: ['grabar'],
    },
    {
      key: 'grabar',
      type: 'recording',
      config: { test: { step: 'clasificar', field: 'prueba' } },
      next: ['entregar-video'],
    },
    { key: 'entregar-video', type: 'delivery', config: { kind: 'files', step: 'grabar' } },
  ],
});

const simple = (agent = 'desarrollador', key = 'uno') => ({
  steps: [{ key, type: 'agent', config: { agent } }],
});

async function createFlow(definition: unknown = simple(), overrides: Record<string, unknown> = {}) {
  const payload = {
    name: `flujo-${(counter += 1)}`,
    description: 'De prueba',
    definition,
    ...overrides,
  };
  const response = await admin.request({ method: 'POST', url: `${ctx.projectApi}/flows`, payload });
  expect(response.statusCode, response.body).toBe(201);
  return flowSaveResponseSchema.parse(response.json()).flow;
}

async function detail(id: string) {
  const response = await lector.request({ method: 'GET', url: `${ctx.projectApi}/flows/${id}` });
  expect(response.statusCode, response.body).toBe(200);
  return flowDetailResponseSchema.parse(response.json());
}

function saveVersion(id: string, definition: unknown) {
  return admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/flows/${id}/versions`,
    payload: { definition },
  });
}

function audit(entityId: string) {
  return ctx.database.db
    .select()
    .from(auditLog)
    .where(eq(auditLog.entityId, entityId))
    .orderBy(auditLog.id);
}

describe('crear y versionar flujos', () => {
  it('crea un flujo con los seis tipos de paso y su versión 1', async () => {
    const flow = await createFlow(sixTypes());
    const data = await detail(flow.id);

    expect(data.flow).toMatchObject({ name: flow.name, description: 'De prueba', active: true });
    expect(data.current).toMatchObject({ version: 1, createdByEmail: admin.user.email });
    expect(data.current.definition.steps.map((step) => step.type)).toEqual([
      'agent',
      'condition',
      'agent',
      'review',
      'delivery',
      'question',
      'recording',
      'delivery',
    ]);
    // Se guarda con los valores por defecto puestos.
    expect(data.current.definition.steps[0]).toMatchObject({
      name: '',
      inputs: { request: true, outputs: [], files: [] },
      config: { repoAccess: 'read' },
    });
    expect(data.versions).toMatchObject([{ version: 1, stepCount: 8 }]);
    expect(data.problems).toEqual([]);
    expect(data.agents).toEqual([]);
  });

  it('la lista trae versión, pasos y agentes asignados', async () => {
    const flow = await createFlow(sixTypes());
    const response = await lector.request({ method: 'GET', url: `${ctx.projectApi}/flows` });
    const { flows } = flowListResponseSchema.parse(response.json());

    expect(flows.find((item) => item.id === flow.id)).toMatchObject({
      name: flow.name,
      latestVersion: 1,
      stepCount: 8,
      agentCount: 0,
    });
  });

  it('editar crea una versión nueva y la anterior sigue consultable', async () => {
    const flow = await createFlow();
    const saved = await saveVersion(flow.id, simple('clasificador'));
    expect(saved.statusCode, saved.body).toBe(201);
    expect(flowSaveResponseSchema.parse(saved.json()).version).toBe(2);

    const data = await detail(flow.id);
    expect(data.versions.map((version) => version.version)).toEqual([2, 1]);
    expect(data.current.definition.steps[0]).toMatchObject({ config: { agent: 'clasificador' } });

    const old = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${flow.id}/versions/1`,
    });
    expect(flowVersionContentSchema.parse(old.json())).toMatchObject({
      version: 1,
      createdByEmail: admin.user.email,
      definition: { steps: [{ config: { agent: 'desarrollador' } }] },
    });
    const missing = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${flow.id}/versions/9`,
    });
    expect(missing.statusCode).toBe(404);
  });

  it('guardar sin cambios responde 409, aunque cambie el orden de las claves o falten los valores por defecto', async () => {
    const flow = await createFlow();
    const same = await saveVersion(flow.id, {
      steps: [
        {
          next: [],
          config: { repoAccess: 'read', agent: 'desarrollador' },
          type: 'agent',
          key: 'uno',
        },
      ],
    });

    expect(same.statusCode).toBe(409);
    expect(same.json()).toMatchObject({ code: 'conflict' });
    expect((await detail(flow.id)).versions).toHaveLength(1);
  });

  it('restaurar crea una versión nueva con el contenido de la anterior', async () => {
    const flow = await createFlow();
    await saveVersion(flow.id, simple('clasificador'));
    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/${flow.id}/restore`,
      payload: { version: 1 },
    });
    expect(restored.statusCode, restored.body).toBe(201);
    expect(flowSaveResponseSchema.parse(restored.json()).version).toBe(3);

    const data = await detail(flow.id);
    expect(data.versions.map((version) => version.version)).toEqual([3, 2, 1]);
    expect(data.current.definition.steps[0]).toMatchObject({ config: { agent: 'desarrollador' } });

    // Restaurar la vigente no cambia nada.
    const again = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/${flow.id}/restore`,
      payload: { version: 3 },
    });
    expect(again.statusCode).toBe(409);
    const missing = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/${flow.id}/restore`,
      payload: { version: 8 },
    });
    expect(missing.statusCode).toBe(404);
  });

  it('las versiones no se modifican: cada guardado es una fila nueva', async () => {
    const flow = await createFlow();
    const before = await ctx.database.db
      .select()
      .from(flowVersions)
      .where(eq(flowVersions.flowId, flow.id));
    await saveVersion(flow.id, simple('clasificador'));
    const after = await ctx.database.db
      .select()
      .from(flowVersions)
      .where(eq(flowVersions.flowId, flow.id))
      .orderBy(flowVersions.version);

    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before[0]);
  });

  it('rechaza nombre repetido o inválido', async () => {
    const flow = await createFlow();
    const repeated = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name: flow.name, definition: simple() },
    });
    expect(repeated.statusCode).toBe(409);
    expect(repeated.json<{ error: string }>().error).toContain('Ya existe un flujo');

    const invalid = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name: 'Con Espacios', definition: simple() },
    });
    expect(invalid.statusCode).toBe(400);
  });

  it('un flujo que no existe responde 404', async () => {
    const id = '7f1f0a3e-8d4c-4a57-9d0e-2a4a6a3a9b10';
    expect(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/flows/${id}` })).statusCode,
    ).toBe(404);
    expect((await saveVersion(id, simple())).statusCode).toBe(404);
    expect(
      (
        await admin.request({
          method: 'PATCH',
          url: `${ctx.projectApi}/flows/${id}`,
          payload: { active: false },
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('definiciones rechazadas', () => {
  const output = { type: 'object', properties: { tipo: { type: 'string' } } };
  const cases: [string, unknown, string[]][] = [
    [
      'un paso sin salida',
      {
        steps: [
          {
            key: 'uno',
            type: 'agent',
            config: { agent: 'clasificador', output },
            next: ['decidir'],
          },
          { key: 'decidir', type: 'condition', config: { step: 'uno', field: 'tipo' } },
        ],
      },
      ['Paso "decidir"', 'no sigue hacia ningún lado'],
    ],
    [
      'un bucle sin máximo',
      {
        steps: [
          { key: 'uno', type: 'agent', config: { agent: 'clasificador' }, next: ['dos'] },
          { key: 'dos', type: 'agent', config: { agent: 'clasificador' }, next: ['uno'] },
        ],
      },
      ['Paso "dos"', 'Bucle sin máximo'],
    ],
    [
      'una revisión sin máximo',
      {
        steps: [
          { key: 'uno', type: 'agent', config: { agent: 'desarrollador' }, next: ['revisar'] },
          { key: 'revisar', type: 'review', config: { agent: 'revisor', reviews: 'uno' } },
        ],
      },
      ['Paso "revisar" (config.maxRounds)', 'máximo de vueltas'],
    ],
    [
      'una referencia a un paso que no existe',
      {
        steps: [
          { key: 'uno', type: 'agent', config: { agent: 'clasificador' }, next: ['fantasma'] },
        ],
      },
      ['Paso "uno" (next)', '"fantasma"'],
    ],
    [
      'una referencia a un campo que no existe',
      {
        steps: [
          {
            key: 'uno',
            type: 'agent',
            config: { agent: 'clasificador', output },
            next: ['decidir'],
          },
          {
            key: 'decidir',
            type: 'condition',
            config: { step: 'uno', field: 'clase', branches: [{ values: ['a'], next: ['fin'] }] },
          },
          { key: 'fin', type: 'delivery', config: { kind: 'branch' } },
        ],
      },
      ['Paso "decidir" (config.field)', '"clase"'],
    ],
    [
      'dos pasos que escriben en paralelo',
      {
        steps: [
          {
            key: 'inicio',
            type: 'agent',
            config: { agent: 'clasificador' },
            next: ['web', 'movil'],
          },
          { key: 'web', type: 'agent', config: { agent: 'desarrollador', repoAccess: 'write' } },
          { key: 'movil', type: 'agent', config: { agent: 'desarrollador', repoAccess: 'write' } },
        ],
      },
      ['Paso "web"', '"movil"', 'uno tras otro'],
    ],
    [
      'un agente que no existe',
      simple('inventado'),
      ['Paso "uno" (config.agent)', '"inventado" no existe'],
    ],
    [
      'un agente inactivo',
      simple('retirado'),
      ['Paso "uno" (config.agent)', '"retirado" está inactivo'],
    ],
    ['algo que no es una definición', 'texto', ['1 problema']],
    ['una definición ausente', undefined, ['definition']],
  ];

  it.each(cases)('al crear: %s', async (_label, definition, expected) => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name: `rechazado-${(counter += 1)}`, definition },
    });

    expect(response.statusCode, response.body).toBe(400);
    const body = response.json<{ error: string; code: string }>();
    expect(body.code).toBe('invalid_request');
    for (const fragment of expected) expect(body.error).toContain(fragment);
  });

  it('un flujo rechazado no se crea ni se audita', async () => {
    const name = `rechazado-${(counter += 1)}`;
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name, definition: simple('inventado') },
    });

    const { flows } = flowListResponseSchema.parse(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/flows` })).json(),
    );
    expect(flows.some((flow) => flow.name === name)).toBe(false);
    const entries = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'flow.create'));
    expect(entries.some((entry) => entry.details.name === name)).toBe(false);
  });

  it('al versionar también, y la versión vigente no cambia', async () => {
    const flow = await createFlow();
    const response = await saveVersion(flow.id, simple('inventado'));

    expect(response.statusCode).toBe(400);
    expect(response.json<{ error: string }>().error).toContain('Paso "uno"');
    expect((await detail(flow.id)).versions).toHaveLength(1);
  });

  it('nombra hasta cinco problemas y cuenta el resto', async () => {
    const steps = Array.from({ length: 7 }, (_, index) => ({
      key: `paso-${index}`,
      type: 'agent',
      config: { agent: 'inventado' },
      next: index < 6 ? [`paso-${index + 1}`] : [],
    }));
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name: `rechazado-${(counter += 1)}`, definition: { steps } },
    });
    const { error } = response.json<{ error: string }>();

    expect(error).toContain('La definición tiene 7 problemas.');
    expect(error).toContain('Paso "paso-4"');
    expect(error).not.toContain('Paso "paso-5"');
    expect(error).toContain('(y 2 más)');
  });

  it('no se restaura una versión cuyos agentes ya no sirven, y el detalle lo avisa', async () => {
    const created = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/agents`,
      payload: {
        name: 'temporal',
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Rol.',
        maxDurationSeconds: 900,
        maxTurns: 40,
      },
    });
    const temporalId = created.json<{ agentId: string }>().agentId;
    const flow = await createFlow(simple('temporal'));
    await saveVersion(flow.id, simple('desarrollador'));
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${temporalId}`,
      payload: { active: false },
    });

    const restored = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/${flow.id}/restore`,
      payload: { version: 1 },
    });
    expect(restored.statusCode).toBe(400);
    expect(restored.json<{ error: string }>().error).toContain('"temporal" está inactivo');

    // Un flujo vigente que usa un agente desactivado después muestra el problema al abrirlo.
    const other = await createFlow(simple('desarrollador', 'solo'));
    expect((await detail(other.id)).problems).toEqual([]);
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${temporalId}`,
      payload: { active: true },
    });
    const uses = await createFlow(simple('temporal'));
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/agents/${temporalId}`,
      payload: { active: false },
    });
    expect((await detail(uses.id)).problems).toMatchObject([
      { code: 'inactive_agent', step: 'uno', field: 'config.agent' },
    ]);
  });
});

describe('ajustes de un flujo', () => {
  it('cambia nombre y descripción, y activa y desactiva', async () => {
    const flow = await createFlow();
    const renamed = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { name: `${flow.name}-b`, description: 'Otra' },
    });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({ flow: { name: `${flow.name}-b`, description: 'Otra' } });

    const off = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: false },
    });
    expect(off.json()).toMatchObject({ flow: { active: false } });
    expect((await detail(flow.id)).flow.active).toBe(false);
    // Cambiar lo no versionado no crea versiones.
    expect((await detail(flow.id)).versions).toHaveLength(1);

    const on = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: true },
    });
    expect(on.json()).toMatchObject({ flow: { active: true } });
  });

  it('rechaza un nombre que ya usa otro flujo y un cuerpo sin cambios', async () => {
    const a = await createFlow();
    const b = await createFlow();
    const clash = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${b.id}`,
      payload: { name: a.name },
    });
    expect(clash.statusCode).toBe(409);
    const empty = await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${b.id}`,
      payload: {},
    });
    expect(empty.statusCode).toBe(400);
  });

  it('un flujo inactivo se puede seguir editando', async () => {
    const flow = await createFlow();
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: false },
    });
    expect((await saveVersion(flow.id, simple('clasificador'))).statusCode).toBe(201);
  });
});

describe('exportar', () => {
  it('descarga un JSON que el panel sabe volver a leer', async () => {
    const flow = await createFlow(sixTypes());
    await saveVersion(flow.id, simple());
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${flow.id}/export`,
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['content-disposition']).toBe(
      `attachment; filename="${flow.name}-v2.json"`,
    );
    const file = parseFlowFile(response.body);
    expect(file).toMatchObject({ ok: true, name: flow.name, description: 'De prueba' });

    // Lo exportado se puede importar como un flujo nuevo, sin tocarlo.
    const first = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/flows/${flow.id}/export?version=1`,
    });
    expect(first.headers['content-disposition']).toContain('-v1.json');
    const parsed = parseFlowFile(first.body);
    if (!parsed.ok) throw new Error(parsed.error);
    const copy = await createFlow(parsed.definition);
    expect((await detail(copy.id)).current.definition).toEqual(
      (
        await lector.request({
          method: 'GET',
          url: `${ctx.projectApi}/flows/${flow.id}/versions/1`,
        })
      ).json<{
        definition: unknown;
      }>().definition,
    );
  });
});

describe('asignar un flujo a un agente', () => {
  async function agentDetail(name: string) {
    const response = await lector.request({
      method: 'GET',
      url: `${ctx.projectApi}/agents/${agentId(name)}`,
    });
    return agentDetailResponseSchema.parse(response.json());
  }

  it('asigna, cambia y quita el flujo, con auditoría', async () => {
    const first = await createFlow();
    const second = await createFlow();
    expect((await agentDetail('de-cara')).agent.flow).toBeNull();

    const assigned = await patchAgent('de-cara', { flowId: first.id });
    expect(assigned.statusCode, assigned.body).toBe(200);
    expect((await agentDetail('de-cara')).agent.flow).toEqual({
      id: first.id,
      name: first.name,
      active: true,
    });
    expect((await detail(first.id)).agents).toEqual([
      { id: agentId('de-cara'), name: 'de-cara', active: true },
    ]);
    const list = agentListResponseSchema.parse(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/agents` })).json(),
    );
    expect(list.agents.find((agent) => agent.name === 'de-cara')?.flowName).toBe(first.name);
    expect(list.agents.find((agent) => agent.name === 'revisor')?.flowName).toBeNull();
    const flows = flowListResponseSchema.parse(
      (await lector.request({ method: 'GET', url: `${ctx.projectApi}/flows` })).json(),
    );
    expect(flows.flows.find((flow) => flow.id === first.id)?.agentCount).toBe(1);

    // Asignar el mismo no deja otra entrada de auditoría.
    await patchAgent('de-cara', { flowId: first.id });
    await patchAgent('de-cara', { flowId: second.id });
    await patchAgent('de-cara', { flowId: null });
    expect((await agentDetail('de-cara')).agent.flow).toBeNull();

    const entries = (await audit(agentId('de-cara'))).filter((entry) =>
      entry.action.startsWith('agent.flow'),
    );
    expect(entries.map((entry) => [entry.action, entry.details.from, entry.details.to])).toEqual([
      ['agent.flow_assign', null, first.name],
      ['agent.flow_assign', first.name, second.name],
      ['agent.flow_unassign', second.name, null],
    ]);
    expect(entries.every((entry) => entry.actorUserId === admin.user.id)).toBe(true);
  });

  it('no asigna un flujo que no existe ni uno inactivo', async () => {
    const missing = await patchAgent('de-cara', { flowId: '7f1f0a3e-8d4c-4a57-9d0e-2a4a6a3a9b10' });
    expect(missing.statusCode).toBe(400);

    const flow = await createFlow();
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: false },
    });
    const inactive = await patchAgent('de-cara', { flowId: flow.id });
    expect(inactive.statusCode).toBe(400);
    expect(inactive.json<{ error: string }>().error).toContain('está inactivo');
    expect((await agentDetail('de-cara')).agent.flow).toBeNull();
  });

  it('desactivar un flujo asignado no lo quita: el agente lo muestra como inactivo', async () => {
    const flow = await createFlow();
    await patchAgent('clasificador', { flowId: flow.id });
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: false },
    });

    expect((await agentDetail('clasificador')).agent.flow).toEqual({
      id: flow.id,
      name: flow.name,
      active: false,
    });
    await patchAgent('clasificador', { flowId: null });
  });
});

describe('acceso y auditoría', () => {
  it('operador y lector consultan y exportan pero no cambian nada', async () => {
    const flow = await createFlow();
    const writes = [
      {
        method: 'POST',
        url: `${ctx.projectApi}/flows`,
        payload: { name: 'ajeno', definition: simple() },
      },
      {
        method: 'POST',
        url: `${ctx.projectApi}/flows/${flow.id}/versions`,
        payload: { definition: simple('clasificador') },
      },
      {
        method: 'POST',
        url: `${ctx.projectApi}/flows/${flow.id}/restore`,
        payload: { version: 1 },
      },
      { method: 'PATCH', url: `${ctx.projectApi}/flows/${flow.id}`, payload: { active: false } },
      {
        method: 'PATCH',
        url: `${ctx.projectApi}/agents/${agentId('de-cara')}`,
        payload: { flowId: flow.id },
      },
    ] as const;
    const reads = [
      `${ctx.projectApi}/flows`,
      `${ctx.projectApi}/flows/${flow.id}`,
      `${ctx.projectApi}/flows/${flow.id}/versions/1`,
      `${ctx.projectApi}/flows/${flow.id}/export`,
    ];

    for (const [role, session] of [
      ['operador', operador],
      ['lector', lector],
    ] as const) {
      for (const attempt of writes) {
        const response = await session.request(attempt);
        expect(response.statusCode, `${role} ${attempt.method} ${attempt.url}`).toBe(403);
      }
      for (const url of reads) {
        expect((await session.request({ method: 'GET', url })).statusCode, `${role} ${url}`).toBe(
          200,
        );
      }
    }
    for (const attempt of writes) {
      expect((await ctx.app.inject(attempt)).statusCode, `anónimo ${attempt.url}`).toBe(401);
    }
    for (const url of reads) {
      expect((await ctx.app.inject({ method: 'GET', url })).statusCode, `anónimo ${url}`).toBe(401);
    }

    const data = await detail(flow.id);
    expect(data.flow.active).toBe(true);
    expect(data.versions).toHaveLength(1);
    expect(data.agents).toEqual([]);
  });

  it('sin token CSRF no se cambia nada', async () => {
    const response = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows`,
      payload: { name: 'sin-csrf', definition: simple() },
      csrf: false,
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'csrf' });
  });

  it('audita crear, editar, restaurar, renombrar, desactivar y activar', async () => {
    const flow = await createFlow();
    await saveVersion(flow.id, simple('clasificador'));
    await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/flows/${flow.id}/restore`,
      payload: { version: 1 },
    });
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { description: 'Nueva' },
    });
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: false },
    });
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: true },
    });
    // Lo que no cambia nada no se audita.
    await saveVersion(flow.id, simple());
    await admin.request({
      method: 'PATCH',
      url: `${ctx.projectApi}/flows/${flow.id}`,
      payload: { active: true },
    });

    const entries = await audit(flow.id);
    expect(entries.map((entry) => entry.action)).toEqual([
      'flow.create',
      'flow.update',
      'flow.restore',
      'flow.settings',
      'flow.deactivate',
      'flow.activate',
    ]);
    expect(entries.every((entry) => entry.entityType === 'flow')).toBe(true);
    expect(entries.every((entry) => entry.actorUserId === admin.user.id)).toBe(true);
    expect(entries[0]?.details).toEqual({ name: flow.name, version: 1, steps: ['uno:agent'] });
    expect(entries[1]?.details).toMatchObject({ version: 2 });
    expect(entries[2]?.details).toMatchObject({ version: 3, restoredFrom: 1 });
    expect(entries[3]?.details).toMatchObject({
      changes: { description: { from: 'De prueba', to: 'Nueva' } },
    });
  });
});
