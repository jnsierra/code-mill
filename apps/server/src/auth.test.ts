import { meResponseSchema, sessionResponseSchema } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LoginThrottle } from './auth/login-throttle.js';
import { hashPassword } from './auth/passwords.js';
import { SESSION_COOKIE, hashSessionToken } from './auth/sessions.js';
import { TEST_PASSWORD, createTestContext, type TestContext } from './testing.js';

const { auditLog, projectMembers, sessions, users } = schema;

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});

afterAll(async () => {
  await ctx.destroy();
});

function login(email: string, password: string, headers: Record<string, string> = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
    headers,
  });
}

describe('iniciar sesión', () => {
  it('entrega una cookie HttpOnly, SameSite=Lax y con vencimiento', async () => {
    const user = await ctx.createUser('lector');
    const response = await login(user.email, TEST_PASSWORD);

    expect(response.statusCode).toBe(200);
    const body = sessionResponseSchema.parse(response.json());
    expect(body.user.id).toBe(user.id);

    const cookie = response.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });
    expect(cookie?.expires?.getTime()).toBeGreaterThan(Date.now());
    // En localhost no lleva Secure: el navegador no la enviaría por http.
    expect(cookie?.secure).toBeUndefined();
  });

  it('marca la cookie como Secure cuando el panel no está en localhost', async () => {
    const user = await ctx.createUser('lector');
    const response = await login(user.email, TEST_PASSWORD, { host: 'panel.example.com' });

    const cookie = response.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
    expect(cookie?.secure).toBe(true);
  });

  it('acepta el correo con otras mayúsculas', async () => {
    const user = await ctx.createUser('lector', { email: 'Mayus@Example.com' });
    const response = await login('mayus@example.COM', TEST_PASSWORD);

    expect(response.statusCode).toBe(200);
    expect(sessionResponseSchema.parse(response.json()).user.id).toBe(user.id);
  });

  it('guarda el hash del identificador de la cookie, nunca el identificador', async () => {
    const session = await ctx.loginAs('lector');
    const rows = await ctx.database.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, session.user.id));

    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(hashSessionToken(session.token));
    expect(JSON.stringify(rows)).not.toContain(session.token);
  });

  it('no revela si el correo existe: mismo estado y mismo cuerpo', async () => {
    const active = await ctx.createUser('lector');
    const inactive = await ctx.createUser('lector', { active: false });

    const wrongPassword = await login(active.email, 'contraseña-equivocada');
    const unknownEmail = await login('nadie@example.com', TEST_PASSWORD);
    const inactiveUser = await login(inactive.email, TEST_PASSWORD);

    for (const response of [wrongPassword, unknownEmail, inactiveUser]) {
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({
        error: 'Correo o contraseña incorrectos',
        code: 'invalid_credentials',
      });
      expect(response.cookies).toHaveLength(0);
    }
  });

  it('rechaza un cuerpo incompleto con 400', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'a@example.com' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
  });

  it('las respuestas no incluyen password_hash ni token_hash', async () => {
    const user = await ctx.createUser('admin');
    const response = await login(user.email, TEST_PASSWORD);
    const session = await ctx.login(user.email);
    const current = await session.request({ method: 'GET', url: '/api/auth/session' });

    for (const body of [response.body, current.body]) {
      expect(body).not.toMatch(/password|hash|argon2/i);
      expect(body).not.toContain(session.token);
    }
  });

  it('registra el inicio y el cierre de sesión en auditoría, sin el identificador', async () => {
    const session = await ctx.loginAs('operador');
    await session.request({ method: 'POST', url: '/api/auth/logout' });

    const entries = await ctx.database.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.actorUserId, session.user.id));
    expect(entries.map((entry) => entry.action)).toEqual(['auth.login', 'auth.logout']);
    expect(JSON.stringify(entries)).not.toContain(session.token);
  });
});

describe('límite de intentos', () => {
  it('bloquea con 429 tras varios fallos, exista o no el correo, y aunque luego acierte', async () => {
    const limited = await createTestContext({
      loginThrottle: new LoginThrottle({ maxPerEmail: 3, maxPerAddress: 1000 }),
    });
    try {
      const user = await limited.createUser('lector');
      for (const email of [user.email, 'fantasma@example.com']) {
        const attempt = (password: string) =>
          limited.app.inject({
            method: 'POST',
            url: '/api/auth/login',
            payload: { email, password },
          });
        for (let i = 0; i < 3; i += 1) {
          expect((await attempt('mala-contraseña')).statusCode).toBe(401);
        }
        const blocked = await attempt(TEST_PASSWORD);
        expect(blocked.statusCode).toBe(429);
        expect(blocked.json()).toMatchObject({ code: 'too_many_attempts' });
        expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      }
    } finally {
      await limited.destroy();
    }
  });

  it('también limita por dirección de origen', async () => {
    const limited = await createTestContext({
      loginThrottle: new LoginThrottle({ maxPerEmail: 1000, maxPerAddress: 2 }),
    });
    try {
      const attempt = (email: string) =>
        limited.app.inject({
          method: 'POST',
          url: '/api/auth/login',
          payload: { email, password: 'mala-contraseña' },
        });
      expect((await attempt('uno@example.com')).statusCode).toBe(401);
      expect((await attempt('dos@example.com')).statusCode).toBe(401);
      expect((await attempt('tres@example.com')).statusCode).toBe(429);
    } finally {
      await limited.destroy();
    }
  });
});

