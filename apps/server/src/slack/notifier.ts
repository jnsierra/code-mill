import {
  SLACK_STALL_SECONDS,
  SLACK_STATUS_PREFIX,
  parseQuickReplies,
  TERMINAL_FLOW_RUN_STATUSES,
  TERMINAL_RUN_STATUSES,
  escapeSlackText,
  formatSlackDuration,
  fileDeliverySchema,
  questionStepInputSchema,
  type FlowRun,
  type Run,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { access } from 'node:fs/promises';
import { finishFileDelivery, stepFailure } from '../flows/service.js';
import type { ArtifactStore } from '../runs/artifacts.js';
import { readSettings } from '../runs/service.js';
import { SlackRejectedError, type SlackApi } from './api.js';
import type { FilesInThread } from './upload-wait.js';
import { flowRunUrl, runUrl } from './handler.js';
import { buildProgressSnapshot } from './progress.js';
import { quickReplyBlocks, stallBlocks } from './quick.js';
import {
  openQuestionBlocks,
  reflectClosedQuestion,
  updateClosedQuestionMessage,
} from './questions.js';

const { flowRunEvents, flowRunSteps, flowRuns, runArtifacts, runEvents, runs } = schema;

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

function elapsed(start: Date | null, end: Date | null): string {
  if (!start || !end) return '';
  const total = Math.max(0, Math.round((end.getTime() - start.getTime()) / 1000));
  return total < 60 ? `${total} s` : `${Math.floor(total / 60)} min ${total % 60} s`;
}

function seconds(run: Run): string {
  return elapsed(run.startedAt ?? run.claimedAt, run.finishedAt);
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
): Promise<{ text: string; markdown: string; replies: string[] }> {
  const url = runUrl(context.panelUrl, run.projectId, run.id);
  const facts = [
    STATUS_TEXT[run.status] ?? run.status,
    seconds(run),
    run.costUsd === null ? '' : `US$ ${run.costUsd.toFixed(2)}`,
  ].filter((fact) => fact !== '');
  const footer = `${SLACK_STATUS_PREFIX} ${facts.join(' · ')}`;

  let body: string;
  let replies: string[] = [];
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
    // La línea «Respuestas rápidas: a | b» no se muestra: se convierte en botones.
    ({ text: body, replies } = parseQuickReplies(body));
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
    replies,
  };
}

