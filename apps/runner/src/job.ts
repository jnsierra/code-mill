import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import {
  ARTIFACT_NAME_PATTERN,
  BUNDLE_ARTIFACT_NAME,
  ENGINE_CREDENTIAL_SERVICES,
  ENGINE_PROFILE_PATTERN,
  FLOW_LIMITS,
  FLOW_STEP_KEY_PATTERN,
  MAX_STEP_OUTPUT_BYTES,
  OVERSIZED_ARTIFACT_EVENT_KEY,
  SANDBOX_ARTIFACTS_DIR,
  SANDBOX_BUNDLE_DIR,
  SANDBOX_EVIDENCE_DIR,
  SANDBOX_REFERENCE_DIR,
  SANDBOX_INPUTS_DIR,
  EXTERNAL_API_PLACEHOLDER_PREFIX,
  SANDBOX_MCP_CONFIG_DIR,
  SANDBOX_MCP_CONFIG_PATH,
  SANDBOX_OUTPUT_DIR,
  SANDBOX_OUTPUT_FILE,
  VERIFY_LIMITS,
  cleanVerificationTail,
  gitAuthorEmailSchema,
  gitAuthorNameSchema,
  verifyCommandSchema,
  workBranchSchema,
  type RunVerification,
  type RunnerFinishRequest,
  type RunnerJob,
} from '@code-mill/core';
import { ENGINE_ADAPTERS } from '@code-mill/engines';
import type { SandboxDriver } from '@code-mill/sandbox';
import { MAX_ARTIFACT_BYTES, collectArtifacts } from './artifacts.js';
import { packBundle, readBundleDir } from './bundle-archive.js';
import { ControlPlaneError, RunNotOwnedError, type ControlPlane } from './control-plane.js';
import {
  EngineCredentialError,
  engineAuthFailureMessage,
  looksLikeAuthFailure,
  readEngineCredential,
  type EngineProfiles,
} from './engine-profiles.js';
import { EventSender } from './event-sender.js';
import { projectEvidenceDir } from './evidence.js';
import { checkReferenceRepo, projectReferenceDirs, pruneReference } from './reference.js';
import type { PushOutcome, RepoSource } from './repo-mirror.js';

export interface JobEnvironment {
  controlPlane: ControlPlane;
  driver: SandboxDriver;
  repos: RepoSource;
  /** Carpeta del host donde se dejan las skills de cada ejecución mientras corre. */
  workDir: string;
  /** Recursos de cada sandbox. Siempre se fijan: sin tope, un sandbox toma media RAM del host. */
  sandbox: { memory: string; cpus: number };
  /**
   * Carpeta de evidencias del host (`RUNNER_EVIDENCE_DIR`), o `null`. Un trabajo que la pide
   * recibe solo la subcarpeta de su proyecto, de solo lectura.
   */
  evidenceDir?: string | null;
  /**
   * Carpeta de referencia del host (`RUNNER_REFERENCE_DIR`), o `null`. Toda ejecución de un
   * proyecto con más repos recibe la subcarpeta de su proyecto, de solo lectura.
   */
  referenceDir?: string | null;
  /**
   * Perfiles de suscripción de IA de este host (`RUNNER_ENGINE_PROFILES`). Un trabajo trae solo
   * el nombre del perfil de su proyecto; la credencial se lee aquí, en cada ejecución.
   */
  engineProfiles?: EngineProfiles | undefined;
  /** Esperas entre intentos de subir un artefacto. Las pruebas las acortan. */
  artifactRetryDelaysMs?: readonly number[] | undefined;
  log: (message: string) => void;
}

/** Por qué se detuvo una ejecución antes de que el motor terminara. */
type StopReason = 'cancel' | 'lost' | 'timeout' | 'shutdown';

export interface RunningJob {
  runId: string;
  /** Detiene la ejecución eliminando su sandbox. */
  stop(reason: StopReason): void;
  /** Se resuelve cuando la ejecución quedó cerrada y su sandbox eliminado. Nunca rechaza. */
  done: Promise<void>;
}

/**
 * Escribe las skills del trabajo en una carpeta del host. Los nombres y rutas vienen del plano
 * de control ya validados, pero aquí se vuelve a comprobar que nada salga de la carpeta.
 */
async function writeSkills(job: RunnerJob, dir: string): Promise<string[]> {
  const names: string[] = [];
  for (const skill of job.skills) {
    const skillDir = resolve(dir, skill.name);
    if (dirname(skillDir) !== resolve(dir))
      throw new Error(`nombre de skill inválido: ${skill.name}`);
    for (const file of skill.files) {
      const target = resolve(skillDir, file.path);
      if (!target.startsWith(skillDir + sep)) {
        throw new Error(`ruta inválida en la skill ${skill.name}: ${file.path}`);
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, Buffer.from(file.contentBase64, 'base64'));
    }
    names.push(skill.name);
  }
  return names;
}

/**
 * Descarga los archivos que el trabajo recibe de pasos anteriores y los deja en una carpeta del
 * host, una subcarpeta por paso de origen. La lista viene del plano de control, pero el paso y
 * el nombre acaban en una ruta: aquí se vuelve a comprobar su forma, que nada salga de la
 * carpeta, y los topes de cantidad y de tamaño.
 */
