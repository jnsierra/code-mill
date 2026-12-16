import {
  FLOW_TEST_GUIDE_LIMITS,
  TEST_GUIDE_PHASE_LABELS,
  TEST_GUIDE_RESULT_LABELS,
  TEST_GUIDE_SCENARIOS,
  TEST_GUIDE_SCENARIO_LABELS,
  TEST_GUIDE_SYSTEM_LABELS,
  buildFeedbackFromTestResults,
  buildTestGuideMarkdown,
  flowRunFeedbackResponseSchema,
  isTerminalRunStatus,
  testGuideListResponseSchema,
  testGuideProgress,
  testGuideResponseSchema,
  type RunStatus,
  type TestGuide,
  type TestGuideMark,
  type TestGuideResult,
  type TestGuideResults,
  type TestGuideScenario,
  type TestGuideStep,
  type TestGuideView,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiRequest, errorMessage } from './api.js';
import { CopyButton } from './CopyButton.js';
import { feedbackKey } from './FlowRunFeedback.js';
import { formatDate } from './lib/files.js';
import { formatCost } from './lib/runs.js';
import { Loading } from './Loading.js';
import { useProjectScope } from './project.js';
import { useCanOperate } from './session.js';
import { StatusBadge } from './StatusBadge.js';

const guideKey = (flowRunId: string) => ['flow-run-test-guide', flowRunId] as const;

interface Props {
  flowRunId: string;
  /** Branch `code-mill/<id>` de la corrida. */
  branchName: string;
  /** Si algún paso subió el branch al repositorio. */
  pushed: boolean;
  finished: boolean;
}

/**
 * Qué probar en el branch de una corrida terminada, paso a paso. Un agente arma la guía leyendo el
 * caso y el código; la persona marca cada paso y, de lo que falló, sale el feedback para el
 * analista. Solo sugiere pruebas: aquí no se ejecuta nada.
 */
export function FlowRunTestGuide({ flowRunId, branchName, pushed, finished }: Props) {
  const scope = useProjectScope();
  const canOperate = useCanOperate();
  const client = useQueryClient();

  const list = useQuery({
    queryKey: scope.key(...guideKey(flowRunId)),
    queryFn: () =>
      apiRequest(scope.api(`/flow-runs/${flowRunId}/test-guide`), {
        schema: testGuideListResponseSchema,
      }),
    // Mientras el agente trabaja, se vuelve a preguntar hasta que su ejecución termine.
    refetchInterval: (query) => {
      const latest = query.state.data?.guides[0];
      return latest !== undefined && !isTerminalRunStatus(latest.runStatus as RunStatus)
        ? 3000
        : false;
    },
  });

  const generate = useMutation({
    mutationFn: () =>
      apiRequest(scope.api(`/flow-runs/${flowRunId}/test-guide`), {
        method: 'POST',
        schema: testGuideResponseSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: scope.key(...guideKey(flowRunId)) }),
  });

  if (!finished) return null;
  const latest = list.data?.guides[0];
  const working = latest !== undefined && !isTerminalRunStatus(latest.runStatus as RunStatus);
  const generateButton = (label: string, primary: boolean) =>
    canOperate && (
      <button
        type="button"
        className={primary ? 'button primary' : 'button quiet small'}
        disabled={generate.isPending || working}
        onClick={() => {
          generate.mutate();
        }}
      >
        {label}
      </button>
    );

  return (
    <section className="card stack test-guide" aria-labelledby="guia-titulo">
      <h2 id="guia-titulo">Qué probar</h2>
      {pushed && (
        <div className="toolbar test-guide-git">
          <span className="muted">Para probarlo en tu equipo:</span>
          <code className="mono">{`git fetch origin && git checkout ${branchName}`}</code>
          <CopyButton
            text={`git fetch origin && git checkout ${branchName}`}
            className="button quiet small"
            label="Copiar comando"
          />
        </div>
      )}
      {list.isPending && <Loading label="Cargando la guía…" rows={1} />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {generate.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(generate.error)}
        </p>
      )}
      {list.data && latest === undefined && (
        <div className="stack">
          <p className="muted">
            Un agente lee el caso y el código de este branch y te deja los pasos para probarlo, uno
            por uno. Tarda unos minutos.
          </p>
          <div className="toolbar">{generateButton('Generar guía de pruebas', true)}</div>
        </div>
      )}
      {latest !== undefined && (
        <TestGuideBody
          flowRunId={flowRunId}
          view={latest}
          working={working}
          generate={generateButton('Generar otra guía', false)}
          branchName={branchName}
          pushed={pushed}
        />
      )}
    </section>
  );
}

