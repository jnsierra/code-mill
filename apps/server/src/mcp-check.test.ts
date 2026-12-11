import { mcpCheckResponseSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { desc } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, type LoggedIn, type TestContext } from './testing.js';

const { auditLog } = schema;

const TOKEN = 'tok-jira-ultra-secreto-987';
const URL_ATLASSIAN = 'https://mcp.atlassian.com/v2/mcp';

interface Call {
  url: string;
  headers: Record<string, string>;
  body: { method?: string };
  redirect: string | undefined;
}

let ctx: TestContext;
let admin: LoggedIn;
let operador: LoggedIn;
let lector: LoggedIn;
let secretId: string;
let calls: Call[] = [];
/** Respuesta de cada llamada, en orden; la última se repite. */
let script: (() => Response | Promise<Response>)[] = [];

const sse = (payload: unknown, init: ResponseInit = {}) =>
  new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream', ...(init.headers as object) },
    ...init,
  });

const initOk = () =>
  sse(
    { jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'atlassian-mcp-server' } } },
    { headers: { 'mcp-session-id': 'sesion-1', 'content-type': 'text/event-stream' } },
  );
const accepted = () => new Response(null, { status: 202 });
const toolsOk = (names: unknown[]) =>
  sse({ jsonrpc: '2.0', id: 2, result: { tools: names.map((name) => ({ name })) } });

