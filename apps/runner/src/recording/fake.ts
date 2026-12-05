import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { RunnerRecordingJob } from '@code-mill/core';
import type { UnpackedBundle } from '../bundle-archive.js';
import type { BundleRequestKind, BundleServer } from './bundle-server.js';
import type {
  BackgroundProcess,
  HostCommandOptions,
  RecorderState,
  RecordingHost,
} from './host.js';
import type { RecordingRecipe } from './recipe.js';

/*
 * Grabación falsa: un host que no corre nada. Simula el clon del branch base, el simulador,
 * Metro, la prueba y `ffmpeg` con el comportamiento justo para recorrer el módulo de grabación
 * en las pruebas y, con `RUNNER_DRIVER=fake`, en el panel sin un Mac preparado.
 */

export const FAKE_DEVICE = '00000000-0000-4000-8000-00000000F4CE';
export const FAKE_APP_ID = 'com.example.app.dev';

/** Receta de mentira, con la misma forma que la de un proyecto real. */
export function fakeRecipe(credentialsFile: string): RecordingRecipe {
  return {
    appDir: 'app',
    testsDir: 'app/e2e',
    testExtensions: ['.yaml'],
    appId: FAKE_APP_ID,
    brand: 'marca',
    environment: 'dev',
    device: FAKE_DEVICE,
    credentialsFile,
    fingerprint: ['app/ios', 'app/package.json'],
    fingerprintExclude: ['app/ios/build'],
    install: [['yarn', 'install', '--immutable']],
    metro: { command: ['yarn', 'start'], port: 8081 },
    build: [
      ['yarn', 'app:run', '--brand', '{brand}', '--env', '{environment}', '--platform', 'ios'],
    ],
    test: {
      command: ['e2e/correr.sh', '--app-id', '{appId}', '--device', '{device}', '{test}'],
      videoDir: '{results}',
      excludeVideos: ['00-ingreso.mp4'],
    },
    env: { E2E_ENV_FILE: '{credentialsFile}', E2E_RESULTADOS: '{results}' },
    screenshotEverySeconds: 10,
  };
}

/** El repo de mentira: una app con su carpeta de pruebas. */
export const FAKE_REPO_FILES: Record<string, string> = {
  'app/package.json': '{ "name": "app" }\n',
  'app/ios/Podfile.lock': 'PODS: []\n',
  'app/e2e/correr.sh': '#!/bin/sh\n',
  'app/e2e/inicio.yaml': 'appId: ${APP_ID}\n---\n- launchApp\n',
  'app/e2e/auth/ayuda.yaml': 'appId: ${APP_ID}\n---\n- launchApp\n',
  'app/src/App.tsx': 'export default function App() { return null; }\n',
};

/**
 * Commit del branch del requerimiento en el host falso. Es el mismo que da por defecto el
 * driver falso de sandbox (`git rev-parse`), así un flujo simulado graba su bundle sin que el
 * runner lo rechace por venir de otro commit.
 */
export const FAKE_BRANCH_COMMIT = `${'c0ffee'.repeat(6)}c0ff`;

/** Un servidor del bundle de mentira: lo que se le pidió. */
export interface FakeBundleServer {
  port: number;
  bundle: UnpackedBundle;
  projectRoots: string[];
  serving: boolean[];
  stopped: boolean;
  onRequest: (kind: BundleRequestKind, path: string) => void;
}

export interface FakeCall {
  argv: string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
}

export interface FakeRecordingOptions {
  /** Archivos del branch base. */
  files?: Record<string, string>;
  /** Archivos del branch del requerimiento (por defecto, los del base) y su commit. */
  branchFiles?: Record<string, string>;
  branchCommit?: string;
  /** El servidor del bundle no puede abrir el puerto. */
  bundlePortTaken?: boolean;
  /** Al servir el bundle, la app lo pide (como haría al abrirse). */
  appRequests?: { kind: BundleRequestKind; path: string }[];
  /** Simuladores encendidos. */
  booted?: string[];
  /** La app está instalada en el simulador. */
  installed?: boolean;
  /** Código de salida de cada etapa. */
  codes?: Partial<Record<'install' | 'build' | 'test' | 'ffmpeg', number>>;
  /** Código de la compilación según dónde corre (para que falle solo una de dos). */
  buildCode?: (cwd: string) => number;
  /** Peso del video de la prueba, y el que queda al recomprimir. */
  videoBytes?: number;
  recompressedBytes?: number;
  /** Duración del video, según `ffprobe`. */
  videoSeconds?: number;
  /** Líneas que imprime la prueba (para comprobar que se ocultan las credenciales). */
  testOutput?: string[];
  /** La prueba no termina hasta que la corten. */
  hangTest?: boolean;
  /** Al cortarla, la prueba tarda esto en terminar (su limpieza, durante la gracia). */
  testStopDelayMs?: number;
  /** La prueba no deja ningún video (con `testOutput`, lo que dijo). */
  noVideo?: boolean;
  /** Lo que responde la comprobación del grabador del simulador. Por defecto, libre. */
  recorder?: RecorderState;
  /** Metro no llega a responder. */
  metroNeverReady?: boolean;
  /** Algo ya escucha en el puerto de Metro. */
  portTaken?: boolean;
  /** Procesos "vivos" que contienen cada ruta. */
  leftovers?: Map<string, number[]>;
  /** Pausa de cada comando, para que la ejecución no sea instantánea. */
  delayMs?: number;
}

