import { sectionsForRole } from '@code-mill/core';
import { NavLink, Outlet } from 'react-router';
import { Logo } from './Logo.js';
import { useCurrentUser, useLogout } from './session.js';

export function Layout() {
  const user = useCurrentUser();
  const logout = useLogout();

  return (
    <div className="shell">
      <aside className="sidebar">
        <p className="brand">
          <Logo />
          code-mill
        </p>
        <nav aria-label="Secciones">
          {sectionsForRole(user.role).map((section) => (
            <NavLink key={section.path} to={`/${section.path}`} className="nav-link">
              {section.label}
            </NavLink>
          ))}
        </nav>
      </aside>
      <div className="main">
        <header className="topbar">
          <div className="who">
            <span className="who-name">{user.name === '' ? user.email : user.name}</span>
            <span className={`badge role-${user.role}`}>{user.role}</span>
          </div>
          <button
            type="button"
            className="button quiet"
            disabled={logout.isPending}
            onClick={() => {
              logout.mutate();
            }}
          >
            Cerrar sesión
          </button>
        </header>
        <main className="content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
