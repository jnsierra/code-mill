import {
  GLOBAL_SECTIONS,
  PROJECT_SECTIONS,
  projectApiPath,
  roleAtLeast,
  type GlobalSectionPath,
  type PanelSection,
  type ProjectSectionPath,
  type SessionResponse,
} from '@code-mill/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, type ReactNode } from 'react';
import { Link, Navigate, Outlet, Route, Routes, useLocation, useParams } from 'react-router';
import { ApiRequestError, apiRequest, errorMessage } from './api.js';
import { Layout } from './Layout.js';
import {
  findProjectOf,
  homePath,
  legacyRedirect,
  legacyRunTarget,
  projectIdOfPath,
  readRememberedProject,
  rememberProject,
  type LegacyRunTarget,
} from './lib/project-routes.js';
import { Empty, Loading } from './Loading.js';
import { LoginPage } from './LoginPage.js';
import { AgentsPage } from './pages/AgentsPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { FlowsPage } from './pages/FlowsPage.js';
import { MembersPage } from './pages/MembersPage.js';
import { Message } from './pages/Message.js';
import { ProjectSettingsPage } from './pages/ProjectSettingsPage.js';
import { ProjectsPage } from './pages/ProjectsPage.js';
import { EngineUsagePage } from './pages/EngineUsagePage.js';
import { RunnersPage } from './pages/RunnersPage.js';
import { RunsPage } from './pages/RunsPage.js';
import { SecretsPage } from './pages/SecretsPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { SkillsPage } from './pages/SkillsPage.js';
import { UsersPage } from './pages/UsersPage.js';
import { ProjectScopeProvider, projectScope } from './project.js';
import {
  CurrentUserProvider,
  PanelAccessProvider,
  endSession,
  panelAccess,
  usePanelAccess,
  useSessionQuery,
} from './session.js';

/** El contenido de cada pantalla de proyecto: `/p/<proyecto>/<sección>`. */
const PROJECT_PAGES: Record<ProjectSectionPath, ReactNode> = {
  tablero: <DashboardPage />,
  ejecuciones: <RunsPage />,
  agentes: <AgentsPage />,
  flujos: <FlowsPage />,
  skills: <SkillsPage />,
  secretos: <SecretsPage />,
  miembros: <MembersPage />,
  ajustes: <ProjectSettingsPage />,
};

/** El contenido de cada pantalla global: `/<sección>`. */
const GLOBAL_PAGES: Record<GlobalSectionPath, ReactNode> = {
  proyectos: <ProjectsPage />,
  usuarios: <UsersPage />,
  runners: <RunnersPage />,
  'cuentas-ia': <EngineUsagePage />,
  ajustes: <SettingsPage />,
};

/** Direcciones de antes de multi-proyecto que ya no son de ninguna pantalla global. */
const LEGACY_PATHS = ['tablero', 'ejecuciones', 'agentes', 'flujos', 'skills', 'secretos'];

export function App() {
  const session = useSessionQuery();
  const client = useQueryClient();

  // Al llegar la hora de vencimiento se sale del panel, aunque no haya ninguna petición en curso.
  const expiresAt = session.data?.expiresAt.getTime();
  useEffect(() => {
    if (expiresAt === undefined) return;
    const timer = setTimeout(
      () => {
        endSession(client, 'expired');
      },
      Math.min(Math.max(expiresAt - Date.now(), 0), 2_000_000_000),
    );
    return () => {
      clearTimeout(timer);
    };
  }, [client, expiresAt]);

  if (session.isPending) return <p className="splash">Cargando…</p>;
  if (session.isError) {
    return (
      <div className="splash">
        <p role="alert">{errorMessage(session.error)}</p>
        <button type="button" onClick={() => void session.refetch()}>
          Reintentar
        </button>
      </div>
    );
  }
  if (session.data === null) return <LoginPage />;

  return (
    <CurrentUserProvider value={session.data.user}>
      <PanelRoutes session={session.data} />
    </CurrentUserProvider>
  );
}

/**
 * Decide el proyecto actual y lo pone al alcance de todo el panel, también de la barra lateral y
 * del selector, que están por encima de las pantallas: es el de la dirección (`/p/<proyecto>/…`)
 * y, en una pantalla global, el último que la persona abrió.
 */
function PanelRoutes({ session }: { session: SessionResponse }) {
  const urlProjectId = projectIdOfPath(useLocation().pathname);
  // Se lee en cada pintada: cambia al visitar un proyecto, y entonces también cambia la dirección.
  const remembered = readRememberedProject();
  const access = useMemo(
    () => panelAccess(session, urlProjectId, remembered),
    [session, urlProjectId, remembered],
  );
  const project = access.project;
  const scope = useMemo(() => (project === null ? null : projectScope(project)), [project]);

  // Se recuerda el proyecto que se abre, no el que sale por defecto.
  const openId = project !== null && project.id === urlProjectId ? project.id : undefined;
  useEffect(() => {
    if (openId !== undefined) rememberProject(openId);
  }, [openId]);

  return (
    <PanelAccessProvider value={access}>
      <ProjectScopeProvider value={scope}>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="p/:projectId" element={<ProjectGate />}>
              <Route index element={<Home />} />
              {PROJECT_SECTIONS.map((section) => (
                <Route
                  key={section.path}
                  path={`${section.path}/*`}
                  element={
                    <RequireProjectRole section={section}>
                      {PROJECT_PAGES[section.path]}
                    </RequireProjectRole>
                  }
                />
              ))}
              <Route path="*" element={<NotFound />} />
            </Route>
            {GLOBAL_SECTIONS.map((section) => (
              <Route
                key={section.path}
                path={`${section.path}/*`}
                element={
                  <RequireSuperadmin section={section}>
                    {GLOBAL_PAGES[section.path]}
                  </RequireSuperadmin>
                }
              />
            ))}
            {LEGACY_PATHS.map((path) => (
              <Route key={path} path={`${path}/*`} element={<LegacyRoute />} />
            ))}
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </ProjectScopeProvider>
    </PanelAccessProvider>
  );
}

