import {
  CSRF_HEADER,
  projectApiPath,
  type ProjectRepo,
  sessionResponseSchema,
  type User,
  type UserRole,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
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

/**
 * Con qué permisos nace un usuario de prueba: un rol **dentro de un proyecto** (`lector`,
 * `operador`, `admin`) o `superadmin`, que es global y no es miembro de ninguno.
 */
export type TestRole = UserRole | 'superadmin';

export interface TestUserOptions {
  email?: string;
  active?: boolean;
  /** Proyecto del que será miembro. Por defecto, el proyecto A (`projectId`). No vale con `superadmin`. */
  projectId?: string;
}

export interface TestContext {
  app: FastifyInstance;
  database: TestDatabase;
  /** Proyecto A: del que son miembros los usuarios de prueba si no se dice otro. */
  projectId: string;
  /** Raíz de la API del proyecto A: `/api/p/<projectId>`. */
  projectApi: string;
  /** Proyecto B: existe en toda base de pruebas para comprobar que nada se cruza. */
  otherProjectId: string;
  /** Raíz de la API del proyecto B. */
  otherProjectApi: string;
  /** Raíz de la API de cualquier proyecto (por ejemplo, uno que la prueba acaba de crear). */
  apiOf(projectId: string): string;
  createUser(role: TestRole, overrides?: TestUserOptions): Promise<User>;
  login(email: string, password?: string): Promise<LoggedIn>;
  /**
   * Crea un usuario e inicia su sesión. Con un rol, es miembro con ese rol del proyecto A (o del
   * que diga `projectId`) y de ningún otro; con `superadmin`, entra a todos.
   */
  loginAs(role: TestRole, options?: { projectId?: string }): Promise<LoggedIn>;
  /** Id del repo principal de un proyecto, para llamar a `/api/projects/:id/repos/:repoId`. */
  defaultRepoId(projectId: string): Promise<string>;
  /** Cambia en la base, sin pasar por la API, datos del repo principal: para preparar una prueba. */
  setDefaultRepo(
    projectId: string,
    values: Partial<Pick<ProjectRepo, 'repoUrl' | 'defaultBranch' | 'gitAccount'>>,
  ): Promise<void>;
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
  const [defaultProject, otherProject] = await database.db
    .insert(schema.projects)
    .values([{ name: 'proyecto-de-pruebas' }, { name: 'otro-proyecto-de-pruebas' }])
    .returning({ id: schema.projects.id });
  if (!defaultProject || !otherProject) throw new Error('no se crearon los proyectos de pruebas');
  // Cada proyecto nace con su repo principal, como por la API.
  await database.db.insert(schema.projectRepos).values([
    {
      projectId: defaultProject.id,
      name: 'principal',
      repoUrl: 'https://example.com/pruebas.git',
      isDefault: true,
    },
    {
      projectId: otherProject.id,
      name: 'principal',
      repoUrl: 'https://example.com/otro.git',
      isDefault: true,
    },
  ]);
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
    projectApi: projectApiPath(defaultProject.id),
    otherProjectId: otherProject.id,
    otherProjectApi: projectApiPath(otherProject.id),
    apiOf: projectApiPath,
    async defaultRepoId(projectId) {
      const [repo] = await database.db
        .select({ id: schema.projectRepos.id })
        .from(schema.projectRepos)
        .where(and(eq(schema.projectRepos.projectId, projectId), schema.projectRepos.isDefault));
      if (!repo) throw new Error('el proyecto no tiene repo principal');
      return repo.id;
    },
    async setDefaultRepo(projectId, values) {
      await database.db
        .update(schema.projectRepos)
        .set(values)
        .where(and(eq(schema.projectRepos.projectId, projectId), schema.projectRepos.isDefault));
    },
    async createUser(role, overrides = {}) {
      counter += 1;
      sharedHash ??= hashPassword(TEST_PASSWORD);
      const [user] = await database.db
        .insert(schema.users)
        .values({
          email: overrides.email ?? `${role}-${counter}@example.com`,
          name: `Prueba ${role}`,
          isSuperadmin: role === 'superadmin',
          active: overrides.active ?? true,
          passwordHash: await sharedHash,
        })
        .returning(publicUserColumns);
      if (!user) throw new Error('no se creó el usuario de prueba');
      if (role !== 'superadmin') {
        await database.db.insert(schema.projectMembers).values({
          projectId: overrides.projectId ?? defaultProject.id,
          userId: user.id,
          role,
        });
      }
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
    async loginAs(role, options = {}) {
      const user = await context.createUser(role, options);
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
