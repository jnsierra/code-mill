import { describe, expect, it } from 'vitest';
import { evidenceManifestSchema, evidencePathParts, evidenceProjectProblem } from './evidence.js';

const SHA = 'a'.repeat(40);

describe('evidencias: rutas y manifiesto', () => {
  it('arma la carpeta de una evidencia con la prueba partida en tramos', () => {
    expect(evidencePathParts('mi-app', 'movimientos/lista.yaml', SHA)).toEqual([
      'mi-app',
      'movimientos',
      'lista.yaml',
      SHA,
    ]);
  });

  it.each([
    ['proyecto con barra', 'a/b', 'x.yaml', SHA],
    ['proyecto que empieza por punto', '.tmp', 'x.yaml', SHA],
    ['proyecto ..', '..', 'x.yaml', SHA],
    ['prueba que sale', 'demo', '../x.yaml', SHA],
    ['prueba que parece opción', 'demo', '-x.yaml', SHA],
    ['commit corto', 'demo', 'x.yaml', 'abc123'],
    ['commit en mayúsculas', 'demo', 'x.yaml', 'A'.repeat(40)],
  ])('rechaza %s', (_label, project, test, commit) => {
    expect(() => evidencePathParts(project, test, commit)).toThrow();
  });

  it('el nombre del proyecto sigue las reglas del panel', () => {
    expect(evidenceProjectProblem('Banco_B.app-1')).toBeNull();
    expect(evidenceProjectProblem('con espacio')).not.toBeNull();
  });

  it('el manifiesto admite los tres orígenes', () => {
    for (const origen of ['base', 'branch', 'manual']) {
      expect(
        evidenceManifestSchema.safeParse({
          prueba: 'a.yaml',
          commit: SHA,
          origen,
          branch: null,
          fecha: new Date().toISOString(),
          idEjecucion: null,
          video: 'grabacion.mp4',
          pantallazos: [],
        }).success,
      ).toBe(true);
    }
  });
});
