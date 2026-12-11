import type { ApiErrorCode } from '@code-mill/core';

/** Error que la API devuelve tal cual: estado HTTP, código estable y texto para la persona. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * Guardar algo igual a su versión vigente: no crea versión. Lo lanzan los tres caminos por los
 * que nace una versión (`saveSkill`, `addAgentVersion`, `saveFlow`), y quien guarda varias cosas
 * a la vez (el clonado entre proyectos) lo distingue de un fallo por su clase, no por el texto.
 */
export class NoChangesError extends HttpError {
  constructor() {
    super(409, 'conflict', 'No hay cambios respecto a la versión vigente');
  }
}
