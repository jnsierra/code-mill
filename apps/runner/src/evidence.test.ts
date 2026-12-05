import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evidenceManifestSchema } from '@code-mill/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addManualEvidence,
  projectEvidenceDir,
  pruneEvidence,
  storeEvidence,
  type StoreEvidenceInput,
} from './evidence.js';

const sha = (char: string) => char.repeat(40);

let base: string;
let root: string;
let files: string;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), 'code-mill-evidencias-')));
  root = join(base, 'raiz');
  files = join(base, 'archivos');
  await mkdir(root);
  await mkdir(files);
  await writeFile(join(files, 'video.mp4'), 'video de la prueba');
  await writeFile(join(files, 'pantalla-01.png'), 'png 1');
  await writeFile(join(files, 'pantalla-02.png'), 'png 2');
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const input = (overrides: Partial<StoreEvidenceInput> = {}): StoreEvidenceInput => ({
  root,
  project: 'demo',
  test: 'movimientos/lista.yaml',
  commit: sha('a'),
  origin: 'base',
  branch: 'main',
  runId: '00000000-0000-4000-8000-000000000001',
  video: join(files, 'video.mp4'),
  screenshots: [
    { path: join(files, 'pantalla-01.png'), name: 'pantalla-01.png' },
    { path: join(files, 'pantalla-02.png'), name: 'pantalla-02.png' },
  ],
  ...overrides,
});

const manifestOf = async (dir: string) =>
  evidenceManifestSchema.parse(JSON.parse(await readFile(join(dir, 'evidencia.json'), 'utf8')));

describe('carpeta de evidencias: guardar', () => {
  it('deja video, pantallazos y evidencia.json en <proyecto>/<prueba>/<commit>, sin restos en .tmp', async () => {
    const now = new Date('2026-12-04T10:00:00.000Z');
    const target = await storeEvidence(input({ now }));
    expect(target).toBe(join(root, 'demo', 'movimientos', 'lista.yaml', sha('a')));
    expect((await readdir(target)).sort()).toEqual([
      'evidencia.json',
      'grabacion.mp4',
      'pantalla-01.png',
      'pantalla-02.png',
    ]);
    expect(await readFile(join(target, 'grabacion.mp4'), 'utf8')).toBe('video de la prueba');
    expect(await manifestOf(target)).toEqual({
      prueba: 'movimientos/lista.yaml',
      commit: sha('a'),
      origen: 'base',
      branch: 'main',
      fecha: now.toISOString(),
      idEjecucion: '00000000-0000-4000-8000-000000000001',
      video: 'grabacion.mp4',
      pantallazos: ['pantalla-01.png', 'pantalla-02.png'],
    });
    expect(await readdir(join(root, '.tmp'))).toEqual([]);
  });

  it('reemplaza entera la evidencia del mismo commit', async () => {
    await storeEvidence(input());
    const target = await storeEvidence(input({ screenshots: [], origin: 'branch' }));
    expect((await readdir(target)).sort()).toEqual(['evidencia.json', 'grabacion.mp4']);
    expect((await manifestOf(target)).origen).toBe('branch');
    expect(await readdir(join(root, '.tmp'))).toEqual([]);
  });

  it('si la copia falla a mitad, no queda nada a medias y la evidencia anterior sigue', async () => {
    const target = await storeEvidence(input());
    await expect(
      storeEvidence(
        input({
          origin: 'branch',
          screenshots: [{ path: join(files, 'no-existe.png'), name: 'pantalla-01.png' }],
        }),
      ),
    ).rejects.toThrow();
    expect((await manifestOf(target)).origen).toBe('base');
    expect(await readdir(join(root, '.tmp'))).toEqual([]);
  });

  it('no acepta enlaces en la ruta ni nombres inválidos', async () => {
    await mkdir(join(base, 'otra'));
    await symlink(join(base, 'otra'), join(root, 'demo'));
    await expect(storeEvidence(input())).rejects.toThrow(/enlace simbólico/);
    await expect(projectEvidenceDir(root, 'demo')).rejects.toThrow(/enlace simbólico/);
    expect(await readdir(join(base, 'otra'))).toEqual([]);
    await expect(storeEvidence(input({ project: 'x', test: '../salir.yaml' }))).rejects.toThrow(
      /prueba inválido/,
    );
    await expect(storeEvidence(input({ project: 'x', commit: 'abc' }))).rejects.toThrow(/commit/);
    await expect(
      storeEvidence(
        input({
          project: 'x',
          screenshots: [{ path: join(files, 'video.mp4'), name: '00-ingreso.mp4' }],
        }),
      ),
    ).rejects.toThrow(/pantallazo/);
  });

  it('la carpeta del proyecto se crea vacía si falta; nunca la raíz', async () => {
    const dir = await projectEvidenceDir(root, 'nuevo');
    expect(dir).toBe(join(root, 'nuevo'));
    expect(await readdir(dir)).toEqual([]);
    await expect(projectEvidenceDir(root, '..')).rejects.toThrow(/inválido/);
    await expect(projectEvidenceDir(join(base, 'no-existe'), 'demo')).rejects.toThrow(/no existe/);
  });
});

