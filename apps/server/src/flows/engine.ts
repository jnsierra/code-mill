import type { Db } from '@code-mill/db';
import type { FastifyBaseLogger } from 'fastify';
import { advanceFlowRuns } from './service.js';

const ENGINE_INTERVAL_MS = 2000;

/**
 * Hace avanzar los flujos abiertos cada pocos segundos. Es un sondeo y no un aviso del servicio
 * de ejecuciones, para que un reinicio de `app` no deje ningún flujo a medias: al volver, la
 * primera pasada los retoma donde estaban. Devuelve cómo detenerlo.
 */
export function startFlowEngine(db: Db, log: FastifyBaseLogger): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    advanceFlowRuns(db)
      .then((result) => {
        for (const { flowRunId, error } of result.errors) {
          log.error({ err: error, flowRunId }, 'no se pudo avanzar un flujo');
        }
      })
      .catch((error: unknown) => {
        log.error({ err: error }, 'falló la pasada del motor de flujos');
      })
      .finally(() => {
        running = false;
      });
  }, ENGINE_INTERVAL_MS);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
