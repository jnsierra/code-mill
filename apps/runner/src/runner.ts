import {
  SANDBOX_NAME_PREFIX,
  type RunKind,
  type RunnerDriver,
  type RunnerRecordingJob,
} from '@code-mill/core';
import type { SandboxDriver } from '@code-mill/sandbox';
import { ControlPlaneError, type ControlPlane } from './control-plane.js';
import { runJob, type RunningJob } from './job.js';
import type { EngineProfiles } from './engine-profiles.js';
import type { RepoSource } from './repo-mirror.js';

export interface RunnerOptions {
  controlPlane: ControlPlane;
  driver: SandboxDriver;
  driverName: RunnerDriver;
  capacity: number;
  repos: RepoSource;
  workDir: string;
  sandbox: { memory: string; cpus: number };
  /** Carpeta de evidencias del host (`RUNNER_EVIDENCE_DIR`), o `null`. */
  evidenceDir?: string | null;
  /** Carpeta de referencia del host (`RUNNER_REFERENCE_DIR`), o `null`. */
  referenceDir?: string | null;
  /**
   * Perfiles de suscripción de IA de este host (`RUNNER_ENGINE_PROFILES`). Sus nombres se
   * declaran en cada reclamo: el plano de control solo da ejecuciones de proyectos sin perfil o
   * con uno de estos.
   */
  engineProfiles?: EngineProfiles;
  /** Espera entre dos consultas a la cola cuando no hay trabajo. */
  pollMs: number;
  /** Cada cuánto late. Si falta, lo dice el plano de control al registrarse. */
  heartbeatMs?: number;
  log?: (message: string) => void;
  /**
   * Grabaciones (regla 10): solo en un host con el simulador y con recetas. Sin esto, el runner
   * no declara cupo de grabación y el plano de control nunca le da una.
   */
  recorder?: Recorder;
}

/** Lo que el runner necesita para grabar. Tiene un cupo propio, aparte del de sandboxes. */
export interface Recorder {
  /** Grabaciones simultáneas: 1 (hay un solo simulador). */
  capacity: number;
  start(job: RunnerRecordingJob): RunningJob;
  /** Al arrancar: mata y borra lo que haya quedado de una grabación anterior. */
  cleanup(): Promise<void>;
}

/**
 * El runner: se registra, limpia lo que quedó de una corrida anterior, late y reclama trabajo
 * mientras tenga cupo. Solo ejecuta lo que el plano de control le asigna.
 */
export class Runner {
  private readonly active = new Map<string, RunningJob>();
  /** Grabaciones en marcha: también están en `active`, que es lo que se informa al latir. */
  private readonly recordings = new Set<string>();
  private stopping = false;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private wake: (() => void) | null = null;
  private loop: Promise<void> | null = null;
  private readonly log: (message: string) => void;

  constructor(private readonly options: RunnerOptions) {
    this.log = options.log ?? (() => undefined);
  }

  get activeRunIds(): string[] {
    return [...this.active.keys()];
  }

  async start(): Promise<void> {
    const { controlPlane, driverName, capacity, recorder } = this.options;
    // Antes de registrarse: limpiar lo que dejó una grabación anterior, para que la siguiente
    // parta de un simulador y una carpeta conocidos.
    await recorder?.cleanup();
    // Registrarse le dice al plano de control que este runner arranca sin nada en marcha.
    const recordingCapacity = recorder?.capacity ?? 0;
    const registered = await controlPlane.register({
      driver: driverName,
      capacity,
      recordingCapacity,
    });
    this.log(
      `registrado como ${registered.name} (capacidad ${String(capacity)}, grabaciones ${String(
        recordingCapacity,
      )}, driver ${driverName})`,
    );
    await this.removeOrphans();

    const heartbeatMs = this.options.heartbeatMs ?? registered.heartbeatSeconds * 1000;
    this.heartbeatTimer = setInterval(() => void this.beat(), heartbeatMs);
    this.loop = this.claimLoop();
  }

