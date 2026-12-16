import {
  FLOW_FEEDBACK_LIMITS,
  flowRunFeedbackListResponseSchema,
  flowRunFeedbackResponseSchema,
  isTerminalRunStatus,
  type FlowFeedbackReport as Report,
  type FlowRunFeedbackView,
  type RunStatus,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiRequest, errorMessage } from './api.js';
import { formatDate } from './lib/files.js';
import { CAUSE_LABELS, PIECE_LABELS, lostStepLabel } from './lib/flow-feedback.js';
import { formatCost } from './lib/runs.js';
import { Loading } from './Loading.js';
import { StatusBadge } from './StatusBadge.js';
import { useCanOperate } from './session.js';
import { useProjectScope } from './project.js';

export const feedbackKey = (flowRunId: string) => ['flow-run-feedback', flowRunId] as const;

interface Props {
  flowRunId: string;
  finished: boolean;
}

/**
 * Feedback de una corrida terminada: la persona dice qué esperaba y qué se entregó, y un agente
 * deja un informe con la causa, sugerencias y predicciones. El informe solo sugiere.
 */
export function FlowRunFeedback({ flowRunId, finished }: Props) {
  const scope = useProjectScope();
  const canOperate = useCanOperate();
  const client = useQueryClient();
  const [expected, setExpected] = useState('');
  const [delivered, setDelivered] = useState('');

  const list = useQuery({
    queryKey: scope.key(...feedbackKey(flowRunId)),
    queryFn: () =>
      apiRequest(scope.api(`/flow-runs/${flowRunId}/feedback`), {
        schema: flowRunFeedbackListResponseSchema,
      }),
    // Mientras el analista trabaja, se vuelve a preguntar hasta que su ejecución termine.
    refetchInterval: (query) =>
      query.state.data?.feedback.some((item) => !isTerminalRunStatus(item.runStatus as RunStatus))
        ? 3000
        : false,
  });

  const ask = useMutation({
    mutationFn: () =>
      apiRequest(scope.api(`/flow-runs/${flowRunId}/feedback`), {
        method: 'POST',
        body: { expected, delivered },
        schema: flowRunFeedbackResponseSchema,
      }),
    onSuccess: async () => {
      setExpected('');
      setDelivered('');
      await client.invalidateQueries({ queryKey: scope.key(...feedbackKey(flowRunId)) });
    },
  });

  const items = list.data?.feedback ?? [];
  const working = items.some((item) => !isTerminalRunStatus(item.runStatus as RunStatus));
  if (!finished && items.length === 0) return null;

  return (
    <section className="card stack" aria-labelledby="feedback-titulo">
      <h2 id="feedback-titulo">Feedback de la entrega</h2>
      <p className="muted">
        Di qué esperabas y qué se entregó. Un agente revisa la ejecución completa y deja un informe:
        en qué paso se perdió el resultado, por qué, y qué cambiar para la siguiente. El informe
        solo sugiere; los cambios los hace una persona.
      </p>
      {canOperate && finished && (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            ask.mutate();
          }}
        >
          <label>
            ¿Qué esperabas?
            <textarea
              required
              rows={3}
              maxLength={FLOW_FEEDBACK_LIMITS.maxExpected}
              placeholder="Por ejemplo: la pantalla de movimientos igual al diseño, con el filtro por fecha"
              value={expected}
              onChange={(event) => {
                setExpected(event.target.value);
              }}
            />
          </label>
          <label>
            ¿Qué se entregó?
            <textarea
              required
              rows={3}
              maxLength={FLOW_FEEDBACK_LIMITS.maxDelivered}
              placeholder="Por ejemplo: la pantalla existe, pero con otros colores y sin el filtro"
              value={delivered}
              onChange={(event) => {
                setDelivered(event.target.value);
              }}
            />
          </label>
          {ask.error != null && (
            <p className="notice error" role="alert">
              {errorMessage(ask.error)}
            </p>
          )}
          <div className="toolbar">
            <button
              type="submit"
              className="button primary"
              disabled={
                ask.isPending || working || expected.trim() === '' || delivered.trim() === ''
              }
            >
              Pedir informe
            </button>
            {working && <span className="muted">Hay un análisis en curso.</span>}
          </div>
        </form>
      )}
      {list.isPending && <Loading label="Cargando feedback…" rows={1} />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {[...items].reverse().map((item) => (
        <FlowFeedbackCard key={item.id} item={item} />
      ))}
    </section>
  );
}

