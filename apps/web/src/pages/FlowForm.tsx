import {
  FLOW_LIMITS,
  FLOW_STEP_TYPES,
  FLOW_STEP_TYPE_LABELS,
  type Engine,
  type FlowProblem,
  type FlowStepType,
  type ProjectRepoKind,
} from '@code-mill/core';
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import { FlowGraph } from '../FlowGraph.js';
import { layoutFlowGraph } from '../lib/flow-graph.js';
import {
  EMPTY_INPUTS,
  OUTPUT_FIELD_TYPES,
  OUTPUT_FIELD_TYPE_LABELS,
  addOutputField,
  addStep,
  changeFieldType,
  citableFields,
  draftOutputFields,
  duplicateStep,
  fieldProblems,
  leavesFiles,
  moveStep,
  newOutput,
  removeOutputField,
  removeStep,
  renameOutputField,
  renameStep,
  replaceStep,
  routeProblems,
  setOutputField,
  setOutputRequired,
  stepAnchors,
  stepsBefore,
  type DraftInputs,
  type DraftOutput,
  type DraftOutputField,
  type DraftStep,
  type DraftStepOf,
  type FieldProblems,
  type FlowDraft,
  type BranchValue,
  type OutputFieldType,
  fitBranchValues,
  fitsField,
  without,
} from '../lib/flow-draft.js';

/*
 * El diseñador de flujos por formulario: el gráfico o la lista de pasos a la izquierda (dicen lo
 * mismo; pulsar una caja o un paso lo abre) y el formulario del paso elegido a la derecha. Todo lo que hacen sus botones vive en `lib/flow-draft.ts`; aquí solo
 * se pinta. Cada problema del validador de `core` se muestra junto al campo que lo causa.
 */

export interface AgentOption {
  name: string;
  active: boolean;
  /** Motor de la versión vigente: el gráfico lo muestra en cada paso que corre un agente. */
  engine?: Engine;
}

/** Un repo del proyecto, para elegir en cuál trabaja un paso. */
export interface RepoOption {
  name: string;
  kind: ProjectRepoKind;
  active: boolean;
  isDefault: boolean;
}

/**
 * Los repos del proyecto llegan a los campos de un paso por contexto, no por propiedades: los usa
 * un solo selector, varios niveles abajo. `undefined` mientras cargan.
 */
const FlowReposContext = createContext<readonly RepoOption[] | undefined>(undefined);

/**
 * En qué repo del proyecto trabaja el paso. Vacío no se escribe (`without`): el paso usa el repo
 * de su agente o, en una Grabación, el del bundle o el principal.
 */
function RepoSelect(props: {
  label: string;
  value: string | undefined;
  emptyLabel: string;
  problems: ReactNode;
  onChange: (repo: string | undefined) => void;
}) {
  const repos = useContext(FlowReposContext);
  // Solo se ofrecen los de trabajo y activos, más el que el paso ya nombra aunque ya no sirva.
  const usable = (repos ?? []).filter((repo) => repo.kind === 'work' && repo.active);
  const names = usable.map((repo) => repo.name);
  const options =
    props.value !== undefined && !names.includes(props.value) ? [props.value, ...names] : names;
  return (
    <label>
      {props.label}
      <select
        value={props.value ?? ''}
        onChange={(event) => {
          props.onChange(event.target.value === '' ? undefined : event.target.value);
        }}
      >
        <option value="">{props.emptyLabel}</option>
        {options.map((name) => (
          <option key={name} value={name}>
            {name}
            {usable.find((repo) => repo.name === name)?.isDefault === true ? ' (principal)' : ''}
          </option>
        ))}
      </select>
      {props.problems}
    </label>
  );
}

/** Qué muestra la columna de la izquierda del diseñador. */
export type DesignerNav = 'graph' | 'list';

export interface FlowFormProps {
  draft: FlowDraft;
  problems: readonly FlowProblem[];
  /** `undefined` mientras carga la lista. */
  agents: readonly AgentOption[] | undefined;
  /** Repos del proyecto. `undefined` mientras cargan. */
  repos?: readonly RepoOption[] | undefined;
  /** Posición del paso abierto. */
  selected: number;
  onSelect: (index: number) => void;
  /** Cambia el borrador y, si se da, el paso abierto. */
  onChange: (draft: FlowDraft, selected?: number) => void;
  disabled: boolean;
  /** Con qué abre la columna de la izquierda; las pruebas la fijan. */
  initialNav?: DesignerNav;
}

