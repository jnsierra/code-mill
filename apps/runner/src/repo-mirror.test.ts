import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnProcess, type ProcessRunner } from '@code-mill/sandbox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { artifactName } from './artifacts.js';
import { gitSshCommand, type GitAccounts } from './git-accounts.js';
import { DEFAULT_HOOKS_DIR, RepoMirror, type JobProject, type RepoJob } from './repo-mirror.js';

const project: JobProject = {
  name: 'demo',
  repoName: 'principal',
  repoUrl: 'https://github.com/example/demo.git',
  gitAccount: null,
  engineProfile: null,
  defaultBranch: 'main',
  allowedNetworkHosts: [],
  forbiddenBranches: [],
  protectedPaths: ['.github/'],
  forbiddenCommitPrefixes: [],
  gitAuthor: { name: 'code-mill', email: 'code-mill@localhost' },
};

let jobCounter = 0;
/** Un trabajo de solo lectura sobre el branch base, salvo lo que se cambie. */
function makeJob(
  overrides: Partial<Omit<RepoJob, 'project'>> & { project?: Partial<JobProject> } = {},
): RepoJob {
  jobCounter += 1;
  const runId = `00000000-0000-4000-8000-${String(jobCounter).padStart(12, '0')}`;
  return {
    runId,
    sandboxName: `cm-${runId}`,
    repoAccess: 'read',
    workBranch: null,
    ...overrides,
    project: { ...project, ...overrides.project },
  };
}

