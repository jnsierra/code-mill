import type { SessionResponse, UserRole } from '@code-mill/core';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App.js';
import { ProblemList, checkDraft, formatDefinition } from './pages/FlowsPage.js';
import { Timeline } from './pages/RunsPage.js';
import { SESSION_KEY, SESSION_NOTICE_KEY, createPanelQueryClient } from './session.js';
import { TEST_PROJECT, testKey } from './test-project.js';

const SESSION_PROJECT = TEST_PROJECT.id;
const OTHER_PROJECT = '9d3c1b7a-6f0e-4c11-8a55-0e2b7c4d9f02';
/** Raíz de las pantallas del proyecto de la sesión. */
const P = `/p/${SESSION_PROJECT}`;

/**
 * Sesión de alguien con ese rol en su único proyecto. `admin` es además superadmin, salvo que se
 * diga que no: así se distingue al admin de un proyecto de quien administra lo global.
 */
function session(role: UserRole, isSuperadmin = role === 'admin'): SessionResponse {
  return {
    user: {
      id: '7f1f0a3e-8d4c-4a57-9d0e-2a4a6a3a9b10',
      email: `${role}@example.com`,
      name: `Persona ${role}`,
      isSuperadmin,
      active: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    projects: [{ id: SESSION_PROJECT, name: TEST_PROJECT.name, active: true, role }],
    csrfToken: 'token',
    expiresAt: new Date(Date.now() + 60_000),
  };
}

/** La misma persona, además con otro rol en un segundo proyecto. */
function sessionInTwo(role: UserRole, otherRole: UserRole): SessionResponse {
  const base = session(role, false);
  return {
    ...base,
    projects: [
      ...base.projects,
      { id: OTHER_PROJECT, name: 'otro-proyecto', active: true, role: otherRole },
    ],
  };
}

/** Datos que no son de ningún proyecto: su clave no lleva el proyecto. */
const GLOBAL_DATA = ['projects', 'users', 'runners', 'settings'];

/**
 * Pinta el panel en `path` con la sesión dada (`null`: sin sesión; `undefined`: aún no se sabe).
 * Las claves de `seed` se escriben sin proyecto: las de datos de un proyecto se guardan bajo el
 * proyecto de la sesión, con el mismo constructor de claves que usan las pantallas.
 */
function render(
  path: string,
  data?: SessionResponse | null,
  notice?: 'expired',
  seed: [readonly unknown[], unknown][] = [],
) {
  const client = createPanelQueryClient();
  for (const [key, value] of seed) {
    client.setQueryData(GLOBAL_DATA.includes(String(key[0])) ? key : testKey(...key), value);
  }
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

const PROJECT_LABELS = [
  'Tablero',
  'Ejecuciones',
  'Agentes',
  'Flujos',
  'Skills',
  'Secretos',
  'Miembros',
  'Ajustes del proyecto',
];
/** Las que solo ve el admin del proyecto. */
const ADMIN_ONLY_LABELS = ['Secretos', 'Miembros'];
const GLOBAL_LABELS = ['Proyectos', 'Usuarios', 'Runners', 'Ajustes globales'];
/** El enlace de una pantalla en la barra lateral, con su destino. */
const link = (label: string, href?: string) =>
  new RegExp(
    `<a[^>]*class="nav-link[^>]*${href === undefined ? '' : `href="${href}"`}[^>]*>(?:<svg.*?</svg>)?<span>${label}</span></a>`,
  );
/** La opción elegida del selector de proyecto. */
const selected = (projectId: string, name: string) =>
  new RegExp(`<option value="${projectId}" selected="">${name}</option>`);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('App', () => {
  it('mientras no se sabe si hay sesión no muestra ni el panel ni el formulario', () => {
    const html = render(`${P}/tablero`);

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
    expect(render(`${P}/tablero`, null, 'expired')).toContain('Tu sesión terminó');
  });

  it('el superadmin ve las pantallas del proyecto y las globales', () => {
    const html = render(`${P}/tablero`, session('admin'));

    for (const label of [...PROJECT_LABELS, ...GLOBAL_LABELS]) expect(html).toMatch(link(label));
    expect(html).toContain('Persona admin');
    expect(html).toContain('superadmin');
    expect(html).toContain('Cerrar sesión');
  });

  it('las pantallas del proyecto enlazan dentro de /p/<proyecto>; las globales, fuera', () => {
    const html = render(`${P}/tablero`, session('admin'));

    expect(html).toMatch(link('Agentes', `${P}/agentes`));
    expect(html).toMatch(link('Ajustes del proyecto', `${P}/ajustes`));
    expect(html).toMatch(link('Ajustes globales', '/ajustes'));
    expect(html).toMatch(link('Runners', '/runners'));
    expect(html).toContain('aria-label="Secciones globales"');
  });

  it('el admin de un proyecto ve Secretos y los ajustes de su proyecto, pero nada global', () => {
    const html = render(`${P}/tablero`, session('admin', false));

    for (const label of PROJECT_LABELS) expect(html).toMatch(link(label));
    for (const label of GLOBAL_LABELS) expect(html).not.toMatch(link(label));
    expect(html).not.toContain('Secciones globales');
    for (const path of ['/usuarios', '/runners', '/ajustes']) {
      const denied = render(path, session('admin', false));
      expect(denied).toContain('Sin permiso');
      expect(denied).toContain('solo la ve un superadmin');
      expect(denied).not.toContain('Nuevo usuario');
      expect(denied).not.toContain('Crear runner');
    }
    // En la barra, su rol en el proyecto actual.
    expect(html).toContain(
      '<span class="badge outline" title="Tu rol en este proyecto">admin</span>',
    );
  });

  it.each(['operador', 'lector'] as const)('%s no ve Secretos ni nada global', (role) => {
    const html = render(`${P}/tablero`, session(role));

    for (const label of PROJECT_LABELS.filter((item) => !ADMIN_ONLY_LABELS.includes(item))) {
      expect(html).toMatch(link(label));
    }
    for (const label of [...ADMIN_ONLY_LABELS, ...GLOBAL_LABELS]) {
      expect(html).not.toMatch(link(label));
    }
  });

  it.each(['operador', 'lector'] as const)(
    '%s no entra a Secretos ni a lo global escribiendo la dirección',
    (role) => {
      for (const path of ['/usuarios', `${P}/secretos`, '/ajustes', '/runners']) {
        const html = render(path, session(role));
        expect(html).toContain('Sin permiso');
        expect(html).not.toContain('Nuevo usuario');
        expect(html).not.toContain('Nuevo secreto');
      }
      // El motivo nombra el proyecto y el rol que la persona tiene en él.
      expect(render(`${P}/secretos`, session(role))).toContain(
        `Tu rol en <!-- -->${TEST_PROJECT.name}<!-- --> (<!-- -->${role}<!-- -->) no puede ver`,
      );
    },
  );

  it('el superadmin entra a Usuarios', () => {
    const html = render('/usuarios', session('admin'));

    expect(html).toContain('Nuevo usuario');
    expect(html).not.toContain('Sin permiso');
  });

  it('Tablero, Ejecuciones y los dos Ajustes tienen contenido propio', () => {
    for (const [path, title] of [
      [`${P}/tablero`, '<h1>Tablero</h1>'],
      [`${P}/ejecuciones`, '<h1>Ejecuciones</h1>'],
      [`${P}/ajustes`, '<h1>Ajustes del proyecto</h1>'],
      ['/ajustes', '<h1>Ajustes</h1>'],
    ] as const) {
      const html = render(path, session('admin'));
      expect(html).toContain(title);
      expect(html).not.toContain('todavía no tiene contenido');
      expect(html).not.toContain('Página no encontrada');
    }
  });

  it('solo operador y admin ven "Nueva ejecución"', () => {
    const list = render(`${P}/ejecuciones`, session('lector'));
    expect(list).toContain('<h1>Ejecuciones</h1>');
    expect(list).not.toContain('Nueva ejecución');
    expect(render(`${P}/ejecuciones`, session('operador'))).toContain('Nueva ejecución');
    expect(render(`${P}/ejecuciones/nueva`, session('lector'))).toContain('Sin permiso');
    expect(render(`${P}/ejecuciones/nueva`, session('operador'))).toContain('Lanzar');
  });

  it('una dirección desconocida muestra "no encontrada" dentro del panel', () => {
    for (const path of ['/no-existe', `${P}/no-existe`]) {
      const html = render(path, session('lector'));

      expect(html).toContain('Página no encontrada');
      expect(html).toMatch(link('Tablero'));
    }
  });

  describe('selector de proyecto', () => {
    it('ofrece los proyectos de la persona y marca el de la dirección', () => {
      const html = render(`/p/${OTHER_PROJECT}/agentes`, sessionInTwo('admin', 'lector'));

      expect(html).toContain('class="project-switch"');
      expect(html).toMatch(selected(OTHER_PROJECT, 'otro-proyecto'));
      expect(html).toContain(`<option value="${SESSION_PROJECT}">${TEST_PROJECT.name}</option>`);
      // Toda la navegación es del proyecto de la dirección.
      expect(html).toMatch(link('Agentes', `/p/${OTHER_PROJECT}/agentes`));
      expect(html).not.toContain(`href="${P}/agentes"`);
    });

    it('la navegación sale del rol en el proyecto actual, no del de otro', () => {
      // Admin en el de la sesión, lector en el otro.
      const person = sessionInTwo('admin', 'lector');

      const own = render(`${P}/tablero`, person);
      expect(own).toMatch(link('Secretos', `${P}/secretos`));
      expect(own).toContain('title="Tu rol en este proyecto">admin</span>');

      const other = render(`/p/${OTHER_PROJECT}/tablero`, person);
      expect(other).toMatch(link('Tablero', `/p/${OTHER_PROJECT}/tablero`));
      expect(other).not.toMatch(link('Secretos'));
      expect(other).toContain('title="Tu rol en este proyecto">lector</span>');
      expect(render(`/p/${OTHER_PROJECT}/secretos`, person)).toContain('Sin permiso');
      expect(render(`${P}/secretos`, person)).not.toContain('Sin permiso');
    });

    it('marca los proyectos inactivos', () => {
      const person = sessionInTwo('lector', 'lector');
      const html = render(`${P}/tablero`, {
        ...person,
        projects: person.projects.map((project) =>
          project.id === OTHER_PROJECT ? { ...project, active: false } : project,
        ),
      });

      expect(html).toContain(`<option value="${OTHER_PROJECT}">otro-proyecto (inactivo)</option>`);
    });

    it('en una pantalla global el proyecto actual es el último que se abrió', () => {
      const person = { ...sessionInTwo('admin', 'admin'), user: session('admin').user };

      // Sin nada recordado, el primero de la lista.
      const first = render('/runners', person);
      expect(first).toMatch(selected(SESSION_PROJECT, TEST_PROJECT.name));
      expect(first).toMatch(link('Tablero', `${P}/tablero`));

      vi.stubGlobal('localStorage', { getItem: () => OTHER_PROJECT, setItem: () => undefined });
      const remembered = render('/runners', person);
      expect(remembered).toMatch(selected(OTHER_PROJECT, 'otro-proyecto'));
      expect(remembered).toMatch(link('Tablero', `/p/${OTHER_PROJECT}/tablero`));
      expect(remembered).toContain('<h1>Runners</h1>');
    });

    it('un proyecto que no es de la persona no se pinta: ni su pantalla ni su navegación', () => {
      // La puerta redirige al primero disponible (`resolveProject`, probado aparte); lo que aquí
      // se ve es que nada del panel queda apuntando al proyecto ajeno.
      const html = render(`/p/${OTHER_PROJECT}/agentes`, session('admin', false));

      expect(html).not.toContain('<h1>Agentes</h1>');
      expect(html).not.toContain(OTHER_PROJECT);
      expect(html).toMatch(selected(SESSION_PROJECT, TEST_PROJECT.name));
      expect(html).toMatch(link('Agentes', `${P}/agentes`));
    });
  });

  it('la lista de agentes distingue los de sistema', () => {
    const agent = (id: string, name: string) => ({
      id,
      name,
      description: '',
      active: true,
      version: 1,
      engine: 'claude',
      model: 'sonnet',
      skillCount: 0,
      slackConfigured: false,
      flowName: null,
    });
    const html = render(`${P}/agentes`, session('lector'), undefined, [
      [
        ['agents'],
        {
          agents: [
            agent('44444444-4444-4444-8444-444444444441', 'agente-question'),
            agent('44444444-4444-4444-8444-444444444442', 'mejorador-de-skills'),
            agent('44444444-4444-4444-8444-444444444443', 'analista-de-corridas'),
          ],
        },
      ],
    ]);

    expect(html).toContain('agente-question');
    expect(html.match(/>de sistema<\/span>/g)).toHaveLength(2);
  });

  it('en el tablero, lo global (pausa y runners) solo se le ofrece a un superadmin', () => {
    const dashboard = {
      paused: true,
      maxConcurrentRuns: 2,
      active: [],
      queued: [],
      queuedCount: 0,
      runners: [],
      today: { runs: 0, succeeded: 0, failed: 0, costUsd: 0 },
    };
    // La clave del tablero lleva la medianoche local de hoy, como en `useDashboard`.
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    const board = (person: SessionResponse) =>
      render(`${P}/tablero`, person, undefined, [[['dashboard', since.toISOString()], dashboard]]);

    const admin = board(session('admin', false));
    expect(admin).toContain('La fábrica está en pausa.');
    expect(admin).not.toContain('Ir a Ajustes globales');
    expect(admin).toContain('Los da de alta un superadmin.');
    expect(admin).not.toContain('href="/runners"');

    const root = board(session('admin'));
    expect(root).toContain('Ir a Ajustes globales');
    expect(root).toContain('Crea uno en');
  });

  describe('sin proyectos', () => {
    it('quien no tiene ninguno ve un mensaje claro y ninguna pantalla', () => {
      for (const path of ['/', `${P}/tablero`, '/tablero', '/proyectos']) {
        const html = render(path, { ...session('lector'), projects: [] });

        expect(html).not.toContain('nav-link');
        expect(html).not.toContain('project-switch');
        expect(html).not.toContain('<h1>Tablero</h1>');
        expect(html).toContain('Cerrar sesión');
      }
      const home = render('/', { ...session('lector'), projects: [] });
      expect(home).toContain('class="empty"');
      expect(home).toContain('Todavía no tienes proyectos asignados');
      expect(home).toContain('Pídele a un administrador que te agregue a uno.');
    });

    it('un superadmin sin proyectos solo ve lo global, y ahí puede crear el primero', () => {
      const person = { ...session('admin'), projects: [] };
      const html = render('/proyectos', person, undefined, [[['projects'], { projects: [] }]]);

      for (const label of GLOBAL_LABELS) expect(html).toMatch(link(label));
      for (const label of PROJECT_LABELS) expect(html).not.toMatch(link(label));
      expect(html).not.toContain('project-switch');
      expect(html).toContain('Todavía no hay proyectos');
      expect(html).toContain('Nuevo proyecto');
      // Una dirección vieja de proyecto no lo deja en una pantalla rota.
      expect(render('/agentes', person)).toContain('Todavía no hay proyectos');
    });
  });

  describe('proyectos y skills', () => {
    const now = new Date();
    const projects = {
      projects: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'ejemplo',
          defaultEngine: 'claude',
          allowedNetworkHosts: [],
          active: true,
          createdAt: now,
          updatedAt: now,
          slackChannelCount: 1,
          slackUserCount: 2,
          repoCount: 3,
          defaultRepo: {
            name: 'backend',
            repoUrl: 'https://github.com/octocat/Hello-World.git',
            defaultBranch: 'master',
          },
        },
      ],
    };
    const skills = {
      skills: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          name: 'explorar-repo',
          description: 'Recorre un repositorio.',
          createdAt: now,
          updatedAt: now,
          latestVersion: 3,
          agentCount: 1,
        },
      ],
    };
    const projectDetail = {
      project: {
        ...projects.projects[0],
        id: SESSION_PROJECT,
        name: TEST_PROJECT.name,
        gitAuthorName: 'code-mill',
        gitAuthorEmail: 'code-mill@localhost',
        engineProfile: 'banco',
      },
      repos: [
        {
          id: '77777777-7777-4777-8777-777777777771',
          projectId: SESSION_PROJECT,
          name: 'backend',
          kind: 'work',
          repoUrl: 'https://github.com/octocat/Hello-World.git',
          defaultBranch: 'master',
          forbiddenBranches: [],
          protectedPaths: ['.github/'],
          forbiddenCommitPrefixes: [],
          gitAccount: null,
          isDefault: true,
          active: true,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: '77777777-7777-4777-8777-777777777772',
          projectId: SESSION_PROJECT,
          name: 'web',
          kind: 'work',
          repoUrl: 'git@github.com:octocat/web.git',
          defaultBranch: 'develop',
          forbiddenBranches: ['release'],
          protectedPaths: ['.github/'],
          forbiddenCommitPrefixes: [],
          gitAccount: 'banco',
          isDefault: false,
          active: true,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: '77777777-7777-4777-8777-777777777773',
          projectId: SESSION_PROJECT,
          name: 'design-system',
          kind: 'reference',
          repoUrl: 'git@github.com:octocat/design-system.git',
          defaultBranch: 'main',
          forbiddenBranches: [],
          protectedPaths: ['.github/'],
          forbiddenCommitPrefixes: [],
          gitAccount: 'personal',
          isDefault: false,
          active: true,
          createdAt: now,
          updatedAt: now,
        },
      ],
      slackChannels: [
        {
          id: '66666666-6666-4666-8666-666666666661',
          projectId: SESSION_PROJECT,
          slackChannelId: 'C0123ABCDEF',
          name: 'pedidos',
          createdAt: now,
        },
      ],
      slackUsers: [
        {
          id: '66666666-6666-4666-8666-666666666662',
          projectId: SESSION_PROJECT,
          slackUserId: 'U0123ABCDEF',
          name: null,
          createdAt: now,
        },
      ],
    };
    const seed: [readonly unknown[], unknown][] = [
      [['projects'], projects],
      [['skills'], skills],
      [['project'], projectDetail],
    ];

    it.each(['operador', 'lector'] as const)(
      '%s ve las skills sin botones para cambiarlas',
      (role) => {
        const skillsHtml = render(`${P}/skills`, session(role), undefined, seed);
        expect(skillsHtml).toContain('explorar-repo');
        expect(skillsHtml).toContain('Recorre un repositorio.');
        expect(skillsHtml).not.toContain('Nueva skill');
        expect(skillsHtml).not.toContain('Importar zip');
        expect(render(`${P}/skills/nueva`, session(role))).toContain('Sin permiso');
      },
    );

    it('el admin del proyecto ve los botones y los formularios de skills', () => {
      expect(render(`${P}/skills`, session('admin', false), undefined, seed)).toContain(
        'Importar zip',
      );
      expect(render(`${P}/skills/nueva`, session('admin', false))).toContain('Frontmatter válido');
    });

    it('la lista global de proyectos es de un superadmin, y cada proyecto lleva a sus ajustes', () => {
      const html = render('/proyectos', session('admin'), undefined, seed);

      expect(html).toContain('<h1>Proyectos</h1>');
      expect(html).toContain('Nuevo proyecto');
      expect(html).toContain('<th>Branch base</th>');
      // El repo principal y cuántos repos más tiene el proyecto.
      expect(html).toContain('<th>Repo principal</th>');
      expect(html).toContain('https://github.com/octocat/Hello-World.git');
      expect(html).toContain('y 2 más');
      expect(html).toContain(
        `<a title="Ajustes de ejemplo" href="/p/${projects.projects[0]?.id ?? ''}/ajustes"`,
      );
      expect(render('/proyectos/nuevo', session('admin'))).toContain('URL del repo');
    });

    it('quien no es superadmin no ve la lista global ni crea proyectos, aunque sea admin del suyo', () => {
      for (const role of ['admin', 'operador', 'lector'] as const) {
        const person = { ...session(role, false), projects: [] };
        // Sin proyecto no hay a dónde llevarlo: se queda sin permiso, y sin la lista.
        const html = render('/proyectos', person, undefined, seed);
        expect(html).toContain('Sin permiso');
        expect(html).not.toContain('ejemplo');
        expect(html).not.toContain('Nuevo proyecto');
        const form = render('/proyectos/nuevo', person);
        expect(form).toContain('Sin permiso');
        expect(form).not.toContain('URL del repo');
      }
      // Con proyecto, /proyectos lo lleva a sus ajustes (`legacyRedirect`): tampoco pinta la lista.
      const withProject = render('/proyectos', session('admin', false), undefined, seed);
      expect(withProject).toMatch(link('Tablero', `${P}/tablero`));
      expect(withProject).toContain('Cerrar sesión');
      expect(withProject).not.toContain('Nuevo proyecto');
      expect(withProject).not.toContain('<h1>Proyectos</h1>');
    });

    it('la lista y el alta de proyectos avisan de que registrar es confiar en el contenido', () => {
      const notice = 'Registrar un proyecto es confiar en su contenido.';
      expect(render('/proyectos', session('admin'), undefined, seed)).toContain(notice);
      expect(render('/proyectos/nuevo', session('admin'))).toContain(notice);
    });

    it('el alta de un proyecto presenta su repo principal, con su branch base y las barreras del push', () => {
      const form = render('/proyectos/nuevo', session('admin'));
      // El repo principal nace con un nombre propuesto y sin selector de tipo: es de trabajo.
      expect(form).toContain('Repo principal');
      expect(form).toMatch(/<input[^>]*placeholder="backend"[^>]*value="principal"/);
      expect(form).not.toContain('>referencia</option>');
      for (const label of [
        'Nombre del repo',
        'Cuenta de git (perfil del runner)',
        'Branch base',
        'Branches prohibidos',
        'Rutas protegidas',
        'Prefijos de commit prohibidos',
        'Perfil de IA del runner',
      ]) {
        expect(form).toContain(label);
      }
      expect(form).not.toContain('Rama por defecto');
      // Un proyecto nuevo propone proteger .github/.
      expect(form).toMatch(/<textarea[^>]*>\.github\/<\/textarea>/);
      // Y el autor por defecto de los commits del agente.
      expect(form).toContain('Autor de los commits');
      expect(form).toMatch(/<input[^>]*value="code-mill"/);
      expect(form).toMatch(/<input[^>]*value="code-mill@localhost"/);
    });

    describe('ajustes del proyecto', () => {
      const path = `${P}/ajustes`;
      const saveButton = 'Guardar cambios';
      const addChannel = '<form class="inline-form" aria-label="Canales de Slack asociados"';
      const addUser = '<form class="inline-form" aria-label="Usuarios de Slack permitidos"';

      it('muestra los datos del proyecto actual, su perfil de IA, sus canales y sus usuarios', () => {
        const html = render(path, session('lector'), undefined, seed);

        expect(html).toContain('<h1>Ajustes del proyecto');
        expect(html).toContain(TEST_PROJECT.name);
        expect(html).toContain('Perfil de IA del runner');
        expect(html).toMatch(/<input[^>]*placeholder="banco"[^>]*value="banco"/);
        expect(html).toContain('C0123ABCDEF');
        expect(html).toContain('pedidos');
        expect(html).toContain('U0123ABCDEF');
      });

      it('un superadmin cambia los datos, activa o desactiva y cambia Slack', () => {
        const html = render(path, session('admin'), undefined, seed);

        expect(html).toContain(saveButton);
        expect(html).toContain('>Desactivar</button>');
        expect(html).toContain(addChannel);
        expect(html).toContain(addUser);
        expect(html).not.toContain('los cambia un superadmin');
        expect(html).not.toMatch(/<fieldset disabled=""/);
      });

      it('el admin del proyecto cambia canales y usuarios de Slack, y ve los datos de solo lectura', () => {
        const html = render(path, session('admin', false), undefined, seed);

        expect(html).toContain(addChannel);
        expect(html).toContain(addUser);
        expect(html).toContain('aria-label="Quitar C0123ABCDEF"');
        // Los datos los guarda una ruta global de superadmin: aquí no se ofrecen.
        expect(html).toContain('los cambia un superadmin');
        expect(html).toMatch(/<fieldset disabled="" class="stack">/);
        expect(html).not.toContain(saveButton);
        expect(html).not.toContain('>Desactivar</button>');
      });

      it.each(['operador', 'lector'] as const)('%s lo ve todo de solo lectura', (role) => {
        const html = render(path, session(role), undefined, seed);

        expect(html).toContain('C0123ABCDEF');
        expect(html).toContain('los cambia un superadmin');
        expect(html).not.toContain(saveButton);
        expect(html).not.toContain(addChannel);
        expect(html).not.toContain(addUser);
        expect(html).not.toContain('aria-label="Quitar C0123ABCDEF"');
      });

      it('el permiso es el del proyecto que se edita, no el de otro proyecto de la persona', () => {
        // Admin en el otro proyecto, lector en este: aquí no cambia Slack.
        const person = sessionInTwo('lector', 'admin');
        const html = render(path, person, undefined, seed);

        expect(html).toContain('C0123ABCDEF');
        expect(html).not.toContain(addChannel);
        expect(html).not.toContain('aria-label="Quitar C0123ABCDEF"');
      });

      describe('repos', () => {
        const panel = (html: string) => {
          const start = html.indexOf('id="panel-repos"');
          return html.slice(start, html.indexOf('id="panel-canales"'));
        };

        it('lista los repos del proyecto, con su uso, su branch base y su cuenta de git', () => {
          const html = render(path, session('lector'), undefined, seed);
          const repos = panel(html);

          expect(html).toContain('id="tab-repos"');
          for (const text of [
            '<span class="mono">backend</span> <span class="badge ok">principal</span>',
            '<span class="badge outline">trabajo</span>',
            '<span class="badge outline">referencia</span>',
            'git@github.com:octocat/web.git',
            '<span class="mono">develop</span>',
            '<span class="mono">banco</span>',
            'la del host',
            'design-system',
          ]) {
            expect(repos, text).toContain(text);
          }
          // Los datos del repo ya no están en el formulario del proyecto.
          const datos = html.slice(
            html.indexOf('id="panel-datos"'),
            html.indexOf('id="panel-repos"'),
          );
          expect(datos).not.toContain('URL del repo');
          expect(datos).not.toContain('Branches prohibidos');
        });

        it('un superadmin agrega, edita, desactiva y elige el principal', () => {
          const repos = panel(render(path, session('admin'), undefined, seed));

          expect(repos).toContain('Agregar repo');
          expect(repos).toContain('aria-label="Editar backend"');
          // Solo un repo de trabajo activo que no es el principal puede pasar a serlo.
          expect(repos.match(/Hacer principal/g)).toHaveLength(1);
          // El principal no se desactiva: antes se elige otro.
          expect(repos.match(/>Desactivar<\/button>/g)).toHaveLength(2);
          expect(repos).not.toContain('Los repos los cambia un superadmin');
        });

        it.each(['admin', 'operador', 'lector'] as const)(
          '%s del proyecto los ve de solo lectura',
          (role) => {
            const repos = panel(render(path, session(role, false), undefined, seed));

            expect(repos).toContain('git@github.com:octocat/web.git');
            expect(repos).toContain('Los repos los cambia un superadmin');
            for (const action of ['Agregar repo', 'Hacer principal', 'aria-label="Editar']) {
              expect(repos).not.toContain(action);
            }
          },
        );
      });

      it('mientras llegan los datos muestra la carga, no una pantalla rota', () => {
        const html = render(path, session('admin', false));
        expect(html).toContain('<h1>Ajustes del proyecto</h1>');
        expect(html).toContain('aria-busy="true"');
      });

      describe('traer de otro proyecto', () => {
        const tab = 'id="tab-clonar"';

        it('el admin del proyecto elige el origen entre sus otros proyectos, con cualquier rol en ellos', () => {
          // Admin aquí y solo lector en el otro: le basta para copiar de allá.
          const html = render(path, sessionInTwo('admin', 'lector'), undefined, seed);

          expect(html).toContain(tab);
          expect(html).toContain('Traer de otro proyecto');
          expect(html).toContain('Nunca se copia un secreto');
          expect(html).toContain(`<option value="${OTHER_PROJECT}">otro-proyecto</option>`);
          // El proyecto actual no se ofrece como origen de sí mismo (sí está en el selector de arriba).
          const panel = html.slice(html.indexOf('id="panel-clonar"'));
          expect(panel).not.toContain(`<option value="${SESSION_PROJECT}"`);
          // Hasta elegir el origen no hay nada que enviar.
          expect(panel).not.toContain('a este proyecto</button>');
        });

        it('quien no tiene otro proyecto lo ve explicado, no un selector vacío', () => {
          const html = render(path, session('admin', false), undefined, seed);

          expect(html).toContain(tab);
          expect(html).toContain('No tienes otro proyecto del que copiar');
          expect(html).not.toContain('Proyecto de origen');
        });

        it.each([
          ['operador', sessionInTwo('operador', 'admin')],
          ['lector', sessionInTwo('lector', 'admin')],
        ] as const)('%s de este proyecto no la ve, aunque administre otro', (_role, person) => {
          const html = render(path, person, undefined, seed);

          expect(html).toContain('<h1>Ajustes del proyecto');
          expect(html).not.toContain(tab);
          expect(html).not.toContain('Traer de otro proyecto');
        });
      });
    });
  });

  describe('miembros', () => {
    const path = `${P}/miembros`;
    const me = session('admin').user;
    const member = (userId: string, email: string, role: UserRole, active = true) => ({
      userId,
      email,
      name: `Nombre de ${email}`,
      active,
      role,
      createdAt: new Date(),
    });
    const OTHER_ADMIN = member('11111111-1111-4111-8111-111111111111', 'otra@example.com', 'admin');
    const OPERATOR = member('22222222-2222-4222-8222-222222222222', 'ope@example.com', 'operador');
    const GONE = member(
      '33333333-3333-4333-8333-333333333333',
      'baja@example.com',
      'lector',
      false,
    );
    const seedOf = (...others: ReturnType<typeof member>[]): [readonly unknown[], unknown][] => [
      [['members'], { members: [member(me.id, me.email, 'admin'), ...others] }],
    ];
    const roleSelect = (email: string) =>
      new RegExp(`<select[^>]*aria-label="Rol de ${email.replace('.', '\\.')}"[^>]*>`);

    it('el admin del proyecto ve a los miembros con su rol y puede agregar por correo', () => {
      const html = render(path, session('admin', false), undefined, seedOf(OPERATOR, GONE));

      expect(html).toContain('<h1>Miembros</h1>');
      expect(html).toContain(TEST_PROJECT.name);
      expect(html).toContain('aria-label="Agregar miembro"');
      expect(html).toContain('Correo de su cuenta');
      for (const email of [me.email, OPERATOR.email, GONE.email]) expect(html).toContain(email);
      expect(html).toContain('(tú)');
      expect(html).toMatch(roleSelect(OPERATOR.email));
      // El rol vigente de cada quien, marcado en su selector.
      expect(html).toMatch(
        /aria-label="Rol de ope@example\.com"[^>]*>(?:<option[^>]*>[a-z]+<\/option>)*<option value="operador" selected="">/,
      );
      // Una cuenta desactivada sigue siendo miembro, y se ve que lo está.
      expect(html).toContain('<span class="badge off">desactivada</span>');
    });

    it('al último admin no se le ofrece bajarse ni quitarse', () => {
      const alone = render(path, session('admin', false), undefined, seedOf(OPERATOR));
      const mine = alone.slice(alone.indexOf('(tú)'), alone.indexOf(OPERATOR.email));
      expect(mine).toContain('último admin');
      expect(mine).toMatch(/<select[^>]*disabled=""/);
      expect(mine).toMatch(/<button[^>]*disabled=""[^>]*>Quitar<\/button>/);
      // Al operador sí.
      const theirs = alone.slice(alone.indexOf(OPERATOR.email));
      expect(theirs).not.toMatch(/<select[^>]*disabled=""/);

      // Con dos admins, ninguno está bloqueado.
      const two = render(path, session('admin', false), undefined, seedOf(OTHER_ADMIN));
      expect(two).not.toContain('último admin');
      expect(two.slice(two.indexOf('<table'))).not.toContain('disabled=""');
    });

    it('un proyecto sin miembros lo dice: solo entra un superadmin', () => {
      const html = render(path, session('admin'), undefined, [[['members'], { members: [] }]]);
      expect(html).toContain('Este proyecto todavía no tiene miembros');
      expect(html).toContain('aria-label="Agregar miembro"');
    });

    it.each(['operador', 'lector'] as const)('%s no entra, ni escribiendo la dirección', (role) => {
      const html = render(path, session(role), undefined, seedOf(OPERATOR));
      expect(html).toContain('Sin permiso');
      expect(html).not.toContain('Agregar miembro');
      expect(html).not.toContain(OPERATOR.email);
    });

    it('el rol que cuenta es el de este proyecto: admin de otro no administra los miembros de este', () => {
      const html = render(path, sessionInTwo('operador', 'admin'), undefined, seedOf(OPERATOR));
      expect(html).toContain('Sin permiso');
      expect(html).not.toMatch(link('Miembros'));
      // En el proyecto donde sí es admin, la pantalla está en su navegación.
      const other = render(`/p/${OTHER_PROJECT}/tablero`, sessionInTwo('operador', 'admin'));
      expect(other).toMatch(link('Miembros', `/p/${OTHER_PROJECT}/miembros`));
    });
  });

  it('Usuarios explica que una cuenta nueva no tiene proyectos y dónde se le dan', () => {
    const html = render('/usuarios', session('admin'), undefined, [[['users'], { users: [] }]]);
    expect(html).toContain('Una cuenta nueva no pertenece a ningún proyecto');
    expect(html).toContain('Miembros');
  });

  it('Usuarios ofrece restablecer la contraseña de cada usuario', () => {
    const now = new Date();
    const user = {
      id: '66666666-6666-4666-8666-666666666666',
      email: 'ana@example.com',
      name: 'Ana',
      isSuperadmin: false,
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    const html = render('/usuarios', session('admin'), undefined, [[['users'], { users: [user] }]]);
    expect(html).toContain('Restablecer contraseña');
  });

  describe('flujos', () => {
    const now = new Date();
    const flowId = '55555555-5555-4555-8555-555555555555';
    const agentId = '44444444-4444-4444-8444-444444444444';
    const flow = {
      id: flowId,
      name: 'flujo-de-ayuda',
      description: 'Responde dudas.',
      active: true,
      createdAt: now,
      updatedAt: now,
    };
    const definition = {
      steps: [
        {
          key: 'responder',
          name: 'Responder el pedido',
          type: 'agent',
          config: { agent: 'agente-question', repoAccess: 'write' },
          inputs: { request: true, outputs: [], files: [] },
          next: ['entregar'],
        },
        { key: 'entregar', name: '', type: 'delivery', config: { kind: 'branch' }, next: [] },
      ],
    };
    const agents = {
      agents: [
        {
          id: agentId,
          name: 'agente-question',
          description: '',
          active: true,
          version: 1,
          engine: 'claude',
          model: 'sonnet',
          skillCount: 0,
          slackConfigured: false,
          flowName: 'flujo-de-ayuda',
        },
      ],
    };
    const version = { id: flowId, version: 2, createdAt: now, createdByEmail: 'admin@example.com' };
    const detail = (changes: object = {}) => ({
      flow,
      current: { ...version, definition },
      versions: [
        { ...version, stepCount: 2 },
        { ...version, id: agentId, version: 1, stepCount: 1 },
      ],
      agents: [{ id: agentId, name: 'agente-question', active: true }],
      problems: [],
      ...changes,
    });
    const seed = (changes: object = {}): [readonly unknown[], unknown][] => [
      [['flows'], { flows: [{ ...flow, latestVersion: 2, stepCount: 2, agentCount: 1 }] }],
      [['flows', flowId], detail(changes)],
      [['agents'], agents],
    ];

    it('la lista muestra versión, pasos y estado, y dice cómo se lanza un flujo', () => {
      const html = render(`${P}/flujos`, session('lector'), undefined, seed());

      expect(html).toContain('<h1>Flujos</h1>');
      expect(html).toContain('flujo-de-ayuda');
      expect(html).toContain('Responde dudas.');
      expect(html).toMatch(/<td>v(<!-- -->)?2<\/td>/);
      expect(html).toContain('Un flujo corre cuando se lanza');
      expect(html).not.toContain('todavía no se ejecutan');
    });

    it.each(['operador', 'lector'] as const)('%s los ve pero no los cambia', (role) => {
      expect(render(`${P}/flujos`, session(role), undefined, seed())).not.toContain('Nuevo flujo');
      expect(render(`${P}/flujos/nuevo`, session(role))).toContain('Sin permiso');

      const html = render(`${P}/flujos/${flowId}`, session(role), undefined, seed());
      expect(html).toContain('Exportar JSON');
      expect(html).toContain('Definición válida: 2 pasos');
      expect(html).not.toContain('Guardar como versión nueva');
      expect(html).not.toContain('Restaurar');
      expect(html).not.toContain('Desactivar flujo');
      expect(html).not.toContain('Importar JSON');
    });

    it('el administrador crea un flujo con el formulario y puede importar un archivo', () => {
      expect(render(`${P}/flujos`, session('admin'), undefined, seed())).toContain('Nuevo flujo');

      const html = render(`${P}/flujos/nuevo`, session('admin'), undefined, seed());
      // Abre en el formulario; el JSON es la vista avanzada.
      expect(html).toMatch(/aria-selected="true"[^>]*>Formulario</);
      expect(html).toContain('JSON (avanzado)');
      expect(html).toContain('Vista previa');
      expect(html).not.toContain('Definición (JSON)');
      expect(html).toContain('aria-label="Pasos del flujo"');
      expect(html).toContain('Agregar paso');
      expect(html).toContain('value="responder"');
      expect(html).toContain('Crear flujo');
      expect(html).toContain('Importar JSON');
      // La plantilla usa un agente que existe: se puede guardar tal cual.
      expect(html).toContain('Definición válida: 2 pasos');
    });

    it('el editor muestra cada problema del validador junto a su campo, y no deja guardar', () => {
      // Sin el agente que cita la plantilla, el validador lo dice junto al selector del agente.
      const html = render(`${P}/flujos/nuevo`, session('admin'), undefined, [
        [['agents'], { agents: [] }],
      ]);

      expect(html).toContain('La definición tiene 1 problema');
      expect(html).toMatch(
        /<select class="mono" aria-invalid="true">.*agente-question<!-- --> \(no existe\).*<\/select><ul class="field-problems" role="alert"><li>El agente &quot;agente-question&quot; no existe.<\/li>/,
      );
      // En la lista de pasos, el paso con problemas lo cuenta.
      expect(html).toContain('aria-label="1 problemas"');
      // Guarda solo el botón: Enter en un campo no crea una versión.
      expect(html).toMatch(/<button type="button" class="button primary" disabled="">Crear flujo/);
      expect(html).not.toContain('type="submit"');
    });

    it('el detalle muestra el formulario de la versión vigente, el historial y los agentes', () => {
      const html = render(`${P}/flujos/${flowId}`, session('admin'), undefined, seed());

      expect(html).toContain('flujo-de-ayuda');
      expect(html).toContain('aria-label="Pasos del flujo"');
      expect(html).toContain('value="responder"');
      expect(html).toContain('Entrega');
      expect(html).toMatch(/<option value="write" selected="">Escribe en el branch/);
      // Lo que hay en el editor es la versión vigente: guardar no crearía nada.
      expect(html).toContain('Sin cambios respecto a la versión vigente.');
      expect(html).toContain('Restaurar');
      expect(html).toContain('(vigente)');
      expect(html).toContain(`/api/p/${SESSION_PROJECT}/flows/${flowId}/export?version=1`);
      expect(html).toContain('Comparar versiones');
      expect(html).toContain('Desactivar flujo');
      expect(html).toContain(`href="${P}/agentes/${agentId}?tab=slack"`);
    });

    it('el detalle avisa si la versión vigente dejó de ser válida', () => {
      const html = render(
        `${P}/flujos/${flowId}`,
        session('lector'),
        undefined,
        seed({
          problems: [
            {
              code: 'inactive_agent',
              step: 'responder',
              field: 'config.agent',
              message: 'El agente "agente-question" está inactivo.',
            },
          ],
        }),
      );

      expect(html).toContain('La versión vigente ya no es válida');
      expect(html).toContain('está inactivo');
    });

    it('la pantalla del agente deja elegir su flujo y la lista lo muestra', () => {
      const info = {
        id: agentId,
        name: 'agente-question',
        description: '',
        active: true,
        slackBotTokenSecret: null,
        slackAppTokenSecret: null,
        flow: { id: flowId, name: 'flujo-de-ayuda', active: false },
        createdAt: now,
        updatedAt: now,
      };
      const current = {
        id: agentId,
        version: 1,
        createdAt: now,
        createdByEmail: null,
        engine: 'claude',
        model: 'sonnet',
        rolePrompt: 'Rol.',
        maxDurationSeconds: 900,
        maxTurns: 40,
        disallowedTools: [],
        mcpServers: [],
        externalApis: [],
        parameters: [],
        skills: [],
      };
      const agentSeed: [readonly unknown[], unknown][] = [
        ...seed(),
        [['agents', agentId], { agent: info, current, versions: [] }],
      ];

      const html = render(`${P}/agentes/${agentId}`, session('admin'), undefined, agentSeed);
      expect(html).toContain('(sin flujo)');
      expect(html).toMatch(
        new RegExp(`<option value="${flowId}" selected="">flujo-de-ayuda</option>`),
      );
      expect(html).toContain(
        'las menciones en Slack lanzan el flujo en vez de una ejecución suelta',
      );
      expect(html).not.toContain('todavía no se ejecutan');

      const list = render(`${P}/agentes`, session('lector'), undefined, agentSeed);
      expect(list).toContain('<th>Flujo</th>');
      expect(list).toContain('flujo-de-ayuda');
    });

    it('la pantalla del agente deja bloquear herramientas, y con Codex dice que no aplican', () => {
      const info = {
        id: agentId,
        name: 'agente-question',
        description: '',
        active: true,
        slackBotTokenSecret: null,
        slackAppTokenSecret: null,
        flow: null,
        createdAt: now,
        updatedAt: now,
      };
      const current = (engine: string) => ({
        id: agentId,
        version: 1,
        createdAt: now,
        createdByEmail: null,
        engine,
        model: 'default',
        rolePrompt: 'Rol.',
        maxDurationSeconds: 900,
        maxTurns: 40,
        disallowedTools: ['Bash', 'WebSearch'],
        mcpServers: [],
        externalApis: [],
        parameters: [],
        skills: [],
      });
      const page = (engine: string) =>
        render(`${P}/agentes/${agentId}`, session('admin'), undefined, [
          ...seed(),
          [['agents', agentId], { agent: info, current: current(engine), versions: [] }],
        ]);

      const claude = page('claude');
      expect(claude).toContain('Herramientas del motor bloqueadas');
      expect(claude).toContain('2 bloqueadas');
      expect(claude).toMatch(/<input type="checkbox" checked=""\/><span class="mono">WebSearch/);
      expect(claude).toMatch(/<input type="checkbox"\/><span class="mono">RemoteTrigger/);
      expect(claude).toMatch(/<input class="mono"[^>]* value="Bash"/);
      expect(claude).not.toContain('Solo aplica a Claude');
      expect(page('codex')).toContain('Solo aplica a Claude');
    });

    it('checkDraft: JSON roto, definición con problemas y agentes aún sin cargar', () => {
      expect(checkDraft('{ roto', [])).toMatchObject({
        definition: null,
        problems: [{ code: 'structure', step: null }],
      });

      const text = formatDefinition(definition);
      const known = [{ name: 'agente-question', active: true }];
      expect(checkDraft(text, known).problems).toEqual([]);
      expect(checkDraft(text, []).problems).toMatchObject([
        { code: 'unknown_agent', step: 'responder' },
      ]);
      // Sin la lista de agentes no se inventa un problema: lo revisará el servidor.
      expect(checkDraft(text, undefined).problems).toEqual([]);
      expect(
        checkDraft(text.replace('"entregar"', '"fantasma"'), undefined).problems,
      ).toMatchObject([
        { code: 'unknown_step', step: 'responder', field: 'next' },
        { code: 'unreachable' },
      ]);
    });

    it('la lista de problemas nombra el paso, el campo y el motivo', () => {
      const html = renderToString(
        <ProblemList
          problems={[
            { code: 'loop', step: 'dos', field: 'next', message: 'Bucle sin máximo.' },
            { code: 'structure', step: null, field: null, message: 'Falta steps.' },
          ]}
        />,
      );

      expect(html).toContain('La definición tiene 2 problemas.');
      expect(html).toContain('>dos</span>');
      expect(html).toContain('next');
      expect(html).toContain('Bucle sin máximo.');
      expect(html).toContain('>flujo</span>');
    });
  });

  describe('ejecuciones que escriben', () => {
    const id = '33333333-3333-4333-8333-333333333333';
    const now = new Date();
    const run = {
      id,
      kind: 'agent',
      recordingTest: null,
      status: 'succeeded',
      origin: 'panel',
      instruction: 'Cambia el README',
      agentId: '44444444-4444-4444-8444-444444444444',
      agentName: 'agente-fabric',
      agentVersion: 2,
      engine: 'claude',
      model: 'sonnet',
      projectId: '11111111-1111-4111-8111-111111111111',
      projectName: 'ejemplo',
      repoAccess: 'write',
      workBranch: 'code-mill/33333333',
      flowRunId: null,
      runnerName: 'mac',
      requestedByEmail: 'operador@example.com',
      attempt: 1,
      error: null,
      costUsd: 0.1,
      createdAt: now,
      claimedAt: now,
      startedAt: now,
      finishedAt: now,
    };
    const detail = (changes: object = {}) =>
      [['runs', id], { run: { ...run, ...changes }, output: null, skills: [], artifacts: [] }] as [
        readonly unknown[],
        unknown,
      ];

    it('al lanzar, el operador puede marcar "Escribe en un branch"', () => {
      const html = render(`${P}/ejecuciones/nueva`, session('operador'));
      expect(html).toContain('Escribe en un branch');
      expect(html).toMatch(/<input type="checkbox"/);
      expect(render(`${P}/ejecuciones/nueva`, session('lector'))).not.toContain(
        'Escribe en un branch',
      );
    });

    it('una grabación se muestra sin agente ni motor, con su prueba, y no se relanza sola', () => {
      const html = render(`${P}/ejecuciones/${id}`, session('operador'), undefined, [
        detail({
          kind: 'recording',
          recordingTest: 'movimientos/lista.yaml',
          agentId: null,
          agentName: null,
          agentVersion: null,
          engine: null,
          model: null,
          repoAccess: 'read',
          workBranch: null,
        }),
      ]);
      expect(html).toContain('Grabación');
      expect(html).toContain('movimientos/lista.yaml');
      expect(html).toContain('Qué se grabó');
      expect(html).not.toContain('Relanzar');
      expect(html).not.toContain('Motor');
      expect(
        render(`${P}/ejecuciones/${id}`, session('operador'), undefined, [detail()]),
      ).toContain('Relanzar');
    });

    it('el detalle muestra el branch con su botón de copiar', () => {
      const html = render(`${P}/ejecuciones/${id}`, session('lector'), undefined, [detail()]);
      expect(html).toContain('Branch en el que escribe');
      expect(html).toContain('code-mill/33333333');
      expect(html).toContain('Copiar branch');
    });

    it('una ejecución de solo lectura sin branch no lo muestra', () => {
      const html = render(`${P}/ejecuciones/${id}`, session('lector'), undefined, [
        detail({ repoAccess: 'read', workBranch: null }),
      ]);
      expect(html).toContain('agente-fabric');
      expect(html).not.toContain('Copiar branch');
    });

    it('la línea de tiempo cuenta qué pasó con el push', () => {
      const branch = 'code-mill/33333333';
      const event = (seq: number, payload: Record<string, unknown>) => ({
        seq,
        type: 'push',
        payload,
        createdAt: now,
      });
      const html = renderToString(
        <Timeline
          follow={false}
          startedAt={now}
          events={[
            event(1, {
              status: 'pushed',
              branch,
              from: null,
              to: 'a'.repeat(40),
              commitCount: 2,
              commits: [
                { sha: 'a'.repeat(40), subject: 'segundo cambio' },
                { sha: 'b'.repeat(40), subject: 'primer cambio' },
              ],
            }),
            event(2, { status: 'unchanged', branch }),
            event(3, { status: 'rejected', branch, reason: 'toca la ruta protegida .github/x' }),
          ]}
        />,
      );
      expect(html).toContain('Push');
      expect(html).toMatch(/2<!-- --> <!-- -->commits|2 commits/);
      expect(html).toContain('aaaaaaaaaa segundo cambio');
      expect(html).toContain('Sin commits nuevos');
      expect(html).toContain('rechazado: <!-- -->toca la ruta protegida .github/x');
    });
  });
  describe('ejecuciones de flujo', () => {
    const now = new Date();
    const id = '66666666-6666-4666-8666-666666666666';
    const runId = '77777777-7777-4777-8777-777777777777';
    const agentId = '44444444-4444-4444-8444-444444444444';
    const flowRun = {
      id,
      status: 'running',
      origin: 'panel',
      instruction: 'El botón de pagar no responde',
      caseTitle: null,
      flowId: '55555555-5555-4555-8555-555555555555',
      flowName: 'flujo-de-desarrollo',
      flowVersion: 3,
      agentId,
      agentName: 'agente-fabric',
      projectId: '11111111-1111-4111-8111-111111111111',
      projectName: 'ejemplo',
      branchName: 'code-mill/66666666',
      requestedByEmail: 'operador@example.com',
      error: null,
      costUsd: 0.35,
      maxCostUsd: 5,
      deadlineAt: new Date(now.getTime() + 3_600_000),
      createdAt: now,
      finishedAt: null,
    };
    const step = (key: string, changes: object = {}) => ({
      key,
      name: '',
      type: 'agent',
      agentName: 'clasificador',
      agentVersion: 2,
      engine: 'claude',
      repoAccess: 'read',
      status: null,
      runId: null,
      runStatus: null,
      costUsd: null,
      input: null,
      output: null,
      error: null,
      waitingUntil: null,
      answeredBySlackUserId: null,
      startedAt: null,
      finishedAt: null,
      files: [] as object[],
      rounds: [] as object[],
      maxRounds: null,
      reviewQuestion: null,
      ...changes,
    });
    const steps = [
      step('clasificar', {
        name: 'Clasificar el pedido',
        status: 'succeeded',
        runId,
        runStatus: 'succeeded',
        costUsd: 0.1,
        output: { tipo: 'bug', resumen: 'No paga' },
        startedAt: now,
        finishedAt: new Date(now.getTime() + 65_000),
      }),
      step('decidir', {
        type: 'condition',
        agentName: null,
        agentVersion: null,
        engine: null,
        repoAccess: null,
        status: 'succeeded',
        output: { value: 'bug', branch: 0, next: ['arreglar'] },
        startedAt: now,
        finishedAt: now,
      }),
      step('arreglar', {
        agentName: 'arreglador',
        engine: 'codex',
        repoAccess: 'write',
        status: 'running',
        runId: agentId,
        runStatus: 'running',
        startedAt: now,
      }),
      step('construir', { agentName: 'constructor', repoAccess: 'write' }),
    ];
    const events = [
      { id: 1, type: 'status', payload: { status: 'running' }, createdAt: now },
      { id: 2, type: 'step', payload: { step: 'clasificar', status: 'succeeded' }, createdAt: now },
    ];
    // La versión del flujo que corrió: de ahí sale el gráfico.
    const definition = {
      steps: [
        {
          key: 'clasificar',
          name: 'Clasificar el pedido',
          type: 'agent',
          config: { agent: 'clasificador', repoAccess: 'read' },
          inputs: { request: true, outputs: [], files: [] },
          next: ['decidir'],
        },
        {
          key: 'decidir',
          name: '',
          type: 'condition',
          config: {
            step: 'clasificar',
            field: 'tipo',
            branches: [{ values: ['bug'], next: ['arreglar'] }],
            otherwise: ['construir'],
          },
        },
        {
          key: 'arreglar',
          name: '',
          type: 'agent',
          config: { agent: 'arreglador', repoAccess: 'write' },
          inputs: { request: true, outputs: [], files: [] },
          next: [],
        },
        {
          key: 'construir',
          name: '',
          type: 'agent',
          config: { agent: 'constructor', repoAccess: 'write' },
          inputs: { request: true, outputs: [], files: [] },
          next: [],
        },
      ],
    };
    const seed = (
      changes: object = {},
      stepList: object[] = steps,
    ): [readonly unknown[], unknown][] => [
      [
        ['flow-runs', id],
        { flowRun: { ...flowRun, ...changes }, steps: stepList, events, pushedRepos: [] },
      ],
      [['flow-runs', 'list', 'limit=100'], { flowRuns: [{ ...flowRun, ...changes }] }],
      [
        ['flows', flowRun.flowId, 'version', flowRun.flowVersion],
        { id: runId, version: 3, createdAt: now, createdByEmail: null, definition },
      ],
    ];
    const agents = (flowName: string | null) =>
      [
        ['agents'],
        {
          agents: [
            {
              id: agentId,
              name: 'agente-fabric',
              description: '',
              active: true,
              version: 2,
              engine: 'claude',
              model: 'sonnet',
              skillCount: 0,
              slackConfigured: false,
              flowName,
            },
          ],
        },
      ] as [readonly unknown[], unknown];

    it('la lista de ejecuciones lleva a las de flujo, y esta las muestra con su estado y costo', () => {
      expect(render(`${P}/ejecuciones`, session('lector'))).toContain('Ejecuciones de flujo');

      const html = render(`${P}/ejecuciones/flujos`, session('lector'), undefined, seed());
      expect(html).toContain('<h1>Ejecuciones de flujo</h1>');
      expect(html).toContain(`href="${P}/ejecuciones/flujos/${id}"`);
      expect(html).toContain('flujo-de-desarrollo');
      expect(html).toContain('US$ 0.3500');
      expect(html).toContain('En curso');
    });

    it('la vista muestra cada paso con su estado, su salida, el costo total, el branch y el enlace a su ejecución', () => {
      const html = render(`${P}/ejecuciones/flujos/${id}`, session('lector'), undefined, seed());

      expect(html).toContain('flujo-de-desarrollo');
      expect(html).toContain('Costo total');
      expect(html).toMatch(/US\$ 0\.3500.*de.*US\$ 5\.00/s);
      expect(html).toContain('Branch del requerimiento');
      expect(html).toContain('code-mill/66666666');
      expect(html).toContain('Copiar branch');
      expect(html).toContain('El botón de pagar no responde');
      // Pasos: el terminado con su salida y su enlace, la condición con la rama, el pendiente.
      expect(html).toContain('Clasificar el pedido');
      expect(html).toContain('&quot;tipo&quot;: &quot;bug&quot;');
      expect(html).toContain(`href="${P}/ejecuciones/${runId}"`);
      expect(html).toContain('1 min 05 s');
      expect(html).toMatch(/rama 1.*arreglar/s);
      expect(html).toContain('arreglador<!-- --> v2<!-- --> · Codex<!-- --> · escribe');
      expect(html).toContain('Pendiente');
      expect(html).not.toContain('No corrió');
      // Bitácora.
      expect(html).toContain('Bitácora');
      expect(html).toContain('Se actualiza sola');
    });

    it('el gráfico muestra cada paso con su estado, su motor y el camino recorrido', () => {
      const html = render(`${P}/ejecuciones/flujos/${id}`, session('lector'), undefined, seed());
      const graph = html.slice(
        html.indexOf('<div class="flow-run-graph">'),
        html.indexOf('<table aria-label="Pasos de la ejecución de flujo">'),
      );
      expect(graph).toContain('aria-label="Gráfico de la ejecución');
      // Un rombo para la Condición, Inicio y Fin.
      expect(graph).toContain('flow-shape shape-decision tone-done');
      expect(graph).toContain('Inicio');
      expect(graph).toContain('Fin');
      // El paso en curso, con color, icono y texto, como en la tabla.
      expect(graph).toContain('flow-shape shape-process tone-running');
      expect(graph).toMatch(/pill st-running.*En curso/s);
      expect(graph).toMatch(/pill st-queued.*Pendiente/s);
      // El logo de cada motor siempre con su nombre.
      expect(graph).toMatch(/engine-logo claude.*Claude/s);
      expect(graph).toMatch(/engine-logo openai.*Codex/s);
      // La rama tomada y su flecha resaltadas; la otra no.
      expect(graph).toContain('flow-edge-label taken" style');
      expect(graph).toMatch(/flow-edge-label taken[^>]*>bug</);
      expect(graph).toMatch(/flow-edge-label [^t"]*"[^>]*>si ninguna coincide</);
      expect(graph.match(/class="flow-edge taken"/g)).toHaveLength(3);
      // Cada caja lleva a su fila de la tabla.
      expect(graph).toContain('href="#paso-arreglar"');
      expect(html).toContain('id="paso-arreglar"');
      // Nada de fuera del panel.
      expect(graph).not.toMatch(/(?:src|href)="https?:/);
    });

    it('sin pasos que escriban no muestra el branch del requerimiento', () => {
      const readOnly = steps.map((one) =>
        one.repoAccess === 'write' ? { ...one, repoAccess: 'read' } : one,
      );
      const html = render(
        `${P}/ejecuciones/flujos/${id}`,
        session('lector'),
        undefined,
        seed({}, readOnly),
      );
      expect(html).toContain('Clasificar el pedido');
      expect(html).not.toContain('Branch del requerimiento');
      expect(html).not.toContain('Copiar branch');
    });

    it('terminado el flujo, muestra el branch solo si corrió algún paso que escribe', () => {
      const path = `${P}/ejecuciones/flujos/${id}`;
      const done = { status: 'succeeded', finishedAt: now };
      // "arreglar" escribe y corrió.
      expect(render(path, session('lector'), undefined, seed(done))).toContain(
        'Branch del requerimiento',
      );
      // La condición tomó otra rama: ningún paso que escribe llegó a correr.
      const otherBranch = steps.map((one) =>
        one.repoAccess === 'write' ? { ...one, status: null, runId: null, runStatus: null } : one,
      );
      expect(render(path, session('lector'), undefined, seed(done, otherBranch))).not.toContain(
        'Branch del requerimiento',
      );
    });

    it('solo operador y admin pueden cancelar, y solo mientras el flujo sigue abierto', () => {
      const path = `${P}/ejecuciones/flujos/${id}`;
      expect(render(path, session('operador'), undefined, seed())).toContain('Cancelar flujo');
      expect(render(path, session('lector'), undefined, seed())).not.toContain('Cancelar flujo');
      expect(
        render(path, session('operador'), undefined, seed({ status: 'cancelling' })),
      ).toContain('Cancelando…');
      const done = render(
        path,
        session('operador'),
        undefined,
        seed({ status: 'succeeded', finishedAt: now }),
      );
      expect(done).not.toContain('Cancelar flujo');
      expect(done).toContain('Terminado');
    });

    describe('paso Pregunta', () => {
      const question = (changes: object = {}) =>
        step('preguntar', {
          type: 'question',
          agentName: null,
          agentVersion: null,
          repoAccess: null,
          status: 'running',
          input: {
            text: '¿Sigo con *arreglar &lt;!here&gt;*?',
            options: [
              { value: 'si', label: 'Sí, sigue' },
              { value: 'no', label: 'No' },
            ],
          },
          // El reloj de la vista arranca al pintar: se deja margen para no depender del segundo.
          waitingUntil: new Date(Date.now() + 2 * 3_600_000 + 30 * 60_000 + 30_000),
          startedAt: now,
          ...changes,
        });
      const view = (questionStep: object, changes: object = {}, log: object[] = events) =>
        render(`${P}/ejecuciones/flujos/${id}`, session('lector'), undefined, [
          [
            ['flow-runs', id],
            {
              flowRun: { ...flowRun, ...changes },
              steps: [questionStep],
              events: log,
              pushedRepos: [],
            },
          ],
        ]);

      it('abierta: muestra la pregunta, las opciones y el tiempo que queda', () => {
        const html = view(question(), { status: 'waiting_answer' });
        expect(html).toContain('Esperando respuesta');
        expect(html).toContain('Pregunta');
        // El texto se guardó escapado para Slack; aquí se lee tal cual y React lo escapa.
        expect(html).toContain('¿Sigo con *arreglar &lt;!here&gt;*?');
        expect(html).toContain('Sí, sigue · No');
        expect(html).toContain('Espera la respuesta en el hilo de Slack');
        expect(html).toMatch(/quedan 2 h 30 min/);
        expect(html).toContain('Si nadie responde, el flujo queda con el tiempo agotado.');
        expect(html).not.toContain('Respuesta:');
      });

      it('abierta con opción por defecto, dice con cuál sigue; y vencido el plazo, que está venciendo', () => {
        const html = view(
          question({
            input: {
              text: '¿Sigo?',
              options: [
                { value: 'si', label: 'Sí, sigue' },
                { value: 'no', label: 'No' },
              ],
              defaultOption: 'no',
            },
            waitingUntil: new Date(Date.now() - 5000),
          }),
          { status: 'waiting_answer' },
        );
        expect(html).toContain('Si nadie responde, sigue con &quot;No&quot;.');
        expect(html).toContain('venciendo…');
      });

      it('respondida: muestra la respuesta, quién la dio y cómo; y queda en la bitácora', () => {
        const html = view(
          question({
            status: 'succeeded',
            output: { respuesta: 'si', via: 'button' },
            answeredBySlackUserId: 'U0USUARIA1',
            finishedAt: new Date(now.getTime() + 42_000),
          }),
          {},
          [
            {
              id: 1,
              type: 'step',
              payload: {
                step: 'preguntar',
                status: 'running',
                waitingUntil: '2026-07-01T10:10:00.000Z',
              },
              createdAt: now,
            },
            {
              id: 2,
              type: 'step',
              payload: {
                step: 'preguntar',
                status: 'succeeded',
                answer: 'si',
                label: 'Sí, sigue',
                via: 'button',
                slackUser: 'U0USUARIA1',
              },
              createdAt: now,
            },
          ],
        );
        expect(html).toMatch(/Respuesta:.*<strong>Sí, sigue<\/strong>/s);
        expect(html).toContain('Respondió U0USUARIA1 en Slack con un botón.');
        expect(html).not.toContain('Espera la respuesta');
        expect(html).toContain('espera respuesta hasta');
        expect(html).toMatch(/respuesta <span class="mono">si<\/span>/);
        expect(html).toContain('U0USUARIA1 en Slack');
      });

      it('respondida con el nombre que dio Slack: muestra el nombre y no el identificador', () => {
        const html = view(
          question({
            status: 'succeeded',
            output: { respuesta: 'si', via: 'text' },
            answeredBySlackUserId: 'U0USUARIA1',
            answeredBySlackUserName: 'Ana Pérez',
            finishedAt: now,
          }),
          {},
          [
            {
              id: 1,
              type: 'step',
              payload: {
                step: 'preguntar',
                status: 'succeeded',
                answer: 'si',
                via: 'text',
                slackUser: 'U0USUARIA1',
                slackUserName: 'Ana Pérez',
              },
              createdAt: now,
            },
          ],
        );
        expect(html).toContain('Respondió Ana Pérez en Slack con un texto en el hilo.');
        expect(html).toContain('Ana Pérez en Slack');
        expect(html).not.toContain('U0USUARIA1');
      });

      it('un aviso de la bitácora sale como aviso, con su paso y su texto', () => {
        const html = view(question({ status: 'succeeded' }), {}, [
          {
            id: 1,
            type: 'warning',
            payload: { step: 'entregar', message: 'Slack no mostró el mensaje de archivos' },
            createdAt: now,
          },
        ]);
        expect(html).toContain('Aviso');
        expect(html).toMatch(/Paso <span class="mono">entregar<\/span>/);
        expect(html).toContain(
          '<span class="warn-text">Slack no mostró el mensaje de archivos</span>',
        );
        expect(html).not.toContain('undefined');
      });

      it('por vencimiento: dice que se tomó la opción por defecto, o que venció', () => {
        const byDefault = view(
          question({ status: 'succeeded', output: { respuesta: 'no', via: 'default' } }),
        );
        expect(byDefault).toMatch(/Respuesta:.*<strong>No<\/strong>/s);
        expect(byDefault).toContain('Nadie respondió a tiempo: se tomó la opción por defecto.');

        const expired = view(question({ status: 'timed_out', error: 'Nadie respondió a tiempo' }), {
          status: 'timed_out',
          error: 'La pregunta "preguntar" venció sin respuesta',
        });
        expect(expired).toContain('Nadie respondió a tiempo');
        expect(expired).toContain('La pregunta &quot;preguntar&quot; venció sin respuesta');
        expect(expired).toContain('¿Sigo con');

        const closed = view(question({ status: 'cancelled' }), { status: 'cancelled' });
        expect(closed).toContain('Se cerró sin respuesta.');
      });
    });

    describe('archivos de los pasos', () => {
      const file = (name: string, contentType: string, n: number) => ({
        id: `aaaaaaaa-aaaa-4aaa-8aaa-00000000000${n}`,
        runId,
        name,
        contentType,
        sizeBytes: 2048 * n,
      });
      const image = file('inicio.png', 'image/png', 1);
      const video = file('recorrido.mp4', 'video/mp4', 2);
      const doc = file('manual.md', 'text/markdown; charset=utf-8', 3);
      const pdf = file('manual.pdf', 'application/pdf', 4);
      const urlOf = (item: { id: string }) =>
        `/api/p/${SESSION_PROJECT}/runs/${runId}/artifacts/${item.id}`;
      const view = (stepList: object[], log: object[] = events) =>
        render(`${P}/ejecuciones/flujos/${id}`, session('lector'), undefined, [
          [['flow-runs', id], { flowRun, steps: stepList, events: log, pushedRepos: [] }],
        ]);

      it('cada paso muestra sus archivos: imágenes y video con vista previa, el resto para descargar', () => {
        const html = view([
          step('capturar', {
            status: 'succeeded',
            runId,
            runStatus: 'succeeded',
            files: [image, video, doc, pdf],
          }),
          step('otro', { status: 'succeeded', runId, runStatus: 'succeeded' }),
        ]);
        expect(html).toContain('Archivos que dejó');
        expect(html).toContain(`<img src="${urlOf(image)}" alt="Vista previa de inicio.png"`);
        expect(html).toMatch(new RegExp(`<video src="${urlOf(video)}" controls=""`));
        // Un Markdown o un PDF no se abren dentro del panel: solo se descargan.
        expect(html).not.toContain(`src="${urlOf(doc)}"`);
        expect(html).not.toContain(`src="${urlOf(pdf)}"`);
        expect(html).not.toContain('<iframe');
        for (const item of [image, video, doc, pdf]) {
          expect(html).toContain(`href="${urlOf(item)}" download="${item.name}"`);
          expect(html).toContain(`aria-label="Descargar ${item.name}"`);
        }
        expect(html).toContain('8.0 KB');
        // Un paso sin archivos no pinta la lista.
        expect(html.match(/class="step-files"/g)).toHaveLength(1);
      });

      it('un nombre de archivo se pinta como texto', () => {
        const html = view([
          step('capturar', {
            status: 'succeeded',
            files: [{ ...doc, name: '<script>alert(1)</script>.md' }],
          }),
        ]);
        expect(html).not.toContain('<script>alert(1)');
        expect(html).toContain('&lt;script&gt;');
      });

      const delivery = (changes: object = {}) =>
        step('entregar', {
          type: 'delivery',
          agentName: null,
          agentVersion: null,
          repoAccess: null,
          status: 'running',
          input: {
            kind: 'files',
            step: 'armar',
            text: 'Documento: Manual &lt;!channel&gt;',
            files: [{ artifactId: doc.id, runId, name: doc.name, sizeBytes: 1, contentType: '' }],
          },
          files: [doc],
          waitingUntil: new Date(now.getTime() + 600_000),
          startedAt: now,
          ...changes,
        });

      it('una Entrega de archivos abierta dice que espera a Slack, con su texto y sus archivos', () => {
        const html = view(
          [delivery()],
          [
            {
              id: 1,
              type: 'step',
              payload: { step: 'entregar', status: 'running', files: 1 },
              createdAt: now,
            },
          ],
        );
        expect(html).toContain('Documento: Manual &lt;!channel&gt;');
        expect(html).not.toContain('&amp;lt;');
        expect(html).toMatch(/Archivos del paso.*armar.*esperando a que Slack los reciba/s);
        expect(html).toContain('Archivos de la entrega');
        expect(html).toContain(`href="${urlOf(doc)}"`);
        expect(html).toMatch(/1<!-- --> <!-- -->archivo<!-- -->, espera a Slack/);
      });

      it('publicada, fallida o sin hilo, lo dice', () => {
        const published = view(
          [delivery({ status: 'succeeded', output: delivery().input, finishedAt: now })],
          [
            {
              id: 1,
              type: 'step',
              payload: { step: 'entregar', status: 'succeeded', files: 1, published: 'slack' },
              createdAt: now,
            },
          ],
        );
        expect(published).toContain('publicados en el hilo');
        expect(published).toMatch(/archivo<!-- --> en el hilo/);

        const failed = view([
          delivery({
            status: 'failed',
            finishedAt: now,
            error: 'Slack rechazó los archivos (file_too_large): no se publicó ninguno',
          }),
        ]);
        expect(failed).toContain('Slack rechazó los archivos (file_too_large)');
        expect(failed).not.toContain('publicados en el hilo');

        const noThread = view([
          delivery({
            status: 'succeeded',
            output: delivery().input,
            waitingUntil: null,
            finishedAt: now,
          }),
        ]);
        expect(noThread).toContain('sin hilo de Slack: quedan aquí');
      });
    });

    describe('paso Revisión', () => {
      const secondRunId = '99999999-9999-4999-8999-999999999999';
      const round = (iteration: number, changes: object = {}) => ({
        iteration,
        status: 'succeeded',
        runId,
        runStatus: 'succeeded',
        costUsd: 0.05,
        input: null,
        output: null,
        error: null,
        files: [] as object[],
        startedAt: now,
        finishedAt: new Date(now.getTime() + 30_000),
        ...changes,
      });
      const author = (rounds: object[]) =>
        step('hacer', {
          agentName: 'constructor',
          repoAccess: 'write',
          status: 'succeeded',
          runId: secondRunId,
          runStatus: 'succeeded',
          startedAt: now,
          finishedAt: now,
          rounds,
        });
      const review = (changes: object = {}) =>
        step('revisar', {
          type: 'review',
          agentName: 'revisor',
          repoAccess: 'read',
          status: 'succeeded',
          runId,
          runStatus: 'succeeded',
          maxRounds: 2,
          startedAt: now,
          finishedAt: now,
          ...changes,
        });
      const observed = {
        veredicto: 'observaciones',
        observaciones: ['Falta la prueba del caso vacío', 'Sobra el <console.log>'],
      };
      const view = (steps: object[], changes: object = {}, log: object[] = events) =>
        render(`${P}/ejecuciones/flujos/${id}`, session('lector'), undefined, [
          [
            ['flow-runs', id],
            { flowRun: { ...flowRun, ...changes }, steps, events: log, pushedRepos: [] },
          ],
        ]);

      it('muestra cada vuelta con su veredicto, sus observaciones y su ejecución', () => {
        const html = view(
          [
            author([
              round(1),
              round(2, {
                runId: secondRunId,
                input: { review: { step: 'revisar', round: 1, observations: ['a', 'b'] } },
              }),
            ]),
            review({
              rounds: [
                round(1, { output: observed }),
                round(2, {
                  runId: secondRunId,
                  output: { veredicto: 'aprobado', observaciones: [] },
                }),
              ],
            }),
          ],
          {},
          [
            {
              id: 1,
              type: 'step',
              payload: {
                step: 'revisar',
                status: 'succeeded',
                verdict: 'observaciones',
                observations: 2,
              },
              createdAt: now,
            },
            {
              id: 2,
              type: 'step',
              payload: { step: 'hacer', status: 'running', iteration: 2 },
              createdAt: now,
            },
          ],
        );
        expect(html).toContain('Revisión');
        expect(html).toMatch(/Vuelta <!-- -->1<!-- --> de 2.*Con observaciones/s);
        expect(html).toContain('<li>Falta la prueba del caso vacío</li>');
        // Lo que escribió el revisor se pinta como texto.
        expect(html).toContain('<li>Sobra el &lt;console.log&gt;</li>');
        expect(html).toMatch(/Vuelta <!-- -->2<!-- --> de 2.*Aprobado/s);
        expect(html).toContain(`href="${P}/ejecuciones/${secondRunId}"`);
        // El autor: cuántas vueltas dio y por qué.
        expect(html).toContain('Primer trabajo');
        expect(html).toContain('Atendió 2 observaciones de la revisión');
        // La bitácora nombra la vuelta y el veredicto.
        expect(html).toMatch(/veredicto <span class="mono">observaciones<\/span>/);
        expect(html).toContain('vuelta <!-- -->2');
        expect(html).not.toContain('Llegó al máximo de vueltas');
      });

      it('en curso: la vuelta dice que está revisando', () => {
        const html = view([
          review({
            status: 'running',
            runStatus: 'running',
            finishedAt: null,
            rounds: [round(1, { status: 'running', runStatus: 'running', finishedAt: null })],
          }),
        ]);
        expect(html).toMatch(/Vuelta <!-- -->1<!-- --> de 2.*Revisando/s);
      });

      it('al llegar al máximo con observaciones muestra la pregunta, y el paso sigue abierto', () => {
        const question = {
          status: 'running',
          input: {
            text: 'La revisión &quot;revisar&quot; llegó a su máximo. ¿Sigo con el flujo así, o lo cancelo?',
            options: [
              { value: 'seguir', label: 'Seguir' },
              { value: 'cancelar', label: 'Cancelar' },
            ],
          },
          output: null,
          error: null,
          waitingUntil: new Date(Date.now() + 2 * 3_600_000 + 30 * 60_000 + 30_000),
          answeredBySlackUserId: null,
          startedAt: now,
          finishedAt: null,
        };
        const rounds = [round(1, { output: observed }), round(2, { output: observed })];
        const open = view([review({ rounds, reviewQuestion: question })], {
          status: 'waiting_answer',
        });
        expect(open).toContain('Llegó al máximo de vueltas con observaciones');
        expect(open).toContain('Seguir · Cancelar');
        expect(open).toMatch(/quedan 2 h 30 min/);
        // El estado del paso es el de su pregunta: sigue en curso aunque la última vuelta cerró.
        expect(open).toMatch(/En curso/);

        const answered = view(
          [
            review({
              rounds,
              reviewQuestion: {
                ...question,
                status: 'succeeded',
                output: { respuesta: 'cancelar', via: 'text' },
                answeredBySlackUserId: 'U0USUARIA1',
                finishedAt: now,
              },
            }),
          ],
          { status: 'cancelled', finishedAt: now },
        );
        expect(answered).toMatch(/Respuesta:.*<strong>Cancelar<\/strong>/s);
        expect(answered).toContain('Respondió U0USUARIA1 en Slack con un texto en el hilo.');
        const named = view(
          [
            review({
              rounds,
              reviewQuestion: {
                ...question,
                status: 'succeeded',
                output: { respuesta: 'cancelar', via: 'button' },
                answeredBySlackUserId: 'U0USUARIA1',
                answeredBySlackUserName: 'Ana Pérez',
                finishedAt: now,
              },
            }),
          ],
          { status: 'cancelled', finishedAt: now },
        );
        expect(named).toContain('Respondió Ana Pérez en Slack con un botón.');

        const failed = view(
          [
            review({
              rounds,
              reviewQuestion: {
                ...question,
                status: 'failed',
                error: 'No hay un hilo de Slack donde preguntar si se sigue',
                waitingUntil: null,
                finishedAt: now,
              },
            }),
          ],
          { status: 'failed', finishedAt: now },
        );
        expect(failed).toContain('No hay un hilo de Slack donde preguntar si se sigue');
        expect(failed).toContain('Fallido');
      });
    });

    it('una Grabación del branch que cambió lo nativo muestra la pregunta y quién respondió', () => {
      const recording = step('grabar', {
        type: 'recording',
        agentName: null,
        agentVersion: null,
        repoAccess: null,
        status: 'succeeded',
        runId,
        runStatus: 'succeeded',
        output: { video: 'sin-video', cambiosNativos: ['app/ios/Podfile.lock'] },
        startedAt: now,
        finishedAt: now,
        reviewQuestion: {
          status: 'succeeded',
          input: {
            text: 'El branch cambia lo nativo. ¿Lo compilo en el host y grabo, o entrego el branch sin video?',
            options: [
              { value: 'compilar', label: 'Compilar en el host' },
              { value: 'sin-video', label: 'Entregar sin video' },
            ],
            defaultOption: 'sin-video',
          },
          output: { respuesta: 'sin-video', via: 'button' },
          error: null,
          waitingUntil: null,
          answeredBySlackUserId: 'U0USUARIA1',
          answeredBySlackUserName: 'Ana Pérez',
          startedAt: now,
          finishedAt: now,
        },
      });
      const html = render(`${P}/ejecuciones/flujos/${id}`, session('lector'), undefined, [
        [
          ['flow-runs', id],
          {
            flowRun: { ...flowRun, status: 'succeeded', finishedAt: now },
            steps: [recording],
            pushedRepos: [],
            events: [
              {
                id: 1,
                type: 'step',
                payload: { step: 'grabar', status: 'running', question: 'native_build' },
                createdAt: now,
              },
            ],
          },
        ],
      ]);
      expect(html).toContain('El branch cambió lo nativo: preguntó en el hilo si se compilaba');
      expect(html).toMatch(/Respuesta:.*<strong>Entregar sin video<\/strong>/s);
      expect(html).toContain('Respondió Ana Pérez en Slack con un botón.');
      expect(html).toContain('app/ios/Podfile.lock');
      expect(html).toContain('pregunta si se compila en el host');
    });

    it('un flujo fallido dice por qué, qué paso falló y cuáles no corrieron', () => {
      const failed = [
        step('clasificar', {
          status: 'failed',
          runId,
          runStatus: 'failed',
          error: 'Salida estructurada inválida (salida.json): Falta el campo "tipo".',
          startedAt: now,
          finishedAt: now,
        }),
        step('construir'),
      ];
      const html = render(
        `${P}/ejecuciones/flujos/${id}`,
        session('lector'),
        undefined,
        seed(
          {
            status: 'failed',
            finishedAt: now,
            error: 'El paso "clasificar" falló: Salida estructurada inválida',
          },
          failed,
        ),
      );
      expect(html).toContain('El paso &quot;clasificar&quot; falló');
      expect(html).toContain('Falta el campo &quot;tipo&quot;.');
      expect(html).toContain('Fallido');
      expect(html).toContain('No corrió');
      expect(html).not.toContain('Pendiente');
    });

    it('"Nueva ejecución" lanza el flujo si el agente tiene uno, y no ofrece escribir en un branch', () => {
      const withFlow = render(`${P}/ejecuciones/nueva`, session('operador'), undefined, [
        agents('flujo-de-desarrollo'),
      ]);
      expect(withFlow).toContain('tiene asignado el flujo');
      expect(withFlow).toContain('Lanzar flujo');
      expect(withFlow).toContain('· flujo flujo-de-desarrollo');
      expect(withFlow).not.toContain('Escribe en un branch');

      const without = render(`${P}/ejecuciones/nueva`, session('operador'), undefined, [
        agents(null),
      ]);
      expect(without).toContain('Escribe en un branch');
      expect(without).not.toContain('Lanzar flujo');
    });

    it('la ejecución de un paso enlaza a su flujo y muestra su salida', () => {
      const run = {
        id: runId,
        kind: 'agent',
        recordingTest: null,
        status: 'succeeded',
        origin: 'panel',
        instruction: 'Pedido original de la persona:',
        agentId,
        agentName: 'clasificador',
        agentVersion: 2,
        engine: 'claude',
        model: 'sonnet',
        projectId: flowRun.projectId,
        projectName: 'ejemplo',
        repoAccess: 'read',
        workBranch: 'code-mill/66666666',
        flowRunId: id,
        runnerName: 'mac',
        requestedByEmail: null,
        attempt: 1,
        error: null,
        costUsd: 0.1,
        createdAt: now,
        claimedAt: now,
        startedAt: now,
        finishedAt: now,
      };
      const html = render(`${P}/ejecuciones/${runId}`, session('lector'), undefined, [
        [['runs', runId], { run, output: { tipo: 'bug' }, skills: [], artifacts: [] }],
      ]);
      expect(html).toContain('es un paso de un flujo');
      expect(html).toContain(`href="${P}/ejecuciones/flujos/${id}"`);
      expect(html).toContain('Insumos del paso');
      expect(html).toContain('Salida estructurada');
      expect(html).toContain('&quot;tipo&quot;: &quot;bug&quot;');
    });
  });
});