async function writeInputFiles(
  job: RunnerJob,
  controlPlane: ControlPlane,
  dir: string,
): Promise<void> {
  if (job.inputFiles.length > FLOW_LIMITS.maxInputFiles) {
    throw new Error(
      `el paso recibe ${job.inputFiles.length} archivos y el máximo es ${FLOW_LIMITS.maxInputFiles}`,
    );
  }
  const root = resolve(dir);
  await mkdir(root, { recursive: true });
  let total = 0;
  for (const file of job.inputFiles) {
    if (!FLOW_STEP_KEY_PATTERN.test(file.step) || !ARTIFACT_NAME_PATTERN.test(file.name)) {
      throw new Error(`archivo de insumo con nombre inválido: ${file.step}/${file.name}`);
    }
    const target = resolve(root, file.step, file.name);
    if (dirname(dirname(target)) !== root) {
      throw new Error(`archivo de insumo con ruta inválida: ${file.step}/${file.name}`);
    }
    const content = await controlPlane.downloadInputFile(
      job.runId,
      file.artifactId,
      MAX_ARTIFACT_BYTES,
    );
    total += content.length;
    if (total > FLOW_LIMITS.maxInputFilesBytes) {
      throw new Error(
        `los archivos que recibe el paso pesan más de ${FLOW_LIMITS.maxInputFilesBytes / 1024 / 1024} MiB`,
      );
    }
    await mkdir(dirname(target), { recursive: true });
    // `wx`: dos archivos con el mismo paso y nombre no se pisan; el segundo es un error.
    await writeFile(target, content, { flag: 'wx' });
  }
}

/**
 * Fija el autor (y committer) de los commits que haga el agente: `git config --global` dentro del
 * sandbox, que no trae identidad propia (git la inventa con el usuario y el nombre del equipo).
 * Los valores vienen del proyecto, ya validados; aquí se validan de nuevo porque van como
 * argumentos a `git`, y como lista, nunca en una línea de shell.
 */
async function setGitAuthor(job: RunnerJob, driver: SandboxDriver): Promise<void> {
  const settings = [
    ['user.name', gitAuthorNameSchema.parse(job.project.gitAuthor.name)],
    ['user.email', gitAuthorEmailSchema.parse(job.project.gitAuthor.email)],
  ] as const;
  for (const [key, value] of settings) {
    const result = await driver.exec(job.sandboxName, ['git', 'config', '--global', key, value]);
    if (result.exitCode !== 0) {
      throw new Error(`no se pudo fijar ${key} de git en el sandbox (código ${result.exitCode})`);
    }
  }
}

/** Parte la salida en líneas completas, aunque lleguen en trozos. */
function lineSplitter(onLine: (line: string) => void): { write(chunk: string): void; end(): void } {
  let rest = '';
  return {
    write(chunk) {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines) if (line.trim() !== '') onLine(line);
    },
    end() {
      if (rest.trim() !== '') onLine(rest);
      rest = '';
    },
  };
}

/**
 * Corre un trabajo de principio a fin: crea el sandbox, copia las skills, ejecuta el motor,
 * envía los eventos, sube el branch si la ejecución escribe y la cierra. Pase lo que pase, el
 * sandbox se elimina.
 */
/** Tiempo que la verificación le deja siempre a la ejecución para subir el branch. */
export const VERIFY_PUSH_MARGIN_SECONDS = 60;