/** `git` de las pruebas: con autor fijo y sin la configuración del usuario que las corre. */
const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      '-c',
      'user.name=prueba',
      '-c',
      'user.email=prueba@example.com',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'protocol.file.allow=always',
      ...args,
    ],
    { cwd, stdio: 'pipe' },
  ).toString();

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
    const dir = await mirror.use(makeJob(), (repoDir) => Promise.resolve(repoDir));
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
    await new RepoMirror(root, run).use(makeJob(), () => Promise.resolve());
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
    await expect(
      mirror.use(makeJob({ project: change }), () => Promise.resolve()),
    ).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it.each([
    ['escribe sin branch', { repoAccess: 'write' as const }],
    ['branch sin el prefijo', { workBranch: 'feature/x' }],
    ['branch que parece opción', { workBranch: '--orphan' }],
    [
      'el branch base',
      { workBranch: 'code-mill/base', project: { defaultBranch: 'code-mill/base' } },
    ],
    [
      'un branch prohibido',
      { workBranch: 'code-mill/no', project: { forbiddenBranches: ['code-mill/no'] } },
    ],
  ])('no prepara el repo con: %s', async (_label, change) => {
    const { calls, mirror } = recorder();
    await expect(mirror.use(makeJob(change), () => Promise.resolve())).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it('con branch de trabajo: lo busca en el remoto y, si no está, lo crea desde el base', async () => {
    const calls: string[][] = [];
    // rev-parse falla: el branch todavía no existe en el remoto.
    const run: ProcessRunner = (command, args) => {
      calls.push([command, ...args.slice(8)]);
      return Promise.resolve({
        exitCode: args.includes('rev-parse') ? 1 : 0,
        stdout: '',
        stderr: '',
      });
    };
    const mirror = new RepoMirror(root, run);
    const job = makeJob({ repoAccess: 'write', workBranch: 'code-mill/abc12345' });
    const dir = await mirror.use(job, (repoDir) => Promise.resolve(repoDir));
    expect(calls).toEqual([
      ['git', 'clone', '--quiet', '--branch', 'main', '--', project.repoUrl, dir],
      [
        'git',
        '-C',
        dir,
        'rev-parse',
        '--verify',
        '--quiet',
        'refs/remotes/origin/code-mill/abc12345^{commit}',
      ],
      [
        'git',
        '-C',
        dir,
        'checkout',
        '--quiet',
        '--force',
        '-B',
        'code-mill/abc12345',
        'refs/remotes/origin/main',
      ],
      ['git', '-C', dir, 'clean', '--quiet', '-ffdx'],
    ]);
  });

  it('si git falla, el error lo dice y la función no se llama', async () => {
    const run: ProcessRunner = () =>
      Promise.resolve({ exitCode: 128, stdout: '', stderr: 'fatal: repository not found' });
    let called = false;
    await expect(
      new RepoMirror(root, run).use(makeJob(), () => {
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

const LOCAL_URL = 'https://example.com/origen.git';
/** La misma carpeta de origen, como URL ssh: la única que admite una cuenta de git. */
const LOCAL_SSH_URL = 'git@example.com:origen.git';

/** Como el origen de prueba es una carpeta local, se salta solo la validación de la URL. */
function createLocalMirror(
  mirrorRoot: string,
  origin: string,
  hooksDir?: string,
  accounts?: GitAccounts,
) {
  /** Cada `git` que corrió, sin las opciones -c de seguridad. */
  const calls: string[][] = [];
  /** El `GIT_SSH_COMMAND` con que corrió cada uno, en el mismo orden. */
  const sshCommands: (string | undefined)[] = [];
  const mirror = new RepoMirror(
    mirrorRoot,
    (command, args, options) => {
      calls.push(args.slice(8));
      sshCommands.push(options?.env?.GIT_SSH_COMMAND);
      const real = args.map((arg) => (arg === LOCAL_URL || arg === LOCAL_SSH_URL ? origin : arg));
      return spawnProcess(command, real, options);
    },
    undefined,
    hooksDir,
    accounts,
  );
  return Object.assign(mirror, { calls, sshCommands });
}

describe('RepoMirror: con git de verdad', () => {
  let root: string;
  let origin: string;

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

  const localMirror = () => createLocalMirror(join(root, 'espejos'), origin);
  const local = () => makeJob({ project: { repoUrl: LOCAL_URL } });

  it('clona, y en la siguiente ejecución trae lo nuevo y descarta lo que se haya ensuciado', async () => {
    const mirror = localMirror();
    const dir = await mirror.use(local(), (repoDir) => Promise.resolve(repoDir));
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('uno\n');

    // El origen avanza y el espejo queda sucio.
    await writeFile(join(origin, 'README.md'), 'dos\n');
    git(origin, 'commit', '--quiet', '-am', 'dos');
    await writeFile(join(dir, 'README.md'), 'cambio local\n');
    await writeFile(join(dir, 'basura.txt'), 'x');

    await mirror.use(local(), () => Promise.resolve());
    expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('dos\n');
    expect(git(dir, 'status', '--porcelain')).toBe('');
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('main');
  });

  it('dos ejecuciones del mismo proyecto no se pisan: van una detrás de otra', async () => {
    const mirror = localMirror();
    const order: string[] = [];
    const use = (label: string, ms: number) =>
      mirror.use(local(), async () => {
        order.push(`${label} entra`);
        await new Promise((resolve) => setTimeout(resolve, ms));
        order.push(`${label} sale`);
      });
    await Promise.all([use('a', 40), use('b', 5)]);
    expect(order).toEqual(['a entra', 'a sale', 'b entra', 'b sale']);
  });

  it('checkoutBase deja el branch base al día en una carpeta aparte, sin hooks ni remoto', async () => {
    const mirror = localMirror();
    await mirror.use(local(), () => Promise.resolve());
    // El origen avanza; el espejo todavía no lo sabe.
    await writeFile(join(origin, 'README.md'), 'dos\n');
    git(origin, 'commit', '--quiet', '-am', 'dos');
    const head = git(origin, 'rev-parse', 'HEAD').trim();

    const target = join(root, 'grabacion', 'repo');
    const sha = await mirror.checkoutBase(
      { ...project, repoUrl: LOCAL_URL },
      target,
      new AbortController().signal,
    );
    expect(sha).toBe(head);
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('dos\n');
    expect(git(target, 'rev-parse', 'HEAD').trim()).toBe(head);
    // Sin branch: el commit suelto. Y el remoto es el espejo, no el origen.
    expect(git(target, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('HEAD');
    expect(git(target, 'remote', 'get-url', 'origin').trim()).toBe(
      mirror.dirFor({ ...project, repoUrl: LOCAL_URL }),
    );
    // Ningún hook del repo corre en el host al sacar los archivos.
    expect(mirror.calls.at(-1)).toEqual(
      expect.arrayContaining(['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', head]),
    );
    // Borrar la carpeta no toca el espejo.
    await rm(join(root, 'grabacion'), { recursive: true, force: true });
    await mirror.use(local(), (dir) => readFile(join(dir, 'README.md'), 'utf8'));
  });

  describe('syncReference: copia de consulta de un repo de referencia', () => {
    const referenceProject = { ...project, repoUrl: LOCAL_URL };
    const dirs = async () => {
      const tmp = join(root, 'referencia', '.tmp');
      await mkdir(join(root, 'referencia', 'demo'), { recursive: true });
      await mkdir(tmp);
      return { target: join(root, 'referencia', 'demo', 'backend'), tmp };
    };

    it('deja el branch base al día, con su historia y la URL del repo como origen', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      const head = git(origin, 'rev-parse', 'HEAD').trim();

      const first = await mirror.syncReference(referenceProject, target, tmp);
      expect(first).toEqual({ commit: head, changed: true });
      expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('uno\n');
      expect(git(target, 'rev-parse', 'HEAD').trim()).toBe(head);
      expect(git(target, 'log', '--format=%s').trim()).toBe('uno');
      // El origen de la copia es la URL del repo: la ruta del espejo del host no entra al sandbox.
      // (El `git` de estas pruebas cambia esa URL por la carpeta de origen local.)
      expect(mirror.calls).toContainEqual(
        expect.arrayContaining(['remote', 'set-url', 'origin', LOCAL_URL]),
      );
      expect(git(target, 'remote', 'get-url', 'origin').trim()).toBe(origin);
      expect(await readFile(join(target, '.git', 'config'), 'utf8')).not.toContain(
        join(root, 'espejos'),
      );
      // Ningún hook del repo corre en el host al sacar los archivos, y no queda nada a medias.
      expect(mirror.calls).toContainEqual(
        expect.arrayContaining(['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', head]),
      );
      expect(await readdir(tmp)).toEqual([]);
    });

    it('si ya está en el commit del remoto no toca nada; cuando el remoto avanza, la cambia de una vez', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      await mirror.syncReference(referenceProject, target, tmp);
      const before = (await stat(target)).ino;

      const same = await mirror.syncReference(referenceProject, target, tmp);
      expect(same.changed).toBe(false);
      // La misma carpeta, no una nueva: un sandbox que la esté leyendo no nota nada.
      expect((await stat(target)).ino).toBe(before);

      await writeFile(join(origin, 'README.md'), 'dos\n');
      await writeFile(join(origin, 'nuevo.txt'), 'x');
      git(origin, 'add', '.');
      git(origin, 'commit', '--quiet', '-m', 'dos');
      const head = git(origin, 'rev-parse', 'HEAD').trim();
      const updated = await mirror.syncReference(referenceProject, target, tmp);
      expect(updated).toEqual({ commit: head, changed: true });
      expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('dos\n');
      expect(await readFile(join(target, 'nuevo.txt'), 'utf8')).toBe('x');
      // La copia anterior se quitó y no queda nada temporal.
      expect(await readdir(tmp)).toEqual([]);
      expect(await readdir(dirname(target))).toEqual(['backend']);
    });

    it('una copia que alguien ensució o dejó a medias se reemplaza por la del remoto', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      // Una carpeta que no es un repo.
      await mkdir(target);
      await writeFile(join(target, 'basura.txt'), 'x');
      const head = git(origin, 'rev-parse', 'HEAD').trim();
      expect(await mirror.syncReference(referenceProject, target, tmp)).toEqual({
        commit: head,
        changed: true,
      });
      expect(await readdir(target)).toEqual(['.git', 'README.md']);
    });

    it('la copia trae solo el branch base: nada del trabajo de otros que haya en el espejo', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      // En el remoto hay además un branch de un requerimiento, que el espejo también trae.
      git(origin, 'checkout', '--quiet', '-b', 'code-mill/secreto');
      await writeFile(join(origin, 'en-curso.txt'), 'trabajo de otro paso\n');
      git(origin, 'add', '.');
      git(origin, 'commit', '--quiet', '-m', 'en curso');
      const other = git(origin, 'rev-parse', 'HEAD').trim();
      git(origin, 'checkout', '--quiet', 'main');

      await mirror.syncReference(referenceProject, target, tmp);
      const espejo = mirror.dirFor(referenceProject);
      // El espejo sí lo tiene; la copia de consulta, no: ni la referencia ni el objeto.
      expect(git(espejo, 'cat-file', '-t', other).trim()).toBe('commit');
      expect(() => git(target, 'cat-file', '-e', other)).toThrow();
      const refs = git(target, 'for-each-ref', '--format=%(refname)').trim().split('\n');
      expect(refs).toContain('refs/remotes/origin/main');
      expect(refs.filter((ref) => !ref.endsWith('/main') && !ref.endsWith('/HEAD'))).toEqual([]);
    });

    it('se corta al cancelar: no deja una copia a medias ni toca la que había', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      await mirror.syncReference(referenceProject, target, tmp);
      const aborter = new AbortController();
      aborter.abort();
      await expect(
        mirror.syncReference(referenceProject, target, tmp, aborter.signal),
      ).rejects.toThrow();
      expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('uno\n');
      expect(await readdir(tmp)).toEqual([]);
    });

    it('si el branch no está en el remoto falla sin tocar la copia que había', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      await mirror.syncReference(referenceProject, target, tmp);
      await expect(
        mirror.syncReference({ ...referenceProject, defaultBranch: 'no-existe' }, target, tmp),
      ).rejects.toThrow();
      expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('uno\n');
      expect(await readdir(tmp)).toEqual([]);
    });

    it('no acepta carpetas relativas, un branch que parece opción ni una URL que no sea de un repo', async () => {
      const mirror = localMirror();
      const { target, tmp } = await dirs();
      await expect(mirror.syncReference(referenceProject, 'relativa', tmp)).rejects.toThrow();
      await expect(mirror.syncReference(referenceProject, target, 'tmp')).rejects.toThrow();
      await expect(
        mirror.syncReference({ ...referenceProject, defaultBranch: '--force' }, target, tmp),
      ).rejects.toThrow();
      await expect(
        mirror.syncReference({ ...referenceProject, repoUrl: '--upload-pack=x' }, target, tmp),
      ).rejects.toThrow();
      expect(mirror.calls).toEqual([]);
    });

    it('con cuenta de git, solo clona y trae con la llave del perfil', async () => {
      const key = join(root, 'llave');
      await writeFile(key, 'x');
      const account = { sshKey: key };
      const mirror = createLocalMirror(
        join(root, 'espejos'),
        origin,
        undefined,
        new Map([['banco', account]]),
      );
      const { target, tmp } = await dirs();
      await mirror.syncReference(
        { ...project, repoUrl: LOCAL_SSH_URL, gitAccount: 'banco' },
        target,
        tmp,
      );
      const used = mirror.sshCommands.filter((command) => command !== undefined);
      expect(used).toEqual([gitSshCommand(account)]);
      // Un perfil que el runner no tiene falla antes de tocar nada.
      await expect(
        mirror.syncReference(
          { ...project, repoUrl: LOCAL_SSH_URL, gitAccount: 'otra' },
          join(dirname(target), 'web'),
          tmp,
        ),
      ).rejects.toThrow(/otra/);
      expect(await readdir(dirname(target))).toEqual(['backend']);
    });
  });

  it('checkoutBase no acepta una carpeta relativa ni un branch base que parece opción', async () => {
    const mirror = localMirror();
    await expect(
      mirror.checkoutBase({ ...project, repoUrl: LOCAL_URL }, 'relativa', never),
    ).rejects.toThrow(/inválida/);
    await expect(
      mirror.checkoutBase(
        { ...project, repoUrl: LOCAL_URL, defaultBranch: '--orphan' },
        join(root, 'x'),
        never,
      ),
    ).rejects.toThrow();
    expect(mirror.calls).toEqual([]);
  });

  it('checkoutBranch deja el branch del requerimiento como está en el remoto, sin hooks', async () => {
    const mirror = localMirror();
    git(origin, 'checkout', '--quiet', '-b', 'code-mill/abcd1234');
    await writeFile(join(origin, 'App.tsx'), 'del agente\n');
    git(origin, 'add', '.');
    git(origin, 'commit', '--quiet', '-m', 'agente');
    const head = git(origin, 'rev-parse', 'HEAD').trim();
    git(origin, 'checkout', '--quiet', 'main');

    const target = join(root, 'grabacion', 'branch');
    const sha = await mirror.checkoutBranch(
      { ...project, repoUrl: LOCAL_URL },
      'code-mill/abcd1234',
      target,
      never,
    );
    expect(sha).toBe(head);
    expect(await readFile(join(target, 'App.tsx'), 'utf8')).toBe('del agente\n');
    expect(git(target, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('HEAD');
    expect(mirror.calls.at(-1)).toEqual(
      expect.arrayContaining(['-c', 'core.hooksPath=/dev/null', 'checkout', '--detach', head]),
    );
    // El espejo sigue en el base.
    const branch = await mirror.use(local(), (dir) =>
      Promise.resolve(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()),
    );
    expect(branch).toBe('main');
  });

  it('checkoutBranch: un branch que no subió nadie, o que no es del requerimiento, no se saca', async () => {
    const mirror = localMirror();
    const dest = join(root, 'grabacion', 'x');
    await expect(
      mirror.checkoutBranch({ ...project, repoUrl: LOCAL_URL }, 'code-mill/nadie123', dest, never),
    ).rejects.toThrow(/no está en el remoto: ningún paso subió commits/);
    const before = mirror.calls.length;
    for (const branch of ['main', '--orphan', 'otra/cosa', 'code-mill/../main']) {
      await expect(
        mirror.checkoutBranch({ ...project, repoUrl: LOCAL_URL }, branch, dest, never),
      ).rejects.toThrow();
    }
    expect(mirror.calls.length).toBe(before);
  });

  it('si una falla, la siguiente del mismo proyecto corre igual', async () => {
    const mirror = localMirror();
    await expect(mirror.use(local(), () => Promise.reject(new Error('falló')))).rejects.toThrow(
      'falló',
    );
    await expect(mirror.use(local(), () => Promise.resolve('bien'))).resolves.toBe('bien');
  });
});

/** Un remoto vacío (bare) con un commit en `main`, y el clon desde el que se le suben cosas. */
async function createOrigin(root: string): Promise<{ origin: string; seed: string }> {
  const origin = join(root, 'origen.git');
  const seed = join(root, 'semilla');
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch', 'main', origin]);
  git(root, 'clone', '--quiet', origin, seed);
  await commit(seed, 'README.md', 'uno\n', 'uno');
  git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
  return { origin, seed };
}

async function commit(repo: string, file: string, content: string, message: string) {
  await mkdir(dirname(join(repo, file)), { recursive: true });
  await writeFile(join(repo, file), content);
  git(repo, 'add', '--all');
  git(repo, 'commit', '--quiet', '-m', message);
  return git(repo, 'rev-parse', 'HEAD').trim();
}

/** Las referencias del remoto, como `nombre hash`. */
const refsOf = (origin: string) =>
  git(origin, 'for-each-ref', '--format=%(refname) %(objectname)').trim().split('\n');

const never = new AbortController().signal;

describe('RepoMirror: push del branch de trabajo (barrera 1)', () => {
  let root: string;
  let origin: string;
  let seed: string;
  let mirror: ReturnType<typeof createLocalMirror>;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-push-'));
    ({ origin, seed } = await createOrigin(root));
    // Un hook que lo deja pasar todo: aquí quien rechaza es la barrera 1, sola.
    const hooks = join(root, 'hooks-permisivos');
    await mkdir(hooks);
    await writeFile(join(hooks, 'pre-push'), '#!/bin/sh\nexit 0\n');
    await chmod(join(hooks, 'pre-push'), 0o755);
    mirror = createLocalMirror(join(root, 'espejos'), origin, hooks);
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const writeJob = (overrides: Parameters<typeof makeJob>[0] = {}) =>
    makeJob({
      repoAccess: 'write',
      workBranch: 'code-mill/abc12345',
      ...overrides,
      project: { repoUrl: LOCAL_URL, ...overrides.project },
    });

  /**
   * Hace de `sbx create --clone`: prepara el espejo, lo clona en una carpeta que hace de
   * sandbox y deja en el espejo el remoto `sandbox-<nombre>`.
   */
  async function sandboxFor(job: RepoJob): Promise<{ dir: string; sandbox: string }> {
    const dir = await mirror.use(job, (repoDir) => Promise.resolve(repoDir));
    const sandbox = join(root, job.sandboxName);
    git(root, 'clone', '--quiet', dir, sandbox);
    git(dir, 'remote', 'add', `sandbox-${job.sandboxName}`, sandbox);
    return { dir, sandbox };
  }

  it('prepara el espejo en el branch del requerimiento, creado desde el base', async () => {
    const { dir, sandbox } = await sandboxFor(writeJob());
    expect(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('code-mill/abc12345');
    expect(git(dir, 'rev-parse', 'HEAD')).toBe(git(seed, 'rev-parse', 'HEAD'));
    // El sandbox arranca en ese mismo branch.
    expect(git(sandbox, 'rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('code-mill/abc12345');
  });

  it('si el branch ya está en el remoto, parte de ahí aunque el base haya avanzado', async () => {
    git(seed, 'checkout', '--quiet', '-b', 'code-mill/abc12345');
    const previous = await commit(seed, 'trabajo.txt', 'paso 1\n', 'paso 1');
    git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/code-mill/abc12345');
    git(seed, 'checkout', '--quiet', 'main');
    await commit(seed, 'README.md', 'dos\n', 'dos');
    git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');

    const { dir } = await sandboxFor(writeJob());
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(previous);
    expect(await readFile(join(dir, 'trabajo.txt'), 'utf8')).toBe('paso 1\n');

    // Una ejecución de solo lectura también puede partir de ese branch.
    const reader = await mirror.use(
      makeJob({ workBranch: 'code-mill/abc12345', project: { repoUrl: LOCAL_URL } }),
      (repoDir) => Promise.resolve(git(repoDir, 'rev-parse', 'HEAD').trim()),
    );
    expect(reader).toBe(previous);
  });

  it('sube los commits del agente a su branch y dice cuáles', async () => {
    const job = writeJob();
    const { dir, sandbox } = await sandboxFor(job);
    const first = await commit(sandbox, 'src/a.txt', 'a\n', 'primer cambio');
    const second = await commit(sandbox, 'src/b.txt', 'b\n', 'segundo cambio');

    expect(await mirror.deliver(job, never)).toEqual({
      status: 'pushed',
      branch: 'code-mill/abc12345',
      from: null,
      to: second,
      commitCount: 2,
      commits: [
        { sha: second, subject: 'segundo cambio' },
        { sha: first, subject: 'primer cambio' },
      ],
    });
    const main = git(seed, 'rev-parse', 'HEAD').trim();
    expect(refsOf(origin)).toEqual([
      `refs/heads/code-mill/abc12345 ${second}`,
      `refs/heads/main ${main}`,
    ]);
    // No queda la referencia temporal, y la carpeta de trabajo del espejo no cambió.
    expect(git(dir, 'for-each-ref', 'refs/cm-incoming')).toBe('');
    expect(git(dir, 'rev-parse', 'HEAD').trim()).toBe(main);
  });

  it('con cuenta de git, trae y sube con la llave del perfil y pasa por las mismas barreras', async () => {
    const hooks = join(root, 'hooks-permisivos');
    const key = '/llaves/banco';
    const withKey = createLocalMirror(
      join(root, 'espejos-banco'),
      origin,
      hooks,
      new Map([['banco', { sshKey: key }]]),
    );
    const job = writeJob({ project: { repoUrl: LOCAL_SSH_URL, gitAccount: 'banco' } });
    const dir = await withKey.use(job, (repoDir) => Promise.resolve(repoDir));
    expect(dir).not.toBe(mirror.dirFor({ ...project, repoUrl: LOCAL_SSH_URL }));
    const sandbox = join(root, job.sandboxName);
    git(root, 'clone', '--quiet', dir, sandbox);
    git(dir, 'remote', 'add', `sandbox-${job.sandboxName}`, sandbox);
    const change = await commit(sandbox, '.github/workflows/x.yml', 'x\n', 'toca lo protegido');
    // La barrera 1 rechaza igual que sin cuenta.
    await expect(withKey.deliver(job, never)).resolves.toMatchObject({ status: 'rejected' });
    git(sandbox, 'reset', '--quiet', '--hard', 'HEAD~1');
    const good = await commit(sandbox, 'src/a.txt', 'a\n', 'cambio');
    expect(await withKey.deliver(job, never)).toMatchObject({ status: 'pushed', to: good });
    expect(refsOf(origin)).toContain(`refs/heads/code-mill/abc12345 ${good}`);
    expect(change).not.toBe(good);

    const ssh = gitSshCommand({ sshKey: key });
    const withEnv = withKey.calls.filter((_call, index) => withKey.sshCommands[index] === ssh);
    // clone, fetch de origin en cada entrega y el push; nada más lleva la llave.
    expect(
      withEnv.map((call) => call.find((arg) => ['clone', 'fetch', 'push'].includes(arg))),
    ).toEqual(['clone', 'fetch', 'fetch', 'push']);
    expect(withEnv.every((call) => !call.includes(`sandbox-${job.sandboxName}`))).toBe(true);
    expect(withKey.sshCommands.filter((value) => value !== undefined && value !== ssh)).toEqual([]);
  });

  it('el push es un refspec explícito por hash, sin --force, con el hook fijado y tras "--"', async () => {
    const job = writeJob({
      project: { forbiddenBranches: ['release'], forbiddenCommitPrefixes: ['[skip ci]'] },
    });
    const { dir, sandbox } = await sandboxFor(job);
    const sha = await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    await mirror.deliver(job, never);

    const push = mirror.calls.find((call) => call.includes('push'));
    expect(push).toEqual([
      '-c',
      `core.hooksPath=${join(root, 'hooks-permisivos')}`,
      '-c',
      'codemill.forbiddenbranch=main',
      '-c',
      'codemill.forbiddenbranch=release',
      '-c',
      'codemill.protectedpath=.github/',
      '-c',
      'codemill.forbiddenprefix=[skip ci]',
      '-C',
      dir,
      'push',
      '--quiet',
      '--no-follow-tags',
      '--recurse-submodules=no',
      '--no-signed',
      '--',
      'origin',
      `${sha}:refs/heads/code-mill/abc12345`,
    ]);
    const fetch = mirror.calls.find((call) => call.includes(`sandbox-${job.sandboxName}`));
    expect(fetch?.slice(-3)).toEqual([
      '--',
      `sandbox-${job.sandboxName}`,
      `+refs/heads/code-mill/abc12345:refs/cm-incoming/${job.runId}`,
    ]);
  });

  it('una segunda ejecución sobre el mismo branch sube solo lo nuevo, como avance rápido', async () => {
    const one = writeJob();
    const first = await sandboxFor(one);
    const base = await commit(first.sandbox, 'a.txt', 'a\n', 'paso 1');
    await mirror.deliver(one, never);

    const two = writeJob();
    const second = await sandboxFor(two);
    const next = await commit(second.sandbox, 'b.txt', 'b\n', 'paso 2');
    expect(await mirror.deliver(two, never)).toMatchObject({
      status: 'pushed',
      from: base,
      to: next,
      commits: [{ sha: next, subject: 'paso 2' }],
    });
    expect(git(origin, 'rev-parse', 'refs/heads/code-mill/abc12345').trim()).toBe(next);
  });

  it('sin commits nuevos no sube nada', async () => {
    const job = writeJob();
    await sandboxFor(job);
    const before = refsOf(origin);
    expect(await mirror.deliver(job, never)).toEqual({
      status: 'unchanged',
      branch: 'code-mill/abc12345',
    });
    expect(refsOf(origin)).toEqual(before);
    expect(mirror.calls.some((call) => call.includes('push'))).toBe(false);
  });

  it('lo que el agente deja en otro branch no sale del sandbox', async () => {
    const job = writeJob();
    const { dir, sandbox } = await sandboxFor(job);
    git(sandbox, 'checkout', '--quiet', '-b', 'otra-cosa');
    const stray = await commit(sandbox, 'a.txt', 'a\n', 'en otro branch');
    const before = refsOf(origin);

    expect(await mirror.deliver(job, never)).toMatchObject({ status: 'unchanged' });
    expect(refsOf(origin)).toEqual(before);
    expect(() => git(dir, 'cat-file', '-e', stray)).toThrow();
  });

  /** Comprueba el rechazo y que el remoto quedó exactamente como estaba. */
  async function expectRejected(job: RepoJob, reason: RegExp) {
    const before = refsOf(origin);
    const outcome = await mirror.deliver(job, never);
    expect(outcome).toMatchObject({ status: 'rejected' });
    expect(outcome.status === 'rejected' ? outcome.reason : '').toMatch(reason);
    expect(refsOf(origin)).toEqual(before);
    expect(mirror.calls.some((call) => call.includes('push'))).toBe(false);
  }

  it.each<[string, { workBranch?: string; project?: Partial<JobProject> }, RegExp]>([
    ['el branch base', { workBranch: 'main' }, /no empieza por code-mill\//],
    [
      'el branch base, aunque lleve el prefijo',
      { project: { defaultBranch: 'code-mill/abc12345' } },
      /es el branch base/,
    ],
    [
      'un branch prohibido',
      { project: { forbiddenBranches: ['code-mill/abc12345'] } },
      /es un branch prohibido/,
    ],
    ['un branch sin el prefijo', { workBranch: 'feature/x' }, /no empieza por code-mill\//],
    ['algo que parece una opción', { workBranch: '--force' }, /no empieza por code-mill\//],
  ])('rechaza subir a %s', async (_label, change, reason) => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    const tampered = { ...job, ...change, project: { ...job.project, ...change.project } };
    await expectRejected(tampered, reason);
  });

  it('rechaza lo que no es avance rápido (lo que haría un --force)', async () => {
    const one = writeJob();
    const first = await sandboxFor(one);
    await commit(first.sandbox, 'a.txt', 'a\n', 'paso 1');
    await mirror.deliver(one, never);

    // El agente reescribe la historia que ya está en el remoto.
    const two = writeJob();
    const second = await sandboxFor(two);
    git(second.sandbox, 'commit', '--quiet', '--amend', '-m', 'paso 1 reescrito');
    mirror.calls.length = 0;
    await expectRejected(two, /no es un avance rápido/);

    // Y también si retrocede al base.
    const three = writeJob();
    const third = await sandboxFor(three);
    git(third.sandbox, 'reset', '--quiet', '--hard', 'HEAD~1');
    mirror.calls.length = 0;
    await expectRejected(three, /no es un avance rápido/);
  });

  it.each([
    ['la agrega', '.github/workflows/ci.yml'],
    ['la escribe con otras mayúsculas', '.GitHub/workflows/ci.yml'],
  ])('rechaza un commit que toca una ruta protegida: %s', async (_label, file) => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio normal');
    await commit(sandbox, file, 'on: push\n', 'workflow');
    await commit(sandbox, 'b.txt', 'b\n', 'otro cambio normal');
    await expectRejected(job, /toca la ruta protegida \.github\/workflows\/ci\.yml/i);
  });

  it('rechaza la ruta protegida aunque un commit posterior la deshaga, y al moverla', async () => {
    const job = writeJob({ project: { protectedPaths: ['.github/', 'deploy'] } });
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'deploy/prod.sh', 'echo\n', 'agrega');
    git(sandbox, 'rm', '--quiet', '-r', 'deploy');
    git(sandbox, 'commit', '--quiet', '-m', 'quita');
    await expectRejected(job, /toca la ruta protegida deploy\/prod\.sh/);

    // Mover un archivo fuera de la ruta protegida también es tocarla.
    await commit(seed, 'deploy/prod.sh', 'echo\n', 'deploy legítimo');
    git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    const move = writeJob({
      workBranch: 'code-mill/mover',
      project: { protectedPaths: ['.github/', 'deploy'] },
    });
    const moved = await sandboxFor(move);
    git(moved.sandbox, 'mv', 'deploy/prod.sh', 'prod.sh');
    git(moved.sandbox, 'commit', '--quiet', '-m', 'mueve');
    mirror.calls.length = 0;
    await expectRejected(move, /toca la ruta protegida deploy\/prod\.sh/);
  });

  it('traer al branch lo que el base ya tiene en una ruta protegida no es tocarla', async () => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    // El base avanza con un workflow legítimo y el agente lo mezcla en su branch.
    await commit(seed, '.github/workflows/ci.yml', 'on: push\n', 'workflow del equipo');
    git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    git(sandbox, 'pull', '--quiet', '--no-rebase', '--no-edit', origin, 'main');

    const outcome = await mirror.deliver(job, never);
    expect(outcome).toMatchObject({ status: 'pushed', commitCount: 2 });
  });

  it.each([
    ['[skip ci] arreglo', '[skip ci]'],
    ['Release: 1.2.0', 'release:'],
    ['  release: con espacios delante', 'release:'],
  ])('rechaza un commit cuyo asunto es "%s"', async (subject, prefix) => {
    const job = writeJob({ project: { forbiddenCommitPrefixes: ['[skip ci]', 'release:'] } });
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', subject);
    await commit(sandbox, 'b.txt', 'b\n', 'cambio normal');
    await expectRejected(job, new RegExp(`empieza con "${prefix.replace(/[[\]]/g, '\\$&')}"`));
  });

  it('un prefijo prohibido en medio del asunto no molesta', async () => {
    const job = writeJob({ project: { forbiddenCommitPrefixes: ['release:'] } });
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'prepara release: notas');
    expect(await mirror.deliver(job, never)).toMatchObject({ status: 'pushed' });
  });

  it('si el agente borró o renombró su branch, lo dice y no sube nada', async () => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    git(sandbox, 'branch', '--quiet', '-m', 'otro-nombre');
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    await expectRejected(job, /el sandbox no tiene el branch code-mill\/abc12345/);
  });

  it('una ejecución de solo lectura no sube nada aunque el agente haga commits', async () => {
    const job = makeJob({ project: { repoUrl: LOCAL_URL } });
    const { dir, sandbox } = await sandboxFor(job);
    const stray = await commit(sandbox, 'a.txt', 'a\n', 'commit en main');
    const before = refsOf(origin);

    await expect(mirror.deliver(job, never)).rejects.toThrow(/solo se sube/);
    expect(refsOf(origin)).toEqual(before);
    expect(() => git(dir, 'cat-file', '-e', stray)).toThrow();
    expect(mirror.calls.some((call) => call.includes('push'))).toBe(false);
  });

  it('si la ejecución ya se detuvo, no trae ni sube nada', async () => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);
    const stopped = new AbortController();
    stopped.abort();
    mirror.calls.length = 0;

    expect(await mirror.deliver(job, stopped.signal)).toEqual({ status: 'aborted' });
    expect(refsOf(origin)).toEqual(before);
    expect(mirror.calls).toEqual([]);
  });

  it('si se detiene mientras revisa, tampoco sube', async () => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);
    const stopping = new AbortController();
    // Se detiene justo cuando termina de revisar los commits, antes del push.
    const watched = new RepoMirror(
      join(root, 'espejos'),
      async (command, args, options) => {
        const result = await spawnProcess(
          command,
          args.map((arg) => (arg === LOCAL_URL ? origin : arg)),
          options,
        );
        if (args.includes('diff-tree')) stopping.abort();
        return result;
      },
      undefined,
      join(root, 'hooks-permisivos'),
    );

    expect(await watched.deliver(job, stopping.signal)).toEqual({ status: 'aborted' });
    expect(refsOf(origin)).toEqual(before);
  });

  it('sin el hook de la barrera 2 no hace push', async () => {
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);

    for (const prepare of [
      () => rm(join(root, 'hooks-permisivos', 'pre-push')),
      async () => {
        await writeFile(join(root, 'hooks-permisivos', 'pre-push'), '#!/bin/sh\nexit 0\n');
        await chmod(join(root, 'hooks-permisivos', 'pre-push'), 0o644);
      },
    ]) {
      await prepare();
      await expect(mirror.deliver(job, never)).rejects.toThrow(/falta el hook pre-push/);
      expect(refsOf(origin)).toEqual(before);
    }
  });

  it('si el remoto rechaza el push, el resultado es un rechazo con su motivo', async () => {
    // Un hook que rechaza hace de remoto que no acepta el push.
    await writeFile(
      join(root, 'hooks-permisivos', 'pre-push'),
      '#!/bin/sh\necho "no se admite" >&2\nexit 1\n',
    );
    const job = writeJob();
    const { sandbox } = await sandboxFor(job);
    await commit(sandbox, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);

    const outcome = await mirror.deliver(job, never);
    expect(outcome).toMatchObject({ status: 'rejected' });
    expect(outcome.status === 'rejected' ? outcome.reason : '').toMatch(
      /git push falló.*no se admite/,
    );
    expect(refsOf(origin)).toEqual(before);
  });

  it('con las dos barreras de verdad, un push válido pasa', async () => {
    const real = createLocalMirror(join(root, 'espejos-reales'), origin);
    await real.assertHook();
    const job = writeJob({ project: { forbiddenCommitPrefixes: ['release:'] } });
    const dir = await real.use(job, (repoDir) => Promise.resolve(repoDir));
    const sandbox = join(root, job.sandboxName);
    git(root, 'clone', '--quiet', dir, sandbox);
    git(dir, 'remote', 'add', `sandbox-${job.sandboxName}`, sandbox);
    const sha = await commit(sandbox, 'a.txt', 'a\n', 'cambio');

    expect(await real.deliver(job, never)).toMatchObject({ status: 'pushed', to: sha });
    expect(git(origin, 'rev-parse', 'refs/heads/code-mill/abc12345').trim()).toBe(sha);
  });
});

