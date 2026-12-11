import {
  DEFAULT_GIT_AUTHOR,
  DEFAULT_PROTECTED_PATHS,
  ENGINES,
  WORK_BRANCH_PREFIX,
  gitAccountProblem,
  projectApiPath,
  projectDetailResponseSchema,
  projectListResponseSchema,
  type CreateProjectRequest,
  type Engine,
  type ProjectDetailResponse,
} from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { Link, Route, Routes, useNavigate, useParams } from 'react-router';
import { z } from 'zod';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import { useCanAdminister } from '../session.js';
import { Tabs } from '../Tabs.js';
import { Loading } from '../Loading.js';
import { Message } from './Message.js';

const PROJECTS_KEY = ['projects'] as const;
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
      <Route path=":id" element={<ProjectDetail />} />
      <Route path="*" element={<Message title="Página no encontrada">No existe.</Message>} />
    </Routes>
  );
}

function ProjectList() {
  const canEdit = useCanAdminister();
  const list = useQuery({
    queryKey: PROJECTS_KEY,
    queryFn: () => apiRequest('/api/projects', { schema: projectListResponseSchema }),
  });

  return (
    <section>
      <div className="page-head">
        <div>
          <h1>Proyectos</h1>
          <p className="muted">Repos sobre los que trabajan los agentes y quién puede pedirlo.</p>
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
      {list.data?.projects.length === 0 && <p className="empty">Todavía no hay proyectos.</p>}
      {list.data && list.data.projects.length > 0 && (
        <div className="card table-card">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Repo</th>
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
                    <Link to={project.id}>{project.name}</Link>
                  </td>
                  <td className="mono">{project.repoUrl}</td>
                  <td className="mono">{project.defaultBranch}</td>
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

interface FormValues {
  name: string;
  repoUrl: string;
  defaultBranch: string;
  defaultEngine: Engine;
  hosts: string;
  forbiddenBranches: string;
  protectedPaths: string;
  forbiddenCommitPrefixes: string;
  gitAuthorName: string;
  gitAuthorEmail: string;
  /** Vacío: sin cuenta propia. */
  gitAccount: string;
  /** Vacío: sin perfil de IA, el login global del host del runner. */
  engineProfile: string;
}

const EMPTY: FormValues = {
  name: '',
  repoUrl: '',
  defaultBranch: 'main',
  defaultEngine: 'claude',
  hosts: '',
  forbiddenBranches: '',
  protectedPaths: DEFAULT_PROTECTED_PATHS.join('\n'),
  forbiddenCommitPrefixes: '',
  gitAuthorName: DEFAULT_GIT_AUTHOR.name,
  gitAuthorEmail: DEFAULT_GIT_AUTHOR.email,
  gitAccount: '',
  engineProfile: '',
};

/** La cuenta de git del formulario: vacía es `null`, que quita la cuenta. */
function gitAccountOf(values: FormValues): string | null {
  const account = values.gitAccount.trim();
  return account === '' ? null : account;
}

/** Una entrada por línea, sin las vacías. */
function lines(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

function toRequest(values: FormValues): CreateProjectRequest {
  return {
    name: values.name,
    repoUrl: values.repoUrl,
    defaultBranch: values.defaultBranch,
    defaultEngine: values.defaultEngine,
    allowedNetworkHosts: values.hosts
      .split(/[\n,]/)
      .map((host) => host.trim())
      .filter((host) => host !== ''),
    forbiddenBranches: lines(values.forbiddenBranches),
    protectedPaths: lines(values.protectedPaths),
    forbiddenCommitPrefixes: lines(values.forbiddenCommitPrefixes),
    gitAuthorName: values.gitAuthorName,
    gitAuthorEmail: values.gitAuthorEmail,
    gitAccount: gitAccountOf(values),
    engineProfile: values.engineProfile.trim() === '' ? null : values.engineProfile.trim(),
  };
}

function ProjectForm(props: {
  initial: FormValues;
  disabled: boolean;
  pending: boolean;
  submitLabel: string;
  error: unknown;
  onSubmit: (values: FormValues) => void;
}) {
  const [values, setValues] = useState(props.initial);
  const set = (field: keyof FormValues) => (value: string) => {
    setValues((current) => ({ ...current, [field]: value }));
  };

  function submit(event: SyntheticEvent) {
    event.preventDefault();
    props.onSubmit(values);
  }
  const accountProblem = gitAccountProblem(values.repoUrl, gitAccountOf(values));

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
          <label>
            URL del repo
            <input
              required
              className="mono"
              placeholder="https://github.com/org/repo.git"
              value={values.repoUrl}
              onChange={(event) => {
                set('repoUrl')(event.target.value);
              }}
            />
          </label>
          <label>
            Branch base
            <input
              required
              className="mono"
              value={values.defaultBranch}
              onChange={(event) => {
                set('defaultBranch')(event.target.value);
              }}
            />
            <small className="muted">
              De él nace el branch de cada requerimiento. El runner nunca sube a este branch.
            </small>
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
        <h2>Push del runner</h2>
        <p className="muted">
          Una ejecución marcada «escribe» sube su trabajo a un branch{' '}
          <span className="mono">{WORK_BRANCH_PREFIX}&lt;id&gt;</span> y a ningún otro. Estas listas
          acotan además qué puede llevar ese push.
        </p>
        <div className="grid-2">
          <label>
            Branches prohibidos
            <textarea
              className="mono"
              rows={3}
              placeholder={'release\nproduccion'}
              value={values.forbiddenBranches}
              onChange={(event) => {
                set('forbiddenBranches')(event.target.value);
              }}
            />
            <small className="muted">
              Uno por línea. El runner no sube a ellos, igual que al branch base.
            </small>
          </label>
          <label>
            Rutas protegidas
            <textarea
              className="mono"
              rows={3}
              placeholder={'.github/'}
              value={values.protectedPaths}
              onChange={(event) => {
                set('protectedPaths')(event.target.value);
              }}
            />
            <small className="muted">
              Una por línea, relativas al repo. Un push con un commit que las toque se rechaza.
            </small>
          </label>
        </div>
        <label>
          Prefijos de commit prohibidos
          <textarea
            className="mono"
            rows={2}
            placeholder={'[skip ci]\nrelease:'}
            value={values.forbiddenCommitPrefixes}
            onChange={(event) => {
              set('forbiddenCommitPrefixes')(event.target.value);
            }}
          />
          <small className="muted">
            Uno por línea. Un push con un commit cuyo asunto empiece así se rechaza.
          </small>
        </label>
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
        <h2>Cuenta de git</h2>
        <label>
          Perfil del runner
          <input
            className="mono"
            placeholder="personal"
            value={values.gitAccount}
            onChange={(event) => {
              set('gitAccount')(event.target.value);
            }}
          />
          <small className="muted">
            Nombre de un perfil del archivo <span className="mono">RUNNER_GIT_ACCOUNTS</span> del
            runner. El runner clona, trae y sube este repo con la llave SSH de ese perfil; la llave
            vive en el host del runner y nunca pasa por el panel ni por el sandbox. Solo con una URL
            ssh. Vacío: la configuración de git del host. Si el runner no tiene el perfil, la
            ejecución falla antes de clonar.
          </small>
        </label>
        {accountProblem !== null && (
          <p className="notice warn" role="status">
            {accountProblem}
          </p>
        )}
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
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (values: FormValues) =>
      apiRequest('/api/projects', {
        method: 'POST',
        body: toRequest(values),
        schema: createdSchema,
      }),
    onSuccess: async (data) => {
      await client.invalidateQueries({ queryKey: PROJECTS_KEY });
      await navigate(`../${data.project.id}`);
    },
  });

  if (!canEdit) return <Message title="Sin permiso">Solo un administrador crea proyectos.</Message>;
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
        onSubmit={create.mutate}
      />
    </section>
  );
}

function ProjectDetail() {
  const { id = '' } = useParams();
  const canEdit = useCanAdminister();
  const client = useQueryClient();
  const key = [...PROJECTS_KEY, id] as const;
  const detail = useQuery({
    queryKey: key,
    queryFn: () => apiRequest(`/api/projects/${id}`, { schema: projectDetailResponseSchema }),
  });
  const refresh = (data: ProjectDetailResponse) => {
    client.setQueryData(key, data);
    return client.invalidateQueries({ queryKey: PROJECTS_KEY, exact: true });
  };
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest(`/api/projects/${id}`, {
        method: 'PATCH',
        body,
        schema: projectDetailResponseSchema,
      }),
    onSuccess: refresh,
  });

  if (detail.isPending) return <Loading label="Cargando proyecto…" rows={4} />;
  if (detail.isError) {
    return <Message title="No se pudo abrir el proyecto">{errorMessage(detail.error)}</Message>;
  }
  const { project, slackChannels, slackUsers } = detail.data;

  return (
    <section className="stack">
      <p>
        <Link to="..">← Proyectos</Link>
      </p>
      <div className="page-head">
        <h1>
          {project.name}{' '}
          <span className={`badge ${project.active ? 'ok' : 'off'}`}>
            {project.active ? 'activo' : 'inactivo'}
          </span>
        </h1>
        {canEdit && (
          <button
            type="button"
            className="button"
            disabled={update.isPending}
            onClick={() => {
              update.mutate({ active: !project.active });
            }}
          >
            {project.active ? 'Desactivar' : 'Activar'}
          </button>
        )}
      </div>

      <Tabs
        label="Secciones del proyecto"
        tabs={[
          {
            id: 'datos',
            label: 'Datos',
            content: (
              <>
                {' '}
                <ProjectForm
                  key={project.updatedAt.toISOString()}
                  initial={{
                    name: project.name,
                    repoUrl: project.repoUrl,
                    defaultBranch: project.defaultBranch,
                    defaultEngine: project.defaultEngine,
                    hosts: project.allowedNetworkHosts.join('\n'),
                    forbiddenBranches: project.forbiddenBranches.join('\n'),
                    protectedPaths: project.protectedPaths.join('\n'),
                    forbiddenCommitPrefixes: project.forbiddenCommitPrefixes.join('\n'),
                    gitAuthorName: project.gitAuthorName,
                    gitAuthorEmail: project.gitAuthorEmail,
                    gitAccount: project.gitAccount ?? '',
                    engineProfile: project.engineProfile ?? '',
                  }}
                  disabled={!canEdit}
                  pending={update.isPending}
                  submitLabel="Guardar cambios"
                  error={update.error}
                  onSubmit={(values) => {
                    update.mutate({ ...toRequest(values) });
                  }}
                />
                {update.isSuccess && (
                  <p className="notice" role="status">
                    Cambios guardados.
                  </p>
                )}
              </>
            ),
          },
          {
            id: 'canales',
            label: 'Canales de Slack',
            content: (
              <>
                {' '}
                <SlackList
                  title="Canales de Slack asociados"
                  hint="Una mención en estos canales lanza ejecuciones sobre este proyecto. Un canal pertenece a un solo proyecto."
                  idLabel="ID del canal"
                  idPlaceholder="C0123ABCDEF"
                  idField="slackChannelId"
                  basePath={`${projectApiPath(id)}/slack-channels`}
                  rows={slackChannels.map((row) => ({
                    id: row.id,
                    slackId: row.slackChannelId,
                    name: row.name,
                  }))}
                  canEdit={canEdit}
                  onChange={refresh}
                />
              </>
            ),
          },
          {
            id: 'usuarios',
            label: 'Usuarios de Slack',
            content: (
              <>
                {' '}
                <SlackList
                  title="Usuarios de Slack permitidos"
                  hint="Solo estas personas pueden lanzar ejecuciones en este proyecto desde Slack."
                  idLabel="ID del usuario"
                  idPlaceholder="U0123ABCDEF"
                  idField="slackUserId"
                  basePath={`${projectApiPath(id)}/slack-users`}
                  rows={slackUsers.map((row) => ({
                    id: row.id,
                    slackId: row.slackUserId,
                    name: row.name,
                  }))}
                  canEdit={canEdit}
                  onChange={refresh}
                />
              </>
            ),
          },
        ]}
      />
    </section>
  );
}

function SlackList(props: {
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
