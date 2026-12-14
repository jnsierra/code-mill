import type { Db } from '@code-mill/db';
import type { FastifyInstance } from 'fastify';
import { listEngineUsage } from '../engine-usage.js';

/**
 * Uso de las cuentas de IA (solo lectura). Los perfiles son del host de los runners, no de un
 * proyecto: solo un `superadmin` los ve. El dato sale de lo que informan los motores durante las
 * ejecuciones (`recordRateLimits`).
 */
export function registerEngineUsageRoutes(app: FastifyInstance, db: Db): void {
  app.get('/api/engine-usage', { config: { access: 'superadmin' } }, async () => ({
    accounts: await listEngineUsage(db),
  }));
}
