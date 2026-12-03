import {
  runnerClaimResponseSchema,
  runnerHeartbeatResponseSchema,
  runnerRegisterResponseSchema,
  runnerRunStateSchema,
  type RunStatus,
  type RunnerEvent,
  type RunnerFinishRequest,
  type RunnerJob,
  type RunnerRegistration,
} from '@code-mill/core';
import { z } from 'zod';

export interface RunState {
  status: RunStatus;
  /** El plano de control pide detener la ejecución. */
  stop: boolean;
}

/** Lo que el runner le pide al plano de control. Todas las llamadas salen del runner. */
export interface ControlPlane {
  register(info: RunnerRegistration): Promise<{ name: string; heartbeatSeconds: number }>;
  /** Devuelve las ejecuciones que hay que detener. */
  heartbeat(activeRunIds: string[]): Promise<string[]>;
  claim(): Promise<RunnerJob | null>;
  started(runId: string): Promise<RunState>;
  sendEvents(runId: string, firstIndex: number, events: RunnerEvent[]): Promise<RunState>;
  uploadArtifact(runId: string, name: string, content: Buffer): Promise<void>;
  finish(runId: string, result: RunnerFinishRequest): Promise<void>;
  /** Devuelve a la cola una ejecución que el runner no va a terminar porque se detiene. */
  release(runId: string): Promise<void>;
}

/** La ejecución ya no es de este runner: hay que soltarla sin informar nada más. */
export class RunNotOwnedError extends Error {
  constructor(runId: string) {
    super(`la ejecución ${runId} ya no está asignada a este runner`);
    this.name = 'RunNotOwnedError';
  }
}

export class ControlPlaneError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'ControlPlaneError';
  }
}

const REQUEST_TIMEOUT_MS = 30_000;

export class HttpControlPlane implements ControlPlane {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  async register(info: RunnerRegistration) {
    return runnerRegisterResponseSchema.parse(await this.post('/api/runner/register', info));
  }

  async heartbeat(activeRunIds: string[]) {
    const body = await this.post('/api/runner/heartbeat', { activeRunIds });
    return runnerHeartbeatResponseSchema.parse(body).stop;
  }

  async claim() {
    return runnerClaimResponseSchema.parse(await this.post('/api/runner/claim', {})).job;
  }

  async started(runId: string) {
    return runnerRunStateSchema.parse(
      await this.post(`/api/runner/runs/${runId}/started`, {}, runId),
    );
  }

  async sendEvents(runId: string, firstIndex: number, events: RunnerEvent[]) {
    const body = await this.post(`/api/runner/runs/${runId}/events`, { firstIndex, events }, runId);
    return runnerRunStateSchema.parse(body);
  }

  async uploadArtifact(runId: string, name: string, content: Buffer) {
    await this.post(
      `/api/runner/runs/${runId}/artifacts/${encodeURIComponent(name)}`,
      content,
      runId,
    );
  }

  async finish(runId: string, result: RunnerFinishRequest) {
    await this.post(`/api/runner/runs/${runId}/finish`, result, runId);
  }

  async release(runId: string) {
    await this.post(`/api/runner/runs/${runId}/release`, {}, runId);
  }

  private async post(path: string, body: object, runId?: string): Promise<unknown> {
    const binary = Buffer.isBuffer(body);
    const response = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.token}`,
        'content-type': binary ? 'application/octet-stream' : 'application/json',
      },
      body: binary ? new Uint8Array(body) : JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      redirect: 'error',
    });
    if (response.ok) return response.json();
    const parsed = z
      .object({ error: z.string() })
      .safeParse(await response.json().catch(() => null));
    const message = parsed.success ? parsed.data.error : `HTTP ${response.status}`;
    if (response.status === 409 && runId !== undefined) throw new RunNotOwnedError(runId);
    throw new ControlPlaneError(response.status, message);
  }
}
