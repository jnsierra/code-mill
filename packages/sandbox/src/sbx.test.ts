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
