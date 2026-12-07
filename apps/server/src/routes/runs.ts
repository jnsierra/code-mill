import { createReadStream } from 'node:fs';
import {
  RUN_STREAM_END,
  RUN_STREAM_EVENT,
  isTerminalRunStatus,
  launchRunRequestSchema,
  runListQuerySchema,
  type RunSummary,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, gt, gte, lte, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireAuth } from '../auth/access-control.js';
import { HttpError } from '../http-error.js';
import type { ArtifactStore } from '../runs/artifacts.js';
import { createRun, requestCancel } from '../runs/service.js';
import type { DbOrTx } from '../skills/service.js';
import { idParamsSchema } from './params.js';

const {
  agentVersions,
  agents,
  flowRunSteps,
  projects,
  runArtifacts,
  runEvents,
  runSkills,
  runners,
  runs,
  skillVersions,
  skills,
  users,
} = schema;

const summaryColumns = {
  id: runs.id,
  kind: runs.kind,
  status: runs.status,
  origin: runs.origin,
  instruction: runs.instruction,
  agentId: runs.agentId,
  agentName: agents.name,
  agentVersion: agentVersions.version,
  engine: agentVersions.engine,
  model: agentVersions.model,
  recordingTest: runs.recordingTest,
  projectId: runs.projectId,
  projectName: projects.name,
  repoAccess: runs.repoAccess,
  workBranch: runs.workBranch,
  flowRunId: flowRunSteps.flowRunId,
  runnerName: runners.name,
  requestedByEmail: users.email,
  attempt: runs.attempt,
  error: runs.error,
  costUsd: runs.costUsd,
  createdAt: runs.createdAt,
  claimedAt: runs.claimedAt,
  startedAt: runs.startedAt,
  finishedAt: runs.finishedAt,
};

export async function selectRuns(
  db: DbOrTx,
  where: SQL | undefined,
  limit: number,
  order: 'newest' | 'oldest' = 'newest',
): Promise<RunSummary[]> {
  return (
    db
      .select(summaryColumns)
      .from(runs)
      // Una grabación no tiene agente: sus columnas salen vacías.
      .leftJoin(agents, eq(agents.id, runs.agentId))
      .leftJoin(agentVersions, eq(agentVersions.id, runs.agentVersionId))
      .innerJoin(projects, eq(projects.id, runs.projectId))
      .leftJoin(runners, eq(runners.id, runs.runnerId))
      .leftJoin(flowRunSteps, eq(flowRunSteps.id, runs.flowRunStepId))
      .leftJoin(users, eq(users.id, runs.requestedByUserId))
      .where(where)
      .orderBy(
        ...(order === 'newest'
          ? [desc(runs.createdAt), desc(runs.id)]
          : [asc(runs.createdAt), asc(runs.id)]),
      )
      .limit(limit)
  );
}

export async function loadRunSummary(db: DbOrTx, id: string): Promise<RunSummary> {
  const [run] = await selectRuns(db, eq(runs.id, id), 1);
  if (!run) throw new HttpError(404, 'not_found', 'La ejecución no existe');
  return run;
}

const eventsQuerySchema = z.object({
  /** Devuelve los eventos posteriores a este número de orden. */
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(1000),
});

const artifactParamsSchema = z.object({ id: z.uuid(), artifactId: z.uuid() });

const streamQuerySchema = z.object({ after: z.coerce.number().int().min(0).default(0) });
const STREAM_BATCH = 500;
const STREAM_POLL_MS = 400;
const STREAM_KEEPALIVE_MS = 15_000;

