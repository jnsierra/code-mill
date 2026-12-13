import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SbxDriver, spawnProcess, type ProcessResult, type ProcessRunner } from './sbx.js';

/** Graba las llamadas a `sbx` y responde lo que diga cada prueba. */
function recorder(respond: (args: readonly string[]) => Partial<ProcessResult> = () => ({})) {
  const calls: string[][] = [];
  const run: ProcessRunner = (command, args, options) => {
    calls.push([command, ...args]);
    const result = { exitCode: 0, stdout: '', stderr: '', ...respond(args) };
    options?.onStdout?.(result.stdout);
    return Promise.resolve(result);
  };
  return { calls, driver: new SbxDriver({ run }) };
}

const spec = {
  name: 'cm-0b2f6c1e-6d0a-4b8e-9d55-0a4a3f0c9f11',
  engine: 'claude' as const,
  repoDir: '/srv/runner/repos/demo',
  memory: '4g',
  cpus: 2,
  allowedNetworkHosts: ['registry.npmjs.org', '*.example.com:443'],
};

describe('SbxDriver: secretos de APIs externas', () => {
  const name = spec.name;
  const secret = {
    host: 'api.figma.com',
    header: 'X-Figma-Token',
    placeholder: 'cm-api-0123456789abcdef0123456789abcdef',
    value: 'figd_valor-secreto',
  };
  const listing = JSON.stringify({
    secrets: [],
    custom_secrets: [
      { scope: 'global', placeholder: 'sbx-cs-global', secret: 'figd_M****' },
      { scope: name, placeholder: 'cm-api-aaaa', secret: 'figd_v****' },
      { scope: name, placeholder: 'cm-api-bbbb', secret: 'otro-****' },
      { scope: 'cm-otro', placeholder: 'cm-api-cccc', secret: 'x****' },
    ],
  });

  it('registra el secreto para el sandbox con el valor por la entrada estándar, nunca en un argumento', async () => {
    const calls: string[][] = [];
    const inputs: (string | undefined)[] = [];
    const driver = new SbxDriver({
      run: (command, args, options) => {
        calls.push([command, ...args]);
        inputs.push(options?.input);
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
      },
    });
    await driver.setSecret(name, secret);
    expect(calls).toEqual([
      [
        'sbx',
        '--no-input',
        'secret',
        'set-custom',
        '--sandbox',
        name,
        '--host',
        'api.figma.com',
        '--header',
        'X-Figma-Token',
        '--placeholder',
        secret.placeholder,
        '--value-stdin',
      ],
    ]);
    expect(inputs).toEqual([secret.value]);
    expect(calls.flat().join(' ')).not.toContain(secret.value);
  });

  it('si sbx falla, el error no copia su salida (puede traer parte del valor)', async () => {
    const { driver } = recorder(() => ({
      exitCode: 1,
      stderr: 'valor figd_valor-secreto rechazado',
    }));
    const error = await driver.setSecret(name, secret).catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain('figd_');
    expect((error as Error).message).toContain('api.figma.com');
  });

  it('rechaza host, encabezado, marcador y valor que no sirven como argumento', async () => {
    const { calls, driver } = recorder();
    await expect(driver.setSecret(name, { ...secret, host: '--all' })).rejects.toThrow(/host/);
    await expect(driver.setSecret(name, { ...secret, header: 'X Y' })).rejects.toThrow(
      /encabezado/,
    );
    await expect(driver.setSecret(name, { ...secret, placeholder: '-f' })).rejects.toThrow(
      /marcador/,
    );
    await expect(driver.setSecret(name, { ...secret, value: 'a\nb' })).rejects.toThrow(/saltos/);
    expect(calls).toEqual([]);
  });

  it('borra solo los secretos de ese sandbox, cada uno por su marcador', async () => {
    const { calls, driver } = recorder((args) => (args.includes('ls') ? { stdout: listing } : {}));
    await driver.clearSecrets(name);
    expect(calls).toEqual([
      ['sbx', '--no-input', 'secret', 'ls', '--json'],
      [
        'sbx',
        '--no-input',
        'secret',
        'rm',
        '--force',
        '--sandbox',
        name,
        '--placeholder',
        'cm-api-aaaa',
      ],
      [
        'sbx',
        '--no-input',
        'secret',
        'rm',
        '--force',
        '--sandbox',
        name,
        '--placeholder',
        'cm-api-bbbb',
      ],
    ]);
  });

  it('lista los sandboxes con secretos, sin los globales', async () => {
    const { driver } = recorder(() => ({ stdout: listing }));
    expect(await driver.secretScopes()).toEqual([name, 'cm-otro']);
  });

  it('pasa las variables de un comando con -e y rechaza las que no sirven', async () => {
    const { calls, driver } = recorder();
    await driver.exec(name, ['claude', '-p', 'hola'], { env: { FIGMA_TOKEN: secret.placeholder } });
    expect(calls[0]).toEqual([
      'sbx',
      'exec',
      '-e',
      `FIGMA_TOKEN=${secret.placeholder}`,
      name,
      '--',
      'claude',
      '-p',
      'hola',
    ]);
    await expect(driver.exec(name, ['true'], { env: { 'A=B': 'x' } })).rejects.toThrow(/variable/);
    await expect(driver.exec(name, ['true'], { env: { A: 'x\ny' } })).rejects.toThrow(/valor/);
  });
});

