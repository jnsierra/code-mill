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

  it('el administrador ve todas las pantallas', () => {
    expect(sectionsForRole('admin')).toHaveLength(PANEL_SECTIONS.length);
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
    const base = { email: 'a@example.com', password: 'una-clave-larga-1', role: 'lector' };
    expect(createUserRequestSchema.safeParse(base).success).toBe(true);
    expect(createUserRequestSchema.safeParse({ ...base, password: 'corta' }).success).toBe(false);
    expect(createUserRequestSchema.safeParse({ ...base, email: 'no-es-correo' }).success).toBe(
      false,
    );
    expect(createUserRequestSchema.safeParse({ ...base, role: 'root' }).success).toBe(false);
  });

  it('un cambio vacío no es válido', () => {
    expect(updateUserRequestSchema.safeParse({}).success).toBe(false);
    expect(updateUserRequestSchema.safeParse({ active: false }).success).toBe(true);
  });
});
