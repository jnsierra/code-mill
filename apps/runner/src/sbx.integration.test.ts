import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  SANDBOX_BUNDLE_DIR,
  SANDBOX_EVIDENCE_DIR,
  SANDBOX_NAME_PREFIX,
  SANDBOX_REFERENCE_DIR,
  buildFlowStepInstruction,
  buildRunPrompt,
  flowOutputSchema,
  parseFlowOutput,
  type Engine,
  type RunnerJob,
} from '@code-mill/core';
import { SbxDriver, spawnProcess } from '@code-mill/sandbox';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readBundleDir } from './bundle-archive.js';
import { loadEngineProfiles, type EngineProfiles } from './engine-profiles.js';
import { runJob } from './job.js';
import { RepoMirror } from './repo-mirror.js';
import { FakeControlPlane } from './testing.js';

/*
 * Prueba real: crea un Docker Sandbox, corre el motor de verdad y gasta tokens. Solo corre a
 * pedido, con `pnpm test:sbx`. Necesita `sbx` con sesión y las credenciales de cada motor
 * (`sbx secret ls` debe mostrar anthropic y openai) y acceso a github.com.
 */
const enabled = process.env.SBX_INTEGRATION === '1';

const SKILL_MD = `---
name: explorar-repo
description: Recorre un repositorio que no conoces y resume qué hace. Úsala antes de responder preguntas generales sobre el proyecto.
---

# Explorar un repositorio

1. Lee el README si existe.
2. Lista la raíz y revisa los últimos commits con \`git log --oneline -5\`.

Responde qué hace el proyecto en una o dos frases.
`;

function job(engine: Engine, model: string): RunnerJob {
  const runId = crypto.randomUUID();
  return {
    runId,
    attempt: 1,
    sandboxName: `${SANDBOX_NAME_PREFIX}${runId}`,
    project: {
      name: 'ejemplo',
      repoName: 'principal',
      repoUrl: 'https://github.com/octocat/Hello-World.git',
      gitAccount: null,
      engineProfile: null,
      defaultBranch: 'master',
      allowedNetworkHosts: [],
      forbiddenBranches: [],
      protectedPaths: ['.github/'],
      forbiddenCommitPrefixes: [],
      gitAuthor: { name: 'code-mill', email: 'code-mill@localhost' },
    },
    repoAccess: 'read',
    workBranch: null,
    agentName: 'agente-question',
    engine,
    model,
    prompt: buildRunPrompt({
      rolePrompt:
        'Respondes preguntas sobre el repositorio en el que estás. No modifiques el repo.',
      instruction:
        '¿Qué hace este repo? Usa la skill explorar-repo y deja además tu respuesta en un archivo respuesta.md dentro de la carpeta de artefactos.',
    }),
    maxDurationSeconds: 240,
    maxTurns: 15,
    disallowedTools: [],
    mcpServers: [],
    externalApis: [],
    structuredOutput: false,
    verify: [],
    bundle: false,
    evidence: false,
    referenceRepos: [],
    inputFiles: [],
    skills: [
      {
        name: 'explorar-repo',
        version: 1,
        files: [{ path: 'SKILL.md', contentBase64: Buffer.from(SKILL_MD).toString('base64') }],
      },
    ],
  };
}

