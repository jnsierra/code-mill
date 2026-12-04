import {
  MAX_CONCURRENT_RUNS_LIMIT,
  settingsResponseSchema,
  type PanelSettings,
  type UpdateSettingsRequest,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Loading } from '../Loading.js';
import { apiRequest, errorMessage } from '../api.js';
import { SaveStatus, saveResultOf, type SaveResult } from '../SaveStatus.js';

const SETTINGS_KEY = ['settings'] as const;

export function SettingsPage() {
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: SETTINGS_KEY,
    queryFn: () => apiRequest('/api/settings', { schema: settingsResponseSchema }),
  });
  // El formulario se vuelve a montar con los ajustes nuevos (lleva `key`): el resultado del
  // guardado vive aquí, para que el letrero no se pierda con él.
  const update = useMutation({
    mutationFn: (body: UpdateSettingsRequest) =>
      apiRequest('/api/settings', { method: 'PATCH', body, schema: settingsResponseSchema }),
    onSuccess: (result) => {
      client.setQueryData(SETTINGS_KEY, result);
      return client.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });
  const changed = update.variables;

  return (
    <section className="stack">
      <div>
        <h1>Ajustes</h1>
        <p className="muted">Valen para toda la fábrica. Cada cambio queda en la auditoría.</p>
      </div>
      {settings.isPending && <Loading label="Cargando ajustes…" />}
      {settings.isError && (
        <p className="notice error" role="alert">
          {errorMessage(settings.error)}
        </p>
      )}
      {settings.data && (
        <SettingsForm
          key={JSON.stringify(settings.data.settings)}
          settings={settings.data.settings}
          pending={update.isPending}
          onSave={update.mutate}
          pauseResult={
            changed?.paused === undefined
              ? null
              : saveResultOf(update, changed.paused ? 'Fábrica en pausa.' : 'Pausa quitada.')
          }
          concurrencyPending={update.isPending && changed?.maxConcurrentRuns !== undefined}
          concurrencyResult={
            changed?.maxConcurrentRuns === undefined
              ? null
              : saveResultOf(update, 'Concurrencia guardada.')
          }
        />
      )}
    </section>
  );
}

export function SettingsForm(props: {
  settings: PanelSettings;
  pending: boolean;
  onSave: (change: UpdateSettingsRequest) => void;
  pauseResult: SaveResult;
  concurrencyPending: boolean;
  concurrencyResult: SaveResult;
}) {
  const { settings } = props;
  const [max, setMax] = useState(settings.maxConcurrentRuns);

  return (
    <>
      <div className="card stack">
        <h2>Pausa general</h2>
        <p>
          {settings.paused ? (
            <span className="badge wait">en pausa</span>
          ) : (
            <span className="badge ok">funcionando</span>
          )}
        </p>
        <p className="muted">
          Con la pausa activa ningún runner toma ejecuciones nuevas: quedan en cola. Las que ya
          están en curso siguen hasta terminar.
        </p>
        <div className="toolbar">
          <button
            type="button"
            className={settings.paused ? 'button primary' : 'button danger'}
            disabled={props.pending}
            onClick={() => {
              props.onSave({ paused: !settings.paused });
            }}
          >
            {settings.paused ? 'Quitar la pausa' : 'Pausar la fábrica'}
          </button>
          <SaveStatus pending={false} result={props.pauseResult} />
        </div>
      </div>

      <form
        className="card stack"
        aria-label="Concurrencia"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSave({ maxConcurrentRuns: max });
        }}
      >
        <h2>Concurrencia máxima</h2>
        <label>
          Ejecuciones a la vez, entre todos los runners
          <input
            required
            type="number"
            min={1}
            max={MAX_CONCURRENT_RUNS_LIMIT}
            value={max}
            onChange={(event) => {
              setMax(Number(event.target.value));
            }}
          />
        </label>
        <p className="muted">
          Cada sandbox reserva memoria en el host del runner. Bajar este número no detiene las que
          ya están en curso.
        </p>
        <div className="toolbar">
          <button
            type="submit"
            className="button primary"
            disabled={props.pending || max === settings.maxConcurrentRuns}
          >
            Guardar
          </button>
          <SaveStatus pending={props.concurrencyPending} result={props.concurrencyResult} />
        </div>
      </form>
    </>
  );
}