const fakeFetch: typeof fetch = async (input, init) => {
  const headers = Object.fromEntries(
    Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  calls.push({
    url: typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
    headers,
    body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as { method?: string },
    redirect: init?.redirect,
  });
  const next = script[Math.min(calls.length - 1, script.length - 1)];
  if (!next) throw new Error('sin respuesta guardada');
  return next();
};

const check = (payload: Record<string, unknown>, who: LoggedIn = admin) =>
  who.request({ method: 'POST', url: `${ctx.projectApi}/mcp/check`, payload });
const goodPayload = (over: Record<string, unknown> = {}) => ({
  url: URL_ATLASSIAN,
  headers: [{ name: 'Authorization', secretId, prefix: 'Basic ' }],
  ...over,
});

beforeAll(async () => {
  ctx = await createTestContext({ fetch: fakeFetch });
  admin = await ctx.loginAs('admin');
  operador = await ctx.loginAs('operador');
  lector = await ctx.loginAs('lector');
  const secret = await admin.request({
    method: 'POST',
    url: `${ctx.projectApi}/secrets`,
    payload: { name: 'jira-mcp-token', value: TOKEN },
  });
  secretId = secret.json<{ secret: { id: string } }>().secret.id;
});
afterAll(async () => {
  await ctx.destroy();
});
beforeEach(() => {
  calls = [];
  script = [];
});

describe('POST /api/mcp/check', () => {
  it('con un token bueno devuelve ok, el nombre del servidor y sus herramientas', async () => {
    script = [
      initOk,
      accepted,
      () => toolsOk(['searchJiraIssues', 'get-issue', 'bad name!', 'get-issue']),
    ];
    const response = await check(goodPayload());
    expect(response.statusCode).toBe(200);
    const body = mcpCheckResponseSchema.parse(response.json());
    expect(body).toMatchObject({
      ok: true,
      status: 'ok',
      httpStatus: 200,
      serverName: 'atlassian-mcp-server',
      // Sin repetidas, ordenadas y sin nombres que no valdrían para bloquear.
      tools: ['get-issue', 'searchJiraIssues'],
    });
    expect(calls.map((call) => call.body.method)).toEqual([
      'initialize',
      'notifications/initialized',
      'tools/list',
    ]);
    // Va solo a Atlassian, con el valor del secreto y el prefijo, sin seguir redirecciones.
    expect(calls.every((call) => call.url === URL_ATLASSIAN)).toBe(true);
    expect(calls[0]?.headers.authorization).toBe(`Basic ${TOKEN}`);
    expect(calls.every((call) => call.redirect === 'error')).toBe(true);
    // Reenvía la sesión que dio el servidor.
    expect(calls[2]?.headers['mcp-session-id']).toBe('sesion-1');
  });

  it('prueba una lectura: sin permisos da cannot_read, sin copiar el error', async () => {
    const call = (result: unknown) => () => sse({ jsonrpc: '2.0', id: 3, result });
    const list = () => toolsOk(['getAccessibleAtlassianResources']);
    const text = (value: string) => [{ type: 'text', text: value }];
    script = [
      initOk,
      accepted,
      list,
      call({ isError: true, content: text('missing the scope claim xyz') }),
    ];
    const denied = await check(goodPayload());
    expect(mcpCheckResponseSchema.parse(denied.json())).toMatchObject({
      ok: false,
      status: 'cannot_read',
      tools: ['getAccessibleAtlassianResources'],
    });
    expect(denied.body).not.toContain('xyz');
    expect(calls[3]?.body).toMatchObject({
      method: 'tools/call',
      params: { name: 'getAccessibleAtlassianResources', arguments: {} },
    });

    // Un resultado bueno, u otro error que no es de permisos, deja la conexión como correcta.
    for (const result of [
      { content: text('[]') },
      { isError: true, content: text('servicio ocupado') },
    ]) {
      calls = [];
      script = [initOk, accepted, list, call(result)];
      expect(mcpCheckResponseSchema.parse((await check(goodPayload())).json()).status).toBe('ok');
    }
  });

  it('401 → unauthorized y no sigue con tools/list', async () => {
    script = [() => new Response('no autorizado', { status: 401 })];
    const body = mcpCheckResponseSchema.parse((await check(goodPayload())).json());
    expect(body).toMatchObject({ ok: false, status: 'unauthorized', httpStatus: 401, tools: [] });
    expect(calls).toHaveLength(1);
  });

  it('403 → forbidden', async () => {
    script = [() => new Response('', { status: 403 })];
    const body = mcpCheckResponseSchema.parse((await check(goodPayload())).json());
    expect(body).toMatchObject({ ok: false, status: 'forbidden', httpStatus: 403 });
  });

  it('un fallo de red o una redirección → unreachable', async () => {
    script = [
      () => {
        throw new TypeError('fetch failed');
      },
    ];
    const body = mcpCheckResponseSchema.parse((await check(goodPayload())).json());
    expect(body).toMatchObject({ ok: false, status: 'unreachable', httpStatus: null });
  });

  it('una respuesta que no es MCP → bad_response', async () => {
    script = [
      () =>
        new Response('<html>hola</html>', {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
    ];
    const body = mcpCheckResponseSchema.parse((await check(goodPayload())).json());
    expect(body).toMatchObject({ ok: false, status: 'bad_response', httpStatus: 200 });
  });

  it('un error JSON-RPC en initialize o un 400 → bad_response', async () => {
    script = [() => sse({ jsonrpc: '2.0', id: 1, error: { code: -32600, message: 'mal' } })];
    expect(mcpCheckResponseSchema.parse((await check(goodPayload())).json()).status).toBe(
      'bad_response',
    );
    script = [() => new Response('', { status: 400 })];
    expect(mcpCheckResponseSchema.parse((await check(goodPayload())).json()).status).toBe(
      'bad_response',
    );
  });

  it('un cuerpo mayor que el tope → bad_response', async () => {
    script = [
      () =>
        new Response('x'.repeat(1_100_000), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    ];
    expect(mcpCheckResponseSchema.parse((await check(goodPayload())).json()).status).toBe(
      'bad_response',
    );
  });

  it('acepta una respuesta JSON simple además de SSE', async () => {
    script = [
      () =>
        new Response(
          JSON.stringify({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'x' } } }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          },
        ),
      accepted,
      () => toolsOk(['a']),
    ];
    expect(mcpCheckResponseSchema.parse((await check(goodPayload())).json()).ok).toBe(true);
  });

  it('rechaza con 400 un host que no es mcp.atlassian.com, sin hacer ninguna petición', async () => {
    for (const url of [
      'https://mcp.example.com/mcp',
      'https://mcp.atlassian.com.evil.com/v2/mcp',
      'https://evil.com/mcp.atlassian.com',
      'https://mcp.atlassian.com:8443/v2/mcp',
    ]) {
      const response = await check(goodPayload({ url }));
      expect(response.statusCode, url).toBe(400);
    }
    expect(calls).toHaveLength(0);
  });

  it('400 si el secreto no existe o su valor no sirve como encabezado', async () => {
    const missing = await check(
      goodPayload({
        headers: [{ name: 'Authorization', secretId: crypto.randomUUID(), prefix: 'Basic ' }],
      }),
    );
    expect(missing.statusCode).toBe(400);

    const bad = await admin.request({
      method: 'POST',
      url: `${ctx.projectApi}/secrets`,
      payload: { name: 'jira-mcp-salto', value: 'abc\ndef' },
    });
    const badId = bad.json<{ secret: { id: string } }>().secret.id;
    const response = await check(
      goodPayload({ headers: [{ name: 'Authorization', secretId: badId, prefix: 'Basic ' }] }),
    );
    expect(response.statusCode).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it('solo un admin la usa: operador y lector reciben 403; sin sesión, 401', async () => {
    expect((await check(goodPayload(), operador)).statusCode).toBe(403);
    expect((await check(goodPayload(), lector)).statusCode).toBe(403);
    const anon = await ctx.app.inject({
      method: 'POST',
      url: `${ctx.projectApi}/mcp/check`,
      payload: goodPayload(),
    });
    expect(anon.statusCode).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it('el token no sale en ninguna respuesta ni en la auditoría', async () => {
    const base64 = Buffer.from(`correo@example.com:${TOKEN}`).toString('base64');
    const responses: string[] = [];
    script = [initOk, accepted, () => toolsOk(['a'])];
    responses.push((await check(goodPayload())).body);
    script = [() => new Response(`eco: Basic ${TOKEN}`, { status: 401 })];
    responses.push((await check(goodPayload())).body);
    script = [() => new Response(`eco: Basic ${TOKEN}`, { status: 200 })];
    responses.push((await check(goodPayload())).body);
    for (const text of responses) {
      expect(text).not.toContain(TOKEN);
      expect(text).not.toContain(base64);
      expect(text.toLowerCase()).not.toContain('authorization');
      expect(text).not.toContain('eco:');
    }
    const rows = await ctx.database.db.select().from(auditLog).orderBy(desc(auditLog.id)).limit(5);
    const check_ = rows.filter((row) => row.action === 'mcp.check');
    expect(check_.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain(TOKEN);
    expect(check_[0]?.details).toMatchObject({ host: 'mcp.atlassian.com' });
  });
});
