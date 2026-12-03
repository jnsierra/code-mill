import { describe, expect, it } from 'vitest';
import { dayBoundary, excerpt, formatCost, formatDuration } from './runs.js';

describe('formato de ejecuciones', () => {
  it.each([
    [0, '0 s'],
    [42_400, '42 s'],
    [65_000, '1 min 05 s'],
    [3_725_000, '1 h 02 min'],
    [-5, '0 s'],
  ])('formatDuration(%d) = %s', (ms, expected) => {
    expect(formatDuration(ms)).toBe(expected);
  });

  it('formatCost', () => {
    expect(formatCost(null)).toBe('—');
    expect(formatCost(0.141693)).toBe('US$ 0.1417');
    expect(formatCost(12.5)).toBe('US$ 12.50');
  });

  it('excerpt deja una línea y recorta', () => {
    expect(excerpt('  hola\n\n mundo ')).toBe('hola mundo');
    expect(excerpt('x'.repeat(200), 10)).toBe(`${'x'.repeat(9)}…`);
  });

  it('dayBoundary convierte un día local en instantes y rechaza lo que no es una fecha', () => {
    const start = dayBoundary('2026-12-03', 'start');
    const end = dayBoundary('2026-12-03', 'end');
    expect(new Date(start ?? '').getHours()).toBe(0);
    expect(new Date(end ?? '').getTime() - new Date(start ?? '').getTime()).toBe(86_399_999);
    expect(dayBoundary('', 'start')).toBeUndefined();
    expect(dayBoundary('ayer', 'start')).toBeUndefined();
    expect(dayBoundary('2026-13-45', 'start')).toBeUndefined();
  });
});
