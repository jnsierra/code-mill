import type { Db } from '@code-mill/db';
import type { FastifyBaseLogger } from 'fastify';
import { recoverLostRuns } from './service.js';

const SWEEP_INTERVAL_MS = 10_000;

/** Revisa cada pocos segundos si alguna ejecución perdió su runner. Devuelve cómo detenerlo. */
export function startRunSweeper(db: Db, log: FastifyBaseLogger): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    recoverLostRuns(db)
      .then((result) => {
        if (result.requeued + result.failed + result.cancelled > 0) {
          log.warn(result, 'ejecuciones recuperadas de runners perdidos');
        }
      })
      .catch((error: unknown) => {
        log.error({ err: error }, 'falló la recuperación de ejecuciones');
      })
      .finally(() => {
        running = false;
      });
  }, SWEEP_INTERVAL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
