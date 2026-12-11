import { secretListResponseSchema, skillListResponseSchema } from '@code-mill/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { apiRequest, errorMessage } from './api.js';
import { Icon } from './icons.js';
import {
  apiDraftProblems,
  apiUsageExample,
  emptyApiDraft,
  parameterProblems,
  type ApiDraft,
  type ParameterDraft,
} from './lib/api-draft.js';
import { SECRETS_KEY } from './pages/SecretsPage.js';
import { useProjectScope } from './project.js';

/**
 * APIs externas de la versión: a qué host llama el agente, con qué secreto y qué skill la usa.
 * El panel nunca ve ni guarda el valor del secreto, solo su referencia.
 */
export function ExternalApisField(props: {
  /** La lista de secretos es solo de administradores: sin permiso no se pide. */
  canEdit: boolean;
  apis: ApiDraft[];
  /** Skills asignadas en el borrador: solo entre ellas se elige la que usa cada API. */
  assignedSkillIds: readonly string[];
  onChange: (apis: ApiDraft[]) => void;
}) {
  const scope = useProjectScope();
  const { apis, onChange } = props;
  const secrets = useQuery({
    queryKey: scope.key(...SECRETS_KEY),
    queryFn: () => apiRequest(scope.api('/secrets'), { schema: secretListResponseSchema }),
    enabled: props.canEdit,
  });
  const skills = useQuery({
    queryKey: scope.key('skills'),
    queryFn: () => apiRequest(scope.api('/skills'), { schema: skillListResponseSchema }),
  });
  const update = (index: number, patch: Partial<ApiDraft>) => {
    onChange(apis.map((api, i) => (i === index ? { ...api, ...patch } : api)));
  };
  const assigned = (skills.data?.skills ?? []).filter((skill) =>
    props.assignedSkillIds.includes(skill.id),
  );
  const problems = apiDraftProblems(apis, props.assignedSkillIds);

  return (
    <div className="stack">
      <div className="section-head">
        <h2>APIs externas</h2>
        <span className="muted">
          {apis.length === 0
            ? 'ninguna'
            : `${String(apis.length)} ${apis.length === 1 ? 'API' : 'APIs'}`}
        </span>
      </div>
      <div className="muted stack-tight">
        <p>
          Una API externa es un servicio al que el agente llama con un token (Figma, por ejemplo).
          Así funciona en cada ejecución:
        </p>
        <ol>
          <li>
            El token se queda en el host del runner. Dentro del sandbox, la{' '}
            <strong>variable</strong> solo tiene un marcador que cambia en cada ejecución.
          </li>
          <li>
            La <strong>skill</strong> llama al <strong>host</strong> poniendo esa variable en el{' '}
            <strong>encabezado</strong>.
          </li>
          <li>
            Al salir del sandbox hacia ese host, el marcador se cambia por el token real. Al
            terminar la ejecución, se borra.
          </li>
        </ol>
        <p>
          El host tiene que estar en la lista de red del proyecto. El agente no ve el token, pero
          puede usarlo contra ese host: usa uno de mínimo alcance.
        </p>
      </div>
      {secrets.isError && (
        <p className="notice error" role="alert">
          No se pudo leer la lista de secretos: {errorMessage(secrets.error)}
        </p>
      )}
      {apis.map((api, index) => {
        const skill = skills.data?.skills.find((item) => item.id === api.skillId);
        const secret = secrets.data?.secrets.find((item) => item.id === api.secretId);
        return (
          <fieldset key={index} className="card stack">
            <p className="api-summary">
              <span className="mono">{api.name.trim() || `API ${String(index + 1)}`}</span>
              <span className="muted"> usa el secreto </span>
              <span className="mono">
                {secret?.name ?? (api.secretId === '' ? '—' : `${api.secretId.slice(0, 8)}…`)}
              </span>
              <span className="muted"> y la usa la skill </span>
              {/* El enlace abre otra pestaña: aquí puede haber un borrador sin guardar. */}
              {skill ? (
                <Link
                  className="mono"
                  to={scope.to(`/skills/${skill.id}`)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {skill.name}
                </Link>
              ) : (
                <span className="mono">—</span>
              )}
            </p>
            <div className="grid-2">
              <label>
                Nombre
                <input
                  className="mono"
                  value={api.name}
                  placeholder="figma"
                  onChange={(event) => {
                    update(index, { name: event.target.value });
                  }}
                />
              </label>
              <label>
                Host (exacto, sin https://)
                <input
                  className="mono"
                  value={api.host}
                  placeholder="api.figma.com"
                  onChange={(event) => {
                    update(index, { host: event.target.value });
                  }}
                />
              </label>
              <label>
                Encabezado donde va el token
                <input
                  className="mono"
                  value={api.header}
                  placeholder="X-Figma-Token"
                  onChange={(event) => {
                    update(index, { header: event.target.value });
                  }}
                />
              </label>
              <label>
                Variable que ve el agente
                <input
                  className="mono"
                  value={api.env}
                  placeholder="FIGMA_TOKEN"
                  onChange={(event) => {
                    update(index, { env: event.target.value });
                  }}
                />
              </label>
              <label>
                Secreto con el token
                <select
                  value={api.secretId}
                  onChange={(event) => {
                    update(index, { secretId: event.target.value });
                  }}
                >
                  <option value="">Elige un secreto…</option>
                  {secrets.data?.secrets.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                  {/* Sin la lista (solo lectura), el elegido se muestra por su identificador. */}
                  {api.secretId !== '' && !secret && (
                    <option value={api.secretId}>{api.secretId.slice(0, 8)}…</option>
                  )}
                </select>
              </label>
              <label>
                Skill que la usa
                <select
                  value={api.skillId}
                  onChange={(event) => {
                    update(index, { skillId: event.target.value });
                  }}
                >
                  <option value="">Elige una skill del agente…</option>
                  {assigned.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                  {api.skillId !== '' && !assigned.some((item) => item.id === api.skillId) && (
                    <option value={api.skillId}>{skill?.name ?? '…'} (ya no asignada)</option>
                  )}
                </select>
              </label>
            </div>
            <div className="stack-tight">
              <span className="label-caps">Así la llama la skill</span>
              <pre className="diff" aria-label={`Ejemplo de uso de ${api.name || 'la API'}`}>
                {apiUsageExample(api)}
              </pre>
              <p className="muted">
                La skill elegida es la que explica cómo usar la API; no limita quién la usa: durante
                la ejecución, todo el agente puede llamar a ese host con la variable. Si el servicio
                pide un prefijo (como <span className="mono">Bearer</span>), lo escribe la skill
                delante de la variable.
              </p>
            </div>
            <div>
              <button
                type="button"
                className="button danger small"
                onClick={() => {
                  onChange(apis.filter((_, i) => i !== index));
                }}
              >
                Quitar API
              </button>
            </div>
          </fieldset>
        );
      })}
      {problems.length > 0 && (
        <ul className="notice warn" role="status">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {apis.length > 0 && assigned.length === 0 && skills.data && (
        <p className="notice info" role="status">
          El agente no tiene skills asignadas: asigna en Configuración la que usa la API.
        </p>
      )}
      <div>
        <button
          type="button"
          className="button"
          onClick={() => {
            onChange([...apis, emptyApiDraft()]);
          }}
        >
          <Icon name="plus" size={14} />
          Agregar API externa
        </button>
      </div>
    </div>
  );
}

/** Parámetros no secretos de la versión: van al prompt y las skills los citan por nombre. */
export function ParametersField(props: {
  parameters: ParameterDraft[];
  onChange: (parameters: ParameterDraft[]) => void;
}) {
  const { parameters, onChange } = props;
  const update = (index: number, patch: Partial<ParameterDraft>) => {
    onChange(parameters.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };
  const problems = parameterProblems(parameters);

  return (
    <div className="stack-tight">
      <div className="section-head">
        <h2>Parámetros</h2>
        <span className="muted">
          {parameters.length === 0 ? 'ninguno' : String(parameters.length)}
        </span>
      </div>
      <p className="muted">
        Valores fijos y sin secreto (el sitio de Jira, por ejemplo). Van al prompt después del rol,
        y el rol y las skills los citan por nombre en vez de llevar el valor escrito. Un token no va
        aquí: va en un secreto.
      </p>
      {parameters.map((parameter, index) => (
        <div key={index} className="inline-form">
          <label>
            Nombre
            <input
              className="mono"
              value={parameter.name}
              placeholder="sitio_jira"
              onChange={(event) => {
                update(index, { name: event.target.value });
              }}
            />
          </label>
          <label>
            Valor
            <input
              className="mono"
              value={parameter.value}
              placeholder="miempresa.atlassian.net"
              onChange={(event) => {
                update(index, { value: event.target.value });
              }}
            />
          </label>
          <button
            type="button"
            className="button small"
            onClick={() => {
              onChange(parameters.filter((_, i) => i !== index));
            }}
          >
            Quitar
          </button>
        </div>
      ))}
      {problems.length > 0 && (
        <ul className="notice warn" role="status">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div>
        <button
          type="button"
          className="button small"
          onClick={() => {
            onChange([...parameters, { name: '', value: '' }]);
          }}
        >
          <Icon name="plus" size={14} />
          Agregar parámetro
        </button>
      </div>
    </div>
  );
}
