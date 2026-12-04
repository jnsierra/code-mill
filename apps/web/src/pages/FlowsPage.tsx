import {
  FLOW_STEP_TYPE_LABELS,
  agentListResponseSchema,
  flowExecutionProblems,
  flowStepPreviewResponseSchema,
  flowDetailResponseSchema,
  flowListResponseSchema,
  flowSaveResponseSchema,
  flowSchema,
  flowStepTargets,
  flowVersionContentSchema,
  parseFlowFile,
  sameFlowDefinition,
  validateFlowDefinition,
  type Flow,
  type FlowDefinition,
  type FlowDetailResponse,
  type FlowProblem,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { apiRequest, errorMessage } from '../api.js';
import { diffLines, hasChanges } from '../lib/diff.js';
import { formatDate } from '../lib/files.js';
import { Loading } from '../Loading.js';
import { useCanAdminister } from '../session.js';
import { Tabs } from '../Tabs.js';
import { Message } from './Message.js';
import { DiffBlock } from './SkillsPage.js';

export const FLOWS_KEY = ['flows'] as const;

const flowResponseSchema = z.object({ flow: flowSchema });

/** Punto de partida de un flujo nuevo: un agente y la entrega de un texto. */
const TEMPLATE = {
  steps: [
    {
      key: 'responder',
      name: 'Responder el pedido',
      type: 'agent',
      config: { agent: 'agente-question' },
      next: ['entregar'],
    },
    {
      key: 'entregar',
      type: 'delivery',
      config: { kind: 'text', text: 'Listo.' },
    },
  ],
};

export function formatDefinition(definition: unknown): string {
  return JSON.stringify(definition, null, 2);
}

/** Lo que el editor sabe del texto que tiene: la definición leída y sus problemas. */
export interface DraftCheck {
  definition: FlowDefinition | null;
  problems: FlowProblem[];
}

/**
 * Revisa el texto del editor con el validador de `core`, el mismo que usa el servidor. Sin la
 * lista de agentes (aún cargando) no se revisan los agentes: eso lo hará el servidor al guardar.
 */
export function checkDraft(
  text: string,
  agents: readonly { name: string; active: boolean }[] | undefined,
): DraftCheck {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : '';
    return {
      definition: null,
      problems: [
        { code: 'structure', step: null, field: null, message: `El JSON no es válido. ${detail}` },
      ],
    };
  }
  const result = validateFlowDefinition(data, { agents: agents ?? [] });
  if (agents !== undefined) return result;
  return {
    definition: result.definition,
    problems: result.problems.filter(
      (problem) => problem.code !== 'unknown_agent' && problem.code !== 'inactive_agent',
    ),
  };
}

