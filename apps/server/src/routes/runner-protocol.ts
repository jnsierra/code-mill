import {
  RUNNER_HEARTBEAT_SECONDS,
  runnerClaimRequestSchema,
  runnerEventsRequestSchema,
  runnerFinishRequestSchema,
  runnerHeartbeatRequestSchema,
  runnerRegisterRequestSchema,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { requireRunner } from '../auth/access-control.js';
import { loadRunInputFiles } from '../flows/step-output.js';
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

const inputFileParamsSchema = z.object({ id: z.uuid(), artifactId: z.uuid() });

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
  secretsKey: Buffer,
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
    // La capacidad vigente es la que el runner declaró al registrarse. El cuerpo dice qué tipos
    // tiene libres (sin él, un runner anterior a la fase 20, solo ejecuciones de agente) y qué
    // perfiles de IA tiene: sin ellos solo recibe las de proyectos sin perfil.
    const body = runnerClaimRequestSchema.parse(request.body ?? {});
    return {
      job: await claimRun(db, requireRunner(request), body.kinds, {
        secretsKey,
        engineProfiles: body.engineProfiles,
      }),
    };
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

  /** El id del artefacto de ese nombre si ya guarda exactamente esos bytes; si no, `null`. */
  async function sameArtifact(runId: string, name: string, content: Buffer) {
    const [row] = await db
      .select()
      .from(schema.runArtifacts)
      .where(and(eq(schema.runArtifacts.runId, runId), eq(schema.runArtifacts.name, name)));
    if (row?.sizeBytes !== content.length) return null;
    const stored = await readFile(artifacts.pathOf(row.storageKey)).catch(() => null);
    return stored?.equals(content) === true ? row.id : null;
  }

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
      // El runner reintenta una subida cuya respuesta no le llegó: el mismo archivo otra vez no
      // es un conflicto. Uno distinto con el mismo nombre sí.
      const existing = await sameArtifact(id, name, content);
      if (existing !== null) return reply.code(200).send({ artifactId: existing });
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
          const stored = await sameArtifact(id, name, content);
          if (stored !== null) return reply.code(200).send({ artifactId: stored });
          throw new HttpError(409, 'conflict', 'La ejecución ya tiene un artefacto con ese nombre');
        }
        throw error;
      }
    },
  );

  // Un archivo de entrada de la ejecución. El runner solo puede pedir los de su lista
  // (`loadRunInputFiles`): para el paso de un flujo, los que el motor eligió de pasos de su
  // misma corrida; para el análisis de una corrida, el material y los artefactos elegidos de
  // esa corrida. Con el id de cualquier otro artefacto responde 404.
  app.get('/api/runner/runs/:id/input-files/:artifactId', access, async (request, reply) => {
    const runner = requireRunner(request);
    const { id, artifactId } = inputFileParamsSchema.parse(request.params);
    await assertRunHeldBy(db, runner, id);
    const [run] = await db
      .select({
        id: schema.runs.id,
        flowRunStepId: schema.runs.flowRunStepId,
        projectId: schema.runs.projectId,
      })
      .from(schema.runs)
      .where(eq(schema.runs.id, id));
    const allowed = run ? await loadRunInputFiles(db, run) : [];
    // Además de estar en la lista, el artefacto tiene que ser de una ejecución del mismo
    // proyecto: un insumo nunca cruza proyectos, aunque la lista guardada dijera otra cosa.
    const [artifact] =
      run && allowed.some((file) => file.artifactId === artifactId)
        ? await db
            .select({
              sizeBytes: schema.runArtifacts.sizeBytes,
              storageKey: schema.runArtifacts.storageKey,
            })
            .from(schema.runArtifacts)
            .innerJoin(schema.runs, eq(schema.runs.id, schema.runArtifacts.runId))
            .where(
              and(eq(schema.runArtifacts.id, artifactId), eq(schema.runs.projectId, run.projectId)),
            )
        : [];
    if (!artifact) {
      throw new HttpError(404, 'not_found', 'Ese archivo no es un insumo de esta ejecución');
    }
    return reply
      .header('content-type', 'application/octet-stream')
      .header('content-length', artifact.sizeBytes)
      .send(createReadStream(artifacts.pathOf(artifact.storageKey)));
  });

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

const CONTENT_TYPES: Record<string, string> = {
  txt: 'text/plain; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  diff: 'text/plain; charset=utf-8',
  patch: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  markdown: 'text/markdown; charset=utf-8',
  json: 'application/json',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

/**
 * Tipo con el que el panel servirá el artefacto, según su extensión: texto, Markdown, JSON, PDF,
 * imagen o video. Nunca HTML ni nada que el navegador ejecute; SVG tampoco, porque puede llevar
 * scripts. Lo demás sale como bytes.
 */
export function contentTypeFor(name: string): string {
  const extension = name.includes('.') ? (name.split('.').pop()?.toLowerCase() ?? '') : '';
  return Object.hasOwn(CONTENT_TYPES, extension)
    ? (CONTENT_TYPES[extension] ?? 'application/octet-stream')
    : 'application/octet-stream';
}
