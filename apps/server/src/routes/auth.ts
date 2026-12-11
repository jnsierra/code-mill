import {
  loginRequestSchema,
  userSchema,
  type MeResponse,
  type SessionResponse,
  type User,
  type UserProject,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { recordAudit } from '../audit.js';
import { clearSessionCookie, cookieOptions, requireAuth } from '../auth/access-control.js';
import type { LoginThrottle } from '../auth/login-throttle.js';
import { burnPasswordCheck, verifyPassword } from '../auth/passwords.js';
import {
  SESSION_COOKIE,
  createSession,
  csrfTokenFor,
  deleteExpiredSessions,
  deleteSession,
  deleteSessionByToken,
  publicUserColumns,
} from '../auth/sessions.js';
import { HttpError } from '../http-error.js';

const { projectMembers, projects, users } = schema;

/**
 * Proyectos que una persona puede abrir, por nombre, con su rol en cada uno. Un superadmin los
 * tiene todos, como `admin`. Nadie más se entera de los proyectos de los que no es miembro.
 */
export async function listUserProjects(db: Db, user: User): Promise<UserProject[]> {
  if (user.isSuperadmin) {
    const rows = await db
      .select({ id: projects.id, name: projects.name, active: projects.active })
      .from(projects)
      .orderBy(asc(projects.name));
    return rows.map((row) => ({ ...row, role: 'admin' as const }));
  }
  return db
    .select({
      id: projects.id,
      name: projects.name,
      active: projects.active,
      role: projectMembers.role,
    })
    .from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(eq(projectMembers.userId, user.id))
    .orderBy(asc(projects.name));
}

export interface AuthRoutesOptions {
  db: Db;
  throttle: LoginThrottle;
  sessionTtlMs: number;
}

export function registerAuthRoutes(app: FastifyInstance, options: AuthRoutesOptions): void {
  const { db, throttle, sessionTtlMs } = options;

  app.post(
    '/api/auth/login',
    { config: { access: 'public' } },
    async (request: FastifyRequest, reply: FastifyReply): Promise<SessionResponse> => {
      const body = loginRequestSchema.parse(request.body);

      const retryAfter = throttle.retryAfterSeconds(body.email, request.ip);
      if (retryAfter > 0) {
        throw new HttpError(
          429,
          'too_many_attempts',
          'Demasiados intentos. Espera unos minutos y vuelve a probar.',
          { 'retry-after': String(retryAfter) },
        );
      }

      const [found] = await db
        .select({ ...publicUserColumns, passwordHash: users.passwordHash })
        .from(users)
        .where(sql`lower(${users.email}) = ${body.email.toLowerCase()}`)
        .limit(1);

      // Correo desconocido, usuario inactivo y contraseña errónea responden igual y tardan igual.
      let valid = false;
      if (found?.active === true) {
        valid = await verifyPassword(found.passwordHash, body.password);
      } else {
        await burnPasswordCheck(body.password);
      }
      if (!found || !valid) {
        throttle.recordFailure(body.email, request.ip);
        throw new HttpError(401, 'invalid_credentials', 'Correo o contraseña incorrectos');
      }
      throttle.recordSuccess(body.email);

      // Si el navegador traía una sesión anterior, no se deja huérfana.
      const previous = request.cookies[SESSION_COOKIE];
      if (previous !== undefined) await deleteSessionByToken(db, previous);
      await deleteExpiredSessions(db);

      const session = await createSession(db, found.id, sessionTtlMs);
      await recordAudit(db, {
        actorUserId: found.id,
        projectId: null,
        action: 'auth.login',
        entityType: 'user',
        entityId: found.id,
      });

      void reply.setCookie(SESSION_COOKIE, session.token, {
        ...cookieOptions(request),
        expires: session.expiresAt,
      });
      const user = userSchema.parse(found); // descarta password_hash
      return {
        user,
        projects: await listUserProjects(db, user),
        csrfToken: csrfTokenFor(session.token),
        expiresAt: session.expiresAt,
      };
    },
  );

  app.get(
    '/api/auth/session',
    { config: { access: 'lector' } },
    async (request): Promise<SessionResponse> => {
      const auth = requireAuth(request);
      return {
        user: auth.user,
        projects: await listUserProjects(db, auth.user),
        csrfToken: csrfTokenFor(auth.sessionToken),
        expiresAt: auth.expiresAt,
      };
    },
  );

  // Quién soy y qué proyectos tengo, sin nada de la sesión.
  app.get(
    '/api/auth/me',
    { config: { access: 'lector' } },
    async (request): Promise<MeResponse> => {
      const { user } = requireAuth(request);
      return {
        user,
        isSuperadmin: user.isSuperadmin,
        projects: await listUserProjects(db, user),
      };
    },
  );

  app.post('/api/auth/logout', { config: { access: 'lector' } }, async (request, reply) => {
    const auth = requireAuth(request);
    await deleteSession(db, auth.sessionId);
    await recordAudit(db, {
      actorUserId: auth.user.id,
      projectId: null,
      action: 'auth.logout',
      entityType: 'user',
      entityId: auth.user.id,
    });
    clearSessionCookie(request, reply);
    return reply.code(204).send();
  });
}