describe('SbxDriver: comandos', () => {
  it('crea con clon, sin skills de sbx, con memoria y CPU fijas, y permite solo los hosts del proyecto', async () => {
    const { calls, driver } = recorder();
    await driver.create(spec);
    expect(calls).toEqual([
      [
        'sbx',
        '--no-input',
        'create',
        '--no-progress',
        '--name',
        spec.name,
        '--clone',
        '--skills=off',
        '--memory',
        '4g',
        '--cpus',
        '2',
        'claude',
        '/srv/runner/repos/demo',
      ],
      [
        'sbx',
        '--no-input',
        'policy',
        'allow',
        'network',
        '--sandbox',
        spec.name,
        'registry.npmjs.org',
      ],
      [
        'sbx',
        '--no-input',
        'policy',
        'allow',
        'network',
        '--sandbox',
        spec.name,
        '*.example.com:443',
      ],
    ]);
  });

  it('ejecuta el comando tras "--", con cada argumento tal cual', async () => {
    const { calls, driver } = recorder(() => ({ stdout: 'salida', exitCode: 3 }));
    const chunks: string[] = [];
    const prompt = '--version; rm -rf / $(whoami) `id` "comillas"\nsegunda línea';
    const result = await driver.exec(spec.name, ['claude', '--print', '--', prompt], {
      onStdout: (chunk) => chunks.push(chunk),
      cwd: '/home/agent',
    });
    expect(result).toEqual({ exitCode: 3 });
    expect(chunks).toEqual(['salida']);
    expect(calls).toEqual([
      [
        'sbx',
        'exec',
        '--workdir',
        '/home/agent',
        spec.name,
        '--',
        'claude',
        '--print',
        '--',
        prompt,
      ],
    ]);
  });

  it('copia hacia el sandbox creando antes la carpeta que lo contiene, y desde él', async () => {
    const { calls, driver } = recorder();
    await driver.copyIn(
      spec.name,
      '/srv/runner/x/skills/explorar',
      '/home/agent/.claude/skills/explorar',
    );
    await driver.copyOut(spec.name, '/home/agent/artifacts', '/srv/runner/x/artifacts');
    expect(calls).toEqual([
      ['sbx', 'exec', spec.name, '--', 'mkdir', '-p', '/home/agent/.claude/skills'],
      [
        'sbx',
        'cp',
        '/srv/runner/x/skills/explorar',
        `${spec.name}:/home/agent/.claude/skills/explorar`,
      ],
      ['sbx', 'cp', `${spec.name}:/home/agent/artifacts`, '/srv/runner/x/artifacts'],
    ]);
  });

  it('elimina con --force, y no falla si el sandbox ya no existe', async () => {
    const { calls, driver } = recorder(() => ({
      exitCode: 1,
      stderr: "error: sandbox 'cm-x' not found\n  try: sbx ls",
    }));
    await expect(driver.remove('cm-x')).resolves.toBeUndefined();
    expect(calls).toEqual([['sbx', '--no-input', 'rm', '--force', 'cm-x']]);
  });

  it('otro fallo al eliminar sí se informa', async () => {
    const { driver } = recorder(() => ({ exitCode: 1, stderr: 'daemon no responde' }));
    await expect(driver.remove('cm-x')).rejects.toThrow(
      /sbx rm falló \(código 1\): daemon no responde/,
    );
  });

  it('lista lo que devuelve sbx ls --json', async () => {
    const { calls, driver } = recorder(() => ({
      stdout: JSON.stringify([
        { name: 'cm-1', status: 'running', agent: 'claude' },
        { name: 'otro', status: 'stopped' },
      ]),
    }));
    expect(await driver.list()).toEqual([
      { name: 'cm-1', status: 'running' },
      { name: 'otro', status: 'stopped' },
    ]);
    expect(calls).toEqual([['sbx', 'ls', '--json']]);
  });

  it('si sbx create falla, el error lleva lo que dijo sbx', async () => {
    const { driver } = recorder(() => ({
      exitCode: 1,
      stderr: 'error: not logged in\n  try: sbx login',
    }));
    await expect(driver.create(spec)).rejects.toThrow(/sbx create falló.*not logged in/);
  });
});

