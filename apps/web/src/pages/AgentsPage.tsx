import {
  AGENT_LIMITS,
  CLAUDE_HOST_ACCOUNT_TOOLS,
  ENGINES,
  FLOW_ANALYST_AGENT_NAME,
  FLOW_TEST_GUIDE_AGENT_NAME,
  SKILL_IMPROVER_AGENT_NAME,
  agentDetailResponseSchema,
  agentListResponseSchema,
  agentPreviewResponseSchema,
  agentSaveResponseSchema,
  agentVersionContentSchema,
  flowListResponseSchema,
  projectDetailResponseSchema,
  secretListResponseSchema,
  skillListResponseSchema,
  type AgentDetailResponse,
  type AgentInfo,
  type AgentVersionContent,
  type AgentVersionInput,
  type Engine,
  compareText,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router';
import { z } from 'zod';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import { ExternalApisField, ParametersField } from '../ExternalApisField.js';
import { McpServersField } from '../McpServersField.js';
import {
  apiDraftFrom,
  apiDraftProblems,
  apiDraftToInput,
  canonicalApis,
  canonicalParameters,
  parameterDraftsFrom,
  parameterProblems,
  parametersToInput,
  type ApiDraft,
  type ParameterDraft,
} from '../lib/api-draft.js';
import { diffLines, hasChanges } from '../lib/diff.js';
import {
  canonicalDrafts,
  draftFromServer,
  draftProblems,
  draftToInput,
  type McpDraft,
} from '../lib/mcp-draft.js';
import { formatDate } from '../lib/files.js';
import { useCanAdminister } from '../session.js';
import { SlackAssistant, SlackPill, SlackStatus } from './AgentSlack.js';
import { Tabs, type TabItem } from '../Tabs.js';
import { Loading } from '../Loading.js';
import { FLOWS_KEY } from './FlowsPage.js';
import { Message } from './Message.js';
import { SaveStatus, saveResultOf, type SaveResult } from '../SaveStatus.js';
import { SECRETS_KEY } from './SecretsPage.js';
import { DiffBlock } from './SkillsPage.js';
import { useProjectScope } from '../project.js';

const AGENTS_KEY = ['agents'] as const;

/** Agentes que cada proyecto trae de fábrica y que el servidor busca por su nombre. */
const SYSTEM_AGENTS: readonly string[] = [
  SKILL_IMPROVER_AGENT_NAME,
  FLOW_ANALYST_AGENT_NAME,
  FLOW_TEST_GUIDE_AGENT_NAME,
];

export function AgentsPage() {
  return (
    <Routes>
      <Route index element={<AgentList />} />
      <Route path="nuevo" element={<NewAgent />} />
      <Route path=":id" element={<AgentDetail />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

function AgentList() {
  const scope = useProjectScope();
  const canEdit = useCanAdminister();
  const list = useQuery({
    queryKey: scope.key(...AGENTS_KEY),
    queryFn: () => apiRequest(scope.api('/agents'), { schema: agentListResponseSchema }),
  });

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Agentes</h1>
          <p className="muted">Qué motor, qué instrucciones y qué skills usa cada agente.</p>
        </div>
        {canEdit && (
          <Link className="button primary" to="nuevo">
            Nuevo agente
          </Link>
        )}
      </div>
      {list.isPending && <Loading label="Cargando agentes…" />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data?.agents.length === 0 && <p className="empty">Todavía no hay agentes.</p>}
      {list.data && list.data.agents.length > 0 && (
        <div className="card table-card">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Motor</th>
                <th>Modelo</th>
                <th>Versión</th>
                <th>Skills</th>
                <th>Flujo</th>
                <th>Slack</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {list.data.agents.map((agent) => (
                <tr key={agent.id} className={agent.active ? undefined : 'inactive'}>
                  <td>
                    <Link to={agent.id}>{agent.name}</Link>
                    {SYSTEM_AGENTS.includes(agent.name) && (
                      <>
                        {' '}
                        <span
                          className="badge outline"
                          title="Lo usa la fábrica (mejora de skills, informe o guía de pruebas de una corrida). Si se desactiva o se renombra, esa función deja de estar disponible en este proyecto."
                        >
                          de sistema
                        </span>
                      </>
                    )}
                  </td>
                  <td>{agent.engine}</td>
                  <td className="mono">{agent.model}</td>
                  <td>v{agent.version}</td>
                  <td>{agent.skillCount}</td>
                  <td className="mono">{agent.flowName ?? '—'}</td>
                  <td>{agent.slackConfigured ? 'con tokens' : 'sin tokens'}</td>
                  <td>
                    <span className={`badge ${agent.active ? 'ok' : 'off'}`}>
                      {agent.active ? 'activo' : 'inactivo'}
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

// ---------- Formulario de lo versionado ----------

interface VersionForm {
  engine: Engine;
  model: string;
  rolePrompt: string;
  maxDurationSeconds: number;
  maxTurns: number;
  /** Herramientas del motor bloqueadas. */
  disallowedTools: string[];
  /** Servidores MCP remotos (borrador: se interpreta al guardar). */
  mcpServers: McpDraft[];
  /** APIs externas (borrador). */
  externalApis: ApiDraft[];
  /** Parámetros no secretos (borrador: una fila vacía no se envía). */
  parameters: ParameterDraft[];
  /** skillId → versión fijada, o `null` para "la última". Ausente: no asignada. */
  skills: Record<string, number | null>;
}

const EMPTY_VERSION: VersionForm = {
  engine: 'claude',
  model: 'sonnet',
  rolePrompt: '',
  maxDurationSeconds: 900,
  maxTurns: 40,
  disallowedTools: [],
  mcpServers: [],
  externalApis: [],
  parameters: [],
  skills: {},
};

function fromContent(content: AgentVersionContent): VersionForm {
  return {
    engine: content.engine,
    model: content.model,
    rolePrompt: content.rolePrompt,
    maxDurationSeconds: content.maxDurationSeconds,
    maxTurns: content.maxTurns,
    disallowedTools: content.disallowedTools,
    mcpServers: content.mcpServers.map(draftFromServer),
    externalApis: content.externalApis.map(apiDraftFrom),
    parameters: parameterDraftsFrom(content.parameters),
    skills: Object.fromEntries(content.skills.map((skill) => [skill.skillId, skill.pinnedVersion])),
  };
}

function toInput(form: VersionForm): AgentVersionInput {
  return {
    engine: form.engine,
    model: form.model,
    rolePrompt: form.rolePrompt,
    maxDurationSeconds: form.maxDurationSeconds,
    maxTurns: form.maxTurns,
    disallowedTools: form.disallowedTools,
    mcpServers: form.mcpServers.map(draftToInput),
    externalApis: form.externalApis.map(apiDraftToInput),
    parameters: parametersToInput(form.parameters),
    skills: Object.entries(form.skills).map(([skillId, version]) => ({ skillId, version })),
  };
}

/** Para saber si el formulario difiere de la versión vigente, sin depender del orden de las skills. */
function fingerprint(form: VersionForm): string {
  return JSON.stringify({
    ...form,
    disallowedTools: [...new Set(form.disallowedTools)].sort(compareText),
    mcpServers: canonicalDrafts(form.mcpServers),
    externalApis: canonicalApis(form.externalApis),
    parameters: canonicalParameters(form.parameters),
    skills: Object.entries(form.skills).sort(([a], [b]) => a.localeCompare(b)),
  });
}

/** Lo escrito en "otras herramientas": nombres separados por comas, espacios o saltos de línea. */
export function parseToolList(text: string): string[] {
  return text
    .split(/[\s,]+/)
    .map((tool) => tool.trim())
    .filter((tool) => tool !== '');
}

/**
 * Herramientas del motor que la versión no puede usar: las que actúan con la cuenta del host,
 * para marcar, y cualquier otra escrita a mano. Solo Claude tiene cómo bloquearlas.
 */
function DisallowedToolsField(props: {
  engine: Engine;
  tools: string[];
  onChange: (tools: string[]) => void;
}) {
  const suggested: readonly string[] = CLAUDE_HOST_ACCOUNT_TOOLS;
  const others = props.tools.filter((tool) => !suggested.includes(tool));
  const [othersText, setOthersText] = useState(others.join(', '));
  // Si el formulario cambió por fuera (descartar cambios), el texto sigue a la lista.
  const shownOthers =
    parseToolList(othersText).join(',') === others.join(',') ? othersText : others.join(', ');
  const toggle = (tool: string, blocked: boolean) => {
    const rest = props.tools.filter((name) => name !== tool);
    props.onChange(blocked ? [...rest, tool] : rest);
  };

  return (
    <div className="stack-tight">
      <div className="section-head">
        <h2>Herramientas del motor bloqueadas</h2>
        <span className="muted">
          {props.tools.length === 0
            ? 'ninguna: todas permitidas'
            : `${props.tools.length} ${props.tools.length === 1 ? 'bloqueada' : 'bloqueadas'}`}
        </span>
      </div>
      <p className="muted">
        Claude Code trae herramientas propias que actúan con la cuenta de Claude del host o salen
        por el proveedor sin pasar por la lista de red del proyecto. Las marcadas no las podrá usar
        (<span className="mono">--disallowedTools</span>). Sin ninguna marcada, todas siguen
        permitidas.
      </p>
      {props.engine === 'codex' && (
        <p className="notice warn" role="status">
          Solo aplica a Claude: Codex no tiene cómo bloquear herramientas por nombre. Con Codex la
          lista se guarda en la versión, pero no se usa.
        </p>
      )}
      <ul className="plain-list">
        {suggested.map((tool) => (
          <li key={tool}>
            <label className="check">
              <input
                type="checkbox"
                checked={props.tools.includes(tool)}
                onChange={(event) => {
                  toggle(tool, event.target.checked);
                }}
              />
              <span className="mono">{tool}</span>
            </label>
          </li>
        ))}
      </ul>
      <label>
        Otras herramientas (nombres separados por comas)
        <input
          className="mono"
          value={shownOthers}
          placeholder="por ejemplo: Bash, Write"
          onChange={(event) => {
            setOthersText(event.target.value);
            const chosen = props.tools.filter((tool) => suggested.includes(tool));
            props.onChange([...chosen, ...parseToolList(event.target.value)]);
          }}
        />
      </label>
    </div>
  );
}

function McpField(props: {
  form: VersionForm;
  disabled: boolean;
  onChange: (form: VersionForm) => void;
}) {
  return (
    <McpServersField
      engine={props.form.engine}
      canEdit={!props.disabled}
      servers={props.form.mcpServers}
      onChange={(mcpServers) => {
        props.onChange({ ...props.form, mcpServers });
      }}
    />
  );
}

function ApisField(props: {
  form: VersionForm;
  disabled: boolean;
  onChange: (form: VersionForm) => void;
}) {
  return (
    <ExternalApisField
      canEdit={!props.disabled}
      apis={props.form.externalApis}
      assignedSkillIds={Object.keys(props.form.skills)}
      onChange={(externalApis) => {
        props.onChange({ ...props.form, externalApis });
      }}
    />
  );
}

/** Lo que impide guardar el borrador, por la pestaña en la que se explica. */
function versionProblems(form: VersionForm): { mcp: boolean; apis: boolean; parameters: boolean } {
  return {
    mcp: draftProblems(form.mcpServers).length > 0,
    apis: apiDraftProblems(form.externalApis, Object.keys(form.skills)).length > 0,
    parameters: parameterProblems(form.parameters).length > 0,
  };
}
const hasProblems = (form: VersionForm): boolean =>
  Object.values(versionProblems(form)).some(Boolean);

function VersionFields(props: {
  form: VersionForm;
  disabled: boolean;
  /** Solo «Nuevo agente», que va en una página; en el detalle MCP y APIs tienen su pestaña. */
  withMcp?: boolean;
  onChange: (form: VersionForm) => void;
}) {
  const scope = useProjectScope();
  const { form, onChange } = props;
  const skills = useQuery({
    queryKey: scope.key('skills'),
    queryFn: () => apiRequest(scope.api('/skills'), { schema: skillListResponseSchema }),
  });
  const set = <K extends keyof VersionForm>(field: K, value: VersionForm[K]) => {
    onChange({ ...form, [field]: value });
  };

  return (
    <fieldset disabled={props.disabled} className="stack">
      <div className="grid-2">
        <div className="stack-tight">
          <span className="field-label" id="motor-label">
            Motor
          </span>
          <div className="segmented" role="radiogroup" aria-labelledby="motor-label">
            {ENGINES.map((engine) => (
              <button
                key={engine}
                type="button"
                role="radio"
                aria-checked={form.engine === engine}
                onClick={() => {
                  set('engine', engine);
                }}
              >
                {engine}
              </button>
            ))}
          </div>
        </div>
        <label>
          Modelo
          <input
            required
            className="mono"
            value={form.model}
            onChange={(event) => {
              set('model', event.target.value);
            }}
          />
        </label>
        <label>
          Tiempo máximo (segundos)
          <input
            required
            type="number"
            min={AGENT_LIMITS.minDurationSeconds}
            max={AGENT_LIMITS.maxDurationSeconds}
            value={form.maxDurationSeconds}
            onChange={(event) => {
              set('maxDurationSeconds', Number(event.target.value));
            }}
          />
        </label>
        <label>
          Turnos máximos
          <input
            required
            type="number"
            min={1}
            max={AGENT_LIMITS.maxTurns}
            value={form.maxTurns}
            onChange={(event) => {
              set('maxTurns', Number(event.target.value));
            }}
          />
        </label>
      </div>
      <label>
        <span className="field-head">
          Prompt de rol
          <span className="mono">{form.rolePrompt.length} caracteres</span>
        </span>
        <textarea
          required
          className="mono editor"
          rows={12}
          spellCheck={false}
          value={form.rolePrompt}
          onChange={(event) => {
            set('rolePrompt', event.target.value);
          }}
        />
      </label>
      <DisallowedToolsField
        engine={form.engine}
        tools={form.disallowedTools}
        onChange={(tools) => {
          set('disallowedTools', tools);
        }}
      />
      <ParametersField
        parameters={form.parameters}
        onChange={(parameters) => {
          set('parameters', parameters);
        }}
      />
      {props.withMcp && <McpField form={form} disabled={props.disabled} onChange={onChange} />}
      <div className="stack">
        <div className="section-head">
          <h2>Skills</h2>
          <span className="muted">
            {Object.keys(form.skills).length}{' '}
            {Object.keys(form.skills).length === 1 ? 'asignada' : 'asignadas'}
          </span>
        </div>
        {skills.isPending && <Loading label="Cargando skills…" />}
        {skills.data?.skills.length === 0 && <p className="muted">No hay skills creadas.</p>}
        <ul className="plain-list">
          {skills.data?.skills.map((skill) => {
            const assigned = skill.id in form.skills;
            const pinned = form.skills[skill.id] ?? null;
            return (
              <li key={skill.id}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={assigned}
                    onChange={(event) => {
                      const next = Object.fromEntries(
                        Object.entries(form.skills).filter(([skillId]) => skillId !== skill.id),
                      );
                      if (event.target.checked) next[skill.id] = null;
                      set('skills', next);
                    }}
                  />
                  <span className="mono">
                    {skill.name}
                    <span className="muted ui-text"> · {skill.description}</span>
                  </span>
                </label>
                {assigned && (
                  <select
                    aria-label={`Versión de ${skill.name}`}
                    value={pinned ?? ''}
                    onChange={(event) => {
                      set('skills', {
                        ...form.skills,
                        [skill.id]: event.target.value === '' ? null : Number(event.target.value),
                      });
                    }}
                  >
                    <option value="">la última (hoy v{skill.latestVersion})</option>
                    {Array.from({ length: skill.latestVersion }, (_, index) => index + 1)
                      .reverse()
                      .map((version) => (
                        <option key={version} value={version}>
                          fijar v{version}
                        </option>
                      ))}
                  </select>
                )}
              </li>
            );
          })}
        </ul>
      </div>
      {props.withMcp && <ApisField form={form} disabled={props.disabled} onChange={onChange} />}
    </fieldset>
  );
}

function NewAgent() {
  const scope = useProjectScope();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [form, setForm] = useState(EMPTY_VERSION);
  const create = useMutation({
    mutationFn: () =>
      apiRequest(scope.api('/agents'), {
        method: 'POST',
        body: { name, description, ...toInput(form) },
        schema: agentSaveResponseSchema,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: scope.key(...AGENTS_KEY) });
      await navigate(`../${result.agentId}`);
    },
  });

  if (!canEdit) return <Message title="Sin permiso">Solo un administrador crea agentes.</Message>;
  return (
    <section className="stack">
      <p>
        <Link to="..">← Agentes</Link>
      </p>
      <h1>Nuevo agente</h1>
      <form
        className="card stack"
        aria-label="Nuevo agente"
        onSubmit={(event) => {
          event.preventDefault();
          create.mutate();
        }}
      >
        <div className="grid-2">
          <label>
            Nombre
            <input
              required
              className="mono"
              placeholder="agente-question"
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
        <VersionFields form={form} disabled={false} withMcp onChange={setForm} />
        <div>
          <button
            type="submit"
            className="button primary"
            disabled={create.isPending || hasProblems(form)}
          >
            {create.isPending ? 'Creando…' : 'Crear agente'}
          </button>
        </div>
        {create.isError && (
          <p className="notice error" role="alert">
            {errorMessage(create.error)}
          </p>
        )}
      </form>
    </section>
  );
}

// ---------- Detalle ----------

function AgentDetail() {
  const scope = useProjectScope();
  const { id = '' } = useParams();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const detail = useQuery({
    queryKey: scope.key(...AGENTS_KEY, id),
    queryFn: () => apiRequest(scope.api(`/agents/${id}`), { schema: agentDetailResponseSchema }),
  });
  const reload = () => client.invalidateQueries({ queryKey: scope.key(...AGENTS_KEY) });
  const restore = useMutation({
    mutationFn: (version: number) =>
      apiRequest(scope.api(`/agents/${id}/restore`), {
        method: 'POST',
        body: { version },
        schema: agentSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  // Guardar recarga el agente y vuelve a montar los formularios (llevan `key`): el resultado del
  // guardado vive aquí, para que el letrero no se pierda con ellos.
  const saveVersion = useMutation({
    mutationFn: (input: AgentVersionInput) =>
      apiRequest(scope.api(`/agents/${id}/versions`), {
        method: 'POST',
        body: input,
        schema: agentSaveResponseSchema,
      }),
    onSuccess: reload,
  });
  const update = useMutation({
    mutationFn: (body: AgentSettingsChange) =>
      apiRequest(scope.api(`/agents/${id}`), {
        method: 'PATCH',
        body,
        schema: agentResponseSchema,
      }),
    onSuccess: reload,
  });

  if (detail.isPending) return <Loading label="Cargando agente…" rows={4} />;
  if (detail.isError) {
    return <Message title="No se pudo abrir el agente">{errorMessage(detail.error)}</Message>;
  }
  const { agent, current, versions } = detail.data;

  return (
    <section className="stack">
      <div>
        <div className="agent-head">
          <span className="agent-avatar" aria-hidden="true">
            <Icon name="agentes" size={20} strokeWidth={1.8} />
          </span>
          <h1>{agent.name}</h1>
          <span className="badge outline mono">v{current.version}</span>
          <span className="badge outline mono">{current.engine}</span>
          <span className={`badge ${agent.active ? 'ok' : 'off'}`}>
            {agent.active ? 'Activo' : 'Inactivo'}
          </span>
          <SlackPill agentId={id} />
        </div>
        {agent.description !== '' && <p className="muted">{agent.description}</p>}
      </div>

      <VersionEditor
        current={current}
        canEdit={canEdit}
        pending={saveVersion.isPending}
        result={saveResultOf(
          saveVersion,
          `Guardada la versión v${String(saveVersion.data?.version ?? '')}.`,
        )}
        onSave={saveVersion.mutate}
        tabs={[
          {
            id: 'slack',
            label: 'Ajustes y Slack',
            content: (
              <>
                <AgentSettings
                  key={agent.updatedAt.toISOString()}
                  agent={agent}
                  canEdit={canEdit}
                  pending={update.isPending}
                  result={saveResultOf(update, settingsSavedText(update.variables))}
                  onSave={update.mutate}
                />
                {canEdit && <SlackAssistant agentName={agent.name} />}
              </>
            ),
          },
          {
            id: 'vista-previa',
            label: 'Vista previa',
            content: (
              <>
                <AgentPreview agentId={id} version={current.version} />
              </>
            ),
          },
          {
            id: 'historial',
            label: 'Historial',
            content: (
              <>
                <div className="card stack">
                  <h2>Versiones</h2>
                  {restore.isError && (
                    <p className="notice error" role="alert">
                      {errorMessage(restore.error)}
                    </p>
                  )}
                  <div>
                    {versions.map((version) => {
                      const isCurrent = version.version === current.version;
                      return (
                        <div
                          key={version.id}
                          className={`version-row${isCurrent ? ' current' : ''}`}
                        >
                          <span className="mono">v{version.version}</span>
                          <div>
                            {version.createdByEmail ?? '—'}
                            <small>{formatDate(version.createdAt)}</small>
                          </div>
                          {isCurrent && <span className="badge live">Actual</span>}
                          {canEdit && !isCurrent && (
                            <button
                              type="button"
                              className="button small"
                              disabled={restore.isPending}
                              onClick={() => {
                                restore.mutate(version.version);
                              }}
                            >
                              Restaurar
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {versions.length > 1 && <AgentCompare agentId={id} versions={versions} />}
                </div>
              </>
            ),
          },
        ]}
      />
    </section>
  );
}

const VERSION_FORM_ID = 'version-del-agente';

/**
 * Las pestañas del agente. Configuración, MCP y APIs editan un mismo borrador, que se guarda como una
 * sola versión; `tabs` son las demás. El `<form>` queda en Configuración porque Ajustes tiene el
 * suyo, y el botón «Guardar», fuera de los paneles, lo apunta con `form`.
 */
export function VersionEditor(props: {
  current: AgentVersionContent;
  canEdit: boolean;
  pending: boolean;
  result: SaveResult;
  onSave: (input: AgentVersionInput) => void;
  tabs?: TabItem[];
}) {
  const [draft, setDraft] = useState(() => ({
    versionId: props.current.id,
    form: fromContent(props.current),
  }));
  // Otra versión (guardada o restaurada) reinicia el borrador sin volver a montar las pestañas.
  if (draft.versionId !== props.current.id) {
    setDraft({ versionId: props.current.id, form: fromContent(props.current) });
  }
  const { form } = draft;
  const setForm = (next: VersionForm) => {
    setDraft({ versionId: props.current.id, form: next });
  };
  const dirty = fingerprint(form) !== fingerprint(fromContent(props.current));
  const problems = versionProblems(form);

  const formRef = useRef<HTMLFormElement>(null);
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const otherTabs = props.tabs ?? [];
  // Las pestañas del borrador: Configuración (la primera, y la que sale sin `?tab=`), MCP y APIs.
  const current = requested === 'mcp' || requested === 'apis' ? requested : 'configuracion';
  const onConfig = current === 'configuracion';
  const onVersionTab = !otherTabs.some((tab) => tab.id === requested);
  // Pedido de mostrar el campo inválido en cuanto Configuración deje de estar oculta.
  const reportPending = useRef(false);
  useEffect(() => {
    if (!reportPending.current || !onConfig) return;
    reportPending.current = false;
    formRef.current?.reportValidity();
  }, [onConfig]);
  const codexWithMcp = form.engine === 'codex' && form.mcpServers.length > 0;
  const goTo = (tab: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', tab);
    setParams(next, { replace: true });
  };

  return (
    <div className="stack">
      <Tabs
        label="Secciones del agente"
        tabs={[
          {
            id: 'configuracion',
            label: 'Configuración',
            content: (
              <form
                key={props.current.id}
                ref={formRef}
                id={VERSION_FORM_ID}
                className="stack"
                aria-label="Configuración del agente"
                onSubmit={(event) => {
                  event.preventDefault();
                  props.onSave(toInput(form));
                }}
              >
                <div className="card stack">
                  <h2>Configuración (versionada)</h2>
                  <VersionFields form={form} disabled={!props.canEdit} onChange={setForm} />
                </div>
              </form>
            ),
          },
          {
            id: 'mcp',
            label: 'MCP',
            content: (
              <fieldset key={props.current.id} disabled={!props.canEdit} className="card stack">
                <McpField form={form} disabled={!props.canEdit} onChange={setForm} />
              </fieldset>
            ),
          },
          {
            id: 'apis',
            label: 'APIs',
            content: (
              <fieldset key={props.current.id} disabled={!props.canEdit} className="card stack">
                <ApisField form={form} disabled={!props.canEdit} onChange={setForm} />
              </fieldset>
            ),
          },
          ...otherTabs,
        ]}
      />
      {props.canEdit && onVersionTab && dirty && (
        <div className="savebar">
          <span className="dot" />
          <span>
            <strong>Cambios sin guardar.</strong> Guardar crea la versión{' '}
            <span className="mono">v{props.current.version + 1}</span>; las ejecuciones en curso
            siguen con v{props.current.version}.
          </span>
          {(problems.mcp || codexWithMcp) && current !== 'mcp' && (
            <button
              type="button"
              className="button small"
              onClick={() => {
                goTo('mcp');
              }}
            >
              Revisa los avisos de MCP
            </button>
          )}
          {problems.apis && current !== 'apis' && (
            <button
              type="button"
              className="button small"
              onClick={() => {
                goTo('apis');
              }}
            >
              Revisa los avisos de APIs
            </button>
          )}
          {problems.parameters && !onConfig && (
            <button
              type="button"
              className="button small"
              onClick={() => {
                goTo('configuracion');
              }}
            >
              Revisa los parámetros
            </button>
          )}
          {/* Con cambios nuevos, «guardada» ya no vale; un error sí, hasta volver a guardar. */}
          <SaveStatus
            pending={props.pending}
            result={props.result?.kind === 'error' ? props.result : null}
          />
          <button
            type="button"
            className="button"
            disabled={props.pending}
            onClick={() => {
              setForm(fromContent(props.current));
            }}
          >
            Descartar
          </button>
          <button
            type="submit"
            form={VERSION_FORM_ID}
            className="button primary"
            disabled={props.pending || hasProblems(form)}
            onClick={(event) => {
              // Desde otra pestaña, un campo obligatorio vacío está oculto y el navegador no lo diría.
              if (onConfig || formRef.current?.checkValidity() !== false) return;
              event.preventDefault();
              reportPending.current = true;
              goTo('configuracion');
            }}
          >
            {props.pending ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      )}
      {props.canEdit && onVersionTab && !dirty && props.result !== null && (
        <div className="savebar">
          <SaveStatus pending={false} result={props.result} />
        </div>
      )}
    </div>
  );
}

const agentResponseSchema = z.object({ agent: z.object({ id: z.string() }) });

/** Lo que cambia «Guardar ajustes» (o el botón de activar) en un agente. */
type AgentSettingsChange = Record<string, unknown>;

/** El letrero tras guardar: activar o desactivar también pasa por la misma ruta. */
export function settingsSavedText(change: AgentSettingsChange | undefined): string {
  if (change !== undefined && Object.keys(change).length === 1 && 'active' in change)
    return change.active === true ? 'Agente activado.' : 'Agente desactivado.';
  return 'Ajustes guardados.';
}

export function AgentSettings(props: {
  agent: AgentInfo;
  canEdit: boolean;
  pending: boolean;
  result: SaveResult;
  onSave: (change: AgentSettingsChange) => void;
}) {
  const scope = useProjectScope();
  const { agent } = props;
  const [description, setDescription] = useState(agent.description);
  const [bot, setBot] = useState(agent.slackBotTokenSecret?.id ?? '');
  const [appToken, setAppToken] = useState(agent.slackAppTokenSecret?.id ?? '');
  const [flowId, setFlowId] = useState(agent.flow?.id ?? '');
  const [repoId, setRepoId] = useState(agent.repo?.id ?? '');
  // Los repos salen del detalle del proyecto: la misma consulta, y la misma clave, que sus ajustes.
  const project = useQuery({
    queryKey: scope.key('project'),
    queryFn: () => apiRequest(`/api/projects/${scope.id}`, { schema: projectDetailResponseSchema }),
  });
  // Solo los de trabajo y activos, más el que ya tiene aunque después lo hayan desactivado.
  const repoOptions = (project.data?.repos ?? (agent.repo ? [agent.repo] : [])).filter(
    (repo) => (repo.kind === 'work' && repo.active) || repo.id === agent.repo?.id,
  );
  const defaultRepoName = project.data?.repos.find((repo) => repo.isDefault)?.name;
  const flows = useQuery({
    queryKey: scope.key(...FLOWS_KEY),
    queryFn: () => apiRequest(scope.api('/flows'), { schema: flowListResponseSchema }),
  });
  // Solo se ofrecen los activos, más el que ya tiene aunque lo hayan desactivado después.
  const flowOptions = (flows.data?.flows ?? (agent.flow ? [agent.flow] : [])).filter(
    (flow) => flow.active || flow.id === agent.flow?.id,
  );
  // La lista de secretos es solo de administradores; los demás ven el nombre del asignado.
  const secrets = useQuery({
    queryKey: scope.key(...SECRETS_KEY),
    queryFn: () => apiRequest(scope.api('/secrets'), { schema: secretListResponseSchema }),
    enabled: props.canEdit,
  });
  const secretSelect = (
    label: string,
    value: string,
    onChange: (value: string) => void,
    fallback: AgentInfo['slackBotTokenSecret'],
  ) => (
    <label>
      {label}
      <select
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      >
        <option value="">(sin asignar)</option>
        {(secrets.data?.secrets ?? (fallback ? [fallback] : [])).map((secret) => (
          <option key={secret.id} value={secret.id}>
            {secret.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <form
      className="card stack"
      aria-label="Ajustes del agente"
      onSubmit={(event) => {
        event.preventDefault();
        props.onSave({
          description,
          slackBotTokenSecretId: bot === '' ? null : bot,
          slackAppTokenSecretId: appToken === '' ? null : appToken,
          flowId: flowId === '' ? null : flowId,
          repoId: repoId === '' ? null : repoId,
        });
      }}
    >
      <h2>Ajustes y conexión con Slack (sin versión)</h2>
      <fieldset disabled={!props.canEdit} className="stack">
        <label>
          Descripción
          <input
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        <label>
          Flujo
          <select
            value={flowId}
            onChange={(event) => {
              setFlowId(event.target.value);
            }}
          >
            <option value="">(sin flujo)</option>
            {flowOptions.map((flow) => (
              <option key={flow.id} value={flow.id}>
                {flow.name}
                {flow.active ? '' : ' (inactivo)'}
              </option>
            ))}
          </select>
        </label>
        <label>
          Repo
          <select
            value={repoId}
            onChange={(event) => {
              setRepoId(event.target.value);
            }}
          >
            <option value="">
              {defaultRepoName === undefined
                ? '(el principal del proyecto)'
                : `(el principal del proyecto: ${defaultRepoName})`}
            </option>
            {repoOptions.map((repo) => (
              <option key={repo.id} value={repo.id}>
                {repo.name}
                {repo.kind !== 'work' ? ' (de referencia)' : repo.active ? '' : ' (inactivo)'}
              </option>
            ))}
          </select>
          <small className="muted">
            El repo del proyecto sobre el que trabaja este agente. Un paso de un flujo puede indicar
            otro.
          </small>
        </label>
        <p className="muted">
          Con un flujo asignado, "Nueva ejecución" y las menciones en Slack lanzan el flujo en vez
          de una ejecución suelta.
        </p>
        <div className="grid-2">
          {secretSelect('Token del bot (xoxb-…)', bot, setBot, agent.slackBotTokenSecret)}
          {secretSelect('Token de app (xapp-…)', appToken, setAppToken, agent.slackAppTokenSecret)}
        </div>
        <p className="muted">
          Los tokens se crean en Secretos y aquí solo se eligen. Al guardar, la conexión con Slack
          se abre, se cierra o se reinicia sola.
        </p>
        <SlackStatus agentId={agent.id} />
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
                props.onSave({ active: !agent.active });
              }}
            >
              {agent.active ? 'Desactivar agente' : 'Activar agente'}
            </button>
            <SaveStatus pending={props.pending} result={props.result} />
          </div>
        )}
      </fieldset>
    </form>
  );
}

function AgentPreview({ agentId, version }: { agentId: string; version: number }) {
  const scope = useProjectScope();
  const preview = useQuery({
    queryKey: scope.key(...AGENTS_KEY, agentId, 'preview', version),
    queryFn: () =>
      apiRequest(scope.api(`/agents/${agentId}/preview`), { schema: agentPreviewResponseSchema }),
  });

  return (
    <div className="card stack">
      <h2>Vista previa de una ejecución</h2>
      <p className="muted">
        Lo que recibiría el sandbox si se lanzara ahora con la versión vigente.
      </p>
      {preview.isError && (
        <p className="notice error" role="alert">
          {errorMessage(preview.error)}
        </p>
      )}
      {preview.data && (
        <>
          <p>
            <span className="mono">{preview.data.engine}</span> ·{' '}
            <span className="mono">{preview.data.model}</span> · hasta{' '}
            {preview.data.maxDurationSeconds} s y {preview.data.maxTurns} turnos
          </p>
          <p>
            Herramientas bloqueadas:{' '}
            {preview.data.disallowedTools.length === 0 ? (
              <span className="muted">ninguna</span>
            ) : (
              <span className="mono">{preview.data.disallowedTools.join(', ')}</span>
            )}
            {preview.data.engine === 'codex' && preview.data.disallowedTools.length > 0 && (
              <span className="muted"> (no se aplican: el motor es Codex)</span>
            )}
          </p>
          <h3>Servidores MCP</h3>
          {preview.data.mcpServers.length === 0 ? (
            <p className="muted">Ninguno: el motor arranca sin servidores MCP.</p>
          ) : (
            <ul className="plain-list">
              {preview.data.mcpServers.map((server) => (
                <li key={server.name}>
                  <span>
                    <span className="mono">{server.name}</span> ({server.type}
                    {server.kind === 'atlassian' ? ', Atlassian' : ''}){' '}
                    <span className="mono">{server.url}</span>
                    <span className="muted">
                      {' '}
                      · encabezados: {server.headers.join(', ') || 'ninguno'} · bloqueadas:{' '}
                      {server.blockedTools.join(', ') || 'ninguna'}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <h3>APIs externas</h3>
          {preview.data.externalApis.length === 0 ? (
            <p className="muted">Ninguna.</p>
          ) : (
            <ul className="plain-list">
              {preview.data.externalApis.map((api) => (
                <li key={api.name}>
                  <span>
                    <span className="mono">{api.name}</span>{' '}
                    <span className="mono">{api.host}</span>
                    <span className="muted">
                      {' '}
                      · encabezado {api.header} · variable {api.env} (con un marcador, no el token)
                      · la usa la skill{' '}
                    </span>
                    <span className="mono">{api.skillName}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          <h3>Prompt final</h3>
          <pre className="diff" aria-label="Prompt final">
            {preview.data.prompt}
          </pre>
          <h3>Skills que se copiarían</h3>
          {preview.data.skills.length === 0 ? (
            <p className="muted">Ninguna.</p>
          ) : (
            <ul className="plain-list">
              {preview.data.skills.map((skill) => (
                <li key={skill.name}>
                  <span>
                    <span className="mono">{skill.name}</span> v{skill.version}{' '}
                    <span className="muted">
                      ({skill.pinned ? 'fijada' : 'la última'}) · {skill.files.join(', ')}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function AgentCompare(props: { agentId: string; versions: AgentDetailResponse['versions'] }) {
  const scope = useProjectScope();
  const numbers = props.versions.map((version) => version.version);
  const [from, setFrom] = useState(numbers[1] ?? 1);
  const [to, setTo] = useState(numbers[0] ?? 1);
  const load = (version: number) => ({
    queryKey: scope.key(...AGENTS_KEY, props.agentId, 'version', version),
    queryFn: () =>
      apiRequest(scope.api(`/agents/${props.agentId}/versions/${version}`), {
        schema: agentVersionContentSchema,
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

  return (
    <div className="stack">
      <h2>Comparar versiones</h2>
      <div className="inline-form">
        {select(from, setFrom, 'De')}
        {select(to, setTo, 'A')}
      </div>
      {before.data && after.data && from !== to && (
        <AgentDiff before={before.data} after={after.data} />
      )}
      {from === to && <p className="muted">Elige dos versiones distintas.</p>}
    </div>
  );
}

/** Una línea por comparar: nombre, URL, encabezados y herramientas bloqueadas. Nunca un secreto. */
function mcpLabel(servers: AgentVersionContent['mcpServers']): string {
  if (servers.length === 0) return 'ninguno';
  return servers
    .map(
      (server) =>
        `${server.name}${server.kind === 'atlassian' ? ' (Atlassian)' : ''} ${server.url} [${server.headers.map((header) => header.name).join(', ')}]${
          server.blockedTools.length === 0 ? '' : ` sin ${server.blockedTools.join(', ')}`
        }`,
    )
    .join('; ');
}

/** Una línea por comparar: nombre, host, encabezado, variable y skill. Nunca un secreto. */
function apisLabel(version: AgentVersionContent): string {
  if (version.externalApis.length === 0) return 'ninguna';
  return version.externalApis
    .map((api) => {
      const skill = version.skills.find((item) => item.skillId === api.skillId);
      return `${api.name} ${api.host} [${api.header}] ${api.env}, skill ${skill?.skillName ?? '?'}`;
    })
    .join('; ');
}

function parametersLabel(version: AgentVersionContent): string {
  if (version.parameters.length === 0) return 'ninguno';
  return version.parameters.map((parameter) => `${parameter.name}=${parameter.value}`).join('; ');
}

function skillLabel(skill: AgentVersionContent['skills'][number]): string {
  return `${skill.skillName} (${skill.pinnedVersion === null ? 'la última' : `v${skill.pinnedVersion}`})`;
}

function AgentDiff({ before, after }: { before: AgentVersionContent; after: AgentVersionContent }) {
  const fields = [
    ['Motor', before.engine, after.engine],
    ['Modelo', before.model, after.model],
    ['Tiempo máximo', `${before.maxDurationSeconds} s`, `${after.maxDurationSeconds} s`],
    ['Turnos máximos', String(before.maxTurns), String(after.maxTurns)],
    [
      'Herramientas bloqueadas',
      before.disallowedTools.join(', ') || 'ninguna',
      after.disallowedTools.join(', ') || 'ninguna',
    ],
    ['Servidores MCP', mcpLabel(before.mcpServers), mcpLabel(after.mcpServers)],
    ['APIs externas', apisLabel(before), apisLabel(after)],
    ['Parámetros', parametersLabel(before), parametersLabel(after)],
    [
      'Skills',
      before.skills.map(skillLabel).join(', ') || 'ninguna',
      after.skills.map(skillLabel).join(', ') || 'ninguna',
    ],
  ].filter(([, old, next]) => old !== next);
  const promptLines = diffLines(before.rolePrompt, after.rolePrompt);

  return (
    <div className="stack">
      {fields.length === 0 && !hasChanges(promptLines) && <p className="muted">Sin diferencias.</p>}
      {fields.length > 0 && (
        <ul className="plain-list">
          {fields.map(([label, old, next]) => (
            <li key={label}>
              <span>{label}</span>
              <span>
                <span className="diff-removed">{old}</span> →{' '}
                <span className="diff-added">{next}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {hasChanges(promptLines) && (
        <>
          <h3>Prompt de rol</h3>
          <DiffBlock lines={promptLines} />
        </>
      )}
    </div>
  );
}
