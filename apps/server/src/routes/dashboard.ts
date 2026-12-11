import {
  PROJECT_API_PREFIX,
  dashboardQuerySchema,
  updateSettingsRequestSchema,
  type DashboardResponse,
  type PanelSettings,
  type SettingKey,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { recordAudit } from '../audit.js';
import { requireAuth, requireProject } from '../auth/access-control.js';
import { inProject } from '../projects/scope.js';
import { readSettings } from '../runs/service.js';
import type { DbOrTx } from '../skills/service.js';
import { listRunners } from './runners.js';
import { selectRuns } from './runs.js';

const { runs, settings } = schema;

async function panelSettings(db: DbOrTx): Promise<PanelSettings> {
  const current = await readSettings(db);
  return {
    maxConcurrentRuns: current.max_concurrent_runs,
    paused: current.paused,
    slackProgressSeconds: current.slack_progress_seconds,
  };
}

/**
 * Tablero de un proyecto (todos sus miembros) y ajustes globales (solo `superadmin`). El tablero
 * cuenta solo las ejecuciones del proyecto; la pausa, el tope de concurrencia y los runners son
 * globales y se muestran tal cual.
 */
export function registerDashboardRoutes(app: FastifyInstance, db: Db): void {
  app.get(`${PROJECT_API_PREFIX}/dashboard`, { config: { access: 'lector' } }, async (request) => {
    const projectId = requireProject(request).id;
    const query = dashboardQuerySchema.parse(request.query);
    // Sin fecha, las últimas 24 horas.
    const since = query.since ?? new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [current, active, queued, runners, [queuedCount], [today]] = await Promise.all([
      panelSettings(db),
      selectRuns(
        db,
        inProject(runs, projectId, inArray(runs.status, ['preparing', 'running', 'cancelling'])),
        50,
      ),
      selectRuns(db, inProject(runs, projectId, eq(runs.status, 'queued')), 20, 'oldest'),
      listRunners(db),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(runs)
        .where(inProject(runs, projectId, eq(runs.status, 'queued'))),
      db
        .select({
          runs: sql<number>`count(*)::int`,
          succeeded: sql<number>`count(*) filter (where ${runs.status} = 'succeeded')::int`,
          failed: sql<number>`count(*) filter (where ${runs.status} in ('failed', 'timed_out'))::int`,
          costUsd: sql<number>`coalesce(sum(${runs.costUsd}), 0)::float8`,
        })
        .from(runs)
        .where(inProject(runs, projectId, gte(runs.createdAt, since))),
    ]);

    return {
      paused: current.paused,
      maxConcurrentRuns: current.maxConcurrentRuns,
      active,
      queued,
      queuedCount: queuedCount?.count ?? 0,
      runners,
      today: {
        since,
        runs: today?.runs ?? 0,
        succeeded: today?.succeeded ?? 0,
        failed: today?.failed ?? 0,
        costUsd: today?.costUsd ?? 0,
      },
    } satisfies DashboardResponse;
  });

  app.get('/api/settings', { config: { access: 'superadmin' } }, async () => ({
    settings: await panelSettings(db),
  }));

  app.patch('/api/settings', { config: { access: 'superadmin' } }, async (request) => {
    const actor = requireAuth(request).user;
    const body = updateSettingsRequestSchema.parse(request.body);
    const changes: [SettingKey, unknown][] = [];
    if (body.maxConcurrentRuns !== undefined) {
      changes.push(['max_concurrent_runs', body.maxConcurrentRuns]);
    }
    if (body.paused !== undefined) changes.push(['paused', body.paused]);
    if (body.slackProgressSeconds !== undefined) {
      changes.push(['slack_progress_seconds', body.slackProgressSeconds]);
    }

    return db.transaction(async (tx) => {
      // En orden fijo de clave, para que dos cambios simultáneos no se bloqueen entre sí.
      await tx.select().from(settings).orderBy(asc(settings.key)).for('update');
      const before = await panelSettings(tx);
      for (const [key, value] of changes) {
        await tx
          .insert(settings)
          .values({ key, value })
          .onConflictDoUpdate({ target: settings.key, set: { value } });
      }
      const after = await panelSettings(tx);
      await recordAudit(tx, {
        actorUserId: actor.id,
        projectId: null,
        action: 'settings.update',
        entityType: 'settings',
        entityId: null,
        details: { before, after },
      });
      return { settings: after };
    });
  });
}
