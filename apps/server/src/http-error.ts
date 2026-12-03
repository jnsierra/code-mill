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
