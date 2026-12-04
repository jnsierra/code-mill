import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { THEME_STORAGE_KEY, applyTheme, readTheme, setTheme } from './theme.js';

/** Las pruebas del panel corren en Node: se simula lo justo de `localStorage` y de <html>. */
let stored: Map<string, string>;
let attributes: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  attributes = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  vi.stubGlobal('document', {
    documentElement: {
      setAttribute: (name: string, value: string) => attributes.set(name, value),
      removeAttribute: (name: string) => attributes.delete(name),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('tema', () => {
  it('sin nada guardado sigue al sistema y no fija atributo', () => {
    expect(readTheme()).toBe('system');
    applyTheme(readTheme());
    expect(attributes.has('data-theme')).toBe(false);
  });

  it('elegir un tema lo guarda y lo aplica a <html>', () => {
    setTheme('dark');
    expect(stored.get(THEME_STORAGE_KEY)).toBe('dark');
    expect(attributes.get('data-theme')).toBe('dark');
    expect(readTheme()).toBe('dark');
  });

  it('volver a "sistema" borra lo guardado y quita el atributo', () => {
    setTheme('light');
    setTheme('system');
    expect(stored.has(THEME_STORAGE_KEY)).toBe(false);
    expect(attributes.has('data-theme')).toBe(false);
  });

  it('ignora un valor guardado que no es un tema', () => {
    stored.set(THEME_STORAGE_KEY, 'fucsia');
    expect(readTheme()).toBe('system');
  });

  it('sin almacenamiento disponible no falla y sigue al sistema', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(readTheme()).toBe('system');
    setTheme('dark');
    expect(attributes.get('data-theme')).toBe('dark');
  });
});
