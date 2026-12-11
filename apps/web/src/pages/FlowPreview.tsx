import {
  FLOW_STEP_TYPE_LABELS,
  WORK_BRANCH_PREFIX,
  buildFlowDeliveryText,
  buildFlowQuestionText,
  exampleFlowOutputs,
  flowStepPreviewResponseSchema,
  type FlowDefinition,
  type FlowStep,
} from '@code-mill/core';
import { useQuery } from '@tanstack/react-query';
import { apiRequest, errorMessage } from '../api.js';
import { Loading } from '../Loading.js';
import { useProjectScope } from '../project.js';

/*
 * Vista previa de lo que recibiría cada paso del borrador, con datos de ejemplo: el prompt
 * completo de un Agente o una Revisión (lo arma el servidor con las mismas funciones que la
 * ejecución) y el mensaje de una Pregunta o una Entrega (con las mismas funciones del motor, que
 * están en `core`).
 */

const PREVIEW_BRANCH = `${WORK_BRANCH_PREFIX}<id>`;

export function DraftPreview(props: {
  /** El borrador ya leído por el esquema, o `null` si todavía no tiene la forma esperada. */
  definition: FlowDefinition | null;
  /**
   * El flujo guardado, si el borrador es su versión vigente sin cambios: entonces el prompt se
   * pide por la ruta de la versión guardada, que puede leer cualquier sesión. Un borrador con
   * cambios va por la ruta del borrador, que es de `admin` (quien edita).
   */
  savedFlowId?: string;
  selected: number;
  onSelect: (index: number) => void;
}) {
  const { definition } = props;
  if (definition === null) {
    return (
      <p className="notice warn" role="status">
        La definición todavía no tiene la forma esperada: corrige los problemas marcados para ver la
        vista previa.
      </p>
    );
  }
  const index = Math.min(Math.max(props.selected, 0), definition.steps.length - 1);
  const step = definition.steps[index];
  return (
    <div className="stack">
      <p className="muted">
        Lo que recibiría cada paso si el flujo se lanzara ahora, con la versión vigente de cada
        agente. En el lugar del pedido, de las salidas y de los archivos de otros pasos van unos de
        ejemplo.
      </p>
      <label>
        Paso
        <select
          value={index}
          onChange={(event) => {
            props.onSelect(Number(event.target.value));
          }}
        >
          {definition.steps.map((item, position) => (
            <option key={position} value={position}>
              {item.key} · {FLOW_STEP_TYPE_LABELS[item.type]}
              {item.name !== '' && ` · ${item.name}`}
            </option>
          ))}
        </select>
      </label>
      {step && (
        <StepPreviewBody definition={definition} step={step} savedFlowId={props.savedFlowId} />
      )}
    </div>
  );
}

function StepPreviewBody(props: {
  definition: FlowDefinition;
  step: FlowStep;
  savedFlowId: string | undefined;
}) {
  const { definition, step } = props;
  const examples = exampleFlowOutputs(definition);
  switch (step.type) {
    case 'agent':
    case 'review':
      return (
        <PromptPreview definition={definition} stepKey={step.key} savedFlowId={props.savedFlowId} />
      );
    case 'question':
      return (
        <div className="stack-tight">
          <span className="field-label">Mensaje en el hilo</span>
          <pre className="instruction">{buildFlowQuestionText(step.config.text, examples)}</pre>
          <span className="field-label">Botones</span>
          <ul className="chips">
            {step.config.options.map((option) => (
              <li key={option.value} className="chip">
                {option.label} <small className="mono">({option.value})</small>
              </li>
            ))}
          </ul>
        </div>
      );
    case 'delivery':
      return (
        <div className="stack-tight">
          <span className="field-label">
            {step.config.kind === 'files'
              ? `Mensaje que acompaña a los archivos de "${step.config.step}"`
              : 'Mensaje en el hilo'}
          </span>
          <pre className="instruction">
            {buildFlowDeliveryText(step.config, examples, PREVIEW_BRANCH) || '(sin texto)'}
          </pre>
        </div>
      );
    case 'condition':
      return (
        <p className="muted">
          Una Condición no recibe nada: compara <span className="mono">{step.config.step}</span>.
          <span className="mono">{step.config.field}</span> con los valores de cada rama.
        </p>
      );
    case 'recording':
      return (
        <p className="muted">
          Una Grabación no recibe un prompt: corre en el host la prueba{' '}
          <span className="mono">
            {typeof step.config.test === 'string'
              ? step.config.test
              : `{{${step.config.test.step}.${step.config.test.field}}}`}
          </span>{' '}
          sobre el {step.config.source === 'branch' ? 'branch del requerimiento' : 'branch base'}.
        </p>
      );
  }
}

function PromptPreview(props: {
  definition: FlowDefinition;
  stepKey: string;
  savedFlowId: string | undefined;
}) {
  const scope = useProjectScope();
  const { definition, stepKey, savedFlowId } = props;
  const preview = useQuery({
    queryKey:
      savedFlowId === undefined
        ? scope.key('flows', 'preview', JSON.stringify(definition), stepKey)
        : scope.key('flows', savedFlowId, 'preview', stepKey),
    queryFn: () =>
      savedFlowId === undefined
        ? apiRequest(scope.api('/flows/preview'), {
            method: 'POST',
            body: { definition, step: stepKey },
            schema: flowStepPreviewResponseSchema,
          })
        : apiRequest(scope.api(`/flows/${savedFlowId}/steps/${stepKey}/preview`), {
            schema: flowStepPreviewResponseSchema,
          }),
    staleTime: 60_000,
  });
  if (preview.isPending) return <Loading label="Armando la vista previa…" rows={3} />;
  if (preview.isError) {
    return (
      <p className="notice error" role="alert">
        {errorMessage(preview.error)}
      </p>
    );
  }
  const data = preview.data;
  return (
    <>
      <p className="muted">
        Agente <span className="mono">{data.agentName}</span> v{data.agentVersion} · {data.engine} ·{' '}
        {data.model} · {data.repoAccess === 'write' ? 'escribe en el branch' : 'solo lee'}
        {data.skills.length > 0 &&
          ` · skills: ${data.skills.map((skill) => `${skill.name} v${skill.version}`).join(', ')}`}
      </p>
      <pre className="instruction">{data.prompt}</pre>
    </>
  );
}
