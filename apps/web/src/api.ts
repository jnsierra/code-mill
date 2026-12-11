import { CSRF_HEADER, apiErrorSchema, projectApiPath, type ApiErrorCode } from '@code-mill/core';
import type { z } from 'zod';

/** Respuesta de error de la API, con el texto que se le muestra a la persona. */
export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }

  /** La sesión venció, se cerró en otro lado o el usuario fue desactivado. */
  get sessionEnded(): boolean {
    return this.status === 401 && this.code === 'unauthenticated';
  }
}

let csrfToken: string | undefined;

/** Lo fija la sesión al iniciarse; va en cada petición que modifica datos. */
export function setCsrfToken(token: string | undefined): void {
  csrfToken = token;
}

/*
 * TEMPORAL (multi-proyecto, fase M2; lo sustituye la M5). La API de los datos de un proyecto vive
 * bajo `/api/p/:projectId/...`, pero las pantallas todavía piden `/api/agents`, `/api/runs`…:
 * aquí se les antepone el proyecto con el que trabaja el panel, que es uno solo y lo fija la
 * sesión (`session.ts`). La M5 trae el selector y las rutas `/p/:projectId/...` del panel.
 */
const PROJECT_RESOURCES = [
  'agents',
  'skills',
  'flows',
  'secrets',
  'runs',
  'flow-runs',
  'dashboard',
  'skill-improvements',
  'mcp',
  'members',
  'audit',
];

let currentProjectId: string | undefined;

/** Lo fija la sesión: el proyecto al que van las peticiones de datos de un proyecto. */
export function setCurrentProject(projectId: string | undefined): void {
  currentProjectId = projectId;
}

export function currentProject(): string | undefined {
  return currentProjectId;
}

/**
 * Ruta real de una ruta de la API escrita sin proyecto: `/api/agents/…` pasa a
 * `/api/p/<proyecto>/agents/…`. Las rutas globales (sesión, proyectos, usuarios, runners,
 * ajustes) quedan igual. Las direcciones que no pasan por `apiRequest` (un `src`, un `href`, el
 * flujo en vivo) se arman con esta función.
 */
export function apiPath(path: string): string {
  if (currentProjectId === undefined) return path;
  const match = /^\/api\/([a-z-]+)(?=[/?]|$)/.exec(path);
  if (!match || !PROJECT_RESOURCES.includes(match[1] ?? '')) return path;
  return `${projectApiPath(currentProjectId)}${path.slice('/api'.length)}`;
}

interface RequestOptions<T> {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  /** Cuerpo binario tal cual (por ejemplo un zip), en vez de `body`. */
  raw?: { data: Blob; contentType: string };
  /** Esquema de la respuesta. Sin él, la respuesta se descarta (por ejemplo un 204). */
  schema?: z.ZodType<T>;
}

/** Única puerta del panel hacia `/api`: misma cookie, token CSRF y formato de errores. */
export async function apiRequest<T = undefined>(
  path: string,
  options: RequestOptions<T> = {},
): Promise<T> {
  const method = options.method ?? 'GET';
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.raw !== undefined) headers['content-type'] = options.raw.contentType;
  if (method !== 'GET' && csrfToken !== undefined) headers[CSRF_HEADER] = csrfToken;

  let response: Response;
  try {
    response = await fetch(apiPath(path), {
      method,
      headers,
      credentials: 'same-origin',
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
      ...(options.raw === undefined ? {} : { body: options.raw.data }),
    });
  } catch {
    throw new ApiRequestError(0, undefined, 'No se pudo conectar con el servidor');
  }

  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new ApiRequestError(
      response.status,
      parsed.success ? parsed.data.code : undefined,
      parsed.success ? parsed.data.error : `El servidor respondió ${response.status}`,
    );
  }
  if (options.schema === undefined) return undefined as T;
  return options.schema.parse(await response.json());
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiRequestError ? error.message : 'Ocurrió un error inesperado';
}
