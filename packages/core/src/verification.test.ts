import { describe, expect, it } from 'vitest';
import {
  verificationMismatch,
  verificationResult,
  type VerificationCommandResult,
} from './verification.js';

const ran = (name: string, exitCode: number, timedOut = false): VerificationCommandResult => ({
  name,
  exitCode,
  timedOut,
  durationMs: 10,
  tail: '',
});

describe('verificationResult', () => {
  it('pasa si todos los comandos terminaron con código 0', () => {
    expect(verificationResult([ran('a', 0), ran('b', 0)])).toBe('paso');
  });

  it('falla si alguno corrió y terminó mal', () => {
    expect(verificationResult([ran('a', 0), ran('b', 1)])).toBe('fallo');
    expect(verificationResult([ran('a', 2)])).toBe('fallo');
  });

  it.each([
    ['no hay sandbox', 125],
    ['no se puede ejecutar', 126],
    ['el programa no existe', 127],
  ])('si %s no dice nada del trabajo', (_name, code) => {
    expect(verificationResult([ran('a', 0), ran('b', code)])).toBe('no-ejecutado');
  });

  it('un comando que venció su tiempo tampoco es un fallo del trabajo', () => {
    expect(verificationResult([ran('a', 124, true)])).toBe('no-ejecutado');
    expect(verificationResult([ran('a', 137, true)])).toBe('no-ejecutado');
  });
});

describe('verificationMismatch', () => {
  const expected = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];

  it('acepta todos los comandos, o hasta el primero que no pasó', () => {
    expect(verificationMismatch(expected, [ran('a', 0), ran('b', 0), ran('c', 0)])).toBeNull();
    expect(verificationMismatch(expected, [ran('a', 0), ran('b', 1)])).toBeNull();
    expect(verificationMismatch(expected, [ran('a', 127)])).toBeNull();
    expect(verificationMismatch(expected, [ran('a', 0), ran('b', 0), ran('c', 3)])).toBeNull();
  });

  it('rechaza lo que no corresponde a lo pedido', () => {
    expect(verificationMismatch(expected, [])).toMatch(/llegaron 0/);
    expect(verificationMismatch(expected, [ran('b', 0)])).toMatch(/debía ser "a"/);
    expect(verificationMismatch(expected, [ran('a', 0), ran('b', 0)])).toMatch(/faltan comandos/);
    expect(verificationMismatch(expected, [ran('a', 1), ran('b', 0)])).toMatch(/no corre nada/);
    expect(
      verificationMismatch(expected, [ran('a', 0), ran('b', 0), ran('c', 0), ran('d', 0)]),
    ).toMatch(/llegaron 4/);
  });
});
