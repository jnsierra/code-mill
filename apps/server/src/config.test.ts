import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('aplica valores por defecto', () => {
    const config = loadConfig({
      DATABASE_URL: 'postgres://u:p@localhost:5433/codemill',
      SECRETS_MASTER_KEY: 'a'.repeat(64),
    });

    expect(config).toMatchObject({ host: '127.0.0.1', port: 3100, webDist: undefined });
  });

  it('falla sin DATABASE_URL y no filtra valores en el mensaje', () => {
    expect(() => loadConfig({ PORT: 'secreto-no-numerico' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ PORT: 'secreto-no-numerico' })).not.toThrow(/secreto-no-numerico/);
  });
});

describe('primer administrador', () => {
  const base = {
    DATABASE_URL: 'postgres://u:p@localhost:5433/codemill',
    SECRETS_MASTER_KEY: 'a'.repeat(64),
  };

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

describe('clave maestra de secretos', () => {
  const base = { DATABASE_URL: 'postgres://u:p@localhost:5433/codemill' };

  it('acepta 32 bytes en hexadecimal o en base64', () => {
    expect(loadConfig({ ...base, SECRETS_MASTER_KEY: 'ab'.repeat(32) }).secretsKey).toHaveLength(
      32,
    );
    const b64 = Buffer.alloc(32, 7).toString('base64');
    expect(loadConfig({ ...base, SECRETS_MASTER_KEY: b64 }).secretsKey).toEqual(
      Buffer.alloc(32, 7),
    );
  });

  it('falla si falta o no mide 32 bytes, sin mostrar el valor', () => {
    expect(() => loadConfig(base)).toThrow(/SECRETS_MASTER_KEY/);
    expect(() => loadConfig({ ...base, SECRETS_MASTER_KEY: 'clave-corta' })).toThrow(/32 bytes/);
    expect(() => loadConfig({ ...base, SECRETS_MASTER_KEY: 'clave-corta' })).not.toThrow(
      /clave-corta/,
    );
  });
});
