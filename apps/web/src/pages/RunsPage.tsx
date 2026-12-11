import {
  RUN_ORIGINS,
  RUN_STATUSES,
  WORK_BRANCH_PREFIX,
  agentListResponseSchema,
  flowRunResponseSchema,
  isTerminalRunStatus,
  projectListResponseSchema,
  pushEventPayloadSchema,
  runDetailResponseSchema,
  runListResponseSchema,
  runResponseSchema,
  type RunEventView,
  type RunStatus,
  type RunSummary,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router';
import { apiPath, apiRequest, errorMessage } from '../api.js';
import { CopyButton } from '../CopyButton.js';
import { Icon, type IconName } from '../icons.js';
import { formatBytes, formatDate } from '../lib/files.js';
import { useRunStream, type StreamState } from '../lib/run-stream.js';
import {
  ORIGIN_LABELS,
  RUN_STATUS_LABELS,
  dayBoundary,
  excerpt,
  formatClock,
  formatCost,
  runDuration,
} from '../lib/runs.js';
import { Empty, Loading } from '../Loading.js';
import { useCanOperate, usePanelAccess } from '../session.js';
import { StatusBadge } from '../StatusBadge.js';
import { FLOW_RUNS_KEY, FlowRunDetailRoute, FlowRunList } from './FlowRunsPage.js';
import { Message } from './Message.js';
import { SkillImprovements } from '../SkillImprovements.js';

export const RUNS_KEY = ['runs'] as const;

export function RunsPage() {
  return (
    <Routes>
      <Route index element={<RunList />} />
      <Route path="nueva" element={<NewRun />} />
      <Route path="flujos" element={<FlowRunList />} />
      <Route path="flujos/:id" element={<FlowRunDetailRoute />} />
      <Route path=":id" element={<RunDetailRoute />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

/** La hora actual, refrescada cada segundo mientras `active`: para duraciones que avanzan. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [active]);
  return now;
}

function useAgentsAndProjects() {
  const agents = useQuery({
    queryKey: ['agents'],
    queryFn: () => apiRequest('/api/agents', { schema: agentListResponseSchema }),
  });
  const projects = useQuery({
    queryKey: ['projects'],
    queryFn: () => apiRequest('/api/projects', { schema: projectListResponseSchema }),
  });
  return { agents: agents.data?.agents ?? [], projects: projects.data?.projects ?? [] };
}

// ---------- Lista ----------

const FILTERS = ['status', 'origin', 'agentId', 'projectId', 'desde', 'hasta'] as const;

const ORIGIN_ICONS: Record<RunSummary['origin'], IconName> = {
  slack: 'slack',
  panel: 'monitor',
  api: 'code',
};

function Origin({ origin }: { origin: RunSummary['origin'] }) {
  return (
    <span className="with-icon-inline">
      <Icon name={ORIGIN_ICONS[origin]} size={14} />
      {ORIGIN_LABELS[origin]}
    </span>
  );
}

/** Tabla de ejecuciones. Toda la fila lleva al detalle. `compact` omite el pedido y la fecha. */
export function RunsTable(props: {
  runs: RunSummary[];
  now: number;
  compact?: boolean;
  foot?: string;
}) {
  const { runs, now, compact = false, foot } = props;
  return (
    <div className="card table-card">
      <table>
        <thead>
          <tr>
            <th>Agente</th>
            {!compact && <th>Pedido</th>}
            <th>Proyecto</th>
            <th>Estado</th>
            <th>Origen</th>
            <th className="num">Duración</th>
            <th className="num">Costo</th>
            {!compact && <th>Creada</th>}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id} className="row-link">
              <td>
                <Link className="stretched" to={`/ejecuciones/${run.id}`}>
                  {run.kind === 'recording' ? 'Grabación' : run.agentName}
                </Link>
                <span className="cell-sub">
                  {run.id.slice(0, 8)}
                  {run.kind === 'recording'
                    ? ` · ${run.recordingTest ?? ''}`
                    : ` · v${String(run.agentVersion)}`}
                  {run.flowRunId !== null && ' · paso de un flujo'}
                </span>
              </td>
              {!compact && <td className="wrap muted">{excerpt(run.instruction, 80)}</td>}
              <td className="mono muted">{run.projectName}</td>
              <td>
                <StatusBadge status={run.status} />
              </td>
              <td>
                <Origin origin={run.origin} />
              </td>
              <td className="num muted">{runDuration(run, now)}</td>
              <td className="num">{formatCost(run.costUsd)}</td>
              {!compact && <td className="muted">{formatDate(run.createdAt)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
      {foot !== undefined && <p className="table-foot">{foot}</p>}
    </div>
  );
}

function RunList() {
  const canOperate = useCanOperate();
  const [params, setParams] = useSearchParams();
  const { agents, projects } = useAgentsAndProjects();
  const filters = Object.fromEntries(
    FILTERS.map((name) => [name, params.get(name) ?? '']),
  ) as Record<(typeof FILTERS)[number], string>;

  const query = new URLSearchParams();
  for (const name of ['status', 'origin', 'agentId', 'projectId'] as const) {
    if (filters[name] !== '') query.set(name, filters[name]);
  }
  const from = dayBoundary(filters.desde, 'start');
  const to = dayBoundary(filters.hasta, 'end');
  if (from) query.set('from', from);
  if (to) query.set('to', to);
  query.set('limit', '100');
  const search = query.toString();

  const list = useQuery({
    queryKey: [...RUNS_KEY, 'list', search],
    queryFn: () => apiRequest(`/api/runs?${search}`, { schema: runListResponseSchema }),
    refetchInterval: 4000,
  });
  const runs = list.data?.runs ?? [];
  const now = useNow(runs.some((run) => !isTerminalRunStatus(run.status)));

  const filtered = FILTERS.some((name) => filters[name] !== '');
  const setFilter = (name: (typeof FILTERS)[number], value: string) => {
    const next = new URLSearchParams(params);
    if (value === '') next.delete(name);
    else next.set(name, value);
    setParams(next, { replace: true });
  };
  const select = (
    name: (typeof FILTERS)[number],
    label: string,
    options: { value: string; label: string }[],
  ) => (
    <label>
      {label}
      <select
        className={filters[name] === '' ? undefined : 'active'}
        value={filters[name]}
        onChange={(event) => {
          setFilter(name, event.target.value);
        }}
      >
        <option value="">Todos</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <section className="stack">
      <div className="page-head">
        <div>
          <h1>Ejecuciones</h1>
          <p className="muted">Cada pedido que un agente atendió o está atendiendo.</p>
        </div>
        <div className="toolbar">
          <Link className="button" to="flujos">
            <Icon name="flujos" size={15} />
            Ejecuciones de flujo
          </Link>
          {canOperate && (
            <Link className="button primary" to="nueva">
              <Icon name="plus" strokeWidth={2.2} />
              Nueva ejecución
            </Link>
          )}
        </div>
      </div>

      <form
        className="card filters"
        aria-label="Filtros"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        {select(
          'status',
          'Estado',
          RUN_STATUSES.map((status) => ({ value: status, label: RUN_STATUS_LABELS[status] })),
        )}
        {select(
          'agentId',
          'Agente',
          agents.map((agent) => ({ value: agent.id, label: agent.name })),
        )}
        {select(
          'projectId',
          'Proyecto',
          projects.map((project) => ({ value: project.id, label: project.name })),
        )}
        {select(
          'origin',
          'Origen',
          RUN_ORIGINS.map((origin) => ({ value: origin, label: ORIGIN_LABELS[origin] })),
        )}
        <label>
          Desde
          <input
            type="date"
            className={filters.desde === '' ? undefined : 'active'}
            value={filters.desde}
            onChange={(event) => {
              setFilter('desde', event.target.value);
            }}
          />
        </label>
        <label>
          Hasta
          <input
            type="date"
            className={filters.hasta === '' ? undefined : 'active'}
            value={filters.hasta}
            onChange={(event) => {
              setFilter('hasta', event.target.value);
            }}
          />
        </label>
        {filtered && (
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              setParams({}, { replace: true });
            }}
          >
            Quitar filtros
          </button>
        )}
        <span className="auto-refresh">
          <span className="dot pulse" />
          Se actualiza solo
        </span>
      </form>

      {list.isPending && <Loading label="Cargando ejecuciones…" rows={5} />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data && runs.length === 0 && (
        <Empty title="El molino está quieto">
          {filtered ? 'Ninguna ejecución coincide con los filtros.' : 'Todavía no hay ejecuciones.'}
        </Empty>
      )}
      {runs.length > 0 && (
        <RunsTable
          runs={runs}
          now={now}
          foot={
            runs.length === 100
              ? 'Se muestran las 100 más recientes; acota con los filtros.'
              : `${runs.length} ${runs.length === 1 ? 'ejecución' : 'ejecuciones'}${filtered ? ' con estos filtros' : ''} · más recientes primero`
          }
        />
      )}
    </section>
  );
}

// ---------- Nueva ----------

function NewRun() {
  const canOperate = useCanOperate();
  const navigate = useNavigate();
  const client = useQueryClient();
  const { agents, projects } = useAgentsAndProjects();
  const activeAgents = agents.filter((agent) => agent.active);
  // El proyecto lo pone la ruta de la API, y el panel trabaja con uno solo (ver `apiPath`): se
  // ofrece solo ese, para que lo que se lanza caiga donde dice el formulario.
  const current = usePanelAccess().project;
  const activeProjects = projects.filter(
    (project) => project.active && (current === null || project.id === current.id),
  );
  const [agentId, setAgentId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [instruction, setInstruction] = useState('');
  const [writes, setWrites] = useState(false);
  const agent = activeAgents.find((candidate) => candidate.id === agentId) ?? activeAgents[0];
  // Un agente con flujo asignado lanza el flujo, no una ejecución suelta.
  const flowName = agent?.flowName ?? null;
  const launch = useMutation({
    mutationFn: async (): Promise<string> => {
      const common = {
        agentId: agent?.id,
        projectId: projectId || activeProjects[0]?.id,
        instruction,
        origin: 'panel',
      };
      if (flowName !== null) {
        const result = await apiRequest('/api/flow-runs', {
          method: 'POST',
          body: common,
          schema: flowRunResponseSchema,
        });
        return `../flujos/${result.flowRun.id}`;
      }
      const result = await apiRequest('/api/runs', {
        method: 'POST',
        body: { ...common, repoAccess: writes ? 'write' : 'read' },
        schema: runResponseSchema,
      });
      return `../${result.run.id}`;
    },
    onSuccess: async (target) => {
      await client.invalidateQueries({ queryKey: RUNS_KEY });
      await client.invalidateQueries({ queryKey: FLOW_RUNS_KEY });
      await navigate(target);
    },
  });

  if (!canOperate) {
    return <Message title="Sin permiso">Tu rol solo permite consultar ejecuciones.</Message>;
  }
  return (
    <section className="stack">
      <h1>Nueva ejecución</h1>
      <form
        className="card stack"
        aria-label="Nueva ejecución"
        onSubmit={(event) => {
          event.preventDefault();
          launch.mutate();
        }}
      >
        <div className="grid-2">
          <label>
            Agente
            <select
              required
              value={agent?.id ?? ''}
              onChange={(event) => {
                setAgentId(event.target.value);
              }}
            >
              {activeAgents.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name} ({option.engine}, v{option.version})
                  {option.flowName !== null && ` · flujo ${option.flowName}`}
                </option>
              ))}
            </select>
          </label>
          <label>
            Proyecto
            <select
              required
              value={projectId || (activeProjects[0]?.id ?? '')}
              onChange={(event) => {
                setProjectId(event.target.value);
              }}
            >
              {activeProjects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Instrucción
          <textarea
            required
            rows={6}
            placeholder="¿Qué hace este repo?"
            value={instruction}
            onChange={(event) => {
              setInstruction(event.target.value);
            }}
          />
        </label>
        {flowName === null ? (
          <>
            <div>
              <label className="check">
                <input
                  type="checkbox"
                  checked={writes}
                  onChange={(event) => {
                    setWrites(event.target.checked);
                  }}
                />
                <span>Escribe en un branch</span>
              </label>
              <small className="muted">
                Al terminar, el runner sube los commits del agente a un branch{' '}
                <span className="mono">{WORK_BRANCH_PREFIX}&lt;id&gt;</span> nuevo. Sin marcar, la
                ejecución solo lee: lo que cambie se pierde con el sandbox.
              </small>
            </div>
            <p className="muted">
              Se usa la versión vigente del agente y de sus skills. La instrucción viaja al agente
              como un dato dentro de su prompt.
            </p>
          </>
        ) : (
          <p className="notice info block" role="note">
            Este agente tiene asignado el flujo <span className="mono">{flowName}</span>: se lanza
            el flujo completo, no una ejecución suelta. Cada paso corre con su propio agente, y los
            que escriben dejan sus commits en un mismo branch{' '}
            <span className="mono">{WORK_BRANCH_PREFIX}&lt;id&gt;</span>. Se usan las versiones
            vigentes del flujo, de sus agentes y de sus skills; el pedido viaja como un dato.
          </p>
        )}
        <div>
          <button type="submit" className="button primary" disabled={launch.isPending}>
            {launch.isPending ? 'Lanzando…' : flowName === null ? 'Lanzar' : 'Lanzar flujo'}
          </button>
        </div>
        {launch.isError && (
          <p className="notice error" role="alert">
            {errorMessage(launch.error)}
          </p>
        )}
      </form>
    </section>
  );
}

// ---------- Detalle ----------

const STREAM_SIGNALS: Record<StreamState, { label: string; icon: IconName | null }> = {
  connecting: { label: 'Conectando…', icon: 'arc' },
  live: { label: 'En vivo', icon: null },
  reconnecting: { label: 'Reconectando…', icon: 'arc' },
  ended: { label: 'Terminada · log completo', icon: 'check' },
  lost: { label: 'Sin conexión: recarga la página', icon: 'x-circle' },
};

/** Con `key`, pasar de una ejecución a otra (al relanzar) monta el detalle de cero. */
function RunDetailRoute() {
  const { id = '' } = useParams();
  return <RunDetail key={id} id={id} />;
}

function RunDetail({ id }: { id: string }) {
  const canOperate = useCanOperate();
  const navigate = useNavigate();
  const client = useQueryClient();
  const detailKey = [...RUNS_KEY, id];
  const detail = useQuery({
    queryKey: detailKey,
    queryFn: () => apiRequest(`/api/runs/${id}`, { schema: runDetailResponseSchema }),
  });
  const reload = () => client.invalidateQueries({ queryKey: RUNS_KEY });
  const stream = useRunStream(id, () => void client.invalidateQueries({ queryKey: detailKey }));
  const run = detail.data?.run;
  const finished = run ? isTerminalRunStatus(run.status) : false;
  const now = useNow(run !== undefined && !finished);

  const cancel = useMutation({
    mutationFn: () =>
      apiRequest(`/api/runs/${id}/cancel`, { method: 'POST', schema: runResponseSchema }),
    onSuccess: reload,
  });
  const relaunch = useMutation({
    mutationFn: () =>
      apiRequest(`/api/runs/${id}/relaunch`, { method: 'POST', schema: runResponseSchema }),
    onSuccess: async (result) => {
      await reload();
      await navigate(`../${result.run.id}`);
    },
  });

  if (detail.isPending) return <Loading label="Cargando ejecución…" rows={5} />;
  if (detail.isError || !run) {
    return <Message title="No se pudo abrir la ejecución">{errorMessage(detail.error)}</Message>;
  }
  const { skills, artifacts, output } = detail.data;
  const error = cancel.error ?? relaunch.error;
  const signal = STREAM_SIGNALS[stream.state];
  const working = run.status === 'running' && stream.state === 'live';

  return (
    <section className="stack">
      <div className="run-head">
        <StatusBadge status={run.status} large />
        <div>
          <h1>
            {run.kind === 'recording' ? 'Grabación' : run.agentName} <span>en</span>{' '}
            {run.projectName}
          </h1>
          <span className="cell-sub">{run.id}</span>
        </div>
        {canOperate && (
          <div className="toolbar">
            {finished && run.kind === 'agent' && (
              <button
                type="button"
                className="button"
                disabled={relaunch.isPending}
                onClick={() => {
                  relaunch.mutate();
                }}
              >
                <Icon name="relaunch" size={15} />
                Relanzar
              </button>
            )}
            {!finished && (
              <button
                type="button"
                className="button danger"
                disabled={cancel.isPending || run.status === 'cancelling'}
                onClick={() => {
                  cancel.mutate();
                }}
              >
                <Icon name="stop" size={15} />
                {run.status === 'cancelling' ? 'Cancelando…' : 'Cancelar'}
              </button>
            )}
          </div>
        )}
      </div>
      {error != null && (
        <p className="notice error" role="alert">
          {errorMessage(error)}
        </p>
      )}
      {run.error !== null && (
        <p className="notice error with-icon" role="status">
          <Icon name="x-circle" size={18} />
          <span>{run.error}</span>
        </p>
      )}

      <div className="card fact-strip">
        <div>
          <div className="label-caps">Duración</div>
          <div className="value">{runDuration(run, now)}</div>
        </div>
        <div>
          <div className="label-caps">Costo</div>
          <div className="value">{formatCost(run.costUsd)}</div>
        </div>
        <div>
          <div className="label-caps">Origen</div>
          <div className="value text">
            {ORIGIN_LABELS[run.origin]}
            {run.requestedByEmail !== null && (
              <span className="muted"> · {run.requestedByEmail}</span>
            )}
          </div>
        </div>
        <div>
          <div className="label-caps">Creada</div>
          <div className="value text">{formatDate(run.createdAt)}</div>
        </div>
      </div>

      {run.workBranch !== null && (
        <div className="card branch-strip">
          <div>
            <div className="label-caps">
              {run.repoAccess === 'write' ? 'Branch en el que escribe' : 'Branch que lee'}
            </div>
            <div className="mono">{run.workBranch}</div>
          </div>
          <CopyButton text={run.workBranch} label="Copiar branch" />
        </div>
      )}

      {run.flowRunId !== null && (
        <p className="notice info block with-icon" role="note">
          <Icon name="flujos" size={18} />
          <span>
            Esta ejecución es un paso de un flujo.{' '}
            <Link to={`/ejecuciones/flujos/${run.flowRunId}`}>Ver la ejecución del flujo</Link>
          </span>
        </p>
      )}

      <div className="card stack">
        <h2>{run.flowRunId === null ? 'Pedido' : 'Insumos del paso'}</h2>
        <pre className="instruction">{run.instruction}</pre>
      </div>

      {output !== null && (
        <div className="card stack">
          <h2>Salida estructurada</h2>
          <pre className="event-text mono">{JSON.stringify(output, null, 2)}</pre>
        </div>
      )}

      <div className="run-grid">
        <section className="card log" aria-label="Línea de tiempo">
          <div className="log-head">
            <h2>Línea de tiempo</h2>
            <span className="mono">
              {stream.events.length} {stream.events.length === 1 ? 'evento' : 'eventos'}
            </span>
            <span className={`signal ${stream.state}`} role="status" aria-label="Flujo">
              {signal.icon === null ? (
                <span className="dot pulse" />
              ) : (
                <Icon name={signal.icon} size={12} strokeWidth={3} spin={signal.icon === 'arc'} />
              )}
              {signal.label}
            </span>
          </div>
          {stream.state === 'reconnecting' && (
            <p className="log-banner">
              Se perdió la conexión con el log. Reintentando; la ejecución sigue corriendo en el
              runner.
            </p>
          )}
          <Timeline
            events={stream.events}
            follow={!finished}
            startedAt={run.createdAt}
            working={working ? now : null}
          />
          {stream.events.length === 0 && stream.state !== 'ended' && (
            <p className="log-empty">Esperando eventos…</p>
          )}
        </section>

        <aside>
          <section className="card">
            <h2>Archivos entregados</h2>
            {artifacts.map((artifact) => (
              <div key={artifact.id} className="artifact">
                <Icon name="file" size={18} strokeWidth={1.8} />
                <div>
                  <div className="mono" title={artifact.name}>
                    {artifact.name}
                  </div>
                  <small>{formatBytes(artifact.sizeBytes)}</small>
                </div>
                <a
                  className="button icon-button"
                  href={apiPath(`/api/runs/${run.id}/artifacts/${artifact.id}`)}
                  download={artifact.name}
                  aria-label={`Descargar ${artifact.name}`}
                  title={`Descargar ${artifact.name}`}
                >
                  <Icon name="download" size={15} />
                </a>
              </div>
            ))}
            {artifacts.length === 0 && (
              <small className="muted">
                {finished
                  ? 'Esta ejecución no dejó archivos.'
                  : 'Los archivos aparecerán aquí cuando el agente termine.'}
              </small>
            )}
          </section>
          <section className="card">
            <h2>{run.kind === 'recording' ? 'Qué se grabó' : 'Versiones usadas'}</h2>
            <dl className="pairs">
              {run.kind === 'recording' ? (
                <div>
                  <dt>Prueba</dt>
                  <dd className="mono">
                    {run.recordingTest} ·{' '}
                    {run.workBranch === null
                      ? 'branch base'
                      : `${run.workBranch}, con el bundle de su sandbox`}
                    , en el host del runner
                  </dd>
                </div>
              ) : (
                <div>
                  <dt>Agente</dt>
                  <dd>
                    <Link className="mono" to={`/agentes/${run.agentId ?? ''}`}>
                      {run.agentName} v{run.agentVersion}
                    </Link>
                  </dd>
                </div>
              )}
              {skills.map((skill) => (
                <div key={skill.name}>
                  <dt>Skill</dt>
                  <dd className="mono">
                    {skill.name} v{skill.version}
                  </dd>
                </div>
              ))}
              {skills.length === 0 && run.kind === 'agent' && (
                <div>
                  <dt>Skills</dt>
                  <dd className="muted">ninguna</dd>
                </div>
              )}
              <hr />
              {run.kind === 'agent' && (
                <div>
                  <dt>Motor</dt>
                  <dd className="mono">
                    {run.engine} · {run.model}
                  </dd>
                </div>
              )}
              <div>
                <dt>Proyecto</dt>
                <dd className="mono">{run.projectName}</dd>
              </div>
              <div>
                <dt>Runner</dt>
                <dd className="mono">
                  {run.runnerName ?? '—'}
                  {run.attempt > 1 && ` · intento ${run.attempt}`}
                </dd>
              </div>
            </dl>
          </section>
        </aside>
      </div>
      {run.kind === 'agent' && <SkillImprovements runId={id} finished={finished} skills={skills} />}
    </section>
  );
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined || value === null) return '';
  return JSON.stringify(value, null, 2);
}

/** Resumen de una línea de lo que pidió una herramienta. */
function toolSummary(input: unknown): string {
  if (input !== null && typeof input === 'object') {
    const record = input as Record<string, unknown>;
    for (const key of ['command', 'skill', 'file_path', 'path', 'pattern', 'query', 'url']) {
      if (typeof record[key] === 'string') return record[key];
    }
  }
  return text(input);
}

function EventBody({ event }: { event: RunEventView }) {
  const { payload } = event;
  switch (event.type) {
    case 'status': {
      const status = payload.status as RunStatus;
      return (
        <p>
          <StatusBadge status={status} />
          {typeof payload.reason === 'string' && <span className="muted"> {payload.reason}</span>}
        </p>
      );
    }
    case 'message':
    case 'result':
      return <pre className="event-text">{text(payload.text)}</pre>;
    case 'tool_use':
      return (
        <details>
          <summary>
            <strong>{text(payload.name)}</strong>{' '}
            <span className="muted">{excerpt(toolSummary(payload.input), 120)}</span>
          </summary>
          <pre className="event-text mono">{text(payload.input)}</pre>
        </details>
      );
    case 'tool_result':
      return (
        <details>
          <summary className={payload.isError === true ? 'bad-text' : 'muted'}>
            {payload.isError === true ? 'error: ' : ''}
            {excerpt(text(payload.content), 120) || '(sin salida)'}
          </summary>
          <pre className="event-text mono">{text(payload.content)}</pre>
        </details>
      );
    case 'error':
      return <p className="bad-text">{text(payload.message)}</p>;
    case 'push': {
      const push = pushEventPayloadSchema.safeParse(payload);
      if (!push.success) return <p className="muted">{text(payload)}</p>;
      if (push.data.status === 'rejected') {
        return (
          <p className="bad-text">
            Push a <span className="mono">{push.data.branch}</span> rechazado: {push.data.reason}
          </p>
        );
      }
      if (push.data.status === 'unchanged') {
        return (
          <p className="muted">
            Sin commits nuevos en <span className="mono">{push.data.branch}</span>: no se subió
            nada.
          </p>
        );
      }
      return (
        <details>
          <summary>
            <strong>
              {push.data.commitCount} {push.data.commitCount === 1 ? 'commit' : 'commits'}
            </strong>{' '}
            <span className="muted">
              en <span className="mono">{push.data.branch}</span>
            </span>
          </summary>
          <pre className="event-text mono">
            {push.data.commits
              .map((commit) => `${commit.sha.slice(0, 10)} ${commit.subject}`)
              .join('\n')}
          </pre>
        </details>
      );
    }
    case 'usage':
      return (
        <p className="muted">
          {[
            typeof payload.turns === 'number' ? `${payload.turns} turnos` : '',
            typeof payload.inputTokens === 'number'
              ? `${payload.inputTokens} tokens de entrada`
              : '',
            typeof payload.cacheReadTokens === 'number'
              ? `${payload.cacheReadTokens} de caché`
              : '',
            typeof payload.outputTokens === 'number' ? `${payload.outputTokens} de salida` : '',
            typeof payload.costUsd === 'number' ? formatCost(payload.costUsd) : '',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      );
    default:
      return <p className="muted">{text(payload.text ?? payload)}</p>;
  }
}

const EVENT_KINDS: Record<string, { label: string; icon: IconName; tone: string }> = {
  status: { label: 'Sistema', icon: 'server', tone: '' },
  log: { label: 'Log', icon: 'server', tone: '' },
  message: { label: 'Mensaje', icon: 'message', tone: 'message' },
  tool_use: { label: 'Herramienta', icon: 'tool', tone: 'tool' },
  tool_result: { label: 'Salida', icon: 'code', tone: '' },
  result: { label: 'Respuesta', icon: 'check', tone: 'result' },
  error: { label: 'Error', icon: 'x-circle', tone: 'error' },
  usage: { label: 'Uso', icon: 'clock', tone: '' },
  push: { label: 'Push', icon: 'proyectos', tone: '' },
};

export function Timeline(props: {
  events: RunEventView[];
  follow: boolean;
  /** Las horas se muestran como tiempo transcurrido desde aquí. */
  startedAt: Date;
  /** Si el agente sigue trabajando, la hora actual: pinta la fila final con el cursor. */
  working?: number | null;
}) {
  const { events, follow, startedAt, working = null } = props;
  const end = useRef<HTMLLIElement>(null);
  const count = events.length;
  useEffect(() => {
    // Mientras corre, la vista sigue al último evento solo si ya se estaba mirando el final.
    if (!follow || count === 0) return;
    const nearBottom =
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 240;
    if (nearBottom) end.current?.scrollIntoView({ block: 'end' });
  }, [count, follow]);
  const start = startedAt.getTime();

  return (
    <ol className="timeline" aria-label="Eventos">
      {events.map((event) => {
        const kind = EVENT_KINDS[event.type] ?? {
          label: event.type,
          icon: 'server' as const,
          tone: '',
        };
        return (
          <li key={event.seq} className={`event event-${event.type}`}>
            <span
              className="event-time"
              title={event.createdAt.toLocaleTimeString('es', { hour12: false })}
            >
              {formatClock(event.createdAt.getTime() - start)}
            </span>
            <span className={`event-kind ${kind.tone}`}>
              <Icon name={kind.icon} size={12} strokeWidth={2.2} />
              {kind.label}
            </span>
            <div className="event-body">
              <EventBody event={event} />
            </div>
          </li>
        );
      })}
      {working !== null && (
        <li className="event working">
          <span className="event-time">{formatClock(working - start)}</span>
          <span>
            <Icon name="mill" size={14} strokeWidth={2.2} spin />
            El agente está trabajando
            <span className="caret mono" aria-hidden="true">
              ▍
            </span>
          </span>
        </li>
      )}
      <li ref={end} aria-hidden="true" />
    </ol>
  );
}
