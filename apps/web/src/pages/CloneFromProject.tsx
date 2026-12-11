import {
  CLONE_STATUS_LABELS,
  agentListResponseSchema,
  cloneProjectResponseSchema,
  flowListResponseSchema,
  skillListResponseSchema,
  type CloneIfExists,
  type CloneKind,
  type CloneProjectResponse,
  type UserProject,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState, type SyntheticEvent } from 'react';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import {
  CLONE_KIND_LABELS,
  CLONE_STATUS_BADGE,
  EMPTY_SELECTION,
  cloneRequest,
  cloneSources,
  cloneSummary,
  selectAll,
  selectionCount,
  selectionProblem,
  toggleSelected,
  type CloneSelection,
} from '../lib/clone.js';
import { Empty, Loading } from '../Loading.js';
import { projectScope, useProjectScope } from '../project.js';
import { usePanelAccess } from '../session.js';

/**
 * Traer al proyecto actual agentes, skills y flujos de otro proyecto de la persona. Lo usa el
 * admin del proyecto actual (el destino); del origen basta ser miembro.
 *
 * Lo que hay en el origen se lee con sus rutas de siempre, a través de su propio
 * `projectScope`: sus claves de caché llevan el proyecto de origen, no el actual.
 */
export function CloneFromProject() {
  const scope = useProjectScope();
  const { projects } = usePanelAccess();
  const sources = useMemo(() => cloneSources(projects, scope.id), [projects, scope.id]);
  const [sourceId, setSourceId] = useState('');
  const source = sources.find((project) => project.id === sourceId);

  if (sources.length === 0) {
    return (
      <div className="card stack">
        <h2>Traer de otro proyecto</h2>
        <Empty title="No tienes otro proyecto del que copiar">
          Para traer agentes, skills o flujos hace falta ser miembro, con cualquier rol, del
          proyecto que los tiene.
        </Empty>
      </div>
    );
  }

  return (
    <div className="card stack">
      <h2>Traer de otro proyecto</h2>
      <p className="muted">
        Copia a <span className="mono">{scope.name}</span> la versión vigente de agentes, skills y
        flujos de otro proyecto. Aquí nacen como versión 1, sin su historial. Lo que cada uno
        necesita se busca por nombre en este proyecto: un agente necesita sus skills y un flujo, sus
        agentes; elígelos también si aquí no existen.
      </p>
      <p className="notice with-icon" role="note">
        <Icon name="info" />
        <span>
          Nunca se copia un secreto: ni los tokens de Slack de un agente, ni los de sus servidores
          MCP, ni los de sus APIs externas. Al terminar verás qué falta configurar aquí.
        </span>
      </p>
      <label>
        Proyecto de origen
        <select
          value={sourceId}
          onChange={(event) => {
            setSourceId(event.target.value);
          }}
        >
          <option value="">Elige un proyecto…</option>
          {sources.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
              {project.active ? '' : ' (inactivo)'}
            </option>
          ))}
        </select>
      </label>
      {/* Con `key`, cambiar de origen empieza de cero: lo elegido son ids de ese proyecto. */}
      {source && <CloneForm key={source.id} source={source} />}
    </div>
  );
}

interface Choice {
  id: string;
  name: string;
  detail: string;
}

