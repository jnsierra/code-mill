import { PROJECT_API_PREFIX } from '@code-mill/core';
import { schema } from '@code-mill/db';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { installAccessControl, requireProject } from './auth/access-control.js';
import {
  TEST_PASSWORD,
  createTestContext,
  type LoggedIn,
  type TestContext,
  type TestRole,
} from './testing.js';

/*
 * Cada tipo de persona contra cada grupo de rutas. Los grupos son los niveles de acceso que una
 * ruta puede declarar: sin sesión, cualquier sesión, superadmin (las tres, globales) y lector,
 * operador o admin dentro de un proyecto. Los roles de proyecto se prueban con rutas de prueba
 * registradas aquí, para comprobar el punto de control y no un recurso concreto.
 *
 * Los tres primeros son miembros del proyecto A con ese rol; `ajeno` es admin del proyecto B y
 * no es miembro del A; `superadmin` no es miembro de ninguno.
 */

type Caller = 'anónimo' | 'lector' | 'operador' | 'admin' | 'ajeno' | 'superadmin';
const CALLERS: Caller[] = ['anónimo', 'lector', 'operador', 'admin', 'ajeno', 'superadmin'];

const P = PROJECT_API_PREFIX;

let ctx: TestContext;
let targetId: string;
const sessions = new Map<Caller, LoggedIn>();

beforeAll(async () => {
  ctx = await createTestContext();
  for (const role of ['lector', 'operador', 'admin'] as const) {
    const echo = (request: Parameters<typeof requireProject>[0]) => ({
      project: requireProject(request),
    });
    ctx.app.get(`${P}/_prueba/${role}`, { config: { access: role } }, echo);
    // Ninguna ruta que modifica datos es de lector (lo vigila una prueba de abajo).
    if (role !== 'lector') {
      ctx.app.post(`${P}/_prueba/${role}`, { config: { access: role } }, echo);
    }
  }

  targetId = (await ctx.createUser('lector')).id;
  for (const role of ['lector', 'operador', 'admin', 'superadmin'] as const satisfies TestRole[]) {
    sessions.set(role, await ctx.loginAs(role));
  }
  sessions.set('ajeno', await ctx.loginAs('admin', { projectId: ctx.otherProjectId }));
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
    expected: { anónimo: 200, lector: 200, operador: 200, admin: 200, ajeno: 200, superadmin: 200 },
  },
  {
    group: 'cualquier sesión',
    method: 'GET',
    url: () => '/api/auth/session',
    expected: { anónimo: 401, lector: 200, operador: 200, admin: 200, ajeno: 200, superadmin: 200 },
  },
  {
    group: 'proyecto: lector',
    method: 'GET',
    url: () => `${ctx.projectApi}/_prueba/lector`,
    expected: { anónimo: 401, lector: 200, operador: 200, admin: 200, ajeno: 404, superadmin: 200 },
  },
  {
    group: 'proyecto: operador (lectura)',
    method: 'GET',
    url: () => `${ctx.projectApi}/_prueba/operador`,
    expected: { anónimo: 401, lector: 403, operador: 200, admin: 200, ajeno: 404, superadmin: 200 },
  },
  {
    group: 'proyecto: operador (escritura)',
    method: 'POST',
    url: () => `${ctx.projectApi}/_prueba/operador`,
    payload: () => ({}),
    expected: { anónimo: 401, lector: 403, operador: 200, admin: 200, ajeno: 404, superadmin: 200 },
  },
  {
    group: 'proyecto: admin',
    method: 'POST',
    url: () => `${ctx.projectApi}/_prueba/admin`,
    payload: () => ({}),
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 200, ajeno: 404, superadmin: 200 },
  },
  {
    group: 'superadmin: listar usuarios',
    method: 'GET',
    url: () => '/api/users',
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 403, ajeno: 403, superadmin: 200 },
  },
  {
    group: 'superadmin: crear usuario',
    method: 'POST',
    url: () => '/api/users',
    payload: () => ({
      email: `matriz-${(emailCounter += 1)}@example.com`,
      password: TEST_PASSWORD,
    }),
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 403, ajeno: 403, superadmin: 201 },
  },
  {
    group: 'superadmin: cambiar usuario',
    method: 'PATCH',
    url: () => `/api/users/${targetId}`,
    payload: () => ({ active: true }),
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 403, ajeno: 403, superadmin: 200 },
  },
  {
    group: 'superadmin: crear proyecto',
    method: 'POST',
    url: () => '/api/projects',
    payload: () => ({
      name: `matriz-${(emailCounter += 1)}`,
      repoUrl: 'https://example.com/matriz.git',
    }),
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 403, ajeno: 403, superadmin: 201 },
  },
  {
    group: 'superadmin: ajustes',
    method: 'GET',
    url: () => '/api/settings',
    expected: { anónimo: 401, lector: 403, operador: 403, admin: 403, ajeno: 403, superadmin: 200 },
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
      if (status === 404) expect(response.json()).toMatchObject({ code: 'not_found' });
    },
  );

  it('un 403 por rol no ejecuta la acción', async () => {
    const admin = sessions.get('admin');
    const superadmin = sessions.get('superadmin');
    const before = await superadmin?.request({ method: 'GET', url: '/api/users' });
    // Ser admin de un proyecto no da nada sobre los usuarios, que son globales.
    await admin?.request({
      method: 'POST',
      url: '/api/users',
      payload: { email: 'no-debe-existir@example.com', password: TEST_PASSWORD },
    });
    const after = await superadmin?.request({ method: 'GET', url: '/api/users' });

    expect(after?.body).toBe(before?.body);
    expect(after?.body).not.toContain('no-debe-existir@example.com');
  });
});

