import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MIGRATIONS_FOLDER, runMigrations } from './migrate.js';
import { projectRepos, projects } from './schema/index.js';
import { seedDatabase } from './seed.js';
import { createTestDatabase, violatedConstraint, type TestDatabase } from './testing.js';

describe('repos de un proyecto: restricciones', () => {
  let database: TestDatabase;
  let a: string;
  let b: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    const rows = await database.db
      .insert(projects)
      .values([{ name: 'a' }, { name: 'b' }])
      .returning();
    a = rows.find((row) => row.name === 'a')?.id ?? '';
    b = rows.find((row) => row.name === 'b')?.id ?? '';
    await database.db
      .insert(projectRepos)
      .values({ projectId: a, name: 'principal', repoUrl: 'https://x/a.git', isDefault: true });
  });

  afterAll(async () => {
    await database.destroy();
  });

  const repo = (name: string, extra: Partial<typeof projectRepos.$inferInsert> = {}) => ({
    projectId: a,
    name,
    repoUrl: `https://x/${name}.git`,
    ...extra,
  });

  it('el nombre es único por proyecto y puede repetirse en otro', async () => {
    const { db } = database;
    await db.insert(projectRepos).values(repo('web'));
    expect(await violatedConstraint(db.insert(projectRepos).values(repo('web')))).toBe(
      'project_repos_project_name_unique',
    );
    await db.insert(projectRepos).values({ ...repo('web'), projectId: b });
  });

  it('un solo repo principal por proyecto', async () => {
    const { db } = database;
    expect(
      await violatedConstraint(db.insert(projectRepos).values(repo('otro', { isDefault: true }))),
    ).toBe('project_repos_one_default_per_project');
    // Otro proyecto tiene el suyo.
    await db
      .insert(projectRepos)
      .values({ ...repo('principal', { isDefault: true }), projectId: b });
  });

  it('el principal es de trabajo y está activo', async () => {
    const { db } = database;
    const principal = and(eq(projectRepos.projectId, a), projectRepos.isDefault);
    expect(
      await violatedConstraint(db.update(projectRepos).set({ active: false }).where(principal)),
    ).toBe('project_repos_default_is_active_work');
    expect(
      await violatedConstraint(db.update(projectRepos).set({ kind: 'reference' }).where(principal)),
    ).toBe('project_repos_default_is_active_work');
    // Uno que no es el principal sí puede ser de referencia y estar inactivo.
    const [docs] = await db
      .insert(projectRepos)
      .values(repo('docs', { kind: 'reference', active: false }))
      .returning();
    expect(docs).toMatchObject({ kind: 'reference', active: false, isDefault: false });
  });

  it('un repo no cambia de proyecto, y un proyecto con repos no se borra', async () => {
    const { db } = database;
    expect(
      await violatedConstraint(
        db
          .update(projectRepos)
          .set({ projectId: b })
          .where(and(eq(projectRepos.projectId, a), eq(projectRepos.name, 'web'))),
      ),
    ).toBe('project_repos_project_immutable');
    expect(await violatedConstraint(db.delete(projects).where(eq(projects.id, a)))).toBe(
      'project_repos_project_id_projects_id_fk',
    );
  });
});

/*
 * Traspaso de la migración 0020. Se parte de una base con el esquema anterior (0000 a 0019),
 * con el repo todavía en columnas de `projects`, y se aplica el resto.
 */
