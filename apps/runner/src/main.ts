import { FakeSandboxDriver, type FakeExecScript } from '@code-mill/sandbox';
import { loadRunnerConfig } from './config.js';
import { HttpControlPlane } from './control-plane.js';
import { Runner } from './runner.js';

const config = loadRunnerConfig();
const log = (message: string) => {
  console.log(`${new Date().toISOString()} ${message}`);
};

/** Ejecución simulada: una línea cada medio segundo durante `RUNNER_FAKE_SECONDS`. */
const fakeScript: FakeExecScript = async ({ stdout, sleep }) => {
  const steps = Math.max(1, Math.round(config.fakeSeconds * 2));
  stdout('sandbox simulado: no se ejecuta ningún motor\n');
  for (let step = 1; step <= steps; step += 1) {
    await sleep(500);
    stdout(`paso ${step} de ${steps}\n`);
  }
  return 0;
};

const runner = new Runner({
  controlPlane: new HttpControlPlane(config.baseUrl, config.token),
  driver: new FakeSandboxDriver({ script: fakeScript }),
  driverName: config.driver,
  capacity: config.capacity,
  workDir: config.workDir,
  pollMs: config.pollMs,
  log,
});

let closing = false;
function shutdown(signal: string): void {
  if (closing) return;
  closing = true;
  log(`${signal}: deteniendo el runner`);
  runner.stop().then(
    () => process.exit(0),
    (error: unknown) => {
      log(`error al detener: ${(error as Error).message}`);
      process.exit(1);
    },
  );
}
process.on('SIGTERM', () => {
  shutdown('SIGTERM');
});
process.on('SIGINT', () => {
  shutdown('SIGINT');
});

try {
  await runner.start();
  log(`runner en marcha contra ${config.baseUrl}`);
} catch (error) {
  log(`no se pudo arrancar: ${(error as Error).message}`);
  process.exit(1);
}
