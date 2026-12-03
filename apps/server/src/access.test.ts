import type { UserRole } from '@code-mill/core';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installAccessControl } from './auth/access-control.js';
import { TEST_PASSWORD, createTestContext, type LoggedIn, type TestContext } from './testing.js';

/*
 * Cada rol contra cada grupo de rutas. Los grupos son los niveles de acceso que una ruta puede
 * declarar: sin sesión, cualquier sesión (lector), operador y admin. La API todavía no tiene
 * rutas de nivel operador (llegan con las ejecuciones), así que aquí se registran dos de prueba
 * para comprobar ese nivel en el punto de control.
 */

type Caller = UserRole | 'anónimo';
const CALLERS: Caller[] = ['anónimo', 'lector', 'operador', 'admin'];

let ctx: TestContext;
let targetId: string;
const sessions = new Map<Caller, LoggedIn>();

beforeAll(async () => {
  ctx = await createTestContext();
  ctx.app.get('/api/_prueba/operador', { config: { access: 'operador' } }, () => ({ ok: true }));
  ctx.app.post('/api/_prueba/operador', { config: { access: 'operador' } }, () => ({ ok: true }));

  targetId = (await ctx.createUser('lector')).id;
  for (const role of ['lector', 'operador', 'admin'] as const) {
    sessions.set(role, await ctx.loginAs(role));
  }
});

afterAll(async () => {
  await ctx.destroy();
});

interface RouteCase {
  group: string;
  method: 'GET' | 'POST' | 'PATCH';
  url: () => string;
  payload?: () => Record<string, unknown>;
  expected: Record<Caller, number>;
}

let emailCounter = 0;
const ROUTES: RouteCase[] = [
  {
    group: 'público',
    method: 'GET',
    url: () => '/health',
    expected: { anónimo: 200, lector: 200, operador: 200, admin: 200 },
  },
  {
    group: 'cualquier sesión',
    method: 'GET',
    url: () => '/api/auth/session',
    expected: { anónimo: 401, lector: 200, operador: 200, admin: 200 },
  },
  {
    group: 'operador (lectura)',
    method: 'GET',
    url: () => '/api/_prueba/operador',
    expected: { anónimo: 401, lector: 403, operador: 200, admin: 200 },
  },
  {
    group: 'operador (escritura)',
    method: 'POST',
    url: () => '/api/_prueba/operador',
    payload: () => ({}),
    expected: { anónimo: 401, lector: 403, operador: 200, admin: 200 },
  },
  {
    group: 'administración: listar usuarios',
    method: 'GET',
    url: () => '/api/users',
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 200 },
  },
  {
    group: 'administración: crear usuario',
    method: 'POST',
    url: () => '/api/users',
    payload: () => ({
      email: `matriz-${(emailCounter += 1)}@example.com`,
      password: TEST_PASSWORD,
      role: 'lector',
    }),
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 201 },
  },
  {
    group: 'administración: cambiar usuario',
    method: 'PATCH',
    url: () => `/api/users/${targetId}`,
    payload: () => ({ role: 'operador' }),
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 200 },
  },
];

describe('roles contra grupos de rutas', () => {
  const cases = ROUTES.flatMap((route) =>
    CALLERS.map((caller) => ({ route, caller, status: route.expected[caller] })),
  );

  it.each(cases)(
    '$route.group · $route.method · $caller → $status',
    async ({ route, caller, status }) => {
      const options = {
        method: route.method,
        url: route.url(),
        ...(route.payload ? { payload: route.payload() } : {}),
      };
      const session = sessions.get(caller);
      const response = session ? await session.request(options) : await ctx.app.inject(options);

      expect(response.statusCode).toBe(status);
      if (status === 403) expect(response.json()).toMatchObject({ code: 'forbidden' });
      if (status === 401) expect(response.json()).toMatchObject({ code: 'unauthenticated' });
    },
  );

  it('un 403 por rol no ejecuta la acción', async () => {
    const lector = sessions.get('lector');
    const before = await sessions.get('admin')?.request({ method: 'GET', url: '/api/users' });
    await lector?.request({
      method: 'POST',
      url: '/api/users',
      payload: { email: 'no-debe-existir@example.com', password: TEST_PASSWORD, role: 'admin' },
    });
    const after = await sessions.get('admin')?.request({ method: 'GET', url: '/api/users' });

    expect(after?.body).toBe(before?.body);
    expect(after?.body).not.toContain('no-debe-existir@example.com');
  });
});

describe('punto único de control', () => {
  it('todo /api exige sesión salvo iniciar sesión', async () => {
    const rules = ctx.app.accessRules.filter((rule) => rule.method !== 'HEAD');
    expect(rules.filter((rule) => rule.access === 'public')).toEqual([
      { method: 'POST', url: '/api/auth/login', access: 'public' },
    ]);

    // Todas las rutas registradas, las de esta fase y las que vengan, responden 401 sin sesión.
    const protectedRules = rules.filter((rule) => rule.access !== 'public');
    expect(protectedRules.length).toBeGreaterThan(5);
    for (const rule of protectedRules) {
      const url = rule.url.replace(/:[A-Za-z]+/g, targetId);
      const response = await ctx.app.inject({
        method: rule.method as 'GET',
        url,
        ...(rule.method === 'GET' || rule.method === 'DELETE' ? {} : { payload: {} }),
      });
      expect(response.statusCode, `${rule.method} ${rule.url}`).toBe(401);
    }
  });

  it('ninguna ruta que modifica datos queda al alcance de un lector', () => {
    const writable = ctx.app.accessRules.filter(
      (rule) =>
        !['GET', 'HEAD'].includes(rule.method) &&
        rule.access === 'lector' &&
        rule.url !== '/api/auth/logout',
    );
    expect(writable).toEqual([]);
  });

  it('una ruta desconocida bajo /api responde 404 en JSON', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/no-existe' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'not_found' });
  });

  it('no deja registrar una ruta de /api sin declarar su acceso', async () => {
    const app = Fastify();
    await app.register(import('@fastify/cookie'));
    installAccessControl(app, ctx.database.db);

    expect(() => app.get('/api/olvidada', () => ({ ok: true }))).toThrow(/config\.access/);
    expect(() => app.get('/fuera-de-api', () => ({ ok: true }))).not.toThrow();
    await app.close();
  });
});
