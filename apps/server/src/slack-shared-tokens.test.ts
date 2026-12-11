import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArtifactStore } from './runs/artifacts.js';
import type { SlackApi } from './slack/api.js';
import { DUPLICATE_TOKENS_ERROR, SlackManager, type SlackConnectOptions } from './slack/manager.js';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * Una app de Slack por agente. Cada proyecto guarda sus secretos, así que nada impide pegar el
 * mismo par de tokens en un agente de cada proyecto: serían dos conexiones de la misma app. El
 * gestor de listeners conecta solo al agente más antiguo y deja al otro en error, sin decir quién
 * los usa.
 */

const { agents } = schema;

const BOT = 'xoxb-COMPARTIDO-1111-AAAA';
const APP = 'xapp-COMPARTIDO-2222-BBBB';
const secretsKey = randomBytes(32);

let ctx: TestContext;
let manager: SlackManager;
let connections: (SlackConnectOptions & { stopped: boolean })[];
let warnings: { data: object; message: string }[];

interface Side {
  api: string;
  admin: LoggedIn;
  agentId: string;
  botSecretId: string;
  appSecretId: string;
}
let a: Side;
let b: Side;

async function ok<T>(
  session: LoggedIn,
  method: 'POST' | 'PATCH' | 'PUT',
  url: string,
  payload: object,
) {
  const response = await session.request({ method, url, payload });
  expect(response.statusCode, `${method} ${url}: ${response.body}`).toBeLessThan(300);
  return response.json<T>();
}

async function seed(projectId: string, bot: string, app: string): Promise<Side> {
  const api = ctx.apiOf(projectId);
  const admin = await ctx.loginAs('admin', { projectId });
  const secret = async (name: string, value: string) =>
    (await ok<{ secret: { id: string } }>(admin, 'POST', `${api}/secrets`, { name, value })).secret
      .id;
  const botSecretId = await secret('SLACK_BOT', bot);
  const appSecretId = await secret('SLACK_APP', app);
  const { agentId } = await ok<{ agentId: string }>(admin, 'POST', `${api}/agents`, {
    name: 'de-cara',
    engine: 'claude',
    model: 'sonnet',
    rolePrompt: 'Rol.',
    maxDurationSeconds: 600,
    maxTurns: 20,
  });
  return { api, admin, agentId, botSecretId, appSecretId };
}

const assign = (side: Side) =>
  ok(side.admin, 'PATCH', `${side.api}/agents/${side.agentId}`, {
    slackBotTokenSecretId: side.botSecretId,
    slackAppTokenSecretId: side.appSecretId,
  });

async function status(side: Side) {
  const response = await side.admin.request({
    method: 'GET',
    url: `${side.api}/agents/${side.agentId}/slack`,
  });
  expect(response.statusCode).toBe(200);
  return response.json<{ slack: { state: string; error: string | null } }>().slack;
}

const open = () => connections.filter((connection) => !connection.stopped);

beforeAll(async () => {
  connections = [];
  warnings = [];
  const fakeApi = {} as SlackApi;
  ctx = await createTestContext({
    secretsKey,
    slack: { sync: () => manager.sync(), status: (agentId) => manager.status(agentId) },
  });
  manager = new SlackManager({
    db: ctx.database.db,
    secretsKey,
    artifacts: new ArtifactStore(tmpdir()),
    panelUrl: 'http://panel.test',
    connect: (options) => {
      const connection = { ...options, stopped: false };
      connections.push(connection);
      return Promise.resolve({
        api: fakeApi,
        botUserId: 'U0BOT',
        botName: null,
        team: 'Pruebas',
        stop: () => {
          connection.stopped = true;
          return Promise.resolve();
        },
      });
    },
    createApi: () => fakeApi,
    log: {
      info: () => undefined,
      warn: (data, message) => {
        warnings.push({ data, message });
      },
      error: () => undefined,
    },
    retryMs: 0,
  });
  // El de A es el más antiguo.
  a = await seed(ctx.projectId, BOT, APP);
  b = await seed(ctx.otherProjectId, BOT, APP);
});

afterAll(async () => {
  await manager.stop();
  await ctx.destroy();
});

