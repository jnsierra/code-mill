import {
  PROJECT_REPO_KINDS,
  SANDBOX_REFERENCE_DIR,
  WORK_BRANCH_PREFIX,
  gitAccountProblem,
  projectRepoResponseSchema,
  type ProjectRepo,
} from '@code-mill/core';
import { useMutation } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import {
  REPO_KIND_LABELS,
  emptyRepo,
  gitAccountOf,
  repoFormValues,
  toRepoRequest,
  type RepoFormValues,
} from '../lib/repo-draft.js';

/**
 * Los campos de un repo. Los comparten el alta de un proyecto (su repo principal, que siempre es
 * de trabajo: sin selector de tipo) y la pestaña «Repos».
 */
export function RepoFields(props: {
  values: RepoFormValues;
  onChange: (values: RepoFormValues) => void;
  /** El repo principal no elige tipo: es de trabajo. */
  showKind: boolean;
}) {
  const { values } = props;
  const set = (field: keyof RepoFormValues) => (value: string) => {
    props.onChange({ ...values, [field]: value });
  };
  const accountProblem = gitAccountProblem(values.repoUrl, gitAccountOf(values));
  const isWork = values.kind === 'work';

  return (
    <>
      <div className="grid-2">
        <label>
          Nombre del repo
          <input
            required
            className="mono"
            placeholder="backend"
            value={values.name}
            onChange={(event) => {
              set('name')(event.target.value);
            }}
          />
          <small className="muted">
            Único en el proyecto: minúsculas, números y guiones. Es también el nombre de su carpeta.
          </small>
        </label>
        {props.showKind && (
          <label>
            Uso
            <select
              value={values.kind}
              onChange={(event) => {
                set('kind')(event.target.value);
              }}
            >
              {PROJECT_REPO_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {REPO_KIND_LABELS[kind]}
                </option>
              ))}
            </select>
            <small className="muted">
              De trabajo: un agente puede trabajar en él y subir su branch. De referencia: solo se
              consulta (llega a cada sandbox de solo lectura), nunca recibe un push.
            </small>
          </label>
        )}
        <label>
          URL del repo
          <input
            required
            className="mono"
            placeholder="git@github.com:org/repo.git"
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
            {isWork
              ? 'De él nace el branch de cada requerimiento. El runner nunca sube a este branch.'
              : 'El branch que se consulta.'}
          </small>
        </label>
      </div>
      <label>
        Cuenta de git (perfil del runner)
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
      {isWork && (
        <>
          <h3>Push del runner</h3>
          <p className="muted">
            Una ejecución marcada «escribe» sube su trabajo a un branch{' '}
            <span className="mono">{WORK_BRANCH_PREFIX}&lt;id&gt;</span> y a ningún otro. Estas
            listas acotan además qué puede llevar ese push.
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
        </>
      )}
    </>
  );
}