async function report(context: NotifierContext, run: Run, api: SlackApi): Promise<void> {
  if (run.slackChannelId === null || run.slackThreadTs === null) return;
  const channel = run.slackChannelId;
  const threadTs = run.slackThreadTs;
  const { replies, ...final } = await finalMessage(context, run);
  await api.postMessage({ channel, threadTs, ...final });
  if (replies.length > 0) {
    // Botones con las respuestas que el agente propone; si Slack falla, basta con escribirlas.
    await api
      .postBlocks({
        channel,
        threadTs,
        text: `Respuestas rápidas: ${replies.join(', ')}`,
        blocks: quickReplyBlocks(run.id, replies),
      })
      .catch((error: unknown) => {
        context.log.warn(
          { err: error, runId: run.id },
          'slack: no se pudieron publicar los botones',
        );
      });
  }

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
      text: `${SLACK_STATUS_PREFIX} No pude adjuntar ${failed.join(', ')}. Están en el panel: ${runUrl(context.panelUrl, run.projectId, run.id)}`,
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
        // Las ejecuciones de los pasos de un flujo no tienen hilo: del flujo informa el flujo.
        isNotNull(runs.slackThreadTs),
        inArray(runs.status, [...TERMINAL_RUN_STATUSES]),
        isNull(runs.slackReportedAt),
        gt(runs.finishedAt, new Date(Date.now() - REPORT_WINDOW_MS)),
      ),
    )
    .orderBy(asc(runs.finishedAt))
    .limit(10);

  let reported = 0;
  for (const run of pending) {
    // Solo una ejecución suelta lleva hilo, y siempre es de un agente.
    if (run.agentId === null) continue;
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

// ---------- Flujos ----------

/**
 * Lo que un paso tiene que decir en el hilo: una entrega hecha, un paso que falló o una
 * pregunta que se cerró (respondida, vencida o cancelada).
 */
const stepHasNotice = or(
  and(eq(flowRunSteps.type, 'delivery'), eq(flowRunSteps.status, 'succeeded')),
  and(ne(flowRunSteps.type, 'question'), inArray(flowRunSteps.status, ['failed', 'timed_out'])),
  and(eq(flowRunSteps.type, 'question'), ne(flowRunSteps.status, 'running')),
);

const pendingStepNotice = (since: Date) =>
  and(stepHasNotice, isNull(flowRunSteps.slackReportedAt), gt(flowRunSteps.finishedAt, since));

/**
 * Publica en el hilo de cada flujo nacido en Slack lo que sus pasos dejaron por decir: el texto
 * de cada Entrega, el aviso de cada paso que falló, con su nombre, y el cierre de cada pregunta
 * (su mensaje pierde los botones y dice qué se eligió y quién). Va en el orden en que
 * terminaron; si Slack falla con uno, los siguientes de ese flujo esperan a la otra pasada.
 * Devuelve cuántos publicó.
 */
export async function reportFlowSteps(context: NotifierContext): Promise<number> {
  const pending = await context.db
    .select({
      step: flowRunSteps,
      agentId: flowRuns.agentId,
      channel: flowRuns.slackChannelId,
      threadTs: flowRuns.slackThreadTs,
    })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .where(
      and(
        isNotNull(flowRuns.slackThreadTs),
        pendingStepNotice(new Date(Date.now() - REPORT_WINDOW_MS)),
      ),
    )
    .orderBy(asc(flowRunSteps.finishedAt), asc(flowRunSteps.createdAt), asc(flowRunSteps.id))
    .limit(20);

  let reported = 0;
  const stuck = new Set<string>();
  for (const { step, agentId, channel, threadTs } of pending) {
    if (channel === null || threadTs === null || stuck.has(step.flowRunId)) continue;
    const api = await context.apiFor(agentId);
    if (!api) {
      stuck.add(step.flowRunId); // sin tokens: se reintenta mientras dure la ventana
      continue;
    }
    if (step.type === 'question') {
      if (await reflectClosedQuestion(context, api, step, { channel, threadTs })) reported += 1;
      else stuck.add(step.flowRunId);
      continue;
    }
    let text: string;
    if (step.status === 'succeeded') {
      const delivered = (step.output as { text?: unknown } | null)?.text;
      text = typeof delivered === 'string' ? delivered.trim() : '';
    } else {
      text = `${SLACK_STATUS_PREFIX} ${escapeSlackText(stepFailure(step))}`;
    }
    // Se marca antes de publicar: si dos pasadas coinciden, solo una publica.
    const [claimed] = await context.db
      .update(flowRunSteps)
      .set({ slackReportedAt: new Date() })
      .where(and(eq(flowRunSteps.id, step.id), isNull(flowRunSteps.slackReportedAt)))
      .returning({ id: flowRunSteps.id });
    if (!claimed) continue;
    if (text === '') continue; // una entrega sin nada que decir
    try {
      await api.postMessage({ channel, threadTs, text });
      reported += 1;
    } catch (error) {
      context.log.warn(
        { err: error, flowRunId: step.flowRunId, step: step.stepKey },
        'slack: no se pudo publicar el aviso de un paso',
      );
      await context.db
        .update(flowRunSteps)
        .set({ slackReportedAt: null })
        .where(eq(flowRunSteps.id, step.id));
      stuck.add(step.flowRunId);
    }
  }
  return reported;
}

/**
 * Publica en su hilo las preguntas abiertas que aún no salieron, con un botón por opción, y
 * guarda qué mensaje es para poder actualizarlo al cerrarla. Espera a que haya salido lo que los
 * pasos anteriores tenían que decir. Devuelve cuántas publicó.
 */
export async function reportOpenQuestions(context: NotifierContext): Promise<number> {
  const since = new Date(Date.now() - REPORT_WINDOW_MS);
  const pending = await context.db
    .select({
      step: flowRunSteps,
      agentId: flowRuns.agentId,
      channel: flowRuns.slackChannelId,
      threadTs: flowRuns.slackThreadTs,
    })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .where(
      and(
        isNotNull(flowRuns.slackThreadTs),
        eq(flowRunSteps.type, 'question'),
        eq(flowRunSteps.status, 'running'),
        isNull(flowRunSteps.slackAskedAt),
      ),
    )
    .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.id))
    .limit(20);

  let reported = 0;
  for (const { step, agentId, channel, threadTs } of pending) {
    if (channel === null || threadTs === null) continue;
    const input = questionStepInputSchema.safeParse(step.input);
    if (!input.success) continue; // el motor siempre la guarda con esta forma
    const [earlier] = await context.db
      .select({ id: flowRunSteps.id })
      .from(flowRunSteps)
      .where(and(eq(flowRunSteps.flowRunId, step.flowRunId), pendingStepNotice(since)))
      .limit(1);
    if (earlier) continue;
    const api = await context.apiFor(agentId);
    if (!api) continue; // sin tokens: se reintenta mientras la pregunta siga abierta
    // Se marca antes de publicar: si dos pasadas coinciden, solo una publica.
    const [claimed] = await context.db
      .update(flowRunSteps)
      .set({ slackAskedAt: new Date() })
      .where(
        and(
          eq(flowRunSteps.id, step.id),
          eq(flowRunSteps.status, 'running'),
          isNull(flowRunSteps.slackAskedAt),
        ),
      )
      .returning({ id: flowRunSteps.id });
    if (!claimed) continue;
    try {
      const { ts } = await api.postBlocks({
        channel,
        threadTs,
        text: input.data.text,
        blocks: openQuestionBlocks(step.id, input.data),
      });
      const [saved] = await context.db
        .update(flowRunSteps)
        .set({ slackMessageTs: ts })
        .where(eq(flowRunSteps.id, step.id))
        .returning();
      reported += 1;
      // Si la respondieron por texto mientras se publicaba y su cierre ya se avisó, el mensaje
      // recién publicado no puede quedarse con los botones.
      if (saved && saved.status !== 'running' && saved.slackReportedAt !== null) {
        await updateClosedQuestionMessage(api, saved, channel, ts).catch((error: unknown) => {
          context.log.warn(
            { err: error, flowRunId: step.flowRunId, step: step.stepKey },
            'slack: no se pudo actualizar el mensaje de una pregunta',
          );
        });
      }
    } catch (error) {
      context.log.warn(
        { err: error, flowRunId: step.flowRunId, step: step.stepKey },
        'slack: no se pudo publicar una pregunta',
      );
      await context.db
        .update(flowRunSteps)
        .set({ slackAskedAt: null })
        .where(eq(flowRunSteps.id, step.id));
    }
  }
  return reported;
}

