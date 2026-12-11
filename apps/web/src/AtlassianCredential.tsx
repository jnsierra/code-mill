import { secretResponseSchema, type SecretSummary } from '@code-mill/core';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type KeyboardEvent } from 'react';
import { apiRequest, errorMessage } from './api.js';
import { atlassianBasicValue, atlassianCredentialProblem } from './lib/mcp-draft.js';
import { SECRETS_KEY } from './pages/SecretsPage.js';
import { useProjectScope } from './project.js';

/**
 * Crea (o reemplaza) el secreto de un servidor Atlassian a partir del correo y el API token tal
 * como los da Atlassian, para no codificar nada a mano. Usa las rutas de secretos de siempre: el
 * valor se guarda cifrado y no se vuelve a mostrar. En «Nuevo agente» está dentro del formulario
 * del agente, así que no es un `<form>` y Enter no debe guardar el agente.
 */
export function AtlassianCredential(props: {
  secrets: readonly SecretSummary[];
  /** Secreto que ya tiene el encabezado, para proponer reemplazar su valor. */
  selectedId: string;
  onSaved: (secretId: string) => void;
}) {
  const scope = useProjectScope();
  const client = useQueryClient();
  const selected = props.secrets.find((secret) => secret.id === props.selectedId);
  const [name, setName] = useState<string>();
  const [email, setEmail] = useState('');
  const [token, setToken] = useState('');
  const secretName = (name ?? selected?.name ?? 'jira-mcp-token').trim();
  const existing = props.secrets.find((secret) => secret.name === secretName);
  const problem = atlassianCredentialProblem(email, token);

  const save = useMutation({
    mutationFn: () => {
      const value = atlassianBasicValue(email, token);
      return existing
        ? apiRequest(scope.api(`/secrets/${existing.id}/value`), {
            method: 'PUT',
            body: { value },
            schema: secretResponseSchema,
          })
        : apiRequest(scope.api('/secrets'), {
            method: 'POST',
            body: { name: secretName, value },
            schema: secretResponseSchema,
          });
    },
    onSuccess: async ({ secret }) => {
      // El token no se queda en memoria más de lo necesario.
      setToken('');
      await client.invalidateQueries({ queryKey: scope.key(...SECRETS_KEY) });
      props.onSaved(secret.id);
    },
  });

  const submit = () => {
    if (problem === null && secretName !== '' && !save.isPending) save.mutate();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    submit();
  };

  return (
    <details className="stack-tight">
      <summary>Crear o actualizar el secreto con tu correo y tu API token</summary>
      <div className="grid-2">
        <label>
          Correo de Atlassian
          <input
            type="email"
            autoComplete="off"
            value={email}
            onKeyDown={onKeyDown}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        </label>
        <label>
          API token (tal como lo copiaste)
          <input
            type="password"
            autoComplete="new-password"
            value={token}
            onKeyDown={onKeyDown}
            onChange={(event) => {
              setToken(event.target.value);
            }}
          />
        </label>
        <label>
          Nombre del secreto
          <input
            className="mono"
            autoComplete="off"
            value={name ?? selected?.name ?? 'jira-mcp-token'}
            onKeyDown={onKeyDown}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
      </div>
      {existing && (
        <p className="notice warn" role="status">
          El secreto <span className="mono">{existing.name}</span> ya existe: se reemplazará su
          valor
          {existing.usedBy.length > 0 &&
            ` y lo notarán los agentes que lo usan (${existing.usedBy.map((use) => use.agentName).join(', ')})`}
          .
        </p>
      )}
      <div>
        <button
          type="button"
          className="button small"
          disabled={problem !== null || secretName === '' || save.isPending}
          onClick={submit}
        >
          {save.isPending ? 'Guardando…' : existing ? 'Reemplazar valor' : 'Crear secreto'}
        </button>
        {problem !== null && <span className="muted"> {problem}</span>}
      </div>
      {save.isError && (
        <p className="notice error" role="alert">
          {errorMessage(save.error)}
        </p>
      )}
      {save.isSuccess && (
        <p className="notice info" role="status">
          Secreto guardado y elegido en el encabezado. Pulsa «Probar conexión».
        </p>
      )}
    </details>
  );
}
