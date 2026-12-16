import {
  FLOW_STEP_TYPE_LABELS,
  conditionStepOutputSchema,
  fileDeliverySchema,
  flowRunDetailResponseSchema,
  FLOW_RUN_SEARCH_MAX,
  FLOW_RUN_STATUSES,
  flowListResponseSchema,
  flowRunListResponseSchema,
  flowRunResponseSchema,
  flowStepStatusSchema,
  flowRunStatusSchema,
  flowVersionContentSchema,
  isTerminalFlowRunStatus,
  questionStepInputSchema,
  questionStepOutputSchema,
  reviewStepOutputSchema,
  unescapeSlackText,
  type FlowRunEventView,
  type FlowRunStepView,
  type FlowRunSummary,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { apiRequest, errorMessage } from '../api.js';
import { CopyButton } from '../CopyButton.js';
import { FlowRunFeedback } from '../FlowRunFeedback.js';
import { FlowRunTestGuide } from '../FlowRunTestGuide.js';
import { ENGINE_LABELS } from '../EngineLogo.js';
import { FlowGraph, type FlowGraphNodeState } from '../FlowGraph.js';
import { Icon } from '../icons.js';
import { formatDate } from '../lib/files.js';
import { layoutFlowGraph, takenPath } from '../lib/flow-graph.js';
import {
  NO_FLOW_RUN_FILTERS,
  flowRunListQuery,
  hasFlowRunFilters,
  readFlowRunFilters,
  writeFlowRunFilters,
} from '../lib/flow-run-search.js';
import {
  FLOW_RUN_STATUS_LABELS,
  FLOW_STEP_STATUS_TONES,
  flowRunDuration,
  flowRunWritesBranch,
  shownStepStatus,
} from '../lib/flow-runs.js';
import { ORIGIN_LABELS, excerpt, formatClock, formatCost, formatDuration } from '../lib/runs.js';
import { Empty, Loading } from '../Loading.js';
import { useCanOperate } from '../session.js';
import { FlowStatusBadge, FlowStepState, Pill, StepStatusBadge } from '../StatusBadge.js';
import { StepFiles } from '../StepFiles.js';
import { Message } from './Message.js';
import { useNow } from './RunsPage.js';
import { useProjectScope } from '../project.js';

export const FLOW_RUNS_KEY = ['flow-runs'] as const;

// ---------- Lista ----------

export function FlowRunsTable({ flowRuns, now }: { flowRuns: FlowRunSummary[]; now: number }) {
  const scope = useProjectScope();
  return (
    <div className="card table-card">
      <table aria-label="Ejecuciones de flujo">
        <thead>
          <tr>
            <th>Flujo</th>
            <th>Caso</th>
            <th>Branch</th>
            <th>Agente</th>
            <th>Estado</th>
            <th className="num">Duración</th>
            <th className="num">Costo</th>
            <th>Creada</th>
          </tr>
        </thead>
        <tbody>
          {flowRuns.map((flowRun) => (
            <tr key={flowRun.id} className="row-link">
              <td>
                <Link className="stretched" to={scope.to(`/ejecuciones/flujos/${flowRun.id}`)}>
                  {flowRun.flowName}
                </Link>
                <span className="cell-sub">
                  {flowRun.id.slice(0, 8)} · v{flowRun.flowVersion}
                </span>
              </td>
              <td className="wrap">
                <span>{excerpt(flowRun.instruction, 80)}</span>
                {flowRun.caseTitle !== null && (
                  <span className="cell-sub wrap">{excerpt(flowRun.caseTitle, 90)}</span>
                )}
              </td>
              <td className="row-action">
                <span className="mono muted">{flowRun.branchName}</span>
                <CopyButton
                  text={flowRun.branchName}
                  className="button quiet small"
                  label="Copiar branch"
                />
              </td>
              <td className="mono muted">{flowRun.agentName}</td>
              <td>
                <FlowStatusBadge status={flowRun.status} />
              </td>
              <td className="num muted">{flowRunDuration(flowRun, now)}</td>
              <td className="num">{formatCost(flowRun.costUsd)}</td>
              <td className="muted">{formatDate(flowRun.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="table-foot">
        {flowRuns.length} {flowRuns.length === 1 ? 'ejecución de flujo' : 'ejecuciones de flujo'} ·
        más recientes primero
      </p>
    </div>
  );
}

export function FlowRunList() {
  const scope = useProjectScope();
  const [params, setParams] = useSearchParams();
  const filters = readFlowRunFilters(params);
  const [text, setText] = useState(filters.q);

  // La búsqueda viaja a la dirección un momento después de dejar de escribir.
  useEffect(() => {
    if (text === filters.q) return;
    const timer = window.setTimeout(() => {
      setParams(writeFlowRunFilters({ ...filters, q: text }), { replace: true });
    }, 300);
    return () => {
      window.clearTimeout(timer);
    };
  }, [text, filters, setParams]);

  const search = flowRunListQuery(filters);
  const list = useQuery({
    queryKey: scope.key(...FLOW_RUNS_KEY, 'list', search),
    queryFn: () =>
      apiRequest(scope.api(`/flow-runs?${search}`), { schema: flowRunListResponseSchema }),
    refetchInterval: 4000,
  });
  const flows = useQuery({
    queryKey: scope.key('flows'),
    queryFn: () => apiRequest(scope.api('/flows'), { schema: flowListResponseSchema }),
  });
  const flowRuns = list.data?.flowRuns ?? [];
  const now = useNow(flowRuns.some((flowRun) => !isTerminalFlowRunStatus(flowRun.status)));
  const filtered = hasFlowRunFilters(filters);
  const change = (changes: Partial<typeof filters>) => {
    setParams(writeFlowRunFilters({ ...filters, ...changes }), { replace: true });
  };

  return (
    <section className="stack">
      <p>
        <Link to="..">← Ejecuciones</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>Ejecuciones de flujo</h1>
          <p className="muted">
            Cada pedido que recorrió, o está recorriendo, los pasos de un flujo. Se lanzan desde
            "Nueva ejecución" con un agente que tiene un flujo asignado.
          </p>
        </div>
      </div>
      <form
        className="card filters"
        aria-label="Filtros"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <label className="grow">
          Buscar caso, branch o id
          <input
            type="search"
            className={text === '' ? undefined : 'active'}
            value={text}
            placeholder="DA-69, code-mill/c69319a8…"
            maxLength={FLOW_RUN_SEARCH_MAX}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
        <label>
          Estado
          <select
            className={filters.status === '' ? undefined : 'active'}
            value={filters.status}
            onChange={(event) => {
              const status = flowRunStatusSchema.safeParse(event.target.value);
              change({ status: status.success ? status.data : '' });
            }}
          >
            <option value="">Todos</option>
            {FLOW_RUN_STATUSES.map((status) => (
              <option key={status} value={status}>
                {FLOW_RUN_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Flujo
          <select
            className={filters.flowId === '' ? undefined : 'active'}
            value={filters.flowId}
            onChange={(event) => {
              change({ flowId: event.target.value });
            }}
          >
            <option value="">Todos</option>
            {(flows.data?.flows ?? []).map((flow) => (
              <option key={flow.id} value={flow.id}>
                {flow.name}
              </option>
            ))}
          </select>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={filters.latestPerCase}
            onChange={(event) => {
              change({ latestPerCase: event.target.checked });
            }}
          />
          Solo la última de cada caso
        </label>
        {filtered && (
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              setText('');
              setParams(writeFlowRunFilters(NO_FLOW_RUN_FILTERS), { replace: true });
            }}
          >
            Quitar filtros
          </button>
        )}
      </form>
      {list.isPending && <Loading label="Cargando ejecuciones de flujo…" rows={5} />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data && flowRuns.length === 0 && filtered && (
        <Empty title="Nada coincide">
          Prueba con otra clave de caso, el branch completo o los primeros caracteres del id.
        </Empty>
      )}
      {list.data && flowRuns.length === 0 && !filtered && (
        <Empty title="Ningún flujo ha corrido">
          Asigna un flujo a un agente y lánzalo desde "Nueva ejecución".
        </Empty>
      )}
      {flowRuns.length > 0 && <FlowRunsTable flowRuns={flowRuns} now={now} />}
    </section>
  );
}

// ---------- Detalle ----------

/** Con `key`, pasar de una ejecución de flujo a otra monta el detalle de cero. */
export function FlowRunDetailRoute() {
  const { id = '' } = useParams();
  const scope = useProjectScope();
  return <FlowRunDetail key={`${scope.id}:${id}`} id={id} />;
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

const ANSWER_SOURCE_TEXT = { button: 'con un botón', text: 'con un texto en el hilo' } as const;

type QuestionView = Pick<
  FlowRunStepView,
  | 'status'
  | 'input'
  | 'output'
  | 'error'
  | 'waitingUntil'
  | 'answeredBySlackUserId'
  | 'answeredBySlackUserName'
>;

/** Una Pregunta: qué se preguntó, cuánto le queda mientras espera y qué se respondió. */
function QuestionResult({ step, now }: { step: QuestionView; now: number }) {
  const input = questionStepInputSchema.safeParse(step.input);
  if (!input.success) {
    return step.error === null ? (
      <span className="muted">—</span>
    ) : (
      <p className="bad-text">{step.error}</p>
    );
  }
  const { text, options, defaultOption } = input.data;
  const labelOf = (value: string) =>
    options.find((option) => option.value === value)?.label ?? value;
  const output = questionStepOutputSchema.safeParse(step.output);
  const left = step.waitingUntil === null ? null : step.waitingUntil.getTime() - now;
  return (
    <div className="stack">
      {/* El texto se guarda escapado para Slack; aquí se muestra tal cual, como texto. */}
      <p>{unescapeSlackText(text)}</p>
      <p className="muted">Opciones: {options.map((option) => option.label).join(' · ')}</p>
      {step.status === 'running' && (
        <p>
          Espera la respuesta en el hilo de Slack
          {left !== null && (left > 0 ? ` · quedan ${formatDuration(left)}` : ' · venciendo…')}
          <span className="cell-sub">
            {defaultOption === undefined
              ? 'Si nadie responde, el flujo queda con el tiempo agotado.'
              : `Si nadie responde, sigue con "${labelOf(defaultOption)}".`}
          </span>
        </p>
      )}
      {step.status === 'succeeded' && output.success && (
        <p>
          Respuesta: <strong>{labelOf(output.data.respuesta)}</strong>{' '}
          <span className="mono muted">({output.data.respuesta})</span>
          <span className="cell-sub">
            {output.data.via === 'default'
              ? 'Nadie respondió a tiempo: se tomó la opción por defecto.'
              : `Respondió ${
                  step.answeredBySlackUserName ?? step.answeredBySlackUserId ?? 'alguien'
                } en Slack${
                  output.data.via === undefined ? '' : ` ${ANSWER_SOURCE_TEXT[output.data.via]}`
                }.`}
          </span>
        </p>
      )}
      {step.status === 'cancelled' && <p className="muted">Se cerró sin respuesta.</p>}
      {step.error !== null && <p className="bad-text">{step.error}</p>}
    </div>
  );
}

/** Las observaciones que recibió la vuelta de un autor, si le llegaron de una Revisión. */
function receivedObservations(input: Record<string, unknown> | null): string[] | null {
  const review = (input as { review?: { observations?: unknown } } | null)?.review;
  const list = review?.observations;
  return Array.isArray(list) ? list.filter((item) => typeof item === 'string') : null;
}

/**
 * Una Revisión: cada vuelta con su veredicto y sus observaciones y, si llegó al máximo todavía
 * con observaciones, la pregunta que hizo en el hilo.
 */
function ReviewResult({ step, now }: { step: FlowRunStepView; now: number }) {
  const scope = useProjectScope();
  return (
    <div className="stack">
      <ol className="rounds" aria-label={`Vueltas de la revisión ${step.key}`}>
        {step.rounds.map((round) => {
          const output = reviewStepOutputSchema.safeParse(round.output);
          return (
            <li key={round.iteration}>
              <p>
                <strong>
                  Vuelta {round.iteration}
                  {step.maxRounds !== null && ` de ${step.maxRounds}`}
                </strong>{' '}
                {round.status === 'running' && (
                  <Pill tone="running" spin>
                    Revisando
                  </Pill>
                )}
                {round.status === 'succeeded' &&
                  output.success &&
                  (output.data.veredicto === 'aprobado' ? (
                    <Pill tone="done">Aprobado</Pill>
                  ) : (
                    <Pill tone="queued" icon="alert">
                      Con observaciones
                    </Pill>
                  ))}
                {round.status !== 'running' && round.status !== 'succeeded' && (
                  <StepStatusBadge status={round.status} />
                )}
                {round.runId !== null && (
                  <>
                    {' '}
                    <Link to={scope.to(`/ejecuciones/${round.runId}`)}>Ver ejecución</Link>
                  </>
                )}
              </p>
              {round.files.length > 0 && <p className="muted">{filesLeft(round.files.length)}</p>}
              {output.success && output.data.observaciones.length > 0 && (
                <ul className="observations">
                  {output.data.observaciones.map((item, index) => (
                    <li key={index}>{item}</li>
                  ))}
                </ul>
              )}
              {round.error !== null && <p className="bad-text">{round.error}</p>}
            </li>
          );
        })}
      </ol>
      {step.reviewQuestion !== null && (
        <div className="stack">
          <p className="muted">
            Llegó al máximo de vueltas con observaciones: preguntó en el hilo si se sigue.
          </p>
          <QuestionResult step={step.reviewQuestion} now={now} />
        </div>
      )}
    </div>
  );
}

/**
 * Una Grabación del branch que cambió lo nativo: lo que se grabó (o no) y la pregunta de si se
 * compilaba en el host, con su respuesta.
 */
function RecordingResult({ step, now }: { step: FlowRunStepView; now: number }) {
  const question = step.reviewQuestion;
  return (
    <div className="stack">
      {step.error !== null && <p className="bad-text">{step.error}</p>}
      {step.output !== null && (
        <details open>
          <summary className="muted">Salida de la grabación</summary>
          <pre className="event-text mono">{json(step.output)}</pre>
        </details>
      )}
      {question !== null && (
        <>
          <p className="muted">
            El branch cambió lo nativo: preguntó en el hilo si se compilaba en el host.
          </p>
          <QuestionResult step={question} now={now} />
        </>
      )}
    </div>
  );
}

const filesLeft = (count: number): string =>
  count === 1 ? 'dejó 1 archivo' : `dejó ${count} archivos`;

/**
 * Una Entrega de archivos: el texto que los acompaña y de qué paso salen. Mientras Slack no
 * los recibe el paso sigue en curso; los archivos se ven debajo, con los de cualquier paso.
 */
function FileDeliveryResult({ step }: { step: FlowRunStepView }) {
  const delivery = fileDeliverySchema.safeParse(step.output ?? step.input);
  return (
    <div className="stack">
      {delivery.success && delivery.data.text !== '' && (
        <p>{unescapeSlackText(delivery.data.text)}</p>
      )}
      {delivery.success && (
        <p className="muted">
          Archivos del paso <span className="mono">{delivery.data.step}</span>
          {step.status === 'running' && ' · esperando a que Slack los reciba'}
          {step.status === 'succeeded' &&
            (step.waitingUntil === null
              ? ' · sin hilo de Slack: quedan aquí'
              : ' · publicados en el hilo')}
        </p>
      )}
      {step.error !== null && <p className="bad-text">{step.error}</p>}
    </div>
  );
}

/** Las vueltas que dio un paso Agente porque una Revisión le devolvió el trabajo. */
function AuthorRounds({ step }: { step: FlowRunStepView }) {
  const scope = useProjectScope();
  return (
    <ol className="rounds" aria-label={`Vueltas del paso ${step.key}`}>
      {step.rounds.map((round) => {
        const observations = receivedObservations(round.input);
        return (
          <li key={round.iteration}>
            <p>
              <strong>Vuelta {round.iteration}</strong> <StepStatusBadge status={round.status} />
              {round.runId !== null && (
                <>
                  {' '}
                  <Link to={scope.to(`/ejecuciones/${round.runId}`)}>Ver ejecución</Link>
                </>
              )}
              <span className="cell-sub">
                {observations === null
                  ? 'Primer trabajo'
                  : `Atendió ${observations.length} ${
                      observations.length === 1 ? 'observación' : 'observaciones'
                    } de la revisión`}
                {round.files.length > 0 && ` · ${filesLeft(round.files.length)}`}
              </span>
            </p>
            {round.error !== null && <p className="bad-text">{round.error}</p>}
          </li>
        );
      })}
    </ol>
  );
}

/** Lo que dejó un paso: su resultado y, debajo, sus archivos. */
function StepResult({ step, now }: { step: FlowRunStepView; now: number }) {
  if (step.files.length === 0) return <StepOutcome step={step} now={now} />;
  return (
    <div className="stack">
      <StepOutcome step={step} now={now} />
      <StepFiles
        files={step.files}
        label={
          step.type === 'delivery'
            ? 'Archivos de la entrega'
            : step.rounds.length > 1
              ? 'Archivos de la última vuelta'
              : 'Archivos que dejó'
        }
      />
    </div>
  );
}

/** Su salida estructurada o, en una Condición, por dónde siguió. */
function StepOutcome({ step, now }: { step: FlowRunStepView; now: number }) {
  if (step.type === 'question') return <QuestionResult step={step} now={now} />;
  if (step.type === 'delivery' && fileDeliverySchema.safeParse(step.input).success) {
    return <FileDeliveryResult step={step} />;
  }
  if (step.type === 'review') return <ReviewResult step={step} now={now} />;
  if (step.type === 'recording' && step.reviewQuestion !== null) {
    return <RecordingResult step={step} now={now} />;
  }
  if (step.rounds.length > 1) {
    return (
      <div className="stack">
        <AuthorRounds step={step} />
        {step.output !== null && (
          <details>
            <summary className="muted">Salida estructurada de la última vuelta</summary>
            <pre className="event-text mono">{json(step.output)}</pre>
          </details>
        )}
      </div>
    );
  }
  if (step.error !== null) return <p className="bad-text">{step.error}</p>;
  if (step.type === 'condition') {
    const taken = conditionStepOutputSchema.safeParse(step.output);
    if (!taken.success) return <span className="muted">—</span>;
    return (
      <p>
        {'value' in taken.data && (
          <>
            Valor <span className="mono">{JSON.stringify(taken.data.value)}</span>:{' '}
          </>
        )}
        {taken.data.branch === 'otherwise'
          ? 'ninguna rama coincide, sigue por la salida por defecto'
          : `rama ${taken.data.branch + 1}`}{' '}
        → <span className="mono">{taken.data.next.join(', ')}</span>
      </p>
    );
  }
  if (step.output === null) {
    return (
      <span className="muted">{step.status === 'succeeded' ? 'Sin salida estructurada' : '—'}</span>
    );
  }
  return (
    <details open>
      <summary className="muted">Salida estructurada</summary>
      <pre className="event-text mono">{json(step.output)}</pre>
    </details>
  );
}

/** El id de la fila de un paso en la tabla: a donde lleva su caja del gráfico. */
export const stepAnchor = (key: string): string => `paso-${key}`;

/** Las vueltas de un paso, si dio más de una (o, en una Revisión, en cuál va de su máximo). */
export function roundsNote(step: Pick<FlowRunStepView, 'type' | 'rounds' | 'maxRounds'>) {
  if (step.type === 'review' && step.maxRounds !== null && step.rounds.length > 0) {
    return `vuelta ${step.rounds.length} de ${step.maxRounds}`;
  }
  return step.rounds.length > 1 ? `${step.rounds.length} vueltas` : null;
}

/**
 * El gráfico de la versión del flujo que corrió, con el estado de cada paso y el camino
 * recorrido. La definición sale de la versión (no cambia nunca); el estado, del mismo sondeo
 * que la tabla, así que se actualiza con ella. La tabla de abajo dice lo mismo en texto.
 */
export function FlowRunGraph(props: {
  flowId: string;
  flowVersion: number;
  steps: FlowRunStepView[];
  flowFinished: boolean;
}) {
  const scope = useProjectScope();
  const { steps, flowFinished } = props;
  const version = useQuery({
    queryKey: scope.key('flows', props.flowId, 'version', props.flowVersion),
    queryFn: () =>
      apiRequest(scope.api(`/flows/${props.flowId}/versions/${props.flowVersion}`), {
        schema: flowVersionContentSchema,
      }),
    staleTime: Infinity, // una versión no cambia nunca
  });
  const definition = version.data?.definition;
  const layout = useMemo(
    () => (definition === undefined ? null : layoutFlowGraph(definition, { withStatus: true })),
    [definition],
  );
  if (version.isPending) return <Loading label="Cargando el gráfico…" rows={2} />;
  if (version.isError || definition === undefined || layout === null) {
    return (
      <p className="notice warn" role="status">
        No se pudo cargar el gráfico: {errorMessage(version.error)}. La tabla de pasos dice lo
        mismo.
      </p>
    );
  }
  // Los pasos de la vista son los de la definición, en el mismo orden.
  const stepAt = (index: number) => {
    const key = definition.steps[index]?.key;
    return steps.find((step) => step.key === key);
  };
  const taken = takenPath(
    layout,
    definition.steps.map((_, index) => {
      const step = stepAt(index);
      return {
        status: step ? shownStepStatus(step) : null,
        output: step?.output ?? null,
        rounds: step?.rounds.length ?? 0,
      };
    }),
  );
  const stateOf = (index: number): FlowGraphNodeState => {
    const step = stepAt(index);
    const status = step ? shownStepStatus(step) : null;
    return {
      tone: status === null ? 'idle' : FLOW_STEP_STATUS_TONES[status],
      badge: step ? <FlowStepState step={step} flowFinished={flowFinished} /> : null,
      note: step ? roundsNote(step) : null,
    };
  };
  return (
    <div className="flow-run-graph">
      <FlowGraph
        draft={definition}
        layout={layout}
        label="Gráfico de la ejecución: cada caja lleva a su fila en la tabla de pasos"
        engineOf={(index) => stepAt(index)?.engine ?? null}
        hrefOf={(index) => `#${stepAnchor(definition.steps[index]?.key ?? '')}`}
        stateOf={stateOf}
        taken={taken}
        finished={flowFinished}
      />
    </div>
  );
}

export function FlowRunSteps(props: {
  steps: FlowRunStepView[];
  flowFinished: boolean;
  /** La hora actual, para lo que le queda a una pregunta abierta. */
  now: number;
}) {
  const scope = useProjectScope();
  const { steps, flowFinished, now } = props;
  return (
    <div className="card table-card">
      <table aria-label="Pasos de la ejecución de flujo">
        <thead>
          <tr>
            <th>Paso</th>
            <th>Tipo</th>
            <th>Estado</th>
            <th>Resultado</th>
            <th className="num">Duración</th>
            <th className="num">Costo</th>
            <th>Ejecución</th>
          </tr>
        </thead>
        <tbody>
          {steps.map((step) => {
            return (
              <tr
                key={step.key}
                id={stepAnchor(step.key)}
                className={step.status === null ? 'inactive' : undefined}
              >
                <td>
                  <span className="mono">{step.key}</span>
                  {step.name !== '' && <span className="cell-sub">{step.name}</span>}
                </td>
                <td>
                  {FLOW_STEP_TYPE_LABELS[step.type]}
                  {step.agentName !== null && (
                    <span className="cell-sub">
                      {step.agentName}
                      {step.agentVersion !== null && ` v${step.agentVersion}`}
                      {step.engine !== null && ` · ${ENGINE_LABELS[step.engine]}`}
                      {step.repoAccess === 'write' && ' · escribe'}
                    </span>
                  )}
                </td>
                <td>
                  <FlowStepState step={step} flowFinished={flowFinished} />
                  {roundsNote(step) !== null && (
                    <span className="cell-sub">{roundsNote(step)}</span>
                  )}
                </td>
                <td className="wrap">
                  {step.status === null ? (
                    <span className="muted">—</span>
                  ) : (
                    <StepResult step={step} now={now} />
                  )}
                </td>
                <td className="num muted">
                  {step.startedAt !== null && step.finishedAt !== null
                    ? formatDuration(step.finishedAt.getTime() - step.startedAt.getTime())
                    : '—'}
                </td>
                <td className="num">{formatCost(step.costUsd)}</td>
                <td>
                  {step.runId === null ? (
                    <span className="muted">—</span>
                  ) : (
                    <Link to={scope.to(`/ejecuciones/${step.runId}`)}>Ver ejecución</Link>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function eventText(event: FlowRunEventView): React.ReactNode {
  const { payload } = event;
  const reason = typeof payload.reason === 'string' ? payload.reason : null;
  const error = typeof payload.error === 'string' ? payload.error : null;
  if (event.type === 'warning') {
    return (
      <>
        {typeof payload.step === 'string' && (
          <>
            Paso <span className="mono">{payload.step}</span>{' '}
          </>
        )}
        <span className="warn-text">{String(payload.message)}</span>
      </>
    );
  }
  if (event.type === 'status') {
    const status = flowRunStatusSchema.safeParse(payload.status);
    return (
      <>
        {status.success ? <FlowStatusBadge status={status.data} /> : String(payload.status)}
        {reason !== null && <span className="muted"> {reason}</span>}
        {error !== null && <span className="bad-text"> {error}</span>}
      </>
    );
  }
  const status = flowStepStatusSchema.safeParse(payload.status);
  // Una Pregunta deja además hasta cuándo espera y, al cerrarse, la respuesta y quién la dio.
  const waitingUntil = typeof payload.waitingUntil === 'string' ? payload.waitingUntil : null;
  const answer = typeof payload.answer === 'string' ? payload.answer : null;
  // El nombre lo guarda la respuesta si Slack lo dio; las anteriores solo traen el identificador.
  const slackUser =
    typeof payload.slackUserName === 'string'
      ? payload.slackUserName
      : typeof payload.slackUser === 'string'
        ? payload.slackUser
        : null;
  // Una Revisión y su autor dan vueltas; la Revisión deja además su veredicto.
  const iteration = typeof payload.iteration === 'number' ? payload.iteration : null;
  const verdict = typeof payload.verdict === 'string' ? payload.verdict : null;
  const observations = typeof payload.observations === 'number' ? payload.observations : 0;
  return (
    <>
      Paso <span className="mono">{String(payload.step)}</span>{' '}
      {status.success ? <StepStatusBadge status={status.data} /> : String(payload.status)}
      {iteration !== null && payload.question === undefined && (
        <span className="muted"> vuelta {iteration}</span>
      )}
      {verdict !== null && (
        <span>
          {' '}
          veredicto <span className="mono">{verdict}</span>
          {verdict === 'observaciones' && <span className="muted"> ({observations})</span>}
        </span>
      )}
      {payload.question === 'max_rounds' && (
        <span className="muted"> llegó al máximo de vueltas con observaciones y pregunta</span>
      )}
      {payload.question === 'native_build' && (
        <span className="muted">
          {' '}
          el branch cambió lo nativo: pregunta si se compila en el host
        </span>
      )}
      {typeof payload.nativeBuild === 'object' && payload.nativeBuild !== null && (
        <span className="muted"> compila lo nativo del branch, autorizado en Slack</span>
      )}
      {payload.video === 'sin-video' && <span className="muted"> sin video</span>}
      {waitingUntil !== null && (
        <span className="muted"> espera respuesta hasta {formatDate(new Date(waitingUntil))}</span>
      )}
      {answer !== null && (
        <span>
          {' '}
          respuesta <span className="mono">{answer}</span>
          <span className="muted">
            {payload.via === 'default'
              ? ' · por vencimiento, opción por defecto'
              : slackUser !== null && ` · ${slackUser} en Slack`}
          </span>
        </span>
      )}
      {typeof payload.files === 'number' && (
        <span className="muted">
          {' '}
          {payload.files} {payload.files === 1 ? 'archivo' : 'archivos'}
          {payload.published === 'slack'
            ? ' en el hilo'
            : status.success && status.data === 'running'
              ? ', espera a Slack'
              : ''}
        </span>
      )}
      {reason !== null && <span className="muted"> {reason}</span>}
      {error !== null && <span className="bad-text"> {error}</span>}
    </>
  );
}

const EVENT_KINDS = {
  status: { icon: 'flujos', label: 'Flujo' },
  step: { icon: 'server', label: 'Paso' },
  warning: { icon: 'alert', label: 'Aviso' },
} as const;

function eventKind(type: string): keyof typeof EVENT_KINDS {
  return type === 'status' || type === 'warning' ? type : 'step';
}

export function FlowRunLog(props: { events: FlowRunEventView[]; startedAt: Date }) {
  const start = props.startedAt.getTime();
  return (
    <ol className="timeline" aria-label="Bitácora del flujo">
      {props.events.map((event) => (
        <li key={event.id} className="event">
          <span
            className="event-time"
            title={event.createdAt.toLocaleTimeString('es', { hour12: false })}
          >
            {formatClock(event.createdAt.getTime() - start)}
          </span>
          <span className="event-kind">
            <Icon name={EVENT_KINDS[eventKind(event.type)].icon} size={12} strokeWidth={2.2} />
            {EVENT_KINDS[eventKind(event.type)].label}
          </span>
          <div className="event-body">
            <p>{eventText(event)}</p>
          </div>
        </li>
      ))}
    </ol>
  );
}

function FlowRunDetail({ id }: { id: string }) {
  const scope = useProjectScope();
  const canOperate = useCanOperate();
  const client = useQueryClient();
  const detailKey = scope.key(...FLOW_RUNS_KEY, id);
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () =>
      apiRequest(scope.api(`/flow-runs/${id}`), { schema: flowRunDetailResponseSchema }),
    // El motor avanza por sondeo: la vista también, mientras el flujo siga abierto.
    refetchInterval: (query) =>
      query.state.data && isTerminalFlowRunStatus(query.state.data.flowRun.status) ? false : 2000,
  });
  const flowRun = detail.data?.flowRun;
  const finished = flowRun ? isTerminalFlowRunStatus(flowRun.status) : false;
  const now = useNow(flowRun !== undefined && !finished);
  const cancel = useMutation({
    mutationFn: () =>
      apiRequest(scope.api(`/flow-runs/${id}/cancel`), {
        method: 'POST',
        schema: flowRunResponseSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: scope.key(...FLOW_RUNS_KEY) }),
  });

  if (detail.isPending) return <Loading label="Cargando ejecución de flujo…" rows={5} />;
  if (detail.isError || !flowRun) {
    return (
      <Message title="No se pudo abrir la ejecución de flujo">{errorMessage(detail.error)}</Message>
    );
  }
  const { steps, events, pushedRepos } = detail.data;

  return (
    <section className="stack">
      <p>
        <Link to={scope.to('/ejecuciones/flujos')}>← Ejecuciones de flujo</Link>
      </p>
      <div className="run-head">
        <FlowStatusBadge status={flowRun.status} large />
        <div>
          <h1>
            {flowRun.flowName} <span>v{flowRun.flowVersion} en</span> {flowRun.projectName}
          </h1>
          <span className="cell-sub">{flowRun.id}</span>
        </div>
        {canOperate && !finished && (
          <div className="toolbar">
            <button
              type="button"
              className="button danger"
              disabled={cancel.isPending || flowRun.status === 'cancelling'}
              onClick={() => {
                cancel.mutate();
              }}
            >
              <Icon name="stop" size={15} />
              {flowRun.status === 'cancelling' ? 'Cancelando…' : 'Cancelar flujo'}
            </button>
          </div>
        )}
      </div>
      {cancel.isError && (
        <p className="notice error" role="alert">
          {errorMessage(cancel.error)}
        </p>
      )}
      {flowRun.error !== null && (
        <p className="notice error with-icon" role="status">
          <Icon name="x-circle" size={18} />
          <span>{flowRun.error}</span>
        </p>
      )}

      <div className="card fact-strip">
        <div>
          <div className="label-caps">Duración</div>
          <div className="value">{flowRunDuration(flowRun, now)}</div>
        </div>
        <div>
          <div className="label-caps">Costo total</div>
          <div className="value">
            {formatCost(flowRun.costUsd)}
            {flowRun.maxCostUsd !== null && (
              <span className="muted"> de {formatCost(flowRun.maxCostUsd)}</span>
            )}
          </div>
        </div>
        <div>
          <div className="label-caps">Origen</div>
          <div className="value text">
            {ORIGIN_LABELS[flowRun.origin]}
            {flowRun.requestedByEmail !== null && (
              <span className="muted"> · {flowRun.requestedByEmail}</span>
            )}
          </div>
        </div>
        <div>
          <div className="label-caps">{finished ? 'Creada' : 'Vence'}</div>
          <div className="value text">
            {formatDate(finished ? flowRun.createdAt : flowRun.deadlineAt)}
          </div>
        </div>
      </div>

      {flowRunWritesBranch(steps, finished) && (
        <div className="card branch-strip">
          <div>
            <div className="label-caps">Branch del requerimiento</div>
            <div className="mono">{flowRun.branchName}</div>
            {pushedRepos.length > 0 && (
              <div className="muted">
                {pushedRepos.length === 1 ? 'subido al repo ' : 'subido a los repos '}
                <span className="mono">{pushedRepos.join(', ')}</span>
              </div>
            )}
          </div>
          <CopyButton text={flowRun.branchName} label="Copiar branch" />
        </div>
      )}

      <div className="card stack">
        <h2>Pedido</h2>
        <pre className="instruction">{flowRun.instruction}</pre>
        <p className="muted">
          Lanzado con el agente{' '}
          <Link className="mono" to={scope.to(`/agentes/${flowRun.agentId}`)}>
            {flowRun.agentName}
          </Link>
          , que tiene asignado el flujo{' '}
          <Link className="mono" to={scope.to(`/flujos/${flowRun.flowId}`)}>
            {flowRun.flowName}
          </Link>
          . Corre con la versión {flowRun.flowVersion} del flujo y con las versiones de agentes y
          skills que estaban vigentes al lanzarlo.
        </p>
      </div>

      <FlowRunTestGuide
        key={`guia-${id}`}
        flowRunId={id}
        branchName={flowRun.branchName}
        pushed={pushedRepos.length > 0}
        finished={finished}
      />

      <h2>Pasos</h2>
      <FlowRunGraph
        flowId={flowRun.flowId}
        flowVersion={flowRun.flowVersion}
        steps={steps}
        flowFinished={finished}
      />
      <FlowRunSteps steps={steps} flowFinished={finished} now={now} />

      <FlowRunFeedback key={id} flowRunId={id} finished={finished} />

      <section className="card log" aria-label="Bitácora">
        <div className="log-head">
          <h2>Bitácora</h2>
          <span className="mono">
            {events.length} {events.length === 1 ? 'evento' : 'eventos'}
          </span>
          {!finished && (
            <span className="signal live" role="status">
              <span className="dot pulse" />
              Se actualiza sola
            </span>
          )}
        </div>
        <FlowRunLog events={events} startedAt={flowRun.createdAt} />
      </section>
    </section>
  );
}