/** Lo que significa para la persona el código con el que Slack rechazó unos archivos. */
const UPLOAD_REJECTIONS: Record<string, string> = {
  file_too_large: 'un archivo pesa más de lo que Slack admite',
  file_upload_size_restricted: 'un archivo pesa más de lo que este Slack admite',
  storage_limit_reached: 'el espacio de Slack no tiene almacenamiento libre',
  blocked_file_type: 'el tipo de archivo está bloqueado en este Slack',
  missing_scope: 'a la app de Slack del agente le falta el permiso files:write',
  not_in_channel: 'el agente no está en el canal',
  channel_not_found: 'Slack no encuentra el canal',
  is_archived: 'el canal está archivado',
  thread_not_found: 'Slack no encuentra el hilo',
};

/**
 * Aviso para la bitácora cuando Slack aceptó los archivos pero su mensaje no se vio en el hilo
 * antes de seguir: lo que el flujo publique después (su final) puede salir antes que ellos.
 */
export function filesNotSeenWarning(inThread: Exclude<FilesInThread, 'shown'>): string {
  const why: Record<typeof inThread, string> = {
    timeout: 'Slack no mostró el mensaje de archivos en el hilo dentro de la espera',
    unreadable: 'no se pudo leer el hilo para ver el mensaje de archivos',
    no_ids:
      'Slack no devolvió los ids de los archivos subidos, así que no se pudo esperar su mensaje',
  };
  return `${why[inThread]}: los archivos se entregaron, pero el aviso final puede salir antes que ellos.`;
}

