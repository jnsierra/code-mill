import { describe, expect, it } from 'vitest';
import { compareText, trimSlashes, trimTrailingSlashes } from './text.js';

describe('compareText', () => {
  it('ordena igual que sort() sin argumentos', () => {
    const samples = [
      ['b', 'a', 'C', 'A', 'c', 'B'],
      ['zeta', 'Zeta', 'árbol', 'arbol', 'ñu', 'nube', 'Ñu'],
      ['10', '9', '1', '100', '2', '-1', ''],
      ['pantalla-10.png', 'pantalla-02.png', 'pantalla-01.png'],
      ['a/b', 'a-b', 'a.b', 'a_b', 'a b', 'ab'],
      ['😀', '𝒜', 'z', '￿', '\ud83d', 'é', 'é'],
      ['Bash', 'mcp__atlassian__editJiraIssue', 'WebFetch', 'bash'],
      ['x', 'x', 'x'],
    ];
    for (const sample of samples) {
      expect([...sample].sort(compareText)).toEqual([...sample].sort());
    }
  });

  it('devuelve 0 para textos iguales y signos opuestos al invertir', () => {
    expect(compareText('a', 'a')).toBe(0);
    expect(compareText('a', 'b')).toBe(-1);
    expect(compareText('b', 'a')).toBe(1);
  });
});

describe('trimTrailingSlashes', () => {
  it.each([
    ['http://localhost:3100/', 'http://localhost:3100'],
    ['http://localhost:3100///', 'http://localhost:3100'],
    ['http://localhost:3100', 'http://localhost:3100'],
    ['.github/', '.github'],
    ['a//b//', 'a//b'],
    ['/', ''],
    ['////', ''],
    ['', ''],
    ['/a', '/a'],
  ])('%j queda %j', (input, expected) => {
    expect(trimTrailingSlashes(input)).toBe(expected);
  });
});

describe('trimSlashes', () => {
  it.each([
    ['/docs/', 'docs'],
    ['//docs/guia//', 'docs/guia'],
    ['docs', 'docs'],
    ['/', ''],
    ['///', ''],
    ['', ''],
    ['a//b', 'a//b'],
  ])('%j queda %j', (input, expected) => {
    expect(trimSlashes(input)).toBe(expected);
  });
});