describe('migración repos_del_proyecto: cada proyecto conserva su repo como principal', () => {
  let legacyDir: string;
  let database: TestDatabase;

  beforeAll(async () => {
    legacyDir = await mkdtemp(join(tmpdir(), 'code-mill-migrations-'));
    await cp(MIGRATIONS_FOLDER, legacyDir, { recursive: true });
    const journalPath = join(legacyDir, 'meta/_journal.json');
    const journal = JSON.parse(await readFile(journalPath, 'utf8')) as {
      entries: { tag: string }[];
    };
    journal.entries = journal.entries.filter((entry) => entry.tag < '0020');
    await writeFile(journalPath, JSON.stringify(journal));
    database = await createTestDatabase({ migrate: false });
    await migrate(drizzle(database.pool), { migrationsFolder: legacyDir });
  });

  afterAll(async () => {
    await database.destroy();
    await rm(legacyDir, { recursive: true, force: true });
  });

  it('copia URL, branch base, barreras y cuenta de git, y quita las columnas del proyecto', async () => {
    await database.pool.query(
      `INSERT INTO projects (name, repo_url, default_branch, forbidden_branches, protected_paths,
         forbidden_commit_prefixes, git_account, active)
       VALUES ('con-todo', 'git@github.com:org/app.git', 'develop', '{release,produccion}',
         '{.github/,deploy}', '{"[skip ci]"}', 'banco', true),
              ('por-defecto', 'https://example.com/x.git', DEFAULT, DEFAULT, DEFAULT, DEFAULT, NULL, false)`,
    );

    await runMigrations(database);

    const rows = await database.db
      .select({ project: projects.name, repo: projectRepos })
      .from(projectRepos)
      .innerJoin(projects, eq(projects.id, projectRepos.projectId))
      .orderBy(projects.name);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      project: 'con-todo',
      repo: {
        name: 'principal',
        kind: 'work',
        repoUrl: 'git@github.com:org/app.git',
        defaultBranch: 'develop',
        forbiddenBranches: ['release', 'produccion'],
        protectedPaths: ['.github/', 'deploy'],
        forbiddenCommitPrefixes: ['[skip ci]'],
        gitAccount: 'banco',
        isDefault: true,
        active: true,
      },
    });
    // Un proyecto inactivo también conserva su repo, activo: lo inactivo es el proyecto.
    expect(rows[1]).toMatchObject({
      project: 'por-defecto',
      repo: {
        repoUrl: 'https://example.com/x.git',
        defaultBranch: 'main',
        forbiddenBranches: [],
        protectedPaths: ['.github/'],
        forbiddenCommitPrefixes: [],
        gitAccount: null,
        isDefault: true,
        active: true,
      },
    });

    const { rows: columns } = await database.pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'projects'`,
    );
    const names = columns.map((column) => column.column_name);
    for (const gone of [
      'repo_url',
      'default_branch',
      'forbidden_branches',
      'protected_paths',
      'forbidden_commit_prefixes',
      'git_account',
    ]) {
      expect(names, gone).not.toContain(gone);
    }
    expect(names).toEqual(expect.arrayContaining(['allowed_network_hosts', 'engine_profile']));
  });
});

describe('datos iniciales: un proyecto de seeds nace con su repo principal', () => {
  let database: TestDatabase;
  let seedsDir: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    seedsDir = await mkdtemp(join(tmpdir(), 'code-mill-seeds-'));
  });

  afterAll(async () => {
    await database.destroy();
    await rm(seedsDir, { recursive: true, force: true });
  });

  it('lo del repo va a project_repos; volver a cargar no lo duplica', async () => {
    await mkdir(join(seedsDir, 'projects'));
    await writeFile(
      join(seedsDir, 'projects', 'demo.json'),
      JSON.stringify({
        name: 'demo',
        repoUrl: 'https://example.com/demo.git',
        defaultBranch: 'master',
        forbiddenBranches: ['release'],
      }),
    );

    expect((await seedDatabase(database.db, seedsDir)).created.projects).toEqual(['demo']);
    expect((await seedDatabase(database.db, seedsDir)).created.projects).toEqual([]);

    const repos = await database.db.select().from(projectRepos);
    expect(repos).toHaveLength(1);
    expect(repos[0]).toMatchObject({
      name: 'principal',
      kind: 'work',
      repoUrl: 'https://example.com/demo.git',
      defaultBranch: 'master',
      forbiddenBranches: ['release'],
      // Lo que el seed no dice vale lo de la tabla.
      protectedPaths: ['.github/'],
      isDefault: true,
    });
  });
});