/**
 * Sube al hilo los archivos de las Entregas de archivos abiertas y cierra cada paso con lo que
 * pasó (`finishFileDelivery`): bien si Slack los recibió, fallido si los rechazó o si alguno ya
 * no está en disco. Van todos en un solo mensaje, con el texto del paso: no queda una entrega a
 * medias. Un error pasajero (red, Slack caído, sin tokens) se reintenta en la pasada siguiente,
 * hasta que el motor dé la entrega por vencida. Espera a que haya salido lo que los pasos
 * anteriores tenían que decir. Devuelve cuántas publicó.
 */
export async function reportFileDeliveries(context: NotifierContext): Promise<number> {
  const since = new Date(Date.now() - REPORT_WINDOW_MS);
  const pending = await context.db
    .select({
      step: flowRunSteps,
      agentId: flowRuns.agentId,
      channel: flowRuns.slackChannelId,
      threadTs: flowRuns.slackThreadTs,
    })
    .from(flowRunSteps)
    .innerJoin(flowRuns, eq(flowRuns.id, flowRunSteps.flowRunId))
    .where(
      and(
        isNotNull(flowRuns.slackThreadTs),
        eq(flowRunSteps.type, 'delivery'),
        eq(flowRunSteps.status, 'running'),
        isNull(flowRunSteps.slackAskedAt),
      ),
    )
    .orderBy(asc(flowRunSteps.createdAt), asc(flowRunSteps.id))
    .limit(10);

  let reported = 0;
  for (const { step, agentId, channel, threadTs } of pending) {
    if (channel === null || threadTs === null) continue;
    const delivery = fileDeliverySchema.safeParse(step.input);
    if (!delivery.success) continue; // el motor siempre la guarda con esta forma
    const [earlier] = await context.db
      .select({ id: flowRunSteps.id })
      .from(flowRunSteps)
      .where(and(eq(flowRunSteps.flowRunId, step.flowRunId), pendingStepNotice(since)))
      .limit(1);
    if (earlier) continue;
    const api = await context.apiFor(agentId);
    if (!api) continue; // sin tokens: se reintenta hasta que la entrega venza
    // Se marca antes de publicar: si dos pasadas coinciden, solo una sube los archivos.
    const [claimed] = await context.db
      .update(flowRunSteps)
      .set({ slackAskedAt: new Date() })
      .where(
        and(
          eq(flowRunSteps.id, step.id),
          eq(flowRunSteps.status, 'running'),
          isNull(flowRunSteps.slackAskedAt),
        ),
      )
      .returning({ id: flowRunSteps.id });
    if (!claimed) continue;

    const where = { flowRunId: step.flowRunId, step: step.stepKey };
    let failure: string | null = null;
    let inThread: FilesInThread = 'shown';
    try {
      const files: { filename: string; path: string }[] = [];
      for (const file of delivery.data.files) {
        const [stored] = await context.db
          .select({ storageKey: runArtifacts.storageKey })
          .from(runArtifacts)
          .where(eq(runArtifacts.id, file.artifactId));
        if (!stored) throw Object.assign(new Error(`falta ${file.name}`), { code: 'ENOENT' });
        const path = context.artifacts.pathOf(stored.storageKey);
        await access(path);
        files.push({ filename: file.name, path });
      }
      ({ inThread } = await api.uploadFiles({
        channel,
        threadTs,
        text: delivery.data.text,
        files,
      }));
    } catch (error) {
      if (error instanceof SlackRejectedError) {
        const reason = Object.hasOwn(UPLOAD_REJECTIONS, error.reason)
          ? UPLOAD_REJECTIONS[error.reason]
          : undefined;
        failure = `Slack rechazó los archivos (${reason === undefined ? error.reason : `${reason}; ${error.reason}`}): no se publicó ninguno`;
      } else if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        failure =
          'Un archivo de la entrega ya no está guardado en el servidor: no se publicó ninguno';
      } else {
        context.log.warn({ err: error, ...where }, 'slack: no se pudieron subir los archivos');
        await context.db
          .update(flowRunSteps)
          .set({ slackAskedAt: null })
          .where(and(eq(flowRunSteps.id, step.id), eq(flowRunSteps.status, 'running')));
        continue;
      }
      context.log.warn({ err: error, ...where }, 'slack: la entrega de archivos falló');
    }
    await finishFileDelivery(
      context.db,
      step.id,
      failure === null
        ? { ok: true, ...(inThread === 'shown' ? {} : { warning: filesNotSeenWarning(inThread) }) }
        : { ok: false, error: failure },
    );
    if (failure === null) reported += 1;
  }
  return reported;
}