describe('sesión', () => {
  it('GET /api/auth/session devuelve el usuario y el token CSRF', async () => {
    const session = await ctx.loginAs('operador');
    const response = await session.request({ method: 'GET', url: '/api/auth/session' });

    expect(response.statusCode).toBe(200);
    const body = sessionResponseSchema.parse(response.json());
    expect(body.user).toMatchObject({ id: session.user.id, isSuperadmin: false });
    // Con sus proyectos y su rol en cada uno: aquí, solo el A.
    expect(body.projects).toEqual([
      { id: ctx.projectId, name: 'proyecto-de-pruebas', active: true, role: 'operador' },
    ]);
    expect(body.csrfToken).toBe(session.csrfToken);
  });

  it('GET /api/auth/me dice quién soy, mis proyectos con mi rol y si soy superadmin', async () => {
    // Miembro de los dos proyectos, con un rol distinto en cada uno.
    const user = await ctx.createUser('lector');
    await ctx.database.db
      .insert(projectMembers)
      .values({ projectId: ctx.otherProjectId, userId: user.id, role: 'admin' });
    const session = await ctx.login(user.email);

    const response = await session.request({ method: 'GET', url: '/api/auth/me' });
    expect(response.statusCode).toBe(200);
    const me = meResponseSchema.parse(response.json());
    expect(me.user.id).toBe(user.id);
    expect(me.isSuperadmin).toBe(false);
    expect(me.projects).toEqual([
      { id: ctx.otherProjectId, name: 'otro-proyecto-de-pruebas', active: true, role: 'admin' },
      { id: ctx.projectId, name: 'proyecto-de-pruebas', active: true, role: 'lector' },
    ]);
    // Ni el token CSRF ni nada de la sesión.
    expect(Object.keys(response.json<object>()).sort()).toEqual([
      'isSuperadmin',
      'projects',
      'user',
    ]);
    expect(response.body).not.toMatch(/password|hash|argon2|csrf/i);
  });

  it('GET /api/auth/me: quien no tiene proyectos no ve ninguno, y un superadmin los ve todos como admin', async () => {
    const [orphan] = await ctx.database.db
      .insert(users)
      .values({
        email: 'sin-proyectos@example.com',
        passwordHash: await hashPassword(TEST_PASSWORD),
      })
      .returning();
    const nobody = await ctx.login(orphan?.email ?? '');
    const none = meResponseSchema.parse(
      (await nobody.request({ method: 'GET', url: '/api/auth/me' })).json(),
    );
    expect(none).toMatchObject({ isSuperadmin: false, projects: [] });

    const root = await ctx.loginAs('superadmin');
    const all = meResponseSchema.parse(
      (await root.request({ method: 'GET', url: '/api/auth/me' })).json(),
    );
    expect(all.isSuperadmin).toBe(true);
    expect(all.projects.map((project) => [project.name, project.role])).toEqual([
      ['otro-proyecto-de-pruebas', 'admin'],
      ['proyecto-de-pruebas', 'admin'],
    ]);
  });

  it('GET /api/auth/me exige sesión', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/api/auth/me' })).statusCode).toBe(401);
  });

  it('sin cookie o con una cookie inventada responde 401', async () => {
    const none = await ctx.app.inject({ method: 'GET', url: '/api/auth/session' });
    const forged = await ctx.app.inject({
      method: 'GET',
      url: '/api/auth/session',
      cookies: { [SESSION_COOKIE]: 'no-es-una-sesion' },
    });

    expect(none.statusCode).toBe(401);
    expect(forged.statusCode).toBe(401);
    expect(forged.json()).toMatchObject({ code: 'unauthenticated' });
  });

  it('una sesión vencida responde 401 y borra la cookie', async () => {
    const session = await ctx.loginAs('superadmin');
    await ctx.database.db
      .update(sessions)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(sessions.tokenHash, hashSessionToken(session.token)));

    const read = await session.request({ method: 'GET', url: '/api/users' });
    const write = await session.request({
      method: 'POST',
      url: '/api/users',
      payload: { email: 'x@example.com', password: TEST_PASSWORD },
    });

    expect(read.statusCode).toBe(401);
    expect(read.json()).toMatchObject({ code: 'unauthenticated' });
    expect(write.statusCode).toBe(401);
    const cleared = read.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
    expect(cleared?.value).toBe('');
  });

  it('la sesión dura lo configurado', async () => {
    const short = await createTestContext({ sessionTtlMs: 60_000 });
    try {
      const session = await short.loginAs('lector');
      const [row] = await short.database.db
        .select()
        .from(sessions)
        .where(eq(sessions.userId, session.user.id));
      const remaining = (row?.expiresAt.getTime() ?? 0) - Date.now();
      expect(remaining).toBeGreaterThan(50_000);
      expect(remaining).toBeLessThanOrEqual(60_000);
    } finally {
      await short.destroy();
    }
  });

  it('cerrar sesión la invalida en la base: la misma cookie deja de servir', async () => {
    const session = await ctx.loginAs('lector');
    const logout = await session.request({ method: 'POST', url: '/api/auth/logout' });
    expect(logout.statusCode).toBe(204);

    const rows = await ctx.database.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, session.user.id));
    expect(rows).toHaveLength(0);

    const after = await session.request({ method: 'GET', url: '/api/auth/session' });
    expect(after.statusCode).toBe(401);
  });

  it('un usuario desactivado directamente en la base pierde el acceso', async () => {
    const session = await ctx.loginAs('operador');
    await ctx.database.db.update(users).set({ active: false }).where(eq(users.id, session.user.id));

    const response = await session.request({ method: 'GET', url: '/api/auth/session' });
    expect(response.statusCode).toBe(401);
  });
});

