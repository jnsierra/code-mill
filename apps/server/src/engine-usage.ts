import {
  ENGINES,
  rateLimitPayloadSchema,
  type EngineAccountUsage,
  type RunnerEvent,
} from '@code-mill/core';
import { schema } from '@code-mill/db';
import { asc, eq, sql } from 'drizzle-orm';
import type { DbOrTx } from './skills/service.js';

const { engineUsage, agentVersions, projects, runs } = schema;

/**
 * Guarda lo último que informó un motor sobre el límite de su suscripción (eventos `rate_limit`
 * de una ejecución). Es lo único que alimenta `engine_usage`: no se consulta ninguna cuenta.
 *
 * La cuenta sale del proyecto de la ejecución (`engine_profile`; vacío = login global) y el motor,
 * de la versión del agente, no de lo que diga el runner. Un evento mal formado se ignora: nunca
 * debe romper la recepción de eventos. Una foto más vieja que la guardada no la pisa.
 */
export async function recordRateLimits(
  tx: DbOrTx,
  runId: string,
  events: readonly Pick<RunnerEvent, 'type' | 'payload'>[],
): Promise<void> {
  const payloads = events
    .filter((event) => event.type === 'rate_limit')
    .map((event) => rateLimitPayloadSchema.safeParse(event.payload))
    .filter((parsed) => parsed.success)
    .map((parsed) => parsed.data);
  if (payloads.length === 0) return;

  const [account] = await tx
    .select({ profile: projects.engineProfile, engine: agentVersions.engine })
    .from(runs)
    .innerJoin(projects, eq(projects.id, runs.projectId))
    .innerJoin(agentVersions, eq(agentVersions.id, runs.agentVersionId))
    .where(eq(runs.id, runId));
  if (!account) return; // una grabación no tiene agente ni motor

  const observedAt = new Date();
  // Dentro de un lote, la última foto de cada ventana es la que vale.
  const latest = new Map<string, (typeof payloads)[number]['windows'][number]>();
  for (const payload of payloads) {
    for (const window of payload.windows) latest.set(window.window, window);
  }
  for (const window of latest.values()) {
    const values = {
      profile: account.profile ?? '',
      engine: account.engine,
      window: window.window,
      status: window.status,
      utilization: window.utilization ?? null,
      resetsAt: window.resetsAt == null ? null : new Date(window.resetsAt * 1000),
      observedAt,
      runId,
    };
    await tx
      .insert(engineUsage)
      .values(values)
      .onConflictDoUpdate({
        target: [engineUsage.profile, engineUsage.engine, engineUsage.window],
        set: values,
        setWhere: sql`${engineUsage.observedAt} <= excluded.observed_at`,
      });
  }
}

/**
 * Cuentas conocidas (el login global y el perfil de cada proyecto activo) con lo último visto de
 * cada motor; las que aún no informaron salen sin ventanas.
 */
export async function listEngineUsage(tx: DbOrTx): Promise<EngineAccountUsage[]> {
  const profileRows = await tx
    .select({ profile: projects.engineProfile })
    .from(projects)
    .where(eq(projects.active, true));
  const profiles = new Set<string>(['']);
  for (const row of profileRows) if (row.profile !== null) profiles.add(row.profile);

  const rows = await tx.select().from(engineUsage).orderBy(asc(engineUsage.window));
  for (const row of rows) profiles.add(row.profile);

  const accounts: EngineAccountUsage[] = [];
  for (const profile of [...profiles].sort((a, b) => a.localeCompare(b))) {
    for (const engine of ENGINES) {
      accounts.push({
        profile: profile === '' ? null : profile,
        engine,
        windows: rows
          .filter((row) => row.profile === profile && row.engine === engine)
          .map((row) => ({
            window: row.window,
            status: row.status,
            utilization: row.utilization,
            resetsAt: row.resetsAt,
            observedAt: row.observedAt,
          })),
      });
    }
  }
  return accounts;
}
