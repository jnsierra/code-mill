import {
  RUNNER_LOST_AFTER_SECONDS,
  createRunnerRequestSchema,
  updateRunnerRequestSchema,
  type RunnerSummary,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth } from '../auth/access-control.js';
import { generateRunnerToken, hashRunnerToken } from '../auth/runner-tokens.js';
import { HttpError } from '../http-error.js';
import { isUniqueViolation } from '../pg-errors.js';
import type { DbOrTx } from '../skills/service.js';
import { idParamsSchema } from './params.js';

const { runners } = schema;

/** Lo que sale de un runner. `token_hash` nunca está aquí. */
const publicRunnerColumns = {
  id: runners.id,
  name: runners.name,
  driver: runners.driver,
  capacity: runners.capacity,
  recordingCapacity: runners.recordingCapacity,
  enabled: runners.enabled,
  lastHeartbeatAt: runners.lastHeartbeatAt,
  createdAt: runners.createdAt,
  activeRuns: sql<number>`(
    select count(*)::int from runs
    where runs.runner_id = "runners"."id" and runs.status in ('preparing', 'running', 'cancelling')
  )`,
};

function withOnline<T extends { enabled: boolean; lastHeartbeatAt: Date | null }>(row: T) {
  const last = row.lastHeartbeatAt?.getTime() ?? 0;
  return { ...row, online: row.enabled && Date.now() - last < RUNNER_LOST_AFTER_SECONDS * 1000 };
}

export async function listRunners(db: DbOrTx): Promise<RunnerSummary[]> {
  const rows = await db.select(publicRunnerColumns).from(runners).orderBy(asc(runners.name));
  return rows.map(withOnline);
}

async function loadRunner(db: DbOrTx, id: string): Promise<RunnerSummary> {
  const [row] = await db.select(publicRunnerColumns).from(runners).where(eq(runners.id, id));
  if (!row) throw new HttpError(404, 'not_found', 'El runner no existe');
  return withOnline(row);
}

/**
 * Runners: son globales (atienden a todos los proyectos). Cualquier sesión los ve, sin datos de
 * ninguna ejecución; solo un `superadmin` los crea, revoca o borra.
 */
export function registerRunnerRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/runners', { config: { access: 'lector' } }, async () => ({
    runners: await listRunners(db),
  }));

  // Crea el runner y su token. El token solo viaja en esta respuesta.
  app.post('/api/runners', { config: { access: 'superadmin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const body = createRunnerRequestSchema.parse(request.body);
    const token = generateRunnerToken();
    try {
      const runner = await db.transaction(async (tx) => {
        const [row] = await tx
          .insert(runners)
          .values({ name: body.name, tokenHash: hashRunnerToken(token) })
          .returning({ id: runners.id });
        if (!row) throw new Error('no se pudo crear el runner');
        await recordAudit(tx, {
          actorUserId: actor.id,
          projectId: null,
          action: 'runner.create',
          entityType: 'runner',
          entityId: row.id,
          details: { name: body.name },
        });
        return loadRunner(tx, row.id);
      });
      return await reply.code(201).send({ runner, token });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Ya existe un runner con ese nombre');
      }
      throw error;
    }
  });

  // Token nuevo: el anterior deja de servir en el acto.
  app.post('/api/runners/:id/token', { config: { access: 'superadmin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const token = generateRunnerToken();
    const runner = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(runners)
        .set({ tokenHash: hashRunnerToken(token), enabled: true })
        .where(eq(runners.id, id))
        .returning({ name: runners.name });
      if (!row) throw new HttpError(404, 'not_found', 'El runner no existe');
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: null,
        action: 'runner.regenerate',
        entityType: 'runner',
        entityId: id,
        details: { name: row.name },
      });
      return loadRunner(tx, id);
    });
    return { runner, token };
  });

  // Revocar (`enabled: false`) o volver a habilitar. Las ejecuciones de un runner revocado las
  // recupera el plano de control en su siguiente revisión.
  app.patch('/api/runners/:id', { config: { access: 'superadmin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    const body = updateRunnerRequestSchema.parse(request.body);
    const runner = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(runners)
        .set({ enabled: body.enabled })
        .where(eq(runners.id, id))
        .returning({ name: runners.name });
      if (!row) throw new HttpError(404, 'not_found', 'El runner no existe');
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: null,
        action: body.enabled ? 'runner.enable' : 'runner.revoke',
        entityType: 'runner',
        entityId: id,
        details: { name: row.name },
      });
      return loadRunner(tx, id);
    });
    return { runner };
  });

  app.delete('/api/runners/:id', { config: { access: 'superadmin' } }, async (request, reply) => {
    const actor = requireAuth(request).user;
    const { id } = idParamsSchema.parse(request.params);
    await db.transaction(async (tx) => {
      const [row] = await tx.delete(runners).where(eq(runners.id, id)).returning({
        name: runners.name,
      });
      if (!row) throw new HttpError(404, 'not_found', 'El runner no existe');
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: null,
        action: 'runner.delete',
        entityType: 'runner',
        entityId: id,
        details: { name: row.name },
      });
    });
    return reply.code(204).send();
  });
}
