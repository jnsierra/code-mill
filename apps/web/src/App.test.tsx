import type { SessionResponse, UserRole } from '@code-mill/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App.js';
import { SESSION_KEY, SESSION_NOTICE_KEY, createPanelQueryClient } from './session.js';

function session(role: UserRole): SessionResponse {
  return {
    user: {
      id: '7f1f0a3e-8d4c-4a57-9d0e-2a4a6a3a9b10',
      email: `${role}@example.com`,
      name: `Persona ${role}`,
      role,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    csrfToken: 'token',
    expiresAt: new Date(Date.now() + 60_000),
  };
}

/** Pinta el panel en `path` con la sesión dada (`null`: sin sesión; `undefined`: aún no se sabe). */
function render(path: string, data?: SessionResponse | null, notice?: 'expired') {
  const client = createPanelQueryClient();
  if (data !== undefined) client.setQueryData(SESSION_KEY, data);
  if (notice) client.setQueryData(SESSION_NOTICE_KEY, notice);
  return renderToString(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <App />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const ALL = [
  'Tablero',
  'Ejecuciones',
  'Agentes',
  'Skills',
  'Proyectos',
  'Runners',
  'Secretos',
  'Usuarios',
  'Ajustes',
];
const ADMIN_ONLY = ['Secretos', 'Usuarios', 'Ajustes'];
const link = (label: string) => new RegExp(`<a[^>]*class="nav-link[^>]*>${label}</a>`);

describe('App', () => {
  it('mientras no se sabe si hay sesión no muestra ni el panel ni el formulario', () => {
    const html = render('/tablero');

    expect(html).toContain('Cargando…');
    expect(html).not.toContain('Contraseña');
    expect(html).not.toContain('nav-link');
  });

  it('sin sesión muestra el inicio de sesión en cualquier ruta', () => {
    const html = render('/usuarios', null);

    expect(html).toContain('Inicia sesión para entrar al panel.');
    expect(html).toContain('type="password"');
    expect(html).not.toContain('nav-link');
    expect(html).not.toContain('Tu sesión terminó');
  });

  it('avisa cuando la sesión venció', () => {
    expect(render('/tablero', null, 'expired')).toContain('Tu sesión terminó');
  });

  it('el administrador ve toda la navegación', () => {
    const html = render('/tablero', session('admin'));

    for (const label of ALL) expect(html).toMatch(link(label));
    expect(html).toContain('Persona admin');
    expect(html).toContain('Cerrar sesión');
  });

  it.each(['operador', 'lector'] as const)('%s no ve las pantallas de administración', (role) => {
    const html = render('/tablero', session(role));

    for (const label of ALL.filter((item) => !ADMIN_ONLY.includes(item))) {
      expect(html).toMatch(link(label));
    }
    for (const label of ADMIN_ONLY) expect(html).not.toMatch(link(label));
  });

  it.each(['operador', 'lector'] as const)(
    '%s no entra a las pantallas de administración escribiendo la dirección',
    (role) => {
      for (const path of ['/usuarios', '/secretos', '/ajustes']) {
        const html = render(path, session(role));
        expect(html).toContain('Sin permiso');
        expect(html).not.toContain('Nuevo usuario');
      }
    },
  );

  it('el administrador entra a Usuarios', () => {
    const html = render('/usuarios', session('admin'));

    expect(html).toContain('Nuevo usuario');
    expect(html).not.toContain('Sin permiso');
  });

  it('las demás pantallas son páginas vacías con su título', () => {
    for (const [path, title] of [
      ['/tablero', 'Tablero'],
      ['/ejecuciones', 'Ejecuciones'],
      ['/agentes', 'Agentes'],
      ['/skills', 'Skills'],
      ['/proyectos', 'Proyectos'],
      ['/runners', 'Runners'],
      ['/secretos', 'Secretos'],
      ['/ajustes', 'Ajustes'],
    ] as const) {
      const html = render(path, session('admin'));
      expect(html).toContain(`<h1>${title}</h1>`);
      expect(html).toContain('todavía no tiene contenido');
    }
  });

  it('una dirección desconocida muestra "no encontrada" dentro del panel', () => {
    const html = render('/no-existe', session('lector'));

    expect(html).toContain('Página no encontrada');
    expect(html).toMatch(link('Tablero'));
  });
});
