import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { RunnerFinishRequest, RunnerJob } from '@code-mill/core';
import type { SandboxDriver } from '@code-mill/sandbox';
import { RunNotOwnedError, type ControlPlane } from './control-plane.js';
import { EventSender } from './event-sender.js';

export interface JobEnvironment {
  controlPlane: ControlPlane;
  driver: SandboxDriver;
  /** Carpeta del host donde se dejan las skills de cada ejecución mientras corre. */
  workDir: string;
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

/** Dónde quedan las skills dentro del sandbox, según el motor. Fuera del repo. */
const SKILLS_DIR = {
  claude: '/home/agent/.claude/skills',
  codex: '/home/agent/.agents/skills',
} as const;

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
 * envía los eventos y cierra la ejecución. Pase lo que pase, el sandbox se elimina.
 */
export function runJob(job: RunnerJob, env: JobEnvironment): RunningJob {
  const { controlPlane, driver } = env;
  const log = (message: string) => {
    env.log(`[${job.runId.slice(0, 8)}] ${message}`);
  };
  let stopReason: StopReason | null = null;
  // Se lee con una función porque cambia desde otros callbacks mientras se espera.
  const stopped = (): StopReason | null => stopReason;
  let removal: Promise<void> | null = null;

  /** Eliminar el sandbox es la única forma segura de cortar lo que corre dentro. */
  const removeSandbox = (): Promise<void> => {
    removal ??= driver.remove(job.sandboxName).catch((error: unknown) => {
      log(`no se pudo eliminar el sandbox ${job.sandboxName}: ${(error as Error).message}`);
    });
    return removal;
  };
  const stop = (reason: StopReason) => {
    if (stopReason !== null) return;
    stopReason = reason;
    log(`deteniendo: ${reason}`);
    void removeSandbox();
  };

  const events = new EventSender(controlPlane, job.runId, stop, log);
  const jobDir = join(env.workDir, job.runId);

  const execute = async (): Promise<RunnerFinishRequest> => {
    await driver.create({
      name: job.sandboxName,
      engine: job.engine,
      repoDir: join(env.workDir, 'repos', job.project.name),
      memory: '4g',
      cpus: 2,
      allowedNetworkHosts: job.project.allowedNetworkHosts,
    });
    if (stopped() !== null) return { status: 'failed', error: 'detenida antes de empezar' };

    const skillNames = await writeSkills(job, join(jobDir, 'skills'));
    for (const name of skillNames) {
      await driver.copyIn(
        job.sandboxName,
        join(jobDir, 'skills', name),
        `${SKILLS_DIR[job.engine]}/${name}`,
      );
    }

    const state = await controlPlane.started(job.runId);
    if (state.stop) stop('cancel');
    if (stopped() !== null) return { status: 'failed', error: 'detenida antes de empezar' };

    const stdout = lineSplitter((line) => {
      events.push('log', { stream: 'stdout', text: line });
    });
    const stderr = lineSplitter((line) => {
      events.push('log', { stream: 'stderr', text: line });
    });
    // El comando real de cada motor llega en la fase 7. El prompt va como un argumento, nunca
    // interpolado en una línea de shell.
    const result = await driver.exec(job.sandboxName, [job.engine, '-p', job.prompt], {
      onStdout: (chunk) => {
        stdout.write(chunk);
      },
      onStderr: (chunk) => {
        stderr.write(chunk);
      },
    });
    stdout.end();
    stderr.end();

    if (stopped() === 'timeout') {
      return {
        status: 'timed_out',
        error: `Superó el tiempo máximo de ${job.maxDurationSeconds} s`,
      };
    }
    if (stopped() !== null) return { status: 'cancelled' };
    if (result.exitCode !== 0) {
      return { status: 'failed', error: `El motor terminó con código ${result.exitCode}` };
    }
    return { status: 'succeeded' };
  };

  const run = async (): Promise<void> => {
    // El tiempo máximo cuenta desde que el runner toma el trabajo, preparación incluida.
    const timer = setTimeout(() => {
      stop('timeout');
    }, job.maxDurationSeconds * 1000);
    let result: RunnerFinishRequest;
    try {
      result = await execute();
    } catch (error) {
      if (error instanceof RunNotOwnedError) stopReason = 'lost';
      result = { status: 'failed', error: `Falló el runner: ${(error as Error).message}` };
      log(result.error ?? '');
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

async function finishWithRetry(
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
