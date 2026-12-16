import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { ApiError, HealthResponse, SlackConnection } from '@code-mill/core';
import type { Db } from '@code-mill/db';
import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import { ZodError } from 'zod';
import { installAccessControl } from './auth/access-control.js';
import { LoginThrottle } from './auth/login-throttle.js';
import { HttpError } from './http-error.js';
import { ArtifactStore } from './runs/artifacts.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerCloneRoutes } from './routes/clone.js';
import { registerMcpCheckRoutes } from './routes/mcp-check.js';
import { registerMemberRoutes } from './routes/members.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDashboardRoutes } from './routes/dashboard.js';
import { registerFlowRunFeedbackRoutes } from './flows/feedback.js';
import { registerFlowRunTestGuideRoutes } from './flows/test-guide.js';
import { registerFlowRunRoutes } from './routes/flow-runs.js';
import { registerFlowRoutes } from './routes/flows.js';
import { registerProjectSlackRoutes } from './routes/project-slack.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerRunnerProtocolRoutes } from './routes/runner-protocol.js';
import { registerEngineUsageRoutes } from './routes/engine-usage.js';
import { registerRunnerRoutes } from './routes/runners.js';
import { registerRunRoutes } from './routes/runs.js';
import { registerSecretRoutes } from './routes/secrets.js';
import { registerSkillRoutes } from './routes/skills.js';
import { registerSkillImprovementRoutes } from './skills/improvements.js';
import { registerUserRoutes } from './routes/users.js';

/** Lo que las rutas necesitan del gestor de listeners de Slack. */
export interface SlackControl {
  /** Vuelve a comparar agentes y tokens con los listeners abiertos. */
  sync(): Promise<void>;
  status(agentId: string): Promise<SlackConnection>;
}

export interface AppOptions {
  db: Db;
  /** Gestor de listeners de Slack. Sin él (pruebas), ningún agente se conecta. */
  slack?: SlackControl;
  /** Clave maestra (32 bytes) con la que se cifran los secretos. */
  secretsKey: Buffer;
  /** Carpeta donde se guardan los artefactos de las ejecuciones. */
  artifactsDir: string;
  /** Resuelve si la base responde; rechaza si no. */
  pingDatabase: () => Promise<void>;
  /** Carpeta con el build del panel. Si falta, no se sirven archivos estáticos. */
  webDist?: string | undefined;
  /**
   * Carpeta de datos iniciales. Con ella, un proyecto nuevo nace con sus agentes de sistema; sin
   * ella (la mayoría de las pruebas) nace vacío.
   */
  seedsDir?: string | undefined;
  /** Cuánto dura una sesión desde que se inicia. */
  sessionTtlMs?: number;
  /** Límite de intentos de inicio de sesión; las pruebas pasan el suyo. */
  loginThrottle?: LoginThrottle;
  logger?: FastifyServerOptions['logger'];
  /** Cliente HTTP de la prueba de conexión MCP; las pruebas pasan uno falso. Por defecto, el global. */
  fetch?: typeof fetch;
}

export const DEFAULT_SESSION_TTL_MS = 12 * 60 * 60 * 1000;

/** Rutas que nunca caen en el `index.html` del panel. */
const API_PREFIXES = ['/api', '/health'];

function isApiUrl(url: string): boolean {
  const path = url.split('?')[0] ?? '';
  return API_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: options.logger ?? false });

  app.addHook('onSend', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'same-origin');
    if (isApiUrl(request.url)) reply.header('cache-control', 'no-store');
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof HttpError) {
      return reply
        .code(error.statusCode)
        .headers(error.headers)
        .send({ error: error.message, code: error.code } satisfies ApiError);
    }
    if (error instanceof ZodError) {
      const first = error.issues[0];
      const where = first && first.path.length > 0 ? `${first.path.join('.')}: ` : '';
      return reply.code(400).send({
        error: `Datos inválidos. ${where}${first?.message ?? ''}`.trim(),
        code: 'invalid_request',
      } satisfies ApiError);
    }
    const statusCode = (error as { statusCode?: unknown }).statusCode;
    if (typeof statusCode === 'number' && statusCode >= 400 && statusCode < 500) {
      // Errores del propio Fastify: JSON mal formado, tipo de contenido no admitido, cuerpo enorme.
      return reply
        .code(statusCode)
        .send({ error: 'Petición inválida', code: 'invalid_request' } satisfies ApiError);
    }
    request.log.error({ err: error }, 'error no controlado');
    return reply.code(500).send({ error: 'Error interno', code: 'internal' } satisfies ApiError);
  });

  // Los zip (importar una skill) llegan como bytes; el límite de tamaño lo pone cada ruta.
  app.addContentTypeParser(
    ['application/zip', 'application/octet-stream'],
    { parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body);
    },
  );

  await app.register(fastifyCookie);
  // Antes de cualquier ruta: toda ruta de /api pasa por este control.
  installAccessControl(app, options.db);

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

  registerAuthRoutes(app, {
    db: options.db,
    throttle: options.loginThrottle ?? new LoginThrottle(),
    sessionTtlMs: options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS,
  });
  registerUserRoutes(app, options.db);
  registerProjectRoutes(app, options.db, { seedsDir: options.seedsDir });
  registerProjectSlackRoutes(app, options.db);
  registerMemberRoutes(app, options.db);
  registerSkillRoutes(app, options.db);
  registerSecretRoutes(app, options.db, options.secretsKey, options.slack);
  registerAgentRoutes(app, options.db, options.slack);
  registerMcpCheckRoutes(app, options.db, options.secretsKey, options.fetch ?? fetch);
  registerFlowRoutes(app, options.db);
  registerCloneRoutes(app, options.db);
  const artifacts = new ArtifactStore(options.artifactsDir);
  registerRunnerRoutes(app, options.db);
  registerEngineUsageRoutes(app, options.db);
  registerRunRoutes(app, options.db, artifacts);
  registerSkillImprovementRoutes(app, options.db, artifacts);
  registerFlowRunRoutes(app, options.db);
  registerFlowRunFeedbackRoutes(app, options.db, artifacts, options.secretsKey);
  registerFlowRunTestGuideRoutes(app, options.db, artifacts, options.secretsKey);
  registerDashboardRoutes(app, options.db);
  registerRunnerProtocolRoutes(app, options.db, artifacts, options.secretsKey);

  if (options.webDist !== undefined) {
    await app.register(fastifyStatic, { root: options.webDist });
  }

  // El panel es una SPA: cualquier ruta de navegación desconocida devuelve index.html.
  app.setNotFoundHandler((request, reply) => {
    if (options.webDist === undefined || request.method !== 'GET' || isApiUrl(request.url)) {
      return reply.code(404).send({ error: 'No encontrado', code: 'not_found' } satisfies ApiError);
    }
    return reply.sendFile('index.html');
  });

  return app;
}
