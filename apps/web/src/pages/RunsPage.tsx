import {
  RUN_ORIGINS,
  RUN_STATUSES,
  agentListResponseSchema,
  isTerminalRunStatus,
  projectListResponseSchema,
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
import { apiRequest, errorMessage } from '../api.js';
import { formatBytes, formatDate } from '../lib/files.js';
import { useRunStream, type StreamState } from '../lib/run-stream.js';
import {
  ORIGIN_LABELS,
  RUN_STATUS_BADGES,
  RUN_STATUS_LABELS,
  dayBoundary,
  excerpt,
  formatCost,
  runDuration,
} from '../lib/runs.js';
import { useCanOperate } from '../session.js';
import { Message } from './Message.js';

export const RUNS_KEY = ['runs'] as const;

export function RunsPage() {
  return (
    <Routes>
      <Route index element={<RunList />} />
      <Route path="nueva" element={<NewRun />} />
      <Route path=":id" element={<RunDetailRoute />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

export function StatusBadge({ status }: { status: RunStatus }) {
  return <span className={`badge ${RUN_STATUS_BADGES[status]}`}>{RUN_STATUS_LABELS[status]}</span>;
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

export function RunsTable({ runs, now }: { runs: RunSummary[]; now: number }) {
  return (
    <div className="card table-card">
      <table>
        <thead>
          <tr>
            <th>Estado</th>
            <th>Instrucción</th>
            <th>Agente</th>
            <th>Proyecto</th>
            <th>Origen</th>
            <th>Creada</th>
            <th>Duración</th>
            <th>Costo</th>
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => (
            <tr key={run.id}>
              <td>
                <StatusBadge status={run.status} />
              </td>
              <td className="wrap">
                <Link to={`/ejecuciones/${run.id}`}>{excerpt(run.instruction)}</Link>
              </td>
              <td>
                {run.agentName} <span className="muted">v{run.agentVersion}</span>
              </td>
              <td>{run.projectName}</td>
              <td>{ORIGIN_LABELS[run.origin]}</td>
              <td>{formatDate(run.createdAt)}</td>
              <td>{runDuration(run, now)}</td>
              <td>{formatCost(run.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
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
        value={filters[name]}
        onChange={(event) => {
          setFilter(name, event.target.value);
        }}
      >
        <option value="">todos</option>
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
        {canOperate && (
          <Link className="button primary" to="nueva">
            Nueva ejecución
          </Link>
        )}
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
            value={filters.hasta}
            onChange={(event) => {
              setFilter('hasta', event.target.value);
            }}
          />
        </label>
        {[...params.keys()].length > 0 && (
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
      </form>

      {list.isPending && <p className="muted">Cargando ejecuciones…</p>}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data && runs.length === 0 && (
        <p className="empty">
          {[...params.keys()].length > 0
            ? 'Ninguna ejecución coincide con los filtros.'
            : 'Todavía no hay ejecuciones.'}
        </p>
      )}
      {runs.length > 0 && <RunsTable runs={runs} now={now} />}
      {runs.length === 100 && (
        <p className="muted">Se muestran las 100 más recientes; acota con los filtros.</p>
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
  const activeProjects = projects.filter((project) => project.active);
  const [agentId, setAgentId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [instruction, setInstruction] = useState('');
  const launch = useMutation({
    mutationFn: () =>
      apiRequest('/api/runs', {
        method: 'POST',
        body: {
          agentId: agentId || activeAgents[0]?.id,
          projectId: projectId || activeProjects[0]?.id,
          instruction,
          origin: 'panel',
        },
        schema: runResponseSchema,
      }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: RUNS_KEY });
      await navigate(`../${result.run.id}`);
    },
  });

  if (!canOperate) {
    return <Message title="Sin permiso">Tu rol solo permite consultar ejecuciones.</Message>;
  }
  return (
    <section className="stack">
      <p>
        <Link to="..">← Ejecuciones</Link>
      </p>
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
              value={agentId || (activeAgents[0]?.id ?? '')}
              onChange={(event) => {
                setAgentId(event.target.value);
              }}
            >
              {activeAgents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name} ({agent.engine}, v{agent.version})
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
        <p className="muted">
          Se usa la versión vigente del agente y de sus skills. La instrucción viaja al agente como
          un dato dentro de su prompt.
        </p>
        <div>
          <button type="submit" className="button primary" disabled={launch.isPending}>
            {launch.isPending ? 'Lanzando…' : 'Lanzar'}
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

const STREAM_LABELS: Record<StreamState, string> = {
  connecting: 'conectando…',
  live: 'en vivo',
  reconnecting: 'reconectando…',
  ended: 'completo',
  lost: 'sin conexión: recarga la página',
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

  if (detail.isPending) return <p className="muted">Cargando ejecución…</p>;
  if (detail.isError || !run) {
    return <Message title="No se pudo abrir la ejecución">{errorMessage(detail.error)}</Message>;
  }
  const { skills, artifacts } = detail.data;
  const error = cancel.error ?? relaunch.error;

  return (
    <section className="stack">
      <p>
        <Link to="..">← Ejecuciones</Link>
      </p>
      <div className="page-head">
        <div>
          <h1>
            Ejecución <StatusBadge status={run.status} />
          </h1>
          <p className="muted mono">{run.id}</p>
        </div>
        {canOperate && (
          <div className="toolbar">
            {!finished && (
              <button
                type="button"
                className="button danger"
                disabled={cancel.isPending || run.status === 'cancelling'}
                onClick={() => {
                  cancel.mutate();
                }}
              >
                {run.status === 'cancelling' ? 'Cancelando…' : 'Cancelar'}
              </button>
            )}
            {finished && (
              <button
                type="button"
                className="button"
                disabled={relaunch.isPending}
                onClick={() => {
                  relaunch.mutate();
                }}
              >
                Relanzar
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
        <p className="notice error" role="status">
          {run.error}
        </p>
      )}

      <div className="card stack">
        <h2>Pedido</h2>
        <pre className="instruction">{run.instruction}</pre>
        <dl className="facts">
          <div>
            <dt>Agente</dt>
            <dd>
              <Link to={`/agentes/${run.agentId}`}>{run.agentName}</Link> v{run.agentVersion}
            </dd>
          </div>
          <div>
            <dt>Motor</dt>
            <dd className="mono">
              {run.engine} · {run.model}
            </dd>
          </div>
          <div>
            <dt>Proyecto</dt>
            <dd>{run.projectName}</dd>
          </div>
          <div>
            <dt>Skills</dt>
            <dd>
              {skills.length === 0
                ? 'ninguna'
                : skills.map((skill) => `${skill.name} v${skill.version}`).join(', ')}
            </dd>
          </div>
          <div>
            <dt>Origen</dt>
            <dd>
              {ORIGIN_LABELS[run.origin]}
              {run.requestedByEmail !== null && ` · ${run.requestedByEmail}`}
            </dd>
          </div>
          <div>
            <dt>Runner</dt>
            <dd>
              {run.runnerName ?? '—'}
              {run.attempt > 1 && ` · intento ${run.attempt}`}
            </dd>
          </div>
          <div>
            <dt>Creada</dt>
            <dd>{formatDate(run.createdAt)}</dd>
          </div>
          <div>
            <dt>Duración</dt>
            <dd>{runDuration(run, now)}</dd>
          </div>
          <div>
            <dt>Costo</dt>
            <dd>{formatCost(run.costUsd)}</dd>
          </div>
        </dl>
      </div>

      {artifacts.length > 0 && (
        <div className="card stack">
          <h2>Artefactos</h2>
          <ul className="plain-list">
            {artifacts.map((artifact) => (
              <li key={artifact.id}>
                <a href={`/api/runs/${run.id}/artifacts/${artifact.id}`} download={artifact.name}>
                  {artifact.name}
                </a>
                <span className="muted">{formatBytes(artifact.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card stack">
        <div className="page-head">
          <h2>Línea de tiempo</h2>
          <span className={`badge ${stream.state === 'live' ? 'live' : 'off'}`} aria-label="Flujo">
            {STREAM_LABELS[stream.state]}
          </span>
        </div>
        <Timeline events={stream.events} follow={!finished} />
        {stream.events.length === 0 && stream.state !== 'ended' && (
          <p className="muted">Esperando eventos…</p>
        )}
      </div>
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
            <span className="mono">{text(payload.name)}</span>{' '}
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

const EVENT_LABELS: Record<string, string> = {
  status: 'estado',
  log: 'log',
  message: 'mensaje',
  tool_use: 'herramienta',
  tool_result: 'resultado',
  result: 'respuesta',
  error: 'error',
  usage: 'uso',
};

export function Timeline({ events, follow }: { events: RunEventView[]; follow: boolean }) {
  const end = useRef<HTMLLIElement>(null);
  const count = events.length;
  useEffect(() => {
    // Mientras corre, la vista sigue al último evento solo si ya se estaba mirando el final.
    if (!follow || count === 0) return;
    const nearBottom =
      window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 240;
    if (nearBottom) end.current?.scrollIntoView({ block: 'end' });
  }, [count, follow]);

  return (
    <ol className="timeline" aria-label="Eventos">
      {events.map((event) => (
        <li key={event.seq} className={`event event-${event.type}`}>
          <span className="event-meta">
            <span className="muted">
              {event.createdAt.toLocaleTimeString('es', { hour12: false })}
            </span>
            <span className="event-kind">{EVENT_LABELS[event.type] ?? event.type}</span>
          </span>
          <div className="event-body">
            <EventBody event={event} />
          </div>
        </li>
      ))}
      <li ref={end} aria-hidden="true" />
    </ol>
  );
}
