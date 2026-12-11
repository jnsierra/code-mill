import { PANEL_SECTIONS, sectionsForRole, type PanelSectionPath } from '@code-mill/core';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Icon, type IconName } from './icons.js';
import { useDashboard } from './lib/dashboard.js';
import { Logo } from './Logo.js';
import { useCurrentUser, useLogout, usePanelAccess } from './session.js';
import { ThemeSwitch } from './ThemeSwitch.js';

/** El icono de cada sección; `icons.tsx` tiene uno con el mismo nombre que su ruta. */
const SECTION_ICONS: Record<PanelSectionPath, IconName> = {
  tablero: 'tablero',
  ejecuciones: 'ejecuciones',
  agentes: 'agentes',
  flujos: 'flujos',
  skills: 'skills',
  proyectos: 'proyectos',
  runners: 'runners',
  secretos: 'secretos',
  usuarios: 'usuarios',
  ajustes: 'ajustes',
};

function initials(text: string): string {
  const words = text.split(/[\s@._-]+/).filter(Boolean);
  return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? '')).toUpperCase() || '·';
}

/** Estado de la fábrica al pie de la barra lateral: se ve desde cualquier pantalla. */
function FactoryStatus() {
  const { data } = useDashboard(10_000);
  if (!data) return null;
  const running = data.active.length;
  const label = data.paused
    ? 'Fábrica en pausa'
    : running > 0
      ? 'Fábrica en marcha'
      : 'Fábrica en reposo';
  return (
    <div className={`factory${data.paused ? ' paused' : ''}`} role="status">
      <Icon name={data.paused ? 'pause' : 'mill'} size={18} spin={!data.paused && running > 0} />
      <div>
        <strong>{label}</strong>
        <small>
          {running} en curso · {data.queuedCount} en cola
        </small>
      </div>
    </div>
  );
}

/** Dónde está la persona: la sección y, si entró a algo, un segundo nivel. */
function Breadcrumb() {
  const [, first, second] = useLocation().pathname.split('/');
  const section = PANEL_SECTIONS.find((candidate) => candidate.path === first);
  if (!section) return <div className="breadcrumb" />;
  if (second === undefined || second === '') {
    return <div className="breadcrumb">{section.label}</div>;
  }
  return (
    <div className="breadcrumb">
      <Link to={`/${section.path}`}>{section.label}</Link>
      <span aria-hidden="true">/</span>
      <span className={/^[0-9a-f-]{36}$/.test(second) ? 'mono' : undefined}>
        {/^[0-9a-f-]{36}$/.test(second) ? second.slice(0, 8) : second}
      </span>
    </div>
  );
}

export function Layout() {
  const user = useCurrentUser();
  const access = usePanelAccess();
  const logout = useLogout();
  const shownName = user.name === '' ? user.email : user.name;

  return (
    <div className="shell">
      <aside className="sidebar">
        <p className="brand">
          <Logo />
          <span>code-mill</span>
        </p>
        <nav aria-label="Secciones">
          {sectionsForRole(access.role, access.isSuperadmin).map((section) => (
            <NavLink
              key={section.path}
              to={`/${section.path}`}
              className="nav-link"
              title={section.label}
            >
              <Icon name={SECTION_ICONS[section.path as PanelSectionPath]} strokeWidth={1.8} />
              <span>{section.label}</span>
            </NavLink>
          ))}
        </nav>
        <FactoryStatus />
      </aside>
      <div className="main">
        <header className="topbar">
          <Breadcrumb />
          <div className="topbar-end">
            <ThemeSwitch />
            <span className="divider" aria-hidden="true" />
            <div className="who">
              <span className="avatar" aria-hidden="true">
                {initials(shownName)}
              </span>
              <span className="who-name">{shownName}</span>
              <span className="badge outline">
                {access.isSuperadmin ? 'superadmin' : access.role}
              </span>
              {access.project && <span className="badge outline">{access.project.name}</span>}
            </div>
            <button
              type="button"
              className="button quiet small"
              disabled={logout.isPending}
              onClick={() => {
                logout.mutate();
              }}
            >
              Cerrar sesión
            </button>
          </div>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
