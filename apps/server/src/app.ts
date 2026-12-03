import fastifyStatic from '@fastify/static';
import type { HealthResponse } from '@code-mill/core';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';

export interface AppOptions {
  /** Resuelve si la base responde; rechaza si no. */
  pingDatabase: () => Promise<void>;
  /** Carpeta con el build del panel. Si falta, no se sirven archivos estáticos. */
  webDist?: string | undefined;
  logger?: FastifyServerOptions['logger'];
}

/** Rutas que nunca caen en el `index.html` del panel. */
const API_PREFIXES = ['/api', '/health'];

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });

  app.get('/health', async (request, reply): Promise<HealthResponse> => {
    try {
      await options.pingDatabase();
      return { status: 'ok', db: 'up' };
    } catch (error) {
      request.log.warn({ err: error }, 'health: la base de datos no responde');
      reply.code(503);
      return { status: 'error', db: 'down' };
    }
  });

  if (options.webDist !== undefined) {
    await app.register(fastifyStatic, { root: options.webDist });

    // El panel es una SPA: cualquier ruta de navegación desconocida devuelve index.html.
    app.setNotFoundHandler((request, reply) => {
      const path = request.url.split('?')[0] ?? '';
      const isApi = API_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
      if (request.method !== 'GET' || isApi) {
        return reply.code(404).send({ error: 'No encontrado' });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}