export class FakeRecordingHost implements RecordingHost {
  readonly calls: FakeCall[] = [];
  readonly killed: number[] = [];
  readonly checkouts: string[] = [];
  readonly branchCheckouts: { branch: string; target: string }[] = [];
  readonly bundleServers: FakeBundleServer[] = [];
  metroRunning = false;
  metroStops = 0;
  testStarted = false;
  /** Contenido de la prueba que recibió cada corrida del script. */
  readonly testContents: string[] = [];
  testSignal: AbortSignal | null = null;
  /** Cada comprobación del grabador: simulador, archivo y lo que se había corrido antes. */
  readonly recorderProbes: { device: string; file: string; stepsBefore: string[] }[] = [];
  /** Orden de lo que pasa al detener: fin de la prueba, de Metro y el barrido de procesos. */
  readonly timeline: string[] = [];

  constructor(readonly options: FakeRecordingOptions = {}) {}

  async checkoutBase(
    _project: RunnerRecordingJob['project'],
    target: string,
    signal: AbortSignal,
  ): Promise<string> {
    if (signal.aborted) throw new Error('cancelada');
    this.checkouts.push(target);
    for (const [path, content] of Object.entries(this.options.files ?? FAKE_REPO_FILES)) {
      const file = join(target, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    return 'f'.repeat(40);
  }

  async checkoutBranch(
    _project: RunnerRecordingJob['project'],
    workBranch: string,
    target: string,
    signal: AbortSignal,
  ): Promise<string> {
    if (signal.aborted) throw new Error('cancelada');
    this.branchCheckouts.push({ branch: workBranch, target });
    const files = this.options.branchFiles ?? this.options.files ?? FAKE_REPO_FILES;
    for (const [path, content] of Object.entries(files)) {
      const file = join(target, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content);
    }
    return this.options.branchCommit ?? FAKE_BRANCH_COMMIT;
  }

  serveBundle(
    bundle: UnpackedBundle,
    port: number,
    onRequest: (kind: BundleRequestKind, path: string) => void,
  ): Promise<BundleServer> {
    if (this.options.bundlePortTaken === true) {
      return Promise.reject(new Error(`listen EADDRINUSE: 127.0.0.1:${String(port)}`));
    }
    const server: FakeBundleServer = {
      port,
      bundle,
      projectRoots: [],
      serving: [],
      stopped: false,
      onRequest,
    };
    this.bundleServers.push(server);
    for (const request of this.options.appRequests ?? []) onRequest(request.kind, request.path);
    return Promise.resolve({
      setProjectRoot: (dir) => {
        server.projectRoots.push(dir);
      },
      setServing: (serving) => {
        server.serving.push(serving);
      },
      stop: () => {
        server.stopped = true;
        return Promise.resolve();
      },
    });
  }

  async run(argv: readonly string[], options: HostCommandOptions): Promise<number> {
    this.calls.push({ argv: [...argv], cwd: options.cwd, env: options.env });
    if (this.options.delayMs !== undefined) await sleep(this.options.delayMs, options.signal);
    if (options.signal.aborted) return 143;
    const [program = '', ...args] = argv;
    const line = (text: string) => options.onLine?.(text, 'stdout');
    const codes = this.options.codes ?? {};

    if (program === 'xcrun') {
      if (args[1] === 'list') {
        for (const device of this.options.booted ?? [FAKE_DEVICE]) {
          line(`    iPhone de prueba (${device}) (Booted)`);
        }
        return 0;
      }
      if (args[1] === 'get_app_container') return this.options.installed === false ? 1 : 0;
      return 0; // terminate
    }
    if (basename(program) === 'ffprobe') {
      line(String(this.options.videoSeconds ?? 42.5));
      return 0;
    }
    if (basename(program) === 'ffmpeg') {
      const out = argv.at(-1) ?? '';
      const filter = args[args.indexOf('-vf') + 1] ?? '';
      if (filter.startsWith('fps=')) {
        for (const index of [1, 2, 3]) {
          await writeFile(out.replace('%02d', String(index).padStart(2, '0')), 'png');
        }
      } else if (args.includes('libx264')) {
        await writeFile(out, Buffer.alloc(this.options.recompressedBytes ?? 1024));
      } else {
        await writeFile(out, Buffer.alloc(this.options.videoBytes ?? 2048));
      }
      return codes.ffmpeg ?? 0;
    }
    if (program === 'yarn' && args[0] === 'install') return codes.install ?? 0;
    if (program === 'yarn') return this.options.buildCode?.(options.cwd) ?? codes.build ?? 0;
    if (program.endsWith('/correr.sh')) {
      this.testStarted = true;
      this.testSignal = options.signal;
      this.testContents.push(await readFile(argv.at(-1) ?? '', 'utf8').catch(() => ''));
      for (const text of this.options.testOutput ?? ['== ingreso', '    OK', 'RESULTADO: OK']) {
        line(text);
      }
      const results = options.env.E2E_RESULTADOS;
      if (results !== undefined && this.options.noVideo !== true) {
        await mkdir(results, { recursive: true });
        await writeFile(join(results, '00-ingreso.mp4'), 'ingreso con datos de la cuenta');
        await writeFile(
          join(results, '01-prueba.mp4'),
          Buffer.alloc(this.options.videoBytes ?? 2048),
        );
      }
      if (this.options.hangTest === true) {
        await new Promise<void>((resolve) => {
          options.signal.addEventListener(
            'abort',
            () => {
              resolve();
            },
            { once: true },
          );
        });
        if (this.options.testStopDelayMs !== undefined) {
          await new Promise((resolve) => setTimeout(resolve, this.options.testStopDelayMs));
        }
        this.timeline.push('prueba terminada');
        return 130;
      }
      this.timeline.push('prueba terminada');
      return codes.test ?? 0;
    }
    return 0;
  }

  start(argv: readonly string[], options: HostCommandOptions): BackgroundProcess {
    this.calls.push({ argv: [...argv], cwd: options.cwd, env: options.env });
    this.metroRunning = true;
    let finish: (code: number) => void = () => undefined;
    const done = new Promise<number>((resolve) => {
      finish = resolve;
    });
    const end = () => {
      if (!this.metroRunning) return;
      this.metroRunning = false;
      this.metroStops += 1;
      this.timeline.push('metro detenido');
      finish(143);
    };
    options.signal.addEventListener('abort', end, { once: true });
    return {
      done,
      stop: () => {
        end();
        return done;
      },
    };
  }

  checkRecorder(device: string, file: string, options: HostCommandOptions): Promise<RecorderState> {
    // Fuera de `calls`: las pruebas comparan la lista exacta de programas.
    this.recorderProbes.push({ device, file, stepsBefore: this.steps() });
    if (options.signal.aborted) return Promise.resolve({ state: 'unknown', detail: 'cancelada' });
    return Promise.resolve(this.options.recorder ?? { state: 'free' });
  }

  probe(): Promise<string | null> {
    if (this.options.portTaken === true) return Promise.resolve('otro servidor');
    if (this.bundleServers.some((server) => !server.stopped)) {
      return Promise.resolve('packager-status:running');
    }
    if (this.metroRunning && this.options.metroNeverReady !== true) {
      return Promise.resolve('packager-status:running');
    }
    return Promise.resolve(null);
  }

  processesWith(needle: string): Promise<number[]> {
    this.timeline.push('barrido');
    for (const [path, pids] of this.options.leftovers ?? new Map<string, number[]>()) {
      if (path.includes(needle) || needle.includes(path)) return Promise.resolve(pids);
    }
    return Promise.resolve([]);
  }

  kill(pid: number): void {
    this.killed.push(pid);
  }

  /** Programas que se llamaron, con el primer argumento: para comprobar el orden. */
  steps(): string[] {
    return this.calls.map((call) => {
      const [program = '', first = ''] = call.argv;
      return `${basename(program)} ${first}`.trim();
    });
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
