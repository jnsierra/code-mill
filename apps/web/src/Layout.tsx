import {
  globalSectionsFor,
  projectSectionsForRole,
  type GlobalSectionPath,
  type ProjectSectionPath,
} from '@code-mill/core';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { Icon, type IconName } from './icons.js';
import { useDashboard } from './lib/dashboard.js';
import { projectSectionPath, sectionOfPath, switchProjectPath } from './lib/project-routes.js';
import { Logo } from './Logo.js';
import { useCurrentUser, useLogout, usePanelAccess } from './session.js';
import { ThemeSwitch } from './ThemeSwitch.js';

/** El icono de cada pantalla de proyecto; `icons.tsx` tiene uno con el mismo nombre que su ruta. */
const PROJECT_ICONS: Record<ProjectSectionPath, IconName> = {
  tablero: 'tablero',
  ejecuciones: 'ejecuciones',
  agentes: 'agentes',
  flujos: 'flujos',
  skills: 'skills',
  secretos: 'secretos',
  miembros: 'miembros',
  ajustes: 'ajustes',
};

/** El icono de cada pantalla global. */
const GLOBAL_ICONS: Record<GlobalSectionPath, IconName> = {
  proyectos: 'proyectos',
  usuarios: 'usuarios',
  runners: 'runners',
  'cuentas-ia': 'secretos',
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

/**
 * Selector de proyecto: los de la persona, por nombre. Elegir otro lleva a la misma pantalla en
 * ese proyecto, a su listado (`switchProjectPath`); todo lo que se ve después es de él.
 */
function ProjectSwitcher() {
  const access = usePanelAccess();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  if (access.project === null) return null;

  return (
    <label className="project-switch" title="Proyecto con el que trabaja el panel">
      <Icon name="proyectos" size={16} strokeWidth={1.8} />
      <span className="sr-only">Proyecto</span>
      <select
        value={access.project.id}
        onChange={(event) => {
          const target = access.projects.find((project) => project.id === event.target.value);
          if (target) void navigate(switchProjectPath(pathname, target));
        }}
      >
        {access.projects.map((project) => (
          <option key={project.id} value={project.id}>
            {project.active ? project.name : `${project.name} (inactivo)`}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Dónde está la persona: la sección y, si entró a algo, un segundo nivel. */
function Breadcrumb() {
  const current = sectionOfPath(useLocation().pathname);
  if (!current) return <div className="breadcrumb" />;
  const second = current.rest[0];
  if (second === undefined) {
    return <div className="breadcrumb">{current.section.label}</div>;
  }
  const isId = /^[0-9a-f-]{36}$/.test(second);
  return (
    <div className="breadcrumb">
      <Link to={current.base}>{current.section.label}</Link>
      <span aria-hidden="true">/</span>
      <span className={isId ? 'mono' : undefined}>{isId ? second.slice(0, 8) : second}</span>
    </div>
  );
}

export function Layout() {
  const user = useCurrentUser();
  const access = usePanelAccess();
  const logout = useLogout();
  const shownName = user.name === '' ? user.email : user.name;
  const project = access.project;
  const projectSections = project === null ? [] : projectSectionsForRole(access.role);
  const globalSections = globalSectionsFor(access.isSuperadmin);

  return (
    <div className="shell">
      <aside className="sidebar">
        <p className="brand">
          <Logo />
          <span>code-mill</span>
        </p>
        {project !== null && (
          <nav aria-label={`Secciones del proyecto ${project.name}`}>
            {projectSections.map((section) => (
              <NavLink
                key={section.path}
                to={projectSectionPath(project.id, section.path)}
                className="nav-link"
                title={section.label}
              >
                <Icon name={PROJECT_ICONS[section.path as ProjectSectionPath]} strokeWidth={1.8} />
                <span>{section.label}</span>
              </NavLink>
            ))}
          </nav>
        )}
        {globalSections.length > 0 && (
          <nav aria-label="Secciones globales">
            <p className="nav-heading">
              <span>Global</span>
            </p>
            {globalSections.map((section) => (
              <NavLink
                key={section.path}
                to={`/${section.path}`}
                className="nav-link"
                title={section.label}
              >
                <Icon name={GLOBAL_ICONS[section.path as GlobalSectionPath]} strokeWidth={1.8} />
                <span>{section.label}</span>
              </NavLink>
            ))}
          </nav>
        )}
        {project !== null && <FactoryStatus />}
      </aside>
      <div className="main">
        <header className="topbar">
          <ProjectSwitcher />
          <Breadcrumb />
          <div className="topbar-end">
            <ThemeSwitch />
            <span className="divider" aria-hidden="true" />
            <div className="who">
              <span className="avatar" aria-hidden="true">
                {initials(shownName)}
              </span>
              <span className="who-name">{shownName}</span>
              {access.isSuperadmin ? (
                <span className="badge outline">superadmin</span>
              ) : (
                access.role !== null && (
                  <span className="badge outline" title="Tu rol en este proyecto">
                    {access.role}
                  </span>
                )
              )}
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
