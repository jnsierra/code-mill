import {
  agentSlackResponseSchema,
  buildSlackManifest,
  type SlackConnection,
} from '@code-mill/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';

const STATE_LABELS: Record<SlackConnection['state'], { label: string; badge: string }> = {
  not_configured: { label: 'sin tokens', badge: 'off' },
  inactive: { label: 'agente inactivo', badge: 'off' },
  connecting: { label: 'conectando…', badge: 'wait' },
  connected: { label: 'conectado', badge: 'ok' },
  reconnecting: { label: 'reconectando…', badge: 'wait' },
  error: { label: 'error', badge: 'bad' },
};

function useSlackStatus(agentId: string) {
  return useQuery({
    queryKey: ['agents', agentId, 'slack'],
    queryFn: () => apiRequest(`/api/agents/${agentId}/slack`, { schema: agentSlackResponseSchema }),
    refetchInterval: 4000,
  });
}

/** Resumen de la conexión para la cabecera del agente. */
export function SlackPill({ agentId }: { agentId: string }) {
  const slack = useSlackStatus(agentId).data?.slack;
  if (!slack) return null;
  const view = STATE_LABELS[slack.state];
  return (
    <span className={`badge ${view.badge}`}>
      <Icon name="slack" size={12} strokeWidth={2.4} />
      Slack {view.label}
    </span>
  );
}

/** Estado de la conexión del agente con Slack; se refresca solo. */
export function SlackStatus({ agentId }: { agentId: string }) {
  const status = useSlackStatus(agentId);
  if (status.isError) {
    return (
      <p className="notice error" role="alert">
        {errorMessage(status.error)}
      </p>
    );
  }
  const slack = status.data?.slack;
  if (!slack) return <p className="muted">Consultando la conexión con Slack…</p>;
  const view = STATE_LABELS[slack.state];
  return (
    <div className="stack" aria-label="Conexión con Slack">
      <p>
        Slack: <span className={`badge ${view.badge}`}>{view.label}</span>
        {slack.state === 'connected' && slack.team !== null && (
          <span className="muted">
            {' '}
            como <span className="mono">@{slack.botName ?? slack.botUserId}</span> en {slack.team}
          </span>
        )}
      </p>
      {slack.error !== null && (
        <p className="notice error" role="status">
          {slack.error}
        </p>
      )}
    </div>
  );
}

/** Pasos para crear la app de Slack de un agente y conectarla. */
export function SlackAssistant({ agentName }: { agentName: string }) {
  const manifest = JSON.stringify(buildSlackManifest(agentName), null, 2);
  const [copied, setCopied] = useState(false);
  return (
    <details className="card stack" open>
      <summary>
        <strong>Asistente: conectar este agente con Slack</strong>
      </summary>
      <ol className="steps">
        <li>
          Abre <span className="mono">api.slack.com/apps</span> → <em>Create New App</em> →{' '}
          <em>Paste a manifest</em> (antes <em>From a manifest</em>), elige el espacio de trabajo y
          pega este manifiesto en la pestaña JSON. Si la app ya existe, pégalo en su página{' '}
          <em>App Manifest</em> y reinstálala cuando Slack lo pida:
          <pre className="event-text mono">{manifest}</pre>
          <button
            type="button"
            className="button"
            onClick={() => {
              void navigator.clipboard.writeText(manifest).then(() => {
                // El aviso dura un momento y el botón vuelve a servir para copiar otra vez.
                setCopied(true);
                window.setTimeout(() => {
                  setCopied(false);
                }, 2000);
              });
            }}
          >
            {copied ? 'Copiado ✓' : 'Copiar manifiesto'}
          </button>
        </li>
        <li>
          En <em>Basic Information → App-Level Tokens</em> genera un token con el permiso{' '}
          <span className="mono">connections:write</span>. Empieza por{' '}
          <span className="mono">xapp-</span>.
        </li>
        <li>
          En <em>Install App</em> instala la app en el espacio y copia el{' '}
          <em>Bot User OAuth Token</em>. Empieza por <span className="mono">xoxb-</span>.
        </li>
        <li>
          Guarda los dos tokens en <Link to="/secretos">Secretos</Link> (por ejemplo{' '}
          <span className="mono">{agentName}-bot</span> y{' '}
          <span className="mono">{agentName}-app</span>) y elígelos arriba, en los ajustes de este
          agente. La conexión se abre sola en unos segundos.
        </li>
        <li>
          En Slack, invita al bot al canal (<span className="mono">/invite @{agentName}</span>). En{' '}
          <Link to="/proyectos">Proyectos</Link>, asocia ese canal a un proyecto y agrega a las
          personas que pueden pedirle trabajo.
        </li>
        <li>
          Prueba: <span className="mono">@{agentName} ¿qué hace este repo?</span> en el canal.
        </li>
      </ol>
      <p className="muted">
        Si la app ya existía con menos permisos, agrégale los del manifiesto y reinstálala: sin{' '}
        <span className="mono">reactions:write</span> el agente responde igual, pero no reacciona al
        mensaje.
      </p>
    </details>
  );
}
