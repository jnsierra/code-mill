import { SLACK_STATUS_PREFIX, TERMINAL_RUN_STATUSES, type Run } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { ArtifactStore } from '../runs/artifacts.js';
import type { SlackApi } from './api.js';
import { runUrl } from './handler.js';

const { runArtifacts, runEvents, runs } = schema;

/** Pasado este tiempo desde que terminó, ya no se intenta publicar el final. */
const REPORT_WINDOW_MS = 60 * 60 * 1000;
/** Slack admite 12 000 caracteres de Markdown por mensaje. */
const MAX_ANSWER_CHARS = 11_000;
const MAX_ARTIFACTS = 10;

export interface NotifierContext {
  db: Db;
  artifacts: ArtifactStore;
  panelUrl: string;
  /** Cliente de Slack del agente, o `null` si hoy no tiene tokens utilizables. */
  apiFor: (agentId: string) => Promise<SlackApi | null>;
  log: { warn(data: object, message: string): void };
}

function seconds(run: Run): string {
  const start = run.startedAt ?? run.claimedAt;
  if (!start || !run.finishedAt) return '';
  const total = Math.max(0, Math.round((run.finishedAt.getTime() - start.getTime()) / 1000));
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${total % 60} s`;
}

const STATUS_TEXT: Partial<Record<Run['status'], string>> = {
  succeeded: 'Terminada',
  failed: 'Falló',
  cancelled: 'Cancelada',
  timed_out: 'Tiempo agotado',
};

/** Texto del final de una ejecución: la respuesta del agente o por qué no la hay. */
async function finalMessage(
  context: NotifierContext,
  run: Run,
): Promise<{ text: string; markdown: string }> {
  const url = runUrl(context.panelUrl, run.id);
  const facts = [
    STATUS_TEXT[run.status] ?? run.status,
    seconds(run),
    run.costUsd === null ? '' : `US$ ${run.costUsd.toFixed(2)}`,
  ].filter((fact) => fact !== '');
  const footer = `${SLACK_STATUS_PREFIX} ${facts.join(' · ')}`;

  let body: string;
  if (run.status === 'succeeded') {
    // Un motor puede dar más de una respuesta (por ejemplo, al esperar una tarea en segundo
    // plano): la que vale es la última.
    const [result] = await context.db
      .select({ payload: runEvents.payload })
      .from(runEvents)
      .where(and(eq(runEvents.runId, run.id), eq(runEvents.type, 'result')))
      .orderBy(desc(runEvents.seq))
      .limit(1);
    const answer = (result?.payload as { text?: unknown } | undefined)?.text;
    body = typeof answer === 'string' && answer.trim() !== '' ? answer.trim() : '(sin respuesta)';
    if (body.length > MAX_ANSWER_CHARS) {
      body = `${body.slice(0, MAX_ANSWER_CHARS)}…\n\n(La respuesta completa está en el panel.)`;
    }
  } else if (run.status === 'cancelled') {
    body = 'Ejecución cancelada.';
  } else {
    body = run.error ?? 'La ejecución no terminó bien.';
  }
  return {
    text: `${body}\n\n${footer} · ${url}`,
    markdown: `${body}\n\n${footer} · [ver detalle](${url})`,
  };
}

async function report(context: NotifierContext, run: Run, api: SlackApi): Promise<void> {
  if (run.slackChannelId === null || run.slackThreadTs === null) return;
  const channel = run.slackChannelId;
  const threadTs = run.slackThreadTs;
  await api.postMessage({ channel, threadTs, ...(await finalMessage(context, run)) });

  const files = await context.db
    .select({ name: runArtifacts.name, storageKey: runArtifacts.storageKey })
    .from(runArtifacts)
    .where(eq(runArtifacts.runId, run.id))
    .orderBy(asc(runArtifacts.name))
    .limit(MAX_ARTIFACTS);
  const failed: string[] = [];
  for (const file of files) {
    try {
      await api.uploadFile({
        channel,
        threadTs,
        filename: file.name,
        path: context.artifacts.pathOf(file.storageKey),
      });
    } catch (error) {
      failed.push(file.name);
      context.log.warn({ err: error, runId: run.id }, 'slack: no se pudo subir un artefacto');
    }
  }
  if (failed.length > 0) {
    await api.postMessage({
      channel,
      threadTs,
      text: `${SLACK_STATUS_PREFIX} No pude adjuntar ${failed.join(', ')}. Están en el panel: ${runUrl(context.panelUrl, run.id)}`,
    });
  }
}

/**
 * Publica en su hilo el final de las ejecuciones de Slack que aún no lo tienen. Se llama cada
 * pocos segundos. Devuelve cuántas publicó.
 */
export async function reportFinishedRuns(context: NotifierContext): Promise<number> {
  const pending = await context.db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.origin, 'slack'),
        inArray(runs.status, [...TERMINAL_RUN_STATUSES]),
        isNull(runs.slackReportedAt),
        gt(runs.finishedAt, new Date(Date.now() - REPORT_WINDOW_MS)),
      ),
    )
    .orderBy(asc(runs.finishedAt))
    .limit(10);

  let reported = 0;
  for (const run of pending) {
    const api = await context.apiFor(run.agentId);
    if (!api) continue; // sin tokens: se reintenta mientras dure la ventana
    // Se marca antes de publicar: si dos pasadas coinciden, solo una publica.
    const [claimed] = await context.db
      .update(runs)
      .set({ slackReportedAt: new Date() })
      .where(and(eq(runs.id, run.id), isNull(runs.slackReportedAt)))
      .returning({ id: runs.id });
    if (!claimed) continue;
    try {
      await report(context, run, api);
      reported += 1;
    } catch (error) {
      context.log.warn({ err: error, runId: run.id }, 'slack: no se pudo publicar el final');
      await context.db.update(runs).set({ slackReportedAt: null }).where(eq(runs.id, run.id));
    }
  }
  return reported;
}
