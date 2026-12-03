import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('aplica valores por defecto', () => {
    const config = loadConfig({ DATABASE_URL: 'postgres://u:p@localhost:5433/codemill' });

    expect(config).toMatchObject({ host: '127.0.0.1', port: 3100, webDist: undefined });
  });

  it('falla sin DATABASE_URL y no filtra valores en el mensaje', () => {
    expect(() => loadConfig({ PORT: 'secreto-no-numerico' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ PORT: 'secreto-no-numerico' })).not.toThrow(/secreto-no-numerico/);
  });
});

describe('primer administrador', () => {
  const base = { DATABASE_URL: 'postgres://u:p@localhost:5433/codemill' };

  it('vacío cuenta como ausente', () => {
    expect(loadConfig({ ...base, ADMIN_EMAIL: '', ADMIN_PASSWORD: '' }).firstAdmin).toBeUndefined();
  });

  it('exige las dos variables y no filtra la contraseña', () => {
    expect(() => loadConfig({ ...base, ADMIN_PASSWORD: 'clave-super-secreta' })).toThrow(
      /ADMIN_EMAIL y ADMIN_PASSWORD/,
    );
    expect(() => loadConfig({ ...base, ADMIN_PASSWORD: 'clave-super-secreta' })).not.toThrow(
      /clave-super-secreta/,
    );
  });

  it('entrega las credenciales cuando están completas', () => {
    const config = loadConfig({ ...base, ADMIN_EMAIL: 'a@example.com', ADMIN_PASSWORD: 'x' });
    expect(config.firstAdmin).toEqual({ email: 'a@example.com', password: 'x' });
    expect(config.sessionTtlMs).toBe(12 * 60 * 60 * 1000);
  });
});
