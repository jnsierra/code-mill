import { describe, expect, it } from 'vitest';
import { createProjectRequestSchema, updateProjectRequestSchema } from './api.js';
import {
  DEFAULT_GIT_AUTHOR,
  WORK_BRANCH_PREFIX,
  commitPrefixSchema,
  gitAuthorEmailSchema,
  gitAuthorNameSchema,
  forbiddenPrefixOf,
  isProtectedPath,
  isWorkBranch,
  protectedPathSchema,
  pushEventPayloadSchema,
  shortIdOf,
  workBranchName,
  workBranchProblem,
} from './branches.js';
import { launchRunRequestSchema } from './runs-api.js';

describe('branch de un requerimiento', () => {
  it('se arma con el prefijo fijo y el id corto', () => {
    expect(WORK_BRANCH_PREFIX).toBe('code-mill/');
    expect(workBranchName('abc12345')).toBe('code-mill/abc12345');
    expect(workBranchName(shortIdOf('0B2F6C1E-6d0a-4b8e-9d55-0a4a3f0c9f11'))).toBe(
      'code-mill/0b2f6c1e',
    );
  });

  it.each(['', '-x', '--force', 'a/b', 'a..b', 'A', 'a b', 'ñ', 'a.lock', 'x'.repeat(64)])(
    'no arma un branch con el id "%s"',
    (id) => {
      expect(() => workBranchName(id)).toThrow();
    },
  );

  it.each([
    ['code-mill/abc12345', true],
    ['code-mill/req-7', true],
    ['code-mill/', false],
    ['code-mill', false],
    ['main', false],
    ['code-millx/abc', false],
    ['code-mill/a/b', false],
    ['refs/heads/code-mill/abc', false],
    ['code-mill/abc\n', false],
    ['--force', false],
  ])('%s es branch de trabajo: %s', (branch, expected) => {
    expect(isWorkBranch(branch)).toBe(expected);
  });

  it('no sirve el branch base ni uno prohibido, aunque lleven el prefijo', () => {
    const project = { defaultBranch: 'main', forbiddenBranches: ['release', 'code-mill/no'] };
    expect(workBranchProblem('code-mill/abc12345', project)).toBeNull();
    expect(workBranchProblem('main', project)).toMatch(/no empieza por code-mill\//);
    expect(workBranchProblem('release', project)).toMatch(/no empieza por code-mill\//);
    expect(workBranchProblem('code-mill/no', project)).toMatch(/branch prohibido/);
    expect(
      workBranchProblem('code-mill/base', {
        defaultBranch: 'code-mill/base',
        forbiddenBranches: [],
      }),
    ).toMatch(/branch base/);
  });
});

describe('rutas protegidas', () => {
  it.each(['.github/', '.github', 'deploy/prod', 'a_b/c-d.yml', 'Makefile'])(
    'acepta %s',
    (path) => {
      expect(protectedPathSchema.safeParse(path).success).toBe(true);
    },
  );

  it.each([
    '',
    '/etc/passwd',
    '../fuera',
    'a/../b',
    'a/./b',
    './a',
    'a//b',
    '-rf',
    '--all',
    '*.yml',
    ':(top)x',
    'a b',
    'a\nb',
    'x'.repeat(301),
  ])('rechaza "%s"', (path) => {
    expect(protectedPathSchema.safeParse(path).success).toBe(false);
  });

  it('protege el archivo de ese nombre y todo lo que hay debajo, sin distinguir mayúsculas', () => {
    const paths = ['.github/', 'deploy'];
    expect(isProtectedPath('.github/workflows/ci.yml', paths)).toBe(true);
    expect(isProtectedPath('.github', paths)).toBe(true);
    expect(isProtectedPath('.GitHub/workflows/ci.yml', paths)).toBe(true);
    expect(isProtectedPath('deploy', paths)).toBe(true);
    expect(isProtectedPath('deploy/prod.sh', paths)).toBe(true);
    expect(isProtectedPath('deploy.md', paths)).toBe(false);
    expect(isProtectedPath('.githubx/a', paths)).toBe(false);
    expect(isProtectedPath('src/.github/a', paths)).toBe(false);
    expect(isProtectedPath('README.md', paths)).toBe(false);
    expect(isProtectedPath('README.md', [])).toBe(false);
  });
});

describe('prefijos de commit prohibidos', () => {
  it('acepta texto de una línea y rechaza saltos y caracteres de control', () => {
    expect(commitPrefixSchema.parse('  [skip ci] ')).toBe('[skip ci]');
    expect(commitPrefixSchema.safeParse('release:').success).toBe(true);
    expect(commitPrefixSchema.safeParse('a\nb').success).toBe(false);
    expect(commitPrefixSchema.safeParse('a\u0000b').success).toBe(false);
    expect(commitPrefixSchema.safeParse('   ').success).toBe(false);
    expect(commitPrefixSchema.safeParse('x'.repeat(101)).success).toBe(false);
  });

  it('mira solo el comienzo del asunto, sin distinguir mayúsculas', () => {
    const prefixes = ['[skip ci]', 'release:'];
    expect(forbiddenPrefixOf('[skip ci] arreglo', prefixes)).toBe('[skip ci]');
    expect(forbiddenPrefixOf('Release: 1.0', prefixes)).toBe('release:');
    expect(forbiddenPrefixOf('  release: 1.0', prefixes)).toBe('release:');
    expect(forbiddenPrefixOf('notas del release: 1.0', prefixes)).toBeNull();
    expect(forbiddenPrefixOf('arreglo', prefixes)).toBeNull();
    expect(forbiddenPrefixOf('arreglo', [])).toBeNull();
  });
});

describe('proyecto: branches y push', () => {
  const base = { name: 'demo', repoUrl: 'https://github.com/org/repo.git' };

  it('por defecto protege .github/ y no prohíbe nada más', () => {
    expect(createProjectRequestSchema.parse(base)).toMatchObject({
      defaultBranch: 'main',
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
      forbiddenCommitPrefixes: [],
    });
  });

  it.each([
    ['branch prohibido que parece opción', { forbiddenBranches: ['--force'] }],
    ['branch prohibido con ..', { forbiddenBranches: ['a..b'] }],
    ['ruta protegida absoluta', { protectedPaths: ['/etc'] }],
    ['ruta protegida con ..', { protectedPaths: ['a/../../b'] }],
    ['prefijo con salto de línea', { forbiddenCommitPrefixes: ['a\nb'] }],
    ['demasiados branches', { forbiddenBranches: Array.from({ length: 51 }, (_, i) => `b${i}`) }],
  ])('rechaza %s', (_label, change) => {
    expect(createProjectRequestSchema.safeParse({ ...base, ...change }).success).toBe(false);
    expect(updateProjectRequestSchema.safeParse(change).success).toBe(false);
  });

  it('una ejecución lee salvo que se pida que escriba', () => {
    const run = {
      agentId: '0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f12',
      projectId: '0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f14',
      instruction: 'hola',
    };
    expect(launchRunRequestSchema.parse(run).repoAccess).toBe('read');
    expect(launchRunRequestSchema.parse({ ...run, repoAccess: 'write' }).repoAccess).toBe('write');
    expect(launchRunRequestSchema.safeParse({ ...run, repoAccess: 'admin' }).success).toBe(false);
  });
});

describe('evento push', () => {
  it('distingue subido, sin cambios y rechazado', () => {
    const branch = 'code-mill/abc12345';
    expect(
      pushEventPayloadSchema.safeParse({
        status: 'pushed',
        branch,
        from: null,
        to: 'a'.repeat(40),
        commitCount: 1,
        commits: [{ sha: 'a'.repeat(40), subject: 'cambio' }],
      }).success,
    ).toBe(true);
    expect(pushEventPayloadSchema.safeParse({ status: 'unchanged', branch }).success).toBe(true);
    expect(
      pushEventPayloadSchema.safeParse({ status: 'rejected', branch, reason: 'x' }).success,
    ).toBe(true);
    expect(pushEventPayloadSchema.safeParse({ status: 'rejected', branch }).success).toBe(false);
  });
});

describe('autor de los commits del agente', () => {
  it('admite nombres y correos normales, con acentos y espacios en el nombre', () => {
    expect(gitAuthorNameSchema.parse('  Fábrica de Ana  ')).toBe('Fábrica de Ana');
    expect(gitAuthorNameSchema.parse(DEFAULT_GIT_AUTHOR.name)).toBe('code-mill');
    expect(gitAuthorEmailSchema.parse(DEFAULT_GIT_AUTHOR.email)).toBe('code-mill@localhost');
    expect(gitAuthorEmailSchema.parse('bot+fabrica@example.com')).toBe('bot+fabrica@example.com');
  });

  it('rechaza lo que podría leerse como opción o romper la configuración de git', () => {
    for (const bad of [
      '',
      '-x',
      '--global',
      'a\nb',
      'a\rb',
      'a\u0000b',
      'Ana <ana@x>',
      'x'.repeat(101),
    ]) {
      expect(gitAuthorNameSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of ['', '-a@b', 'a b@c', 'a@b\nc', '<a@b>', 'sin-arroba', 'a@-b', 'a@']) {
      expect(gitAuthorEmailSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('un proyecto nuevo trae el autor por defecto, y se puede cambiar', () => {
    const project = { name: 'demo', repoUrl: 'https://github.com/example/demo.git' };
    expect(createProjectRequestSchema.parse(project)).toMatchObject({
      gitAuthorName: 'code-mill',
      gitAuthorEmail: 'code-mill@localhost',
    });
    expect(
      updateProjectRequestSchema.parse({ gitAuthorName: 'Ana', gitAuthorEmail: 'ana@example.com' }),
    ).toEqual({ gitAuthorName: 'Ana', gitAuthorEmail: 'ana@example.com' });
    expect(updateProjectRequestSchema.safeParse({ gitAuthorName: 'a\nb' }).success).toBe(false);
  });
});