describe('acceso a un proyecto', () => {
  it('deja en la petición el proyecto y el rol efectivo de quien llama', async () => {
    const roleOf = async (caller: Caller) => {
      const response = await sessions
        .get(caller)
        ?.request({ method: 'GET', url: `${ctx.projectApi}/_prueba/lector` });
      if (!response) throw new Error(`sin sesión de ${caller}`);
      return response.json<{ project: { id: string; name: string; role: string } }>().project;
    };

    expect(await roleOf('lector')).toEqual({
      id: ctx.projectId,
      name: 'proyecto-de-pruebas',
      role: 'lector',
    });
    expect((await roleOf('operador')).role).toBe('operador');
    expect((await roleOf('admin')).role).toBe('admin');
    // Un superadmin no es miembro de nada y cuenta como admin en todos.
    expect((await roleOf('superadmin')).role).toBe('admin');
  });

  it('responde el mismo 404 con un proyecto ajeno, uno que no existe y un id mal formado', async () => {
    const ajeno = sessions.get('ajeno');
    const bodies = [];
    for (const projectId of [
      ctx.projectId, // existe, pero no es miembro
      '00000000-0000-4000-8000-000000000000', // no existe
      'no-es-un-uuid',
    ]) {
      const response = await ajeno?.request({
        method: 'GET',
        url: `/api/p/${projectId}/_prueba/lector`,
      });
      expect(response?.statusCode, projectId).toBe(404);
      bodies.push(response?.body);
    }
    // Nada en la respuesta distingue "no existe" de "existe y no es tuyo".
    expect(new Set(bodies).size).toBe(1);

    // Tampoco para un superadmin con un proyecto que no existe.
    const missing = await sessions.get('superadmin')?.request({
      method: 'GET',
      url: '/api/p/00000000-0000-4000-8000-000000000000/_prueba/lector',
    });
    expect(missing?.statusCode).toBe(404);
    expect(missing?.body).toBe(bodies[0]);
  });

  it('el rol es el del proyecto de la ruta, no el de otro', async () => {
    // Admin del proyecto B: en B puede; en A no es nadie.
    const ajeno = sessions.get('ajeno');
    const own = await ajeno?.request({
      method: 'POST',
      url: `${ctx.otherProjectApi}/_prueba/admin`,
      payload: {},
    });
    expect(own?.statusCode).toBe(200);

    // Y el admin de A no entra al B.
    const other = await sessions.get('admin')?.request({
      method: 'POST',
      url: `${ctx.otherProjectApi}/_prueba/admin`,
      payload: {},
    });
    expect(other?.statusCode).toBe(404);
  });

  it('una persona con rol distinto en cada proyecto tiene el de cada uno', async () => {
    const user = await ctx.createUser('lector');
    await ctx.database.db
      .insert(schema.projectMembers)
      .values({ projectId: ctx.otherProjectId, userId: user.id, role: 'admin' });
    const session = await ctx.login(user.email);

    const inA = await session.request({
      method: 'POST',
      url: `${ctx.projectApi}/_prueba/admin`,
      payload: {},
    });
    const inB = await session.request({
      method: 'POST',
      url: `${ctx.otherProjectApi}/_prueba/admin`,
      payload: {},
    });
    expect(inA.statusCode).toBe(403);
    expect(inB.statusCode).toBe(200);
  });

  it('en una ruta de proyecto, el CSRF se comprueba antes que la membresía', async () => {
    const response = await sessions.get('ajeno')?.request({
      method: 'POST',
      url: `${ctx.projectApi}/_prueba/admin`,
      payload: {},
      csrf: false,
    });
    expect(response?.statusCode).toBe(403);
    expect(response?.json()).toMatchObject({ code: 'csrf' });
  });
});

