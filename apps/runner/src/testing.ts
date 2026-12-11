import type {
  AnyRunnerJob,
  RunKind,
  RunnerEvent,
  RunnerFinishRequest,
  RunnerRegistration,
} from '@code-mill/core';
import { ControlPlaneError, RunNotOwnedError, type ControlPlane } from './control-plane.js';

/** Plano de control en memoria: guarda lo que el runner le informa. */
export class FakeControlPlane implements ControlPlane {
  queue: AnyRunnerJob[] = [];
  /** Tipos que pidió el runner en cada reclamo. */
  claims: RunKind[][] = [];
  /** Perfiles de IA que declaró el runner en cada reclamo. */
  claimedProfiles: string[][] = [];
  registeredWith: RunnerRegistration | null = null;
  events = new Map<string, RunnerEvent[]>();
  finished = new Map<string, RunnerFinishRequest>();
  released: string[] = [];
  heartbeats: string[][] = [];
  registrations = 0;
  /** Ejecuciones que el siguiente latido ordena detener. */
  stopOrders: string[] = [];
  /** Ejecuciones que ya no son de este runner: toda llamada sobre ellas da 409. */
  notOwned = new Set<string>();
  failEventsTimes = 0;
  revoked = false;

  register(info: RunnerRegistration) {
    this.registrations += 1;
    this.registeredWith = info;
    return Promise.resolve({ name: 'runner-prueba', heartbeatSeconds: 5 });
  }
  heartbeat(activeRunIds: string[]) {
    if (this.revoked) return Promise.reject(new ControlPlaneError(401, 'revocado'));
    this.heartbeats.push(activeRunIds);
    return Promise.resolve(this.stopOrders.filter((id) => activeRunIds.includes(id)));
  }
  claim(kinds: readonly RunKind[] = ['agent'], engineProfiles: readonly string[] = []) {
    this.claims.push([...kinds]);
    this.claimedProfiles.push([...engineProfiles]);
    const index = this.queue.findIndex((job) => kinds.includes(job.kind ?? 'agent'));
    if (index < 0) return Promise.resolve(null);
    const [job] = this.queue.splice(index, 1);
    return Promise.resolve(job ?? null);
  }
  started(runId: string) {
    this.assertOwned(runId);
    return Promise.resolve({ status: 'running' as const, stop: false });
  }
  sendEvents(runId: string, firstIndex: number, events: RunnerEvent[]) {
    this.assertOwned(runId);
    if (this.failEventsTimes > 0) {
      this.failEventsTimes -= 1;
      return Promise.reject(new Error('red caída'));
    }
    const stored = this.events.get(runId) ?? [];
    if (firstIndex !== stored.length) throw new Error(`lote fuera de orden: ${firstIndex}`);
    this.events.set(runId, [...stored, ...events]);
    return Promise.resolve({ status: 'running' as const, stop: false });
  }
  artifacts: { runId: string; name: string; text: string; content: Buffer }[] = [];
  /** Cuántas subidas siguientes fallan, y con qué: por defecto, la red caída. */
  failArtifactTimes = 0;
  failArtifactWith: () => Error = () => new Error('red caída');
  artifactAttempts = 0;
  uploadArtifact(runId: string, name: string, content: Buffer) {
    this.artifactAttempts += 1;
    if (this.notOwned.has(runId)) return Promise.reject(new RunNotOwnedError(runId));
    if (this.failArtifactTimes > 0) {
      this.failArtifactTimes -= 1;
      return Promise.reject(this.failArtifactWith());
    }
    this.artifacts.push({ runId, name, text: content.toString(), content });
    return Promise.resolve();
  }
  /** Contenido de los archivos que se pueden descargar, por id de artefacto. */
  inputFiles = new Map<string, Buffer>();
  downloads: { runId: string; artifactId: string }[] = [];
  downloadInputFile(runId: string, artifactId: string, maxBytes: number) {
    this.assertOwned(runId);
    this.downloads.push({ runId, artifactId });
    const content = this.inputFiles.get(artifactId);
    if (content === undefined) {
      return Promise.reject(
        new ControlPlaneError(404, 'Ese archivo no es un insumo de esta ejecución'),
      );
    }
    if (content.length > maxBytes) {
      return Promise.reject(new Error(`el archivo pesa más de ${maxBytes} bytes`));
    }
    return Promise.resolve(content);
  }
  finish(runId: string, result: RunnerFinishRequest) {
    this.assertOwned(runId);
    this.finished.set(runId, result);
    return Promise.resolve();
  }
  release(runId: string) {
    this.released.push(runId);
    return Promise.resolve();
  }
  /** Textos de los mensajes del motor. */
  texts(runId: string): unknown[] {
    return (this.events.get(runId) ?? [])
      .filter((event) => event.type === 'message')
      .map((event) => event.payload.text);
  }
  kinds(runId: string): string[] {
    return (this.events.get(runId) ?? []).map((event) => event.type);
  }
  private assertOwned(runId: string) {
    if (this.notOwned.has(runId)) throw new RunNotOwnedError(runId);
  }
}
