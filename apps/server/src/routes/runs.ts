import { createReadStream } from 'node:fs';
import { createRunRequestSchema, runStatusSchema, type RunSummary } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, gt, type SQL } from 'drizzle-orm';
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
  status: runs.status,
  origin: runs.origin,
  instruction: runs.instruction,
  agentId: runs.agentId,
  agentName: agents.name,
  agentVersion: agentVersions.version,
  engine: agentVersions.engine,
  model: agentVersions.model,
  projectId: runs.projectId,
  projectName: projects.name,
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
): Promise<RunSummary[]> {
  return db
    .select(summaryColumns)
    .from(runs)
    .innerJoin(agents, eq(agents.id, runs.agentId))
    .innerJoin(agentVersions, eq(agentVersions.id, runs.agentVersionId))
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .leftJoin(runners, eq(runners.id, runs.runnerId))
    .leftJoin(users, eq(users.id, runs.requestedByUserId))
    .where(where)
    .orderBy(desc(runs.createdAt), desc(runs.id))
    .limit(limit);
}

export async function loadRunSummary(db: DbOrTx, id: string): Promise<RunSummary> {
  const [run] = await selectRuns(db, eq(runs.id, id), 1);
  if (!run) throw new HttpError(404, 'not_found', 'La ejecución no existe');
  return run;
}

const listQuerySchema = z.object({
  status: runStatusSchema.optional(),
  agentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const eventsQuerySchema = z.object({
  /** Devuelve los eventos posteriores a este número de orden. */
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(2000).default(1000),
});

const artifactParamsSchema = z.object({ id: z.uuid(), artifactId: z.uuid() });

/** Ejecuciones: todos los roles las ven; `operador` las lanza y las cancela. */
export function registerRunRoutes(app: FastifyInstance, db: Db, artifacts: ArtifactStore): void {
  app.get('/api/runs', { config: { access: 'lector' } }, async (request) => {
    const query = listQuerySchema.parse(request.query);
    const where = and(
      query.status ? eq(runs.status, query.status) : undefined,
      query.agentId ? eq(runs.agentId, query.agentId) : undefined,
      query.projectId ? eq(runs.projectId, query.projectId) : undefined,
    );
    return { runs: await selectRuns(db, where, query.limit) };
  });

  app.post('/api/runs', { config: { access: 'operador' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const body = createRunRequestSchema.parse(request.body);
    const run = await createRun(db, { ...body, origin: 'api', requestedByUserId: actor.id });
    return reply.code(201).send({ run: await loadRunSummary(db, run.id) });
  });

  app.get('/api/runs/:id', { config: { access: 'lector' } }, async (request) => {
    const { id } = idParamsSchema.parse(request.params);
    const run = await loadRunSummary(db, id);
    const [usedSkills, files] = await Promise.all([
      db
        .select({ name: skills.name, version: skillVersions.version })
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
    return { run, skills: usedSkills, artifacts: files };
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
      return reply
        .header('content-type', artifact.contentType)
        .header('content-length', artifact.sizeBytes)
        .header(
          'content-disposition',
          `attachment; filename="${artifact.name.replace(/[^A-Za-z0-9._-]/g, '_')}"`,
        )
        .send(createReadStream(artifacts.pathOf(artifact.storageKey)));
    },
  );

  app.post('/api/runs/:id/cancel', { config: { access: 'operador' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    await requestCancel(db, id, actor.id);
    return { run: await loadRunSummary(db, id) };
  });
}
