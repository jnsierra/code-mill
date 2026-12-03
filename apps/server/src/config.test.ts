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
