import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from './migrate.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

const EXPECTED_TABLES = [
  'agent_version_skills',
  'agent_versions',
  'agents',
  'audit_log',
  'engine_usage',
  'flow_run_events',
  'flow_run_feedback',
  'flow_run_steps',
  'flow_run_test_guides',
  'flow_runs',
  'flow_versions',
  'flows',
  'project_members',
  'project_repos',
  'project_slack_channels',
  'project_slack_users',
  'projects',
  'run_artifacts',
  'run_events',
  'run_skills',
  'runners',
  'runs',
  'secrets',
  'sessions',
  'settings',
  'skill_files',
  'skill_improvements',
  'skill_versions',
  'skills',
  'slack_events',
  'users',
];

describe('migraciones', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase({ migrate: false });
  });

  afterAll(async () => {
    await database.destroy();
  });

  async function publicTables(): Promise<string[]> {
    const { rows } = await database.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' ORDER BY table_name`,
    );
    return rows.map((row) => row.table_name);
  }

  it('la base temporal empieza vacía', async () => {
    expect(await publicTables()).toEqual([]);
  });

  it('crean todas las tablas en una base vacía', async () => {
    await runMigrations(database);

    expect(await publicTables()).toEqual(EXPECTED_TABLES);
  });

  it('volver a correrlas no cambia nada', async () => {
    await runMigrations(database);
    await runMigrations(database);

    expect(await publicTables()).toEqual(EXPECTED_TABLES);
  });

  it('dos arranques simultáneos no chocan', async () => {
    const fresh = await createTestDatabase({ migrate: false });
    try {
      await Promise.all([runMigrations(fresh), runMigrations(fresh)]);
      const { rows } = await fresh.pool.query(`SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public'`);
      expect(rows).toHaveLength(EXPECTED_TABLES.length);
    } finally {
      await fresh.destroy();
    }
  });
});