/** Un feedback con su informe, o con el motivo por el que todavía no lo hay. */
export function FlowFeedbackCard({ item }: { item: FlowRunFeedbackView }) {
  const scope = useProjectScope();
  const status = item.runStatus as RunStatus;
  const done = isTerminalRunStatus(status);
  return (
    <article className="card stack feedback-card">
      <div className="toolbar">
        <StatusBadge status={status} />
        <span className="cell-sub">
          {formatDate(item.createdAt)}
          {item.createdByEmail !== null && ` · ${item.createdByEmail}`}
          {item.costUsd !== null && ` · ${formatCost(item.costUsd)}`}
        </span>
        <Link to={scope.to(`/ejecuciones/${item.analysisRunId}`)} className="cell-sub">
          Ver ejecución del análisis
        </Link>
      </div>
      <dl className="feedback-said">
        <div>
          <dt className="label-caps">Se esperaba</dt>
          <dd>{item.expected}</dd>
        </div>
        <div>
          <dt className="label-caps">Se entregó</dt>
          <dd>{item.delivered}</dd>
        </div>
      </dl>
      {!done && (
        <p className="notice info" role="status">
          El analista está revisando la ejecución. Puede tardar varios minutos.
        </p>
      )}
      {item.reportProblem !== null && (
        <p className="notice warn" role="status">
          {item.reportProblem}
        </p>
      )}
      {item.report !== null && <FlowFeedbackReport report={item.report} />}
    </article>
  );
}

function TextList({ title, items }: { title: string; items: readonly string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="feedback-block">
      <h3>{title}</h3>
      <ul>
        {items.map((text, index) => (
          <li key={index}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

/**
 * El informe, campo por campo. Todo es texto que escribió un agente: va como texto de React,
 * nunca como HTML ni como Markdown, y de él no sale ningún enlace.
 */
export function FlowFeedbackReport({ report }: { report: Report }) {
  return (
    <div className="stack feedback-report">
      <div className="feedback-block">
        <h3>Qué falló</h3>
        <p>{report.sintoma}</p>
      </div>
      <div className="feedback-block">
        <h3>Dónde se perdió</h3>
        {report.pasoPerdido === null ? (
          <p className="muted">No se pudo ubicar un paso.</p>
        ) : (
          <p>
            <span className="mono">{lostStepLabel(report.pasoPerdido)}</span>:{' '}
            {report.pasoPerdido.explicacion}
          </p>
        )}
      </div>
      <div className="feedback-block">
        <h3>Causa</h3>
        <p>
          <span className="feedback-tag">{CAUSE_LABELS[report.causa.tipo]}</span>
        </p>
        <p>{report.causa.explicacion}</p>
        {report.causa.evidencia.length > 0 && (
          <ul className="feedback-evidence">
            {report.causa.evidencia.map((item, index) => (
              <li key={index}>
                <span className="cell-sub">{item.donde}</span>
                <blockquote>{item.cita}</blockquote>
              </li>
            ))}
          </ul>
        )}
      </div>
      {report.agravantes.length > 0 && (
        <div className="feedback-block">
          <h3>Lo que agravó</h3>
          <ul>
            {report.agravantes.map((item, index) => (
              <li key={index}>
                {item.que} <span className="cell-sub">{item.evidencia}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="feedback-block">
        <h3>Sugerencias</h3>
        {report.sugerencias.length === 0 ? (
          <p className="muted">El informe no sugiere cambios.</p>
        ) : (
          <ol className="feedback-suggestions">
            {report.sugerencias.map((item, index) => (
              <li key={index}>
                <div className="toolbar">
                  <span className="feedback-tag">{PIECE_LABELS[item.pieza]}</span>
                  <strong className="mono">{item.nombre}</strong>
                </div>
                <p>{item.cambio}</p>
                <p className="cell-sub">{item.porQue}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
      {report.predicciones.length > 0 && (
        <div className="feedback-block">
          <h3>Qué debe verse en la siguiente ejecución</h3>
          <ul>
            {report.predicciones.map((item, index) => (
              <li key={index}>
                {item.que} <span className="cell-sub">Dónde mirar: {item.dondeMirar}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <TextList title="Lo que tienes que decidir tú" items={report.preguntas} />
      <TextList title="No era cosa del flujo" items={report.fueraDelFlujo} />
      <TextList title="Lo que el análisis no pudo ver" items={report.limites} />
    </div>
  );
}