describe('CSRF', () => {
  const newUser = () => ({
    email: `csrf-${Math.random().toString(36).slice(2)}@example.com`,
    password: TEST_PASSWORD,
  });

  it('una petición que modifica datos sin token responde 403', async () => {
    const admin = await ctx.loginAs('superadmin');
    const response = await admin.request({
      method: 'POST',
      url: '/api/users',
      payload: newUser(),
      csrf: false,
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ code: 'csrf' });
  });

  it('un token equivocado o el de otra sesión responde 403', async () => {
    const admin = await ctx.loginAs('superadmin');
    const other = await ctx.loginAs('superadmin');

    for (const token of ['inventado', other.csrfToken]) {
      const response = await admin.request({
        method: 'POST',
        url: '/api/users',
        payload: newUser(),
        csrf: false,
        headers: { 'x-csrf-token': token },
      });
      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({ code: 'csrf' });
    }
  });

  it('cubre todas las rutas que modifican datos', async () => {
    const admin = await ctx.loginAs('superadmin');
    const target = await ctx.createUser('lector');
    const mutations = [
      { method: 'POST', url: '/api/users', payload: newUser() },
      { method: 'PATCH', url: `/api/users/${target.id}`, payload: { isSuperadmin: true } },
      { method: 'POST', url: '/api/auth/logout' },
    ] as const;

    for (const mutation of mutations) {
      const response = await admin.request({ ...mutation, csrf: false });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
    // Nada cambió y la sesión sigue viva.
    const [unchanged] = await ctx.database.db.select().from(users).where(eq(users.id, target.id));
    expect(unchanged?.isSuperadmin).toBe(false);
    expect((await admin.request({ method: 'GET', url: '/api/auth/session' })).statusCode).toBe(200);
  });

  it('con el token correcto la petición pasa', async () => {
    const admin = await ctx.loginAs('superadmin');
    const response = await admin.request({ method: 'POST', url: '/api/users', payload: newUser() });

    expect(response.statusCode).toBe(201);
  });

  it('rechaza peticiones de otro origen, también al iniciar sesión', async () => {
    const admin = await ctx.loginAs('superadmin');
    const crossSite = { origin: 'https://sitio-malicioso.example', host: 'localhost:3100' };

    const mutation = await admin.request({
      method: 'POST',
      url: '/api/users',
      payload: newUser(),
      headers: crossSite,
    });
    const loginAttempt = await login(admin.user.email, TEST_PASSWORD, crossSite);

    expect(mutation.statusCode).toBe(403);
    expect(loginAttempt.statusCode).toBe(403);
    expect(loginAttempt.json()).toMatchObject({ code: 'csrf' });
    expect(loginAttempt.cookies).toHaveLength(0);
  });

  it('acepta el mismo origen', async () => {
    const user = await ctx.createUser('lector');
    const response = await login(user.email, TEST_PASSWORD, {
      origin: 'http://localhost:3100',
      host: 'localhost:3100',
    });

    expect(response.statusCode).toBe(200);
  });

  it('las lecturas no necesitan token', async () => {
    const admin = await ctx.loginAs('superadmin');
    const response = await admin.request({ method: 'GET', url: '/api/users', csrf: false });

    expect(response.statusCode).toBe(200);
  });
});