// ---------- Informe de avance ----------

/**
 * Avisa en el hilo de un flujo cuando un paso lleva mucho en marcha (`SLACK_STALL_SECONDS`, y de
 * nuevo por cada múltiplo): el avance y dos botones, seguir esperando o cancelar. Cada aviso
 * queda como evento `stall_alert` del flujo, que es lo que evita repetirlo. Devuelve cuántos
 * publicó.
 */
export async function reportStalledSteps(context: NotifierContext): Promise<number> {
  const now = new Date();
  const flows = await context.db
    .select()
    .from(flowRuns)
    .where(and(isNotNull(flowRuns.slackThreadTs), eq(flowRuns.status, 'running')))
    .limit(20);
  let reported = 0;
  for (const flowRun of flows) {
    if (flowRun.slackChannelId === null || flowRun.slackThreadTs === null) continue;
    const steps = await context.db
      .select()
      .from(flowRunSteps)
      .where(
        and(
          eq(flowRunSteps.flowRunId, flowRun.id),
          eq(flowRunSteps.status, 'running'),
          isNotNull(flowRunSteps.runId),
        ),
      );
    for (const step of steps) {
      const elapsed = (now.getTime() - step.createdAt.getTime()) / 1000;
      if (elapsed < SLACK_STALL_SECONDS) continue;
      const earlier = await context.db
        .select({ id: flowRunEvents.id })
        .from(flowRunEvents)
        .where(
          and(
            eq(flowRunEvents.flowRunId, flowRun.id),
            eq(flowRunEvents.type, 'stall_alert'),
            sql`${flowRunEvents.payload}->>'stepId' = ${step.id}`,
          ),
        );
      if (elapsed < SLACK_STALL_SECONDS * (earlier.length + 1)) continue;
      const api = await context.apiFor(flowRun.agentId);
      if (!api) continue;
      // Se marca antes de publicar: si dos pasadas coinciden, la segunda ya ve el aviso.
      const [event] = await context.db
        .insert(flowRunEvents)
        .values({ flowRunId: flowRun.id, type: 'stall_alert', payload: { stepId: step.id } })
        .returning({ id: flowRunEvents.id });
      try {
        const snapshot = await buildProgressSnapshot(context.db, flowRun, now);
        const text = `${snapshot.text}\n\n⏳ Hay un paso que lleva más de ${formatSlackDuration(SLACK_STALL_SECONDS * (earlier.length + 1))} en marcha. ¿Qué hago?`;
        await api.postBlocks({
          channel: flowRun.slackChannelId,
          threadTs: flowRun.slackThreadTs,
          text,
          blocks: stallBlocks(flowRun.id, text),
        });
        reported += 1;
      } catch (error) {
        context.log.warn(
          { err: error, flowRunId: flowRun.id },
          'slack: no se pudo publicar el aviso de atasco',
        );
        if (event) await context.db.delete(flowRunEvents).where(eq(flowRunEvents.id, event.id));
      }
    }
  }
  return reported;
}