describe('los mismos tokens de Slack en agentes de dos proyectos', () => {
  it('conecta solo el más antiguo; el otro queda en error con un texto que no nombra a nadie', async () => {
    // Se asigna primero el de B: gana la antigüedad del agente, no el orden en que se configuró.
    await assign(b);
    await assign(a);
    await manager.sync();

    expect(open()).toHaveLength(1);
    expect(await status(a)).toMatchObject({ state: 'connected', error: null });
    const second = await status(b);
    expect(second).toEqual({ ...second, state: 'error', error: DUPLICATE_TOKENS_ERROR });
    expect(DUPLICATE_TOKENS_ERROR).not.toMatch(/de-cara|proyecto-de-pruebas|xoxb|xapp/);

    // Otra pasada no abre ni cierra nada, y el aviso sale una sola vez por agente.
    const opened = connections.length;
    await manager.sync();
    await manager.sync();
    expect(connections).toHaveLength(opened);
    expect(
      warnings.filter(({ message }) => message.includes('ya los usa otro agente')),
    ).toHaveLength(1);
    // Ni el token ni su huella van al registro.
    expect(JSON.stringify(warnings)).not.toMatch(/COMPARTIDO|[0-9a-f]{64}/);
  });

  it('basta con compartir uno de los dos tokens', async () => {
    await ok(b.admin, 'PUT', `${b.api}/secrets/${b.botSecretId}/value`, {
      value: 'xoxb-OTRO-BOT-3333-CCCC',
    });
    await manager.sync();
    expect(open()).toHaveLength(1);
    expect((await status(b)).error).toBe(DUPLICATE_TOKENS_ERROR);
  });

  it('al rotar sus secretos por los de su propia app, conecta sin reiniciar nada', async () => {
    await ok(b.admin, 'PUT', `${b.api}/secrets/${b.appSecretId}/value`, {
      value: 'xapp-OTRA-APP-4444-DDDD',
    });
    await manager.sync();
    expect(open()).toHaveLength(2);
    expect(await status(b)).toMatchObject({ state: 'connected', error: null });
    expect(
      open()
        .map((connection) => connection.appToken)
        .sort(),
    ).toEqual([APP, 'xapp-OTRA-APP-4444-DDDD'].sort());
  });

  it('volver a duplicarlos por una rotación cierra el listener del más nuevo', async () => {
    await ok(b.admin, 'PUT', `${b.api}/secrets/${b.appSecretId}/value`, { value: APP });
    await manager.sync();
    expect(open()).toHaveLength(1);
    expect(open()[0]?.appToken).toBe(APP);
    expect(await status(a)).toMatchObject({ state: 'connected' });
    expect((await status(b)).state).toBe('error');
  });

  it('si el más antiguo se desactiva, el otro toma la conexión', async () => {
    await ok(a.admin, 'PATCH', `${a.api}/agents/${a.agentId}`, { active: false });
    await manager.sync();
    expect(open()).toHaveLength(1);
    expect(await status(b)).toMatchObject({ state: 'connected', error: null });
    expect((await status(a)).state).toBe('inactive');

    // Y al reactivarlo recupera la conexión: el orden lo decide la antigüedad.
    await ok(a.admin, 'PATCH', `${a.api}/agents/${a.agentId}`, { active: true });
    await manager.sync();
    expect(await status(a)).toMatchObject({ state: 'connected' });
    expect((await status(b)).error).toBe(DUPLICATE_TOKENS_ERROR);
    const [row] = await ctx.database.db.select().from(agents).where(eq(agents.id, b.agentId));
    expect(row?.active).toBe(true);
  });

  it('dos agentes del mismo proyecto con los mismos secretos tampoco conectan los dos', async () => {
    const twin = await ok<{ agentId: string }>(a.admin, 'POST', `${a.api}/agents`, {
      name: 'gemelo',
      engine: 'claude',
      model: 'sonnet',
      rolePrompt: 'Rol.',
      maxDurationSeconds: 600,
      maxTurns: 20,
    });
    await ok(a.admin, 'PATCH', `${a.api}/agents/${twin.agentId}`, {
      slackBotTokenSecretId: a.botSecretId,
      slackAppTokenSecretId: a.appSecretId,
    });
    await manager.sync();
    expect(open()).toHaveLength(1);
    expect((await status({ ...a, agentId: twin.agentId })).error).toBe(DUPLICATE_TOKENS_ERROR);
  });
});
