import { join } from 'node:path';
import { FakeSandboxDriver, SbxDriver } from '@code-mill/sandbox';
import { loadRunnerConfig } from './config.js';
import { HttpControlPlane } from './control-plane.js';
import { fakeEngineScript } from './fake-engine.js';
import { NoRepo, RepoMirror } from './repo-mirror.js';
import { Runner } from './runner.js';

const config = loadRunnerConfig();
const log = (message: string) => {
  console.log(`${new Date().toISOString()} ${message}`);
};

const reposDir = join(config.workDir, 'repos');
const mirror = new RepoMirror(reposDir, undefined, log);
// Solo con el driver `fake`: ahí deja el motor simulado lo que un agente dejaría en su sandbox.
const fakeSandboxesDir = join(config.workDir, 'fake-sandboxes');
const runner = new Runner({
  controlPlane: new HttpControlPlane(config.baseUrl, config.token),
  ...(config.driver === 'sbx'
    ? { driver: new SbxDriver(), repos: mirror }
    : {
        driver: new FakeSandboxDriver({
          rootDir: fakeSandboxesDir,
          cleanOnRemove: true,
          script: fakeEngineScript(config.fakeSeconds, fakeSandboxesDir, {
            artifacts: config.fakeArtifacts,
          }),
        }),
        repos: new NoRepo(reposDir),
      }),
  driverName: config.driver,
  capacity: config.capacity,
  workDir: join(config.workDir, 'runs'),
  sandbox: config.sandbox,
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
  // Sin el hook de la barrera 2 el runner no arranca: git se saltaría en silencio un hook ausente.
  if (config.driver === 'sbx') await mirror.assertHook();
  await runner.start();
  log(`runner en marcha contra ${config.baseUrl}`);
} catch (error) {
  log(`no se pudo arrancar: ${(error as Error).message}`);
  process.exit(1);
}