describe('hook pre-push (barrera 2), con git push directo', () => {
  let root: string;
  let origin: string;
  let work: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-hook-'));
    ({ origin, seed: work } = await createOrigin(root));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  /**
   * `git push` tal cual, sin pasar por RepoMirror: solo con el hook fijado en el comando.
   * Devuelve lo que git escribió si el push falló, o `null` si pasó.
   */
  function push(config: string[], ...args: string[]): string | null {
    try {
      git(
        work,
        '-c',
        `core.hooksPath=${DEFAULT_HOOKS_DIR}`,
        ...config.flatMap((entry) => ['-c', entry]),
        'push',
        '--quiet',
        ...args,
      );
      return null;
    } catch (error) {
      return String((error as { stderr?: Buffer }).stderr);
    }
  }
  const REJECTED = /code-mill pre-push: rechazado: /;

  it('deja pasar un branch code-mill/ nuevo y su avance rápido', async () => {
    await commit(work, 'a.txt', 'a\n', 'paso 1');
    expect(push([], 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toBeNull();
    const next = await commit(work, 'b.txt', 'b\n', 'paso 2');
    expect(push([], 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toBeNull();
    expect(git(origin, 'rev-parse', 'refs/heads/code-mill/abc12345').trim()).toBe(next);
  });

  it.each([
    ['el branch base', 'HEAD:refs/heads/main'],
    ['otro branch', 'HEAD:refs/heads/feature/x'],
    ['un tag', 'HEAD:refs/tags/v1'],
    ['un branch que solo se parece', 'HEAD:refs/heads/code-millx/abc'],
    ['el prefijo sin nada detrás', 'HEAD:refs/heads/code-mill/'],
  ])('rechaza subir a %s', async (_label, refspec) => {
    await commit(work, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);
    expect(push([], 'origin', refspec)).toMatch(/rechazado: .*no es un branch code-mill\/|invalid/);
    expect(refsOf(origin)).toEqual(before);
  });

  it('sin el hook, ese mismo push al base habría pasado', async () => {
    const sha = await commit(work, 'a.txt', 'a\n', 'cambio');
    git(
      work,
      '-c',
      'core.hooksPath=/dev/null',
      'push',
      '--quiet',
      'origin',
      'HEAD:refs/heads/main',
    );
    expect(git(origin, 'rev-parse', 'refs/heads/main').trim()).toBe(sha);
  });

  it('rechaza el base y los prohibidos aunque lleven el prefijo', async () => {
    await commit(work, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);
    const config = ['codemill.forbiddenbranch=main', 'codemill.forbiddenbranch=code-mill/no'];
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/no')).toMatch(
      /rechazado: code-mill\/no es el branch base o un branch prohibido/,
    );
    expect(refsOf(origin)).toEqual(before);
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/si')).toBeNull();
  });

  it('rechaza borrar un branch', async () => {
    await commit(work, 'a.txt', 'a\n', 'cambio');
    expect(push([], 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toBeNull();
    const before = refsOf(origin);
    expect(push([], 'origin', ':refs/heads/code-mill/abc12345')).toMatch(/no se borran branches/);
    expect(push([], 'origin', '--delete', 'code-mill/abc12345')).toMatch(REJECTED);
    expect(refsOf(origin)).toEqual(before);
  });

  it('rechaza un push con --force que no es avance rápido', async () => {
    await commit(work, 'a.txt', 'a\n', 'paso 1');
    expect(push([], 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toBeNull();
    const before = refsOf(origin);

    git(work, 'commit', '--quiet', '--amend', '-m', 'paso 1 reescrito');
    expect(push([], '--force', 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toMatch(
      /rechazado: no es un avance rápido/,
    );
    expect(push([], 'origin', '+HEAD:refs/heads/code-mill/abc12345')).toMatch(
      /rechazado: no es un avance rápido/,
    );
    expect(refsOf(origin)).toEqual(before);
  });

  it('rechaza commits nuevos que tocan una ruta protegida', async () => {
    const config = ['codemill.protectedpath=.github/', 'codemill.protectedpath=deploy'];
    const before = refsOf(origin);
    await commit(work, 'a.txt', 'a\n', 'cambio normal');
    await commit(work, '.GitHub/workflows/ci.yml', 'on: push\n', 'workflow');
    git(work, 'rm', '--quiet', '-r', '.GitHub');
    git(work, 'commit', '--quiet', '-m', 'lo quita');
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toMatch(
      /rechazado: el commit [0-9a-f]+ toca la ruta protegida \.github/,
    );

    git(work, 'reset', '--quiet', '--hard', 'origin/main');
    await commit(work, 'deploy/prod.sh', 'echo\n', 'deploy');
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toMatch(
      /toca la ruta protegida deploy/,
    );
    expect(refsOf(origin)).toEqual(before);

    // Un archivo que solo se parece no es la ruta protegida.
    git(work, 'reset', '--quiet', '--hard', 'origin/main');
    await commit(work, 'deploy.md', 'notas\n', 'notas');
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toBeNull();
  });

  it('rechaza commits nuevos cuyo asunto empieza con un prefijo prohibido', async () => {
    const config = ['codemill.forbiddenprefix=[skip ci]', 'codemill.forbiddenprefix=release:'];
    const before = refsOf(origin);
    await commit(work, 'a.txt', 'a\n', 'Release: 1.2.0');
    await commit(work, 'b.txt', 'b\n', 'cambio normal');
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toMatch(
      /rechazado: el asunto del commit [0-9a-f]+ empieza con "release:"/,
    );

    git(work, 'reset', '--quiet', '--hard', 'origin/main');
    await commit(work, 'a.txt', 'a\n', '[skip ci] cambio');
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toMatch(
      /empieza con "\[skip ci\]"/,
    );
    expect(refsOf(origin)).toEqual(before);

    git(work, 'reset', '--quiet', '--hard', 'origin/main');
    await commit(work, 'a.txt', 'a\n', 'notas del release: listo');
    expect(push(config, 'origin', 'HEAD:refs/heads/code-mill/abc12345')).toBeNull();
  });

  it('si una de varias referencias no pasa, no sube ninguna', async () => {
    await commit(work, 'a.txt', 'a\n', 'cambio');
    const before = refsOf(origin);
    expect(
      push([], 'origin', 'HEAD:refs/heads/code-mill/abc12345', 'HEAD:refs/heads/main'),
    ).toMatch(REJECTED);
    expect(refsOf(origin)).toEqual(before);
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

describe('RepoMirror: cuenta de git del proyecto', () => {
  const SSH_URL = 'git@example.com:example/demo.git';
  const KEY = "/llaves/con espacio/it's";
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-cuentas-'));
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  });

  /** Anota cada `git` con su entorno; responde que todo salió bien. */
  const recorder = (accounts: GitAccounts = new Map([['banco', { sshKey: KEY }]])) => {
    const calls: { args: string[]; env: Readonly<Record<string, string>> | undefined }[] = [];
    const run: ProcessRunner = (_command, args, options) => {
      calls.push({ args: args.slice(8), env: options?.env });
      return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
    };
    return { calls, mirror: new RepoMirror(root, run, undefined, undefined, accounts) };
  };
  const withAccount = (gitAccount: string, repoUrl = SSH_URL) =>
    makeJob({ project: { repoUrl, gitAccount } });

  it('GIT_SSH_COMMAND usa solo la llave del perfil, citada para sh', () => {
    expect(gitSshCommand({ sshKey: KEY })).toBe(
      `ssh -i '/llaves/con espacio/it'\\''s' -o IdentitiesOnly=yes`,
    );
    expect(() => gitSshCommand({ sshKey: 'relativa' })).toThrow();
    expect(() => gitSshCommand({ sshKey: '/a\nb' })).toThrow();
  });

  it('clona y trae con la llave del perfil; sin cuenta, git corre con el entorno de siempre', async () => {
    const { calls, mirror } = recorder();
    await mirror.use(withAccount('banco'), () => Promise.resolve());
    // Como si el clon hubiera salido: la segunda vez trae lo nuevo.
    await mkdir(join(mirror.dirFor(withAccount('banco').project), '.git'), { recursive: true });
    await mirror.use(withAccount('banco'), () => Promise.resolve());
    const network = calls.filter(
      (call) => call.args.includes('clone') || call.args.includes('fetch'),
    );
    expect(
      network.map((call) => call.args.find((arg) => arg === 'clone' || arg === 'fetch')),
    ).toEqual(['clone', 'fetch']);
    for (const call of network) {
      expect(call.env?.GIT_SSH_COMMAND).toBe(gitSshCommand({ sshKey: KEY }));
      // El resto del entorno sigue: git necesita el PATH y el HOME del runner.
      expect(call.env?.PATH).toBe(process.env.PATH);
    }
    // Lo que no habla con el remoto no lleva la llave.
    for (const call of calls.filter((entry) => !network.includes(entry))) {
      expect(call.env).toBeUndefined();
    }

    const plain = recorder();
    await plain.mirror.use(makeJob(), () => Promise.resolve());
    expect(plain.calls.every((call) => call.env === undefined)).toBe(true);
  });

  it.each([
    ['un perfil que el runner no tiene', withAccount('personal'), /RUNNER_GIT_ACCOUNTS/],
    ['un nombre que es propiedad de Object', withAccount('constructor'), /RUNNER_GIT_ACCOUNTS/],
    ['un nombre que parece opción', withAccount('--upload-pack=x'), /./],
    ['una URL https', withAccount('banco', 'https://github.com/example/demo.git'), /ssh/],
  ])('falla antes de ejecutar git con %s', async (_label, job, message) => {
    const { calls, mirror } = recorder();
    let called = false;
    await expect(
      mirror.use(job, () => {
        called = true;
        return Promise.resolve();
      }),
    ).rejects.toThrow(message);
    await expect(
      mirror.deliver({ ...job, repoAccess: 'write', workBranch: 'code-mill/abc12345' }, never),
    ).rejects.toThrow(message);
    await expect(mirror.checkoutBase(job.project, join(root, 'grabacion'), never)).rejects.toThrow(
      message,
    );
    expect(called).toBe(false);
    expect(calls).toEqual([]);
    await expect(stat(join(root, 'grabacion'))).rejects.toThrow();
  });

  it('el espejo se separa por cuenta; sin cuenta, la carpeta es la de antes', () => {
    const mirror = new RepoMirror(root);
    const base = { ...project, repoUrl: SSH_URL };
    const hash = createHash('sha256').update(SSH_URL).digest('hex').slice(0, 10);
    expect(mirror.dirFor(base)).toBe(join(root, `demo-${hash}`));
    const banco = mirror.dirFor({ ...base, gitAccount: 'banco' });
    const personal = mirror.dirFor({ ...base, gitAccount: 'personal' });
    expect(new Set([mirror.dirFor(base), banco, personal]).size).toBe(3);
  });

  describe('con git de verdad', () => {
    let origin: string;
    beforeEach(async () => {
      origin = join(root, 'origen');
      execFileSync('git', ['init', '--quiet', '--initial-branch', 'main', origin]);
      await writeFile(join(origin, 'README.md'), 'uno\n');
      git(origin, 'add', '.');
      git(origin, 'commit', '--quiet', '-m', 'uno');
    });

    /** Espejo cuyo `SSH_URL` es en realidad la carpeta del origen. */
    const localMirror = (accounts: GitAccounts) =>
      new RepoMirror(
        join(root, 'espejos'),
        (command, args, options) =>
          spawnProcess(
            command,
            args.map((arg) => (arg === SSH_URL ? origin : arg)),
            options,
          ),
        undefined,
        undefined,
        accounts,
      );

    it('la misma URL con y sin cuenta, o con dos cuentas, usa espejos distintos', async () => {
      const mirror = localMirror(
        new Map([
          ['banco', { sshKey: KEY }],
          ['personal', { sshKey: '/llaves/personal' }],
        ]),
      );
      const dirs = await Promise.all(
        [null, 'banco', 'personal'].map((gitAccount) =>
          mirror.use(makeJob({ project: { repoUrl: SSH_URL, gitAccount } }), (dir) =>
            Promise.resolve(dir),
          ),
        ),
      );
      expect(new Set(dirs).size).toBe(3);
      for (const dir of dirs) {
        expect(await readFile(join(dir, 'README.md'), 'utf8')).toBe('uno\n');
      }
    });

    it('git invoca ssh con la llave del perfil (un ssh de mentira en el PATH)', async () => {
      const bin = join(root, 'bin');
      const log = join(root, 'ssh.log');
      await mkdir(bin);
      await writeFile(
        join(bin, 'ssh'),
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\necho 'sin red en la prueba' >&2\nexit 255\n`,
      );
      await chmod(join(bin, 'ssh'), 0o755);
      vi.stubEnv('PATH', `${bin}:${process.env.PATH ?? ''}`);
      vi.stubEnv('GIT_SSH', '');
      // Sin mapear la URL: git sale por ssh hacia un host que no existe.
      const mirror = new RepoMirror(
        join(root, 'espejos'),
        undefined,
        undefined,
        undefined,
        new Map([['banco', { sshKey: KEY }]]),
      );
      await expect(
        mirror.use(withAccount('banco', 'git@host-de-prueba.invalid:example/demo.git'), () =>
          Promise.resolve(),
        ),
      ).rejects.toThrow(/git clone falló/);
      const args = (await readFile(log, 'utf8')).split('\n');
      // La ruta llega entera, con su espacio y su comilla, como un solo argumento.
      expect(args.slice(0, 4)).toEqual(['-i', KEY, '-o', 'IdentitiesOnly=yes']);
      expect(args).toContain('git@host-de-prueba.invalid');
    });
  });
});