export function FlowsPage() {
  return (
    <Routes>
      <Route index element={<FlowList />} />
      <Route path="nuevo" element={<NewFlow />} />
      <Route path=":id" element={<FlowDetail />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

function FlowList() {
  const canEdit = useCanAdminister();
  const list = useQuery({
    queryKey: FLOWS_KEY,
    queryFn: () => apiRequest('/api/flows', { schema: flowListResponseSchema }),
  });

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Flujos</h1>
          <p className="muted">
            Pasos que encadenan agentes. Un agente con un flujo asignado lo lanza en vez de una
            ejecución suelta.
          </p>
        </div>
        {canEdit && (
          <Link className="button primary" to="nuevo">
            Nuevo flujo
          </Link>
        )}
      </div>
      <p className="notice info block" role="note">
        Un flujo corre cuando se lanza un agente que lo tiene asignado, desde "Nueva ejecución" o
        mencionándolo en Slack. Hoy se ejecutan los pasos Agente, Condición y Entrega (de texto y de
        branch).
      </p>
      {list.isPending && <Loading label="Cargando flujos…" />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data?.flows.length === 0 && <p className="empty">Todavía no hay flujos.</p>}
      {list.data && list.data.flows.length > 0 && (
        <div className="card table-card">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Descripción</th>
                <th>Versión</th>
                <th>Pasos</th>
                <th>Agentes</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {list.data.flows.map((flow) => (
                <tr key={flow.id} className={flow.active ? undefined : 'inactive'}>
                  <td>
                    <Link to={flow.id}>{flow.name}</Link>
                  </td>
                  <td className="wrap">{flow.description}</td>
                  <td>v{flow.latestVersion}</td>
                  <td>{flow.stepCount}</td>
                  <td>{flow.agentCount}</td>
                  <td>
                    <span className={`badge ${flow.active ? 'ok' : 'off'}`}>
                      {flow.active ? 'activo' : 'inactivo'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// ---------- Editor provisional: la definición como JSON ----------

export function ProblemList({ problems }: { problems: FlowProblem[] }) {
  return (
    <div className="stack-tight" role="alert">
      <p className="notice error">
        {problems.length === 1
          ? 'La definición tiene 1 problema.'
          : `La definición tiene ${problems.length} problemas.`}
      </p>
      <ul className="plain-list" aria-label="Problemas de la definición">
        {problems.map((problem, index) => (
          <li key={index}>
            <span>
              <span className="badge bad mono">{problem.step ?? 'flujo'}</span>{' '}
              {problem.field !== null && <span className="mono">{problem.field} · </span>}
              {problem.message}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function describeNext(step: FlowDefinition['steps'][number]): string {
  const keys = [...new Set(flowStepTargets(step).flatMap((group) => group.keys))];
  return keys.length === 0 ? 'fin' : keys.join(', ');
}

/** Resumen de una definición válida, para leerla sin recorrer el JSON. */
export function StepSummary({ definition }: { definition: FlowDefinition }) {
  return (
    <table aria-label="Pasos del flujo">
      <thead>
        <tr>
          <th>Paso</th>
          <th>Tipo</th>
          <th>Agente</th>
          <th>Sigue hacia</th>
        </tr>
      </thead>
      <tbody>
        {definition.steps.map((step) => (
          <tr key={step.key}>
            <td>
              <span className="mono">{step.key}</span>
              {step.name !== '' && <span className="muted"> · {step.name}</span>}
            </td>
            <td>
              {FLOW_STEP_TYPE_LABELS[step.type]}
              {step.type === 'agent' && step.config.repoAccess === 'write' && (
                <span className="muted"> · escribe</span>
              )}
            </td>
            <td className="mono">
              {step.type === 'agent' || step.type === 'review' ? step.config.agent : '—'}
            </td>
            <td className="mono">{describeNext(step)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function FormatHelp() {
  return (
    <details>
      <summary>Formato de la definición</summary>
      <div className="stack-tight">
        <p className="muted">
          Un objeto con <span className="mono">steps</span>: la lista de pasos. El flujo arranca por
          el primero. Cada paso lleva <span className="mono">key</span> (minúsculas, números y
          guiones), <span className="mono">type</span>, <span className="mono">config</span> y{' '}
          <span className="mono">next</span>: los pasos a los que sigue. Varios pasos en{' '}
          <span className="mono">next</span> se abren en paralelo; sin ninguno, el flujo termina
          ahí.
        </p>
        <ul className="plain-list">
          <li>
            <span>
              <span className="mono">agent</span> · <span className="mono">config.agent</span>{' '}
              (nombre del agente), <span className="mono">repoAccess</span> (
              <span className="mono">read</span> o <span className="mono">write</span>),{' '}
              <span className="mono">output</span> (esquema de su salida) e{' '}
              <span className="mono">inputs</span> (pedido, salidas y archivos que recibe). Con{' '}
              <span className="mono">inputs.files</span> recibe los archivos que dejó otro paso (
              <span className="mono">{'[{ "step": "…" }]'}</span>), en una carpeta del sandbox que
              su pedido le indica: hasta 20 archivos y 200 MiB entre todos.
            </span>
          </li>
          <li>
            <span>
              <span className="mono">condition</span> · compara{' '}
              <span className="mono">config.step</span> y <span className="mono">field</span> con
              los <span className="mono">values</span> de cada rama de{' '}
              <span className="mono">branches</span>; <span className="mono">otherwise</span> si
              ninguna coincide.
            </span>
          </li>
          <li>
            <span>
              <span className="mono">question</span> · <span className="mono">text</span>,{' '}
              <span className="mono">options</span> (<span className="mono">value</span> y{' '}
              <span className="mono">label</span>), <span className="mono">timeoutSeconds</span> y{' '}
              <span className="mono">defaultOption</span>. Deja la respuesta en el campo{' '}
              <span className="mono">respuesta</span>.
            </span>
          </li>
          <li>
            <span>
              <span className="mono">review</span> · <span className="mono">agent</span> (el
              revisor, que solo lee), <span className="mono">reviews</span> (el paso Agente que
              revisa, que debe escribir) y <span className="mono">maxRounds</span> (cuántas veces
              revisa como mucho). Deja <span className="mono">veredicto</span> y{' '}
              <span className="mono">observaciones</span>; con observaciones, el trabajo vuelve a su
              autor y, al llegar al máximo, pregunta en el hilo si se sigue.
            </span>
          </li>
          <li>
            <span>
              <span className="mono">recording</span> · <span className="mono">test</span> (nombre
              de la prueba, o <span className="mono">step</span> y{' '}
              <span className="mono">field</span> de donde sale) y{' '}
              <span className="mono">source</span> (<span className="mono">base</span> o{' '}
              <span className="mono">branch</span>). El nombre es relativo a la carpeta de pruebas
              de la receta del runner (<span className="mono">movimientos/lista.yaml</span>). Con{' '}
              <span className="mono">branch</span> graba el branch del requerimiento con el bundle
              de JavaScript del último paso que escribió (todo paso que escribe antes lleva{' '}
              <span className="mono">bundle: true</span>); si ese branch cambia lo nativo, pregunta
              en el hilo si se compila en el host. Deja el video y los pantallazos como archivos del
              paso, y <span className="mono">video</span> (<span className="mono">grabado</span> o{' '}
              <span className="mono">sin-video</span>) y{' '}
              <span className="mono">cambiosNativos</span> en su salida.
            </span>
          </li>
          <li>
            <span>
              <span className="mono">delivery</span> · <span className="mono">kind</span>:{' '}
              <span className="mono">text</span> (con <span className="mono">text</span>),{' '}
              <span className="mono">branch</span> o <span className="mono">files</span> (con{' '}
              <span className="mono">step</span>: sube al hilo, en un solo mensaje, todos los
              archivos que dejó ese paso, con el <span className="mono">text</span> si lo lleva).
              Cada archivo puede pesar hasta 50 MiB; si alguno no cabe o Slack los rechaza, el paso
              falla y no se publica ninguno.
            </span>
          </li>
        </ul>
        <p className="muted">
          Un texto puede citar un campo de una salida anterior como{' '}
          <span className="mono">{'{{paso.campo}}'}</span>.
        </p>
      </div>
    </details>
  );
}

function FlowEditor(props: {
  initialText: string;
  /** Definición vigente: guardar algo igual no crea versión, así que no se ofrece. */
  current?: FlowDefinition;
  disabled: boolean;
  pending: boolean;
  submitLabel: string;
  error: unknown;
  onSubmit: (definition: FlowDefinition) => void;
  /** Al importar un archivo que trae nombre y descripción. */
  onImport?: (file: { name: string | null; description: string | null }) => void;
}) {
  const [text, setText] = useState(props.initialText);
  const [importError, setImportError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // La misma lista que la pantalla Agentes: el validador necesita saber cuáles existen.
  const agents = useQuery({
    queryKey: ['agents'],
    queryFn: () => apiRequest('/api/agents', { schema: agentListResponseSchema }),
  });
  const check = checkDraft(text, agents.data?.agents);
  const valid = check.definition !== null && check.problems.length === 0;
  const unchanged =
    props.current !== undefined &&
    check.definition !== null &&
    sameFlowDefinition(check.definition, props.current);

  async function importFile(file: File) {
    const parsed = parseFlowFile(await file.text());
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    setImportError(null);
    setText(formatDefinition(parsed.definition));
    props.onImport?.({ name: parsed.name, description: parsed.description });
  }

  return (
    <form
      className="card stack"
      aria-label="Editor del flujo"
      onSubmit={(event) => {
        event.preventDefault();
        if (check.definition !== null && valid) props.onSubmit(check.definition);
      }}
    >
      <fieldset disabled={props.disabled} className="stack">
        <label>
          <span className="field-head">
            Definición (JSON)
            <span className="mono">editor provisional</span>
          </span>
          <textarea
            className="mono editor"
            rows={24}
            spellCheck={false}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
        </label>
        <FormatHelp />
        {valid && check.definition !== null ? (
          <>
            <p className="muted" role="status">
              {`Definición válida: ${check.definition.steps.length} ${check.definition.steps.length === 1 ? 'paso' : 'pasos'}.`}
            </p>
            <StepSummary definition={check.definition} />
          </>
        ) : (
          <ProblemList problems={check.problems} />
        )}
        {!props.disabled && (
          <div className="toolbar">
            <button
              type="submit"
              className="button primary"
              disabled={props.pending || !valid || unchanged}
            >
              {props.pending ? 'Guardando…' : props.submitLabel}
            </button>
            <input
              ref={picker}
              type="file"
              accept=".json,application/json"
              hidden
              aria-label="Archivo JSON del flujo"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importFile(file);
                event.target.value = '';
              }}
            />
            <button type="button" className="button" onClick={() => picker.current?.click()}>
              Importar JSON
            </button>
            {unchanged && <span className="muted">Sin cambios respecto a la versión vigente.</span>}
          </div>
        )}
      </fieldset>
      {importError !== null && (
        <p className="notice error" role="alert">
          {importError}
        </p>
      )}
      {props.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(props.error)}
        </p>
      )}
    </form>
  );
}

function NewFlow() {
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: (definition: FlowDefinition) =>
      apiRequest('/api/flows', {
        method: 'POST',
        body: { name, description, definition },
        schema: flowSaveResponseSchema,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: FLOWS_KEY });
      await navigate(`../${result.flow.id}`);
    },
  });

  if (!canEdit) return <Message title="Sin permiso">Solo un administrador crea flujos.</Message>;
  return (
    <section className="stack">
      <p>
        <Link to="..">← Flujos</Link>
      </p>
      <h1>Nuevo flujo</h1>
      <div className="card grid-2">
        <label>
          Nombre
          <input
            required
            className="mono"
            placeholder="flujo-de-ayuda"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label>
          Descripción
          <input
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
      </div>
      <FlowEditor
        initialText={formatDefinition(TEMPLATE)}
        disabled={false}
        pending={create.isPending}
        submitLabel="Crear flujo"
        error={create.error}
        onSubmit={create.mutate}
        onImport={(file) => {
          // Lo que la persona ya escribió manda sobre lo que trae el archivo.
          if (name === '' && file.name !== null) setName(file.name);
          if (description === '' && file.description !== null) setDescription(file.description);
        }}
      />
    </section>
  );
}

// ---------- Detalle ----------

function FlowDetail() {
  const { id = '' } = useParams();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: [...FLOWS_KEY, id],
    queryFn: () => apiRequest(`/api/flows/${id}`, { schema: flowDetailResponseSchema }),
  });
  // También la lista de agentes: muestra el flujo asignado a cada uno.
  const reload = async () => {
    await client.invalidateQueries({ queryKey: FLOWS_KEY });
    await client.invalidateQueries({ queryKey: ['agents'] });
  };
  const save = useMutation({
    mutationFn: (definition: FlowDefinition) =>
      apiRequest(`/api/flows/${id}/versions`, {
        method: 'POST',
        body: { definition },
        schema: flowSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  const restore = useMutation({
    mutationFn: (version: number) =>
      apiRequest(`/api/flows/${id}/restore`, {
        method: 'POST',
        body: { version },
        schema: flowSaveResponseSchema,
      }),
    onSuccess: reload,
  });

  if (detail.isPending) return <Loading label="Cargando flujo…" rows={4} />;
  if (detail.isError) {
    return <Message title="No se pudo abrir el flujo">{errorMessage(detail.error)}</Message>;
  }
  const { flow, current, versions, agents, problems } = detail.data;

  return (
    <section className="stack">
      <p>
        <Link to="..">← Flujos</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>
            {flow.name} <span className="badge outline mono">v{current.version}</span>{' '}
            <span className={`badge ${flow.active ? 'ok' : 'off'}`}>
              {flow.active ? 'Activo' : 'Inactivo'}
            </span>
          </h1>
          {flow.description !== '' && <p className="muted">{flow.description}</p>}
        </div>
        <div className="toolbar">
          <a className="button" href={`/api/flows/${id}/export`} download>
            Exportar JSON
          </a>
        </div>
      </div>
      {problems.length > 0 && (
        <div className="card stack">
          <h2>La versión vigente ya no es válida</h2>
          <p className="muted">
            Era válida al guardarla. Desde entonces cambió algún agente que usa: corrígela y guarda
            una versión nueva.
          </p>
          <ProblemList problems={problems} />
        </div>
      )}

      {problems.length === 0 && flowExecutionProblems(current.definition).length > 0 && (
        <div className="card stack">
          <h2>Este flujo todavía no se puede ejecutar</h2>
          <p className="muted">
            La definición es válida y se puede guardar, pero usa pasos que el motor aún no corre.
            Lanzarlo responde con este mismo aviso.
          </p>
          <ProblemList problems={flowExecutionProblems(current.definition)} />
        </div>
      )}

      <Tabs
        label="Secciones del flujo"
        tabs={[
          {
            id: 'definicion',
            label: 'Definición',
            content: (
              <>
                <FlowEditor
                  key={current.id}
                  initialText={formatDefinition(current.definition)}
                  current={current.definition}
                  disabled={!canEdit}
                  pending={save.isPending}
                  submitLabel="Guardar como versión nueva"
                  error={save.error}
                  onSubmit={save.mutate}
                />
                {save.isSuccess && (
                  <p className="notice" role="status">
                    Guardada la versión {save.data.version}.
                  </p>
                )}
              </>
            ),
          },
          {
            id: 'vista-previa',
            label: 'Vista previa',
            content: <StepPreview flowId={id} definition={current.definition} />,
          },
          {
            id: 'ajustes',
            label: 'Ajustes y agentes',
            content: (
              <>
                <FlowSettings
                  key={flow.updatedAt.toISOString()}
                  flow={flow}
                  canEdit={canEdit}
                  onSaved={reload}
                />
                <div className="card stack">
                  <h2>Agentes que lo tienen asignado</h2>
                  {agents.length === 0 ? (
                    <p className="muted">
                      Ninguno. Se asigna en la pantalla del agente, pestaña "Ajustes y Slack".
                    </p>
                  ) : (
                    <ul className="plain-list">
                      {agents.map((agent) => (
                        <li key={agent.id}>
                          <Link to={`/agentes/${agent.id}?tab=slack`}>{agent.name}</Link>
                          <span className={`badge ${agent.active ? 'ok' : 'off'}`}>
                            {agent.active ? 'activo' : 'inactivo'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </>
            ),
          },
          {
            id: 'historial',
            label: 'Historial',
            content: (
              <div className="card stack">
                <h2>Versiones</h2>
                {restore.isError && (
                  <p className="notice error" role="alert">
                    {errorMessage(restore.error)}
                  </p>
                )}
                <table>
                  <thead>
                    <tr>
                      <th>Versión</th>
                      <th>Fecha</th>
                      <th>Autor</th>
                      <th>Pasos</th>
                      <th aria-label="Acciones" />
                    </tr>
                  </thead>
                  <tbody>
                    {versions.map((version) => (
                      <tr key={version.id}>
                        <td>
                          v{version.version}
                          {version.version === current.version && (
                            <span className="muted"> (vigente)</span>
                          )}
                        </td>
                        <td>{formatDate(version.createdAt)}</td>
                        <td>{version.createdByEmail ?? '—'}</td>
                        <td>{version.stepCount}</td>
                        <td className="actions">
                          <a
                            className="button quiet"
                            href={`/api/flows/${id}/export?version=${version.version}`}
                            download
                          >
                            Exportar
                          </a>
                          {canEdit && version.version !== current.version && (
                            <button
                              type="button"
                              className="button quiet"
                              disabled={restore.isPending}
                              onClick={() => {
                                restore.mutate(version.version);
                              }}
                            >
                              Restaurar
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {versions.length > 1 && <FlowCompare flowId={id} versions={versions} />}
              </div>
            ),
          },
        ]}
      />
    </section>
  );
}

/**
 * Lo que recibiría el agente de un paso. El servidor lo arma con las mismas funciones que usa
 * la ejecución; aquí solo se muestra.
 */
export function StepPreview(props: { flowId: string; definition: FlowDefinition }) {
  const agentSteps = props.definition.steps.filter((step) => step.type === 'agent');
  const [selected, setSelected] = useState('');
  const key = selected || (agentSteps[0]?.key ?? '');
  const preview = useQuery({
    queryKey: [...FLOWS_KEY, props.flowId, 'preview', key],
    queryFn: () =>
      apiRequest(`/api/flows/${props.flowId}/steps/${key}/preview`, {
        schema: flowStepPreviewResponseSchema,
      }),
    enabled: key !== '',
  });

  if (agentSteps.length === 0) {
    return (
      <div className="card stack">
        <h2>Vista previa de un paso</h2>
        <p className="muted">Este flujo no tiene pasos Agente.</p>
      </div>
    );
  }
  return (
    <div className="card stack">
      <h2>Vista previa de un paso</h2>
      <p className="muted">
        El prompt que recibiría el agente del paso si el flujo se lanzara ahora, con la versión
        vigente de ese agente. En el lugar del pedido y de las salidas de otros pasos van unos de
        ejemplo.
      </p>
      <label>
        Paso
        <select
          value={key}
          onChange={(event) => {
            setSelected(event.target.value);
          }}
        >
          {agentSteps.map((step) => (
            <option key={step.key} value={step.key}>
              {step.key}
              {step.name !== '' && ` · ${step.name}`}
            </option>
          ))}
        </select>
      </label>
      {preview.isPending && <Loading label="Armando la vista previa…" rows={3} />}
      {preview.isError && (
        <p className="notice error" role="alert">
          {errorMessage(preview.error)}
        </p>
      )}
      {preview.data && (
        <>
          <p className="muted">
            Agente <span className="mono">{preview.data.agentName}</span> v
            {preview.data.agentVersion} · {preview.data.engine} · {preview.data.model} ·{' '}
            {preview.data.repoAccess === 'write' ? 'escribe en el branch' : 'solo lee'}
            {preview.data.skills.length > 0 &&
              ` · skills: ${preview.data.skills.map((skill) => `${skill.name} v${skill.version}`).join(', ')}`}
          </p>
          <pre className="instruction">{preview.data.prompt}</pre>
        </>
      )}
    </div>
  );
}

function FlowSettings(props: { flow: Flow; canEdit: boolean; onSaved: () => unknown }) {
  const { flow } = props;
  const [name, setName] = useState(flow.name);
  const [description, setDescription] = useState(flow.description);
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest(`/api/flows/${flow.id}`, { method: 'PATCH', body, schema: flowResponseSchema }),
    onSuccess: props.onSaved,
  });

  return (
    <form
      className="card stack"
      aria-label="Ajustes del flujo"
      onSubmit={(event) => {
        event.preventDefault();
        update.mutate({ name, description });
      }}
    >
      <h2>Ajustes (sin versión)</h2>
      <fieldset disabled={!props.canEdit} className="stack">
        <div className="grid-2">
          <label>
            Nombre
            <input
              required
              className="mono"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </label>
          <label>
            Descripción
            <input
              value={description}
              onChange={(event) => {
                setDescription(event.target.value);
              }}
            />
          </label>
        </div>
        <p className="muted">
          Un flujo no se borra: se desactiva. Inactivo no se puede asignar a un agente; los que ya
          lo tienen lo conservan.
        </p>
        {props.canEdit && (
          <div className="toolbar">
            <button type="submit" className="button primary" disabled={update.isPending}>
              Guardar ajustes
            </button>
            <button
              type="button"
              className="button"
              disabled={update.isPending}
              onClick={() => {
                update.mutate({ active: !flow.active });
              }}
            >
              {flow.active ? 'Desactivar flujo' : 'Activar flujo'}
            </button>
          </div>
        )}
      </fieldset>
      {update.isError && (
        <p className="notice error" role="alert">
          {errorMessage(update.error)}
        </p>
      )}
    </form>
  );
}

function FlowCompare(props: { flowId: string; versions: FlowDetailResponse['versions'] }) {
  const numbers = props.versions.map((version) => version.version);
  const [from, setFrom] = useState(numbers[1] ?? 1);
  const [to, setTo] = useState(numbers[0] ?? 1);
  const load = (version: number) => ({
    queryKey: [...FLOWS_KEY, props.flowId, 'version', version] as const,
    queryFn: () =>
      apiRequest(`/api/flows/${props.flowId}/versions/${version}`, {
        schema: flowVersionContentSchema,
      }),
    staleTime: Infinity, // una versión no cambia nunca
  });
  const before = useQuery(load(from));
  const after = useQuery(load(to));
  const select = (value: number, onChange: (value: number) => void, label: string) => (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      >
        {numbers.map((number) => (
          <option key={number} value={number}>
            v{number}
          </option>
        ))}
      </select>
    </label>
  );
  const lines =
    before.data && after.data
      ? diffLines(formatDefinition(before.data.definition), formatDefinition(after.data.definition))
      : null;

  return (
    <div className="stack">
      <h2>Comparar versiones</h2>
      <div className="inline-form">
        {select(from, setFrom, 'De')}
        {select(to, setTo, 'A')}
      </div>
      {(before.isError || after.isError) && (
        <p className="notice error" role="alert">
          {errorMessage(before.error ?? after.error)}
        </p>
      )}
      {from === to && <p className="muted">Elige dos versiones distintas.</p>}
      {from !== to &&
        lines !== null &&
        (hasChanges(lines) ? <DiffBlock lines={lines} /> : <p className="muted">Sin cambios.</p>)}
    </div>
  );
}
