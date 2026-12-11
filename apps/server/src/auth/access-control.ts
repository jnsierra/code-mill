import {
  CSRF_HEADER,
  PROJECT_API_PREFIX,
  roleAtLeast,
  type User,
  type UserRole,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../http-error.js';
import { findRunnerByToken, type AuthenticatedRunner } from './runner-tokens.js';
import { SESSION_COOKIE, csrfTokenMatches, findActiveSession } from './sessions.js';

/**
 * Quién puede llamar una ruta de `/api`.
 *
 * Rutas globales (fuera de `/api/p/:projectId`):
 * - `'public'`: cualquiera, sin sesión (solo iniciar sesión).
 * - `'runner'`: un runner habilitado, con su token en `Authorization: Bearer`. No usa sesión.
 * - `'lector'`: cualquier sesión vigente.
 * - `'superadmin'`: sesión de un superadmin.
 *
 * Rutas de un proyecto (bajo `/api/p/:projectId`): un rol (`'lector'`, `'operador'`, `'admin'`),
 * que es el mínimo **dentro de ese proyecto**. Un superadmin cuenta como `admin` en todos.
 *
 * `'operador'` y `'admin'` no valen en una ruta global, ni `'public'`, `'runner'` o
 * `'superadmin'` en una de proyecto: el servidor no arranca.
 */
export type Access = 'public' | 'runner' | 'superadmin' | UserRole;

const PROJECT_ACCESS = new Set<Access>(['lector', 'operador', 'admin']);
const GLOBAL_ACCESS = new Set<Access>(['public', 'runner', 'lector', 'superadmin']);

function isProjectRoute(url: string): boolean {
  return url === PROJECT_API_PREFIX || url.startsWith(`${PROJECT_API_PREFIX}/`);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AccessRule {
  method: string;
  url: string;
  access: Access;
}

export interface AuthContext {
  user: User;
  sessionId: string;
  /** Identificador de la cookie. No se registra ni se devuelve. */
  sessionToken: string;
  expiresAt: Date;
}

/** Proyecto de una ruta bajo `/api/p/:projectId`, ya comprobado contra la sesión. */
export interface ProjectContext {
  id: string;
  name: string;
  /** Rol efectivo de quien llama en este proyecto: el de su membresía, o `admin` si es superadmin. */
  role: UserRole;
}

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Obligatorio en toda ruta bajo `/api`; el servidor no arranca si falta. */
    access?: Access;
  }
  interface FastifyInstance {
    /** Acceso declarado por cada ruta de `/api`, tal como quedó registrada. */
    accessRules: AccessRule[];
  }
  interface FastifyRequest {
    /** Sesión de quien llama. `null` en rutas públicas, de runner y fuera de `/api`. */
    auth: AuthContext | null;
    /** Runner que llama. Solo en rutas con acceso `'runner'`. */
    runner: AuthenticatedRunner | null;
    /** Proyecto de la ruta. Solo bajo `/api/p/:projectId`. */
    project: ProjectContext | null;
  }
}

const { projectMembers, projects } = schema;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** La cookie lleva `Secure` salvo cuando el panel se abre en la propia máquina. */
export function cookieOptions(request: FastifyRequest) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: !LOCAL_HOSTS.has(request.hostname),
  };
}

export function clearSessionCookie(request: FastifyRequest, reply: FastifyReply): void {
  void reply.clearCookie(SESSION_COOKIE, cookieOptions(request));
}

/** Runner de la petición en una ruta con acceso `'runner'`. */
export function requireRunner(request: FastifyRequest): AuthenticatedRunner {
  if (!request.runner) throw new Error('requireRunner en una ruta que no es de runner');
  return request.runner;
}

/** Sesión de la petición en una ruta que exige rol. Falla si la ruta se declaró pública. */
export function requireAuth(request: FastifyRequest): AuthContext {
  if (!request.auth) throw new Error('requireAuth en una ruta sin sesión');
  return request.auth;
}

/**
 * Proyecto de la petición en una ruta bajo `/api/p/:projectId`. Toda consulta de la ruta se acota
 * con su `id` (ver `projects/scope.ts`); nunca se lee el proyecto de los parámetros a mano.
 */
export function requireProject(request: FastifyRequest): ProjectContext {
  if (!request.project) throw new Error('requireProject en una ruta que no es de proyecto');
  return request.project;
}

/**
 * Qué puede hacer una persona en un proyecto: su rol de miembro, o `admin` si es superadmin.
 * `null` para un id mal formado, un proyecto que no existe y uno del que no es miembro: los tres
 * son lo mismo para quien llama.
 *
 * Es la única consulta de membresía de la API. La usa el gancho de abajo para el proyecto de la
 * ruta, y una ruta que además lee **otro** proyecto nombrado en el cuerpo (el origen de un
 * clonado) la llama para ese: así no hay una segunda manera de decidir quién entra a un proyecto.
 */