function TestGuideBody(props: {
  flowRunId: string;
  view: TestGuideView;
  working: boolean;
  generate: React.ReactNode;
  branchName: string;
  pushed: boolean;
}) {
  const { flowRunId, view, working } = props;
  const scope = useProjectScope();
  const canOperate = useCanOperate();
  const client = useQueryClient();

  const mark = useMutation({
    mutationFn: (input: { stepId: string; resultado: TestGuideResult | null; nota: string }) =>
      apiRequest(scope.api(`/flow-runs/${flowRunId}/test-guide/${view.id}/steps/${input.stepId}`), {
        method: 'PUT',
        body: { resultado: input.resultado, nota: input.nota },
        schema: testGuideResponseSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: scope.key(...guideKey(flowRunId)) }),
  });

  const send = useMutation({
    mutationFn: (body: { expected: string; delivered: string }) =>
      apiRequest(scope.api(`/flow-runs/${flowRunId}/feedback`), {
        method: 'POST',
        body,
        schema: flowRunFeedbackResponseSchema,
      }),
    onSuccess: () => client.invalidateQueries({ queryKey: scope.key(...feedbackKey(flowRunId)) }),
  });

  const header = (
    <div className="toolbar">
      <StatusBadge status={view.runStatus as RunStatus} />
      <span className="cell-sub">
        {formatDate(view.createdAt)}
        {view.createdByEmail !== null && ` · ${view.createdByEmail}`}
        {view.costUsd !== null && ` · ${formatCost(view.costUsd)}`}
      </span>
      <Link to={scope.to(`/ejecuciones/${view.generationRunId}`)} className="cell-sub">
        Ver la ejecución que armó la guía
      </Link>
      {props.generate}
    </div>
  );

  if (working) {
    return (
      <div className="stack">
        {header}
        <p className="notice info" role="status">
          El agente está leyendo el caso y el código. Puede tardar varios minutos.
        </p>
      </div>
    );
  }
  if (view.guide === null) {
    return (
      <div className="stack">
        {header}
        <p className="notice warn" role="status">
          {view.guideProblem ?? 'No hay guía.'} Puedes generar otra.
        </p>
      </div>
    );
  }

  const { guide, results } = view;
  const progress = testGuideProgress(guide, results);
  const feedbackItems = buildFeedbackFromTestResults(guide, results);
  return (
    <div className="stack">
      {header}
      <GuideIntro guide={guide} />
      <p className="test-guide-progress" role="status">
        <strong>
          {progress.marked} de {progress.total}
        </strong>{' '}
        pasos marcados
        {progress.failed > 0 &&
          ` · ${progress.failed} ${progress.failed === 1 ? 'falló' : 'fallaron'}`}
      </p>
      {mark.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(mark.error)}
        </p>
      )}
      <LocalAiExport guide={guide} branchName={props.branchName} pushed={props.pushed} />
      {PHASES.map((phase) => {
        const numbered = guide.pasos
          .map((step, index) => ({ step, number: index + 1 }))
          .filter(({ step }) => step.fase === phase);
        if (numbered.length === 0) return null;
        const list = (
          <ol className="test-steps">
            {numbered.map(({ step, number }) => {
              const current = results[step.id];
              return (
                <TestStepRow
                  key={`${step.id}:${current?.resultado ?? ''}:${current?.nota ?? ''}`}
                  step={step}
                  number={number}
                  mark={current}
                  canMark={canOperate}
                  saving={mark.isPending && mark.variables.stepId === step.id}
                  onMark={(resultado, nota) => {
                    mark.mutate({ stepId: step.id, resultado, nota });
                  }}
                />
              );
            })}
          </ol>
        );
        return phase === 'feliz' ? (
          <section key={phase} className="stack">
            <h3>{TEST_GUIDE_PHASE_LABELS[phase]}</h3>
            {list}
          </section>
        ) : (
          <details key={phase} className="test-guide-edge">
            <summary>
              {TEST_GUIDE_PHASE_LABELS[phase]} ({numbered.length}) · segunda fase, opcional
            </summary>
            {list}
          </details>
        );
      })}
      {canOperate && (
        <FeedbackSender
          progress={progress}
          results={results}
          guide={guide}
          items={feedbackItems}
          sending={send.isPending}
          sent={send.isSuccess}
          error={send.error}
          onSend={() => {
            send.mutate(feedbackItems);
          }}
        />
      )}
    </div>
  );
}

