import { readFile, readdir } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import {
  DEFAULT_PROJECT_REPO_NAME,
  DEFAULT_SETTINGS,
  engineSchema,
  compareText,
} from '@code-mill/core';
import { and, count, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from './client.js';
import {
  agentVersionSkills,
  agentVersions,
  agents,
  projectRepos,
  projects,
  settings,
  skillFiles,
  skillVersions,
  skills,
} from './schema/index.js';

/*
 * Datos iniciales. Se leen de una carpeta con esta forma:
 *
 *   projects/<nombre>.json
 *   skills/<nombre>/SKILL.md      (más los archivos adjuntos que haya)
 *   agents/<nombre>/agent.json
 *   agents/<nombre>/ROLE.md       (prompt de rol)
 */

const projectSeedSchema = z.strictObject({
  name: z.string().min(1),
  repoUrl: z.string().min(1),
  defaultBranch: z.string().min(1).default('main'),
  defaultEngine: engineSchema.default('claude'),
  allowedNetworkHosts: z.array(z.string().min(1)).default([]),
  // Si faltan, valen los valores por defecto de la tabla (`.github/` protegida).
  forbiddenBranches: z.array(z.string().min(1)).optional(),
  protectedPaths: z.array(z.string().min(1)).optional(),
  forbiddenCommitPrefixes: z.array(z.string().min(1)).optional(),
  // Si faltan, el autor de los commits es el de la tabla (`code-mill <code-mill@localhost>`).
  gitAuthorName: z.string().min(1).optional(),
  gitAuthorEmail: z.string().min(1).optional(),
});

const agentSeedSchema = z.strictObject({
  name: z.string().min(1),
  description: z.string().default(''),
  engine: engineSchema,
  model: z.string().min(1),
  maxDurationSeconds: z.number().int().min(1),
  maxTurns: z.number().int().min(1),
  /** Herramientas del motor bloqueadas. Si falta, ninguna. */
  disallowedTools: z.array(z.string().min(1)).default([]),
  /** Nombres de skills; se asignan sin fijar versión ("la última"). */
  skills: z.array(z.string().min(1)).default([]),
});

/** Una skill de la carpeta de datos iniciales, tal como está en disco. */
export interface SeedSkill {
  name: string;
  description: string;
  skillMd: string;
  /** Los adjuntos: todo lo que hay en su carpeta salvo `SKILL.md`. */
  files: { path: string; content: Buffer }[];
}

/** Un agente de la carpeta de datos iniciales: su `agent.json` y su prompt de rol. */
export type SeedAgent = z.output<typeof agentSeedSchema> & { rolePrompt: string };

/**
 * Lee `skills/<nombre>/` de la carpeta de datos iniciales. Es el único lector de ese formato: lo
 * usan la carga inicial y el alta de un proyecto (`bootstrapProject`, en el servidor).
 */
export async function readSeedSkill(seedsDir: string, name: string): Promise<SeedSkill> {
  const dir = join(seedsDir, 'skills', name);
  const skillMd = await readFile(join(dir, 'SKILL.md'), 'utf8');
  const meta = parseSkillFrontmatter(skillMd, name);
  const files: SeedSkill['files'] = [];
  for (const path of await listFilesRecursive(dir)) {
    if (path === 'SKILL.md') continue;
    files.push({ path, content: await readFile(join(dir, path)) });
  }
  return { name, description: meta.description, skillMd, files };
}

/** Lee `agents/<nombre>/` de la carpeta de datos iniciales. */
export async function readSeedAgent(seedsDir: string, name: string): Promise<SeedAgent> {
  const dir = join(seedsDir, 'agents', name);
  const seed = agentSeedSchema.parse(await readJson(join(dir, 'agent.json')));
  if (seed.name !== name) {
    throw new Error(`agents/${name}/agent.json: "name" debe ser "${name}"`);
  }
  return { ...seed, rolePrompt: await readFile(join(dir, 'ROLE.md'), 'utf8') };
}

export interface SeedOptions {
  /**
   * Proyecto al que entran las skills y los agentes. Sin valor: el único proyecto de los seeds o,
   * si no hay ninguno, el único de la base. Con más de uno, hay que decirlo.
   */
  projectName?: string;
}

export interface SeedResult {
  /** Nombres de lo que se creó en esta pasada; lo que ya existía no se toca. */
  created: { projects: string[]; skills: string[]; agents: string[] };
}

/**
 * Proyecto destino de `pnpm db:seed`, de sus argumentos (`--project <nombre>`) o de `SEED_PROJECT`;
 * gana el argumento. `undefined`: no se dijo, y decide `seedDatabase`. Lanza si `--project` viene
 * sin nombre: se comprueba antes de abrir la base.
 */
export function seedProjectFromArgs(
  args: readonly string[],
  env: { SEED_PROJECT?: string | undefined },
): string | undefined {
  const flag = args.indexOf('--project');
  if (flag !== -1) {
    const value = (args[flag + 1] ?? '').trim();
    if (value === '' || value.startsWith('--')) {
      throw new Error('Falta el nombre del proyecto después de --project.');
    }
    return value;
  }
  const fromEnv = env.SEED_PROJECT?.trim();
  return fromEnv === undefined || fromEnv === '' ? undefined : fromEnv;
}

/** Crea las filas de ajustes que falten, con sus valores por defecto. No pisa las existentes. */
export async function ensureDefaultSettings(db: Db): Promise<void> {
  const rows = Object.entries(DEFAULT_SETTINGS).map(([key, value]) => ({ key, value }));
  await db.insert(settings).values(rows).onConflictDoNothing();
}

/**
 * Carga los datos iniciales. Es idempotente por nombre: si ya existe un proyecto, skill o agente
 * con ese nombre, lo deja como está.
 */
export async function seedDatabase(
  db: Db,
  seedsDir: string,
  options: SeedOptions = {},
): Promise<SeedResult> {
  const result: SeedResult = { created: { projects: [], skills: [], agents: [] } };

  await db.transaction(async (tx) => {
    const seedProjectNames: string[] = [];
    for (const file of await listEntries(join(seedsDir, 'projects'), 'file')) {
      if (!file.endsWith('.json')) continue;
      const seed = projectSeedSchema.parse(await readJson(join(seedsDir, 'projects', file)));
      seedProjectNames.push(seed.name);
      // Lo que es del repo va a su fila: el proyecto nace con su repo principal.
      const {
        repoUrl,
        defaultBranch,
        forbiddenBranches,
        protectedPaths,
        forbiddenCommitPrefixes,
        ...project
      } = seed;
      const [inserted] = await tx
        .insert(projects)
        .values(project)
        .onConflictDoNothing({ target: projects.name })
        .returning({ id: projects.id });
      if (!inserted) continue;
      await tx.insert(projectRepos).values({
        projectId: inserted.id,
        name: DEFAULT_PROJECT_REPO_NAME,
        repoUrl,
        defaultBranch,
        // Si faltan, valen los valores por defecto de la tabla.
        ...(forbiddenBranches === undefined ? {} : { forbiddenBranches }),
        ...(protectedPaths === undefined ? {} : { protectedPaths }),
        ...(forbiddenCommitPrefixes === undefined ? {} : { forbiddenCommitPrefixes }),
        isDefault: true,
      });
      result.created.projects.push(seed.name);
    }

    const skillNames = await listEntries(join(seedsDir, 'skills'), 'directory');
    const agentNames = await listEntries(join(seedsDir, 'agents'), 'directory');
    if (skillNames.length === 0 && agentNames.length === 0) return;
    const projectId = await resolveSeedProject(tx, options.projectName, seedProjectNames);

    for (const name of skillNames) {
      const seed = await readSeedSkill(seedsDir, name);
      const [skill] = await tx
        .insert(skills)
        .values({ projectId, name, description: seed.description })
        .onConflictDoNothing({ target: [skills.projectId, skills.name] })
        .returning({ id: skills.id });
      if (!skill) continue;

      const [version] = await tx
        .insert(skillVersions)
        .values({ skillId: skill.id, version: 1, skillMd: seed.skillMd })
        .returning({ id: skillVersions.id });
      if (!version) throw new Error(`No se pudo crear la versión de la skill ${name}`);

      for (const { path, content } of seed.files) {
        await tx
          .insert(skillFiles)
          .values({ skillVersionId: version.id, path, content, sizeBytes: content.length });
      }
      result.created.skills.push(name);
    }

    for (const name of agentNames) {
      const seed = await readSeedAgent(seedsDir, name);

      const [agent] = await tx
        .insert(agents)
        .values({ projectId, name, description: seed.description })
        .onConflictDoNothing({ target: [agents.projectId, agents.name] })
        .returning({ id: agents.id });
      if (!agent) continue;

      const [version] = await tx
        .insert(agentVersions)
        .values({
          agentId: agent.id,
          version: 1,
          engine: seed.engine,
          model: seed.model,
          rolePrompt: seed.rolePrompt,
          maxDurationSeconds: seed.maxDurationSeconds,
          maxTurns: seed.maxTurns,
          disallowedTools: seed.disallowedTools,
        })
        .returning({ id: agentVersions.id });
      if (!version) throw new Error(`No se pudo crear la versión del agente ${name}`);

      for (const skillName of seed.skills) {
        const [skill] = await tx
          .select({ id: skills.id })
          .from(skills)
          .where(and(eq(skills.projectId, projectId), eq(skills.name, skillName)));
        if (!skill) {
          throw new Error(`agents/${name}/agent.json: la skill "${skillName}" no existe`);
        }
        await tx
          .insert(agentVersionSkills)
          .values({ agentVersionId: version.id, skillId: skill.id });
      }
      result.created.agents.push(name);
    }
  });

  return result;
}

/**
 * Carga los datos iniciales solo si no hay ningún proyecto, skill ni agente. Es lo que corre al
 * arrancar `app`: llena una base nueva y no resucita lo que un administrador borró.
 */
export async function seedDatabaseIfEmpty(
  db: Db,
  seedsDir: string,
  options: SeedOptions = {},
): Promise<SeedResult | null> {
  for (const table of [projects, skills, agents]) {
    const [row] = await db.select({ total: count() }).from(table);
    if ((row?.total ?? 0) > 0) return null;
  }
  return seedDatabase(db, seedsDir, options);
}

/** Proyecto destino de las skills y los agentes de los seeds. */
async function resolveSeedProject(
  tx: Pick<Db, 'select'>,
  requested: string | undefined,
  fromSeeds: string[],
): Promise<string> {
  let name = requested;
  if (name === undefined && fromSeeds.length === 1) name = fromSeeds[0];
  const rows =
    name === undefined
      ? await tx.select({ id: projects.id }).from(projects).limit(2)
      : await tx.select({ id: projects.id }).from(projects).where(eq(projects.name, name));
  const [project] = rows;
  if (rows.length !== 1 || project === undefined) {
    throw new Error(
      name === undefined
        ? 'Los seeds de skills y agentes necesitan saber a qué proyecto entran: indica el nombre (SEED_PROJECT).'
        : `El proyecto "${name}" de los seeds no existe.`,
    );
  }
  return project.id;
}

/** Lee `name` y `description` del frontmatter de un SKILL.md. */
export function parseSkillFrontmatter(
  skillMd: string,
  expectedName: string,
): { name: string; description: string } {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillMd)?.[1];
  if (frontmatter === undefined) {
    throw new Error(`skills/${expectedName}/SKILL.md: falta el frontmatter`);
  }
  const field = (key: string): string | undefined =>
    new RegExp(`^${key}:[ \\t]*(.+)$`, 'm').exec(frontmatter)?.[1]?.trim();

  const name = field('name');
  const description = field('description');
  if (name !== expectedName) {
    throw new Error(`skills/${expectedName}/SKILL.md: "name" debe ser "${expectedName}"`);
  }
  if (description === undefined) {
    throw new Error(`skills/${expectedName}/SKILL.md: falta "description"`);
  }
  return { name, description };
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8')) as unknown;
}

/** Entradas de una carpeta, en orden alfabético. Una carpeta que no existe cuenta como vacía. */
async function listEntries(dir: string, kind: 'file' | 'directory'): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => !entry.name.startsWith('.'))
      .filter((entry) => (kind === 'file' ? entry.isFile() : entry.isDirectory()))
      .map((entry) => entry.name)
      .sort(compareText);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

/** Archivos de una carpeta y sus subcarpetas, como rutas relativas con `/`. */
async function listFilesRecursive(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort(compareText);
}
