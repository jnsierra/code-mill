import {
  engineUsageListResponseSchema,
  type EngineAccountUsage,
  type EngineUsageListResponse,
} from '@code-mill/core';
import { useQuery } from '@tanstack/react-query';
import { EngineLogo } from '../EngineLogo.js';
import { Icon } from '../icons.js';
import { apiRequest, errorMessage } from '../api.js';
import {
  RATE_LIMIT_STATUS_LABELS,
  RATE_LIMIT_STATUS_TONES,
  accountLabel,
  staleReason,
  utilizationPercent,
  windowLabel,
} from '../lib/engine-usage.js';
import { formatDate } from '../lib/files.js';
import { formatAgo } from '../lib/runs.js';
import { Empty, Loading } from '../Loading.js';
import { Pill } from '../StatusBadge.js';
import { useNow } from './RunsPage.js';

const ENGINE_NAMES = { claude: 'Claude', codex: 'Codex' } as const;

/**
 * Letrero fijo, siempre visible y sin botón de cerrar: sin saber de dónde sale el dato, un
 * porcentaje viejo se lee como el estado real de la cuenta.
 */
export function UsageSourceNotice() {
  return (
    <aside className="usage-source" role="note" aria-label="Cómo se obtiene este dato">
      <header>
        <Icon name="info" size={20} strokeWidth={2.3} />
        <strong>Cómo se obtiene este dato</strong>
      </header>
      <ul>
        <li>
          Lo informan <strong>Claude y Codex durante las ejecuciones reales</strong>: code-mill lo
          copia del resultado de cada ejecución.
        </li>
        <li>
          code-mill <strong>no consulta tu cuenta ni lee tus credenciales</strong> para obtenerlo.
        </li>
        <li>
          Solo se actualiza <strong>cuando esa cuenta ejecuta algo</strong>: lo que ves es lo último
          que se vio, no el estado de ahora. No equivale al <span className="mono">/usage</span> de
          Claude Code.
        </li>
        <li>
          Claude informa porcentaje y hora de reinicio.{' '}
          <strong>Codex solo avisa cuando rechaza</strong> por haber llegado al límite.
        </li>
      </ul>
    </aside>
  );
}

function WindowRow({
  window,
  now,
}: {
  window: EngineAccountUsage['windows'][number];
  now: number;
}) {
  const percent = utilizationPercent(window);
  const stale = staleReason(window, now);
  return (
    <li className={`usage-window${stale ? ' stale' : ''}`}>
      <div className="usage-window-head">
        <span className="usage-window-name">{windowLabel(window.window)}</span>
        <Pill tone={RATE_LIMIT_STATUS_TONES[window.status]}>
          {RATE_LIMIT_STATUS_LABELS[window.status]}
        </Pill>
      </div>
      {percent !== null && (
        <div
          className={`usage-bar st-${RATE_LIMIT_STATUS_TONES[window.status]}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-label={`${windowLabel(window.window)}: ${percent}% usado`}
        >
          <span style={{ width: `${percent}%` }} />
        </div>
      )}
      <p className="muted usage-window-meta">
        {percent !== null ? `${percent}% usado · ` : 'Sin porcentaje · '}
        {window.resetsAt !== null ? `se reinicia ${formatDate(window.resetsAt)} · ` : ''}
        visto {formatAgo(window.observedAt, now)}
      </p>
      {stale === 'reset' && (
        <p className="usage-stale">
          Esta ventana ya se reinició desde que se vio: el porcentaje de arriba es anterior.
        </p>
      )}
      {stale === 'old' && (
        <p className="usage-stale">Dato viejo: ninguna ejecución lo ha informado hace horas.</p>
      )}
    </li>
  );
}

function AccountCard({ account, now }: { account: EngineAccountUsage; now: number }) {
  return (
    <li className="card usage-card">
      <header>
        <EngineLogo engine={account.engine} />
        <div>
          <strong>{ENGINE_NAMES[account.engine]}</strong>
          <span className="muted"> · {accountLabel(account.profile)}</span>
        </div>
      </header>
      {account.windows.length === 0 ? (
        <p className="muted">
          Sin datos todavía: ninguna ejecución de esta cuenta ha informado su límite.
        </p>
      ) : (
        <ul className="usage-windows">
          {account.windows.map((window) => (
            <WindowRow key={window.window} window={window} now={now} />
          ))}
        </ul>
      )}
    </li>
  );
}

export function EngineUsageView({ data, now }: { data: EngineUsageListResponse; now: number }) {
  return data.accounts.length === 0 ? (
    <Empty title="Sin cuentas">Aún no hay cuentas conocidas.</Empty>
  ) : (
    <ul className="usage-grid">
      {data.accounts.map((account) => (
        <AccountCard
          key={`${account.profile ?? ''}/${account.engine}`}
          account={account}
          now={now}
        />
      ))}
    </ul>
  );
}

export function EngineUsagePage() {
  const usage = useQuery({
    queryKey: ['engine-usage'],
    queryFn: () => apiRequest('/api/engine-usage', { schema: engineUsageListResponseSchema }),
    refetchInterval: 30_000,
  });
  const now = useNow(true);
  return (
    <section className="stack">
      <div>
        <h1>Cuentas de IA</h1>
        <p className="muted">
          Estado de los límites de las suscripciones con las que corre la fábrica.
        </p>
      </div>
      <UsageSourceNotice />
      {usage.isPending && <Loading />}
      {usage.isError && <p className="notice error">{errorMessage(usage.error)}</p>}
      {usage.data && <EngineUsageView data={usage.data} now={now} />}
    </section>
  );
}
