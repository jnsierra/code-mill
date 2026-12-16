import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  FLOW_ANALYST_AGENT_NAME,
  SKILL_LIMITS,
  createAgentRequestSchema,
  createProjectRequestSchema,
  exampleFlowFeedbackReport,
  exampleTestGuide,
  testGuideSchema,
  flowFeedbackReportSchema,
  parseSkillMd,
  settingsSchema,
  skillFilePathProblem,
} from '@code-mill/core';
import { and, eq } from 'drizzle-orm';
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
  seedProjectFromArgs,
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

  it('en una base vacía crea el proyecto, las skills y los agentes', async () => {
    const result = await seedDatabaseIfEmpty(database.db, REPO_SEEDS);

    expect(result?.created).toEqual({
      projects: ['ejemplo'],
      skills: [
        'analizar-corrida',
        'analizar-sonar',
        'explorar-repo',
        'figma-desarrollo',
        'guiar-pruebas',
        'mejorar-skill',
        'preparar-java',
        'preparar-node',
        'traza-jira',
        'validar-desarrollo',
      ],
      agents: [
        'agente-question',
        'analista-de-corridas',
        'dev-directo',
        'guia-de-pruebas',
        'mejorador-de-skills',
        'padre-orquestador-api',
        'padre-orquestador-movil',
        'padre-orquestador-web',
        'revisor-codex',
      ],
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
      .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId))
      .where(eq(agentVersionSkills.agentVersionId, versions[0]?.id ?? ''));
    expect(assigned).toEqual([{ name: 'explorar-repo', pinned: null }]);

    const [skillVersion] = await db
      .select({ version: skillVersions.version, skillMd: skillVersions.skillMd })
      .from(skillVersions)
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(eq(skills.name, 'explorar-repo'));
    expect(skillVersion?.version).toBe(1);
    expect(skillVersion?.skillMd).toContain('name: explorar-repo');
  });

  it('el analista de corridas queda con su skill, y el informe de muestra cumple el esquema', async () => {
    const { db } = database;
    const [analyst] = await db
      .select({ engine: agentVersions.engine, disallowedTools: agentVersions.disallowedTools })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
      .where(eq(agents.name, FLOW_ANALYST_AGENT_NAME));
    expect(analyst).toEqual({ engine: 'claude', disallowedTools: ['WebFetch', 'WebSearch'] });

    const files = await db
      .select({ path: skillFiles.path, content: skillFiles.content })
      .from(skillFiles)
      .innerJoin(skillVersions, eq(skillVersions.id, skillFiles.skillVersionId))
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(eq(skills.name, 'analizar-corrida'));
    expect(files.map((file) => file.path)).toEqual(['informe-ejemplo.json']);
    // La muestra que lee el agente es la misma que valida el servidor.
    const sample: unknown = JSON.parse(files[0]?.content.toString() ?? '');
    expect(flowFeedbackReportSchema.parse(sample)).toEqual(exampleFlowFeedbackReport());
  });

  it('la guía de pruebas queda con su skill, y la guía de muestra cumple el esquema', async () => {
    const { db } = database;
    const [guide] = await db
      .select({ engine: agentVersions.engine, disallowedTools: agentVersions.disallowedTools })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
      .where(eq(agents.name, 'guia-de-pruebas'));
    expect(guide).toEqual({ engine: 'claude', disallowedTools: ['WebFetch', 'WebSearch'] });

    const files = await db
      .select({ path: skillFiles.path, content: skillFiles.content })
      .from(skillFiles)
      .innerJoin(skillVersions, eq(skillVersions.id, skillFiles.skillVersionId))
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(eq(skills.name, 'guiar-pruebas'));
    expect(files.map((file) => file.path)).toEqual(['guia-ejemplo.json']);
    // La muestra que lee el agente es la misma que valida el servidor.
    const sample: unknown = JSON.parse(files[0]?.content.toString() ?? '');
    expect(testGuideSchema.parse(sample)).toEqual(exampleTestGuide());
  });

  it('los agentes padre quedan con la skill que prepara Node y su script adjunto', async () => {
    const { db } = database;
    for (const name of ['padre-orquestador-web', 'padre-orquestador-movil']) {
      const assigned = await db
        .select({ skill: skills.name })
        .from(agents)
        .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
        .innerJoin(agentVersionSkills, eq(agentVersionSkills.agentVersionId, agentVersions.id))
        .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId))
        .where(and(eq(agents.name, name), eq(agentVersions.version, 1)));
      expect(assigned.map((row) => row.skill).sort()).toEqual(['analizar-sonar', 'preparar-node']);
    }

    const files = await db
      .select({ path: skillFiles.path, content: skillFiles.content })
      .from(skillFiles)
      .innerJoin(skillVersions, eq(skillVersions.id, skillFiles.skillVersionId))
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(eq(skills.name, 'preparar-node'));
    expect(files.map((file) => file.path)).toEqual(['scripts/instalar-node.sh']);
    expect(files[0]?.content.toString()).toMatch(/^#!\/bin\/sh\n/);
  });

  it('los agentes del flujo de desarrollo quedan con las skills de su entorno', async () => {
    const { db } = database;
    const skillsOf = async (name: string) => {
      const assigned = await db
        .select({ skill: skills.name })
        .from(agents)
        .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
        .innerJoin(agentVersionSkills, eq(agentVersionSkills.agentVersionId, agentVersions.id))
        .innerJoin(skills, eq(skills.id, agentVersionSkills.skillId))
        .where(and(eq(agents.name, name), eq(agentVersions.version, 1)));
      return assigned.map((row) => row.skill).sort();
    };
    expect(await skillsOf('padre-orquestador-api')).toEqual(['analizar-sonar', 'preparar-java']);
    expect(await skillsOf('dev-directo')).toEqual([
      'analizar-sonar',
      'preparar-java',
      'preparar-node',
    ]);
    expect(await skillsOf('revisor-codex')).toEqual([
      'analizar-sonar',
      'preparar-java',
      'preparar-node',
    ]);

    const [reviewer] = await db
      .select({ engine: agentVersions.engine })
      .from(agents)
      .innerJoin(agentVersions, eq(agentVersions.agentId, agents.id))
      .where(eq(agents.name, 'revisor-codex'));
    // Quien programa es Claude y quien revisa es Codex.
    expect(reviewer?.engine).toBe('codex');

    const files = await db
      .select({ path: skillFiles.path, content: skillFiles.content })
      .from(skillFiles)
      .innerJoin(skillVersions, eq(skillVersions.id, skillFiles.skillVersionId))
      .innerJoin(skills, eq(skills.id, skillVersions.skillId))
      .where(eq(skills.name, 'preparar-java'));
    expect(files.map((file) => file.path)).toEqual(['scripts/instalar-java.sh']);
    expect(files[0]?.content.toString()).toMatch(/^#!\/bin\/sh\n/);
  });

  it('el proyecto y los agentes quedan con los valores por defecto de lo que no traen', async () => {
    const { db } = database;
    const [project] = await db.select().from(projects).where(eq(projects.name, 'ejemplo'));
    expect(project).toMatchObject({
      gitAuthorName: 'code-mill',
      gitAuthorEmail: 'code-mill@localhost',
    });
    const versions = await db
      .select({ name: agents.name, disallowedTools: agentVersions.disallowedTools })
      .from(agentVersions)
      .innerJoin(agents, eq(agents.id, agentVersions.agentId));
    expect(versions).toHaveLength(9);
    // El analista de corridas y la guía de pruebas son los únicos que las declaran: no navegan
    // fuera del proyecto.
    const plain = versions.filter(
      (version) => version.name !== FLOW_ANALYST_AGENT_NAME && version.name !== 'guia-de-pruebas',
    );
    expect(plain.map((version) => version.disallowedTools)).toEqual(plain.map(() => []));
  });

  it('cada proyecto cumple las reglas de un proyecto creado desde el panel', async () => {
    const files = (await readdir(join(REPO_SEEDS, 'projects'))).filter((file) =>
      file.endsWith('.json'),
    );
    for (const file of files) {
      const seed: unknown = JSON.parse(await readFile(join(REPO_SEEDS, 'projects', file), 'utf8'));
      const result = createProjectRequestSchema.safeParse(seed);
      expect(result.error?.issues, file).toBeUndefined();
    }
  });

  it('repetir la carga no duplica nada', async () => {
    const again = await seedDatabase(database.db, REPO_SEEDS);

    expect(again.created).toEqual({ projects: [], skills: [], agents: [] });
    expect(await database.db.select().from(projects)).toHaveLength(1);
    expect(await database.db.select().from(agentVersions)).toHaveLength(9);
  });

  it('al arrancar no recrea lo que un administrador borró', async () => {
    await database.db.delete(agents);

    expect(await seedDatabaseIfEmpty(database.db, REPO_SEEDS)).toBeNull();
    expect(await database.db.select().from(agents)).toHaveLength(0);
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
    expect(settingsSchema.parse(values)).toEqual({
      max_concurrent_runs: 2,
      paused: false,
      slack_progress_seconds: 300,
    });
  });
});