export function FlowForm(props: FlowFormProps) {
  const { draft, disabled } = props;
  const routed = routeProblems(draft, props.problems);
  const selected = Math.min(Math.max(props.selected, 0), draft.steps.length - 1);
  const step = draft.steps[selected];
  const [nav, setNav] = useState<DesignerNav>(props.initialNav ?? 'graph');
  // La disposición depende solo del borrador; se recalcula cuando cambia.
  const layout = useMemo(() => layoutFlowGraph(draft), [draft]);
  const engineOf = (index: number): Engine | null => {
    const item = draft.steps[index];
    if (item?.type !== 'agent' && item?.type !== 'review') return null;
    return props.agents?.find((agent) => agent.name === item.config.agent)?.engine ?? null;
  };

  return (
    <div className="stack">
      <FlowLimits
        draft={draft}
        problems={routed.flow}
        disabled={disabled}
        onChange={props.onChange}
      />
      <div className={nav === 'graph' ? 'designer with-graph' : 'designer'}>
        <nav
          className={nav === 'graph' ? 'card designer-steps designer-graph' : 'card designer-steps'}
          aria-label="Pasos del flujo"
        >
          <div className="segmented" role="tablist" aria-label="Cómo se muestran los pasos">
            {(
              [
                ['graph', 'Gráfico'],
                ['list', 'Lista'],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={nav === value}
                aria-pressed={nav === value}
                onClick={() => {
                  setNav(value);
                }}
              >
                {text}
              </button>
            ))}
          </div>
          {nav === 'graph' && (
            <FlowGraph
              draft={draft}
              layout={layout}
              label="Gráfico del flujo: pulsa una caja para abrir su paso"
              engineOf={engineOf}
              selected={selected}
              onSelect={props.onSelect}
              problemCounts={draft.steps.map((_, index) => routed.steps[index]?.length ?? 0)}
            />
          )}
          <ol hidden={nav !== 'list'}>
            {draft.steps.map((item, index) => {
              const count = routed.steps[index]?.length ?? 0;
              return (
                <li key={index}>
                  <button
                    type="button"
                    className="designer-step"
                    aria-current={index === selected ? 'step' : undefined}
                    onClick={() => {
                      props.onSelect(index);
                    }}
                  >
                    <span className="mono">{item.key === '' ? '(sin clave)' : item.key}</span>
                    <small>
                      {FLOW_STEP_TYPE_LABELS[item.type]}
                      {index === 0 && ' · arranca'}
                      {item.name !== undefined && item.name !== '' && ` · ${item.name}`}
                    </small>
                    {count > 0 && (
                      <span className="badge bad" aria-label={`${count} problemas`}>
                        {count}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ol>
          {!disabled && (
            <AddStep
              full={draft.steps.length >= FLOW_LIMITS.maxSteps}
              onAdd={(type) => {
                const firstAgent = props.agents?.find((agent) => agent.active)?.name;
                const added = addStep(draft, type, {
                  after: selected,
                  ...(type === 'agent' && firstAgent !== undefined ? { agent: firstAgent } : {}),
                });
                props.onChange(added.draft, added.index);
              }}
            />
          )}
        </nav>
        {step === undefined ? (
          <p className="muted">El flujo no tiene pasos.</p>
        ) : (
          <fieldset disabled={disabled} className="card stack designer-form">
            <FlowReposContext value={props.repos}>
              <StepForm
                key={selected}
                draft={draft}
                index={selected}
                step={step}
                problems={routed.steps[selected] ?? []}
                agents={props.agents}
                disabled={disabled}
                onChange={props.onChange}
              />
            </FlowReposContext>
          </fieldset>
        )}
      </div>
    </div>
  );
}

function AddStep(props: { full: boolean; onAdd: (type: FlowStepType) => void }) {
  const [type, setType] = useState<FlowStepType>('agent');
  return (
    <div className="stack-tight">
      <label>
        Tipo del paso nuevo
        <select
          value={type}
          onChange={(event) => {
            setType(event.target.value as FlowStepType);
          }}
        >
          {FLOW_STEP_TYPES.map((value) => (
            <option key={value} value={value}>
              {FLOW_STEP_TYPE_LABELS[value]}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className="button"
        disabled={props.full}
        onClick={() => {
          props.onAdd(type);
        }}
      >
        Agregar paso
      </button>
      <small className="muted">Se agrega después del paso abierto.</small>
    </div>
  );
}

// ---------- Piezas comunes ----------

/** Los problemas de un campo, junto a él. */
export function Problems({ list }: { list: readonly FlowProblem[] }) {
  if (list.length === 0) return null;
  return (
    <ul className="field-problems" role="alert">
      {list.map((problem, index) => (
        <li key={index}>{problem.message}</li>
      ))}
    </ul>
  );
}

const numberText = (value: number | undefined): string =>
  value === undefined || Number.isNaN(value) ? '' : String(value);
const readNumber = (text: string): number => (text.trim() === '' ? Number.NaN : Number(text));

/** Un texto que se aplica al salir del campo (o con Enter), no en cada tecla. */
function CommitInput(props: {
  value: string;
  onCommit: (value: string) => void;
  label: string;
  className?: string;
  placeholder?: string;
  invalid?: boolean;
}) {
  const [text, setText] = useState(props.value);
  const [seen, setSeen] = useState(props.value);
  if (seen !== props.value) {
    // El valor cambió desde fuera (deshacer, importar): se muestra el nuevo.
    setSeen(props.value);
    setText(props.value);
  }
  const commit = () => {
    if (text !== props.value) props.onCommit(text);
  };
  return (
    <input
      aria-label={props.label}
      className={props.className}
      placeholder={props.placeholder}
      aria-invalid={props.invalid === true ? true : undefined}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** Lista de valores con un campo para agregar otro. */
function ValueList(props: {
  values: readonly string[];
  label: string;
  placeholder?: string;
  /** `null` si el texto no vale como valor. */
  read?: (text: string) => string | null;
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = useState('');
  const add = () => {
    const value = props.read ? props.read(text) : text.trim() === '' ? null : text;
    if (value === null || props.values.includes(value)) return;
    props.onChange([...props.values, value]);
    setText('');
  };
  return (
    <div className="stack-tight">
      {props.values.length > 0 && (
        <ul className="chips" aria-label={props.label}>
          {props.values.map((value) => (
            <li key={value} className="chip">
              <span className="mono">{value}</span>
              <button
                type="button"
                className="chip-remove"
                aria-label={`Quitar ${value}`}
                onClick={() => {
                  props.onChange(props.values.filter((item) => item !== value));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="inline-form">
        <input
          aria-label={props.label}
          placeholder={props.placeholder}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              add();
            }
          }}
        />
        <button type="button" className="button small" onClick={add}>
          Agregar
        </button>
      </div>
    </div>
  );
}

const stepLabel = (step: DraftStep): string =>
  `${step.key}${step.name !== undefined && step.name !== '' ? ` · ${step.name}` : ''}`;

/**
 * Elegir un paso de una lista. Si el valor actual no está entre los que se ofrecen, se muestra
 * igual, marcado: así no se esconde una referencia rota que el validador está señalando.
 */
function StepSelect(props: {
  label: ReactNode;
  value: string;
  options: readonly DraftStep[];
  draft: FlowDraft;
  placeholder: string;
  onChange: (key: string) => void;
  problems?: readonly FlowProblem[];
}) {
  const offered = props.options.some((step) => step.key === props.value);
  const exists = props.draft.steps.some((step) => step.key === props.value);
  return (
    <label>
      {props.label}
      <select
        value={props.value}
        aria-invalid={props.problems !== undefined && props.problems.length > 0 ? true : undefined}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        {props.value === '' && <option value="">{props.placeholder}</option>}
        {props.value !== '' && !offered && (
          <option value={props.value}>
            {props.value} {exists ? '(no corre antes)' : '(no existe)'}
          </option>
        )}
        {props.options.map((step) => (
          <option key={step.key} value={step.key}>
            {stepLabel(step)}
          </option>
        ))}
      </select>
      {props.problems && <Problems list={props.problems} />}
    </label>
  );
}

/** Elegir un campo de la salida de un paso. Igual que `StepSelect` con un valor que no se ofrece. */
function FieldSelect(props: {
  label: ReactNode;
  value: string;
  fields: readonly string[];
  onChange: (field: string) => void;
  problems?: readonly FlowProblem[];
}) {
  return (
    <label>
      {props.label}
      <select
        value={props.value}
        aria-invalid={props.problems !== undefined && props.problems.length > 0 ? true : undefined}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        {props.value === '' && <option value="">Elige un campo…</option>}
        {props.value !== '' && !props.fields.includes(props.value) && (
          <option value={props.value}>{props.value} (no está en la salida)</option>
        )}
        {props.fields.map((field) => (
          <option key={field} value={field}>
            {field}
          </option>
        ))}
      </select>
      {props.problems && <Problems list={props.problems} />}
    </label>
  );
}

function AgentSelect(props: {
  label: string;
  value: string;
  agents: readonly AgentOption[] | undefined;
  onChange: (name: string) => void;
  problems: readonly FlowProblem[];
}) {
  const active = (props.agents ?? []).filter((agent) => agent.active);
  const known = props.agents?.find((agent) => agent.name === props.value);
  return (
    <label>
      {props.label}
      <select
        className="mono"
        value={props.value}
        aria-invalid={props.problems.length > 0 ? true : undefined}
        onChange={(event) => {
          props.onChange(event.target.value);
        }}
      >
        {props.value === '' && <option value="">Elige un agente…</option>}
        {props.value !== '' && !known?.active && (
          <option value={props.value}>
            {props.value}
            {props.agents === undefined ? '' : known ? ' (inactivo)' : ' (no existe)'}
          </option>
        )}
        {active.map((agent) => (
          <option key={agent.name} value={agent.name}>
            {agent.name}
          </option>
        ))}
      </select>
      <Problems list={props.problems} />
    </label>
  );
}

/**
 * A dónde sigue un paso (o una rama): la lista de destinos, cada uno elegido de los pasos que
 * existen. Varios destinos se abren en paralelo.
 */
function TargetPicker(props: {
  label: string;
  draft: FlowDraft;
  selfKey: string;
  value: readonly string[];
  emptyText: string;
  onChange: (keys: string[]) => void;
  problems: readonly FlowProblem[];
}) {
  const candidates = props.draft.steps.filter(
    (step, index, all) =>
      step.key !== props.selfKey &&
      !props.value.includes(step.key) &&
      all.findIndex((other) => other.key === step.key) === index,
  );
  const exists = (key: string) => props.draft.steps.some((step) => step.key === key);
  return (
    <div className="stack-tight">
      <span className="field-label">{props.label}</span>
      {props.value.length === 0 ? (
        <span className="muted">{props.emptyText}</span>
      ) : (
        <ul className="chips" aria-label={props.label}>
          {props.value.map((key) => (
            <li key={key} className={`chip${exists(key) ? '' : ' bad'}`}>
              <span className="mono">{key}</span>
              {!exists(key) && <small>(no existe)</small>}
              <button
                type="button"
                className="chip-remove"
                aria-label={`Quitar ${key}`}
                onClick={() => {
                  props.onChange(props.value.filter((item) => item !== key));
                }}
              >
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      {candidates.length > 0 && props.value.length < FLOW_LIMITS.maxNext && (
        <select
          aria-label={`${props.label}: agregar destino`}
          value=""
          onChange={(event) => {
            if (event.target.value !== '') props.onChange([...props.value, event.target.value]);
          }}
        >
          <option value="">Agregar destino…</option>
          {candidates.map((step) => (
            <option key={step.key} value={step.key}>
              {stepLabel(step)}
            </option>
          ))}
        </select>
      )}
      {props.value.length > 1 && (
        <small className="muted">Los destinos se abren a la vez, en paralelo.</small>
      )}
      <Problems list={props.problems} />
    </div>
  );
}

/** Inserta en un texto una referencia `{{paso.campo}}` a una salida anterior. */
function ReferencePicker(props: {
  draft: FlowDraft;
  index: number;
  onInsert: (reference: string) => void;
}) {
  const fields = citableFields(props.draft, props.index);
  if (fields.length === 0) return null;
  return (
    <select
      aria-label="Insertar un campo de una salida anterior"
      value=""
      onChange={(event) => {
        if (event.target.value !== '') props.onInsert(event.target.value);
      }}
    >
      <option value="">Insertar un campo de una salida anterior…</option>
      {fields.map(({ step, field }) => (
        <option key={`${step}.${field}`} value={`{{${step}.${field}}}`}>
          {`{{${step}.${field}}}`}
        </option>
      ))}
    </select>
  );
}

function TextWithReferences(props: {
  label: string;
  value: string;
  draft: FlowDraft;
  index: number;
  hint?: string;
  onChange: (text: string) => void;
  problems: readonly FlowProblem[];
}) {
  return (
    <div className="stack-tight">
      <label>
        {props.label}
        <textarea
          rows={4}
          value={props.value}
          aria-invalid={props.problems.length > 0 ? true : undefined}
          onChange={(event) => {
            props.onChange(event.target.value);
          }}
        />
      </label>
      <ReferencePicker
        draft={props.draft}
        index={props.index}
        onInsert={(reference) => {
          props.onChange(`${props.value}${reference}`);
        }}
      />
      {props.hint !== undefined && <small className="muted">{props.hint}</small>}
      <Problems list={props.problems} />
    </div>
  );
}

// ---------- Ajustes del flujo entero ----------

function FlowLimits(props: {
  draft: FlowDraft;
  problems: readonly FlowProblem[];
  disabled: boolean;
  onChange: (draft: FlowDraft) => void;
}) {
  const { draft } = props;
  const setOptional = (name: 'maxCostUsd' | 'maxDurationSeconds', text: string) => {
    const rest = without(draft, name);
    props.onChange(text.trim() === '' ? rest : { ...rest, [name]: readNumber(text) });
  };
  return (
    <fieldset disabled={props.disabled} className="card stack">
      <div className="grid-2">
        <label>
          Tope de costo (USD)
          <input
            type="number"
            min={0}
            step="any"
            placeholder="sin tope"
            value={numberText(draft.maxCostUsd)}
            onChange={(event) => {
              setOptional('maxCostUsd', event.target.value);
            }}
          />
          <small>Se mira entre pasos: no corta uno a la mitad.</small>
        </label>
        <label>
          Tiempo máximo del flujo (segundos)
          <input
            type="number"
            min={FLOW_LIMITS.minDurationSeconds}
            max={FLOW_LIMITS.maxDurationSeconds}
            placeholder={String(FLOW_LIMITS.defaultDurationSeconds)}
            value={numberText(draft.maxDurationSeconds)}
            onChange={(event) => {
              setOptional('maxDurationSeconds', event.target.value);
            }}
          />
          <small>Esperas incluidas. Vacío: 24 horas.</small>
        </label>
      </div>
      <Problems list={props.problems} />
    </fieldset>
  );
}

// ---------- Formulario de un paso ----------

interface StepFormProps {
  draft: FlowDraft;
  index: number;
  step: DraftStep;
  problems: readonly FlowProblem[];
  agents: readonly AgentOption[] | undefined;
  disabled: boolean;
  onChange: (draft: FlowDraft, selected?: number) => void;
}

interface BodyProps<T extends FlowStepType> {
  draft: FlowDraft;
  index: number;
  step: DraftStepOf<T>;
  slots: FieldProblems;
  agents: readonly AgentOption[] | undefined;
  set: (step: DraftStepOf<T>) => void;
}

const STEP_HELP: Record<FlowStepType, string> = {
  agent:
    'Corre un agente en un sandbox con el pedido y lo que se le elija de los pasos anteriores.',
  condition: 'Compara un campo de una salida anterior y sigue por la primera rama que coincide.',
  question: 'Pregunta en el hilo de Slack con botones y espera la respuesta.',
  review:
    'Un agente de solo lectura revisa el trabajo de un paso que escribe; con observaciones, se lo devuelve.',
  recording: 'Corre en el host una prueba de Maestro y graba video y pantallazos.',
  delivery: 'Publica en el hilo un texto, el nombre del branch o los archivos de un paso.',
};

function StepForm(props: StepFormProps) {
  const { draft, index, step } = props;
  const slots = fieldProblems(props.problems, stepAnchors(step));
  const set = (next: DraftStep) => {
    props.onChange(replaceStep(draft, index, next));
  };
  const body = (() => {
    const common = { draft, index, slots, agents: props.agents };
    switch (step.type) {
      case 'agent':
        return <AgentBody {...common} step={step} set={set} />;
      case 'condition':
        return <ConditionBody {...common} step={step} set={set} />;
      case 'question':
        return <QuestionBody {...common} step={step} set={set} />;
      case 'review':
        return <ReviewBody {...common} step={step} set={set} />;
      case 'recording':
        return <RecordingBody {...common} step={step} set={set} />;
      case 'delivery':
        return <DeliveryBody {...common} step={step} set={set} />;
    }
  })();

  return (
    <div className="stack" aria-label={`Paso ${step.key}`}>
      <div className="page-head">
        <h2>
          {FLOW_STEP_TYPE_LABELS[step.type]}{' '}
          {index === 0 && <span className="badge outline">arranca el flujo</span>}
        </h2>
        {!props.disabled && (
          <div className="toolbar">
            <button
              type="button"
              className="button small"
              disabled={index === 0}
              onClick={() => {
                props.onChange(moveStep(draft, index, -1), index - 1);
              }}
            >
              Subir
            </button>
            <button
              type="button"
              className="button small"
              disabled={index === draft.steps.length - 1}
              onClick={() => {
                props.onChange(moveStep(draft, index, 1), index + 1);
              }}
            >
              Bajar
            </button>
            <button
              type="button"
              className="button small"
              disabled={draft.steps.length >= FLOW_LIMITS.maxSteps}
              onClick={() => {
                const copy = duplicateStep(draft, index);
                props.onChange(copy.draft, copy.index);
              }}
            >
              Duplicar
            </button>
            <button
              type="button"
              className="button small danger"
              disabled={draft.steps.length === 1}
              onClick={() => {
                props.onChange(removeStep(draft, index), Math.max(index - 1, 0));
              }}
            >
              Quitar
            </button>
          </div>
        )}
      </div>
      <p className="muted">{STEP_HELP[step.type]}</p>
      <Problems list={slots.rest} />
      <div className="grid-2">
        <label>
          Clave
          <CommitInput
            label="Clave del paso"
            className="mono"
            value={step.key}
            invalid={slots.at('key').length > 0}
            onCommit={(key) => {
              props.onChange(renameStep(draft, index, key));
            }}
          />
          <small>Minúsculas, números y guiones. Al cambiarla, la siguen quienes la citan.</small>
          <Problems list={slots.at('key')} />
        </label>
        <label>
          Nombre (opcional)
          <input
            value={step.name ?? ''}
            onChange={(event) => {
              set({ ...step, name: event.target.value });
            }}
          />
          <Problems list={slots.at('name')} />
        </label>
      </div>
      <Problems list={slots.at('type')} />
      {body}
      {step.type !== 'condition' && (
        <TargetPicker
          label="Sigue hacia"
          draft={draft}
          selfKey={step.key}
          value={step.next ?? []}
          emptyText={
            step.type === 'question'
              ? 'Ningún paso: una pregunta tiene que seguir hacia alguno.'
              : 'Ningún paso: el flujo termina aquí.'
          }
          onChange={(next) => {
            set({ ...step, next });
          }}
          problems={slots.at('next')}
        />
      )}
    </div>
  );
}

// ---------- Agente ----------

function AgentBody({ draft, index, step, slots, agents, set }: BodyProps<'agent'>) {
  const config = step.config;
  const writes = config.repoAccess === 'write';
  return (
    <>
      <div className="grid-2">
        <AgentSelect
          label="Agente"
          value={config.agent}
          agents={agents}
          problems={slots.at('config.agent')}
          onChange={(agent) => {
            set({ ...step, config: { ...config, agent } });
          }}
        />
        <label>
          Acceso al repo
          <select
            value={config.repoAccess ?? 'read'}
            onChange={(event) => {
              const repoAccess = event.target.value === 'write' ? 'write' : 'read';
              // El bundle y la verificación solo valen en un paso que escribe: al dejar de
              // escribir se quitan.
              const rest = without(without(config, 'bundle'), 'verify');
              set({
                ...step,
                config:
                  repoAccess === 'write' ? { ...config, repoAccess } : { ...rest, repoAccess },
              });
            }}
          >
            <option value="read">Solo lee</option>
            <option value="write">Escribe en el branch del requerimiento</option>
          </select>
          <Problems list={slots.at('config.repoAccess')} />
        </label>
        <RepoSelect
          label="Repo"
          value={config.repo}
          emptyLabel="El del agente (o el principal)"
          problems={<Problems list={slots.at('config.repo')} />}
          onChange={(repo) => {
            const rest = without(config, 'repo');
            set({ ...step, config: repo === undefined ? rest : { ...rest, repo } });
          }}
        />
      </div>
      {(writes || config.bundle !== undefined) && (
        <div className="stack-tight">
          <label className="check">
            <input
              type="checkbox"
              checked={config.bundle === true}
              onChange={(event) => {
                const rest = without(config, 'bundle');
                set({ ...step, config: event.target.checked ? { ...rest, bundle: true } : rest });
              }}
            />
            Genera el bundle de JavaScript al terminar (para una Grabación del branch)
          </label>
          <Problems list={slots.at('config.bundle')} />
        </div>
      )}
      <div className="stack-tight">
        <label className="check">
          <input
            type="checkbox"
            checked={config.evidence === true}
            onChange={(event) => {
              // Sin marcar no se escribe: guardar sin tocar nada no crea una versión.
              const rest = without(config, 'evidence');
              set({ ...step, config: event.target.checked ? { ...rest, evidence: true } : rest });
            }}
          />
          Recibe la carpeta de evidencias del proyecto, de solo lectura (videos ya grabados en el
          host del runner)
        </label>
        <Problems list={slots.at('config.evidence')} />
      </div>
      <OutputEditor
        output={config.output}
        slots={slots}
        onChange={(output) => {
          const rest = without(config, 'output');
          set({ ...step, config: output === undefined ? rest : { ...rest, output } });
        }}
      />
      <InputsEditor
        draft={draft}
        index={index}
        inputs={step.inputs ?? EMPTY_INPUTS}
        slots={slots}
        onChange={(inputs) => {
          set({ ...step, inputs });
        }}
      />
    </>
  );
}

function OutputEditor(props: {
  output: DraftOutput | undefined;
  slots: FieldProblems;
  onChange: (output: DraftOutput | undefined) => void;
}) {
  const { output, slots } = props;
  const [renameError, setRenameError] = useState<string | null>(null);
  return (
    <section className="stack-tight" aria-label="Salida estructurada">
      <label className="check">
        <input
          type="checkbox"
          checked={output !== undefined}
          onChange={(event) => {
            props.onChange(event.target.checked ? newOutput() : undefined);
          }}
        />
        Deja una salida estructurada (salida.json) que otros pasos pueden usar
      </label>
      <Problems list={slots.at('config.output')} />
      {output !== undefined && (
        <>
          <div className="output-fields" role="list" aria-label="Campos de la salida">
            {Object.entries(output.properties).map(([name, field]) => (
              <OutputFieldRow
                key={name}
                name={name}
                field={field}
                required={(output.required ?? []).includes(name)}
                problems={slots.at(`config.output.properties.${name}`)}
                onRename={(to) => {
                  const renamed = renameOutputField(output, name, to);
                  if (renamed === null) {
                    setRenameError(`Ya hay un campo "${to}" en la salida.`);
                    return;
                  }
                  setRenameError(null);
                  props.onChange(renamed);
                }}
                onChange={(next) => {
                  props.onChange(setOutputField(output, name, next));
                }}
                onRequired={(required) => {
                  props.onChange(setOutputRequired(output, name, required));
                }}
                onRemove={() => {
                  props.onChange(removeOutputField(output, name));
                }}
              />
            ))}
          </div>
          {renameError !== null && (
            <p className="bad-text" role="alert">
              {renameError}
            </p>
          )}
          <Problems list={slots.at('config.output.required')} />
          <div>
            <button
              type="button"
              className="button small"
              disabled={Object.keys(output.properties).length >= FLOW_LIMITS.maxOutputFields}
              onClick={() => {
                props.onChange(addOutputField(output));
              }}
            >
              Agregar campo
            </button>
          </div>
        </>
      )}
    </section>
  );
}

const fieldTypeOf = (field: DraftOutputField): OutputFieldType => field.type;

function OutputFieldRow(props: {
  name: string;
  field: DraftOutputField;
  required: boolean;
  problems: readonly FlowProblem[];
  onRename: (name: string) => void;
  onChange: (field: DraftOutputField) => void;
  onRequired: (required: boolean) => void;
  onRemove: () => void;
}) {
  const { field } = props;
  const scalar = field.type === 'array' ? field.items : field;
  const setValues = (values: string[]) => {
    const withEnum = values.length > 0 ? { enum: values } : {};
    if (field.type === 'string') {
      const rest = without(field, 'enum');
      props.onChange({ ...rest, ...withEnum });
    } else if (field.type === 'array' && field.items.type === 'string') {
      const items = without(field.items, 'enum');
      props.onChange({ ...field, items: { ...items, ...withEnum } });
    }
  };
  return (
    <div className="output-field" role="listitem">
      <div className="output-field-head">
        <CommitInput
          label={`Nombre del campo ${props.name}`}
          className="mono"
          value={props.name}
          onCommit={props.onRename}
        />
        <select
          aria-label={`Tipo del campo ${props.name}`}
          value={fieldTypeOf(field)}
          onChange={(event) => {
            props.onChange(changeFieldType(field, event.target.value as OutputFieldType));
          }}
        >
          {OUTPUT_FIELD_TYPES.map((type) => (
            <option key={type} value={type}>
              {OUTPUT_FIELD_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
        {field.type === 'array' && (
          <select
            aria-label={`Tipo de cada elemento de ${props.name}`}
            value={field.items.type}
            onChange={(event) => {
              const items = changeFieldType(field.items, event.target.value as OutputFieldType);
              if (items.type !== 'array') props.onChange({ ...field, items });
            }}
          >
            {OUTPUT_FIELD_TYPES.filter((type) => type !== 'array').map((type) => (
              <option key={type} value={type}>
                de {OUTPUT_FIELD_TYPE_LABELS[type].toLowerCase()}
              </option>
            ))}
          </select>
        )}
        <label className="check" title="El agente tiene que dejar siempre este campo">
          <input
            type="checkbox"
            aria-label={`${props.name} es obligatorio`}
            checked={props.required}
            onChange={(event) => {
              props.onRequired(event.target.checked);
            }}
          />
          Siempre
        </label>
        <button
          type="button"
          className="button quiet small"
          aria-label={`Quitar el campo ${props.name}`}
          onClick={props.onRemove}
        >
          Quitar
        </button>
      </div>
      <label>
        <span className="sr-only">Descripción</span>
        <input
          aria-label={`Descripción del campo ${props.name}`}
          placeholder="Descripción: qué debe poner aquí el agente"
          value={field.description ?? ''}
          onChange={(event) => {
            const rest = without(field, 'description');
            const text = event.target.value;
            props.onChange(text === '' ? rest : { ...rest, description: text });
          }}
        />
      </label>
      {scalar.type === 'string' && (
        <div className="output-field-values">
          <span className="field-label">Valores posibles</span>
          <ValueList
            label={`Valores posibles de ${props.name}`}
            placeholder="cualquiera"
            values={scalar.enum ?? []}
            onChange={setValues}
          />
        </div>
      )}
      <Problems list={props.problems} />
    </div>
  );
}

/**
 * Qué recibe un paso Agente o Revisión: el pedido, salidas (enteras o algunos campos) y archivos
 * de pasos anteriores. Solo se ofrecen los pasos que corren antes y que dejan eso.
 */
function InputsEditor(props: {
  draft: FlowDraft;
  index: number;
  inputs: DraftInputs;
  slots: FieldProblems;
  onChange: (inputs: DraftInputs) => void;
}) {
  const { draft, inputs, slots } = props;
  const before = stepsBefore(draft, props.index);
  const outputs = inputs.outputs ?? [];
  const files = inputs.files ?? [];
  const withOutput = before.filter((step) => draftOutputFields(step) !== null);
  const withFiles = before.filter(leavesFiles);
  const offeredOutputs = new Set(withOutput.map((step) => step.key));
  const offeredFiles = new Set(withFiles.map((step) => step.key));
  const setOutputs = (next: typeof outputs) => {
    props.onChange({ ...inputs, outputs: next });
  };
  const setFiles = (next: typeof files) => {
    props.onChange({ ...inputs, files: next });
  };

  return (
    <section className="stack-tight" aria-label="Insumos">
      <span className="field-label">Recibe</span>
      <label className="check">
        <input
          type="checkbox"
          checked={inputs.request ?? true}
          onChange={(event) => {
            props.onChange({ ...inputs, request: event.target.checked });
          }}
        />
        El pedido original de la persona
      </label>
      <Problems list={[...slots.at('inputs'), ...slots.at('inputs.request')]} />

      {before.length === 0 && (
        <p className="muted">
          Ningún paso corre antes que este: conéctalo detrás de otros para recibir sus salidas o sus
          archivos.
        </p>
      )}

      {(withOutput.length > 0 || outputs.length > 0) && (
        <div className="stack-tight">
          <span className="field-label">Salidas de pasos anteriores</span>
          {withOutput.map((step) => {
            const position = outputs.findIndex((item) => item.step === step.key);
            const chosen = outputs[position];
            const fields = Object.keys(draftOutputFields(step) ?? {});
            return (
              <div key={step.key} className="stack-tight designer-input">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={chosen !== undefined}
                    onChange={(event) => {
                      setOutputs(
                        event.target.checked
                          ? [...outputs, { step: step.key }]
                          : outputs.filter((item) => item.step !== step.key),
                      );
                    }}
                  />
                  <span className="mono">{step.key}</span>
                </label>
                {chosen !== undefined && (
                  <div className="designer-nested stack-tight">
                    <label className="check">
                      <input
                        type="radio"
                        name={`salida-${step.key}`}
                        checked={chosen.fields === undefined}
                        onChange={() => {
                          setOutputs(
                            outputs.map((item, i) => (i === position ? { step: step.key } : item)),
                          );
                        }}
                      />
                      La salida entera
                    </label>
                    <label className="check">
                      <input
                        type="radio"
                        name={`salida-${step.key}`}
                        checked={chosen.fields !== undefined}
                        onChange={() => {
                          setOutputs(
                            outputs.map((item, i) =>
                              i === position
                                ? { step: step.key, fields: fields.slice(0, 1) }
                                : item,
                            ),
                          );
                        }}
                      />
                      Solo algunos campos
                    </label>
                    {chosen.fields !== undefined && (
                      <div className="chips">
                        {[...new Set([...fields, ...chosen.fields])].map((field) => (
                          <label key={field} className="check">
                            <input
                              type="checkbox"
                              checked={chosen.fields?.includes(field) ?? false}
                              onChange={(event) => {
                                const current = chosen.fields ?? [];
                                const next = event.target.checked
                                  ? [...current, field]
                                  : current.filter((name) => name !== field);
                                setOutputs(
                                  outputs.map((item, i) =>
                                    i === position ? { step: step.key, fields: next } : item,
                                  ),
                                );
                              }}
                            />
                            <span className="mono">{field}</span>
                            {!fields.includes(field) && <small>(no está en la salida)</small>}
                          </label>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {position >= 0 && <Problems list={slots.at(`inputs.outputs.${position}`)} />}
              </div>
            );
          })}
          {outputs.map((item, position) =>
            offeredOutputs.has(item.step) ? null : (
              <StaleInput
                key={`${item.step}-${position}`}
                text={`Salida de "${item.step}"`}
                problems={slots.at(`inputs.outputs.${position}`)}
                onRemove={() => {
                  setOutputs(outputs.filter((_, i) => i !== position));
                }}
              />
            ),
          )}
          <Problems list={slots.at('inputs.outputs')} />
        </div>
      )}

      {(withFiles.length > 0 || files.length > 0) && (
        <div className="stack-tight">
          <span className="field-label">Archivos de pasos anteriores</span>
          {withFiles.map((step) => {
            const position = files.findIndex((item) => item.step === step.key);
            return (
              <div key={step.key} className="stack-tight">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={position >= 0}
                    onChange={(event) => {
                      setFiles(
                        event.target.checked
                          ? [...files, { step: step.key }]
                          : files.filter((item) => item.step !== step.key),
                      );
                    }}
                  />
                  Los archivos de <span className="mono">{step.key}</span>
                </label>
                {position >= 0 && <Problems list={slots.at(`inputs.files.${position}`)} />}
              </div>
            );
          })}
          {files.map((item, position) =>
            offeredFiles.has(item.step) ? null : (
              <StaleInput
                key={`${item.step}-${position}`}
                text={`Archivos de "${item.step}"`}
                problems={slots.at(`inputs.files.${position}`)}
                onRemove={() => {
                  setFiles(files.filter((_, i) => i !== position));
                }}
              />
            ),
          )}
          <small className="muted">
            Hasta {FLOW_LIMITS.maxInputFiles} archivos entre todos los pasos; llegan como copias a
            una carpeta del sandbox que el pedido le indica.
          </small>
          <Problems list={slots.at('inputs.files')} />
        </div>
      )}
    </section>
  );
}

/** Un insumo que nombra un paso que ya no se ofrece: se ve, con su problema, y se puede quitar. */
function StaleInput(props: {
  text: string;
  problems: readonly FlowProblem[];
  onRemove: () => void;
}) {
  return (
    <div className="stack-tight">
      <span className="chip bad">
        <span>{props.text}</span>
        <button
          type="button"
          className="chip-remove"
          aria-label={`Quitar: ${props.text}`}
          onClick={props.onRemove}
        >
          ×
        </button>
      </span>
      <Problems list={props.problems} />
    </div>
  );
}

// ---------- Condición ----------

type ConditionValue = BranchValue;

/**
 * Los valores de una rama, con el control que pide el tipo del campo que se compara. La
 * comparación es estricta, así que un valor de otro tipo (o fuera del enumerado) no coincidiría
 * nunca: se muestra aparte, marcado, para quitarlo.
 */
function BranchValues(props: {
  field: DraftOutputField | undefined;
  values: readonly ConditionValue[];
  label: string;
  onChange: (values: ConditionValue[]) => void;
}) {
  const { field, values } = props;
  const toggle = (value: ConditionValue, on: boolean) => {
    props.onChange(on ? [...values, value] : values.filter((item) => item !== value));
  };
  const options: readonly ConditionValue[] | null =
    field?.type === 'boolean'
      ? [true, false]
      : field?.type === 'string' && field.enum !== undefined
        ? field.enum
        : null;
  const fits = (value: ConditionValue) =>
    fitsField(value, field) && (options === null || options.includes(value));
  const extra = values.filter((value) => !fits(value));
  const describe = (value: ConditionValue) =>
    typeof value === 'string' ? `"${value}"` : String(value);
  const leftovers = extra.length > 0 && (
    <ul className="chips" aria-label={`${props.label}: valores que el campo no puede tomar`}>
      {extra.map((value) => (
        <li key={describe(value)} className="chip bad">
          <span className="mono">{describe(value)}</span>
          <small>(el campo no puede tomarlo)</small>
          <button
            type="button"
            className="chip-remove"
            aria-label={`Quitar ${describe(value)}`}
            onClick={() => {
              props.onChange(values.filter((item) => item !== value));
            }}
          >
            ×
          </button>
        </li>
      ))}
    </ul>
  );

  if (options !== null) {
    return (
      <div className="stack-tight">
        <div className="chips" aria-label={props.label}>
          {options.map((value) => (
            <label key={String(value)} className="check">
              <input
                type="checkbox"
                checked={values.includes(value)}
                onChange={(event) => {
                  toggle(value, event.target.checked);
                }}
              />
              {typeof value === 'boolean' ? (
                value ? (
                  'verdadero'
                ) : (
                  'falso'
                )
              ) : (
                <span className="mono">{value}</span>
              )}
            </label>
          ))}
        </div>
        {leftovers}
      </div>
    );
  }
  const numeric = field?.type === 'number' || field?.type === 'integer';
  const kept = values.filter(fits);
  return (
    <div className="stack-tight">
      <ValueList
        label={props.label}
        placeholder={numeric ? 'un número' : 'un valor'}
        values={kept.map(String)}
        read={(text) => {
          if (text.trim() === '') return null;
          if (!numeric) return text;
          const value = Number(text);
          return fitsField(value, field) && Number.isFinite(value) ? String(value) : null;
        }}
        onChange={(texts) => {
          props.onChange([
            ...texts.map(
              (text) =>
                kept.find((value) => String(value) === text) ?? (numeric ? Number(text) : text),
            ),
            ...extra,
          ]);
        }}
      />
      {leftovers}
    </div>
  );
}

function ConditionBody({ draft, index, step, slots, set }: BodyProps<'condition'>) {
  const config = step.config;
  const before = stepsBefore(draft, index).filter((other) => draftOutputFields(other) !== null);
  const source = before.find((other) => other.key === config.step);
  const fields = source ? (draftOutputFields(source) ?? {}) : {};
  const field = Object.hasOwn(fields, config.field) ? fields[config.field] : undefined;
  const branches = config.branches ?? [];
  const setConfig = (next: Partial<typeof config>) => {
    set({ ...step, config: { ...config, ...next } });
  };
  return (
    <>
      <div className="grid-2">
        <StepSelect
          label="Compara la salida del paso"
          value={config.step}
          options={before}
          draft={draft}
          placeholder={before.length === 0 ? 'Ningún paso anterior deja salida' : 'Elige un paso…'}
          problems={slots.at('config.step')}
          onChange={(key) => {
            setConfig({ step: key, field: '' });
          }}
        />
        <FieldSelect
          label="Campo"
          value={config.field}
          fields={Object.keys(fields)}
          problems={slots.at('config.field')}
          onChange={(name) => {
            // Los valores de las ramas pasan al tipo del campo nuevo, si se puede.
            const next = Object.hasOwn(fields, name) ? fields[name] : undefined;
            setConfig({
              field: name,
              branches: branches.map((branch) => ({
                ...branch,
                values: fitBranchValues(branch.values, next),
              })),
            });
          }}
        />
      </div>
      <section className="stack-tight" aria-label="Ramas">
        <span className="field-label">Ramas (se toma la primera que coincide)</span>
        {branches.map((branch, position) => (
          <div key={position} className="designer-nested stack-tight">
            <div className="page-head">
              <strong>Rama {position + 1}</strong>
              <button
                type="button"
                className="button quiet small"
                onClick={() => {
                  setConfig({ branches: branches.filter((_, i) => i !== position) });
                }}
              >
                Quitar rama
              </button>
            </div>
            <Problems list={slots.at(`config.branches.${position}`)} />
            <span className="field-label">Si el campo vale</span>
            <BranchValues
              field={field}
              label={`Valores de la rama ${position + 1}`}
              values={branch.values}
              onChange={(values) => {
                setConfig({
                  branches: branches.map((item, i) =>
                    i === position ? { ...item, values } : item,
                  ),
                });
              }}
            />
            <Problems list={slots.at(`config.branches.${position}.values`)} />
            <TargetPicker
              label={`Rama ${position + 1}: sigue hacia`}
              draft={draft}
              selfKey={step.key}
              value={branch.next ?? []}
              emptyText="Ningún paso todavía: una rama tiene que seguir hacia alguno."
              problems={slots.at(`config.branches.${position}.next`)}
              onChange={(next) => {
                setConfig({
                  branches: branches.map((item, i) => (i === position ? { ...item, next } : item)),
                });
              }}
            />
          </div>
        ))}
        <Problems list={slots.at('config.branches')} />
        <div>
          <button
            type="button"
            className="button small"
            disabled={branches.length >= FLOW_LIMITS.maxBranches}
            onClick={() => {
              setConfig({ branches: [...branches, { values: [], next: [] }] });
            }}
          >
            Agregar rama
          </button>
        </div>
      </section>
      <TargetPicker
        label="Si ninguna coincide, sigue hacia"
        draft={draft}
        selfKey={step.key}
        value={config.otherwise ?? []}
        emptyText="Ningún paso: si ninguna rama coincide, el paso falla."
        problems={slots.at('config.otherwise')}
        onChange={(otherwise) => {
          setConfig({ otherwise });
        }}
      />
    </>
  );
}

// ---------- Pregunta ----------

function formatSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds % 86_400 === 0) return `${seconds / 86_400} d`;
  if (seconds % 3600 === 0) return `${seconds / 3600} h`;
  if (seconds % 60 === 0) return `${seconds / 60} min`;
  return `${seconds} s`;
}

function QuestionBody({ draft, index, step, slots, set }: BodyProps<'question'>) {
  const config = step.config;
  const setConfig = (next: Partial<typeof config>) => {
    set({ ...step, config: { ...config, ...next } });
  };
  const options = config.options;
  return (
    <>
      <TextWithReferences
        label="Pregunta"
        value={config.text}
        draft={draft}
        index={index}
        hint="Se publica en el hilo con un botón por opción. Puede citar campos como {{paso.campo}}."
        problems={slots.at('config.text')}
        onChange={(text) => {
          setConfig({ text });
        }}
      />
      <section className="stack-tight" aria-label="Opciones">
        <span className="field-label">Opciones (de 2 a {FLOW_LIMITS.maxOptions})</span>
        <table className="designer-table">
          <thead>
            <tr>
              <th>Valor</th>
              <th>Texto del botón</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {options.map((option, position) => (
              <tr key={position}>
                <td>
                  <input
                    aria-label={`Valor de la opción ${position + 1}`}
                    className="mono"
                    value={option.value}
                    onChange={(event) => {
                      const value = event.target.value;
                      setConfig({
                        options: options.map((item, i) =>
                          i === position ? { ...item, value } : item,
                        ),
                        // La opción por defecto sigue a su valor.
                        ...(config.defaultOption === option.value ? { defaultOption: value } : {}),
                      });
                    }}
                  />
                  <Problems list={slots.at(`config.options.${position}`)} />
                </td>
                <td>
                  <input
                    aria-label={`Texto de la opción ${position + 1}`}
                    value={option.label}
                    onChange={(event) => {
                      const label = event.target.value;
                      setConfig({
                        options: options.map((item, i) =>
                          i === position ? { ...item, label } : item,
                        ),
                      });
                    }}
                  />
                </td>
                <td>
                  <button
                    type="button"
                    className="button quiet small"
                    disabled={options.length <= 2}
                    onClick={() => {
                      const rest = without(config, 'defaultOption');
                      const removed = options.filter((_, i) => i !== position);
                      set({
                        ...step,
                        config:
                          config.defaultOption === option.value
                            ? { ...rest, options: removed }
                            : { ...config, options: removed },
                      });
                    }}
                  >
                    Quitar
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <Problems list={slots.at('config.options')} />
        <div>
          <button
            type="button"
            className="button small"
            disabled={options.length >= FLOW_LIMITS.maxOptions}
            onClick={() => {
              const n = options.length + 1;
              setConfig({ options: [...options, { value: `opcion-${n}`, label: `Opción ${n}` }] });
            }}
          >
            Agregar opción
          </button>
        </div>
      </section>
      <div className="grid-2">
        <label>
          Espera hasta (segundos)
          <input
            type="number"
            min={FLOW_LIMITS.minWaitSeconds}
            max={FLOW_LIMITS.maxWaitSeconds}
            value={numberText(config.timeoutSeconds)}
            aria-invalid={slots.at('config.timeoutSeconds').length > 0 ? true : undefined}
            onChange={(event) => {
              setConfig({ timeoutSeconds: readNumber(event.target.value) });
            }}
          />
          <small>
            {formatSeconds(config.timeoutSeconds)} · de {FLOW_LIMITS.minWaitSeconds} s a 7 días.
          </small>
          <Problems list={slots.at('config.timeoutSeconds')} />
        </label>
        <label>
          Si nadie responde
          <select
            value={config.defaultOption ?? ''}
            onChange={(event) => {
              const rest = without(config, 'defaultOption');
              const value = event.target.value;
              set({ ...step, config: value === '' ? rest : { ...rest, defaultOption: value } });
            }}
          >
            <option value="">El flujo vence</option>
            {config.defaultOption !== undefined &&
              !options.some((option) => option.value === config.defaultOption) && (
                <option value={config.defaultOption}>
                  {config.defaultOption} (no es una opción)
                </option>
              )}
            {options.map((option, position) => (
              <option key={position} value={option.value}>
                Se toma «{option.label}»
              </option>
            ))}
          </select>
          <Problems list={slots.at('config.defaultOption')} />
        </label>
      </div>
      <small className="muted">
        La respuesta queda en el campo <span className="mono">respuesta</span>: una Condición puede
        seguir por ella.
      </small>
    </>
  );
}

// ---------- Revisión ----------

function ReviewBody({ draft, index, step, slots, agents, set }: BodyProps<'review'>) {
  const config = step.config;
  const authors = stepsBefore(draft, index).filter((other) => other.type === 'agent');
  return (
    <>
      <div className="grid-2">
        <AgentSelect
          label="Agente revisor (solo lee)"
          value={config.agent}
          agents={agents}
          problems={slots.at('config.agent')}
          onChange={(agent) => {
            set({ ...step, config: { ...config, agent } });
          }}
        />
        <StepSelect
          label="Revisa el trabajo de"
          value={config.reviews}
          options={authors}
          draft={draft}
          placeholder={
            authors.length === 0 ? 'Ningún paso Agente corre antes' : 'Elige el paso que escribe…'
          }
          problems={slots.at('config.reviews')}
          onChange={(reviews) => {
            set({ ...step, config: { ...config, reviews } });
          }}
        />
        <label>
          Vueltas como mucho
          <input
            type="number"
            min={1}
            max={FLOW_LIMITS.maxRounds}
            value={numberText(config.maxRounds)}
            aria-invalid={slots.at('config.maxRounds').length > 0 ? true : undefined}
            onChange={(event) => {
              set({ ...step, config: { ...config, maxRounds: readNumber(event.target.value) } });
            }}
          />
          <small>Al llegar con observaciones, pregunta en el hilo si se sigue.</small>
          <Problems list={slots.at('config.maxRounds')} />
        </label>
      </div>
      <small className="muted">
        Deja <span className="mono">veredicto</span> (aprobado u observaciones) y{' '}
        <span className="mono">observaciones</span>. Con observaciones, el trabajo vuelve a su
        autor.
      </small>
      <InputsEditor
        draft={draft}
        index={index}
        inputs={step.inputs ?? EMPTY_INPUTS}
        slots={slots}
        onChange={(inputs) => {
          set({ ...step, inputs });
        }}
      />
    </>
  );
}

// ---------- Grabación ----------

function RecordingBody({ draft, index, step, slots, set }: BodyProps<'recording'>) {
  const config = step.config;
  const test = config.test;
  const fixed = typeof test === 'string';
  const before = stepsBefore(draft, index).filter((other) => {
    const fields = draftOutputFields(other);
    return fields !== null && Object.values(fields).some((field) => field.type === 'string');
  });
  const source = fixed ? undefined : before.find((other) => other.key === test.step);
  const textFields = Object.entries((source && draftOutputFields(source)) ?? {})
    .filter(([, field]) => field.type === 'string')
    .map(([name]) => name);
  const setTest = (next: typeof test) => {
    set({ ...step, config: { ...config, test: next } });
  };
  return (
    <>
      <div className="stack-tight">
        <span className="field-label">Prueba de Maestro</span>
        <label className="check">
          <input
            type="radio"
            name={`prueba-${step.key}`}
            checked={fixed}
            onChange={() => {
              setTest('');
            }}
          />
          Un nombre fijo
        </label>
        <label className="check">
          <input
            type="radio"
            name={`prueba-${step.key}`}
            checked={!fixed}
            onChange={() => {
              setTest({ step: '', field: '' });
            }}
          />
          El que dejó un paso anterior en su salida
        </label>
        {fixed ? (
          <label>
            Nombre de la prueba
            <input
              className="mono"
              placeholder="movimientos/lista.yaml"
              value={test}
              aria-invalid={slots.at('config.test').length > 0 ? true : undefined}
              onChange={(event) => {
                setTest(event.target.value);
              }}
            />
            <small>Relativo a la carpeta de pruebas de la receta del runner.</small>
          </label>
        ) : (
          <div className="grid-2">
            <StepSelect
              label="Paso"
              value={test.step}
              options={before}
              draft={draft}
              placeholder={
                before.length === 0 ? 'Ningún paso anterior deja un texto' : 'Elige un paso…'
              }
              onChange={(key) => {
                setTest({ step: key, field: '' });
              }}
            />
            <FieldSelect
              label="Campo"
              value={test.field}
              fields={textFields}
              onChange={(field) => {
                setTest({ step: test.step, field });
              }}
            />
          </div>
        )}
        <Problems list={slots.at('config.test')} />
      </div>
      <label>
        Qué código se graba
        <select
          value={config.source ?? 'base'}
          onChange={(event) => {
            set({
              ...step,
              config: { ...config, source: event.target.value === 'branch' ? 'branch' : 'base' },
            });
          }}
        >
          <option value="base">El branch base del proyecto</option>
          <option value="branch">El branch del requerimiento (con el bundle del sandbox)</option>
        </select>
        {config.source === 'branch' && (
          <small>
            Todo paso que escribe antes de este debe generar el bundle de JavaScript. Si el branch
            cambia lo nativo, pregunta en el hilo si se compila en el host.
          </small>
        )}
        <Problems list={slots.at('config.source')} />
      </label>
      <RepoSelect
        label="Repo que se graba"
        value={config.repo}
        emptyLabel={
          config.source === 'branch'
            ? 'El del paso que dejó el bundle'
            : 'El principal del proyecto'
        }
        problems={<Problems list={slots.at('config.repo')} />}
        onChange={(repo) => {
          const rest = without(config, 'repo');
          set({ ...step, config: repo === undefined ? rest : { ...rest, repo } });
        }}
      />
      <small className="muted">
        Deja el video y los pantallazos como archivos, y <span className="mono">video</span>{' '}
        (grabado o sin-video) y <span className="mono">cambiosNativos</span> en su salida.
      </small>
    </>
  );
}

// ---------- Entrega ----------

function DeliveryBody({ draft, index, step, slots, set }: BodyProps<'delivery'>) {
  const config = step.config;
  const sources = stepsBefore(draft, index).filter(leavesFiles);
  const text = config.text ?? '';
  const setText = (value: string) => {
    if (config.kind === 'text') {
      set({ ...step, config: { ...config, text: value } });
      return;
    }
    // En la de branch y la de archivos el texto es opcional: vacío no va.
    const rest = without(config, 'text');
    set({ ...step, config: value === '' ? rest : { ...rest, text: value } });
  };
  return (
    <>
      <label>
        Qué entrega
        <select
          value={config.kind}
          onChange={(event) => {
            const kind = event.target.value;
            const withText = config.text === undefined ? {} : { text: config.text };
            if (kind === 'files') {
              set({ ...step, config: { kind, step: '', ...withText } });
            } else if (kind === 'branch') {
              set({ ...step, config: { kind, ...withText } });
            } else {
              set({ ...step, config: { kind: 'text', text: config.text ?? '' } });
            }
          }}
        >
          <option value="text">Un texto</option>
          <option value="branch">El nombre del branch del requerimiento</option>
          <option value="files">Los archivos que dejó un paso</option>
        </select>
        <Problems list={slots.at('config.kind')} />
      </label>
      {config.kind === 'files' && (
        <StepSelect
          label="Archivos del paso"
          value={config.step}
          options={sources}
          draft={draft}
          placeholder={
            sources.length === 0 ? 'Ningún paso anterior deja archivos' : 'Elige un paso…'
          }
          problems={slots.at('config.step')}
          onChange={(key) => {
            set({ ...step, config: { ...config, step: key } });
          }}
        />
      )}
      <TextWithReferences
        label={config.kind === 'text' ? 'Texto' : 'Texto (opcional)'}
        value={text}
        draft={draft}
        index={index}
        hint={
          config.kind === 'branch'
            ? 'Después del texto va «Branch: code-mill/…».'
            : config.kind === 'files'
              ? 'Acompaña a los archivos, en un solo mensaje. Cada archivo puede pesar hasta 50 MiB.'
              : 'Puede citar campos como {{paso.campo}}.'
        }
        problems={slots.at('config.text')}
        onChange={setText}
      />
    </>
  );
}
