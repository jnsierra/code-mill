import {
  runnerClaimResponseSchema,
  runnerHeartbeatResponseSchema,
  runnerRegisterResponseSchema,
  runnerRunStateSchema,
  type AnyRunnerJob,
  type RunKind,
  type RunStatus,
  type RunnerEvent,
  type RunnerFinishRequest,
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
  /**
   * Pide trabajo de los tipos que el runner tiene libres. `engineProfiles`: los nombres de los
   * perfiles de IA que tiene este host; de otros perfiles no recibe ejecuciones.
   */
  claim(
    kinds?: readonly RunKind[],
    engineProfiles?: readonly string[],
  ): Promise<AnyRunnerJob | null>;
  started(runId: string): Promise<RunState>;
  sendEvents(runId: string, firstIndex: number, events: RunnerEvent[]): Promise<RunState>;
  uploadArtifact(runId: string, name: string, content: Buffer): Promise<void>;
  /**
   * Descarga un archivo que la ejecución recibe de un paso anterior de su flujo. El plano de
   * control solo entrega los que eligió para ella. Rechaza si pesa más de `maxBytes`.
   */
  downloadInputFile(runId: string, artifactId: string, maxBytes: number): Promise<Buffer>;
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
/** Un archivo puede pesar 50 MiB: se le da más tiempo que a una llamada normal. */
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;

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

  async claim(kinds: readonly RunKind[] = ['agent'], engineProfiles: readonly string[] = []) {
    return runnerClaimResponseSchema.parse(
      await this.post('/api/runner/claim', { kinds, engineProfiles }),
    ).job;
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

  async downloadInputFile(runId: string, artifactId: string, maxBytes: number) {
    const response = await fetch(
      `${this.baseUrl}/api/runner/runs/${runId}/input-files/${encodeURIComponent(artifactId)}`,
      {
        headers: { authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        redirect: 'error',
      },
    );
    if (!response.ok) return this.fail(response, runId);
    const declared = Number(response.headers.get('content-length') ?? '0');
    if (declared > maxBytes) {
      await response.body?.cancel();
      throw new Error(`el archivo pesa ${declared} bytes y el máximo es ${maxBytes}`);
    }
    // Se lee por trozos para cortar en cuanto pase del tope, diga lo que diga la cabecera.
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader() as
      ReadableStreamDefaultReader<Uint8Array> | undefined;
    for (let part = await reader?.read(); part?.done === false; part = await reader?.read()) {
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader?.cancel();
        throw new Error(`el archivo pesa más de ${maxBytes} bytes`);
      }
      chunks.push(part.value);
    }
    return Buffer.concat(chunks);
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
    return this.fail(response, runId);
  }

  private async fail(response: Response, runId?: string): Promise<never> {
    const parsed = z
      .object({ error: z.string() })
      .safeParse(await response.json().catch(() => null));
    const message = parsed.success ? parsed.data.error : `HTTP ${response.status}`;
    if (response.status === 409 && runId !== undefined) throw new RunNotOwnedError(runId);
    throw new ControlPlaneError(response.status, message);
  }
}