function RepoForm(props: {
  label: string;
  initial: RepoFormValues;
  /** El principal no cambia de tipo desde su formulario: antes se elige otro principal. */
  showKind: boolean;
  submitLabel: string;
  pending: boolean;
  error: unknown;
  onSubmit: (values: RepoFormValues) => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState(props.initial);
  function submit(event: SyntheticEvent) {
    event.preventDefault();
    props.onSubmit(values);
  }
  return (
    <form className="stack" onSubmit={submit} aria-label={props.label}>
      <RepoFields values={values} onChange={setValues} showKind={props.showKind} />
      <div>
        <button type="submit" className="button primary" disabled={props.pending}>
          {props.pending ? 'Guardando…' : props.submitLabel}
        </button>{' '}
        <button type="button" className="button quiet" onClick={props.onCancel}>
          Cancelar
        </button>
      </div>
      {props.error != null && (
        <p className="notice error" role="alert">
          {errorMessage(props.error)}
        </p>
      )}
    </form>
  );
}

/**
 * Pestaña «Repos» de los ajustes de un proyecto. Los repos son datos del proyecto en sí (acaban
 * como argumentos de `git` en el runner): los cambia un superadmin por las rutas globales
 * `/api/projects/:id/repos`; los demás los ven de solo lectura.
 */
export function ProjectRepos(props: {
  projectId: string;
  repos: ProjectRepo[];
  canEdit: boolean;
  /** Tras un cambio: volver a pedir el detalle del proyecto. */
  onChange: () => unknown;
}) {
  const base = `/api/projects/${props.projectId}/repos`;
  /** Id del repo en edición, `'new'` para el alta, o nada abierto. */
  const [open, setOpen] = useState<string | null>(null);
  const done = async () => {
    setOpen(null);
    await props.onChange();
  };
  const create = useMutation({
    mutationFn: (values: RepoFormValues) =>
      apiRequest(base, {
        method: 'POST',
        body: toRepoRequest(values),
        schema: projectRepoResponseSchema,
      }),
    onSuccess: done,
  });
  const update = useMutation({
    mutationFn: (change: { id: string; body: Record<string, unknown> }) =>
      apiRequest(`${base}/${change.id}`, {
        method: 'PATCH',
        body: change.body,
        schema: projectRepoResponseSchema,
      }),
    onSuccess: done,
  });

  return (
    <div className="stack">
      <p className="notice with-icon" role="note">
        <Icon name="info" />
        <span>
          Un proyecto puede tener varios repos de git, cada uno con su cuenta.{' '}
          <span className="muted">
            Cada agente trabaja sobre su repo (el principal, si no se le asigna otro) y un paso de
            un flujo puede indicar uno distinto. Los demás repos activos, de trabajo o de
            referencia, le llegan de solo lectura en{' '}
            <span className="mono">{SANDBOX_REFERENCE_DIR}</span>, en su branch base.
            {!props.canEdit && ' Los repos los cambia un superadmin.'}
          </span>
        </span>
      </p>
      {props.repos.map((repo) => (
        <div key={repo.id} className={`card stack${repo.active ? '' : ' inactive'}`}>
          <div className="page-head">
            <div>
              <h2>
                <span className="mono">{repo.name}</span>{' '}
                {repo.isDefault && <span className="badge ok">principal</span>}{' '}
                <span className="badge outline">{REPO_KIND_LABELS[repo.kind]}</span>{' '}
                {!repo.active && <span className="badge off">inactivo</span>}
              </h2>
              <p className="muted">
                <span className="mono">{repo.repoUrl}</span> · branch base{' '}
                <span className="mono">{repo.defaultBranch}</span> · cuenta de git{' '}
                {repo.gitAccount === null ? (
                  'la del host'
                ) : (
                  <span className="mono">{repo.gitAccount}</span>
                )}
              </p>
            </div>
            {props.canEdit && open !== repo.id && (
              <div>
                {!repo.isDefault && repo.kind === 'work' && repo.active && (
                  <button
                    type="button"
                    className="button quiet"
                    disabled={update.isPending}
                    onClick={() => {
                      update.mutate({ id: repo.id, body: { isDefault: true } });
                    }}
                  >
                    Hacer principal
                  </button>
                )}{' '}
                {!repo.isDefault && (
                  <button
                    type="button"
                    className="button quiet"
                    disabled={update.isPending}
                    onClick={() => {
                      update.mutate({ id: repo.id, body: { active: !repo.active } });
                    }}
                  >
                    {repo.active ? 'Desactivar' : 'Activar'}
                  </button>
                )}{' '}
                <button
                  type="button"
                  className="button"
                  aria-label={`Editar ${repo.name}`}
                  onClick={() => {
                    update.reset();
                    setOpen(repo.id);
                  }}
                >
                  Editar
                </button>
              </div>
            )}
          </div>
          {open === repo.id && (
            <RepoForm
              label={`Repo ${repo.name}`}
              initial={repoFormValues(repo)}
              showKind={!repo.isDefault}
              submitLabel="Guardar repo"
              pending={update.isPending}
              error={update.error}
              onSubmit={(values) => {
                update.mutate({ id: repo.id, body: { ...toRepoRequest(values) } });
              }}
              onCancel={() => {
                setOpen(null);
              }}
            />
          )}
          {open !== repo.id && update.isError && update.variables.id === repo.id && (
            <p className="notice error" role="alert">
              {errorMessage(update.error)}
            </p>
          )}
        </div>
      ))}
      {props.canEdit &&
        (open === 'new' ? (
          <div className="card stack">
            <h2>Nuevo repo</h2>
            <RepoForm
              label="Nuevo repo"
              initial={emptyRepo()}
              showKind
              submitLabel="Agregar repo"
              pending={create.isPending}
              error={create.error}
              onSubmit={create.mutate}
              onCancel={() => {
                setOpen(null);
              }}
            />
          </div>
        ) : (
          <div>
            <button
              type="button"
              className="button primary"
              onClick={() => {
                create.reset();
                setOpen('new');
              }}
            >
              Agregar repo
            </button>
          </div>
        ))}
    </div>
  );
}
