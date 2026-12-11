import { describe, expect, it } from 'vitest';
import { PANEL_SECTIONS, roleAtLeast, sectionsForRole } from './access.js';
import { createUserRequestSchema, updateUserRequestSchema } from './api.js';

describe('roles', () => {
  it('son jerárquicos', () => {
    expect(roleAtLeast('admin', 'operador')).toBe(true);
    expect(roleAtLeast('operador', 'lector')).toBe(true);
    expect(roleAtLeast('operador', 'admin')).toBe(false);
    expect(roleAtLeast('lector', 'operador')).toBe(false);
    expect(roleAtLeast('lector', 'lector')).toBe(true);
  });

  it('el superadmin ve todas las pantallas, sea cual sea su rol en el proyecto', () => {
    expect(sectionsForRole('lector', true)).toHaveLength(PANEL_SECTIONS.length);
  });

  it('el admin de un proyecto ve Secretos, pero no Usuarios ni Ajustes, que son globales', () => {
    const paths = sectionsForRole('admin').map((section) => section.path);
    expect(paths).toContain('secretos');
    expect(paths).not.toContain('usuarios');
    expect(paths).not.toContain('ajustes');
  });

  it('operador y lector no ven Secretos, Usuarios ni Ajustes', () => {
    for (const role of ['operador', 'lector'] as const) {
      const paths = sectionsForRole(role).map((section) => section.path);
      expect(paths).toEqual([
        'tablero',
        'ejecuciones',
        'agentes',
        'flujos',
        'skills',
        'proyectos',
        'runners',
      ]);
    }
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