/** Rutas de `/api` que no son de un proyecto. Una ruta nueva fuera del prefijo tiene que entrar aquí a propósito. */
const GLOBAL_ROUTES = [
  'POST /api/auth/login',
  'GET /api/auth/session',
  'GET /api/auth/me',
  'POST /api/auth/logout',
  'GET /api/users',
  'POST /api/users',
  'PATCH /api/users/:id',
  'GET /api/projects',
  'GET /api/projects/:id',
  'POST /api/projects',
  'PATCH /api/projects/:id',
  'POST /api/projects/:id/slack-channels',
  'DELETE /api/projects/:id/slack-channels/:childId',
  'POST /api/projects/:id/slack-users',
  'DELETE /api/projects/:id/slack-users/:childId',
  'GET /api/runners',
  'POST /api/runners',
  'POST /api/runners/:id/token',
  'PATCH /api/runners/:id',
  'DELETE /api/runners/:id',
  'GET /api/settings',
  'PATCH /api/settings',
];

describe('punto único de control', () => {
  const realRules = () =>
    ctx.app.accessRules.filter((rule) => rule.method !== 'HEAD' && !rule.url.includes('_prueba'));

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

  it('fuera de /api/p/:projectId solo quedan las rutas globales conocidas y las del runner', () => {
    const outside = realRules()
      .filter((rule) => !rule.url.startsWith(`${P}/`) && rule.access !== 'runner')
      .map((rule) => `${rule.method} ${rule.url}`);
    expect(outside.sort()).toEqual([...GLOBAL_ROUTES].sort());

    // Y las del runner entran con su token, nunca con sesión, todas bajo /api/runner/.
    const runner = realRules().filter((rule) => rule.access === 'runner');
    expect(runner.length).toBeGreaterThan(5);
    expect(runner.every((rule) => rule.url.startsWith('/api/runner/'))).toBe(true);
  });

  it('toda ruta de proyecto responde 404 a quien no es miembro, sin ejecutar nada', async () => {
    const projectRules = realRules().filter((rule) => rule.url.startsWith(`${P}/`));
    expect(projectRules.length).toBeGreaterThan(40);
    const ajeno = sessions.get('ajeno');
    for (const rule of projectRules) {
      // Miembro (y admin) del proyecto B llamando al proyecto A.
      const url = rule.url.replace(':projectId', ctx.projectId).replace(/:[A-Za-z]+/g, targetId);
      const response = await ajeno?.request({
        method: rule.method,
        url,
        ...(rule.method === 'GET' || rule.method === 'DELETE' ? {} : { payload: {} }),
      });
      expect(response?.statusCode, `${rule.method} ${rule.url}`).toBe(404);
      expect(response?.json(), `${rule.method} ${rule.url}`).toEqual({
        error: 'No encontrado',
        code: 'not_found',
      });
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

  it('no deja declarar un rol de proyecto en una ruta global, ni al revés', async () => {
    const app = Fastify();
    await app.register(import('@fastify/cookie'));
    installAccessControl(app, ctx.database.db);
    const handler = () => ({ ok: true });

    // Datos de un proyecto fuera del prefijo: no arranca.
    for (const access of ['operador', 'admin'] as const) {
      expect(() => app.get(`/api/global-${access}`, { config: { access } }, handler)).toThrow(
        /ruta global/,
      );
    }
    // Una ruta de proyecto solo admite un rol de proyecto.
    for (const access of ['public', 'runner', 'superadmin'] as const) {
      expect(() => app.get(`${P}/cosa-${access}`, { config: { access } }, handler)).toThrow(
        /ruta de proyecto/,
      );
    }
    expect(() => app.get(`${P}/bien`, { config: { access: 'lector' } }, handler)).not.toThrow();
    expect(() => app.get('/api/bien', { config: { access: 'superadmin' } }, handler)).not.toThrow();
    await app.close();
  });
});