describe('SbxDriver: política de red base', () => {
  const check = ['sbx', '--no-input', 'policy', 'check', 'network', '--json'];

  it('pasa si sbx deniega un host que nadie permite', async () => {
    const { calls, driver } = recorder(() => ({
      stdout: JSON.stringify({ allowed: false, deny_kind: 'implicit' }),
    }));
    await driver.assertNetworkDeniedByDefault();
    expect(calls).toEqual([[...check, 'code-mill-policy-probe.invalid']]);
  });

  it('pasa aunque sbx salga con código 1 al denegar (sbx 0.55)', async () => {
    const { driver } = recorder(() => ({
      exitCode: 1,
      stdout: JSON.stringify({ allowed: false }),
    }));
    await driver.assertNetworkDeniedByDefault();
  });

  it('falla si la base deja salir: los sandboxes tendrían salida libre', async () => {
    const { driver } = recorder(() => ({ stdout: JSON.stringify({ allowed: true }) }));
    await expect(driver.assertNetworkDeniedByDefault()).rejects.toThrow(/sbx policy init deny-all/);
  });

  it.each([
    ['sbx responde con error', { exitCode: 1, stderr: 'unknown command "check"' }],
    ['la salida no es JSON', { stdout: 'Denied: x' }],
    ['falta el campo allowed', { stdout: '{}' }],
  ])('falla si no se puede saber: %s', async (_caso, result) => {
    const { driver } = recorder(() => result);
    await expect(driver.assertNetworkDeniedByDefault()).rejects.toThrow(/no se pudo comprobar/);
  });
});

describe('SbxDriver: carpetas de solo lectura', () => {
  it('monta cada una como workspace extra con destino y ":ro", después del repo', async () => {
    const { calls, driver } = recorder();
    await driver.create({
      ...spec,
      allowedNetworkHosts: [],
      readOnlyMounts: [
        { hostPath: '/Users/prueba/evidencias/demo', sandboxPath: '/home/agent/evidencias' },
      ],
    });
    expect(calls[0]?.slice(-3)).toEqual([
      'claude',
      '/srv/runner/repos/demo',
      '/Users/prueba/evidencias/demo:/home/agent/evidencias:ro',
    ]);
  });

  it('sin carpetas, el repo es el único workspace', async () => {
    const { calls, driver } = recorder();
    await driver.create({ ...spec, allowedNetworkHosts: [] });
    expect(calls[0]?.at(-1)).toBe('/srv/runner/repos/demo');
    expect(calls[0]?.join(' ')).not.toContain(':ro');
  });
});

