import {
  ATLASSIAN_MCP_HOST,
  isAtlassianMcpUrl,
  mcpCheckRequestSchema,
  mcpCheckResponseSchema,
  MCP_LIMITS,
  PROJECT_API_PREFIX,
  type McpCheckResponse,
} from '@code-mill/core';
import type { Db } from '@code-mill/db';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { checkAtlassianMcp } from '../mcp/check.js';
import { readProjectSecretValue } from '../secrets/store.js';

/** Un valor de encabezado HTTP: sin saltos de línea ni NUL, y con el mismo tope que el runner. */
const HEADER_VALUE = /^[^\r\n\0]*$/;
const HEADER_VALUE_MAX = 8192 + MCP_LIMITS.maxPrefixLength;

/**
 * Prueba de conexión de un servidor MCP de Atlassian. El valor de los secretos se lee aquí, en el
 * servidor, solo si son del proyecto de la ruta, y solo viaja a `mcp.atlassian.com`; la respuesta nunca lo lleva (ni el encabezado
 * armado): solo el estado, el nombre del servidor y los nombres de sus herramientas.
 */
export function registerMcpCheckRoutes(
  app: FastifyInstance,
  db: Db,
  secretsKey: Buffer,
  fetchImpl: typeof fetch,
): void {
  app.post(`${PROJECT_API_PREFIX}/mcp/check`, { config: { access: 'admin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const projectId = requireProject(request).id;
    const body = mcpCheckRequestSchema.parse(request.body);
    if (!isAtlassianMcpUrl(body.url)) {
      throw new HttpError(
        400,
        'invalid_request',
        `La prueba de conexión solo funciona con ${ATLASSIAN_MCP_HOST} (https, puerto 443)`,
      );
    }

    const headers: Record<string, string> = {};
    for (const header of body.headers) {
      const value = await readProjectSecretValue(db, secretsKey, projectId, header.secretId);
      if (value === null) {
        throw new HttpError(
          400,
          'invalid_request',
          `El secreto del encabezado ${header.name} no existe`,
        );
      }
      const full = `${header.prefix}${value}`;
      if (full.length > HEADER_VALUE_MAX || !HEADER_VALUE.test(full)) {
        throw new HttpError(
          400,
          'invalid_request',
          `El valor del secreto del encabezado ${header.name} no sirve como encabezado HTTP (¿salto de línea o demasiado largo?)`,
        );
      }
      headers[header.name] = full;
    }

    const outcome: McpCheckResponse = mcpCheckResponseSchema.parse(
      await checkAtlassianMcp({ fetch: fetchImpl, url: body.url, headers }),
    );
    await recordAudit(db, {
      actorUserId: actor.id,
      projectId,
      action: 'mcp.check',
      entityType: 'mcp_server',
      details: { host: ATLASSIAN_MCP_HOST, ok: outcome.ok, result: outcome.status },
    });
    return outcome;
  });
}
