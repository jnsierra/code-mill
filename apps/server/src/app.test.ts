import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { healthResponseSchema } from '@code-mill/core';
import { createTestDatabase, type TestDatabase } from '@code-mill/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type AppOptions } from './app.js';

const up = () => Promise.resolve();
const down = () => Promise.reject(new Error('connect ECONNREFUSED'));

let database: TestDatabase;
const build = (options: Omit<AppOptions, 'db' | 'secretsKey' | 'artifactsDir'>) =>
  buildApp({
    ...options,
    db: database.db,
    secretsKey: Buffer.alloc(32),
    artifactsDir: '/nonexistent',
  });

beforeAll(async () => {
  database = await createTestDatabase();
});

afterAll(async () => {
  await database.destroy();
});

describe('GET /health', () => {
  it('responde 200 cuando la base contesta', async () => {
    const app = await build({ pingDatabase: up });
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(healthResponseSchema.parse(response.json())).toEqual({ status: 'ok', db: 'up' });
  });

  it('responde 503 cuando la base no contesta', async () => {
    const app = await build({ pingDatabase: down });
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(503);
    expect(healthResponseSchema.parse(response.json())).toEqual({ status: 'error', db: 'down' });
  });
});

describe('panel estático', () => {
  let webDist: string;

  beforeAll(async () => {
    webDist = await mkdtemp(join(tmpdir(), 'code-mill-web-'));
    await writeFile(join(webDist, 'index.html'), '<!doctype html><title>panel</title>');
  });

  afterAll(async () => {
    await rm(webDist, { recursive: true, force: true });
  });

  it('sirve index.html en la raíz y en rutas del panel', async () => {
    const app = await build({ pingDatabase: up, webDist });

    for (const url of ['/', '/agentes/nuevo']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('<title>panel</title>');
    }
  });

  it('no disfraza de panel las rutas de API desconocidas', async () => {
    const app = await build({ pingDatabase: up, webDist });
    const response = await app.inject({ method: 'GET', url: '/api/no-existe' });

    expect(response.statusCode).toBe(404);
    expect(response.headers['content-type']).toContain('application/json');
  });

  it('sin build del panel, la raíz responde 404', async () => {
    const app = await build({ pingDatabase: up });
    const response = await app.inject({ method: 'GET', url: '/' });

    expect(response.statusCode).toBe(404);
  });
});
