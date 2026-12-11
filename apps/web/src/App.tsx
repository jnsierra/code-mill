import { PANEL_SECTIONS, canSeeSection, sectionsForRole, type PanelSection } from '@code-mill/core';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { errorMessage } from './api.js';
import { Layout } from './Layout.js';
import { LoginPage } from './LoginPage.js';
import { AgentsPage } from './pages/AgentsPage.js';
import { DashboardPage } from './pages/DashboardPage.js';
import { EmptyPage } from './pages/EmptyPage.js';
import { FlowsPage } from './pages/FlowsPage.js';
import { Message } from './pages/Message.js';
import { ProjectsPage } from './pages/ProjectsPage.js';
import { RunnersPage } from './pages/RunnersPage.js';
import { RunsPage } from './pages/RunsPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
// from './pages/RunnersPage.js';
import { SecretsPage } from './pages/SecretsPage.js';
import { SkillsPage } from './pages/SkillsPage.js';
import { UsersPage } from './pages/UsersPage.js';
import {
  CurrentUserProvider,
  PanelAccessProvider,
  endSession,
  panelAccess,
  usePanelAccess,
  useSessionQuery,
} from './session.js';

/** Pantallas con contenido. Las demás son páginas vacías hasta que llegue su fase. */
const PAGES: Partial<Record<PanelSection['path'], ReactNode>> = {
  tablero: <DashboardPage />,
  ejecuciones: <RunsPage />,
  ajustes: <SettingsPage />,
  agentes: <AgentsPage />,
  flujos: <FlowsPage />,
  proyectos: <ProjectsPage />,
  runners: <RunnersPage />,
  secretos: <SecretsPage />,
  skills: <SkillsPage />,
  usuarios: <UsersPage />,
};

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
      <PanelAccessProvider value={panelAccess(session.data)}>
        <PanelRoutes />
      </PanelAccessProvider>
    </CurrentUserProvider>
  );
}

function PanelRoutes() {
  const access = usePanelAccess();
  const home = sectionsForRole(access.role, access.isSuperadmin)[0]?.path ?? 'tablero';

  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Navigate to={`/${home}`} replace />} />
        {PANEL_SECTIONS.map((section) => (
          <Route
            key={section.path}
            path={`${section.path}/*`}
            element={
              <RequireRole section={section}>
                {PAGES[section.path] ?? <EmptyPage title={section.label} />}
              </RequireRole>
            }
          />
        ))}
        <Route
          path="*"
          element={
            <Message title="Página no encontrada">Esa dirección no existe en el panel.</Message>
          }
        />
      </Route>
    </Routes>
  );
}

/** Solo evita mostrar la pantalla; quien impide la acción es la API. */
function RequireRole({ section, children }: { section: PanelSection; children: ReactNode }) {
  const access = usePanelAccess();
  if (!canSeeSection(section, access.role, access.isSuperadmin)) {
    return (
      <Message title="Sin permiso">
        Tu rol ({access.role}) no puede ver {section.label}. Pídele acceso a un administrador.
      </Message>
    );
  }
  return children;
}
