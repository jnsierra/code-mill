import {
  buildFlowProgressText,
  estimateFlowPercent,
  type FlowProgressActivity,
  type FlowProgressStep,
  type FlowRun,
  type ProgressDefinitionStep,
  type Run,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, inArray } from 'drizzle-orm';

const { flowRunSteps, flowVersions, runEvents, runs } = schema;

/** Lo último que hizo una ejecución viva, leído de su estado y de sus eventos. */
export async function runActivity(db: Db, run: Run): Promise<FlowProgressActivity> {
  if (run.status === 'queued') return { kind: 'queued' };
  if (run.status === 'preparing') return { kind: 'preparing' };
  const [last] = await db
    .select({ type: runEvents.type, payload: runEvents.payload })
    .from(runEvents)
    .where(and(eq(runEvents.runId, run.id), inArray(runEvents.type, ['message', 'tool_use'])))
    .orderBy(desc(runEvents.seq))
    .limit(1);
  if (!last) return { kind: 'none' };
  if (last.type === 'message') {
    const text = last.payload.text;
    return typeof text === 'string' ? { kind: 'message', text } : { kind: 'none' };
  }
  const name = last.payload.name;
  return typeof name === 'string' ? { kind: 'tool', name } : { kind: 'none' };
}

/** Pasos de la versión del flujo que corre: nombre (o la clave) y forma para estimar el avance. */
async function definitionOf(
  db: Db,
  flowRun: FlowRun,
): Promise<{ names: Map<string, string>; steps: ProgressDefinitionStep[] }> {
  const [version] = await db
    .select({ definition: flowVersions.definition })
    .from(flowVersions)
    .where(eq(flowVersions.id, flowRun.flowVersionId));
  const names = new Map<string, string>();
  const steps: ProgressDefinitionStep[] = [];
  const raw = (version?.definition as { steps?: unknown } | undefined)?.steps;
  if (!Array.isArray(raw)) return { names, steps };
  for (const step of raw as {
    key?: unknown;
    name?: unknown;
    type?: unknown;
    next?: unknown;
    config?: { branches?: { next?: string[] }[]; otherwise?: string[] };
  }[]) {
    if (typeof step.key !== 'string' || typeof step.type !== 'string') continue;
    if (typeof step.name === 'string' && step.name.trim() !== '') names.set(step.key, step.name);
    steps.push({
      key: step.key,
      type: step.type,
      next: Array.isArray(step.next) ? (step.next as string[]) : [],
      branches: (step.config?.branches ?? []).map((b) => ({ next: b.next ?? [] })),
      otherwise: step.config?.otherwise ?? [],
    });
  }
  return { names, steps };
}

export interface FlowProgressSnapshot {
  text: string;
  /** Pasos con una ejecución viva en un runner. */
  working: number;
}

/**
 * Informe de avance de un flujo con lo que hay en la base: tiempo, costo, porcentaje aproximado,
 * pasos en marcha, y los inconvenientes (vueltas de revisión, pasos fallidos). Sin enlace: el
 * hilo ya lo tiene en el mensaje de arranque. Lo usan el informe periódico y quien pregunta.
 */
export async function buildProgressSnapshot(
  db: Db,
  flowRun: FlowRun,
  now: Date,
): Promise<FlowProgressSnapshot> {
  const rows = await db
    .select({ step: flowRunSteps, run: runs })
    .from(flowRunSteps)
    .leftJoin(runs, eq(runs.id, flowRunSteps.runId))
    .where(eq(flowRunSteps.flowRunId, flowRun.id))
    .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.id));
  const { names, steps: definition } = await definitionOf(db, flowRun);
  const nameOf = (key: string): string => names.get(key) ?? key;

  const working = rows.filter(({ step, run }) => step.status === 'running' && run !== null);
  const steps: FlowProgressStep[] = [];
  for (const { step, run } of working) {
    if (run === null) continue;
    steps.push({
      name: nameOf(step.stepKey),
      iteration: step.iteration,
      seconds: (now.getTime() - step.createdAt.getTime()) / 1000,
      activity: await runActivity(db, run),
    });
  }

  const incidents: string[] = [];
  const lastRound = new Map<string, number>();
  for (const { step } of rows) {
    if (step.type === 'agent') {
      lastRound.set(step.stepKey, Math.max(lastRound.get(step.stepKey) ?? 1, step.iteration));
    }
    if (step.status === 'failed' || step.status === 'timed_out') {
      incidents.push(`${nameOf(step.stepKey)} terminó con error (${step.status}).`);
    }
    if (step.type === 'question' && step.status === 'running') {
      incidents.push(`${nameOf(step.stepKey)} espera una respuesta tuya en este hilo.`);
    }
  }
  for (const [key, round] of lastRound) {
    if (round > 1) {
      incidents.push(`${nameOf(key)}: la revisión lo devolvió, va en la vuelta ${String(round)}.`);
    }
  }

  const text = buildFlowProgressText({
    seconds: (now.getTime() - flowRun.createdAt.getTime()) / 1000,
    finishedSteps: rows.filter(({ step }) => step.status === 'succeeded').length,
    costUsd: flowRun.costUsd,
    steps,
    percent: estimateFlowPercent(
      definition,
      rows.map(({ step }) => ({ key: step.stepKey, status: step.status })),
    ),
    incidents,
  });
  return { text, working: working.length };
}
