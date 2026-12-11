import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadRunnerConfig } from './config.js';
import {
  EngineCredentialError,
  engineAuthFailureMessage,
  engineProfileCommandEnv,
  loadEngineProfiles,
  looksLikeAuthFailure,
  readEngineCredential,
} from './engine-profiles.js';

/** Para capturar un rechazo: si la promesa se cumple, la prueba falla. */
const notRejected = (): Error => {
  throw new Error('se esperaba un fallo');
};

/** Valor inventado: no es una credencial de nadie. */
const VALUE = 'cred-inventada-para-pruebas-0001';

describe('archivo de perfiles de IA (RUNNER_ENGINE_PROFILES)', () => {
  let root: string;
  let credential: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-perfiles-'));
    credential = join(root, 'banco.anthropic');
    await writeFile(credential, `${VALUE}\n`, { mode: 0o600 });
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  const load = async (content: unknown, forbiddenDirs: string[] = []) => {
    const file = join(root, 'perfiles.json');
    await writeFile(file, typeof content === 'string' ? content : JSON.stringify(content));
    return loadEngineProfiles(file, { forbiddenDirs });
  };

  it('lee los perfiles por nombre, con fuente de archivo o de programa, sin leer ningún valor', async () => {
    const profiles = await load({
      profiles: {
        banco: { anthropic: { file: credential }, openai: { command: ['/bin/cat', credential] } },
        personal: { openai: { file: credential } },
      },
    });
    expect([...profiles.keys()]).toEqual(['banco', 'personal']);
    expect(profiles.get('banco')).toEqual({
      anthropic: { file: credential },
      openai: { command: ['/bin/cat', credential] },
    });
    expect(profiles.get('personal')?.anthropic).toBeUndefined();
    expect(profiles.get('constructor')).toBeUndefined();
    expect(JSON.stringify([...profiles])).not.toContain(VALUE);
  });

  it('rechaza lo que no cumple el formato, y no arranca con ello', async () => {
    const source = { anthropic: { file: credential } };
    await expect(load('{ no es json')).rejects.toThrow(/RUNNER_ENGINE_PROFILES/);
    await expect(load({ perfiles: {} })).rejects.toThrow(/inválido/);
    await expect(load({ profiles: { Banco: source } })).rejects.toThrow(/profiles\.(Banco|-x)/);
    await expect(load({ profiles: { '-x': source } })).rejects.toThrow(/profiles\.(Banco|-x)/);
    await expect(load({ profiles: { banco: {} } })).rejects.toThrow(/ninguna fuente/);
    await expect(load({ profiles: { banco: { google: { file: credential } } } })).rejects.toThrow(
      /inválido/,
    );
    await expect(
      load({ profiles: { banco: { anthropic: { file: 'relativa.txt' } } } }),
    ).rejects.toThrow(/ruta absoluta/);
    await expect(
      load({ profiles: { banco: { anthropic: { command: ['cat', credential] } } } }),
    ).rejects.toThrow(/ruta absoluta/);
    // Una línea de shell no es una lista de argumentos.
    await expect(
      load({ profiles: { banco: { anthropic: { command: `/bin/cat ${credential}` } } } }),
    ).rejects.toThrow(/inválido/);
    await expect(
      load({ profiles: { banco: { anthropic: { file: credential, value: VALUE } } } }),
    ).rejects.toThrow(/inválido/);
  });

  it('exige que el archivo exista, sea 0600 y esté fuera de las carpetas de los sandboxes', async () => {
    const profiles = (file: string) => ({ profiles: { banco: { anthropic: { file } } } });
    await expect(load(profiles(join(root, 'no-existe')))).rejects.toThrow(
      /perfil de IA "banco", anthropic.*no existe/,
    );
    await expect(load(profiles(root))).rejects.toThrow(/no es un archivo normal/);
    await chmod(credential, 0o644);
    await expect(load(profiles(credential))).rejects.toThrow(/0600/);
    await chmod(credential, 0o600);

    const work = join(root, 'trabajo');
    await mkdir(join(work, 'repos'), { recursive: true });
    const inside = join(work, 'repos', 'credencial');
    await writeFile(inside, VALUE, { mode: 0o600 });
    const error = await load(profiles(inside), [work]).then(
      notRejected,
      (e: unknown) => e as Error,
    );
    expect(error.message).toMatch(/guárdalo fuera/);
    expect(error.message).not.toContain(VALUE);
    // Una carpeta vecina con el mismo prefijo no cuenta como dentro.
    await expect(load(profiles(credential), [join(root, 'tra')])).resolves.toBeDefined();
  });

  it('exige que el programa de una fuente exista', async () => {
    await expect(
      load({ profiles: { banco: { openai: { command: [join(root, 'no-existe')] } } } }),
    ).rejects.toThrow(/el programa .* no existe/);
  });
});