const PHASES = ['feliz', 'alterno'] as const;

/**
 * Exporta la guía como Markdown para la IA local de la persona. El escenario decide cómo se
 * prepara el ambiente: todo local, o desplegar el branch completo en la nube. Se arma aquí, sin
 * pedir nada al servidor.
 */
export function LocalAiExport(props: { guide: TestGuide; branchName: string; pushed: boolean }) {
  const { guide } = props;
  const [scenario, setScenario] = useState<TestGuideScenario>('local');
  const [includeEdge, setIncludeEdge] = useState(false);
  const hasEdge = guide.pasos.some((step) => step.fase === 'alterno');
  const markdown = buildTestGuideMarkdown(guide, {
    scenario,
    includeEdge,
    branchName: props.branchName,
    pushed: props.pushed,
  });
  const missingPrep = guide.preparacion[scenario].length === 0;
  return (
    <div className="stack test-guide-export">
      <h3>Probar con tu IA local</h3>
      <fieldset className="toolbar">
        <legend className="muted">Dónde corre el backend</legend>
        {TEST_GUIDE_SCENARIOS.map((value) => (
          <label key={value}>
            <input
              type="radio"
              name="test-guide-scenario"
              checked={scenario === value}
              onChange={() => {
                setScenario(value);
              }}
            />{' '}
            {TEST_GUIDE_SCENARIO_LABELS[value]}
          </label>
        ))}
      </fieldset>
      <p className="cell-sub">
        {scenario === 'nube'
          ? 'El MD pide desplegar el branch completo en el ambiente de la nube antes de probar.'
          : 'El MD pide levantar todo en tu equipo antes de probar.'}
      </p>
      {missingPrep && (
        <p className="notice warn" role="status">
          La guía no trae la preparación para este escenario; el MD le pedirá los datos a tu IA.
          Puedes generar otra guía.
        </p>
      )}
      {hasEdge && (
        <label>
          <input
            type="checkbox"
            checked={includeEdge}
            onChange={(event) => {
              setIncludeEdge(event.target.checked);
            }}
          />{' '}
          Incluir rechazos y límites (fase 2)
        </label>
      )}
      <div className="toolbar">
        <CopyButton text={markdown} className="button small" label="Copiar MD" />
        <button
          type="button"
          className="button quiet small"
          onClick={() => {
            downloadMarkdown(markdown, props.branchName);
          }}
        >
          Descargar .md
        </button>
      </div>
    </div>
  );
}

function downloadMarkdown(markdown: string, branchName: string): void {
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `guia-${branchName.replace(/[^A-Za-z0-9._-]+/g, '-')}.md`;
  link.click();
  URL.revokeObjectURL(url);
}