export async function findProjectAccess(
  db: Pick<Db, 'select'>,
  user: Pick<User, 'id' | 'isSuperadmin'>,
  projectId: unknown,
): Promise<ProjectContext | null> {
  if (typeof projectId !== 'string' || !UUID.test(projectId)) return null;
  const [found] = await db
    .select({ id: projects.id, name: projects.name, role: projectMembers.role })
    .from(projects)
    .leftJoin(
      projectMembers,
      and(eq(projectMembers.projectId, projects.id), eq(projectMembers.userId, user.id)),
    )
    .where(eq(projects.id, projectId))
    .limit(1);
  const role = user.isSuperadmin ? 'admin' : found?.role;
  if (!found || role === undefined || role === null) return null;
  return { id: found.id, name: found.name, role };
}

/** El mismo 404 para un id mal formado, un proyecto que no existe y uno del que no se es miembro. */
function projectNotFound(): HttpError {
  return new HttpError(404, 'not_found', 'No encontrado');
}

function isApiPath(url: string): boolean {
  return url === '/api' || url.startsWith('/api/');
}

/**
 * Único punto de control de acceso de la API. Cada ruta declara `config: { access }` y este
 * gancho decide, antes de que corra el manejador:
 *
 * Las rutas de runner (`access: 'runner'`) solo comprueban el token del runner. Para el resto:
 *
 * 1. origen de la petición (CSRF) en todo método que modifica datos, incluido iniciar sesión;
 * 2. sesión vigente de un usuario activo (401 si no);
 * 3. token CSRF de la sesión en todo método que modifica datos (403 si falta o no coincide);
 * 4. en una ruta global, que sea superadmin si la ruta lo exige (403 si no);
 * 5. en una ruta de proyecto, membresía (404 si no la hay: no se revela que el proyecto existe)
 *    y rol mínimo dentro del proyecto (403 si no alcanza).
 *
 * Hay que llamarlo antes de registrar rutas.
 */
export function installAccessControl(app: FastifyInstance, db: Db): void {
  app.decorateRequest('auth', null);
  app.decorateRequest('runner', null);
  app.decorateRequest('project', null);

  app.decorate('accessRules', []);

  app.addHook('onRoute', (route) => {
    if (!isApiPath(route.url)) return;
    const access = route.config?.access;
    if (access === undefined) {
      throw new Error(`La ruta ${String(route.method)} ${route.url} no declara config.access`);
    }
    const allowed = isProjectRoute(route.url) ? PROJECT_ACCESS : GLOBAL_ACCESS;
    if (!allowed.has(access)) {
      throw new Error(
        `La ruta ${String(route.method)} ${route.url} declara el acceso '${access}', que no vale ` +
          (isProjectRoute(route.url)
            ? 'en una ruta de proyecto (lector, operador o admin)'
            : `en una ruta global (public, runner, lector o superadmin); los datos de un proyecto van bajo ${PROJECT_API_PREFIX}`),
      );
    }
    for (const method of [route.method].flat()) {
      app.accessRules.push({ method, url: route.url, access });
    }
  });

  app.addHook('onRequest', async (request, reply) => {
    const access = request.routeOptions.config.access;
    if (access === undefined) return; // fuera de /api: /health y archivos del panel

    if (access === 'runner') {
      // Los runners no tienen cookie ni navegador: solo cuenta su token.
      const header = request.headers.authorization ?? '';
      const bearer = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
      const runner = bearer === '' ? null : await findRunnerByToken(db, bearer);
      if (!runner)
        throw new HttpError(401, 'unauthenticated', 'Token de runner inválido o revocado');
      request.runner = runner;
      return;
    }

    const mutates = !SAFE_METHODS.has(request.method);
    if (mutates) assertSameOrigin(request);
    if (access === 'public') return;

    const token = request.cookies[SESSION_COOKIE];
    const session = token === undefined ? null : await findActiveSession(db, token);
    if (token === undefined || session === null) {
      if (token !== undefined) clearSessionCookie(request, reply);
      throw new HttpError(401, 'unauthenticated', 'Inicia sesión para continuar');
    }

    if (mutates && !csrfTokenMatches(token, request.headers[CSRF_HEADER])) {
      throw new HttpError(403, 'csrf', 'Falta el token CSRF o no es válido');
    }

    request.auth = {
      user: session.user,
      sessionId: session.id,
      sessionToken: token,
      expiresAt: session.expiresAt,
    };

    if (access === 'superadmin') {
      if (!session.user.isSuperadmin) {
        throw new HttpError(403, 'forbidden', 'Solo un superadmin puede hacer esto');
      }
      return;
    }
    if (!isProjectRoute(request.routeOptions.url ?? '')) return; // global, cualquier sesión

    const { projectId } = request.params as { projectId?: string };
    const project = await findProjectAccess(db, session.user, projectId);
    if (!project) throw projectNotFound();
    if (!roleAtLeast(project.role, access)) {
      throw new HttpError(403, 'forbidden', 'Tu rol en este proyecto no permite esta acción');
    }
    request.project = project;
  });
}

/** Un navegador siempre envía `Origin` en peticiones que modifican datos; si viene, debe ser el nuestro. */
function assertSameOrigin(request: FastifyRequest): void {
  const origin = request.headers.origin;
  if (origin === undefined) return;
  let originHost: string | undefined;
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = undefined;
  }
  if (originHost === undefined || originHost !== request.host) {
    throw new HttpError(403, 'csrf', 'Petición de otro origen');
  }
}
