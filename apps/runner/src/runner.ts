import { SANDBOX_NAME_PREFIX, type RunnerDriver } from '@code-mill/core';
import type { SandboxDriver } from '@code-mill/sandbox';
import { ControlPlaneError, type ControlPlane } from './control-plane.js';
import { runJob, type RunningJob } from './job.js';
import type { RepoSource } from './repo-mirror.js';

export interface RunnerOptions {
  controlPlane: ControlPlane;
  driver: SandboxDriver;
  driverName: RunnerDriver;
  capacity: number;
  repos: RepoSource;
  workDir: string;
  sandbox: { memory: string; cpus: number };
  /** Espera entre dos consultas a la cola cuando no hay trabajo. */
  pollMs: number;
  /** Cada cuánto late. Si falta, lo dice el plano de control al registrarse. */
  heartbeatMs?: number;
  log?: (message: string) => void;
}

/**
 * El runner: se registra, limpia lo que quedó de una corrida anterior, late y reclama trabajo
 * mientras tenga cupo. Solo ejecuta lo que el plano de control le asigna.
 */
export class Runner {
  private readonly active = new Map<string, RunningJob>();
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
    const { controlPlane, driverName, capacity } = this.options;
    // Registrarse le dice al plano de control que este runner arranca sin nada en marcha.
    const registered = await controlPlane.register({ driver: driverName, capacity });
    this.log(`registrado como ${registered.name} (capacidad ${capacity}, driver ${driverName})`);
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

  private async claimLoop(): Promise<void> {
    while (!this.stopping) {
      let claimed = false;
      if (this.active.size < this.options.capacity) {
        try {
          const job = await this.options.controlPlane.claim();
          if (job && this.isStopping()) {
            await this.options.controlPlane.release(job.runId);
          } else if (job) {
            claimed = true;
            this.log(`reclamada ${job.runId} (${job.agentName} sobre ${job.project.name})`);
            const running = runJob(job, {
              controlPlane: this.options.controlPlane,
              driver: this.options.driver,
              repos: this.options.repos,
              workDir: this.options.workDir,
              sandbox: this.options.sandbox,
              log: this.log,
            });
            this.active.set(job.runId, running);
            void running.done.then(() => {
              this.active.delete(job.runId);
              this.wake?.();
            });
          }
        } catch (error) {
          this.log(`no se pudo reclamar: ${(error as Error).message}`);
        }
      }
      // Si acaba de tomar una y le queda cupo, pide otra enseguida.
      if (!claimed || this.active.size >= this.options.capacity) await this.pause();
    }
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