/*
 * Los datos iniciales entran a la base sin pasar por la API. Estas pruebas les exigen lo mismo
 * que la API le exige al panel, para que después se puedan editar desde él.
 */
describe('los datos iniciales cumplen las reglas del panel', () => {
  const names = async (kind: 'skills' | 'agents') =>
    (await readdir(join(REPO_SEEDS, kind), { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

  it('cada skill tiene un SKILL.md válido y adjuntos dentro de los límites', async () => {
    for (const name of await names('skills')) {
      const dir = join(REPO_SEEDS, 'skills', name);
      const parsed = parseSkillMd(await readFile(join(dir, 'SKILL.md'), 'utf8'));
      expect(parsed, name).toMatchObject({ ok: true, name });

      const entries = await readdir(dir, { withFileTypes: true, recursive: true });
      const files = entries.filter((entry) => entry.isFile() && entry.name !== 'SKILL.md');
      expect(files.length, name).toBeLessThanOrEqual(SKILL_LIMITS.maxFiles);
      for (const file of files) {
        const full = join(file.parentPath, file.name);
        const path = relative(dir, full).split(sep).join('/');
        expect(skillFilePathProblem(path), `${name}/${path}`).toBeNull();
        expect((await readFile(full)).length).toBeLessThanOrEqual(SKILL_LIMITS.maxFileBytes);
      }
    }
  });

  it('cada agente cabe en los límites de un agente creado desde el panel', async () => {
    const skillNames = await names('skills');
    for (const name of await names('agents')) {
      const dir = join(REPO_SEEDS, 'agents', name);
      const seed = JSON.parse(await readFile(join(dir, 'agent.json'), 'utf8')) as {
        skills?: string[];
      };
      const rolePrompt = await readFile(join(dir, 'ROLE.md'), 'utf8');
      const result = createAgentRequestSchema.safeParse({ ...seed, rolePrompt, skills: [] });
      expect(result.error?.issues, name).toBeUndefined();
      for (const skill of seed.skills ?? []) expect(skillNames, name).toContain(skill);
    }
  });

  it('el padre que lanza una skill con la barra la tiene al comienzo del prompt de rol', async () => {
    // Claude Code solo expande `/skill` si es lo primero del prompt, y el prompt de una
    // ejecución empieza por el prompt de rol.
    for (const name of ['web', 'movil', 'api']) {
      const role = await readFile(
        join(REPO_SEEDS, `agents/padre-orquestador-${name}/ROLE.md`),
        'utf8',
      );
      expect(role.startsWith(`/${name}-orquestador MODO AUTÓNOMO`), name).toBe(true);
    }
  });
});

describe('carga de una carpeta de datos iniciales', () => {
  let database: TestDatabase;
  let dir: string;

  beforeAll(async () => {
    database = await createTestDatabase();
    dir = await mkdtemp(join(tmpdir(), 'code-mill-seeds-'));
    await mkdir(join(dir, 'projects'), { recursive: true });
    await writeFile(
      join(dir, 'projects/base.json'),
      '{"name":"base","repoUrl":"https://x/base.git"}',
    );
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

    await expect(seedDatabase(database.db, dir, { projectName: 'nuevo' })).rejects.toThrow(
      /no-existe/,
    );
    expect(await database.db.select().from(agents)).toHaveLength(0);
    expect(await database.db.select().from(projects)).toHaveLength(1);
  });

  it('con varios proyectos hay que decir a cuál entran las skills y los agentes', async () => {
    await database.db.insert(projects).values({ name: 'otro' });

    await expect(seedDatabase(database.db, dir)).rejects.toThrow(/SEED_PROJECT/);
    await expect(seedDatabase(database.db, dir, { projectName: 'no-hay' })).rejects.toThrow(
      /no existe/,
    );
  });

  it('las skills y los agentes entran al proyecto indicado, y no chocan con el mismo nombre de otro', async () => {
    await rm(join(dir, 'agents'), { recursive: true, force: true });
    const [otro] = await database.db.select().from(projects).where(eq(projects.name, 'otro'));
    if (!otro) throw new Error('falta el proyecto');
    await seedDatabase(database.db, dir, { projectName: 'otro' });
    const [skill] = await database.db.select().from(skills).where(eq(skills.projectId, otro.id));
    expect(skill?.name).toBe('con-archivos');
    // La skill ya existía en `base`: el mismo nombre en otro proyecto no es un conflicto.
    expect(await database.db.select().from(skills)).toHaveLength(2);
  });
});

describe('seedProjectFromArgs', () => {
  it('toma el proyecto de --project o de SEED_PROJECT, y gana el argumento', () => {
    expect(seedProjectFromArgs(['--project', 'uno'], {})).toBe('uno');
    expect(seedProjectFromArgs([], { SEED_PROJECT: ' dos ' })).toBe('dos');
    expect(seedProjectFromArgs(['--project', 'uno'], { SEED_PROJECT: 'dos' })).toBe('uno');
  });

  it('sin ninguno no decide nada: lo resuelve la carga', () => {
    expect(seedProjectFromArgs([], {})).toBeUndefined();
    expect(seedProjectFromArgs([], { SEED_PROJECT: '  ' })).toBeUndefined();
    expect(seedProjectFromArgs(['otra-cosa'], {})).toBeUndefined();
  });

  it('rechaza --project sin nombre, antes de tocar la base', () => {
    for (const args of [['--project'], ['--project', ''], ['--project', '--otro']]) {
      expect(() => seedProjectFromArgs(args, { SEED_PROJECT: 'dos' })).toThrow(/--project/);
    }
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