/** Ejecuciones: todos los roles las ven; `operador` las lanza y las cancela. */
export function registerRunRoutes(app: FastifyInstance, db: Db, artifacts: ArtifactStore): void {
  // Flujos abiertos: al cerrar el servidor se cortan, o `close()` esperaría para siempre.
  const streams = new Set<{ close: () => void }>();
  app.addHook('preClose', () => {
    for (const stream of streams) stream.close();
  });

  app.get('/api/runs', { config: { access: 'lector' } }, async (request) => {
    const query = runListQuerySchema.parse(request.query);
    const where = and(
      query.status ? eq(runs.status, query.status) : undefined,
      query.origin ? eq(runs.origin, query.origin) : undefined,
      query.from ? gte(runs.createdAt, query.from) : undefined,
      query.to ? lte(runs.createdAt, query.to) : undefined,
      query.agentId ? eq(runs.agentId, query.agentId) : undefined,
      query.projectId ? eq(runs.projectId, query.projectId) : undefined,
    );
    return { runs: await selectRuns(db, where, query.limit) };
  });

  app.post('/api/runs', { config: { access: 'operador' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const body = launchRunRequestSchema.parse(request.body);
    const run = await createRun(db, { ...body, requestedByUserId: actor.id });
    return reply.code(201).send({ run: await loadRunSummary(db, run.id) });
  });

  // Relanzar: otra ejecución con el mismo agente, proyecto e instrucción. Toma la versión
  // vigente del agente, no la de la ejecución original. Si la original escribía, la nueva
  // también, en un branch propio: es otro requerimiento.
  app.post('/api/runs/:id/relaunch', { config: { access: 'operador' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const [original] = await db.select().from(runs).where(eq(runs.id, id));
    if (!original) throw new HttpError(404, 'not_found', 'La ejecución no existe');
    if (original.agentId === null) {
      // Una grabación es un paso de un flujo: se repite relanzando el flujo.
      throw new HttpError(409, 'conflict', 'Una grabación no se relanza sola: relanza su flujo');
    }
    const run = await createRun(db, {
      agentId: original.agentId,
      projectId: original.projectId,
      instruction: original.instruction,
      repoAccess: original.repoAccess,
      ...(original.repoAccess === 'read' && original.workBranch !== null
        ? { workBranch: original.workBranch }
        : {}),
      origin: 'panel',
      requestedByUserId: actor.id,
      relaunchOf: original.id,
    });
    return reply.code(201).send({ run: await loadRunSummary(db, run.id) });
  });

  // Flujo en vivo de los eventos (SSE). Reanuda desde `Last-Event-ID` o `?after=`.
  app.get('/api/runs/:id/stream', { config: { access: 'lector' } }, async (request, reply) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = streamQuerySchema.parse(request.query);
    const header = Number(request.headers['last-event-id']);
    let cursor = Math.max(query.after, Number.isInteger(header) && header > 0 ? header : 0);
    await loadRunSummary(db, id); // 404 antes de abrir el flujo

    // Desde aquí la respuesta se escribe a mano: Fastify ya no interviene.
    reply.hijack();
    const response = reply.raw;
    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-content-type-options': 'nosniff',
    });
    response.write('retry: 2000\n\n');

    let open = true;
    const isOpen = () => open; // cambia desde otros callbacks mientras el bucle espera
    request.raw.on('close', () => {
      open = false;
    });
    const stream = {
      close: () => {
        open = false;
      },
    };
    streams.add(stream);
    let lastWrite = Date.now();

    try {
      while (isOpen()) {
        // Primero el estado y después los eventos: si ya era final y no queda nada por
        // enviar, es seguro cerrar (el estado final y su evento se guardan juntos).
        const [run] = await db.select({ status: runs.status }).from(runs).where(eq(runs.id, id));
        const batch = await db
          .select({
            seq: runEvents.seq,
            type: runEvents.type,
            payload: runEvents.payload,
            createdAt: runEvents.createdAt,
          })
          .from(runEvents)
          .where(and(eq(runEvents.runId, id), gt(runEvents.seq, cursor)))
          .orderBy(asc(runEvents.seq))
          .limit(STREAM_BATCH);
        for (const event of batch) {
          response.write(
            `id: ${event.seq}\nevent: ${RUN_STREAM_EVENT}\ndata: ${JSON.stringify(event)}\n\n`,
          );
          cursor = event.seq;
          lastWrite = Date.now();
        }
        if (batch.length === STREAM_BATCH) continue;
        if (!run || (batch.length === 0 && isTerminalRunStatus(run.status))) {
          response.write(
            `event: ${RUN_STREAM_END}\ndata: ${JSON.stringify({ status: run?.status ?? null })}\n\n`,
          );
          break;
        }
        if (Date.now() - lastWrite > STREAM_KEEPALIVE_MS) {
          response.write(': sigue abierto\n\n'); // comentario SSE: evita que un proxy corte
          lastWrite = Date.now();
        }
        await new Promise((resolve) => setTimeout(resolve, STREAM_POLL_MS));
      }
    } catch (error) {
      request.log.error({ err: error }, 'flujo de eventos interrumpido');
    } finally {
      streams.delete(stream);
      response.end();
    }
  });

  app.get('/api/runs/:id', { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const run = await loadRunSummary(db, id);
    const [stored] = await db.select({ output: runs.output }).from(runs).where(eq(runs.id, id));
    const [usedSkills, files] = await Promise.all([
      db
        .select({ id: skills.id, name: skills.name, version: skillVersions.version })
        .from(runSkills)
        .innerJoin(skillVersions, eq(skillVersions.id, runSkills.skillVersionId))
        .innerJoin(skills, eq(skills.id, skillVersions.skillId))
        .where(eq(runSkills.runId, id))
        .orderBy(asc(skills.name)),
      db
        .select({
          id: runArtifacts.id,
          name: runArtifacts.name,
          contentType: runArtifacts.contentType,
          sizeBytes: runArtifacts.sizeBytes,
          createdAt: runArtifacts.createdAt,
        })
        .from(runArtifacts)
        .where(eq(runArtifacts.runId, id))
        .orderBy(asc(runArtifacts.name)),
    ]);
    return { run, output: stored?.output ?? null, skills: usedSkills, artifacts: files };
  });

  app.get('/api/runs/:id/events', { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const query = eventsQuerySchema.parse(request.query);
    await loadRunSummary(db, id);
    const events = await db
      .select({
        seq: runEvents.seq,
        type: runEvents.type,
        payload: runEvents.payload,
        createdAt: runEvents.createdAt,
      })
      .from(runEvents)
      .where(and(eq(runEvents.runId, id), gt(runEvents.seq, query.after)))
      .orderBy(asc(runEvents.seq))
      .limit(query.limit);
    return { events };
  });

  app.get(
    '/api/runs/:id/artifacts/:artifactId',
    { config: { access: 'lector' } },
    async (request, reply) => {
      const { id, artifactId } = artifactParamsSchema.parse(request.params);
      const [artifact] = await db
        .select()
        .from(runArtifacts)
        .where(and(eq(runArtifacts.id, artifactId), eq(runArtifacts.runId, id)));
      if (!artifact) throw new HttpError(404, 'not_found', 'El artefacto no existe');
      // Siempre como descarga: lo escribió un agente y no debe abrirse como página del panel.
      // Una imagen o un video sí se ven dentro del panel, en `<img>` y `<video>`, que no
      // ejecutan nada; el tipo sale de la extensión (`contentTypeFor`) y nunca es HTML ni SVG.
      reply
        .header('content-type', artifact.contentType)
        .header('accept-ranges', 'bytes')
        .header(
          'content-disposition',
          `attachment; filename="${artifact.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        );
      const path = artifacts.pathOf(artifact.storageKey);
      // Un reproductor de video pide el archivo por tramos (`Range`); sin eso Safari no lo abre.
      const range = byteRange(request.headers.range, artifact.sizeBytes);
      if (range === 'invalid') {
        return reply.code(416).header('content-range', `bytes */${artifact.sizeBytes}`).send();
      }
      if (range === null) {
        return reply.header('content-length', artifact.sizeBytes).send(createReadStream(path));
      }
      return reply
        .code(206)
        .header('content-range', `bytes ${range.start}-${range.end}/${artifact.sizeBytes}`)
        .header('content-length', range.end - range.start + 1)
        .send(createReadStream(path, range));
    },
  );

  app.post('/api/runs/:id/cancel', { config: { access: 'operador' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    await requestCancel(db, id, actor.id);
    return { run: await loadRunSummary(db, id) };
  });
}

/**
 * El tramo que pide una cabecera `Range` de un solo intervalo (`bytes=a-b`, `bytes=a-` o
 * `bytes=-n`). `null`: no hay cabecera o no se entiende, y se sirve el archivo entero.
 * `'invalid'`: el tramo cae fuera del archivo.
 */
export function byteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | 'invalid' | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!match || (match[1] === '' && match[2] === '')) return null;
  const last = size - 1;
  if (match[1] === '') {
    const suffix = Number(match[2]);
    if (suffix === 0 || size === 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: last };
  }
  const start = Number(match[1]);
  const end = match[2] === '' ? last : Math.min(Number(match[2]), last);
  if (start > last || start > end) return 'invalid';
  return { start, end };
}
