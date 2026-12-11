import type { RunnerSummary } from '@code-mill/core';
import { Link } from 'react-router';
import { errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import { useDashboard } from '../lib/dashboard.js';
import { formatAgo, formatCost } from '../lib/runs.js';
import { Empty, Loading } from '../Loading.js';
import { useCanOperate, useIsSuperadmin } from '../session.js';
import { Pill } from '../StatusBadge.js';
import { RunsTable, useNow } from './RunsPage.js';
import { useProjectScope } from '../project.js';

function RunnerCard({ runner, now }: { runner: RunnerSummary; now: number }) {
  const state = !runner.enabled
    ? { label: 'Revocado', tone: 'st-cancelled', hollow: true }
    : runner.online
      ? { label: 'En línea', tone: 'st-done', hollow: false }
      : { label: 'Fuera de línea', tone: 'st-failed', hollow: true };
  const used = Math.min(1, runner.capacity > 0 ? runner.activeRuns / runner.capacity : 0);
  return (
    <li className={`runner-card${runner.online ? '' : ' offline'}`}>
      <header>
        <span className="mono">{runner.name}</span>
        <span className={`badge ${state.tone}`}>
          <span className={`dot${state.hollow ? ' hollow' : ''}`} />
          {state.label}
        </span>
      </header>
      <footer>
        <span>
          {runner.lastHeartbeatAt
            ? `Último latido ${formatAgo(runner.lastHeartbeatAt, now)}`
            : 'Nunca se conectó'}
        </span>
        <span className="mono">
          {runner.activeRuns} / {runner.capacity}
        </span>
      </footer>
      <div
        className="meter"
        role="img"
        aria-label={`${runner.activeRuns} de ${runner.capacity} en uso`}
      >
        <span style={{ width: `${Math.round(used * 100)}%` }} />
      </div>
    </li>
  );
}

export function DashboardPage() {
  const scope = useProjectScope();
  const canOperate = useCanOperate();
  // La pausa y los runners son de toda la fábrica: los cambia un superadmin, en lo global.
  const isSuperadmin = useIsSuperadmin();
  const dashboard = useDashboard(3000);
  const data = dashboard.data;
  // El reloj corre siempre: también mueve el "último latido" de los runners.
  const now = useNow(true);

  if (dashboard.isPending) {
    return (
      <section className="stack">
        <h1>Tablero</h1>
        <Loading label="Cargando el tablero…" rows={4} />
      </section>
    );
  }
  if (dashboard.isError || !data) {
    return (
      <section className="stack">
        <h1>Tablero</h1>
        <p className="notice error" role="alert">
          {errorMessage(dashboard.error)}
        </p>
      </section>
    );
  }

  const enabled = data.runners.filter((runner) => runner.enabled);
  const online = enabled.filter((runner) => runner.online);
  const offline = enabled.filter((runner) => !runner.online);
  const running = data.active.length;
  const others = Math.max(0, data.today.runs - data.today.succeeded - data.today.failed);
  const factory = data.paused
    ? ({ label: 'Fábrica en pausa', tone: 'timeout', icon: 'pause', spin: false } as const)
    : running > 0
      ? ({ label: 'Fábrica en marcha', tone: 'running', icon: 'mill', spin: true } as const)
      : ({ label: 'Fábrica en reposo', tone: 'queued', icon: 'mill', spin: false } as const);

  return (
    <section className="stack">
      <div className="page-head">
        <h1>
          Tablero
          <Pill tone={factory.tone} icon={factory.icon} spin={factory.spin}>
            {factory.label}
          </Pill>
        </h1>
        {canOperate && (
          <Link className="button primary" to={scope.to('/ejecuciones/nueva')}>
            <Icon name="plus" strokeWidth={2.2} />
            Nueva ejecución
          </Link>
        )}
      </div>

      {data.paused && (
        <p className="notice warn with-icon" role="status">
          <Icon name="pause" size={18} strokeWidth={2.2} />
          <span>
            La fábrica está en pausa.{' '}
            <span className="muted">
              Las ejecuciones nuevas quedan en cola; las que están en curso terminan.
            </span>
          </span>
          {isSuperadmin && <Link to="/ajustes">Ir a Ajustes globales</Link>}
        </p>
      )}
      {!data.paused && online.length === 0 && data.queuedCount > 0 && (
        <p className="notice error with-icon" role="status">
          <Icon name="x-circle" size={18} />
          <span>No hay ningún runner en línea: las ejecuciones en cola no van a avanzar.</span>
        </p>
      )}

      <div className="kpis">
        <div className="card kpi">
          <div className="kpi-label">Runners en línea</div>
          <div className="kpi-value">
            <strong>{online.length}</strong>
            <span>de {enabled.length}</span>
          </div>
          <div className={`kpi-sub${offline.length > 0 ? ' bad' : ''}`}>
            {enabled.length === 0
              ? 'Aún no hay runners'
              : offline.length > 0
                ? `${offline.map((runner) => runner.name).join(', ')} sin latido`
                : 'Todos con latido'}
          </div>
        </div>
        <div className="card kpi">
          <div className="kpi-label">En curso</div>
          <div className="kpi-value">
            <strong>{running}</strong>
            <span>de {data.maxConcurrentRuns} simultáneas</span>
          </div>
          <div className="kpi-sub">Concurrencia global: {data.maxConcurrentRuns}</div>
        </div>
        <div className="card kpi">
          <div className="kpi-label">En cola</div>
          <div className="kpi-value">
            <strong>{data.queuedCount}</strong>
            <span>esperando</span>
          </div>
          <div className="kpi-sub">
            {data.queued[0]
              ? `La más antigua espera ${formatAgo(data.queued[0].createdAt, now).replace('hace ', '')}`
              : data.paused
                ? 'En pausa'
                : 'Nada pendiente'}
          </div>
        </div>
        <div className="card kpi">
          <div className="kpi-label">Costo de hoy</div>
          <div className="kpi-value">
            <strong>{formatCost(data.today.costUsd)}</strong>
          </div>
          <div className="kpi-sub">Lo que informó Claude; Codex no informa costo</div>
        </div>
      </div>

      <div className="dash-grid">
        <div className="stack">
          <section className="card stack">
            <div className="section-head">
              <h2>Resultados de hoy</h2>
              <span className="mono muted">{data.today.runs} ejecuciones</span>
            </div>
            <div
              className="results-bar"
              role="img"
              aria-label={`${data.today.succeeded} terminadas, ${data.today.failed} fallidas, ${others} en otro estado`}
            >
              {data.today.succeeded > 0 && (
                <span className="bg-done" style={{ flex: data.today.succeeded }} />
              )}
              {data.today.failed > 0 && (
                <span className="bg-failed" style={{ flex: data.today.failed }} />
              )}
              {others > 0 && <span className="bg-cancelled" style={{ flex: others }} />}
            </div>
            <div className="results-legend">
              <span>
                <Icon name="check-circle" size={14} strokeWidth={2.4} className="fg-done" />
                Terminadas <strong>{data.today.succeeded}</strong>
              </span>
              <span>
                <Icon name="x-circle" size={14} strokeWidth={2.4} className="fg-failed" />
                Fallidas <strong>{data.today.failed}</strong>
              </span>
              <span>
                <Icon name="slash-circle" size={14} strokeWidth={2.4} className="fg-cancelled" />
                Otras <strong>{others}</strong>
              </span>
            </div>
          </section>

          <section className="stack">
            <div className="section-head">
              <h2>En curso</h2>
              <Link to={scope.to('/ejecuciones')}>Ver todas</Link>
            </div>
            {running === 0 ? (
              <Empty title="El molino está quieto">No hay ejecuciones en curso.</Empty>
            ) : (
              <RunsTable runs={data.active} now={now} compact />
            )}
          </section>

          {data.queued.length > 0 && (
            <section className="stack">
              <h2>En cola</h2>
              <RunsTable runs={data.queued} now={now} compact />
              {data.queuedCount > data.queued.length && (
                <p className="muted">
                  y {data.queuedCount - data.queued.length} más.{' '}
                  <Link to={scope.to('/ejecuciones?status=queued')}>Ver todas</Link>
                </p>
              )}
            </section>
          )}
        </div>

        <section className="card stack">
          <div className="section-head">
            <h2>Runners</h2>
            <span className="muted">
              {online.length} de {enabled.length} en línea
            </span>
          </div>
          {data.runners.length === 0 ? (
            <p className="muted">
              No hay runners.{' '}
              {isSuperadmin ? (
                <>
                  Crea uno en <Link to="/runners">Runners</Link>.
                </>
              ) : (
                'Los da de alta un superadmin.'
              )}
            </p>
          ) : (
            <ul className="runner-list">
              {data.runners.map((runner) => (
                <RunnerCard key={runner.id} runner={runner} now={now} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </section>
  );
}