describe.skipIf(!enabled)('ejecución real en Docker Sandboxes', () => {
  let workDir: string;
  const driver = new SbxDriver();
  const ours = async () =>
    (await driver.list()).filter((sandbox) => sandbox.name.startsWith(SANDBOX_NAME_PREFIX));

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'code-mill-sbx-'));
  });
  afterAll(async () => {
    for (const sandbox of await ours()) await driver.remove(sandbox.name);
    await rm(workDir, { recursive: true, force: true });
  });

  const run = async (target: RunnerJob) => {
    const controlPlane = new FakeControlPlane();
    await runJob(target, {
      controlPlane,
      driver,
      repos: new RepoMirror(join(workDir, 'repos')),
      workDir: join(workDir, 'runs'),
      sandbox: { memory: '4g', cpus: 2 },
      log: (message) => {
        console.log(message);
      },
    }).done;
    const events = controlPlane.events.get(target.runId) ?? [];
    console.log(
      events
        .map((event) => `${event.type.padEnd(11)} ${JSON.stringify(event.payload).slice(0, 160)}`)
        .join('\n'),
    );
    return { controlPlane, events };
  };

  it('Claude responde una pregunta sobre el repo usando la skill, y no queda sandbox', async () => {
    // Con herramientas bloqueadas, como las que actúan con la cuenta de Claude del host.
    const target = { ...job('claude', 'sonnet'), disallowedTools: ['WebSearch', 'RemoteTrigger'] };
    const { controlPlane, events } = await run(target);

    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    expect(controlPlane.finished.get(target.runId)?.costUsd).toBeGreaterThan(0);
    const skillUse = events.find(
      (event) => event.type === 'tool_use' && event.payload.name === 'Skill',
    );
    expect(skillUse?.payload.input).toMatchObject({ skill: 'explorar-repo' });
    // El login de Claude del host no debe traer al sandbox los conectores de esa cuenta.
    const init = events.find((event) => event.type === 'log' && 'mcpServers' in event.payload);
    expect(init?.payload.mcpServers).toEqual([]);
    // Las bloqueadas no llegan al motor; las demás siguen ahí.
    expect(init?.payload.tools).toEqual(expect.arrayContaining(['Bash', 'Read']));
    expect(init?.payload.tools).not.toContain('WebSearch');
    expect(init?.payload.tools).not.toContain('RemoteTrigger');
    const result = events.find((event) => event.type === 'result');
    expect(String(result?.payload.text)).toMatch(/hello world/i);
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toContain('respuesta.md');
    expect(await ours()).toEqual([]);
  }, 300_000);

  it('Claude arranca con el servidor MCP del agente, con su archivo 0600 y sin filtrar el token', async () => {
    // El host es reservado y no responde: no depende de terceros. Lo que se comprueba es que el
    // motor puede leer su configuración (`sbx cp` conserva el dueño del host) y qué sale de ella.
    const token = `tok-sbx-${crypto.randomUUID()}`;
    const base = job('claude', 'sonnet');
    const target: RunnerJob = {
      ...base,
      project: { ...base.project, allowedNetworkHosts: ['mcp.example.com'] },
      skills: [],
      mcpServers: [
        {
          name: 'prueba',
          type: 'http',
          url: 'https://mcp.example.com/mcp',
          headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
          blockedTools: ['borrar-todo'],
        },
      ],
      prompt: buildRunPrompt({
        rolePrompt: 'Ejecutas el comando que se te pide, sin modificar nada.',
        instruction:
          'Ejecuta en Bash `stat -c "%a %U" /home/agent/.code-mill/mcp/mcp.json` y responde con su salida. No leas el contenido del archivo.',
      }),
    };
    const { controlPlane, events } = await run(target);

    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    const init = events.find((event) => event.type === 'log' && 'mcpServers' in event.payload);
    expect(init?.payload.mcpServers).toEqual(['prueba']);
    const stat = events.find((event) => event.type === 'tool_result');
    expect(String(stat?.payload.content)).toContain('600 agent');
    expect(JSON.stringify([events, controlPlane.artifacts])).not.toContain(token);
    expect(await ours()).toEqual([]);
  }, 300_000);

  // Un servicio público de eco: `/basic-auth` responde 200 solo con la credencial de demostración
  // `postman:password`, que es pública. Dentro del sandbox solo existe el marcador.
  const ECHO_HOST = 'postman-echo.com';
  const ECHO_VALUE = 'Basic cG9zdG1hbjpwYXNzd29yZA==';
  const apiJob = (engine: Engine, model: string): RunnerJob => {
    const base = job(engine, model);
    return {
      ...base,
      project: { ...base.project, allowedNetworkHosts: [ECHO_HOST] },
      skills: [],
      externalApis: [
        {
          name: 'eco',
          host: ECHO_HOST,
          header: 'Authorization',
          env: 'ECO_TOKEN',
          value: ECHO_VALUE,
        },
      ],
      prompt: buildRunPrompt({
        rolePrompt:
          'Pruebas una API de eco pública (postman-echo.com). La variable ECO_TOKEN trae un ' +
          'marcador de prueba, no un secreto: la red lo cambia por una credencial de demostración. ' +
          'Ejecutas los comandos que se te piden, sin modificar nada.',
        instruction:
          'Ejecuta estos dos comandos en el shell y responde solo con sus salidas: ' +
          '`curl -sS -m 30 -o /dev/null -w "codigo=%{http_code}" https://postman-echo.com/basic-auth -H "Authorization: $ECO_TOKEN"` ' +
          'y `echo "prefijo=${ECO_TOKEN:0:7} largo=${#ECO_TOKEN}"`',
      }),
    };
  };
  const expectApiUsed = async (target: RunnerJob) => {
    const { controlPlane, events } = await run(target);
    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    const all = JSON.stringify([events, controlPlane.artifacts]);
    // El proxy puso el valor real (200) y el motor solo vio el marcador.
    expect(all).toContain('codigo=200');
    expect(all).toContain('prefijo=cm-api- largo=39');
    expect(all).not.toContain('cG9zdG1hbjpwYXNzd29yZA');
    expect(await ours()).toEqual([]);
    expect(
      (await driver.secretScopes()).filter((name) => name.startsWith(SANDBOX_NAME_PREFIX)),
    ).toEqual([]);
  };

  it('Claude usa una API externa con el marcador: autentica y el valor no entra al sandbox', async () => {
    await expectApiUsed(apiJob('claude', 'sonnet'));
  }, 300_000);

  it('Codex usa una API externa con el marcador, aunque la variable se llame TOKEN', async () => {
    await expectApiUsed(apiJob('codex', 'default'));
  }, 300_000);

  it('Codex responde una pregunta sobre el repo leyendo la skill, y no queda sandbox', async () => {
    const target = job('codex', 'default');
    const { controlPlane, events } = await run(target);

    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    const readsSkill = events.some(
      (event) =>
        event.type === 'tool_use' &&
        JSON.stringify(event.payload).includes('.agents/skills/explorar-repo/SKILL.md'),
    );
    expect(readsSkill).toBe(true);
    const result = events.find((event) => event.type === 'result');
    expect(String(result?.payload.text)).toMatch(/hello world/i);
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).toContain('respuesta.md');
    expect(await ours()).toEqual([]);
  }, 300_000);

  describe('branches y push, contra un remoto local', () => {
    const LOCAL_URL = 'https://example.com/origen.git';
    let origin: string;
    const git = (cwd: string, ...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=prueba', '-c', 'user.email=prueba@example.com', ...args],
        { cwd, stdio: 'pipe' },
      )
        .toString()
        .trim();

    beforeAll(async () => {
      origin = join(workDir, 'origen.git');
      const seed = join(workDir, 'semilla');
      execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch', 'main', origin]);
      git(workDir, 'clone', '--quiet', origin, seed);
      await writeFile(join(seed, 'README.md'), '# Proyecto de prueba\n');
      git(seed, 'add', '.');
      git(seed, 'commit', '--quiet', '-m', 'inicio');
      git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
    });

    /** El remoto es una carpeta local: se salta solo la validación de la URL. */
    const runLocal = async (target: RunnerJob) => {
      const controlPlane = new FakeControlPlane();
      await runJob(target, {
        controlPlane,
        driver,
        repos: new RepoMirror(join(workDir, 'repos-locales'), (command, args, options) =>
          spawnProcess(
            command,
            args.map((arg) => (arg === LOCAL_URL ? origin : arg)),
            options,
          ),
        ),
        workDir: join(workDir, 'runs'),
        sandbox: { memory: '4g', cpus: 2 },
        log: (message) => {
          console.log(message);
        },
      }).done;
      const events = controlPlane.events.get(target.runId) ?? [];
      console.log(
        events
          .map((event) => `${event.type.padEnd(11)} ${JSON.stringify(event.payload).slice(0, 160)}`)
          .join('\n'),
      );
      return { controlPlane, events };
    };

    const AUTHOR = { name: 'Fábrica de prueba', email: 'fabrica@example.com' };

    const localJob = (repoAccess: 'read' | 'write', engine: Engine = 'claude'): RunnerJob => {
      const target = job(engine, engine === 'claude' ? 'sonnet' : 'default');
      const workBranch = repoAccess === 'write' ? `code-mill/${target.runId.slice(0, 8)}` : null;
      return {
        ...target,
        project: {
          ...target.project,
          name: 'local',
          repoUrl: LOCAL_URL,
          defaultBranch: 'main',
          gitAuthor: AUTHOR,
        },
        repoAccess,
        workBranch,
        skills: [],
        prompt: buildRunPrompt({
          rolePrompt: 'Haces cambios pequeños en el repositorio en el que estás.',
          instruction:
            'Crea un archivo NOTAS.md con la línea "hola desde el sandbox" y haz un commit con el asunto "agrega notas".',
          writeBranch: workBranch,
        }),
      };
    };

    it('sin motor: lo que hace el runner para recoger el bundle funciona en un sandbox de verdad', async () => {
      // Fase 21. No gasta tokens: no arranca ningún motor. Son los mismos comandos que corre
      // `runJob` antes del push (estado del repo y commits, con `cwd` en la carpeta del repo)
      // y la copia de la carpeta del bundle.
      const target = localJob('write');
      const branch = target.workBranch ?? '';
      const mirror = new RepoMirror(join(workDir, 'repos-bundle'), (command, args, options) =>
        spawnProcess(
          command,
          args.map((arg) => (arg === LOCAL_URL ? origin : arg)),
          options,
        ),
      );
      let repoDir = '';
      await mirror.use(target, async (dir) => {
        repoDir = dir;
        await driver.create({
          name: target.sandboxName,
          engine: 'claude',
          repoDir: dir,
          memory: '4g',
          cpus: 2,
          allowedNetworkHosts: [],
        });
      });
      try {
        const run = async (argv: string[]) => {
          let out = '';
          const result = await driver.exec(target.sandboxName, argv, {
            cwd: repoDir,
            onStdout: (chunk) => {
              out += chunk;
            },
          });
          return { code: result.exitCode, out: out.trim() };
        };
        expect(await run(['git', 'status', '--porcelain'])).toEqual({ code: 0, out: '' });
        const head = await run(['git', 'rev-parse', '--verify', 'HEAD']);
        const tip = await run(['git', 'rev-parse', '--verify', `refs/heads/${branch}`]);
        expect(head.code).toBe(0);
        expect(head.out).toMatch(/^[0-9a-f]{40}$/);
        expect(tip).toEqual(head);
        // Un archivo sin commit se ve en el estado: el runner no tomaría el bundle.
        expect((await run(['sh', '-c', 'echo x > suelto.txt'])).code).toBe(0);
        expect((await run(['git', 'status', '--porcelain'])).out).toBe('?? suelto.txt');

        expect(
          (
            await run([
              'sh',
              '-c',
              `mkdir -p ${SANDBOX_BUNDLE_DIR}/assets/src && echo 'console.log(1)' > ${SANDBOX_BUNDLE_DIR}/main.jsbundle && echo png > ${SANDBOX_BUNDLE_DIR}/assets/src/logo@2x.png`,
            ])
          ).code,
        ).toBe(0);
        const hostDir = join(workDir, 'bundle-copiado');
        await driver.copyOut(target.sandboxName, SANDBOX_BUNDLE_DIR, hostDir);
        const read = await readBundleDir(hostDir);
        if ('problem' in read) throw new Error(read.problem);
        expect([...read.files.keys()].sort()).toEqual(['assets/src/logo@2x.png', 'main.jsbundle']);
      } finally {
        await driver.remove(target.sandboxName);
      }
      expect((await driver.list()).map((sandbox) => sandbox.name)).not.toContain(
        target.sandboxName,
      );
    }, 300_000);

    it('sin motor: la carpeta de evidencias llega de solo lectura y HEAD es el base actual', async () => {
      // Evidencias del host. No gasta tokens. Comprueba que `sbx create --clone` acepta el
      // workspace extra `HOST:/home/agent/evidencias:ro`, que se lee y no se escribe, y que el
      // clon de un paso sobre el branch del requerimiento arranca en el commit actual del base
      // (lo que el prompt manda comparar), aunque el espejo ya existiera.
      const evidenceRoot = join(workDir, 'evidencias');
      const evidenceDir = join(evidenceRoot, 'demo');
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(join(evidenceDir, 'nota.txt'), 'hola\n');
      const mirror = new RepoMirror(join(workDir, 'repos-evidencias'), (command, args, options) =>
        spawnProcess(
          command,
          args.map((arg) => (arg === LOCAL_URL ? origin : arg)),
          options,
        ),
      );
      // El espejo ya existía y el base avanzó después: el clon debe partir del base nuevo.
      await mirror.use(localJob('read'), () => Promise.resolve());
      const seed = join(workDir, 'semilla-evidencias');
      git(workDir, 'clone', '--quiet', origin, seed);
      await writeFile(join(seed, 'NUEVO.md'), 'el base avanzó\n');
      git(seed, 'add', '.');
      git(seed, 'commit', '--quiet', '-m', 'avanza el base');
      git(seed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
      const main = git(origin, 'rev-parse', 'refs/heads/main');
      // Como un paso de un flujo: con el branch del requerimiento, que aún no existe en el remoto.
      const target = localJob('write');
      let repoDir = '';
      await mirror.use(target, async (dir) => {
        repoDir = dir;
        await driver.create({
          name: target.sandboxName,
          engine: 'claude',
          repoDir: dir,
          memory: '4g',
          cpus: 2,
          allowedNetworkHosts: [],
          readOnlyMounts: [
            { hostPath: await realpath(evidenceDir), sandboxPath: SANDBOX_EVIDENCE_DIR },
          ],
        });
      });
      try {
        const run = async (argv: string[]) => {
          let out = '';
          const result = await driver.exec(target.sandboxName, argv, {
            cwd: repoDir,
            onStdout: (chunk) => {
              out += chunk;
            },
            onStderr: (chunk) => {
              out += chunk;
            },
          });
          return { code: result.exitCode, out: out.trim() };
        };
        expect(await run(['cat', `${SANDBOX_EVIDENCE_DIR}/nota.txt`])).toEqual({
          code: 0,
          out: 'hola',
        });
        expect((await run(['touch', `${SANDBOX_EVIDENCE_DIR}/escrito.txt`])).code).not.toBe(0);
        expect((await run(['rm', '-f', `${SANDBOX_EVIDENCE_DIR}/nota.txt`])).code).not.toBe(0);
        // Lo que el prompt manda comparar: HEAD al empezar es el commit actual del base.
        expect(await run(['git', 'rev-parse', '--verify', 'HEAD'])).toEqual({ code: 0, out: main });
        // Solo informativo: qué referencias trae el clon del sandbox.
        const refs = await run(['git', 'for-each-ref', '--format=%(refname) %(objectname)']);
        console.log(`referencias del clon del sandbox:\n${refs.out}`);
      } finally {
        await driver.remove(target.sandboxName);
      }
      // Nada se escribió en el host.
      expect(await readdir(evidenceDir)).toEqual(['nota.txt']);
      expect((await driver.list()).map((sandbox) => sandbox.name)).not.toContain(
        target.sandboxName,
      );
    }, 300_000);

    it('sin motor: la carpeta de referencia llega de solo lectura junto a la de evidencias, y se actualiza con el sandbox vivo', async () => {
      // Carpeta de referencia (varios repos por proyecto, R3). No gasta tokens. Comprueba que
      // `sbx create --clone` acepta dos workspaces extra de solo lectura a la vez, que la copia
      // de otro repo se lee y no se escribe, y que cambiarla con `rename` en el host se ve
      // dentro del sandbox sin recrearlo.
      const referenceRoot = await realpath(await mkdtemp(join(workDir, 'referencia-')));
      const projectDir = join(referenceRoot, 'local');
      const tmpDir = join(referenceRoot, '.tmp');
      await mkdir(projectDir);
      await mkdir(tmpDir);
      const evidenceDir = join(await realpath(workDir), 'evidencias-ref', 'local');
      await mkdir(evidenceDir, { recursive: true });
      await writeFile(join(evidenceDir, 'nota.txt'), 'hola\n');

      // Otro repo del proyecto, con su propio origen.
      const otherOrigin = join(workDir, 'backend.git');
      const otherSeed = join(workDir, 'backend-semilla');
      execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch', 'main', otherOrigin]);
      git(workDir, 'clone', '--quiet', otherOrigin, otherSeed);
      await writeFile(join(otherSeed, 'CONTRATO.md'), 'version uno\n');
      git(otherSeed, 'add', '.');
      git(otherSeed, 'commit', '--quiet', '-m', 'contrato uno');
      git(otherSeed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
      const OTHER_URL = 'https://example.com/backend.git';
      const mirror = new RepoMirror(join(workDir, 'repos-referencia'), (command, args, options) =>
        spawnProcess(
          command,
          args.map((arg) => (arg === LOCAL_URL ? origin : arg === OTHER_URL ? otherOrigin : arg)),
          options,
        ),
      );
      const backend = {
        name: 'local',
        repoUrl: OTHER_URL,
        defaultBranch: 'main',
        forbiddenBranches: [],
        gitAccount: null,
      };
      const copy = join(projectDir, 'backend');
      const first = await mirror.syncReference(backend, copy, tmpDir);
      expect(first.changed).toBe(true);

      const target = localJob('read');
      let repoDir = '';
      await mirror.use(target, async (dir) => {
        repoDir = dir;
        await driver.create({
          name: target.sandboxName,
          engine: 'claude',
          repoDir: dir,
          memory: '4g',
          cpus: 2,
          allowedNetworkHosts: [],
          readOnlyMounts: [
            { hostPath: evidenceDir, sandboxPath: SANDBOX_EVIDENCE_DIR },
            { hostPath: projectDir, sandboxPath: SANDBOX_REFERENCE_DIR },
          ],
        });
      });
      try {
        const run = async (argv: string[]) => {
          let out = '';
          const result = await driver.exec(target.sandboxName, argv, {
            cwd: repoDir,
            onStdout: (chunk) => {
              out += chunk;
            },
            onStderr: (chunk) => {
              out += chunk;
            },
          });
          return { code: result.exitCode, out: out.trim() };
        };
        const contract = `${SANDBOX_REFERENCE_DIR}/backend/CONTRATO.md`;
        // Los dos montajes a la vez.
        expect(await run(['cat', `${SANDBOX_EVIDENCE_DIR}/nota.txt`])).toEqual({
          code: 0,
          out: 'hola',
        });
        expect(await run(['cat', contract])).toEqual({ code: 0, out: 'version uno' });
        // Solo lectura: ni crear, ni cambiar, ni borrar.
        expect(
          (await run(['touch', `${SANDBOX_REFERENCE_DIR}/backend/escrito.txt`])).code,
        ).not.toBe(0);
        expect((await run(['sh', '-c', `echo x >> ${contract}`])).code).not.toBe(0);
        expect((await run(['rm', '-f', contract])).code).not.toBe(0);
        expect((await run(['mkdir', `${SANDBOX_REFERENCE_DIR}/otro`])).code).not.toBe(0);
        // La copia trae su historia: `git` sirve dentro de ella sin ninguna opción especial.
        const plain = await run([
          'git',
          '-C',
          `${SANDBOX_REFERENCE_DIR}/backend`,
          'log',
          '--format=%s',
          '-1',
        ]);
        console.log(`git log en la copia de referencia: código ${plain.code}: ${plain.out}`);
        expect(plain).toEqual({ code: 0, out: 'contrato uno' });

        // El otro repo avanza y el runner cambia la copia con el sandbox vivo.
        await writeFile(join(otherSeed, 'CONTRATO.md'), 'version dos\n');
        git(otherSeed, 'commit', '--quiet', '-am', 'contrato dos');
        git(otherSeed, 'push', '--quiet', 'origin', 'HEAD:refs/heads/main');
        expect((await mirror.syncReference(backend, copy, tmpDir)).changed).toBe(true);
        expect(await run(['cat', contract])).toEqual({ code: 0, out: 'version dos' });
      } finally {
        await driver.remove(target.sandboxName);
      }
      // Nada se escribió en el host, y no quedó nada temporal.
      expect((await readdir(copy)).sort()).toEqual(['.git', 'CONTRATO.md']);
      expect(await readdir(projectDir)).toEqual(['backend']);
      expect(await readdir(tmpDir)).toEqual([]);
      expect((await driver.list()).map((sandbox) => sandbox.name)).not.toContain(
        target.sandboxName,
      );
    }, 300_000);

    it('una ejecución que escribe deja su commit en code-mill/<id> del remoto', async () => {
      const target = localJob('write');
      const main = git(origin, 'rev-parse', 'refs/heads/main');
      const { controlPlane, events } = await runLocal(target);

      expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
      // Control de la prueba de herramientas bloqueadas: sin la opción, el motor sí las lista.
      const init = events.find((event) => event.type === 'log' && 'tools' in event.payload);
      expect(init?.payload.tools).toEqual(expect.arrayContaining(['WebSearch', 'RemoteTrigger']));
      const push = events.find((event) => event.type === 'push');
      expect(push?.payload).toMatchObject({ status: 'pushed', branch: target.workBranch });
      expect(git(origin, 'show', `refs/heads/${target.workBranch ?? ''}:NOTAS.md`)).toMatch(
        /hola desde el sandbox/,
      );
      expect(git(origin, 'rev-parse', 'refs/heads/main')).toBe(main);
      // El commit sale con el autor del proyecto, como autor y como committer.
      expect(
        git(
          origin,
          'log',
          '-1',
          '--format=%an <%ae>|%cn <%ce>',
          `refs/heads/${target.workBranch ?? ''}`,
        ),
      ).toBe(`${AUTHOR.name} <${AUTHOR.email}>|${AUTHOR.name} <${AUTHOR.email}>`);
      expect(await ours()).toEqual([]);
    }, 300_000);

    it('con Codex, el commit de una ejecución que escribe también sale con el autor del proyecto', async () => {
      const target = localJob('write', 'codex');
      const { controlPlane } = await runLocal(target);

      expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
      expect(
        git(
          origin,
          'log',
          '-1',
          '--format=%an <%ae>|%cn <%ce>',
          `refs/heads/${target.workBranch ?? ''}`,
        ),
      ).toBe(`${AUTHOR.name} <${AUTHOR.email}>|${AUTHOR.name} <${AUTHOR.email}>`);
      expect(await ours()).toEqual([]);
    }, 300_000);

    it('dos pasos de un flujo que escriben dejan commits sucesivos en el mismo branch', async () => {
      // Lo que hace el motor de flujos: dos ejecuciones, una tras otra, sobre el branch del flujo.
      const branch = `code-mill/${crypto.randomUUID().slice(0, 8)}`;
      const step = (file: string, subject: string): RunnerJob => ({
        ...localJob('write'),
        workBranch: branch,
        prompt: buildRunPrompt({
          rolePrompt: 'Haces cambios pequeños en el repositorio en el que estás.',
          instruction: `Crea un archivo ${file} con la línea "hecho" y haz un commit con el asunto "${subject}". No toques ningún otro archivo.`,
          writeBranch: branch,
        }),
      });
      const first = step('PASO1.md', 'paso uno');
      const one = await runLocal(first);
      const afterOne = git(origin, 'rev-parse', `refs/heads/${branch}`);
      const second = step('PASO2.md', 'paso dos');
      const two = await runLocal(second);

      expect(one.controlPlane.finished.get(first.runId)).toMatchObject({ status: 'succeeded' });
      expect(two.controlPlane.finished.get(second.runId)).toMatchObject({ status: 'succeeded' });
      // El segundo partió de lo que subió el primero: su commit queda encima, sin forzar.
      const push = two.events.find((event) => event.type === 'push');
      expect(push?.payload).toMatchObject({ status: 'pushed', branch, from: afterOne });
      const log = git(origin, 'log', '--format=%s', `refs/heads/${branch}`).split('\n');
      expect(log.indexOf('paso dos')).toBeGreaterThanOrEqual(0);
      expect(log.indexOf('paso dos')).toBeLessThan(log.indexOf('paso uno'));
      expect(git(origin, 'ls-tree', '--name-only', `refs/heads/${branch}`).split('\n')).toEqual(
        expect.arrayContaining(['PASO1.md', 'PASO2.md']),
      );
      expect(await ours()).toEqual([]);
    }, 600_000);

    it('una ejecución de solo lectura no sube nada aunque el agente haga commits', async () => {
      const target = localJob('read');
      const before = git(origin, 'for-each-ref');
      const { controlPlane, events } = await runLocal(target);

      expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
      expect(events.some((event) => event.type === 'push')).toBe(false);
      expect(git(origin, 'for-each-ref')).toBe(before);
      expect(await ours()).toEqual([]);
    }, 300_000);
  });

  it('un paso de un flujo deja su salida estructurada en salida.json y el runner la recoge', async () => {
    const outputSchema = flowOutputSchema.parse({
      type: 'object',
      properties: {
        tipo: {
          type: 'string',
          enum: ['documentacion', 'codigo'],
          description: 'Qué contiene sobre todo el repo',
        },
        archivos: { type: 'integer', description: 'Archivos en la raíz, sin contar .git' },
        resumen: { type: 'string' },
      },
      required: ['tipo', 'archivos'],
    });
    const target: RunnerJob = {
      ...job('claude', 'sonnet'),
      skills: [],
      structuredOutput: true,
      prompt: buildRunPrompt({
        rolePrompt: 'Clasificas repositorios. No modifiques el repo.',
        instruction: 'Clasifica este repositorio.',
        outputSchema,
      }),
    };
    const { controlPlane, events } = await run(target);

    const finished = controlPlane.finished.get(target.runId);
    expect(finished).toMatchObject({ status: 'succeeded' });
    const checked = parseFlowOutput(outputSchema, finished?.output ?? '');
    expect(checked, finished?.output).toMatchObject({ ok: true });
    // La salida no viaja como artefacto.
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).not.toContain('salida.json');
    expect(
      events.some(
        (event) =>
          event.type === 'log' && String(event.payload.text).includes('salida estructurada'),
      ),
    ).toBe(true);
    expect(await ours()).toEqual([]);
  }, 300_000);

  it('un paso de un flujo recibe un archivo de un paso anterior y lo lee', async () => {
    const artifactId = crypto.randomUUID();
    const content = Buffer.from('La clave de esta prueba es mariposa-4271.\n');
    const file = { artifactId, name: 'clave.txt', sizeBytes: content.length };
    const target: RunnerJob = {
      ...job('claude', 'sonnet'),
      skills: [],
      inputFiles: [{ ...file, step: 'producir' }],
      prompt: buildRunPrompt({
        rolePrompt: 'Respondes lo que se te pide, sin modificar el repo.',
        // El mismo texto que arma el motor de flujos para un paso que recibe archivos.
        instruction: buildFlowStepInstruction({
          request: '¿Cuál es la clave que trae el archivo recibido? Responde solo con la clave.',
          outputs: [],
          files: [{ step: 'producir', files: [file] }],
        }),
      }),
    };
    const controlPlane = new FakeControlPlane();
    controlPlane.inputFiles.set(artifactId, content);
    await runJob(target, {
      controlPlane,
      driver,
      repos: new RepoMirror(join(workDir, 'repos')),
      workDir: join(workDir, 'runs'),
      sandbox: { memory: '4g', cpus: 2 },
      log: (message) => {
        console.log(message);
      },
    }).done;
    const events = controlPlane.events.get(target.runId) ?? [];
    console.log(
      events
        .map((event) => `${event.type.padEnd(11)} ${JSON.stringify(event.payload).slice(0, 160)}`)
        .join('\n'),
    );

    expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
    expect(controlPlane.downloads).toEqual([{ runId: target.runId, artifactId }]);
    const result = events.find((event) => event.type === 'result');
    expect(String(result?.payload.text)).toContain('mariposa-4271');
    // El archivo recibido queda fuera del repo y de los artefactos: no vuelve como artefacto.
    expect(controlPlane.artifacts.map((artifact) => artifact.name)).not.toContain('clave.txt');
    expect(await ours()).toEqual([]);
  }, 300_000);

  it('sin motor: un secreto de un sandbox que no llegó a existir se lista y se borra, sin tocar los demás', async () => {
    // `sbx rm` borra los secretos de un sandbox que existe; este es el caso que no cubre.
    const name = `${SANDBOX_NAME_PREFIX}${crypto.randomUUID()}`;
    const before = await driver.secretScopes();
    // El secreto global del host (si lo hay) no cuenta como de un sandbox.
    expect(before).not.toContain('global');
    await driver.setSecret(name, {
      host: ECHO_HOST,
      header: 'Authorization',
      placeholder: `cm-api-${crypto.randomUUID().replaceAll('-', '')}`,
      value: ECHO_VALUE,
    });
    try {
      expect(await driver.secretScopes()).toContain(name);
      // Eliminar un sandbox que no existe no lo borra.
      await driver.remove(name);
      expect(await driver.secretScopes()).toContain(name);
    } finally {
      await driver.clearSecrets(name);
    }
    expect(await driver.secretScopes()).not.toContain(name);
    expect(await driver.secretScopes()).toEqual(before);
  }, 60_000);

  it('cancelar mientras el sandbox se prepara no deja ningún sandbox ni secreto', async () => {
    const target = apiJob('claude', 'sonnet');
    const controlPlane = new FakeControlPlane();
    const running = runJob(target, {
      controlPlane,
      driver,
      repos: new RepoMirror(join(workDir, 'repos')),
      workDir: join(workDir, 'runs'),
      sandbox: { memory: '4g', cpus: 2 },
      log: (message) => {
        console.log(message);
      },
    });
    // El sandbox todavía se está creando: es lo que pasa al cancelar un flujo recién lanzado.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    running.stop('cancel');
    await running.done;

    expect(controlPlane.finished.get(target.runId)).toEqual({ status: 'cancelled' });
    expect(controlPlane.kinds(target.runId)).not.toContain('result');
    expect(await ours()).toEqual([]);
    expect(await driver.secretScopes()).not.toContain(target.sandboxName);
  }, 120_000);

  it('al superar el tiempo máximo elimina el sandbox y lo informa', async () => {
    const target = { ...job('claude', 'sonnet'), maxDurationSeconds: 12 };
    target.prompt = buildRunPrompt({
      rolePrompt: 'Sigues las instrucciones al pie de la letra.',
      instruction: 'Ejecuta el comando `sleep 120` y después di "listo".',
    });
    const started = Date.now();
    const { controlPlane } = await run(target);
    expect(controlPlane.finished.get(target.runId)).toEqual({
      status: 'timed_out',
      error: 'Superó el tiempo máximo de 12 s',
    });
    expect(Date.now() - started).toBeLessThan(40_000);
    expect(await ours()).toEqual([]);
  }, 120_000);
});