export function runJob(job: RunnerJob, env: JobEnvironment): RunningJob {
  const { controlPlane, driver } = env;
  const log = (message: string) => {
    env.log(`[${job.runId.slice(0, 8)}] ${message}`);
  };
  let stopReason: StopReason | null = null;
  // Se lee con una función porque cambia desde otros callbacks mientras se espera.
  const stopped = (): StopReason | null => stopReason;
  let removal: Promise<void> = Promise.resolve();
  /** Avisa al espejo de que la ejecución se detuvo: lo que no empezó a subirse ya no se sube. */
  const aborter = new AbortController();

  /**
   * Eliminar el sandbox es la única forma segura de cortar lo que corre dentro. Cada llamada
   * elimina de nuevo, después de la anterior: si se pidió detener mientras el sandbox todavía se
   * estaba creando, la primera no encontró nada y es la del final la que lo quita.
   */
  const removeSandbox = (): Promise<void> => {
    removal = removal
      .then(() => driver.remove(job.sandboxName))
      .catch((error: unknown) => {
        log(`no se pudo eliminar el sandbox ${job.sandboxName}: ${(error as Error).message}`);
      })
      // Los secretos de las APIs externas y la credencial del perfil de IA se borran aparte:
      // eliminar el sandbox no alcanza si el sandbox no llegó a existir.
      .then(() =>
        job.externalApis.length > 0 || job.project.engineProfile !== null
          ? driver.clearSecrets(job.sandboxName)
          : undefined,
      )
      .catch((error: unknown) => {
        log(
          `no se pudieron borrar los secretos de ${job.sandboxName}: ${(error as Error).message}`,
        );
      });
    return removal;
  };
  const stop = (reason: StopReason) => {
    if (stopReason !== null) return;
    stopReason = reason;
    aborter.abort();
    log(`deteniendo: ${reason}`);
    void removeSandbox();
  };

  const events = new EventSender(controlPlane, job.runId, stop, log);
  const jobDir = join(env.workDir, job.runId);
  /** El paso genera el bundle de JavaScript: solo uno que escribe. */
  const bundles = job.bundle && job.repoAccess === 'write';
  /** Carpeta del repo, en el host y dentro del sandbox. */
  let sandboxRepoDir: string | null = null;
  /** El motor corre con la credencial del perfil de IA del proyecto, no con el login global. */
  let usesProfileCredential = false;

  /** Cuándo vence el tiempo de la ejecución. Lo fija `run` al tomar el trabajo. */
  let deadlineAt = Number.POSITIVE_INFINITY;

  /** Resultado de una ejecución que se detuvo a propósito, sea cual sea el paso en que estaba. */
  const stoppedResult = (): RunnerFinishRequest =>
    stopped() === 'timeout'
      ? { status: 'timed_out', error: `Superó el tiempo máximo de ${job.maxDurationSeconds} s` }
      : { status: 'cancelled' };

  const execute = async (): Promise<RunnerFinishRequest> => {
    const adapter = ENGINE_ADAPTERS[job.engine];
    // Perfil de IA del proyecto: se resuelve antes de crear nada. Si este runner no lo tiene o su
    // fuente no se puede leer, la ejecución falla aquí, sin sandbox. El valor solo vive en esta
    // variable hasta registrarlo: nunca va a un evento, un registro ni un argumento.
    const profileName = job.project.engineProfile;
    const service = ENGINE_CREDENTIAL_SERVICES[job.engine];
    let credential: string | null = null;
    if (profileName !== null) {
      if (!ENGINE_PROFILE_PATTERN.test(profileName)) {
        return { status: 'failed', error: 'El proyecto trae un nombre de perfil de IA inválido' };
      }
      const profile = env.engineProfiles?.get(profileName);
      if (profile === undefined) {
        return {
          status: 'failed',
          error: `Este runner no tiene el perfil de IA «${profileName}» (RUNNER_ENGINE_PROFILES): no se creó el sandbox`,
        };
      }
      const source = profile[service];
      if (source === undefined) {
        // Un perfil existe para que el proyecto use su propia suscripción: caer al login global
        // gastaría la de otro proyecto sin que nadie lo note. Falla antes de crear nada.
        return {
          status: 'failed',
          error: `El perfil de IA «${profileName}» no tiene credencial de ${service}, que necesita el motor ${job.engine}: no se creó el sandbox. Agrega la fuente de ${service} a ese perfil en el host del runner (RUNNER_ENGINE_PROFILES) o quita el perfil del proyecto`,
        };
      } else {
        try {
          credential = await readEngineCredential(source);
        } catch (error) {
          // Solo los mensajes propios, que no llevan el valor ni la salida de la fuente.
          const detail =
            error instanceof EngineCredentialError ? error.message : 'error al leer la fuente';
          log(`perfil de IA «${profileName}» (${service}): ${detail}`);
          return {
            status: 'failed',
            error: `No se pudo obtener la credencial del perfil de IA «${profileName}» (${service}): ${detail}. No se creó el sandbox`,
          };
        }
      }
    }
    if (stopped() !== null) return stoppedResult();
    // La carpeta de evidencias del proyecto, si el paso la pide: de solo lectura, nunca la raíz.
    // Si el runner no tiene, o no se puede usar, el paso sigue con una carpeta vacía y un aviso.
    let evidenceMount: string | null = null;
    if (job.evidence) {
      if (env.evidenceDir == null) {
        events.push('log', {
          level: 'warn',
          text: `el paso pide la carpeta de evidencias y este runner no tiene RUNNER_EVIDENCE_DIR: ${SANDBOX_EVIDENCE_DIR} queda vacía`,
        });
      } else {
        try {
          evidenceMount = await projectEvidenceDir(env.evidenceDir, job.project.name);
        } catch (error) {
          events.push('log', {
            level: 'warn',
            text: `no se puede usar la carpeta de evidencias del proyecto (${(error as Error).message}): ${SANDBOX_EVIDENCE_DIR} queda vacía`,
          });
        }
      }
    }
    // La carpeta de referencia: los demás repos del proyecto, al día y de solo lectura. Un repo
    // que no se puede traer (red, perfil de git que falta) es un aviso, nunca un fallo: el agente
    // sigue con la copia anterior, o sin ella.
    let referenceMount: string | null = null;
    if (job.referenceRepos.length > 0) {
      if (env.referenceDir == null) {
        events.push('log', {
          level: 'warn',
          text: `el proyecto tiene más repos y este runner no tiene RUNNER_REFERENCE_DIR: ${SANDBOX_REFERENCE_DIR} queda vacía`,
        });
      } else {
        try {
          const dirs = await projectReferenceDirs(env.referenceDir, job.project.name);
          const kept = new Set<string>();
          for (const item of job.referenceRepos) {
            if (stopped() !== null) return stoppedResult();
            try {
              const repo = checkReferenceRepo(item);
              kept.add(repo.name);
              const synced = await env.repos.syncReference(
                {
                  name: job.project.name,
                  repoUrl: repo.repoUrl,
                  defaultBranch: repo.branch,
                  forbiddenBranches: [],
                  gitAccount: repo.gitAccount,
                },
                join(dirs.projectDir, repo.name),
                dirs.tmpDir,
                aborter.signal,
              );
              events.push('log', {
                text: `referencia: ${repo.name} en ${synced.commit.slice(0, 10)}${synced.changed ? ' (actualizado)' : ''}`,
              });
            } catch (error) {
              if (stopped() !== null) return stoppedResult();
              events.push('log', {
                level: 'warn',
                text: `no se pudo traer un repo de referencia (${(error as Error).message}): el agente sigue sin su copia al día`,
              });
            }
          }
          // Lo que ya no es un repo del proyecto sale de la carpeta. El repo propio se conserva:
          // otra ejecución del proyecto, que trabaja en otro repo, lo tiene como referencia.
          kept.add(job.project.repoName);
          await pruneReference(dirs.projectDir, kept);
          referenceMount = dirs.projectDir;
        } catch (error) {
          events.push('log', {
            level: 'warn',
            text: `no se puede usar la carpeta de referencia del proyecto (${(error as Error).message}): ${SANDBOX_REFERENCE_DIR} queda vacía`,
          });
        }
      }
    }
    if (stopped() !== null) return stoppedResult();
    const readOnlyMounts = [
      ...(evidenceMount === null
        ? []
        : [{ hostPath: evidenceMount, sandboxPath: SANDBOX_EVIDENCE_DIR }]),
      ...(referenceMount === null
        ? []
        : [{ hostPath: referenceMount, sandboxPath: SANDBOX_REFERENCE_DIR }]),
    ];
    // El repo se actualiza y el sandbox se crea de un tirón, sin que otra ejecución del mismo
    // proyecto mueva el repo entre medias. Dentro del sandbox el repo queda en la misma ruta.
    await env.repos.use(job, (repoDir) => {
      sandboxRepoDir = repoDir;
      return driver.create({
        name: job.sandboxName,
        engine: job.engine,
        repoDir,
        memory: env.sandbox.memory,
        cpus: env.sandbox.cpus,
        allowedNetworkHosts: job.project.allowedNetworkHosts,
        ...(readOnlyMounts.length === 0 ? {} : { readOnlyMounts }),
      });
    });
    if (referenceMount !== null) {
      events.push('log', {
        text: `referencia: ${SANDBOX_REFERENCE_DIR} (solo lectura, repos del proyecto ${job.project.name})`,
      });
    }
    if (evidenceMount !== null) {
      events.push('log', {
        text: `evidencias: ${SANDBOX_EVIDENCE_DIR} (solo lectura, carpeta del proyecto ${job.project.name})`,
      });
    }
    if (stopped() !== null) return stoppedResult();

    // La credencial del perfil se registra en el proxy de `sbx` solo para este sandbox, por la
    // entrada estándar: pisa al login global mientras el sandbox viva y no entra en él.
    if (credential !== null && profileName !== null) {
      await driver.setEngineCredential(job.sandboxName, { service, value: credential });
      usesProfileCredential = true;
      events.push('log', { text: `perfil de IA: ${profileName} (${service})` });
      if (stopped() !== null) return stoppedResult();
    }

    // Skills y artefactos viven en la carpeta de usuario del sandbox, fuera del repo.
    const skillNames = await writeSkills(job, join(jobDir, 'skills'));
    for (const name of skillNames) {
      await driver.copyIn(
        job.sandboxName,
        join(jobDir, 'skills', name),
        `${adapter.skillsDir}/${name}`,
      );
    }
    // Servidores MCP del agente: un archivo con los encabezados ya resueltos (el valor de los
    // secretos). Solo en un archivo 0600 que se copia al sandbox, fuera del repo y de los
    // artefactos: nunca en la línea de comandos, en un evento ni en el registro del runner.
    if (job.mcpServers.length > 0) {
      const config = adapter.mcpConfig(job.mcpServers);
      if (config === null) {
        throw new Error(`el motor ${job.engine} no admite servidores MCP en esta versión`);
      }
      const hostDir = join(jobDir, 'mcp');
      await mkdir(hostDir, { recursive: true, mode: 0o700 });
      await writeFile(join(hostDir, 'mcp.json'), config, { mode: 0o600 });
      await driver.copyIn(job.sandboxName, hostDir, SANDBOX_MCP_CONFIG_DIR);
      // La copia conserva el dueño del host: sin esto el motor no puede leer su archivo 0600.
      await driver.giveToAgent(job.sandboxName, SANDBOX_MCP_CONFIG_DIR);
      events.push('log', {
        text: `mcp: ${job.mcpServers.map((server) => `${server.name} (${server.type})`).join(', ')}`,
      });
    }
    // APIs externas: el valor se registra en el proxy de `sbx` para este sandbox y no entra en
    // él. El motor recibe, en la variable de cada API, un marcador nuevo en cada ejecución.
    const apiEnv: Record<string, string> = {};
    for (const api of job.externalApis) {
      if (stopped() !== null) return stoppedResult();
      const placeholder = `${EXTERNAL_API_PLACEHOLDER_PREFIX}${randomBytes(16).toString('hex')}`;
      await driver.setSecret(job.sandboxName, {
        host: api.host,
        header: api.header,
        placeholder,
        value: api.value,
      });
      apiEnv[api.env] = placeholder;
    }
    if (job.externalApis.length > 0) {
      events.push('log', {
        text: `apis externas: ${job.externalApis
          .map((api) => `${api.name} (${api.host}, variable ${api.env})`)
          .join(', ')}`,
      });
    }
    // Archivos de pasos anteriores del flujo: a una carpeta fija, también fuera del repo.
    if (job.inputFiles.length > 0) {
      await writeInputFiles(job, controlPlane, join(jobDir, 'inputs'));
      if (stopped() !== null) return stoppedResult();
      await driver.copyIn(job.sandboxName, join(jobDir, 'inputs'), SANDBOX_INPUTS_DIR);
      events.push('log', {
        text: `insumos: ${job.inputFiles.length} ${
          job.inputFiles.length === 1 ? 'archivo' : 'archivos'
        } en ${SANDBOX_INPUTS_DIR} (${job.inputFiles
          .map((file) => `${file.step}/${file.name}`)
          .join(', ')})`,
      });
    }
    const prepared = await driver.exec(job.sandboxName, [
      'mkdir',
      '-p',
      SANDBOX_ARTIFACTS_DIR,
      // Carpeta de la salida estructurada, fuera del repo y de los artefactos.
      ...(job.structuredOutput ? [SANDBOX_OUTPUT_DIR] : []),
      // Y la del bundle de JavaScript, si el paso lo genera.
      ...(bundles ? [SANDBOX_BUNDLE_DIR] : []),
      // Sin montaje, una carpeta de evidencias vacía: lo que el prompt promete existe.
      ...(job.evidence && evidenceMount === null ? [SANDBOX_EVIDENCE_DIR] : []),
      // Lo mismo con la de referencia: el prompt la nombra si el proyecto tiene más repos.
      ...(job.referenceRepos.length > 0 && referenceMount === null ? [SANDBOX_REFERENCE_DIR] : []),
    ]);
    if (prepared.exitCode !== 0 && stopped() === null) {
      throw new Error(`no se pudo preparar el sandbox (código ${prepared.exitCode})`);
    }
    if (stopped() !== null) return stoppedResult();
    await setGitAuthor(job, driver);

    const state = await controlPlane.started(job.runId);
    if (state.stop) stop('cancel');
    if (stopped() !== null) return stoppedResult();

    const parser = adapter.createParser();
    const stdout = lineSplitter((line) => {
      for (const event of parser.push(line)) events.push(event.type, event.payload);
    });
    /** Lo último que el motor dijo por la salida de error, para reconocer un rechazo de la credencial. */
    let stderrTail = '';
    const stderr = lineSplitter((line) => {
      events.push('log', { stream: 'stderr', text: line });
      stderrTail = `${stderrTail}\n${line}`.slice(-4000);
    });
    // Lista de argumentos: el prompt nunca se interpola en una línea de shell.
    const command = adapter.buildCommand({
      prompt: job.prompt,
      model: job.model,
      maxTurns: job.maxTurns,
      disallowedTools: job.disallowedTools,
      mcp:
        job.mcpServers.length === 0
          ? null
          : { configPath: SANDBOX_MCP_CONFIG_PATH, servers: job.mcpServers },
    });
    const result = await driver.exec(job.sandboxName, command, {
      ...(job.externalApis.length === 0 ? {} : { env: apiEnv }),
      onStdout: (chunk) => {
        stdout.write(chunk);
      },
      onStderr: (chunk) => {
        stderr.write(chunk);
      },
    });
    stdout.end();
    stderr.end();

    if (stopped() !== null) return stoppedResult();

    const finished = parser.finish(result.exitCode);
    for (const event of finished.events) events.push(event.type, event.payload);
    const cost =
      finished.outcome.costUsd === undefined ? {} : { costUsd: finished.outcome.costUsd };
    await uploadArtifacts();
    // La subida puede esperar al plano de control: si entretanto se canceló, no terminó bien.
    if (stopped() !== null) return stoppedResult();
    if (!finished.outcome.ok) {
      if (job.repoAccess === 'write') {
        events.push('log', {
          level: 'warn',
          text: `el motor falló: no se sube el branch ${job.workBranch ?? ''}`,
        });
      }
      // Con la credencial de un perfil, un 401 del motor se dice nombrando el perfil: quien lo
      // lee sabe qué renovar. No se repite el texto del motor.
      const reason = finished.outcome.error ?? 'El motor falló';
      const rejected =
        usesProfileCredential &&
        profileName !== null &&
        looksLikeAuthFailure(`${reason}\n${stderrTail}`);
      return {
        status: 'failed',
        error: rejected ? engineAuthFailureMessage(profileName, service) : reason,
        ...cost,
      };
    }
    // La salida estructurada se recoge antes del push: sin ella el paso ya falló y no tiene
    // sentido subir su trabajo.
    let output: { output?: string } = {};
    if (job.structuredOutput) {
      const collected = await collectOutput();
      if (stopped() !== null) return stoppedResult();
      if ('problem' in collected) {
        if (job.repoAccess === 'write') {
          events.push('log', {
            level: 'warn',
            text: `sin salida estructurada: no se sube el branch ${job.workBranch ?? ''}`,
          });
        }
        return {
          status: 'failed',
          error: `Salida estructurada inválida (${SANDBOX_OUTPUT_FILE}): ${collected.problem}`,
          ...cost,
        };
      }
      events.push('log', {
        text: `salida estructurada: ${SANDBOX_OUTPUT_FILE} (${collected.bytes} bytes)`,
      });
      output = { output: collected.text };
    }
    // Solo lo marcado "escribe" sale del sandbox. De una ejecución de solo lectura no se trae
    // nada: los commits que haya hecho el agente mueren con el sandbox.
    if (job.repoAccess !== 'write') return { status: 'succeeded', ...cost, ...output };

    // El bundle de JavaScript, como la salida estructurada, antes del push: sin él el paso ya
    // falló y su trabajo no sube.
    let bundle: { archive: Buffer; commit: string; files: number } | null = null;
    if (bundles) {
      const collected = await collectBundle();
      if (stopped() !== null) return stoppedResult();
      if ('problem' in collected) {
        events.push('log', {
          level: 'warn',
          text: `sin bundle de JavaScript: no se sube el branch ${job.workBranch ?? ''}`,
        });
        return {
          status: 'failed',
          error: `Bundle de JavaScript inválido (${SANDBOX_BUNDLE_DIR}): ${collected.problem}`,
          ...cost,
        };
      }
      bundle = collected;
    }

    // La verificación corre sobre el trabajo ya terminado y antes del push. Pase o no, el
    // branch sube: la vuelta siguiente del autor parte de él, y quien decide qué significa el
    // resultado es el plano de control.
    let verification: { verification?: RunVerification } = {};
    if (job.verify.length > 0) {
      const results = await runVerification();
      if (stopped() !== null) return stoppedResult();
      verification = { verification: results };
    }

    // El sandbox sigue vivo: el branch se trae de él, y `run` lo elimina después.
    let push: PushOutcome;
    try {
      push = await env.repos.deliver(job, aborter.signal);
    } catch (error) {
      if (stopped() !== null) return stoppedResult();
      const message = `No se pudo subir el branch ${job.workBranch ?? ''}: ${(error as Error).message}`;
      log(message);
      return { status: 'failed', error: message, ...cost };
    }
    // Si el push ya salió, queda dicho aunque la ejecución se haya detenido mientras tanto.
    if (push.status !== 'aborted') events.push('push', push);
    if (stopped() !== null) return stoppedResult();
    if (push.status === 'aborted') {
      return { status: 'failed', error: 'El push se interrumpió antes de empezar', ...cost };
    }
    if (push.status === 'rejected') {
      return { status: 'failed', error: `Push rechazado: ${push.reason}`, ...cost };
    }
    if (bundle !== null) {
      // Ya subió el branch del que sale: la Grabación lo compara con el commit del manifiesto.
      await uploadArtifactWithRetry(controlPlane, job.runId, BUNDLE_ARTIFACT_NAME, bundle.archive, {
        stopped,
        log,
        delaysMs: env.artifactRetryDelaysMs,
      });
      events.push('log', {
        text: `bundle de JavaScript: ${BUNDLE_ARTIFACT_NAME} (${String(bundle.files)} archivos, ${String(
          bundle.archive.length,
        )} bytes, commit ${bundle.commit.slice(0, 12)})`,
      });
    }
    return { status: 'succeeded', ...cost, ...output, ...verification };
  };

  /**
   * Corre los comandos de verificación del paso en el repo del sandbox, en orden y hasta el
   * primero que no pase. Cada uno va como lista de argumentos detrás de `timeout`, que lo corta
   * a su tiempo (código 124) sin tener que eliminar el sandbox. No reciben los marcadores de
   * las APIs externas: no son el motor. Su salida es texto del sandbox: se guarda el final,
   * como dato.
   */
  const runVerification = async (): Promise<RunVerification> => {
    const results: RunVerification = [];
    /** Un comando que no llega a ejecutarse: queda dicho por qué, y no corre ninguno más. */
    const skip = (name: string, reason: string, timedOut = false): RunVerification => {
      results.push({ name, exitCode: timedOut ? 124 : 126, timedOut, durationMs: 0, tail: reason });
      events.push('log', {
        level: 'warn',
        text: `verificación "${name}": no se ejecuta: ${reason}`,
      });
      return results;
    };
    const first = job.verify[0]?.name ?? '';
    // Se verifica lo que se va a subir: con cambios sin commit, o fuera del branch, los
    // comandos correrían sobre algo que no es el branch.
    const state = await branchState();
    if (stopped() !== null) return results;
    if ('problem' in state) return skip(first, state.problem);
    for (const command of job.verify) {
      const parsed = verifyCommandSchema.safeParse(command);
      if (!parsed.success) {
        // Lo que llega del plano de control se valida otra vez: acaba como argumentos.
        return skip(command.name, 'el comando no es válido');
      }
      const { name, run } = parsed.data;
      // Ningún comando se lleva el tiempo que le queda a la ejecución: tiene que alcanzar
      // para subir el branch.
      const remaining = Math.floor((deadlineAt - Date.now()) / 1000) - VERIFY_PUSH_MARGIN_SECONDS;
      const timeoutSeconds = Math.min(parsed.data.timeoutSeconds, remaining);
      if (timeoutSeconds < VERIFY_LIMITS.minTimeoutSeconds) {
        return skip(name, 'no queda tiempo de la ejecución para correrlo', true);
      }
      let tail = '';
      const keep = (chunk: string) => {
        tail = `${tail}${chunk}`.slice(-VERIFY_LIMITS.tailChars);
      };
      events.push('log', { text: `verificación "${name}": ${run.join(' ')}` });
      const startedAt = Date.now();
      const result = await driver.exec(
        job.sandboxName,
        ['timeout', '-s', 'TERM', '-k', '10', String(timeoutSeconds), ...run],
        { cwd: state.repoDir, onStdout: keep, onStderr: keep },
      );
      if (stopped() !== null) return results;
      const durationMs = Date.now() - startedAt;
      // 124: `timeout` cortó el comando. 137: lo mató tras la espera de gracia.
      const timedOut =
        result.exitCode === 124 || (result.exitCode === 137 && durationMs >= timeoutSeconds * 1000);
      results.push({
        name,
        exitCode: result.exitCode,
        timedOut,
        durationMs,
        tail: cleanVerificationTail(tail),
      });
      events.push('log', {
        ...(result.exitCode === 0 ? {} : { level: 'warn' }),
        text: `verificación "${name}": ${
          timedOut ? `superó sus ${String(timeoutSeconds)} s` : `código ${String(result.exitCode)}`
        } (${String(Math.round(durationMs / 1000))} s)`,
      });
      if (result.exitCode !== 0) break;
    }
    return results;
  };

  /**
   * Comprueba que el repo del sandbox no tenga cambios sin commit y esté en el branch del
   * requerimiento: entonces lo que hay en la carpeta es lo que se sube.
   */
  const branchState = async (): Promise<
    { repoDir: string; branch: string; tip: string } | { problem: string }
  > => {
    const branch = workBranchSchema.safeParse(job.workBranch);
    const repoDir = sandboxRepoDir;
    if (!branch.success || repoDir === null) {
      return { problem: 'la ejecución no tiene branch del requerimiento' };
    }
    const git = async (args: string[]): Promise<{ code: number; out: string }> => {
      let out = '';
      const result = await driver.exec(job.sandboxName, ['git', ...args], {
        cwd: repoDir,
        onStdout: (chunk) => {
          if (out.length < 64 * 1024) out += chunk;
        },
      });
      return { code: result.exitCode, out: out.trim() };
    };
    const status = await git(['status', '--porcelain']);
    if (status.code !== 0) {
      return { problem: `no se pudo leer el estado del repo (código ${String(status.code)})` };
    }
    if (status.out !== '') {
      const count = status.out.split('\n').length;
      return {
        problem: `quedaron cambios sin commit en el repo (${String(count)} ${
          count === 1 ? 'archivo' : 'archivos'
        })`,
      };
    }
    const head = await git(['rev-parse', '--verify', 'HEAD']);
    const tip = await git(['rev-parse', '--verify', `refs/heads/${branch.data}`]);
    if (!/^[0-9a-f]{40,64}$/.test(tip.out) || head.out !== tip.out) {
      return { problem: `el repo del sandbox no está en el branch ${branch.data}` };
    }
    return { repoDir, branch: branch.data, tip: tip.out };
  };

  /**
   * Recoge el bundle que generó el agente. Solo vale si el repo del sandbox está limpio y en el
   * branch del requerimiento: entonces el bundle es el código de ese commit, que es el que se
   * sube. El contenido es del agente: se empaqueta como dato, con el commit en un manifiesto.
   */
  const collectBundle = async (): Promise<
    { archive: Buffer; commit: string; files: number } | { problem: string }
  > => {
    const state = await branchState();
    if ('problem' in state) {
      return {
        problem: state.problem.startsWith('quedaron cambios sin commit')
          ? `${state.problem}: el bundle no sería el del branch`
          : state.problem,
      };
    }
    const branch = { data: state.branch };
    const tip = { out: state.tip };
    const hostDir = join(jobDir, 'bundle');
    try {
      await mkdir(jobDir, { recursive: true });
      await driver.copyOut(job.sandboxName, SANDBOX_BUNDLE_DIR, hostDir);
    } catch (error) {
      return { problem: `no se pudo recoger del sandbox: ${(error as Error).message}` };
    }
    const read = await readBundleDir(hostDir);
    if ('problem' in read) return read;
    try {
      const archive = packBundle(read.files, { commit: tip.out, branch: branch.data });
      return { archive, commit: tip.out, files: read.files.size };
    } catch (error) {
      return { problem: (error as Error).message };
    }
  };

  /**
   * Trae `salida.json` del sandbox. Aquí solo se mira que sea un archivo normal y que no pase
   * del tope; su contenido lo interpreta y lo valida el plano de control.
   */
  const collectOutput = async (): Promise<
    { text: string; bytes: number } | { problem: string }
  > => {
    const hostDir = join(jobDir, 'output');
    try {
      await mkdir(jobDir, { recursive: true });
      await driver.copyOut(job.sandboxName, SANDBOX_OUTPUT_DIR, hostDir);
    } catch (error) {
      return { problem: `no se pudo recoger del sandbox: ${(error as Error).message}` };
    }
    const path = join(hostDir, SANDBOX_OUTPUT_FILE);
    const info = await lstat(path).catch(() => null);
    if (info === null) return { problem: 'El agente no dejó el archivo.' };
    // Un enlace simbólico creado por el agente podría apuntar a cualquier archivo del host.
    if (!info.isFile()) return { problem: 'No es un archivo normal.' };
    if (info.size > MAX_STEP_OUTPUT_BYTES) {
      return { problem: `Pesa más de ${MAX_STEP_OUTPUT_BYTES / 1024} KiB.` };
    }
    return { text: await readFile(path, 'utf8'), bytes: info.size };
  };

  /** Trae la carpeta de artefactos del sandbox y la sube. Un fallo aquí no tumba la ejecución. */
  const uploadArtifacts = async (): Promise<void> => {
    if (stopped() !== null) return;
    try {
      const hostDir = join(jobDir, 'artifacts');
      await mkdir(jobDir, { recursive: true });
      await driver.copyOut(job.sandboxName, SANDBOX_ARTIFACTS_DIR, hostDir);
      const { artifacts, skipped } = await collectArtifacts(hostDir);
      for (const artifact of artifacts) {
        if (artifact.name === BUNDLE_ARTIFACT_NAME) {
          // Ese nombre es el del bundle que arma el runner: uno del agente no lo suplanta.
          events.push('log', {
            level: 'warn',
            text: `artefacto omitido: ${artifact.name} es un nombre reservado`,
          });
          continue;
        }
        await uploadArtifactWithRetry(controlPlane, job.runId, artifact.name, artifact.content, {
          stopped,
          log,
          delaysMs: env.artifactRetryDelaysMs,
        });
        events.push('log', {
          text: `artefacto: ${artifact.name} (${artifact.content.length} bytes)`,
        });
      }
      for (const { reason, tooLarge } of skipped) {
        events.push('log', {
          level: 'warn',
          text: `artefacto omitido: ${reason}`,
          // Queda como dato: una Entrega de archivos de este paso falla diciendo cuál no cupo.
          ...(tooLarge === undefined ? {} : { [OVERSIZED_ARTIFACT_EVENT_KEY]: tooLarge }),
        });
      }
    } catch (error) {
      if (error instanceof RunNotOwnedError) throw error;
      events.push('log', {
        level: 'warn',
        text: `no se pudieron recoger los artefactos: ${(error as Error).message}`,
      });
    }
  };

  const run = async (): Promise<void> => {
    // El tiempo máximo cuenta desde que el runner toma el trabajo, preparación incluida.
    deadlineAt = Date.now() + job.maxDurationSeconds * 1000;
    const timer = setTimeout(() => {
      stop('timeout');
    }, job.maxDurationSeconds * 1000);
    let result: RunnerFinishRequest;
    try {
      result = await execute();
    } catch (error) {
      if (error instanceof RunNotOwnedError) stopReason = 'lost';
      if (stopped() === 'cancel' || stopped() === 'timeout') {
        // Eliminar el sandbox a mitad de un paso hace fallar ese paso: no es un fallo del runner.
        result = stoppedResult();
      } else {
        result = { status: 'failed', error: `Falló el runner: ${(error as Error).message}` };
        log(result.error ?? '');
      }
    } finally {
      clearTimeout(timer);
    }

    // Antes de informar el final: sin sandbox, nada sigue corriendo.
    await removeSandbox();
    await rm(jobDir, { recursive: true, force: true }).catch(() => undefined);

    if (stopped() === 'lost') {
      log('la ejecución ya no es de este runner; no se informa nada más');
      return;
    }
    try {
      await events.close();
      if (stopped() === 'shutdown') {
        await controlPlane.release(job.runId);
        log('devuelta a la cola');
      } else {
        await finishWithRetry(controlPlane, job.runId, result, log);
        log(`terminada: ${result.status}`);
      }
    } catch (error) {
      // Si no se pudo informar, el plano de control la recupera cuando deje de verla en el latido.
      log(`no se pudo cerrar la ejecución: ${(error as Error).message}`);
    }
  };

  return { runId: job.runId, stop, done: run() };
}