  /** Al arrancar no hay ninguna ejecución en marcha: todo sandbox con nuestro prefijo sobra. */
  async removeOrphans(): Promise<string[]> {
    const orphans = (await this.options.driver.list())
      .map((sandbox) => sandbox.name)
      .filter((name) => name.startsWith(SANDBOX_NAME_PREFIX));
    for (const name of orphans) {
      this.log(`eliminando sandbox huérfano ${name}`);
      await this.options.driver.remove(name);
    }
    // Y los secretos (de APIs externas y de perfiles de IA) que dejó un runner muerto, tenga o
    // no sandbox.
    try {
      const scopes = (await this.options.driver.secretScopes()).filter((name) =>
        name.startsWith(SANDBOX_NAME_PREFIX),
      );
      for (const name of scopes) {
        this.log(`borrando secretos huérfanos de ${name}`);
        await this.options.driver.clearSecrets(name);
      }
    } catch (error) {
      this.log(`no se pudieron revisar los secretos huérfanos: ${(error as Error).message}`);
    }
    return orphans;
  }

  /** Detiene el runner con orden: no reclama más y devuelve a la cola lo que tenía. */
  async stop(): Promise<void> {
    if (this.stopping) return;
    this.stopping = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.wake?.();
    await this.loop;
    for (const job of this.active.values()) job.stop('shutdown');
    await Promise.all([...this.active.values()].map((job) => job.done));
  }

  private isStopping(): boolean {
    return this.stopping;
  }

  private async beat(): Promise<void> {
    try {
      const stop = await this.options.controlPlane.heartbeat(this.activeRunIds);
      for (const runId of stop) this.active.get(runId)?.stop('cancel');
    } catch (error) {
      this.log(`latido fallido: ${(error as Error).message}`);
      if (error instanceof ControlPlaneError && error.status === 401) {
        this.log('el token fue revocado: el runner se detiene');
        for (const job of this.active.values()) job.stop('lost');
        void this.stop();
      }
    }
  }

  /** Qué tipos de ejecución puede tomar ahora: cada uno tiene su cupo. */
  private freeKinds(): RunKind[] {
    const kinds: RunKind[] = [];
    if (this.active.size - this.recordings.size < this.options.capacity) kinds.push('agent');
    const recorder = this.options.recorder;
    if (recorder !== undefined && this.recordings.size < recorder.capacity) kinds.push('recording');
    return kinds;
  }

  private async claimLoop(): Promise<void> {
    while (!this.stopping) {
      let claimed = false;
      const kinds = this.freeKinds();
      if (kinds.length > 0) {
        try {
          const job = await this.options.controlPlane.claim(kinds, [
            ...(this.options.engineProfiles?.keys() ?? []),
          ]);
          if (job && this.isStopping()) {
            await this.options.controlPlane.release(job.runId);
          } else if (job?.kind === 'recording') {
            const recorder = this.options.recorder;
            if (recorder === undefined) {
              // No debería pasar: sin cupo de grabación el plano de control no la da.
              await this.options.controlPlane.release(job.runId);
            } else {
              claimed = true;
              this.log(`reclamada ${job.runId} (grabación de ${job.test} en ${job.project.name})`);
              this.track(job.runId, recorder.start(job), true);
            }
          } else if (job) {
            claimed = true;
            this.log(`reclamada ${job.runId} (${job.agentName} sobre ${job.project.name})`);
            const running = runJob(job, {
              controlPlane: this.options.controlPlane,
              driver: this.options.driver,
              repos: this.options.repos,
              workDir: this.options.workDir,
              sandbox: this.options.sandbox,
              evidenceDir: this.options.evidenceDir ?? null,
              referenceDir: this.options.referenceDir ?? null,
              engineProfiles: this.options.engineProfiles,
              log: this.log,
            });
            this.track(job.runId, running, false);
          }
        } catch (error) {
          this.log(`no se pudo reclamar: ${(error as Error).message}`);
        }
      }
      // Si acaba de tomar una y le queda cupo, pide otra enseguida.
      if (!claimed || this.freeKinds().length === 0) await this.pause();
    }
  }

  private track(runId: string, running: RunningJob, recording: boolean): void {
    this.active.set(runId, running);
    if (recording) this.recordings.add(runId);
    void running.done.then(() => {
      this.active.delete(runId);
      this.recordings.delete(runId);
      this.wake?.();
    });
  }

  private pause(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, this.options.pollMs);
      this.wake = done;
      function done() {
        clearTimeout(timer);
        resolve();
      }
    });
  }
}
