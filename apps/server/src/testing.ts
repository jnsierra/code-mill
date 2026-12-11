import { CSRF_HEADER, sessionResponseSchema, type User, type UserRole } from '@code-mill/core';
import { schema } from '@code-mill/db';
import { createTestDatabase, type TestDatabase } from '@code-mill/db/testing';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp, type AppOptions } from './app.js';
import { LoginThrottle } from './auth/login-throttle.js';
import { hashPassword } from './auth/passwords.js';
import { SESSION_COOKIE, publicUserColumns } from './auth/sessions.js';

export const TEST_PASSWORD = 'clave-de-pruebas-123';

export interface LoggedIn {
  user: User;
  /** Valor de la cookie de sesión. */
  token: string;
  csrfToken: string;
  /** Petición con la cookie y, si hace falta, el token CSRF de esta sesión. */
  request(options: InjectOptions & { csrf?: boolean }): Promise<LightMyRequestResponse>;
}

export interface TestContext {
  app: FastifyInstance;
  database: TestDatabase;
  /**
   * Proyecto por defecto, creado en cada base de pruebas: lo que la API crea sin que la ruta
   * nombre un proyecto (hasta la M2) cae aquí. Es el que `resolveDefaultProject` elige mientras no se cree otro.
   */
  projectId: string;
  createUser(role: UserRole, overrides?: { email?: string; active?: boolean }): Promise<User>;
  login(email: string, password?: string): Promise<LoggedIn>;
  /** Crea un usuario con ese rol e inicia su sesión. */
  loginAs(role: UserRole): Promise<LoggedIn>;
  destroy(): Promise<void>;
}

let counter = 0;
// El hash es caro a propósito; todas las cuentas de prueba comparten contraseña y hash.
let sharedHash: Promise<string> | undefined;

/** Aplicación real sobre una base temporal recién migrada. */
export async function createTestContext(
  options: Partial<Omit<AppOptions, 'db'>> = {},
): Promise<TestContext> {
  const database = await createTestDatabase();
  const [defaultProject] = await database.db
    .insert(schema.projects)
    .values({ name: 'proyecto-de-pruebas', repoUrl: 'https://example.com/pruebas.git' })
    .returning({ id: schema.projects.id });
  if (!defaultProject) throw new Error('no se creó el proyecto de pruebas');
  const artifactsDir = await mkdtemp(join(tmpdir(), 'code-mill-artifacts-'));
  const app = await buildApp({
    db: database.db,
    secretsKey: randomBytes(32),
    artifactsDir,
    pingDatabase: () => database.ping(),
    // Sin límite práctico, para que las pruebas de otros temas no choquen con él.
    loginThrottle: new LoginThrottle({ maxPerEmail: 1000, maxPerAddress: 1000 }),
    ...options,
  });

  const context: TestContext = {
    app,
    database,
    projectId: defaultProject.id,
    async createUser(role, overrides = {}) {
      counter += 1;
      sharedHash ??= hashPassword(TEST_PASSWORD);
      const [user] = await database.db
        .insert(schema.users)
        .values({
          email: overrides.email ?? `${role}-${counter}@example.com`,
          name: `Prueba ${role}`,
          role,
          active: overrides.active ?? true,
          passwordHash: await sharedHash,
        })
        .returning(publicUserColumns);
      if (!user) throw new Error('no se creó el usuario de prueba');
      return user;
    },
    async login(email, password = TEST_PASSWORD) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email, password },
      });
      if (response.statusCode !== 200) {
        throw new Error(`login de prueba falló: ${response.statusCode} ${response.body}`);
      }
      const body = sessionResponseSchema.parse(response.json());
      const cookie = response.cookies.find((candidate) => candidate.name === SESSION_COOKIE);
      if (!cookie) throw new Error('el login no devolvió la cookie de sesión');
      const token = cookie.value;
      return {
        user: body.user,
        token,
        csrfToken: body.csrfToken,
        request: ({ csrf = true, ...inject }) =>
          app.inject({
            ...inject,
            cookies: { [SESSION_COOKIE]: token },
            headers: {
              ...(csrf ? { [CSRF_HEADER]: body.csrfToken } : {}),
              ...(inject.headers as Record<string, string> | undefined),
            },
          }),
      };
    },
    async loginAs(role) {
      const user = await context.createUser(role);
      return context.login(user.email);
    },
    async destroy() {
      await app.close();
      await database.destroy();
      await rm(artifactsDir, { recursive: true, force: true });
    },
  };
  return context;
}
