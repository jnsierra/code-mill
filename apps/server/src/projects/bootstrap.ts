import {
  FLOW_ANALYST_AGENT_NAME,
  FLOW_TEST_GUIDE_AGENT_NAME,
  SKILL_IMPROVER_AGENT_NAME,
  createAgentRequestSchema,
  type User,
} from '@code-mill/core';
import { readSeedAgent, readSeedSkill, schema, type Db } from '@code-mill/db';
import { asc, eq } from 'drizzle-orm';
import { createAgent } from '../agents/service.js';
import { createSkillSaver } from '../skills/save.js';
import { inProject } from './scope.js';

const { agents, projects, skills } = schema;

/**
 * Agentes de sistema: los que el propio code-mill lanza por su nombre dentro de cada proyecto
 * (mejora de skills, informe y guía de pruebas de una corrida). Todo proyecto necesita los suyos.
 */
export const SYSTEM_AGENT_NAMES = [
  SKILL_IMPROVER_AGENT_NAME,
  FLOW_ANALYST_AGENT_NAME,
  FLOW_TEST_GUIDE_AGENT_NAME,
] as const;

export interface BootstrapOptions {
  /** Carpeta de datos iniciales (`seeds/`): de ahí salen los agentes de sistema y sus skills. */
  seedsDir: string;
  /** Quién lo pide: quien crea el proyecto, o `null` cuando lo hace el servidor al arrancar. */
  actor: Pick<User, 'id'> | null;
}

export interface BootstrapResult {
  /** Nombres de lo que se creó en esta pasada; lo que ya existía no se toca. */
  created: { agents: string[]; skills: string[] };
}

/**
 * Deja un proyecto usable: crea los agentes de sistema que le falten y las skills que necesitan,
 * a partir de `seeds/`. Es el único camino por el que un proyecto recibe sus agentes de sistema:
 * lo usan crear un proyecto y el arranque del servidor (`bootstrapProjects`).
 *
 * Es idempotente y nunca pisa nada: un agente de sistema que ya existe en el proyecto (aunque
 * esté inactivo o editado) se deja como está, sin versión nueva; y si el agente falta pero ya hay
 * en el proyecto una skill con el nombre que necesita, usa esa, tal cual. Lo que crea nace por
 * los caminos de siempre (`saveSkill`, `createAgent`), con su auditoría, y dentro del proyecto:
 * cada proyecto tiene su copia, nada se comparte entre dos.
 *
 * Todo ocurre en una transacción (o en un punto de guardado, si `db` ya es una): o el proyecto
 * queda completo o no cambia nada.
 */
export async function bootstrapProject(
  db: Pick<Db, 'transaction'>,
  projectId: string,
  options: BootstrapOptions,
): Promise<BootstrapResult> {
  const result: BootstrapResult = { created: { agents: [], skills: [] } };
  await db.transaction(async (tx) => {
    // El bloqueo evita que dos altas a la vez (dos arranques) creen lo mismo dos veces.
    const [project] = await tx
      .select({ id: projects.id })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for('update');
    if (!project) throw new Error(`bootstrapProject: el proyecto ${projectId} no existe`);
    const saveSkill = createSkillSaver(tx);

    for (const agentName of SYSTEM_AGENT_NAMES) {
      const [existing] = await tx
        .select({ id: agents.id })
        .from(agents)
        .where(inProject(agents, projectId, eq(agents.name, agentName)));
      if (existing) continue;

      const seed = await readSeedAgent(options.seedsDir, agentName);
      const assigned: { skillId: string; version: null }[] = [];
      for (const skillName of seed.skills) {
        const [found] = await tx
          .select({ id: skills.id })
          .from(skills)
          .where(inProject(skills, projectId, eq(skills.name, skillName)));
        if (found) {
          assigned.push({ skillId: found.id, version: null });
          continue;
        }
        const skillSeed = await readSeedSkill(options.seedsDir, skillName);
        const saved = await saveSkill(
          options.actor,
          () => ({ skillMd: skillSeed.skillMd, files: skillSeed.files }),
          {
            projectId,
            ifNameExists: 'reject',
            action: 'skill.create',
            details: { source: 'bootstrap' },
          },
        );
        assigned.push({ skillId: saved.skill.id, version: null });
        result.created.skills.push(skillName);
      }

      // Por el mismo esquema que la API: un seed no entra con menos reglas que un agente del panel.
      const { name, description, ...data } = createAgentRequestSchema.parse({
        name: seed.name,
        description: seed.description,
        engine: seed.engine,
        model: seed.model,
        rolePrompt: seed.rolePrompt,
        maxDurationSeconds: seed.maxDurationSeconds,
        maxTurns: seed.maxTurns,
        disallowedTools: seed.disallowedTools,
        skills: assigned,
      });
      await createAgent(tx, projectId, { name, description }, data, options.actor?.id ?? null, {
        source: 'bootstrap',
      });
      result.created.agents.push(agentName);
    }
  });
  return result;
}

export interface BootstrapLog {
  info(data: object, message: string): void;
  warn(data: object, message: string): void;
}

/**
 * Lo que corre el servidor al arrancar: `bootstrapProject` para cada proyecto activo. Es para los
 * proyectos que ya existían cuando crear uno todavía no lo hacía: la migración que repartió los
 * datos entre proyectos no crea agentes y ya no se puede editar. Como un agente no se borra, en
 * la práctica solo actúa la primera vez que arranca con esos proyectos. Uno inactivo no recibe
 * nada.
 *
 * El fallo de un proyecto (por ejemplo, un seed que ya no pasa la validación) queda en el log y
 * no impide arrancar ni atender a los demás.
 */
export async function bootstrapProjects(
  db: Db,
  seedsDir: string,
  log: BootstrapLog,
): Promise<{ project: string; created: BootstrapResult['created'] }[]> {
  const active = await db
    .select({ id: projects.id, name: projects.name })
    .from(projects)
    .where(eq(projects.active, true))
    .orderBy(asc(projects.name));
  const done: { project: string; created: BootstrapResult['created'] }[] = [];
  for (const project of active) {
    try {
      const { created } = await bootstrapProject(db, project.id, { seedsDir, actor: null });
      if (created.agents.length === 0) continue;
      done.push({ project: project.name, created });
      log.info(
        { project: project.name, created },
        'agentes de sistema creados en un proyecto que no los tenía',
      );
    } catch (error) {
      log.warn(
        { err: error, project: project.name },
        'no se pudieron crear los agentes de sistema de un proyecto',
      );
    }
  }
  return done;
}
