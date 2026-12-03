import { CSRF_HEADER, roleAtLeast, type User, type UserRole } from '@code-mill/core';
import type { Db } from '@code-mill/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../http-error.js';
import { findRunnerByToken, type AuthenticatedRunner } from './runner-tokens.js';
import { SESSION_COOKIE, csrfTokenMatches, findActiveSession } from './sessions.js';

/**
 * Quién puede llamar una ruta de `/api`:
 * - `'public'`: cualquiera, sin sesión (solo iniciar sesión).
 * - `'runner'`: un runner habilitado, con su token en `Authorization: Bearer`. No usa sesión.
 * - un rol: sesión vigente con ese rol o uno superior. `'lector'` equivale a "cualquier sesión".
 */
export type Access = 'public' | 'runner' | UserRole;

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
  }
}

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
 * 4. rol mínimo (403 si no alcanza).
 *
 * Hay que llamarlo antes de registrar rutas.
 */
export function installAccessControl(app: FastifyInstance, db: Db): void {
  app.decorateRequest('auth', null);
  app.decorateRequest('runner', null);

  app.decorate('accessRules', []);

  app.addHook('onRoute', (route) => {
    if (!isApiPath(route.url)) return;
    const access = route.config?.access;
    if (access === undefined) {
      throw new Error(`La ruta ${String(route.method)} ${route.url} no declara config.access`);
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

    if (!roleAtLeast(session.user.role, access)) {
      throw new HttpError(403, 'forbidden', 'Tu rol no permite esta acción');
    }

    request.auth = {
      user: session.user,
      sessionId: session.id,
      sessionToken: token,
      expiresAt: session.expiresAt,
    };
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