/**
 * Deja en el hilo de cada flujo en marcha nacido en Slack un informe de avance cuando ya pasó
 * el intervalo del ajuste `slack_progress_seconds` desde el anterior (o desde que se lanzó): qué
 * paso corre, cuánto lleva, cuántos terminaron, el costo y lo último que hizo el agente. No
 * informa mientras el flujo espera a una persona, ni si lo único abierto no usa runner. Con el
 * ajuste en 0 no publica nada. Devuelve cuántos publicó.
 */
export async function reportFlowProgress(context: NotifierContext): Promise<number> {
  const { slack_progress_seconds: interval } = await readSettings(context.db);
  if (interval <= 0) return 0;
  const now = new Date();
  const due = new Date(now.getTime() - interval * 1000);
  const isDue = or(
    and(isNull(flowRuns.slackProgressAt), lt(flowRuns.createdAt, due)),
    lt(flowRuns.slackProgressAt, due),
  );
  const pending = await context.db
    .select()
    .from(flowRuns)
    .where(and(isNotNull(flowRuns.slackThreadTs), eq(flowRuns.status, 'running'), isDue))
    .orderBy(asc(flowRuns.createdAt))
    .limit(10);

  let reported = 0;
  for (const flowRun of pending) {
    if (flowRun.slackChannelId === null || flowRun.slackThreadTs === null) continue;
    const rows = await context.db
      .select({ step: flowRunSteps, run: runs })
      .from(flowRunSteps)
      .leftJoin(runs, eq(runs.id, flowRunSteps.runId))
      .where(eq(flowRunSteps.flowRunId, flowRun.id));
    const working = rows.filter(({ step, run }) => step.status === 'running' && run !== null);
    if (working.length === 0) continue; // solo preguntas o entregas: no hay avance que contar
    const api = await context.apiFor(flowRun.agentId);
    if (!api) continue;
    // Se marca antes de publicar: si dos pasadas coinciden, solo una informa.
    const [claimed] = await context.db
      .update(flowRuns)
      .set({ slackProgressAt: now })
      .where(and(eq(flowRuns.id, flowRun.id), eq(flowRuns.status, 'running'), isDue))
      .returning({ id: flowRuns.id });
    if (!claimed) continue;
    try {
      const snapshot = await buildProgressSnapshot(context.db, flowRun, now);
      await api.postMessage({
        channel: flowRun.slackChannelId,
        threadTs: flowRun.slackThreadTs,
        text: snapshot.text,
      });
      reported += 1;
    } catch (error) {
      context.log.warn(
        { err: error, flowRunId: flowRun.id },
        'slack: no se pudo publicar el informe de avance',
      );
      // Se devuelve la marca anterior: la pasada siguiente lo intenta otra vez.
      await context.db
        .update(flowRuns)
        .set({ slackProgressAt: flowRun.slackProgressAt })
        .where(eq(flowRuns.id, flowRun.id));
    }
  }
  return reported;
}

const FLOW_STATUS_TEXT: Partial<Record<FlowRun['status'], string>> = {
  succeeded: 'Flujo terminado',
  failed: 'Flujo fallido',
  cancelled: 'Flujo cancelado',
  timed_out: 'Flujo: tiempo agotado',
};

