import type { UserProject } from '@code-mill/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PROJECT_STORAGE_KEY,
  defaultProject,
  findProjectOf,
  homePath,
  legacyRedirect,
  legacyRunTarget,
  projectIdOfPath,
  readRememberedProject,
  rememberProject,
  resolveProject,
  sectionOfPath,
  switchProjectPath,
} from './project-routes.js';

const A = '5b0c5f0e-2a53-4a44-9d53-7d1f0f6c1a01';
const B = '9d3c1b7a-6f0e-4c11-8a55-0e2b7c4d9f02';
const C = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const RUN = '33333333-3333-4333-8333-333333333333';

const inactive: UserProject = { id: A, name: 'a', active: false, role: 'lector' };
const operated: UserProject = { id: B, name: 'b', active: true, role: 'operador' };
const administered: UserProject = { id: C, name: 'c', active: true, role: 'admin' };
const projects = [inactive, operated, administered];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('proyecto recordado', () => {
  it('se guarda y se lee de localStorage', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    });

    expect(readRememberedProject()).toBeNull();
    rememberProject(B);
    expect(store.get(PROJECT_STORAGE_KEY)).toBe(B);
    expect(readRememberedProject()).toBe(B);
  });

  it('sin almacenamiento, o con uno que falla, no se recuerda nada y nada revienta', () => {
    expect(readRememberedProject()).toBeNull();
    expect(() => {
      rememberProject(B);
    }).not.toThrow();

    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('bloqueado');
      },
      setItem: () => {
        throw new Error('bloqueado');
      },
    });
    expect(readRememberedProject()).toBeNull();
    expect(() => {
      rememberProject(B);
    }).not.toThrow();
  });
});

describe('proyecto actual', () => {
  it('por defecto: el recordado si la persona lo tiene; si no, el primero activo', () => {
    expect(defaultProject(projects, A)?.id).toBe(A);
    expect(defaultProject(projects, null)?.id).toBe(B);
    // Un id recordado que ya no es suyo no vale.
    expect(defaultProject(projects, 'otro-proyecto')?.id).toBe(B);
    // Si todos están inactivos, el primero.
    expect(defaultProject([inactive], null)?.id).toBe(A);
    expect(defaultProject([], A)).toBeNull();
  });

  it('el de la dirección manda sobre el recordado', () => {
    expect(resolveProject(projects, C, A)?.id).toBe(C);
  });

  it('un proyecto que no existe o al que no tiene acceso cae en el primero disponible', () => {
    expect(resolveProject(projects, 'no-existe', null)?.id).toBe(B);
    expect(resolveProject([operated], C, null)?.id).toBe(B);
    expect(resolveProject([operated], C, C)?.id).toBe(B);
    expect(resolveProject([], C, C)).toBeNull();
  });

  it('una dirección global usa el recordado', () => {
    expect(resolveProject(projects, undefined, C)?.id).toBe(C);
  });

  it('saca el proyecto de una dirección /p/<id>/…', () => {
    expect(projectIdOfPath(`/p/${A}/agentes/x`)).toBe(A);
    expect(projectIdOfPath(`/p/${A}`)).toBe(A);
    expect(projectIdOfPath('/p')).toBeUndefined();
    expect(projectIdOfPath('/runners')).toBeUndefined();
    expect(projectIdOfPath('/')).toBeUndefined();
  });
});

describe('la raíz del panel', () => {
  it('lleva al tablero del proyecto actual', () => {
    expect(homePath(operated, false)).toBe(`/p/${B}/tablero`);
    expect(homePath(administered, true)).toBe(`/p/${C}/tablero`);
  });

  it('un superadmin sin proyectos va a la lista global de proyectos', () => {
    expect(homePath(null, true)).toBe('/proyectos');
  });

  it('quien no tiene proyectos ni es superadmin no tiene a dónde ir', () => {
    expect(homePath(null, false)).toBeNull();
  });
});

describe('en qué pantalla está una dirección', () => {
  it('distingue las de proyecto de las globales, también las dos «ajustes»', () => {
    expect(sectionOfPath(`/p/${A}/agentes/abc`)).toMatchObject({
      scope: 'project',
      section: { path: 'agentes', label: 'Agentes' },
      base: `/p/${A}/agentes`,
      rest: ['abc'],
    });
    expect(sectionOfPath(`/p/${A}/ajustes`)).toMatchObject({
      scope: 'project',
      section: { label: 'Ajustes del proyecto' },
      rest: [],
    });
    expect(sectionOfPath('/ajustes')).toMatchObject({
      scope: 'global',
      section: { label: 'Ajustes globales' },
      base: '/ajustes',
    });
    expect(sectionOfPath('/proyectos/nuevo')).toMatchObject({ scope: 'global', rest: ['nuevo'] });
  });

  it('una dirección que no es de ninguna pantalla no tiene sección', () => {
    expect(sectionOfPath('/')).toBeNull();
    expect(sectionOfPath('/agentes')).toBeNull(); // la vieja: ya no es una pantalla
    expect(sectionOfPath(`/p/${A}`)).toBeNull();
    expect(sectionOfPath(`/p/${A}/runners`)).toBeNull();
  });
});

