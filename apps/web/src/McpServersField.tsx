import {
  mcpCheckResponseSchema,
  secretListResponseSchema,
  type Engine,
  type McpKind,
} from '@code-mill/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { apiRequest, errorMessage } from './api.js';
import { AtlassianCredential } from './AtlassianCredential.js';
import { Icon } from './icons.js';
import {
  addBlockedTool,
  applyKind,
  canCheckMcp,
  draftProblems,
  emptyHeaderDraft,
  emptyMcpDraft,
  mcpCheckRequest,
  type McpDraft,
  type McpHeaderDraft,
  withBasicSecret,
} from './lib/mcp-draft.js';
import { SECRETS_KEY } from './pages/SecretsPage.js';
import { useProjectScope } from './project.js';

/**
 * Servidores MCP remotos de la versión. Cada encabezado lleva un secreto elegido de la lista:
 * el panel nunca ve ni guarda el valor, solo su referencia. Solo con Claude.
 */
export function McpServersField(props: {
  engine: Engine;
  /** La lista de secretos es solo de administradores: sin permiso no se pide. */
  canEdit: boolean;
  servers: McpDraft[];
  onChange: (servers: McpDraft[]) => void;
}) {
  const scope = useProjectScope();
  const { servers, onChange } = props;
  const secrets = useQuery({
    queryKey: scope.key(...SECRETS_KEY),
    queryFn: () => apiRequest(scope.api('/secrets'), { schema: secretListResponseSchema }),
    enabled: props.canEdit,
  });
  const update = (index: number, patch: Partial<McpDraft>) => {
    onChange(servers.map((server, i) => (i === index ? { ...server, ...patch } : server)));
  };
  const updateHeader = (index: number, headerIndex: number, patch: Partial<McpHeaderDraft>) => {
    const server = servers[index];
    if (!server) return;
    update(index, {
      headers: server.headers.map((header, i) =>
        i === headerIndex ? { ...header, ...patch } : header,
      ),
    });
  };
  const problems = draftProblems(servers);

  return (
    <div className="stack">
      <div className="section-head">
        <h2>Servidores MCP</h2>
        <span className="muted">
          {servers.length === 0
            ? 'ninguno'
            : `${servers.length} ${servers.length === 1 ? 'servidor' : 'servidores'}`}
        </span>
      </div>
      <p className="muted">
        Servidores remotos (https) que el motor podrá usar dentro del sandbox. El host de cada uno
        tiene que estar en la lista de red del proyecto donde corra el agente. Un token que pongas
        aquí queda al alcance del motor durante la ejecución: usa uno de mínimo alcance y bloquea
        las herramientas que no deba usar.
      </p>
      {props.engine === 'codex' && (
        <p className="notice warn" role="status">
          Los servidores MCP solo funcionan con Claude en esta versión: con Codex no se puede
          guardar la versión.
        </p>
      )}
      {secrets.isError && (
        <p className="notice error" role="alert">
          No se pudo leer la lista de secretos: {errorMessage(secrets.error)}
        </p>
      )}
      {servers.map((server, index) => (
        <fieldset key={index} className="card stack">
          <div className="grid-2">
            <label>
              Tipo de servidor
              <select
                value={server.kind}
                onChange={(event) => {
                  const kind: McpKind =
                    event.target.value === 'atlassian' ? 'atlassian' : 'generic';
                  onChange(servers.map((item, i) => (i === index ? applyKind(item, kind) : item)));
                }}
              >
                <option value="generic">Otro (sin validaciones)</option>
                <option value="atlassian">Atlassian (Jira)</option>
              </select>
            </label>
            <label>
              Nombre
              <input
                className="mono"
                value={server.name}
                placeholder="figma"
                onChange={(event) => {
                  update(index, { name: event.target.value });
                }}
              />
            </label>
            <label>
              Transporte
              <select
                value={server.type}
                onChange={(event) => {
                  update(index, { type: event.target.value === 'sse' ? 'sse' : 'http' });
                }}
              >
                <option value="http">http</option>
                <option value="sse">sse</option>
              </select>
            </label>
          </div>
          <label>
            URL
            <input
              className="mono"
              value={server.url}
              placeholder="https://mcp.example.com/mcp"
              onChange={(event) => {
                update(index, { url: event.target.value });
              }}
            />
          </label>
          <div className="stack-tight">
            <span className="label-caps">Encabezados con secreto</span>
            {server.headers.map((header, headerIndex) => (
              <div key={headerIndex} className="grid-2">
                <label>
                  Encabezado
                  <input
                    className="mono"
                    value={header.name}
                    onChange={(event) => {
                      updateHeader(index, headerIndex, { name: event.target.value });
                    }}
                  />
                </label>
                <label>
                  Prefijo
                  <input
                    className="mono"
                    value={header.prefix}
                    placeholder="Bearer "
                    onChange={(event) => {
                      updateHeader(index, headerIndex, { prefix: event.target.value });
                    }}
                  />
                </label>
                <label>
                  Secreto
                  <select
                    value={header.secretId}
                    onChange={(event) => {
                      updateHeader(index, headerIndex, { secretId: event.target.value });
                    }}
                  >
                    <option value="">Elige un secreto…</option>
                    {secrets.data?.secrets.map((secret) => (
                      <option key={secret.id} value={secret.id}>
                        {secret.name}
                      </option>
                    ))}
                    {/* Sin la lista (solo lectura), el elegido se muestra por su identificador. */}
                    {header.secretId !== '' &&
                      !secrets.data?.secrets.some((secret) => secret.id === header.secretId) && (
                        <option value={header.secretId}>{header.secretId.slice(0, 8)}…</option>
                      )}
                  </select>
                </label>
                <div>
                  <button
                    type="button"
                    className="button small"
                    onClick={() => {
                      update(index, {
                        headers: server.headers.filter((_, i) => i !== headerIndex),
                      });
                    }}
                  >
                    Quitar encabezado
                  </button>
                </div>
              </div>
            ))}
            <div>
              <button
                type="button"
                className="button small"
                onClick={() => {
                  update(index, { headers: [...server.headers, emptyHeaderDraft()] });
                }}
              >
                <Icon name="plus" size={14} />
                Agregar encabezado
              </button>
            </div>
          </div>
          {server.kind === 'atlassian' && (
            <p className="muted">
              Atlassian: la URL debe ser <span className="mono">mcp.atlassian.com</span> y el
              encabezado <span className="mono">Authorization</span> lleva el prefijo{' '}
              <span className="mono">Basic </span> (tu API token personal: usa el formulario de
              abajo, que arma el secreto) o <span className="mono">Bearer </span> (clave de una
              cuenta de servicio). Un admin de tu organización debe tener habilitada la
              autenticación por API token para el servidor MCP.
            </p>
          )}
          {server.kind === 'atlassian' && props.canEdit && secrets.data && (
            <AtlassianCredential
              secrets={secrets.data.secrets}
              selectedId={
                server.headers.find((h) => h.name.trim().toLowerCase() === 'authorization')
                  ?.secretId ?? ''
              }
              onSaved={(secretId) => {
                onChange(
                  servers.map((item, i) => (i === index ? withBasicSecret(item, secretId) : item)),
                );
              }}
            />
          )}
          {server.kind === 'atlassian' && props.canEdit && (
            <McpCheck
              // Reemplazar el valor de un secreto no cambia la petición: su fecha también descarta
              // el resultado anterior.
              key={JSON.stringify([
                mcpCheckRequest(server),
                server.headers.map(
                  (h) => secrets.data?.secrets.find((x) => x.id === h.secretId)?.updatedAt,
                ),
              ])}
              draft={server}
              onBlock={(tool) => {
                onChange(
                  servers.map((item, i) => (i === index ? addBlockedTool(item, tool) : item)),
                );
              }}
            />
          )}
          <label>
            Herramientas bloqueadas de este servidor (nombres separados por comas)
            <input
              className="mono"
              value={server.blockedText}
              placeholder="por ejemplo: delete-file, send-message"
              onChange={(event) => {
                update(index, { blockedText: event.target.value });
              }}
            />
          </label>
          <div>
            <button
              type="button"
              className="button danger small"
              onClick={() => {
                onChange(servers.filter((_, i) => i !== index));
              }}
            >
              Quitar servidor
            </button>
          </div>
        </fieldset>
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
          className="button"
          onClick={() => {
            onChange([...servers, emptyMcpDraft()]);
          }}
        >
          <Icon name="plus" size={14} />
          Agregar servidor MCP
        </button>
      </div>
    </div>
  );
}

/**
 * Prueba de conexión de un servidor Atlassian con lo que hay en el formulario (aunque no esté
 * guardado). El servidor lee el secreto; el panel nunca ve su valor. Lleva `key` con la petición,
 * así que cualquier cambio en la URL o los encabezados descarta el resultado anterior.
 */
function McpCheck(props: { draft: McpDraft; onBlock: (tool: string) => void }) {
  const scope = useProjectScope();
  const { draft, onBlock } = props;
  const check = useMutation({
    mutationFn: () =>
      apiRequest(scope.api('/mcp/check'), {
        method: 'POST',
        body: mcpCheckRequest(draft),
        schema: mcpCheckResponseSchema,
      }),
  });
  const blocked = new Set(
    draft.blockedText
      .split(/[\s,]+/)
      .map((name) => name.trim())
      .filter((name) => name !== ''),
  );

  return (
    <div className="stack-tight">
      <div>
        <button
          type="button"
          className="button small"
          disabled={!canCheckMcp(draft) || check.isPending}
          onClick={() => {
            check.mutate();
          }}
        >
          {check.isPending ? 'Probando…' : 'Probar conexión'}
        </button>
        {!canCheckMcp(draft) && (
          <span className="muted"> Completa el servidor (sin avisos) para poder probarlo.</span>
        )}
      </div>
      {check.isError && (
        <p className="notice error" role="alert">
          {errorMessage(check.error)}
        </p>
      )}
      {check.data && (
        <div
          className={check.data.ok ? 'notice info' : 'notice error'}
          role={check.data.ok ? 'status' : 'alert'}
        >
          <p>{check.data.message}</p>
          {check.data.ok && (
            <>
              <p>
                Servidor: <span className="mono">{check.data.serverName ?? 'sin nombre'}</span> ·{' '}
                {check.data.tools.length}{' '}
                {check.data.tools.length === 1 ? 'herramienta' : 'herramientas'}. Pulsa una para
                bloquearla:
              </p>
              <p>
                {check.data.tools.map((tool) => (
                  <button
                    key={tool}
                    type="button"
                    className="button small mono"
                    disabled={blocked.has(tool)}
                    onClick={() => {
                      onBlock(tool);
                    }}
                  >
                    {tool}
                  </button>
                ))}
              </p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
