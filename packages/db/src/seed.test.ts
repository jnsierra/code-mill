import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settingsSchema } from '@code-mill/core';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentVersionSkills,
  agentVersions,
  agents,
  projects,
  settings,
  skillFiles,
  skillVersions,
  skills,
} from './schema/index.js';
import {
  ensureDefaultSettings,
  parseSkillFrontmatter,
  seedDatabase,
  seedDatabaseIfEmpty,
} from './seed.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

const REPO_SEEDS = fileURLToPath(new URL('../../../seeds', import.meta.url));

describe('datos iniciales del repo', () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createTestDatabase();
  });

  afterAll(async () => {
    await database.destroy();
  });

  it('en una base vacía crea el proyecto, la skill y el agente', async () => {
    const result = await seedDatabaseIfEmpty(database.db, REPO_SEEDS);

    expect(result?.created).toEqual({
      projects: ['ejemplo'],
      skills: ['explorar-repo'],
      agents: ['agente-question'],
    });
  });

  it('el agente queda con su versión 1 y la skill asignada como "la última"', async () => {
    const { db } = database;
    const [agent] = await db.select().from(agents).where(eq(agents.name, 'agente-question'));
    if (!agent) throw new Error('falta el agente');
    const versions = await db
      .select()
      .from(agentVersions)
      .where(eq(agentVersions.agentId, agent.id));
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({ version: 1, engine: 'claude' });
    expect(versions[0]?.rolePrompt).toContain('agente-question');

    const assigned = await db
      .select({ name: skills.name, pinned: agentVersionSkills.skillVersionId })
      .from(agentVersionSkills)
      .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId));
    expect(assigned).toEqual([{ name: 'explorar-repo', pinned: null }]);

    const [skillVersion] = await db.select().from(skillVersions);
    expect(skillVersion?.version).toBe(1);
    expect(skillVersion?.skillMd).toContain('name: explorar-repo');
  });

  it('repetir la carga no duplica nada', async () => {
    const again = await seedDatabase(database.db, REPO_SEEDS);

    expect(again.created).toEqual({ projects: [], skills: [], agents: [] });
    expect(await database.db.select().from(projects)).toHaveLength(1);
    expect(await database.db.select().from(agentVersions)).toHaveLength(1);
  });

  it('al arrancar no recrea lo que un administrador borró', async () => {
    await database.db.delete(projects);

    expect(await seedDatabaseIfEmpty(database.db, REPO_SEEDS)).toBeNull();
    expect(await database.db.select().from(projects)).toHaveLength(0);
  });

  it('los ajustes por defecto se crean una vez y no pisan cambios', async () => {
    await ensureDefaultSettings(database.db);
    await database.db
      .update(settings)
      .set({ value: 2 })
      .where(eq(settings.key, 'max_concurrent_runs'));
    await ensureDefaultSettings(database.db);

    const rows = await database.db.select().from(settings);
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    expect(settingsSchema.parse(values)).toEqual({ max_concurrent_runs: 2, paused: false });
  });
});

describe('carga de una carpeta de datos iniciales', () => {
  let database: TestDatabase;
  let dir: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'code-mill-seeds-'));
    await mkdir(join(dir, 'skills/con-archivos/scripts'), { recursive: true });
    await writeFile(
      join(dir, 'skills/con-archivos/SKILL.md'),
      '---\nname: con-archivos\ndescription: Skill con adjuntos\n---\n\nCuerpo.\n',
    );
    await writeFile(join(dir, 'skills/con-archivos/scripts/correr.sh'), '#!/bin/sh\necho hola\n');
  });

  afterAll(async () => {
    await database.destroy();
    await rm(dir, { recursive: true, force: true });
  });

  it('guarda los archivos adjuntos con su ruta relativa y sin SKILL.md', async () => {
    await seedDatabase(database.db, dir);

    const files = await database.db.select().from(skillFiles);
    expect(files.map((file) => file.path)).toEqual(['scripts/correr.sh']);
    expect(files[0]?.content.toString()).toBe('#!/bin/sh\necho hola\n');
    const [skill] = await database.db.select().from(skills);
    expect(skill?.description).toBe('Skill con adjuntos');
  });

  it('si un agente pide una skill que no existe, no se guarda nada de esa carga', async () => {
    await mkdir(join(dir, 'agents/roto'), { recursive: true });
    await mkdir(join(dir, 'projects'), { recursive: true });
    await writeFile(
      join(dir, 'projects/nuevo.json'),
      '{"name":"nuevo","repoUrl":"https://x/y.git"}',
    );
    await writeFile(join(dir, 'agents/roto/ROLE.md'), 'rol');
    await writeFile(
      join(dir, 'agents/roto/agent.json'),
      JSON.stringify({
        name: 'roto',
        engine: 'codex',
        model: 'm',
        maxDurationSeconds: 60,
        maxTurns: 5,
        skills: ['no-existe'],
      }),
    );

    await expect(seedDatabase(database.db, dir)).rejects.toThrow(/no-existe/);
    expect(await database.db.select().from(agents)).toHaveLength(0);
    expect(await database.db.select().from(projects)).toHaveLength(0);
  });
});

describe('parseSkillFrontmatter', () => {
  it('lee nombre y descripción', () => {
    expect(parseSkillFrontmatter('---\nname: a\ndescription: Hace algo\n---\ncuerpo', 'a')).toEqual(
      {
        name: 'a',
        description: 'Hace algo',
      },
    );
  });

  it('exige frontmatter, descripción y que el nombre coincida con la carpeta', () => {
    expect(() => parseSkillFrontmatter('# sin frontmatter', 'a')).toThrow(/frontmatter/);
    expect(() => parseSkillFrontmatter('---\nname: a\n---\n', 'a')).toThrow(/description/);
    expect(() => parseSkillFrontmatter('---\nname: b\ndescription: x\n---\n', 'a')).toThrow(/name/);
  });
});
