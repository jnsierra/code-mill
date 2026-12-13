import {
  agentListResponseSchema,
  flowDefinitionSchema,
  flowExecutionProblems,
  flowDetailResponseSchema,
  flowListResponseSchema,
  flowSaveResponseSchema,
  flowSchema,
  flowVersionContentSchema,
  projectDetailResponseSchema,
  parseFlowFile,
  sameFlowDefinition,
  validateFlowDefinition,
  type Flow,
  type FlowDefinition,
  type FlowDetailResponse,
  type FlowProblem,
  type FlowValidationContext,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { apiRequest, errorMessage } from '../api.js';
import { CopyButton } from '../CopyButton.js';
import {
  compareFlowDefinitions,
  hasFlowChanges,
  type FlowComparison,
} from '../lib/flow-compare.js';
import type { FlowDraft } from '../lib/flow-draft.js';
import { diffLines, hasChanges } from '../lib/diff.js';
import { formatDate } from '../lib/files.js';
import { Loading } from '../Loading.js';
import { useCanAdminister } from '../session.js';
import { Tabs } from '../Tabs.js';
import { FlowForm } from './FlowForm.js';
import { DraftPreview } from './FlowPreview.js';
import { Message } from './Message.js';
import { SaveStatus, saveResultOf, type SaveResult } from '../SaveStatus.js';
import { DiffBlock } from './SkillsPage.js';
import { useProjectScope } from '../project.js';

export const FLOWS_KEY = ['flows'] as const;

const flowResponseSchema = z.object({ flow: flowSchema });

/** Punto de partida de un flujo nuevo: un agente y la entrega de un texto. */
const TEMPLATE: FlowDraft = {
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
  agents: readonly { name: string; active: boolean; repoName?: string | null }[] | undefined,
  repos?: FlowValidationContext['repos'],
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
  return checkDefinition(data, agents, repos);
}

/** Revisa el borrador del formulario, igual que `checkDraft` revisa el texto del JSON. */
export function checkDefinition(
  value: unknown,
  agents: readonly { name: string; active: boolean; repoName?: string | null }[] | undefined,
  /** Los repos del proyecto. Mientras no llegan, no se revisa nada de repos. */
  repos?: FlowValidationContext['repos'],
): DraftCheck {
  const result = validateFlowDefinition(value, {
    agents: (agents ?? []).map((agent) => ({
      name: agent.name,
      active: agent.active,
      repo: agent.repoName ?? null,
    })),
    ...(repos === undefined ? {} : { repos }),
  });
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
  const scope = useProjectScope();
  const canEdit = useCanAdminister();
  const list = useQuery({
    queryKey: scope.key(...FLOWS_KEY),
    queryFn: () => apiRequest(scope.api('/flows'), { schema: flowListResponseSchema }),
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
        mencionándolo en Slack.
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
// ---------- Editor: formulario, vista previa y JSON ----------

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

/** Lee el texto del JSON avanzado como borrador del formulario, si tiene la forma esperada. */
export function readJsonDraft(text: string): FlowDraft | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const parsed = flowDefinitionSchema.safeParse(data);
  return parsed.success ? parsed.data : null;
}

type EditorView = 'form' | 'preview' | 'json';
const EDITOR_VIEWS: { id: EditorView; label: string }[] = [
  { id: 'form', label: 'Formulario' },
  { id: 'preview', label: 'Vista previa' },
  { id: 'json', label: 'JSON (avanzado)' },
];

export interface FlowEditorProps {
  initial: FlowDraft;
  /** Definición vigente: guardar algo igual no crea versión, así que no se ofrece. */
  current?: FlowDefinition;
  /** El flujo guardado, para la vista previa de su versión vigente. */
  flowId?: string;
  disabled: boolean;
  pending: boolean;
  submitLabel: string;
  /** El resultado del último guardado: sale en la barra, junto al botón. */
  result: SaveResult;
  onSubmit: (definition: FlowDefinition) => void;
  /** Al importar un archivo que trae nombre y descripción. */
  onImport?: (file: { name: string | null; description: string | null }) => void;
  /** Vista con la que abre; las pruebas la fijan. */
  initialView?: EditorView;
}

/**
 * El editor de un flujo: el formulario, la vista previa de cada paso y el JSON como vista
 * avanzada (para importar, exportar o pegar). Las tres miran el mismo borrador. Un cambio en el
 * JSON pasa al formulario en cuanto tiene la forma esperada; mientras no la tenga, el formulario
 * lo dice y no se puede guardar.
 */
export function FlowEditor(props: FlowEditorProps) {
  const scope = useProjectScope();
  const [draft, setDraft] = useState<FlowDraft>(props.initial);
  const [jsonText, setJsonText] = useState<string | null>(null);
  const [view, setView] = useState<EditorView>(props.initialView ?? 'form');
  const [selected, setSelected] = useState(0);
  const [importError, setImportError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // La misma lista que la pantalla Agentes: el validador necesita saber cuáles existen.
  const agents = useQuery({
    queryKey: scope.key('agents'),
    queryFn: () => apiRequest(scope.api('/agents'), { schema: agentListResponseSchema }),
  });
  // Los repos del proyecto: un paso puede decir en cuál trabaja. Es la misma consulta, y la
  // misma clave, que los ajustes del proyecto.
  const project = useQuery({
    queryKey: scope.key('project'),
    queryFn: () => apiRequest(`/api/projects/${scope.id}`, { schema: projectDetailResponseSchema }),
  });
  const repos = project.data?.repos;
  // Un JSON sin la forma esperada no llega al borrador: se revisa el texto.
  const jsonPending = jsonText !== null && readJsonDraft(jsonText) === null;
  const check =
    jsonText !== null && jsonPending
      ? checkDraft(jsonText, agents.data?.agents, repos)
      : checkDefinition(draft, agents.data?.agents, repos);
  const valid = check.definition !== null && check.problems.length === 0;
  const unchanged =
    props.current !== undefined &&
    check.definition !== null &&
    sameFlowDefinition(check.definition, props.current);

  const changeDraft = (next: FlowDraft, nextSelected?: number) => {
    setDraft(next);
    setJsonText(null);
    if (nextSelected !== undefined) setSelected(nextSelected);
  };
  const changeJson = (text: string) => {
    setJsonText(text);
    const read = readJsonDraft(text);
    if (read !== null) {
      setDraft(read);
      setSelected((current) => Math.min(current, read.steps.length - 1));
    }
  };

  async function importFile(file: File) {
    const parsed = parseFlowFile(await file.text());
    if (!parsed.ok) {
      setImportError(parsed.error);
      return;
    }
    setImportError(null);
    const text = formatDefinition(parsed.definition);
    changeJson(text);
    if (readJsonDraft(text) === null) setView('json');
    props.onImport?.({ name: parsed.name, description: parsed.description });
  }

  return (
    <form
      className="stack"
      aria-label="Editor del flujo"
      onSubmit={(event) => {
        // Con tantos campos de una línea, Enter no guarda: guardar crea una versión y es a
        // propósito, con el botón.
        event.preventDefault();
      }}
    >
      <div className="segmented" role="tablist" aria-label="Vista del editor">
        {EDITOR_VIEWS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={view === item.id}
            aria-pressed={view === item.id}
            onClick={() => {
              setView(item.id);
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {view === 'form' &&
        (jsonPending ? (
          <div className="card stack">
            <p className="notice warn" role="status">
              El JSON tiene cambios que el formulario no puede mostrar porque no tiene la forma
              esperada. Corrígelos en la vista JSON o descártalos.
            </p>
            <ProblemList problems={check.problems} />
            <div className="toolbar">
              <button
                type="button"
                className="button"
                onClick={() => {
                  setJsonText(null);
                }}
              >
                Descartar los cambios del JSON
              </button>
            </div>
          </div>
        ) : (
          <FlowForm
            draft={draft}
            problems={check.problems}
            agents={agents.data?.agents}
            repos={repos}
            selected={selected}
            onSelect={setSelected}
            onChange={changeDraft}
            disabled={props.disabled}
          />
        ))}

      {view === 'preview' && (
        <div className="card stack">
          <DraftPreview
            definition={jsonPending ? null : (flowDefinitionSchema.safeParse(draft).data ?? null)}
            {...(unchanged && props.flowId !== undefined ? { savedFlowId: props.flowId } : {})}
            selected={selected}
            onSelect={setSelected}
          />
        </div>
      )}

      {view === 'json' && (
        <div className="card stack">
          <fieldset disabled={props.disabled} className="stack">
            <label>
              <span className="field-head">
                Definición (JSON)
                <span className="mono">vista avanzada</span>
              </span>
              <textarea
                className="mono editor"
                rows={24}
                spellCheck={false}
                value={jsonText ?? formatDefinition(draft)}
                onChange={(event) => {
                  changeJson(event.target.value);
                }}
              />
            </label>
          </fieldset>
          <div className="toolbar">
            <CopyButton text={jsonText ?? formatDefinition(draft)} label="Copiar JSON" />
          </div>
          <FormatHelp />
          {check.problems.length > 0 && <ProblemList problems={check.problems} />}
        </div>
      )}

      <div className="savebar">
        {valid ? (
          <span className="muted savebar-grow" role="status">
            {`Definición válida: ${draft.steps.length} ${draft.steps.length === 1 ? 'paso' : 'pasos'}.`}
          </span>
        ) : (
          <span className="bad-text savebar-grow" role="status">
            {check.problems.length === 1
              ? 'La definición tiene 1 problema'
              : `La definición tiene ${check.problems.length} problemas`}
            {view === 'form' && !jsonPending && ': cada uno está junto a su campo.'}
          </span>
        )}
        {!props.disabled && (
          <>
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
            {/* Con cambios nuevos, «guardada» ya no vale; un error sí, hasta volver a guardar. */}
            <SaveStatus
              pending={props.pending}
              result={props.result?.kind === 'saved' && !unchanged ? null : props.result}
            />
            <button
              type="button"
              className="button primary"
              disabled={props.pending || !valid || unchanged}
              onClick={() => {
                if (check.definition !== null && valid) props.onSubmit(check.definition);
              }}
            >
              {props.pending ? 'Guardando…' : props.submitLabel}
            </button>
          </>
        )}
      </div>
      {importError !== null && (
        <p className="notice error" role="alert">
          {importError}
        </p>
      )}
    </form>
  );
}

function NewFlow() {
  const scope = useProjectScope();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const create = useMutation({
    mutationFn: (definition: FlowDefinition) =>
      apiRequest(scope.api('/flows'), {
        method: 'POST',
        body: { name, description, definition },
        schema: flowSaveResponseSchema,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: scope.key(...FLOWS_KEY) });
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
        initial={TEMPLATE}
        disabled={false}
        pending={create.isPending}
        submitLabel="Crear flujo"
        result={saveResultOf(create, 'Flujo creado.')}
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
  const scope = useProjectScope();
  const { id = '' } = useParams();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: scope.key(...FLOWS_KEY, id),
    queryFn: () => apiRequest(scope.api(`/flows/${id}`), { schema: flowDetailResponseSchema }),
  });
  // También la lista de agentes: muestra el flujo asignado a cada uno.
  const reload = async () => {
    await client.invalidateQueries({ queryKey: scope.key(...FLOWS_KEY) });
    await client.invalidateQueries({ queryKey: scope.key('agents') });
  };
  const save = useMutation({
    mutationFn: (definition: FlowDefinition) =>
      apiRequest(scope.api(`/flows/${id}/versions`), {
        method: 'POST',
        body: { definition },
        schema: flowSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  const restore = useMutation({
    mutationFn: (version: number) =>
      apiRequest(scope.api(`/flows/${id}/restore`), {
        method: 'POST',
        body: { version },
        schema: flowSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  // Los ajustes se vuelven a montar al recargar (llevan `key`): el resultado vive aquí.
  const update = useMutation({
    mutationFn: (body: FlowSettingsChange) =>
      apiRequest(scope.api(`/flows/${id}`), { method: 'PATCH', body, schema: flowResponseSchema }),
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
          <a className="button" href={scope.api(`/flows/${id}/export`)} download>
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
                  initial={current.definition}
                  current={current.definition}
                  flowId={id}
                  disabled={!canEdit}
                  pending={save.isPending}
                  submitLabel="Guardar como versión nueva"
                  result={saveResultOf(
                    save,
                    `Guardada la versión ${String(save.data?.version ?? '')}.`,
                  )}
                  onSubmit={save.mutate}
                />
              </>
            ),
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
                  pending={update.isPending}
                  result={saveResultOf(update, flowSettingsSavedText(update.variables))}
                  onSave={update.mutate}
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
                          <Link to={scope.to(`/agentes/${agent.id}?tab=slack`)}>{agent.name}</Link>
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
                            href={scope.api(`/flows/${id}/export?version=${version.version}`)}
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
/** Lo que cambia «Guardar ajustes» (o el botón de activar) en un flujo. */
type FlowSettingsChange = Record<string, unknown>;

/** El letrero tras guardar: activar o desactivar también pasa por la misma ruta. */
export function flowSettingsSavedText(change: FlowSettingsChange | undefined): string {
  if (change !== undefined && Object.keys(change).length === 1 && 'active' in change)
    return change.active === true ? 'Flujo activado.' : 'Flujo desactivado.';
  return 'Ajustes guardados.';
}

export function FlowSettings(props: {
  flow: Flow;
  canEdit: boolean;
  pending: boolean;
  result: SaveResult;
  onSave: (change: FlowSettingsChange) => void;
}) {
  const { flow } = props;
  const [name, setName] = useState(flow.name);
  const [description, setDescription] = useState(flow.description);

  return (
    <form
      className="card stack"
      aria-label="Ajustes del flujo"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave({ name, description });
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
            <button type="submit" className="button primary" disabled={props.pending}>
              Guardar ajustes
            </button>
            <button
              type="button"
              className="button"
              disabled={props.pending}
              onClick={() => {
                props.onSave({ active: !flow.active });
              }}
            >
              {flow.active ? 'Desactivar flujo' : 'Activar flujo'}
            </button>
            <SaveStatus pending={props.pending} result={props.result} />
          </div>
        )}
      </fieldset>
    </form>
  );
}

function FlowCompare(props: { flowId: string; versions: FlowDetailResponse['versions'] }) {
  const scope = useProjectScope();
  const numbers = props.versions.map((version) => version.version);
  const [from, setFrom] = useState(numbers[1] ?? 1);
  const [to, setTo] = useState(numbers[0] ?? 1);
  const load = (version: number) => ({
    queryKey: scope.key(...FLOWS_KEY, props.flowId, 'version', version),
    queryFn: () =>
      apiRequest(scope.api(`/flows/${props.flowId}/versions/${version}`), {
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
  const comparison =
    before.data && after.data
      ? compareFlowDefinitions(before.data.definition, after.data.definition)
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
      {from !== to && comparison !== null && lines !== null && (
        <>
          <ComparisonSummary comparison={comparison} />
          {hasChanges(lines) && (
            <details>
              <summary>Diferencias en el JSON</summary>
              <DiffBlock lines={lines} />
            </details>
          )}
        </>
      )}
    </div>
  );
}

const shown = (value: string | undefined): string => value ?? '(no estaba)';

function ChangeList({ fields }: { fields: FlowComparison['flow'] }) {
  return (
    <ul className="plain-list">
      {fields.map((change) => (
        <li key={change.path}>
          <span>
            <span className="mono">{change.path}</span>:{' '}
            <span className="mono diff-removed">{shown(change.before)}</span> →{' '}
            <span className="mono diff-added">{change.after ?? '(se quitó)'}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/** Lo que cambió entre dos versiones, paso por paso, para leerlo sin recorrer el JSON. */
export function ComparisonSummary({ comparison }: { comparison: FlowComparison }) {
  if (!hasFlowChanges(comparison)) return <p className="muted">Sin cambios.</p>;
  return (
    <div className="stack-tight" aria-label="Cambios por paso">
      {comparison.added.length > 0 && (
        <p>
          <strong>Pasos agregados:</strong>{' '}
          <span className="mono">{comparison.added.join(', ')}</span>
        </p>
      )}
      {comparison.removed.length > 0 && (
        <p>
          <strong>Pasos quitados:</strong>{' '}
          <span className="mono">{comparison.removed.join(', ')}</span>
        </p>
      )}
      {comparison.reordered && (
        <p>
          <strong>Cambió el orden de los pasos</strong> (el primero es el que arranca el flujo).
        </p>
      )}
      {comparison.flow.length > 0 && (
        <div className="stack-tight">
          <strong>Ajustes del flujo</strong>
          <ChangeList fields={comparison.flow} />
        </div>
      )}
      {comparison.changed.map((step) => (
        <div key={step.key} className="stack-tight">
          <strong>
            Paso <span className="mono">{step.key}</span>
          </strong>
          <ChangeList fields={step.fields} />
        </div>
      ))}
    </div>
  );
}
