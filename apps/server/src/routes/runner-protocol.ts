import {
  RUNNER_HEARTBEAT_SECONDS,
  runnerEventsRequestSchema,
  runnerFinishRequestSchema,
  runnerHeartbeatRequestSchema,
  runnerRegisterRequestSchema,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireRunner } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import {
  ARTIFACT_NAME_PATTERN,
  MAX_ARTIFACT_BYTES,
  type ArtifactStore,
} from '../runs/artifacts.js';
import {
  appendRunnerEvents,
  assertRunHeldBy,
  claimRun,
  finishRun,
  heartbeat,
  markRunStarted,
  registerRunner,
  releaseRun,
} from '../runs/service.js';
import { idParamsSchema } from './params.js';

const artifactParamsSchema = z.object({
  id: z.uuid(),
  name: z.string().regex(ARTIFACT_NAME_PATTERN, 'Nombre de artefacto inválido'),
});

/**
 * Protocolo del runner. Todo lo inicia el runner; el plano de control nunca lo llama. Aquí no
 * hay auditoría: son acciones de una máquina y quedan en los eventos de cada ejecución.
 */
export function registerRunnerProtocolRoutes(
  app: FastifyInstance,
  db: Db,
  artifacts: ArtifactStore,
): void {
  const access = { config: { access: 'runner' as const } };

  app.post('/api/runner/register', access, async (request) => {
    const runner = requireRunner(request);
    const body = runnerRegisterRequestSchema.parse(request.body);
    await registerRunner(db, runner, body);
    return { runnerId: runner.id, name: runner.name, heartbeatSeconds: RUNNER_HEARTBEAT_SECONDS };
  });

  app.post('/api/runner/heartbeat', access, async (request) => {
    const body = runnerHeartbeatRequestSchema.parse(request.body);
    return { stop: await heartbeat(db, requireRunner(request), body.activeRunIds) };
  });

  app.post('/api/runner/claim', access, async (request) => {
    // La capacidad vigente es la que el runner declaró al registrarse.
    return { job: await claimRun(db, requireRunner(request)) };
  });

  app.post('/api/runner/runs/:id/started', access, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return markRunStarted(db, requireRunner(request), id);
  });

  app.post(
    '/api/runner/runs/:id/events',
    { ...access, bodyLimit: 8 * 1024 * 1024 },
    async (request) => {
      const { id } = idParamsSchema.parse(request.params);
      const body = runnerEventsRequestSchema.parse(request.body);
      return appendRunnerEvents(db, requireRunner(request), id, body.firstIndex, body.events);
    },
  );

  // El contenido llega como bytes (application/octet-stream) y se guarda con una clave propia.
  app.post(
    '/api/runner/runs/:id/artifacts/:name',
    { ...access, bodyLimit: MAX_ARTIFACT_BYTES },
    async (request, reply) => {
      const runner = requireRunner(request);
      const { id, name } = artifactParamsSchema.parse(request.params);
      if (!Buffer.isBuffer(request.body)) {
        throw new HttpError(400, 'invalid_request', 'El artefacto se envía como bytes');
      }
      const content = request.body;
      await assertRunHeldBy(db, runner, id);
      const storageKey = await artifacts.save(id, content);
      try {
        const [row] = await db
          .insert(schema.runArtifacts)
          .values({
            runId: id,
            name,
            sizeBytes: content.length,
            storageKey,
            contentType: contentTypeFor(name),
          })
          .returning({ id: schema.runArtifacts.id });
        return await reply.code(201).send({ artifactId: row?.id });
      } catch (error) {
        await artifacts.remove(storageKey);
        if (isUniqueViolation(error)) {
          throw new HttpError(409, 'conflict', 'La ejecución ya tiene un artefacto con ese nombre');
        }
        throw error;
      }
    },
  );

  app.post('/api/runner/runs/:id/finish', access, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const body = runnerFinishRequestSchema.parse(request.body);
    return { status: await finishRun(db, requireRunner(request), id, body) };
  });

  app.post('/api/runner/runs/:id/release', access, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    return { status: await releaseRun(db, requireRunner(request), id) };
  });
}

/** Tipo con el que el panel servirá el artefacto. Nunca HTML ni nada que el navegador ejecute. */
function contentTypeFor(name: string): string {
  const extension = name.split('.').pop()?.toLowerCase() ?? '';
  if (['txt', 'log', 'md', 'diff', 'patch'].includes(extension)) return 'text/plain; charset=utf-8';
  if (extension === 'json') return 'application/json';
  return 'application/octet-stream';
}