/** Aviso final de un flujo: estado, duración, costo total y enlace a su vista. */
async function flowFinalMessage(
  context: NotifierContext,
  flowRun: FlowRun,
): Promise<{ text: string; markdown: string }> {
  const url = flowRunUrl(context.panelUrl, flowRun.projectId, flowRun.id);
  const facts = [
    FLOW_STATUS_TEXT[flowRun.status] ?? flowRun.status,
    elapsed(flowRun.createdAt, flowRun.finishedAt),
    flowRun.costUsd === null ? '' : `US$ ${flowRun.costUsd.toFixed(2)}`,
  ].filter((fact) => fact !== '');
  const footer = `${SLACK_STATUS_PREFIX} ${facts.join(' · ')}`;

  // El motivo se dice una sola vez: si ya salió el aviso del paso que falló, no se repite.
  let body = '';
  if (flowRun.error !== null && flowRun.status !== 'succeeded' && flowRun.status !== 'cancelled') {
    const [told] = await context.db
      .select({ id: flowRunSteps.id })
      .from(flowRunSteps)
      .where(
        and(
          eq(flowRunSteps.flowRunId, flowRun.id),
          inArray(flowRunSteps.status, ['failed', 'timed_out']),
          isNotNull(flowRunSteps.slackReportedAt),
        ),
      )
      .limit(1);
    if (!told) body = `${flowRun.error}\n\n`;
  }
  return {
    text: `${body}${footer} · ${url}`,
    markdown: `${body}${footer} · [ver detalle](${url})`,
  };
}

/**
 * Publica el final de los flujos nacidos en Slack que aún no lo tienen. Espera a que hayan
 * salido las entregas y los avisos de sus pasos, para que el final sea lo último del hilo.
 * Devuelve cuántos publicó.
 */
export async function reportFinishedFlowRuns(context: NotifierContext): Promise<number> {
  const since = new Date(Date.now() - REPORT_WINDOW_MS);
  const pending = await context.db
    .select()
    .from(flowRuns)
    .where(
      and(
        isNotNull(flowRuns.slackThreadTs),
        inArray(flowRuns.status, [...TERMINAL_FLOW_RUN_STATUSES]),
        isNull(flowRuns.slackReportedAt),
        gt(flowRuns.finishedAt, since),
      ),
    )
    .orderBy(asc(flowRuns.finishedAt))
    .limit(10);

  let reported = 0;
  for (const flowRun of pending) {
    if (flowRun.slackChannelId === null || flowRun.slackThreadTs === null) continue;
    const [waiting] = await context.db
      .select({ id: flowRunSteps.id })
      .from(flowRunSteps)
      .where(and(eq(flowRunSteps.flowRunId, flowRun.id), pendingStepNotice(since)))
      .limit(1);
    if (waiting) continue;
    const api = await context.apiFor(flowRun.agentId);
    if (!api) continue;
    const [claimed] = await context.db
      .update(flowRuns)
      .set({ slackReportedAt: new Date() })
      .where(and(eq(flowRuns.id, flowRun.id), isNull(flowRuns.slackReportedAt)))
      .returning({ id: flowRuns.id });
    if (!claimed) continue;
    try {
      await api.postMessage({
        channel: flowRun.slackChannelId,
        threadTs: flowRun.slackThreadTs,
        ...(await flowFinalMessage(context, flowRun)),
      });
      reported += 1;
    } catch (error) {
      context.log.warn(
        { err: error, flowRunId: flowRun.id },
        'slack: no se pudo publicar el final de un flujo',
      );
      await context.db
        .update(flowRuns)
        .set({ slackReportedAt: null })
        .where(eq(flowRuns.id, flowRun.id));
    }
  }
  return reported;
}

/**
 * Una pasada completa: finales de ejecuciones sueltas, avisos de pasos, entregas de archivos,
 * preguntas abiertas, informes de avance y finales de flujos.
 */
export async function reportToSlack(context: NotifierContext): Promise<void> {
  await reportFinishedRuns(context);
  await reportFlowSteps(context);
  await reportFileDeliveries(context);
  await reportOpenQuestions(context);
  await reportFlowProgress(context);
  await reportStalledSteps(context);
  await reportFinishedFlowRuns(context);
}