/** Esperas entre intentos de subir un artefacto: unos 20 s en total, menos que el plazo de un runner perdido. */
export const ARTIFACT_RETRY_DELAYS_MS: readonly number[] = [1000, 2000, 4000, 6000, 8000];

export interface UploadRetryOptions {
  /** Si deja de dar `null`, no se intenta más: la ejecución se canceló o se le acabó el tiempo. */
  stopped: () => unknown;
  log: (message: string) => void;
  delaysMs?: readonly number[] | undefined;
}

/**
 * Sube un artefacto y reintenta si el plano de control no responde (red caída, tiempo agotado
 * o un 5xx): un reinicio de `app` justo al terminar el motor no debe costar lo que el motor
 * dejó. Un rechazo (4xx) o una ejecución que ya no es de este runner no se reintentan. El
 * servidor acepta dos veces el mismo archivo, así que repetir una subida que sí llegó no falla.
 * La usa también la grabación.
 */
export async function uploadArtifactWithRetry(
  controlPlane: ControlPlane,
  runId: string,
  name: string,
  content: Buffer,
  { stopped, log, delaysMs = ARTIFACT_RETRY_DELAYS_MS }: UploadRetryOptions,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await controlPlane.uploadArtifact(runId, name, content);
      return;
    } catch (error) {
      const delay = delaysMs[attempt];
      const rejected = error instanceof ControlPlaneError && error.status < 500;
      if (error instanceof RunNotOwnedError || rejected || delay === undefined) throw error;
      if (stopped() !== null) throw error;
      log(`reintentando subir ${name} (${String(attempt + 1)}): ${(error as Error).message}`);
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (stopped() !== null) throw error;
    }
  }
}

/** Informa el final, con reintentos ante un fallo de red. La usa también la grabación. */
export async function finishWithRetry(
  controlPlane: ControlPlane,
  runId: string,
  result: RunnerFinishRequest,
  log: (message: string) => void,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await controlPlane.finish(runId, result);
      return;
    } catch (error) {
      if (error instanceof RunNotOwnedError || attempt >= 5) throw error;
      log(`reintentando el cierre (${attempt}): ${(error as Error).message}`);
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}
