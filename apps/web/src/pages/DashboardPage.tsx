import { dashboardResponseSchema, type RunnerSummary } from '@code-mill/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { apiRequest, errorMessage } from '../api.js';
import { formatCost } from '../lib/runs.js';
import { RunsTable, useNow } from './RunsPage.js';

/** Medianoche de hoy en la hora local de quien mira. */
function startOfToday(): string {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

function runnerStatus(runner: RunnerSummary): { label: string; badge: string } {
  if (!runner.enabled) return { label: 'revocado', badge: 'off' };
  return runner.online
    ? { label: 'en línea', badge: 'ok' }
    : { label: 'sin conexión', badge: 'bad' };
}

export function DashboardPage() {
  const since = startOfToday();
  const dashboard = useQuery({
    queryKey: ['dashboard', since],
    queryFn: () =>
      apiRequest(`/api/dashboard?since=${encodeURIComponent(since)}`, {
        schema: dashboardResponseSchema,
      }),
    refetchInterval: 3000,
  });
  const data = dashboard.data;
  const now = useNow((data?.active.length ?? 0) > 0);

  if (dashboard.isPending) {
    return (
      <section>
        <h1>Tablero</h1>
        <p className="muted">Cargando…</p>
      </section>
    );
  }
  if (dashboard.isError || !data) {
    return (
      <section>
        <h1>Tablero</h1>
        <p className="notice error" role="alert">
          {errorMessage(dashboard.error)}
        </p>
      </section>
    );
  }
  const online = data.runners.filter((runner) => runner.online);

  return (
    <section className="stack">
      <h1>Tablero</h1>
      {data.paused && (
        <p className="notice warn" role="status">
          Pausa general activa: las ejecuciones nuevas quedan en cola hasta que se quite en Ajustes.
        </p>
      )}
      {!data.paused && online.length === 0 && data.queuedCount > 0 && (
        <p className="notice warn" role="status">
          No hay ningún runner en línea: las ejecuciones en cola no van a avanzar.
        </p>
      )}

      <div className="tiles">
        <div className="card tile">
          <span className="tile-label">En curso</span>
          <span className="tile-value">{data.active.length}</span>
          <span className="muted">de {data.maxConcurrentRuns} a la vez</span>
        </div>
        <div className="card tile">
          <span className="tile-label">En cola</span>
          <span className="tile-value">{data.queuedCount}</span>
          <span className="muted">{data.paused ? 'en pausa' : 'esperando runner'}</span>
        </div>
        <div className="card tile">
          <span className="tile-label">Runners en línea</span>
          <span className="tile-value">{online.length}</span>
          <span className="muted">de {data.runners.filter((runner) => runner.enabled).length}</span>
        </div>
        <div className="card tile">
          <span className="tile-label">Hoy</span>
          <span className="tile-value">{data.today.runs}</span>
          <span className="muted">
            {data.today.succeeded} terminadas · {data.today.failed} fallidas
          </span>
        </div>
        <div className="card tile">
          <span className="tile-label">Costo de hoy</span>
          <span className="tile-value">{formatCost(data.today.costUsd)}</span>
          <span className="muted">lo que informó Claude</span>
        </div>
      </div>

      <div className="stack">
        <h2>En curso</h2>
        {data.active.length === 0 ? (
          <p className="empty">No hay ejecuciones en curso.</p>
        ) : (
          <RunsTable runs={data.active} now={now} />
        )}
      </div>

      {data.queued.length > 0 && (
        <div className="stack">
          <h2>En cola</h2>
          <RunsTable runs={data.queued} now={now} />
          {data.queuedCount > data.queued.length && (
            <p className="muted">
              y {data.queuedCount - data.queued.length} más.{' '}
              <Link to="/ejecuciones?status=queued">Ver todas</Link>
            </p>
          )}
        </div>
      )}

      <div className="stack">
        <h2>Runners</h2>
        {data.runners.length === 0 ? (
          <p className="empty">
            No hay runners. Crea uno en <Link to="/runners">Runners</Link>.
          </p>
        ) : (
          <ul className="plain-list card">
            {data.runners.map((runner) => {
              const status = runnerStatus(runner);
              return (
                <li key={runner.id}>
                  <span>
                    <span className="mono">{runner.name}</span>{' '}
                    <span className={`badge ${status.badge}`}>{status.label}</span>
                  </span>
                  <span className="muted">
                    {runner.activeRuns} de {runner.capacity} en curso
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
