import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ProcessRunner } from '@code-mill/sandbox';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { artifactName } from './artifacts.js';
import { RepoMirror } from './repo-mirror.js';

const project = {
  name: 'demo',
  repoUrl: 'https://github.com/example/demo.git',
  defaultBranch: 'main',
  allowedNetworkHosts: [],
};

describe('RepoMirror: comandos de git', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-mirror-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const recorder = () => {
    const calls: string[][] = [];
    const run: ProcessRunner = (command, args) => {
      // Sin las opciones -c de seguridad, que son siempre las mismas.
      calls.push([command, ...args.slice(8)]);
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
    };
    return { calls, mirror: new RepoMirror(root, run) };
  };

  it('la primera vez clona la rama del proyecto, con la URL tras "--"', async () => {
    const { calls, mirror } = recorder();
    const dir = await mirror.use(project, (repoDir) => Promise.resolve(repoDir));
    expect(dir).toBe(mirror.dirFor(project));
    expect(dir).toMatch(/\/demo-[0-9a-f]{10}$/);
    expect(calls).toEqual([
      ['git', 'clone', '--quiet', '--branch', 'main', '--', project.repoUrl, dir],
    ]);
  });

  it('desactiva los transportes que ejecutan comandos y las preguntas por terminal', async () => {
    const seen: string[][] = [];
    const run: ProcessRunner = (_command, args) => {
      seen.push([...args]);
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
    };
    await new RepoMirror(root, run).use(project, () => Promise.resolve());
    expect(seen[0]?.slice(0, 8)).toEqual([
      '-c',
      'protocol.ext.allow=never',
      '-c',
      'protocol.file.allow=user',
      '-c',
      'core.askPass=',
      '-c',
      'credential.interactive=false',
    ]);
  });

  it.each([
    ['URL que parece opción', { repoUrl: '--upload-pack=touch /tmp/x' }],
    ['transporte ext', { repoUrl: 'ext::sh -c "touch /tmp/x"' }],
    ['ruta local', { repoUrl: '/etc' }],
    ['rama que parece opción', { defaultBranch: '--orphan' }],
    ['nombre con barra', { name: '../fuera' }],
  ])('no ejecuta git con: %s', async (_label, change) => {
    const { calls, mirror } = recorder();
    await expect(mirror.use({ ...project, ...change }, () => Promise.resolve())).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('si git falla, el error lo dice y la función no se llama', async () => {
    const run: ProcessRunner = () =>
      Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: repository not found' });
    let called = false;
    await expect(
      new RepoMirror(root, run).use(project, () => {
        called = true;
        return Promise.resolve();
      }),
    ).rejects.toThrow('git clone falló (código 128): fatal: repository not found');
    expect(called).toBe(false);
  });

  it('un proyecto cuya URL cambia usa otra carpeta', () => {
    const mirror = new RepoMirror(root);
    expect(mirror.dirFor(project)).not.toBe(
      mirror.dirFor({ ...project, repoUrl: 'https://github.com/example/otro.git' }),
    );
  });
});

describe('RepoMirror: con git de verdad', () => {
  let root: string;
  let origin: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      'git',
      ['-c', 'user.name=prueba', '-c', 'user.email=prueba@example.com', ...args],
      {
        cwd,
        stdio: 'pipe',
      },
    ).toString();

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-mirror-'));
    origin = join(root, 'origen');
    execFileSync('git', ['init', '--quiet', '--initial-branch', 'main', origin]);
    await writeFile(join(origin, 'README.md'), 'uno\n');
    git(origin, 'add', '.');
    git(origin, 'commit', '--quiet', '-m', 'uno');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /** Como el origen de prueba es una carpeta local, se salta solo la validación de la URL. */
  class LocalMirror extends RepoMirror {
    constructor(mirrorRoot: string) {
      super(mirrorRoot, (command, args, options) => {
        const real = args.map((arg) => (arg === 'https://example.com/origen.git' ? origin : arg));
        return import('@code-mill/sandbox').then(({ spawnProcess }) =>
          spawnProcess(command, real, options),
        );
      });
    }
  }
  const local = { ...project, repoUrl: 'https://example.com/origen.git' };

  it('clona, y en la siguiente ejecución trae lo nuevo y descarta lo que se haya ensuciado', async () => {
    const mirror = new LocalMirror(join(root, 'espejos'));
    const dir = await mirror.use(local, (repoDir) => Promise.resolve(repoDir));
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('uno\n');

    // El origen avanza y el espejo queda sucio.
    await writeFile(join(origin, 'README.md'), 'dos\n');
    git(origin, 'commit', '--quiet', '-am', 'dos');
    await writeFile(join(dir, 'README.md'), 'cambio local\n');
    await writeFile(join(dir, 'basura.txt'), 'x');

    await mirror.use(local, () => Promise.resolve());
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('dos\n');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
  });

  it('dos ejecuciones del mismo proyecto no se pisan: van una detrás de otra', async () => {
    const mirror = new LocalMirror(join(root, 'espejos'));
    const order: string[] = [];
    const use = (label: string, ms: number) =>
      mirror.use(local, async () => {
        order.push(`${label} entra`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        order.push(`${label} sale`);
      });
    await Promise.all([use('a', 40), use('b', 5)]);
    expect(order).toEqual(['a entra', 'a sale', 'b entra', 'b sale']);
  });

  it('si una falla, la siguiente del mismo proyecto corre igual', async () => {
    const mirror = new LocalMirror(join(root, 'espejos'));
    await expect(mirror.use(local, () => Promise.reject(new Error('falló')))).rejects.toThrow(
      'falló',
    );
    await expect(mirror.use(local, () => Promise.resolve('bien'))).resolves.toBe('bien');
  });
});

describe('artifactName', () => {
  it.each([
    ['respuesta.md', 'respuesta.md'],
    ['informes/2026/resumen final.md', 'informes__2026__resumen_final.md'],
    ['.oculto', 'oculto'],
    ['--force', 'force'],
    ['ñandú.txt', 'and_.txt'],
    ['///', 'artefacto'],
  ])('%s → %s', (input, expected) => {
    expect(artifactName(input)).toBe(expected);
  });
});