describe('cambiar de proyecto en el selector', () => {
  it('lleva a la misma pantalla del otro proyecto', () => {
    expect(switchProjectPath(`/p/${A}/flujos`, operated)).toBe(`/p/${B}/flujos`);
  });

  it('desde un detalle vuelve al listado: el agente o la ejecución son del proyecto anterior', () => {
    expect(switchProjectPath(`/p/${A}/agentes/${RUN}`, operated)).toBe(`/p/${B}/agentes`);
    expect(switchProjectPath(`/p/${A}/ejecuciones/flujos/${RUN}`, operated)).toBe(
      `/p/${B}/ejecuciones`,
    );
    expect(switchProjectPath(`/p/${A}/ejecuciones/nueva`, operated)).toBe(`/p/${B}/ejecuciones`);
  });

  it('si en el proyecto nuevo no ve esa pantalla, va a la primera', () => {
    expect(switchProjectPath(`/p/${C}/secretos`, operated)).toBe(`/p/${B}/tablero`);
    expect(switchProjectPath(`/p/${B}/secretos`, administered)).toBe(`/p/${C}/secretos`);
  });

  it('desde una pantalla global va a la primera del proyecto', () => {
    expect(switchProjectPath('/runners', administered)).toBe(`/p/${C}/tablero`);
    expect(switchProjectPath('/ajustes', operated)).toBe(`/p/${B}/tablero`);
  });
});

describe('direcciones de antes de multi-proyecto', () => {
  it('las de una sección de proyecto llevan a la misma dentro del proyecto actual', () => {
    expect(legacyRedirect({ pathname: '/tablero' }, operated, false)).toBe(`/p/${B}/tablero`);
    expect(
      legacyRedirect({ pathname: `/agentes/${RUN}`, search: '?tab=slack' }, operated, false),
    ).toBe(`/p/${B}/agentes/${RUN}?tab=slack`);
    expect(legacyRedirect({ pathname: '/ejecuciones/nueva' }, operated, false)).toBe(
      `/p/${B}/ejecuciones/nueva`,
    );
    expect(
      legacyRedirect({ pathname: '/ejecuciones', search: '?status=queued' }, operated, true),
    ).toBe(`/p/${B}/ejecuciones?status=queued`);
    expect(legacyRedirect({ pathname: '/secretos/' }, administered, false)).toBe(
      `/p/${C}/secretos`,
    );
  });

  it('/proyectos, el enlace del aviso de Slack, lleva a los canales del proyecto a quien no es superadmin', () => {
    expect(legacyRedirect({ pathname: '/proyectos' }, administered, false)).toBe(
      `/p/${C}/ajustes?tab=canales`,
    );
    // Para un superadmin sigue siendo una pantalla: la lista global.
    expect(legacyRedirect({ pathname: '/proyectos' }, administered, true)).toBeNull();
    expect(legacyRedirect({ pathname: '/proyectos/nuevo' }, administered, true)).toBeNull();
  });

  it('la ficha de un proyecto es ahora los ajustes de ese proyecto', () => {
    expect(
      legacyRedirect({ pathname: `/proyectos/${A}`, search: '?tab=usuarios' }, operated, true),
    ).toBe(`/p/${A}/ajustes?tab=usuarios`);
    expect(legacyRedirect({ pathname: `/proyectos/${A}` }, operated, false)).toBe(
      `/p/${A}/ajustes`,
    );
  });

  it('sin proyecto no hay a dónde llevarlas, y las demás direcciones no se tocan', () => {
    expect(legacyRedirect({ pathname: '/agentes' }, null, false)).toBeNull();
    expect(legacyRedirect({ pathname: '/proyectos' }, null, false)).toBeNull();
    for (const pathname of [
      '/',
      '/runners',
      '/usuarios',
      '/ajustes',
      '/no-existe',
      `/p/${A}/agentes`,
    ]) {
      expect(legacyRedirect({ pathname }, operated, false)).toBeNull();
    }
  });
});

describe('enlaces viejos a una ejecución o a una corrida (los que publica Slack)', () => {
  it('reconoce los dos y dice qué buscar y a dónde llevar', () => {
    expect(legacyRunTarget(`/ejecuciones/${RUN}`)).toEqual({
      resource: 'runs',
      id: RUN,
      path: `ejecuciones/${RUN}`,
    });
    expect(legacyRunTarget(`/ejecuciones/flujos/${RUN}/`)).toEqual({
      resource: 'flow-runs',
      id: RUN,
      path: `ejecuciones/flujos/${RUN}`,
    });
  });

  it('lo demás no es un enlace a algo concreto', () => {
    for (const pathname of [
      '/ejecuciones',
      '/ejecuciones/nueva',
      '/ejecuciones/flujos',
      '/ejecuciones/no-es-un-id',
      `/ejecuciones/${RUN}/algo`,
      `/agentes/${RUN}`,
      `/p/${A}/ejecuciones/${RUN}`,
    ]) {
      expect(legacyRunTarget(pathname)).toBeNull();
    }
  });

  it('busca en los proyectos de la persona, en orden, y se queda con el primero que lo tiene', async () => {
    const asked: string[] = [];
    const exists = (found: string) => (projectId: string) => {
      asked.push(projectId);
      return Promise.resolve(projectId === found);
    };

    expect(await findProjectOf([A, B, C], exists(B))).toBe(B);
    expect(asked).toEqual([A, B]); // no pregunta de más

    asked.length = 0;
    expect(await findProjectOf([A, B, C], exists('ninguno'))).toBeNull();
    expect(asked).toEqual([A, B, C]);
    expect(await findProjectOf([], exists(A))).toBeNull();
  });

  it('un fallo que no es «no está aquí» corta la búsqueda', async () => {
    await expect(findProjectOf([A, B], () => Promise.reject(new Error('sin red')))).rejects.toThrow(
      'sin red',
    );
  });
});
