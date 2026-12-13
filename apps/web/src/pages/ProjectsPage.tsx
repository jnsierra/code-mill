import {
  DEFAULT_GIT_AUTHOR,
  ENGINES,
  projectDetailResponseSchema,
  projectListResponseSchema,
  type CreateProjectRequest,
  type Engine,
  type Project,
  type ProjectDetailResponse,
  type UpdateProjectRequest,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { z } from 'zod';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import { legacyRedirect, projectSectionPath } from '../lib/project-routes.js';
import { EMPTY_DEFAULT_REPO, toRepoRequest, type RepoFormValues } from '../lib/repo-draft.js';
import { Empty, Loading } from '../Loading.js';
import { refreshSession, useIsSuperadmin, usePanelAccess } from '../session.js';
import { Message } from './Message.js';
import { RepoFields } from './ProjectRepos.js';

/** La lista global de proyectos. La ficha de cada uno vive en sus ajustes (`ProjectSettingsPage`). */
export const PROJECTS_KEY = ['projects'] as const;
const createdSchema = z.object({ project: z.object({ id: z.string() }) });

/**
 * Aviso de la regla 12. Va en la lista y en el alta: quien registra un repo debe saber que su
 * contenido se ejecuta, no solo se lee.
 */
function TrustNotice() {
  return (
    <p className="notice warn with-icon block" role="note">
      <Icon name="alert" />
      <span>
        Registrar un proyecto es confiar en su contenido.{' '}
        <span className="muted">
          Los agentes, skills, hooks y scripts que traiga el repo se ejecutan con permisos omitidos
          dentro del sandbox, con la red que aquí se permita. Registra solo repos cuyo contenido
          controlas.
        </span>
      </span>
    </p>
  );
}

export function ProjectsPage() {
  return (
    <Routes>
      <Route index element={<ProjectList />} />
      <Route path="nuevo" element={<NewProject />} />
      <Route path=":id" element={<ProjectDetailRedirect />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

/** La ficha de un proyecto era de esta pantalla: ahora son los ajustes de ese proyecto. */
function ProjectDetailRedirect() {
  const location = useLocation();
  const access = usePanelAccess();
  const target = legacyRedirect(location, access.project, access.isSuperadmin);
  if (target === null) return <Message title="Página no encontrada">No existe.</Message>;
  return <Navigate to={target} replace />;
}

function ProjectList() {
  // Crear, editar y desactivar proyectos es de un superadmin, que es quien ve esta pantalla.
  const canEdit = useIsSuperadmin();
  const list = useQuery({
    queryKey: PROJECTS_KEY,
    queryFn: () => apiRequest('/api/projects', { schema: projectListResponseSchema }),
  });

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Proyectos</h1>
          <p className="muted">
            Todos los proyectos de la fábrica. Cada uno tiene sus repos, agentes, flujos, skills y
            secretos; sus datos, sus canales y sus usuarios de Slack se cambian en sus ajustes.
          </p>
        </div>
        {canEdit && (
          <Link className="button primary" to="nuevo">
            Nuevo proyecto
          </Link>
        )}
      </div>
      <TrustNotice />
      {list.isPending && <Loading label="Cargando proyectos…" />}
      {list.isError && (
        <p className="notice error" role="alert">
          {errorMessage(list.error)}
        </p>
      )}
      {list.data?.projects.length === 0 && (
        <Empty title="Todavía no hay proyectos">
          {canEdit ? 'Crea el primero con «Nuevo proyecto».' : 'Los crea un superadmin.'}
        </Empty>
      )}
      {list.data && list.data.projects.length > 0 && (
        <div className="card table-card">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Repo principal</th>
                <th>Branch base</th>
                <th>Motor</th>
                <th>Canales</th>
                <th>Usuarios</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {list.data.projects.map((project) => (
                <tr key={project.id} className={project.active ? undefined : 'inactive'}>
                  <td>
                    <Link
                      to={projectSectionPath(project.id, 'ajustes')}
                      title={`Ajustes de ${project.name}`}
                    >
                      {project.name}
                    </Link>
                  </td>
                  <td className="mono">
                    {project.defaultRepo?.repoUrl ?? '—'}
                    {project.repoCount > 1 && (
                      <span className="muted">{` · y ${String(project.repoCount - 1)} más`}</span>
                    )}
                  </td>
                  <td className="mono">{project.defaultRepo?.defaultBranch ?? '—'}</td>
                  <td>{project.defaultEngine}</td>
                  <td>{project.slackChannelCount}</td>
                  <td>{project.slackUserCount}</td>
                  <td>
                    <span className={`badge ${project.active ? 'ok' : 'off'}`}>
                      {project.active ? 'activo' : 'inactivo'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export interface ProjectFormValues {
  name: string;
  defaultEngine: Engine;
  hosts: string;
  gitAuthorName: string;
  gitAuthorEmail: string;
  /** Vacío: sin perfil de IA, el login global del host del runner. */
  engineProfile: string;
}

const EMPTY: ProjectFormValues = {
  name: '',
  defaultEngine: 'claude',
  hosts: '',
  gitAuthorName: DEFAULT_GIT_AUTHOR.name,
  gitAuthorEmail: DEFAULT_GIT_AUTHOR.email,
  engineProfile: '',
};

/** Los datos del proyecto en sí, sin sus repos: lo que guarda `PATCH /api/projects/:id`. */
export function toProjectUpdate(values: ProjectFormValues): UpdateProjectRequest {
  return {
    name: values.name,
    defaultEngine: values.defaultEngine,
    allowedNetworkHosts: values.hosts
      .split(/[\n,]/)
      .map((host) => host.trim())
      .filter((host) => host !== ''),
    gitAuthorName: values.gitAuthorName,
    gitAuthorEmail: values.gitAuthorEmail,
    engineProfile: values.engineProfile.trim() === '' ? null : values.engineProfile.trim(),
  };
}

/** Un proyecto nuevo: sus datos y los de su repo principal. */
export function toProjectRequest(
  values: ProjectFormValues,
  repo: RepoFormValues,
): CreateProjectRequest {
  // El repo principal es siempre de trabajo: el alta de un proyecto no envía el tipo.
  const request = toRepoRequest(repo);
  return {
    ...toProjectUpdate(values),
    name: values.name,
    repoName: request.name,
    repoUrl: request.repoUrl,
    defaultBranch: request.defaultBranch,
    forbiddenBranches: request.forbiddenBranches,
    protectedPaths: request.protectedPaths,
    forbiddenCommitPrefixes: request.forbiddenCommitPrefixes,
    gitAccount: request.gitAccount,
  };
}

/** Lo que muestra el formulario para un proyecto que ya existe. */
export function projectFormValues(project: Project): ProjectFormValues {
  return {
    name: project.name,
    defaultEngine: project.defaultEngine,
    hosts: project.allowedNetworkHosts.join('\n'),
    gitAuthorName: project.gitAuthorName,
    gitAuthorEmail: project.gitAuthorEmail,
    engineProfile: project.engineProfile ?? '',
  };
}

export function ProjectForm(props: {
  initial: ProjectFormValues;
  disabled: boolean;
  pending: boolean;
  submitLabel: string;
  error: unknown;
  /**
   * Solo en el alta: el proyecto nace con su repo principal y el formulario lo pide. En un
   * proyecto que ya existe los repos se cambian en la pestaña «Repos».
   */
  withRepo?: boolean;
  onSubmit: (values: ProjectFormValues, repo: RepoFormValues) => void;
}) {
  const [values, setValues] = useState(props.initial);
  const [repo, setRepo] = useState(EMPTY_DEFAULT_REPO);
  const set = (field: keyof ProjectFormValues) => (value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
  };

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    props.onSubmit(values, repo);
  }

  return (
    <form className="card stack" onSubmit={submit} aria-label="Datos del proyecto">
      <fieldset disabled={props.disabled} className="stack">
        <div className="grid-2">
          <label>
            Nombre
            <input
              required
              value={values.name}
              onChange={(event) => {
                set('name')(event.target.value);
              }}
            />
          </label>
          <label>
            Motor por defecto
            <select
              value={values.defaultEngine}
              onChange={(event) => {
                set('defaultEngine')(event.target.value);
              }}
            >
              {ENGINES.map((engine) => (
                <option key={engine}>{engine}</option>
              ))}
            </select>
          </label>
        </div>
        <label>
          Red permitida
          <textarea
            className="mono"
            rows={3}
            placeholder={'registry.npmjs.org\n*.example.com'}
            value={values.hosts}
            onChange={(event) => {
              set('hosts')(event.target.value);
            }}
          />
          <small className="muted">
            Un host por línea. El sandbox solo alcanza a estos y al proveedor de su motor.
          </small>
        </label>
        {props.withRepo === true && (
          <>
            <h2>Repo principal</h2>
            <p className="muted">
              El repo sobre el que trabajan las ejecuciones cuando nada dice otro. Los demás repos
              del proyecto se agregan después, en la pestaña «Repos» de sus ajustes.
            </p>
            <RepoFields values={repo} onChange={setRepo} showKind={false} />
          </>
        )}
        <h2>Suscripción de IA</h2>
        <label>
          Perfil de IA del runner
          <input
            className="mono"
            placeholder="banco"
            value={values.engineProfile}
            onChange={(event) => {
              set('engineProfile')(event.target.value);
            }}
          />
          <small className="muted">
            Nombre de un perfil del archivo <span className="mono">RUNNER_ENGINE_PROFILES</span> del
            runner. Las ejecuciones de este proyecto usan la credencial de Claude o de Codex de ese
            perfil; la credencial vive en el host del runner y nunca pasa por el panel ni por la
            base. Vacío: el login global del host. Solo las toma un runner que tenga el perfil; si
            ninguno lo tiene, se quedan en cola.
          </small>
        </label>
        <h2>Autor de los commits</h2>
        <p className="muted">
          Los commits que haga un agente dentro del sandbox salen con este nombre y este correo,
          como autor y como committer.
        </p>
        <div className="grid-2">
          <label>
            Nombre del autor
            <input
              required
              value={values.gitAuthorName}
              onChange={(event) => {
                set('gitAuthorName')(event.target.value);
              }}
            />
          </label>
          <label>
            Correo del autor
            <input
              required
              className="mono"
              value={values.gitAuthorEmail}
              onChange={(event) => {
                set('gitAuthorEmail')(event.target.value);
              }}
            />
          </label>
        </div>
        {!props.disabled && (
          <div>
            <button type="submit" className="button primary" disabled={props.pending}>
              {props.pending ? 'Guardando…' : props.submitLabel}
            </button>
          </div>
        )}
      </fieldset>
      {props.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(props.error)}
        </p>
      )}
    </form>
  );
}

function NewProject() {
  const canEdit = useIsSuperadmin();
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (input: { values: ProjectFormValues; repo: RepoFormValues }) =>
      apiRequest('/api/projects', {
        method: 'POST',
        body: toProjectRequest(input.values, input.repo),
        schema: createdSchema,
      }),
    onSuccess: async (data) => {
      await client.invalidateQueries({ queryKey: PROJECTS_KEY });
      // La sesión trae la lista de proyectos del selector: hasta que no la tenga, el panel no
      // conoce el proyecto nuevo y no dejaría entrar a él.
      await refreshSession(client);
      await navigate(projectSectionPath(data.project.id, 'ajustes'));
    },
  });

  if (!canEdit) return <Message title="Sin permiso">Solo un superadmin crea proyectos.</Message>;
  return (
    <section>
      <p>
        <Link to="..">← Proyectos</Link>
      </p>
      <h1>Nuevo proyecto</h1>
      <TrustNotice />
      <ProjectForm
        initial={EMPTY}
        disabled={false}
        pending={create.isPending}
        submitLabel="Crear proyecto"
        error={create.error}
        withRepo
        onSubmit={(values, repo) => {
          create.mutate({ values, repo });
        }}
      />
    </section>
  );
}

export function SlackList(props: {
  title: string;
  hint: string;
  idLabel: string;
  idPlaceholder: string;
  idField: 'slackChannelId' | 'slackUserId';
  basePath: string;
  rows: { id: string; slackId: string; name: string | null }[];
  canEdit: boolean;
  onChange: (data: ProjectDetailResponse) => unknown;
}) {
  const [slackId, setSlackId] = useState('');
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () =>
      apiRequest(props.basePath, {
        method: 'POST',
        body: { [props.idField]: slackId, ...(name.trim() === '' ? {} : { name }) },
        schema: projectDetailResponseSchema,
      }),
    onSuccess: (data) => {
      setSlackId('');
      setName('');
      return props.onChange(data);
    },
  });
  const remove = useMutation({
    mutationFn: (rowId: string) =>
      apiRequest(`${props.basePath}/${rowId}`, {
        method: 'DELETE',
        schema: projectDetailResponseSchema,
      }),
    onSuccess: props.onChange,
  });
  const error = add.error ?? remove.error;

  return (
    <div className="card stack">
      <h2>{props.title}</h2>
      <p className="muted">{props.hint}</p>
      {props.rows.length === 0 ? (
        <p className="muted">Ninguno todavía.</p>
      ) : (
        <ul className="plain-list">
          {props.rows.map((row) => (
            <li key={row.id}>
              <span>
                <span className="mono">{row.slackId}</span>
                {row.name !== null && <span className="muted"> · {row.name}</span>}
              </span>
              {props.canEdit && (
                <button
                  type="button"
                  className="button quiet"
                  disabled={remove.isPending}
                  aria-label={`Quitar ${row.slackId}`}
                  onClick={() => {
                    remove.mutate(row.id);
                  }}
                >
                  Quitar
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {props.canEdit && (
        <form
          className="inline-form"
          aria-label={props.title}
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate();
          }}
        >
          <label>
            {props.idLabel}
            <input
              required
              className="mono"
              placeholder={props.idPlaceholder}
              value={slackId}
              onChange={(event) => {
                setSlackId(event.target.value);
              }}
            />
          </label>
          <label>
            Nombre (opcional)
            <input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </label>
          <button type="submit" className="button" disabled={add.isPending}>
            Agregar
          </button>
        </form>
      )}
      {error != null && (
        <p className="notice error" role="alert">
          {errorMessage(error)}
        </p>
      )}
    </div>
  );
}