describe('leer la credencial de una fuente', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'code-mill-credencial-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const fileWith = async (content: string, mode = 0o600) => {
    const file = join(root, 'credencial');
    await writeFile(file, content, { mode });
    await chmod(file, mode);
    return file;
  };

  it('lee el archivo en cada llamada: una renovación vale sin reiniciar', async () => {
    const file = await fileWith(`${VALUE}\n`);
    expect(await readEngineCredential({ file })).toBe(VALUE);
    await writeFile(file, 'cred-renovada-0002\r\n');
    expect(await readEngineCredential({ file })).toBe('cred-renovada-0002');
  });

  it('un archivo que falta, abierto a otros, vacío o de varias líneas falla sin decir el valor', async () => {
    const check = async (source: { file: string }, pattern: RegExp) => {
      const error = await readEngineCredential(source).then(
        notRejected,
        (e: unknown) => e as Error,
      );
      expect(error).toBeInstanceOf(EngineCredentialError);
      expect(error.message).toMatch(pattern);
      expect(error.message).not.toContain('cred-');
    };
    await check({ file: join(root, 'no-existe') }, /no existe/);
    await check({ file: await fileWith(VALUE, 0o640) }, /0600/);
    await check({ file: await fileWith('\n') }, /vacía/);
    await check({ file: await fileWith(`${VALUE}\ncred-otra-linea\n`) }, /más de una línea/);
    await check({ file: await fileWith('cred-'.repeat(5000)) }, /pesa más/);
  });

  it('una fuente de programa corre sin shell, con los argumentos en lista y sin el token del runner', async () => {
    const calls: { command: string; args: readonly string[]; env: unknown }[] = [];
    const value = await readEngineCredential(
      { command: ['/usr/local/bin/mi-token', 'banco; rm -rf /'] },
      {
        run: (command, args, options) => {
          calls.push({ command, args, env: options?.env });
          return Promise.resolve({ exitCode: 0, stdout: `${VALUE}\n`, stderr: '' });
        },
      },
    );
    expect(value).toBe(VALUE);
    expect(calls[0]?.command).toBe('/usr/local/bin/mi-token');
    expect(calls[0]?.args).toEqual(['banco; rm -rf /']);
    expect(
      engineProfileCommandEnv({
        PATH: '/usr/bin',
        HOME: '/Users/ana',
        RUNNER_TOKEN: 'token-del-runner',
      }),
    ).toEqual({ PATH: '/usr/bin', HOME: '/Users/ana' });
    expect(JSON.stringify(calls[0]?.env)).not.toContain('RUNNER_TOKEN');
  });

  it('con un programa de verdad: sin shell, el argumento llega tal cual', async () => {
    const file = await fileWith(VALUE);
    expect(await readEngineCredential({ command: ['/bin/cat', file] })).toBe(VALUE);
  });

  it('si el programa falla, el error no copia su salida', async () => {
    const error = await readEngineCredential(
      { command: ['/usr/local/bin/mi-token'] },
      {
        run: () =>
          Promise.resolve({ exitCode: 3, stdout: VALUE, stderr: `token ${VALUE} rechazado` }),
      },
    ).then(notRejected, (e: unknown) => e as Error);
    expect(error).toBeInstanceOf(EngineCredentialError);
    expect(error.message).toMatch(/código 3/);
    expect(error.message).not.toContain(VALUE);

    const thrown = await readEngineCredential(
      { command: ['/usr/local/bin/mi-token'] },
      { run: () => Promise.reject(new Error(`spawn falló con ${VALUE}`)) },
    ).then(notRejected, (e: unknown) => e as Error);
    expect(thrown.message).not.toContain(VALUE);
  });
});

describe('rechazo de la credencial por el motor', () => {
  it('reconoce los textos de un 401 y no confunde otros fallos', () => {
    for (const text of [
      'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}',
      'Invalid API key · Please run /login',
      'unexpected status 401 Unauthorized',
      'api_key_not_supported',
      'OAuth token has expired',
      // Lo que Claude Code escribe por stderr con una credencial que no sirve (medido con sbx real).
      "Claude Code couldn't verify your sign-in with Anthropic yet. Try again; if this persists, sign in again (claude auth login).",
    ]) {
      expect(looksLikeAuthFailure(text), text).toBe(true);
    }
    for (const text of [
      'El motor terminó con el código 1',
      'Reached max turns (10)',
      'rate limit exceeded (429)',
      'falló la prueba 4012',
    ]) {
      expect(looksLikeAuthFailure(text), text).toBe(false);
    }
  });

  it('el mensaje nombra el perfil y el servicio', () => {
    const message = engineAuthFailureMessage('banco', 'openai');
    expect(message).toContain('«banco»');
    expect(message).toContain('openai');
    expect(message).toContain('RUNNER_ENGINE_PROFILES');
  });
});

describe('RUNNER_ENGINE_PROFILES en la configuración', () => {
  const base = { RUNNER_TOKEN: 'token-de-prueba' };

  it('es opcional y tiene que ser una ruta absoluta', () => {
    expect(loadRunnerConfig(base).engineProfilesFile).toBeNull();
    expect(
      loadRunnerConfig({ ...base, RUNNER_ENGINE_PROFILES: '/etc/code-mill/perfiles.json' })
        .engineProfilesFile,
    ).toBe('/etc/code-mill/perfiles.json');
    expect(() => loadRunnerConfig({ ...base, RUNNER_ENGINE_PROFILES: 'perfiles.json' })).toThrow(
      /RUNNER_ENGINE_PROFILES: debe ser una ruta absoluta/,
    );
  });
});
