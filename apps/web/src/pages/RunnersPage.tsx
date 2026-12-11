import {
  runnerListResponseSchema,
  runnerTokenResponseSchema,
  type RunnerSummary,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Loading } from '../Loading.js';
import { apiRequest, errorMessage } from '../api.js';
import { formatDate } from '../lib/files.js';
import { useIsSuperadmin } from '../session.js';

const RUNNERS_KEY = ['runners'] as const;

interface IssuedToken {
  runnerName: string;
  token: string;
}

export function RunnersPage() {
  // Los runners son globales: los da de alta y los cambia un superadmin.
  const canEdit = useIsSuperadmin();
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const list = useQuery({
    queryKey: RUNNERS_KEY,
    queryFn: () => apiRequest('/api/runners', { schema: runnerListResponseSchema }),
    refetchInterval: 5000, // el estado depende del último latido
  });

  return (
    <section className="stack">
      <div>
        <h1>Runners</h1>
        <p className="muted">
          Procesos que corren en un host, reclaman ejecuciones y manejan los sandboxes. Cada uno se
          identifica con un token.
        </p>
      </div>
      {canEdit && <CreateRunnerForm onIssued={setIssued} />}
      {issued && (
        <div className="notice" role="status" aria-label="Token del runner">
          <p>
            Token de <strong>{issued.runnerName}</strong>. Cópialo ahora: no se vuelve a mostrar.
          </p>
          <pre className="mono token">{issued.token}</pre>
          <p className="muted">
            Arranca el runner con <span className="mono">RUNNER_TOKEN</span> igual a este valor.
          </p>
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              setIssued(null);
            }}
          >
            Ya lo copié
          </button>
        </div>
      )}
      {list.isPending && <Loading label="Cargando runners…" />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data?.runners.length === 0 && (
        <p className="empty">
          No hay runners. Sin uno en línea, las ejecuciones se quedan en cola.
        </p>
      )}
      {list.data && list.data.runners.length > 0 && (
        <RunnersTable runners={list.data.runners} canEdit={canEdit} onIssued={setIssued} />
      )}
    </section>
  );
}

function CreateRunnerForm({ onIssued }: { onIssued: (issued: IssuedToken) => void }) {
  const client = useQueryClient();
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () =>
      apiRequest('/api/runners', {
        method: 'POST',
        body: { name },
        schema: runnerTokenResponseSchema,
      }),
    onSuccess: (result) => {
      setName('');
      onIssued({ runnerName: result.runner.name, token: result.token });
      return client.invalidateQueries({ queryKey: RUNNERS_KEY });
    },
  });

  return (
    <form
      className="card form-row"
      aria-label="Nuevo runner"
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate();
      }}
    >
      <h2>Nuevo runner</h2>
      <label>
        Nombre
        <input
          required
          className="mono"
          placeholder="mac-oficina"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </label>
      <button type="submit" className="button primary" disabled={create.isPending}>
        Crear y generar token
      </button>
      {create.isError && (
        <p className="notice error" role="alert">
          {errorMessage(create.error)}
        </p>
      )}
    </form>
  );
}

function statusOf(runner: RunnerSummary): { label: string; badge: string } {
  if (!runner.enabled) return { label: 'revocado', badge: 'off' };
  if (runner.online) return { label: 'en línea', badge: 'ok' };
  return { label: runner.lastHeartbeatAt ? 'sin conexión' : 'nunca conectó', badge: 'off' };
}

function RunnersTable(props: {
  runners: RunnerSummary[];
  canEdit: boolean;
  onIssued: (issued: IssuedToken) => void;
}) {
  const client = useQueryClient();
  const reload = () => client.invalidateQueries({ queryKey: RUNNERS_KEY });
  const setEnabled = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      apiRequest(`/api/runners/${id}`, { method: 'PATCH', body: { enabled } }),
    onSuccess: reload,
  });
  const regenerate = useMutation({
    mutationFn: (id: string) =>
      apiRequest(`/api/runners/${id}/token`, { method: 'POST', schema: runnerTokenResponseSchema }),
    onSuccess: (result) => {
      props.onIssued({ runnerName: result.runner.name, token: result.token });
      return reload();
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiRequest(`/api/runners/${id}`, { method: 'DELETE' }),
    onSuccess: reload,
  });
  const error = setEnabled.error ?? regenerate.error ?? remove.error;
  const busy = setEnabled.isPending || regenerate.isPending || remove.isPending;

  return (
    <>
      {error != null && (
        <p className="notice error" role="alert">
          {errorMessage(error)}
        </p>
      )}
      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Estado</th>
              <th>Último latido</th>
              <th>Driver</th>
              <th>En curso</th>
              {props.canEdit && <th aria-label="Acciones" />}
            </tr>
          </thead>
          <tbody>
            {props.runners.map((runner) => {
              const status = statusOf(runner);
              return (
                <tr key={runner.id} className={runner.enabled ? undefined : 'inactive'}>
                  <td className="mono">{runner.name}</td>
                  <td>
                    <span className={`badge ${status.badge}`}>{status.label}</span>
                  </td>
                  <td>{runner.lastHeartbeatAt ? formatDate(runner.lastHeartbeatAt) : '—'}</td>
                  <td>{runner.lastHeartbeatAt ? runner.driver : '—'}</td>
                  <td>
                    {runner.activeRuns} de {runner.capacity}
                    {runner.recordingCapacity > 0 && (
                      <span className="cell-sub">graba (simulador)</span>
                    )}
                  </td>
                  {props.canEdit && (
                    <td className="actions">
                      <button
                        type="button"
                        className="button quiet"
                        disabled={busy}
                        onClick={() => {
                          setEnabled.mutate({ id: runner.id, enabled: !runner.enabled });
                        }}
                      >
                        {runner.enabled ? 'Revocar' : 'Habilitar'}
                      </button>
                      <button
                        type="button"
                        className="button quiet"
                        disabled={busy}
                        onClick={() => {
                          if (
                            window.confirm(
                              `¿Generar un token nuevo para ${runner.name}? El actual deja de servir.`,
                            )
                          ) {
                            regenerate.mutate(runner.id);
                          }
                        }}
                      >
                        Token nuevo
                      </button>
                      <button
                        type="button"
                        className="button quiet"
                        disabled={busy}
                        onClick={() => {
                          if (window.confirm(`¿Borrar el runner ${runner.name}?`)) {
                            remove.mutate(runner.id);
                          }
                        }}
                      >
                        Borrar
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
