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
const runner = new Runner({
  controlPlane: new HttpControlPlane(config.baseUrl, config.token),
  ...(config.driver === 'sbx'
    ? { driver: new SbxDriver(), repos: new RepoMirror(reposDir, undefined, log) }
    : {
        driver: new FakeSandboxDriver({ script: fakeEngineScript(config.fakeSeconds) }),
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
  await runner.start();
  log(`runner en marcha contra ${config.baseUrl}`);
} catch (error) {
  log(`no se pudo arrancar: ${(error as Error).message}`);
  process.exit(1);
}