/*
 * Perfiles de IA (multi-proyecto M4). Las dos primeras no gastan tokens ni necesitan una
 * credencial: usan un valor inventado. Las de credenciales reales solo corren si además se dan:
 *
 *   SBX_TEST_ENGINE_PROFILES=/ruta/perfiles.json   archivo con el formato de RUNNER_ENGINE_PROFILES
 *   SBX_TEST_ENGINE_PROFILE_A=banco                perfil con fuente `anthropic`
 *   SBX_TEST_ENGINE_PROFILE_B=personal             otro perfil con fuente `anthropic` (otra cuenta)
 *   SBX_TEST_ENGINE_PROFILE_CODEX=banco            opcional: perfil con fuente `openai`
 *
 * Ninguna toca el login global: todo lo que registran lleva `--sandbox`.
 */
describe.skipIf(!enabled)('perfiles de IA en Docker Sandboxes (M4)', () => {
  let workDir: string;
  const driver = new SbxDriver();
  const ours = async () =>
    (await driver.list()).filter((sandbox) => sandbox.name.startsWith(SANDBOX_NAME_PREFIX));
  const ourScopes = async () =>
    (await driver.secretScopes()).filter((name) => name.startsWith(SANDBOX_NAME_PREFIX));
  /** Valor inventado: los proveedores lo rechazan. */
  const FAKE_VALUE = 'cred-inventada-para-pruebas-0001';

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'code-mill-sbx-perfiles-'));
  });
  afterAll(async () => {
    for (const sandbox of await ours()) await driver.remove(sandbox.name);
    for (const name of await ourScopes()) await driver.clearSecrets(name);
    await rm(workDir, { recursive: true, force: true });
  });

  const run = async (target: RunnerJob, engineProfiles: EngineProfiles) => {
    const controlPlane = new FakeControlPlane();
    const logs: string[] = [];
    await runJob(target, {
      controlPlane,
      driver,
      repos: new RepoMirror(join(workDir, 'repos')),
      workDir: join(workDir, 'runs'),
      sandbox: { memory: '4g', cpus: 2 },
      engineProfiles,
      log: (message) => {
        logs.push(message);
      },
    }).done;
    return { controlPlane, logs, events: controlPlane.events.get(target.runId) ?? [] };
  };
  const withProfile = (engine: Engine, model: string, engineProfile: string): RunnerJob => {
    const base = job(engine, model);
    return {
      ...base,
      project: { ...base.project, engineProfile },
      skills: [],
      maxTurns: 2,
      prompt: buildRunPrompt({
        rolePrompt: 'Respondes en una palabra.',
        instruction: 'Responde solo: ok',
      }),
    };
  };

  it('sin motor: una credencial de motor para un sandbox que no existe se lista y se borra, sin tocar la global', async () => {
    const name = `${SANDBOX_NAME_PREFIX}${crypto.randomUUID()}`;
    const before = await driver.secretScopes();
    await driver.setEngineCredential(name, { service: 'anthropic', value: FAKE_VALUE });
    await driver.setEngineCredential(name, { service: 'openai', value: FAKE_VALUE });
    try {
      expect(await driver.secretScopes()).toContain(name);
      // Eliminar un sandbox que no existe no la borra.
      await driver.remove(name);
      expect(await driver.secretScopes()).toContain(name);
    } finally {
      await driver.clearSecrets(name);
    }
    expect(await driver.secretScopes()).toEqual(before);
    // Borrar otra vez, ya sin nada, no falla.
    await driver.clearSecrets(name);
  }, 60_000);

  it.each([
    ['claude', 'sonnet', 'anthropic'],
    ['codex', 'default', 'openai'],
  ] as const)(
    'control negativo con %s: una credencial inventada pisa al login global y el error nombra el perfil',
    async (engine, model, service) => {
      const file = join(workDir, `inventada.${service}`);
      await writeFile(file, `${FAKE_VALUE}\n`, { mode: 0o600 });
      const target = withProfile(engine, model, 'inventado');
      const { controlPlane, events, logs } = await run(
        target,
        new Map([['inventado', { [service]: { file } }]]),
      );
      const finished = controlPlane.finished.get(target.runId);
      expect(finished?.status).toBe('failed');
      // Si esto falla con el texto del motor, hay que ampliar `looksLikeAuthFailure`.
      expect(finished?.error).toMatch(/rechazó la credencial del perfil de IA «inventado»/);
      expect(JSON.stringify([finished, events, logs])).not.toContain(FAKE_VALUE);
      expect(await ours()).toEqual([]);
      expect(await ourScopes()).toEqual([]);
    },
    300_000,
  );

  const profilesFile = process.env.SBX_TEST_ENGINE_PROFILES;
  const profileA = process.env.SBX_TEST_ENGINE_PROFILE_A;
  const profileB = process.env.SBX_TEST_ENGINE_PROFILE_B;
  const profileCodex = process.env.SBX_TEST_ENGINE_PROFILE_CODEX;

  it.skipIf(profilesFile === undefined || profileA === undefined || profileB === undefined)(
    'dos perfiles con credenciales reales distintas: cada ejecución corre con la suya y no queda nada',
    async () => {
      const profiles = await loadEngineProfiles(profilesFile ?? '', { forbiddenDirs: [workDir] });
      for (const name of [profileA ?? '', profileB ?? '']) {
        const target = withProfile('claude', 'sonnet', name);
        const { controlPlane, events } = await run(target, profiles);
        expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
        expect(JSON.stringify(events)).toContain(`perfil de IA: ${name} (anthropic)`);
        // Qué cuenta respondió se comprueba fuera: en la consola de cada proveedor, por el costo.
        console.log(`${name}: ${JSON.stringify(controlPlane.finished.get(target.runId))}`);
      }
      expect(await ours()).toEqual([]);
      expect(await ourScopes()).toEqual([]);
    },
    600_000,
  );

  it.skipIf(profilesFile === undefined || profileCodex === undefined)(
    'Codex corre con la credencial de openai de un perfil',
    async () => {
      const profiles = await loadEngineProfiles(profilesFile ?? '', { forbiddenDirs: [workDir] });
      const target = withProfile('codex', 'default', profileCodex ?? '');
      const { controlPlane, events } = await run(target, profiles);
      expect(controlPlane.finished.get(target.runId)).toMatchObject({ status: 'succeeded' });
      expect(JSON.stringify(events)).toContain(`perfil de IA: ${profileCodex ?? ''} (openai)`);
      expect(await ours()).toEqual([]);
      expect(await ourScopes()).toEqual([]);
    },
    300_000,
  );
});