function GuideIntro({ guide }: { guide: TestGuide }) {
  return (
    <div className="stack test-guide-intro">
      <p>{guide.resumen}</p>
      {guide.antesDeEmpezar.length > 0 && (
        <div className="feedback-block">
          <h3>Antes de empezar</h3>
          <ul>
            {guide.antesDeEmpezar.map((text, index) => (
              <li key={index}>{text}</li>
            ))}
          </ul>
        </div>
      )}
      {guide.noProbar.length > 0 && (
        <details>
          <summary className="muted">Qué no hace falta probar a mano</summary>
          <ul>
            {guide.noProbar.map((text, index) => (
              <li key={index}>{text}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

const MARK_ORDER: readonly TestGuideResult[] = ['paso', 'fallo', 'no-probe'];

/**
 * Un paso de la guía con sus tres marcas. Todo el texto lo escribió un agente: va como texto de
 * React, nunca como HTML ni Markdown. «Falló» pide una nota y solo se guarda con ella.
 */
export function TestStepRow(props: {
  step: TestGuideStep;
  number: number;
  mark: TestGuideMark | undefined;
  canMark: boolean;
  saving: boolean;
  onMark: (resultado: TestGuideResult | null, nota: string) => void;
}) {
  const { step, number, mark, canMark, saving } = props;
  const [failing, setFailing] = useState(mark?.resultado === 'fallo');
  const [note, setNote] = useState(mark?.nota ?? '');
  const current: TestGuideResult | null = failing ? 'fallo' : (mark?.resultado ?? null);
  const noteMissing = current === 'fallo' && mark?.resultado !== 'fallo';

  const choose = (result: TestGuideResult) => {
    if (result === 'fallo') {
      if (mark?.resultado === 'fallo') props.onMark(null, '');
      else setFailing(!failing);
      return;
    }
    props.onMark(current === result ? null : result, '');
  };

  return (
    <li className={`test-step${current === null ? '' : ` is-${current}`}`}>
      <div className="test-step-head">
        <span className="test-step-number">{number}</span>
        <div>
          <strong>{step.titulo}</strong>
          <span className="feedback-tag">{TEST_GUIDE_SYSTEM_LABELS[step.sistema]}</span>
        </div>
      </div>
      <div className="test-step-body">
        <div className="feedback-block">
          <h3>Qué hacer</h3>
          <ol>
            {step.hacer.map((text, index) => (
              <li key={index}>{text}</li>
            ))}
          </ol>
        </div>
        <div className="feedback-block">
          <h3>Qué debe pasar</h3>
          <p>{step.esperado}</p>
          {step.datos !== undefined && <p className="cell-sub">Datos: {step.datos}</p>}
        </div>
      </div>
      {canMark ? (
        <div className="stack test-step-marks">
          <div className="toolbar" role="group" aria-label={`Resultado del paso ${number}`}>
            {MARK_ORDER.map((result) => (
              <button
                key={result}
                type="button"
                className={`button small mark-${result}`}
                aria-pressed={current === result}
                disabled={saving}
                onClick={() => {
                  choose(result);
                }}
              >
                {TEST_GUIDE_RESULT_LABELS[result]}
              </button>
            ))}
          </div>
          {current === 'fallo' && (
            <div className="stack">
              <label>
                ¿Qué viste?
                <textarea
                  rows={2}
                  maxLength={FLOW_TEST_GUIDE_LIMITS.maxNote}
                  placeholder="Por ejemplo: devolvió 200 y el correo cambió"
                  value={note}
                  onChange={(event) => {
                    setNote(event.target.value);
                  }}
                />
              </label>
              <div className="toolbar">
                <button
                  type="button"
                  className="button small primary"
                  disabled={saving || note.trim() === '' || note.trim() === mark?.nota}
                  onClick={() => {
                    props.onMark('fallo', note.trim());
                  }}
                >
                  Guardar
                </button>
                {noteMissing && <span className="muted">Cuenta qué viste para guardarlo.</span>}
              </div>
            </div>
          )}
        </div>
      ) : (
        mark !== undefined && (
          <p className="test-step-readonly">
            <strong>{TEST_GUIDE_RESULT_LABELS[mark.resultado]}</strong>
            {mark.nota !== '' && ` — ${mark.nota}`}
          </p>
        )
      )}
    </li>
  );
}

/** Pide el informe del analista con lo que falló; si todo lo marcado pasó, no hay nada que pedir. */
export function FeedbackSender(props: {
  progress: ReturnType<typeof testGuideProgress>;
  results: TestGuideResults;
  guide: TestGuide;
  items: { expected: string; delivered: string };
  sending: boolean;
  sent: boolean;
  error: unknown;
  onSend: () => void;
}) {
  const { progress } = props;
  return (
    <div className="stack test-guide-send">
      {progress.failed === 0 ? (
        <p className="muted">
          {progress.marked === 0
            ? 'Marca los pasos que pruebes. Si algo falla, aquí podrás pedir el informe.'
            : 'Nada ha fallado por ahora. Si algo falla, aquí podrás pedir el informe.'}
        </p>
      ) : (
        <>
          <p>
            Con lo que falló, un agente revisa la corrida y dice en qué paso se perdió y qué
            cambiar. El informe sale abajo, en «Feedback de la entrega».
          </p>
          {props.error != null && (
            <p className="notice error" role="alert">
              {errorMessage(props.error)}
            </p>
          )}
          <div className="toolbar">
            <button
              type="button"
              className="button primary"
              disabled={props.sending}
              onClick={props.onSend}
            >
              Pedir informe de lo que falló
            </button>
            {props.sent && <span className="muted">Pedido enviado: míralo abajo.</span>}
          </div>
        </>
      )}
    </div>
  );
}
