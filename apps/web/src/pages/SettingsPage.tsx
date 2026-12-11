import {
  MAX_CONCURRENT_RUNS_LIMIT,
  SLACK_PROGRESS_SECONDS_LIMITS,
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
      // El tablero de cada proyecto muestra la pausa: se refrescan todos los que estén en caché.
      return client.invalidateQueries({
        predicate: (query) => query.queryKey[0] === 'p' && query.queryKey[2] === 'dashboard',
      });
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
          progressPending={update.isPending && changed?.slackProgressSeconds !== undefined}
          progressResult={
            changed?.slackProgressSeconds === undefined
              ? null
              : saveResultOf(update, 'Informe de avance guardado.')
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
  progressPending: boolean;
  progressResult: SaveResult;
}) {
  const { settings } = props;
  const [max, setMax] = useState(settings.maxConcurrentRuns);
  // El ajuste va en segundos; el formulario, en minutos, que es como se piensa.
  const [minutes, setMinutes] = useState(Math.round(settings.slackProgressSeconds / 60));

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

      <form
        className="card stack"
        aria-label="Informe de avance en Slack"
        onSubmit={(event) => {
          event.preventDefault();
          props.onSave({ slackProgressSeconds: minutes * 60 });
        }}
      >
        <h2>Informe de avance en Slack</h2>
        <label>
          Minutos entre informes (0 para no informar)
          <input
            required
            type="number"
            min={0}
            max={SLACK_PROGRESS_SECONDS_LIMITS.max / 60}
            value={minutes}
            onChange={(event) => {
              setMinutes(Number(event.target.value));
            }}
          />
        </label>
        <p className="muted">
          Mientras un flujo lanzado desde Slack tiene un paso en marcha, su hilo recibe cada tanto
          un mensaje con el paso que corre, el tiempo, el costo y lo último que hizo el agente.
          Mientras espera la respuesta de una persona no informa.
        </p>
        <div className="toolbar">
          <button
            type="submit"
            className="button primary"
            disabled={props.pending || minutes * 60 === settings.slackProgressSeconds}
          >
            Guardar
          </button>
          <SaveStatus pending={props.progressPending} result={props.progressResult} />
        </div>
      </form>
    </>
  );
}