function NotFound() {
  return <Message title="Página no encontrada">Esa dirección no existe en el panel.</Message>;
}

/** Lo que ve quien entra al panel y no tiene ningún proyecto que abrir. */
function NoProjects() {
  const { isSuperadmin } = usePanelAccess();
  return (
    <section className="stack">
      <h1>Sin proyectos</h1>
      {isSuperadmin ? (
        <Empty title="Todavía no hay proyectos">
          Crea el primero en <Link to="/proyectos">Proyectos</Link>.
        </Empty>
      ) : (
        <Empty title="Todavía no tienes proyectos asignados">
          Pídele a un administrador que te agregue a uno. Cuando lo haga, recarga esta página.
        </Empty>
      )}
    </section>
  );
}

/** La raíz del panel y la de un proyecto: llevan a la primera pantalla que la persona ve. */
function Home() {
  const access = usePanelAccess();
  const target = homePath(access.project, access.isSuperadmin);
  if (target === null) return <NoProjects />;
  return <Navigate to={target} replace />;
}

/**
 * Puerta de las pantallas de un proyecto. Un proyecto que no existe o al que la persona no tiene
 * acceso (son lo mismo para el panel, como para la API) lleva al primero disponible. Con `key`,
 * cambiar de proyecto monta la pantalla de cero: ni un borrador ni un flujo en vivo pasan de uno
 * a otro.
 */
function ProjectGate() {
  const { projectId } = useParams();
  const access = usePanelAccess();
  if (access.project === null || access.project.id !== projectId) {
    return <Navigate to={homePath(access.project, access.isSuperadmin) ?? '/'} replace />;
  }
  return (
    <Fragment key={access.project.id}>
      <Outlet />
    </Fragment>
  );
}

/** Solo evita mostrar la pantalla; quien impide la acción es la API. */
function RequireProjectRole({ section, children }: { section: PanelSection; children: ReactNode }) {
  const access = usePanelAccess();
  if (access.project === null || access.role === null) return <NoProjects />;
  if (section.minRole !== undefined && !roleAtLeast(access.role, section.minRole)) {
    return (
      <Message title="Sin permiso">
        Tu rol en {access.project.name} ({access.role}) no puede ver {section.label}. Pídele acceso
        a un administrador del proyecto.
      </Message>
    );
  }
  return children;
}

/**
 * Las pantallas globales son de un superadmin. `/proyectos` era de todos antes de multi-proyecto
 * y sigue llegando en enlaces viejos: a quien no es superadmin lo lleva a los ajustes de su
 * proyecto, donde están ahora los canales y los usuarios de Slack.
 */
function RequireSuperadmin({ section, children }: { section: PanelSection; children: ReactNode }) {
  const location = useLocation();
  const access = usePanelAccess();
  if (access.isSuperadmin) return children;
  const target = legacyRedirect(location, access.project, false);
  if (target !== null) return <Navigate to={target} replace />;
  return (
    <Message title="Sin permiso">
      {section.label} es una pantalla global: solo la ve un superadmin.
    </Message>
  );
}

/** Una dirección de antes de multi-proyecto: lleva a su equivalente dentro de un proyecto. */
function LegacyRoute() {
  const location = useLocation();
  const access = usePanelAccess();
  if (access.project === null) return <NoProjects />;
  const run = legacyRunTarget(location.pathname);
  if (run !== null) return <LegacyRunRedirect key={run.path} target={run} />;
  const target = legacyRedirect(location, access.project, access.isSuperadmin);
  if (target === null) return <NotFound />;
  return <Navigate to={target} replace />;
}

/**
 * El enlace viejo a una ejecución o a una corrida, que es el que el servidor publica en Slack, no
 * dice de qué proyecto es: se busca en los de la persona, empezando por el actual.
 */
function LegacyRunRedirect({ target }: { target: LegacyRunTarget }) {
  const access = usePanelAccess();
  const currentId = access.project?.id;
  const projectIds = [
    ...access.projects.filter((project) => project.id === currentId),
    ...access.projects.filter((project) => project.id !== currentId),
  ].map((project) => project.id);
  const found = useQuery({
    queryKey: ['legacy-run', target.resource, target.id, projectIds],
    queryFn: () =>
      findProjectOf(projectIds, async (projectId) => {
        try {
          await apiRequest(`${projectApiPath(projectId)}/${target.resource}/${target.id}`);
          return true;
        } catch (error) {
          // El 404 es la respuesta de un proyecto que no la tiene: se sigue con el siguiente.
          if (error instanceof ApiRequestError && error.status === 404) return false;
          throw error;
        }
      }),
    retry: false,
    staleTime: Infinity,
  });

  if (found.isPending) return <Loading label="Buscando en tus proyectos…" />;
  if (found.isError) {
    return <Message title="No se pudo abrir el enlace">{errorMessage(found.error)}</Message>;
  }
  if (found.data === null) {
    return (
      <Message title="No se encontró">
        No existe, o es de un proyecto al que no tienes acceso.
      </Message>
    );
  }
  return <Navigate to={`/p/${found.data}/${target.path}`} replace />;
}
