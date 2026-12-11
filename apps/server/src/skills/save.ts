import type { Skill, SkillSaveResponse, User } from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { eq } from 'drizzle-orm';
import { recordAudit } from '../audit.js';
import { HttpError } from '../http-error.js';
import { inProject } from '../projects/scope.js';
import { isUniqueViolation } from '../pg-errors.js';
import type { SkillContent } from './archive.js';
import {
  insertVersion,
  latestVersion,
  loadContent,
  sameContent,
  validateSkillContent,
} from './service.js';

const { skills } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface SaveOptions {
  /** Proyecto en el que vive la skill: ahí se busca (por id o por nombre) y ahí se crea. */
  projectId: string;
  /** Skill que se está editando. Sin ella, se busca por el nombre del frontmatter. */
  skillId?: string;
  /** Qué hacer si no se da `skillId` y ya existe una con ese nombre. */
  ifNameExists: 'reject' | 'add-version';
  action: 'skill.create' | 'skill.update' | 'skill.import' | 'skill.restore';
  details?: Record<string, unknown>;
  /** Corre dentro de la misma transacción que crea la versión. */
  onSaved?: (tx: Tx, result: SkillSaveResponse) => Promise<void>;
}

/** Quién guarda: una persona, o `null` cuando lo hace el sistema (el alta de un proyecto al arrancar). */
export type SkillActor = Pick<User, 'id'> | null;

/**
 * Único camino por el que nace una versión: crear, editar, importar, restaurar, aplicar mejoras
 * y el alta de un proyecto. Acepta la conexión o una transacción abierta (abre un punto de
 * guardado), para que quien llama pueda guardar varias cosas como una sola operación.
 */
export function createSkillSaver(db: Pick<Db, 'transaction'>) {
  return async function saveSkill(
    actor: SkillActor,
    build: (current: SkillContent | null) => SkillContent,
    options: SaveOptions,
  ): Promise<SkillSaveResponse> {
    try {
      return await db.transaction(async (tx) => {
        let skill: Skill | undefined;
        const { projectId } = options;

        if (options.skillId !== undefined) {
          [skill] = await tx
            .select()
            .from(skills)
            .where(inProject(skills, projectId, eq(skills.id, options.skillId)))
            .for('update');
          if (!skill) throw new HttpError(404, 'not_found', 'La skill no existe');
        }
        // Para resolver por nombre hace falta leer el frontmatter antes de saber si hay versión previa.
        if (skill === undefined) {
          const { name } = validateSkillContent(build(null));
          [skill] = await tx
            .select()
            .from(skills)
            .where(inProject(skills, projectId, eq(skills.name, name)))
            .for('update');
          if (skill && options.ifNameExists === 'reject') {
            throw new HttpError(409, 'conflict', `Ya existe una skill llamada "${name}"`);
          }
        }

        const previousRow = skill ? await latestVersion(tx, skill.id) : undefined;
        const previous = previousRow
          ? await loadContent(tx, previousRow.id, previousRow.skillMd)
          : null;
        const content = build(previous);
        const meta = validateSkillContent(content);

        if (skill && meta.name !== skill.name) {
          throw new HttpError(
            400,
            'invalid_request',
            `El "name" del frontmatter debe seguir siendo "${skill.name}": una skill no se renombra`,
          );
        }
        if (previous && sameContent(previous, content)) {
          throw new HttpError(409, 'conflict', 'No hay cambios respecto a la versión vigente');
        }

        const created = skill === undefined;
        if (skill === undefined) {
          [skill] = await tx
            .insert(skills)
            .values({ projectId, name: meta.name, description: meta.description })
            .returning();
          if (!skill) throw new Error('no se pudo crear la skill');
        } else {
          [skill] = await tx
            .update(skills)
            .set({ description: meta.description })
            .where(eq(skills.id, skill.id))
            .returning();
          if (!skill) throw new Error('no se pudo actualizar la skill');
        }

        const version = (previousRow?.version ?? 0) + 1;
        await insertVersion(tx, skill.id, version, content, actor?.id ?? null);
        await recordAudit(tx, {
          actorUserId: actor?.id ?? null,
          projectId,
          action: options.action,
          entityType: 'skill',
          entityId: skill.id,
          details: {
            name: skill.name,
            version,
            files: content.files.map((file) => file.path),
            ...options.details,
          },
        });
        const result = { skill, version, created };
        await options.onSaved?.(tx, result);
        return result;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new HttpError(409, 'conflict', 'Otra persona guardó esta skill a la vez; recarga');
      }
      throw error;
    }
  };
}
