import { describe, expect, it } from 'vitest';
import {
  GLOBAL_SECTIONS,
  PROJECT_SECTIONS,
  globalSectionsFor,
  projectPanelPath,
  projectSectionsForRole,
  roleAtLeast,
} from './access.js';
import { createUserRequestSchema, updateUserRequestSchema } from './api.js';

describe('roles', () => {
  it('son jerárquicos', () => {
    expect(roleAtLeast('admin', 'operador')).toBe(true);
    expect(roleAtLeast('operador', 'lector')).toBe(true);
    expect(roleAtLeast('operador', 'admin')).toBe(false);
    expect(roleAtLeast('lector', 'operador')).toBe(false);
    expect(roleAtLeast('lector', 'lector')).toBe(true);
  });
});

describe('pantallas del panel', () => {
  const paths = (sections: { path: string }[]) => sections.map((section) => section.path);

  it('las de proyecto y las globales son dos listas, y solo `ajustes` está en las dos', () => {
    const project: string[] = paths([...PROJECT_SECTIONS]);
    const global: string[] = paths([...GLOBAL_SECTIONS]);
    expect(project).toEqual([
      'tablero',
      'ejecuciones',
      'agentes',
      'flujos',
      'skills',
      'secretos',
      'miembros',
      'ajustes',
    ]);
    expect(global).toEqual(['proyectos', 'usuarios', 'runners', 'cuentas-ia', 'ajustes']);
    expect(project.filter((path) => global.includes(path))).toEqual(['ajustes']);
  });

  it('las de proyecto se deciden con el rol en el proyecto actual', () => {
    expect(paths(projectSectionsForRole('admin'))).toEqual(paths([...PROJECT_SECTIONS]));
    for (const role of ['operador', 'lector'] as const) {
      const seen = paths(projectSectionsForRole(role));
      expect(seen).toEqual(['tablero', 'ejecuciones', 'agentes', 'flujos', 'skills', 'ajustes']);
      expect(seen).not.toContain('secretos');
      expect(seen).not.toContain('miembros');
    }
  });

  it('sin proyecto no hay pantallas de proyecto', () => {
    expect(projectSectionsForRole(null)).toEqual([]);
  });

  it('las globales son solo de un superadmin, sea cual sea su rol en un proyecto', () => {
    expect(paths(globalSectionsFor(true))).toEqual(paths([...GLOBAL_SECTIONS]));
    expect(globalSectionsFor(false)).toEqual([]);
  });

  it('las pantallas de un proyecto cuelgan de /p/<id>', () => {
    expect(projectPanelPath('abc')).toBe('/p/abc');
  });
});

describe('esquemas de usuarios', () => {
  it('rechaza contraseñas cortas y correos inválidos', () => {
    const base = { email: 'a@example.com', password: 'una-clave-larga-1' };
    expect(createUserRequestSchema.safeParse(base).success).toBe(true);
    expect(createUserRequestSchema.safeParse({ ...base, password: 'corta' }).success).toBe(false);
    expect(createUserRequestSchema.safeParse({ ...base, email: 'no-es-correo' }).success).toBe(
      false,
    );
    expect(createUserRequestSchema.safeParse({ ...base, isSuperadmin: 'sí' }).success).toBe(false);
    expect(createUserRequestSchema.parse(base).isSuperadmin).toBe(false);
  });

  it('un cambio vacío no es válido', () => {
    expect(updateUserRequestSchema.safeParse({}).success).toBe(false);
    expect(updateUserRequestSchema.safeParse({ active: false }).success).toBe(true);
  });
});