function CloneForm({ source }: { source: UserProject }) {
  const scope = useProjectScope();
  const client = useQueryClient();
  const from = useMemo(() => projectScope(source), [source]);
  const [selection, setSelection] = useState<CloneSelection>(EMPTY_SELECTION);
  const [ifExists, setIfExists] = useState<CloneIfExists>('skip');

  const skills = useQuery({
    queryKey: from.key('skills'),
    queryFn: () => apiRequest(from.api('/skills'), { schema: skillListResponseSchema }),
  });
  const agents = useQuery({
    queryKey: from.key('agents'),
    queryFn: () => apiRequest(from.api('/agents'), { schema: agentListResponseSchema }),
  });
  const flows = useQuery({
    queryKey: from.key('flows'),
    queryFn: () => apiRequest(from.api('/flows'), { schema: flowListResponseSchema }),
  });

  const run = useMutation({
    mutationFn: () =>
      apiRequest(scope.api('/clone'), {
        method: 'POST',
        body: cloneRequest(source.id, selection, ifExists),
        schema: cloneProjectResponseSchema,
      }),
    // Todo lo de este proyecto pudo cambiar: agentes, skills, flujos y su auditoría.
    onSuccess: () => client.invalidateQueries({ queryKey: scope.key() }),
  });

  const pending = skills.isPending || agents.isPending || flows.isPending;
  const failed = skills.error ?? agents.error ?? flows.error;
  if (pending) return <Loading label={`Leyendo ${source.name}…`} />;
  if (failed != null) {
    return (
      <p className="notice error" role="alert">
        {errorMessage(failed)}
      </p>
    );
  }

  const groups: { kind: CloneKind; title: string; choices: Choice[] }[] = [
    {
      kind: 'skill',
      title: 'Skills',
      choices: (skills.data?.skills ?? []).map((skill) => ({
        id: skill.id,
        name: skill.name,
        detail: skill.description,
      })),
    },
    {
      kind: 'agent',
      title: 'Agentes',
      choices: (agents.data?.agents ?? []).map((agent) => ({
        id: agent.id,
        name: agent.name,
        detail: [
          `${agent.skillCount} ${agent.skillCount === 1 ? 'skill' : 'skills'}`,
          agent.slackConfigured ? 'con Slack (no se copia)' : '',
          agent.flowName === null ? '' : `flujo ${agent.flowName} (no se asigna)`,
          agent.active ? '' : 'inactivo',
        ]
          .filter((part) => part !== '')
          .join(' · '),
      })),
    },
    {
      kind: 'flow',
      title: 'Flujos',
      choices: (flows.data?.flows ?? []).map((flow) => ({
        id: flow.id,
        name: flow.name,
        detail: flow.description,
      })),
    },
  ];
  const problem = selectionProblem(selection);

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    if (problem === null) run.mutate();
  }

  return (
    <form className="stack" onSubmit={submit} aria-label="Traer de otro proyecto">
      {groups.map((group) => (
        <fieldset key={group.kind}>
          <legend>
            {group.title} de {source.name}
          </legend>
          {group.choices.length === 0 ? (
            <p className="muted">Ninguno.</p>
          ) : (
            <>
              <button
                type="button"
                className="button quiet"
                onClick={() => {
                  setSelection((current) =>
                    selectAll(
                      current,
                      group.kind,
                      group.choices.map((choice) => choice.id),
                    ),
                  );
                }}
              >
                Marcar o desmarcar todos
              </button>
              <ul className="plain-list">
                {group.choices.map((choice) => (
                  <li key={choice.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={selection[group.kind].includes(choice.id)}
                        onChange={() => {
                          setSelection((current) => toggleSelected(current, group.kind, choice.id));
                        }}
                      />{' '}
                      <span className="mono">{choice.name}</span>
                      {choice.detail !== '' && <span className="muted"> · {choice.detail}</span>}
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </fieldset>
      ))}

      <fieldset>
        <legend>Si aquí ya existe algo con ese nombre</legend>
        <label>
          <input
            type="radio"
            name="clone-if-exists"
            checked={ifExists === 'skip'}
            onChange={() => {
              setIfExists('skip');
            }}
          />{' '}
          No tocarlo y avisarme
        </label>
        <label>
          <input
            type="radio"
            name="clone-if-exists"
            checked={ifExists === 'new-version'}
            onChange={() => {
              setIfExists('new-version');
            }}
          />{' '}
          Crear versión nueva con lo del origen{' '}
          <span className="muted">
            (la versión de aquí queda en el historial; un secreto que este proyecto ya configuró en
            ese agente se conserva solo si sigue yendo al mismo servidor o a la misma API)
          </span>
        </label>
      </fieldset>

      <div>
        <button
          type="submit"
          className="button primary"
          disabled={problem !== null || run.isPending}
        >
          {run.isPending ? 'Copiando…' : `Copiar ${selectionCount(selection)} a este proyecto`}
        </button>
        {problem !== null && <small className="muted"> {problem}</small>}
      </div>
      {run.isError && (
        <p className="notice error" role="alert">
          {errorMessage(run.error)}
        </p>
      )}
      {run.isSuccess && <CloneResult result={run.data} />}
    </form>
  );
}

/** Qué pasó con cada elemento y qué falta configurar. Todo se pinta como texto. */
export function CloneResult({ result }: { result: CloneProjectResponse }) {
  const withPending = result.items.filter((item) => item.pending.length > 0);
  return (
    <div className="stack" role="status" aria-label="Resultado del clonado">
      <h3>Resultado</h3>
      <p className="muted">
        {cloneSummary(result.items)
          .map((entry) => `${entry.count} ${CLONE_STATUS_LABELS[entry.status]}`)
          .join(' · ')}
      </p>
      <ul className="plain-list">
        {result.items.map((item) => (
          <li key={`${item.kind}:${item.name}`}>
            <span>
              {CLONE_KIND_LABELS[item.kind]} <span className="mono">{item.name}</span>
              {item.version !== null && <span className="muted"> · v{item.version}</span>}
              {item.message !== null && <span className="muted"> · {item.message}</span>}
            </span>
            <span className={`badge ${CLONE_STATUS_BADGE[item.status]}`}>
              {CLONE_STATUS_LABELS[item.status]}
            </span>
          </li>
        ))}
      </ul>
      {withPending.length > 0 && (
        <div className="notice warn block">
          <strong>Falta configurar en este proyecto</strong>
          {withPending.map((item) => (
            <div key={`${item.kind}:${item.name}`}>
              <p>
                {CLONE_KIND_LABELS[item.kind]} <span className="mono">{item.name}</span>
              </p>
              <ul>
                {item.pending.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