describe('carpeta de evidencias: retención', () => {
  it('conserva las últimas del runner por prueba y origen; las manuales y los documentos no se tocan', async () => {
    // Dos del branch, viejas: las del base no las desplazan.
    for (const [index, char] of ['a', 'b'].entries()) {
      await storeEvidence(
        input({
          commit: sha(char),
          origin: 'branch',
          now: new Date(Date.UTC(2026, 10, 1 + index)),
        }),
      );
    }
    const chars = ['1', '2', '3', '4', '5', '6', '7'];
    for (const [index, char] of chars.entries()) {
      await storeEvidence(
        input({ commit: sha(char), origin: 'base', now: new Date(Date.UTC(2026, 11, 1 + index)) }),
      );
    }
    // Una manual, la más vieja de todas, y un documento suelto.
    await storeEvidence(
      input({
        commit: sha('f'),
        origin: 'manual',
        runId: null,
        now: new Date('2020-01-01T00:00:00Z'),
      }),
    );
    const testDir = join(root, 'demo', 'movimientos', 'lista.yaml');
    await writeFile(join(testDir, 'notas.md'), 'documento a mano');
    await mkdir(join(testDir, sha('e')));
    // Otra vez, para que la retención mire todo.
    await storeEvidence(input({ commit: sha('7'), now: new Date(Date.UTC(2026, 11, 7)) }));

    expect((await readdir(testDir)).sort()).toEqual(
      [
        sha('3'),
        sha('4'),
        sha('5'),
        sha('6'),
        sha('7'),
        sha('a'),
        sha('b'),
        sha('e'),
        sha('f'),
        'notas.md',
      ].sort(),
    );
    expect(await pruneEvidence(testDir, 0)).toHaveLength(7);
    expect((await readdir(testDir)).sort()).toEqual([sha('e'), sha('f'), 'notas.md'].sort());
  });
});

describe('carpeta de evidencias: un video puesto a mano', () => {
  const manual = (overrides: Partial<Parameters<typeof addManualEvidence>[0]> = {}) =>
    addManualEvidence({
      root,
      project: 'demo',
      test: 'movimientos/lista.yaml',
      commit: sha('b'),
      video: join(files, 'video.mp4'),
      ...overrides,
    });

  it('lo copia con origen manual y renombra los pantallazos', async () => {
    const shots = join(files, 'pantallazos');
    await mkdir(shots);
    await writeFile(join(shots, 'b.png'), 'b');
    await writeFile(join(shots, 'a.png'), 'a');
    await writeFile(join(shots, 'leeme.txt'), 'no es png');
    const target = await manual({ commit: sha('B'), screenshotsDir: shots });
    expect(target).toBe(join(root, 'demo', 'movimientos', 'lista.yaml', sha('b')));
    expect((await readdir(target)).sort()).toEqual([
      'evidencia.json',
      'grabacion.mp4',
      'pantalla-01.png',
      'pantalla-02.png',
    ]);
    expect(await readFile(join(target, 'pantalla-01.png'), 'utf8')).toBe('a');
    expect(await manifestOf(target)).toMatchObject({
      origen: 'manual',
      commit: sha('b'),
      branch: null,
      idEjecucion: null,
    });
  });

  it('rechaza el video del ingreso, también por un enlace o por la receta', async () => {
    await writeFile(join(files, '00-ingreso.mp4'), 'usuario y MFA');
    await writeFile(join(files, '01-login-mfa.mp4'), 'usuario y MFA');
    await symlink(join(files, '00-ingreso.mp4'), join(files, '02-lista.mp4'));
    await expect(manual({ video: join(files, '00-ingreso.mp4') })).rejects.toThrow(/ingreso/);
    await expect(manual({ video: join(files, '02-lista.mp4') })).rejects.toThrow(/ingreso/);
    await expect(
      manual({ video: join(files, '01-login-mfa.mp4'), excludeVideos: ['01-login-mfa.mp4'] }),
    ).rejects.toThrow(/ingreso/);
    const shots = join(files, 'pantallazos');
    await mkdir(shots);
    await writeFile(join(shots, '00-ingreso-01.png'), 'usuario');
    await expect(manual({ screenshotsDir: shots })).rejects.toThrow(/ingreso/);
    expect(await readdir(root)).toEqual([]);
  });

  it.each<[string, Partial<Parameters<typeof addManualEvidence>[0]>, RegExp]>([
    ['proyecto', { project: 'con espacio' }, /--proyecto/],
    ['prueba que sale', { test: '../x.yaml' }, /--prueba/],
    ['extensión de la prueba', { test: 'x.json' }, /--prueba: la extensión/],
    ['extensión de la receta', { test: 'x.yaml', testExtensions: ['.yml'] }, /--prueba/],
    ['commit corto', { commit: 'abc123' }, /--commit/],
    ['video que no es mp4', { video: 'otro.mov' }, /--video/],
    ['video que no existe', { video: '/no/existe.mp4' }, /--video no existe/],
  ])('rechaza: %s', async (_label, overrides, message) => {
    await writeFile(join(files, 'otro.mov'), 'x');
    const video = overrides.video === 'otro.mov' ? join(files, 'otro.mov') : overrides.video;
    await expect(
      manual({ ...overrides, ...(video === undefined ? {} : { video }) }),
    ).rejects.toThrow(message);
    expect(await readdir(root)).toEqual([]);
  });

  it('rechaza un video de más de 50 MiB', async () => {
    const big = join(files, 'grande.mp4');
    await writeFile(big, '');
    await truncate(big, 50 * 1024 * 1024 + 1);
    await expect(manual({ video: big })).rejects.toThrow(/50 MiB/);
  });
});
