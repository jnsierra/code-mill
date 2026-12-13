import {
  secretListResponseSchema,
  secretResponseSchema,
  type CreateSecretRequest,
  type SecretSummary,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Loading } from '../Loading.js';
import { apiRequest, errorMessage } from '../api.js';
import { formatDate } from '../lib/files.js';
import { useProjectScope } from '../project.js';

export const SECRETS_KEY = ['secrets'] as const;

export function SecretsPage() {
  const scope = useProjectScope();
  const list = useQuery({
    queryKey: scope.key(...SECRETS_KEY),
    queryFn: () => apiRequest(scope.api('/secrets'), { schema: secretListResponseSchema }),
  });

  return (
    <section className="stack">
      <div>
        <h1>Secretos</h1>
        <p className="muted">
          Se guardan cifrados. Después de guardarlo, el valor no se vuelve a mostrar: solo sus
          últimos caracteres.
        </p>
      </div>
      <CreateSecretForm />
      {list.isPending && <Loading label="Cargando secretos…" />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data?.secrets.length === 0 && <p className="empty">Todavía no hay secretos.</p>}
      {list.data && list.data.secrets.length > 0 && <SecretsTable secrets={list.data.secrets} />}
    </section>
  );
}

function CreateSecretForm() {
  const scope = useProjectScope();
  const client = useQueryClient();
  const [form, setForm] = useState<CreateSecretRequest>({ name: '', value: '' });
  const create = useMutation({
    mutationFn: (body: CreateSecretRequest) =>
      apiRequest(scope.api('/secrets'), { method: 'POST', body, schema: secretResponseSchema }),
    onSuccess: () => {
      setForm({ name: '', value: '' });
      return client.invalidateQueries({ queryKey: scope.key(...SECRETS_KEY) });
    },
  });

  return (
    <form
      className="card form-row"
      aria-label="Nuevo secreto"
      onSubmit={(event) => {
        event.preventDefault();
        create.mutate(form);
      }}
    >
      <h2>Nuevo secreto</h2>
      <label>
        Nombre
        <input
          required
          className="mono"
          placeholder="SLACK_BOT_AGENTE_QUESTION"
          autoComplete="off"
          value={form.name}
          onChange={(event) => {
            setForm((current) => ({ ...current, name: event.target.value }));
          }}
        />
      </label>
      <label>
        Valor
        <input
          required
          type="password"
          autoComplete="new-password"
          value={form.value}
          onChange={(event) => {
            setForm((current) => ({ ...current, value: event.target.value }));
          }}
        />
      </label>
      <button type="submit" className="button primary" disabled={create.isPending}>
        {create.isPending ? 'Guardando…' : 'Guardar secreto'}
      </button>
      {create.isError && (
        <p className="notice error" role="alert">
          {errorMessage(create.error)}
        </p>
      )}
    </form>
  );
}

function SecretsTable({ secrets }: { secrets: SecretSummary[] }) {
  const scope = useProjectScope();
  const client = useQueryClient();
  const [rotating, setRotating] = useState<string | null>(null);
  // Al pulsar «cambiar valor» el foco pasa al campo que aparece: sigue a una acción de la persona.
  const rotatingInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (rotating !== null) rotatingInput.current?.focus();
  }, [rotating]);
  const [value, setValue] = useState('');
  const done = () => {
    setRotating(null);
    setValue('');
    return client.invalidateQueries({ queryKey: scope.key(...SECRETS_KEY) });
  };
  const rotate = useMutation({
    mutationFn: (id: string) =>
      apiRequest(scope.api(`/secrets/${id}/value`), {
        method: 'PUT',
        body: { value },
        schema: secretResponseSchema,
      }),
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiRequest(scope.api(`/secrets/${id}`), { method: 'DELETE' }),
    onSuccess: done,
  });
  const error = rotate.error ?? remove.error;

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
              <th>Valor</th>
              <th>Lo usan</th>
              <th>Actualizado</th>
              <th aria-label="Acciones" />
            </tr>
          </thead>
          <tbody>
            {secrets.map((secret) => (
              <tr key={secret.id}>
                <td className="mono">{secret.name}</td>
                <td className="mono">
                  {rotating === secret.id ? (
                    <input
                      ref={rotatingInput}
                      type="password"
                      autoComplete="new-password"
                      aria-label={`Valor nuevo de ${secret.name}`}
                      value={value}
                      onChange={(event) => {
                        setValue(event.target.value);
                      }}
                    />
                  ) : (
                    `••••••••${secret.hint}`
                  )}
                </td>
                <td>{secret.usedBy.map((agent) => agent.agentName).join(', ') || '—'}</td>
                <td>{formatDate(secret.updatedAt)}</td>
                <td className="actions">
                  {rotating === secret.id ? (
                    <>
                      <button
                        type="button"
                        className="button primary"
                        disabled={rotate.isPending || value.trim() === ''}
                        onClick={() => {
                          rotate.mutate(secret.id);
                        }}
                      >
                        Guardar
                      </button>
                      <button
                        type="button"
                        className="button quiet"
                        onClick={() => {
                          setRotating(null);
                          setValue('');
                        }}
                      >
                        Cancelar
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="button quiet"
                        onClick={() => {
                          setRotating(secret.id);
                          setValue('');
                        }}
                      >
                        Rotar
                      </button>
                      <button
                        type="button"
                        className="button quiet"
                        disabled={remove.isPending}
                        onClick={() => {
                          if (window.confirm(`¿Borrar el secreto ${secret.name}?`)) {
                            remove.mutate(secret.id);
                          }
                        }}
                      >
                        Borrar
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