describe('SbxDriver: valores que no llegan a sbx', () => {
  it.each([
    ['nombre que parece opción', { name: '--all' }],
    ['nombre con espacios', { name: 'cm 1' }],
    ['nombre con dos puntos', { name: 'cm:1' }],
    ['repo relativo', { repoDir: 'repos/demo' }],
    ['repo que parece opción', { repoDir: '--kit=/tmp/x' }],
    ['memoria inválida', { memory: '4g --privileged' }],
    ['cpus inválido', { cpus: 0 }],
    ['host que parece opción', { allowedNetworkHosts: ['--sandbox'] }],
    ['host con comodín total', { allowedNetworkHosts: ['**'] }],
  ])('create rechaza: %s', async (_label, change) => {
    const { calls, driver } = recorder();
    await expect(driver.create({ ...spec, ...change })).rejects.toThrow(/inválid/);
    expect(calls).toEqual([]);
  });

  it.each([
    ['montaje relativo', 'evidencias/demo', '/home/agent/evidencias'],
    ['montaje que parece opción', '--kit=/tmp/x', '/home/agent/evidencias'],
    ['montaje con dos puntos', '/srv/e:/etc', '/home/agent/evidencias'],
    ['montaje sin normalizar', '/srv/evidencias/../..', '/home/agent/evidencias'],
    ['montaje de la raíz del host', '/', '/home/agent/evidencias'],
    ['destino relativo', '/srv/evidencias/demo', 'evidencias'],
    ['destino con dos puntos', '/srv/evidencias/demo', '/home/agent/e:rw'],
    ['destino sin normalizar', '/srv/evidencias/demo', '/home/agent/../../etc'],
  ])('create rechaza la carpeta de solo lectura: %s', async (_label, hostPath, sandboxPath) => {
    const { calls, driver } = recorder();
    await expect(
      driver.create({ ...spec, readOnlyMounts: [{ hostPath, sandboxPath }] }),
    ).rejects.toThrow(/inválida/);
    expect(calls).toEqual([]);
  });

  it('entrega al usuario del agente lo que copió, como root y sin cambiar permisos', async () => {
    const { calls, driver } = recorder();
    await driver.giveToAgent(spec.name, '/home/agent/.code-mill/mcp');
    expect(calls).toEqual([
      [
        'sbx',
        'exec',
        '-u',
        'root',
        spec.name,
        '--',
        'chown',
        '-R',
        'agent:',
        '/home/agent/.code-mill/mcp',
      ],
    ]);
    await expect(driver.giveToAgent('--all', '/home/agent/x')).rejects.toThrow(/inválido/);
    await expect(driver.giveToAgent(spec.name, '/home/agent/../../etc')).rejects.toThrow(
      /inválida/,
    );
  });

  it('rechaza rutas de copia que sbx leería como otra cosa', async () => {
    const { calls, driver } = recorder();
    await expect(driver.copyIn(spec.name, '/tmp/a', 'relativa')).rejects.toThrow(/inválida/);
    await expect(driver.copyIn(spec.name, '/tmp/a', '/home/agent/../../etc')).rejects.toThrow(
      /inválida/,
    );
    await expect(driver.copyIn(spec.name, 'otro:/etc/passwd', '/home/agent/x')).rejects.toThrow(
      /inválida/,
    );
    await expect(driver.copyOut(spec.name, '/home/agent/x', '-rf')).rejects.toThrow(/inválida/);
    await expect(driver.exec('--all', ['true'])).rejects.toThrow(/inválido/);
    await expect(driver.remove('--all')).rejects.toThrow(/inválido/);
    expect(calls).toEqual([]);
  });
});

