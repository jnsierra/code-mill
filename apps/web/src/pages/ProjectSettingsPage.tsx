import { projectDetailResponseSchema, type ProjectDetailResponse } from '@code-mill/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiRequest, errorMessage } from '../api.js';
import { Icon } from '../icons.js';
import { Loading } from '../Loading.js';
import { useProjectScope } from '../project.js';
import { refreshSession, useCanAdminister, useIsSuperadmin } from '../session.js';
import { Tabs } from '../Tabs.js';
import { CloneFromProject } from './CloneFromProject.js';
import { ProjectRepos } from './ProjectRepos.js';
import {
  PROJECTS_KEY,
  ProjectForm,
  SlackList,
  projectFormValues,
  toProjectUpdate,
} from './ProjectsPage.js';

/**
 * Ajustes del proyecto actual. Dos permisos distintos conviven aquí, y los dos se miran contra
 * **este** proyecto, no contra otro:
 *
 * - Los datos (red, perfil de IA, autor) y activar o desactivar los guarda la ruta global
 *   `PATCH /api/projects/:id`, y sus repos (URL, branch base, barreras del push, cuenta de git),
 *   las rutas globales `/api/projects/:id/repos`: todo de superadmin. Los demás los ven de solo
 *   lectura.
 * - Los canales y los usuarios de Slack son del admin del proyecto
 *   (`/api/p/<proyecto>/slack-channels` y `slack-users`), y también traer agentes, skills y
 *   flujos de otro proyecto (`CloneFromProject`, `/api/p/<proyecto>/clone`).
 */
export function ProjectSettingsPage() {
  const scope = useProjectScope();
  const isSuperadmin = useIsSuperadmin();
  const canAdminister = useCanAdminister();
  const client = useQueryClient();
  const key = scope.key('project');
  const detail = useQuery({
    queryKey: key,
    queryFn: () => apiRequest(`/api/projects/${scope.id}`, { schema: projectDetailResponseSchema }),
  });
  const refresh = (data: ProjectDetailResponse) => {
    client.setQueryData(key, data);
    return client.invalidateQueries({ queryKey: PROJECTS_KEY });
  };
  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) =>
      apiRequest(`/api/projects/${scope.id}`, {
        method: 'PATCH',
        body,
        schema: projectDetailResponseSchema,
      }),
    onSuccess: async (data) => {
      await refresh(data);
      // El nombre y el estado salen también en el selector, que se llena con la sesión.
      await refreshSession(client);
    },
  });

  if (detail.isPending) {
    return (
      <section className="stack">
        <h1>Ajustes del proyecto</h1>
        <Loading label="Cargando proyecto…" rows={4} />
      </section>
    );
  }
  if (detail.isError) {
    return (
      <section className="stack">
        <h1>Ajustes del proyecto</h1>
        <p className="notice error" role="alert">
          {errorMessage(detail.error)}
        </p>
      </section>
    );
  }
  const { project, repos, slackChannels, slackUsers } = detail.data;

  return (
    <section className="stack">
      <div className="page-head">
        <div>
          <h1>
            Ajustes del proyecto{' '}
            <span className={`badge ${project.active ? 'ok' : 'off'}`}>
              {project.active ? 'activo' : 'inactivo'}
            </span>
          </h1>
          <p className="muted">
            <span className="mono">{project.name}</span>: sus repos, lo que el runner puede subir,
            su suscripción de IA y quién puede pedirle trabajo desde Slack.
          </p>
        </div>
        {isSuperadmin && (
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
        label="Ajustes del proyecto"
        tabs={[
          {
            id: 'datos',
            label: 'Datos',
            content: (
              <>
                {!isSuperadmin && (
                  <p className="notice with-icon" role="note">
                    <Icon name="info" />
                    <span>
                      Estos datos, y entre ellos el perfil de IA, los cambia un superadmin.{' '}
                      <span className="muted">Aquí se ven de solo lectura.</span>
                    </span>
                  </p>
                )}
                <ProjectForm
                  key={project.updatedAt.toISOString()}
                  initial={projectFormValues(project)}
                  disabled={!isSuperadmin}
                  pending={update.isPending}
                  submitLabel="Guardar cambios"
                  error={update.error}
                  onSubmit={(values) => {
                    update.mutate({ ...toProjectUpdate(values) });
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
            id: 'repos',
            label: 'Repos',
            content: (
              <ProjectRepos
                projectId={scope.id}
                repos={repos}
                canEdit={isSuperadmin}
                onChange={async () => {
                  await detail.refetch();
                  await client.invalidateQueries({ queryKey: PROJECTS_KEY });
                }}
              />
            ),
          },
          {
            id: 'canales',
            label: 'Canales de Slack',
            content: (
              <SlackList
                title="Canales de Slack asociados"
                hint="Una mención en estos canales lanza ejecuciones sobre este proyecto. Un canal pertenece a un solo proyecto."
                idLabel="ID del canal"
                idPlaceholder="C0123ABCDEF"
                idField="slackChannelId"
                basePath={scope.api('/slack-channels')}
                rows={slackChannels.map((row) => ({
                  id: row.id,
                  slackId: row.slackChannelId,
                  name: row.name,
                }))}
                canEdit={canAdminister}
                onChange={refresh}
              />
            ),
          },
          {
            id: 'usuarios',
            label: 'Usuarios de Slack',
            content: (
              <SlackList
                title="Usuarios de Slack permitidos"
                hint="Solo estas personas pueden lanzar ejecuciones en este proyecto desde Slack."
                idLabel="ID del usuario"
                idPlaceholder="U0123ABCDEF"
                idField="slackUserId"
                basePath={scope.api('/slack-users')}
                rows={slackUsers.map((row) => ({
                  id: row.id,
                  slackId: row.slackUserId,
                  name: row.name,
                }))}
                canEdit={canAdminister}
                onChange={refresh}
              />
            ),
          },
          // Traer cosas a este proyecto es cambiarlo: solo su admin ve la pestaña.
          ...(canAdminister
            ? [{ id: 'clonar', label: 'Traer de otro proyecto', content: <CloneFromProject /> }]
            : []),
        ]}
      />
    </section>
  );
}