describe('spawnProcess', () => {
  it('no pasa por un shell: los metacaracteres llegan como texto', async () => {
    const tricky = '$(echo inyectado) `id` ; echo otra && $HOME';
    const result = await spawnProcess('/bin/echo', ['--', tricky]);
    expect(result).toEqual({ exitCode: 0, stdout: `-- ${tricky}\n`, stderr: '' });
  });

  it('entrega la salida en flujo y el código de salida', async () => {
    const chunks: string[] = [];
    const result = await spawnProcess('/bin/sh', ['-c', 'echo uno; echo dos >&2; exit 7'], {
      onStdout: (chunk) => chunks.push(chunk),
    });
    expect(result.exitCode).toBe(7);
    expect(chunks.join('')).toBe('uno\n');
    expect(result.stderr).toBe('dos\n');
  });

  it('la entrada estándar está cerrada', async () => {
    const result = await spawnProcess('/bin/cat', []);
    expect(result).toEqual({ exitCode: 0, stdout: '', stderr: '' });
  });

  it('mata el proceso al vencer el tiempo y devuelve 137', async () => {
    const result = await spawnProcess('/bin/sleep', ['30'], { timeoutMs: 50 });
    expect(result.exitCode).toBe(137);
  });

  it('con input, el texto llega por la entrada estándar', async () => {
    const result = await spawnProcess('/bin/cat', [], { input: 'valor-por-stdin' });
    expect(result).toMatchObject({ exitCode: 0, stdout: 'valor-por-stdin' });
  });

  it('rechaza si el programa no existe', async () => {
    await expect(spawnProcess('/no/existe/sbx', [])).rejects.toThrow(/ENOENT/);
  });

  it('con un entorno explícito no hereda el del runner', async () => {
    process.env.CM_PRUEBA_TOKEN = 'no-debe-llegar';
    try {
      const result = await spawnProcess('/usr/bin/env', [], {
        env: { PATH: '/usr/bin:/bin', SOLO: 'esto' },
        cwd: '/tmp',
      });
      expect(result.stdout).toContain('SOLO=esto');
      expect(result.stdout).not.toContain('CM_PRUEBA_TOKEN');
      const pwd = await spawnProcess('/bin/pwd', [], { cwd: '/' });
      expect(pwd.stdout.trim()).toBe('/');
    } finally {
      delete process.env.CM_PRUEBA_TOKEN;
    }
  });

  it('con grupo propio, cortar mata también a los hijos', async () => {
    const controller = new AbortController();
    let pid = '';
    const running = spawnProcess('/bin/sh', ['-c', 'sleep 30 & echo $!; wait'], {
      processGroup: true,
      signal: controller.signal,
      onStdout: (chunk) => {
        pid += chunk;
        controller.abort();
      },
    });
    const result = await running;
    expect(result.exitCode).toBe(137);
    const child = Number(pid.trim());
    expect(child).toBeGreaterThan(0);
    // El `sleep` hijo tampoco sigue vivo.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(() => process.kill(child, 0)).toThrow();
  });

  it('con grupo propio, lo que el principal deja corriendo muere al terminar él', async () => {
    let pid = '';
    const result = await spawnProcess('/bin/sh', ['-c', 'sleep 30 & echo $!'], {
      processGroup: true,
      onStdout: (chunk) => {
        pid += chunk;
      },
    });
    expect(result.exitCode).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(() => process.kill(Number(pid.trim()), 0)).toThrow();
  });

  it('con gracia, pide terminar antes de matar: la limpieza del script corre', async () => {
    const controller = new AbortController();
    const result = await spawnProcess(
      '/bin/sh',
      ['-c', 'trap "echo limpieza; exit 5" TERM; echo listo; while true; do sleep 0.05; done'],
      {
        processGroup: true,
        killGraceMs: 2000,
        signal: controller.signal,
        onStdout: (chunk) => {
          if (chunk.includes('listo')) controller.abort();
        },
      },
    );
    expect(result.exitCode).toBe(5);
  });

  it('con gracia y SIGINT, el grupo recibe SIGINT y un hijo de fondo cierra antes del SIGKILL', async () => {
    // El hijo de fondo hace de `simctl io recordVideo`: solo cierra bien si le llega SIGINT, y
    // tarda en cerrar después de que el script ya terminó. Es node y no `sh`: un `sh` no
    // interactivo arranca sus trabajos de fondo con SIGINT ignorado y no puede atraparlo.
    const dir = await mkdtemp(join(tmpdir(), 'code-mill-sigint-'));
    try {
      const marker = join(dir, 'cerrado');
      const child = `process.on('SIGINT', () => { setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(
        marker,
      )}, 'INT'); process.exit(0); }, 300); }); process.on('SIGTERM', () => process.exit(1)); console.log('listo'); setInterval(() => undefined, 1000);`;
      const controller = new AbortController();
      const result = await spawnProcess(
        '/bin/sh',
        ['-c', `"${process.execPath}" -e "$HIJO" & trap "exit 7" INT; wait`],
        {
          processGroup: true,
          killGraceMs: 5000,
          graceSignal: 'SIGINT',
          env: { PATH: '/usr/bin:/bin', HIJO: child },
          signal: controller.signal,
          onStdout: (chunk) => {
            if (chunk.includes('listo')) controller.abort();
          },
        },
      );
      // El script terminó por su `trap` de INT; el hijo tuvo tiempo de cerrar con orden.
      expect(result.exitCode).toBe(7);
      expect(await readFile(marker, 'utf8')).toBe('INT');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 15_000);

  it('con gracia, si el grupo no termina, SIGKILL al vencerla', async () => {
    const controller = new AbortController();
    const started = Date.now();
    const result = await spawnProcess(
      '/bin/sh',
      ['-c', 'trap "" INT TERM; echo listo; while true; do sleep 0.05; done'],
      {
        processGroup: true,
        killGraceMs: 300,
        graceSignal: 'SIGINT',
        signal: controller.signal,
        onStdout: (chunk) => {
          if (chunk.includes('listo')) controller.abort();
        },
      },
    );
    expect(result.exitCode).toBe(137);
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });
});

describe('SbxDriver: credencial de un motor por sandbox (perfiles de IA)', () => {
  const name = spec.name;
  /** Valor inventado: no es una credencial de nadie. */
  const value = 'cred-inventada-para-pruebas-0001';
  // La forma de `sbx secret ls --json` (v0.55.0): los de servicio van en `secrets`.
  const listing = JSON.stringify({
    secrets: [
      { scope: 'global', type: 'service', name: 'anthropic' },
      { scope: 'global', type: 'service', name: 'openai' },
      { scope: name, type: 'service', name: 'anthropic' },
      { scope: name, type: 'service', name: 'openai' },
      { scope: name, type: 'service', name: 'github' },
      { scope: 'cm-otro', type: 'service', name: 'openai' },
      { scope: 'vigia-1', type: 'service', name: '--all' },
    ],
    custom_secrets: [{ scope: name, placeholder: 'cm-api-aaaa', secret: 'figd_v****' }],
  });

  it('la registra solo para ese sandbox, con el valor por la entrada estándar', async () => {
    const calls: string[][] = [];
    const inputs: (string | undefined)[] = [];
    const driver = new SbxDriver({
      run: (command, args, options) => {
        calls.push([command, ...args]);
        inputs.push(options?.input);
        return Promise.resolve({ exitCode: 0, stdout: '', stderr: '' });
      },
    });
    await driver.setEngineCredential(name, { service: 'anthropic', value });
    await driver.setEngineCredential(name, { service: 'openai', value });
    expect(calls).toEqual([
      ['sbx', '--no-input', 'secret', 'set', 'anthropic', '--sandbox', name],
      ['sbx', '--no-input', 'secret', 'set', 'openai', '--sandbox', name],
    ]);
    expect(inputs).toEqual([value, value]);
    expect(calls.flat().join(' ')).not.toContain(value);
  });

  it('si sbx falla, el error no copia su salida', async () => {
    const { driver } = recorder(() => ({
      exitCode: 1,
      stdout: value,
      stderr: `${value} rechazado`,
    }));
    const error = await driver
      .setEngineCredential(name, { service: 'openai', value })
      .catch((e: unknown) => e as Error);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).not.toContain(value);
    expect((error as Error).message).toContain('openai');
  });

  it('rechaza un servicio fuera de la lista, un valor vacío o de varias líneas y un nombre inválido', async () => {
    const { calls, driver } = recorder();
    await expect(
      driver.setEngineCredential(name, { service: '--global' as 'openai', value }),
    ).rejects.toThrow(/servicio/);
    await expect(
      driver.setEngineCredential(name, { service: 'openai', value: '' }),
    ).rejects.toThrow(/vacía/);
    await expect(
      driver.setEngineCredential(name, { service: 'openai', value: 'a\nb' }),
    ).rejects.toThrow(/saltos/);
    await expect(
      driver.setEngineCredential('--global', { service: 'openai', value }),
    ).rejects.toThrow(/nombre de sandbox/);
    expect(calls).toEqual([]);
  });

  it('borra las de ese sandbox con --force y --sandbox, y nunca las globales ni las de otro', async () => {
    const { calls, driver } = recorder((args) => (args.includes('ls') ? { stdout: listing } : {}));
    await driver.clearSecrets(name);
    expect(calls).toEqual([
      ['sbx', '--no-input', 'secret', 'ls', '--json'],
      ['sbx', '--no-input', 'secret', 'rm', 'anthropic', '--sandbox', name, '--force'],
      ['sbx', '--no-input', 'secret', 'rm', 'openai', '--sandbox', name, '--force'],
      [
        'sbx',
        '--no-input',
        'secret',
        'rm',
        '--force',
        '--sandbox',
        name,
        '--placeholder',
        'cm-api-aaaa',
      ],
    ]);
    // Todo borrado lleva `--sandbox` (sin él se borraría el login global) y `--force` (sin él
    // `sbx` imprime un prefijo del valor).
    for (const call of calls.filter((args) => args.includes('rm'))) {
      expect(call).toContain('--sandbox');
      expect(call).toContain('--force');
      expect(call).not.toContain('global');
    }
  });

  it('si el borrado falla, el error no copia la salida de sbx', async () => {
    const { driver } = recorder((args) =>
      args.includes('ls') ? { stdout: listing } : { exitCode: 1, stderr: 'sk-ant********* no' },
    );
    const error = await driver.clearSecrets(name).catch((e: unknown) => e as Error);
    expect((error as Error).message).toMatch(/sbx secret rm falló \(código 1\) para anthropic/);
    expect((error as Error).message).not.toContain('sk-ant');
  });

  it('cuenta los sandboxes con credencial de motor entre los que tienen secretos', async () => {
    const { driver } = recorder(() => ({ stdout: listing }));
    expect(await driver.secretScopes()).toEqual([name, 'cm-otro']);
  });
});
