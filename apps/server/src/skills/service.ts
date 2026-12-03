import { createHash } from 'node:crypto';
import {
  SKILL_LIMITS,
  parseSkillMd,
  skillFilePathProblem,
  type SkillFileInput,
  type SkillVersionContent,
} from '@code-mill/core';
import { schema, type Db } from '@code-mill/db';
import { asc, desc, eq } from 'drizzle-orm';
import { HttpError } from '../http-error.js';
import type { SkillContent } from './archive.js';

const { skillFiles, skillVersions } = schema;

/** La conexión o una transacción. */
export type DbOrTx = Pick<Db, 'select' | 'insert' | 'update' | 'delete' | 'execute'>;

function invalid(message: string): HttpError {
  return new HttpError(400, 'invalid_request', message);
}

/** Comprueba frontmatter, rutas y tamaños. Devuelve el nombre y la descripción del frontmatter. */
export function validateSkillContent(content: SkillContent): { name: string; description: string } {
  const parsed = parseSkillMd(content.skillMd);
  if (!parsed.ok) throw invalid(parsed.error);

  if (content.files.length > SKILL_LIMITS.maxFiles) {
    throw invalid(`Una skill admite como máximo ${SKILL_LIMITS.maxFiles} archivos adjuntos`);
  }
  const seen = new Set<string>();
  let total = Buffer.byteLength(content.skillMd, 'utf8');
  for (const file of content.files) {
    const problem = skillFilePathProblem(file.path);
    if (problem !== null) throw invalid(`Ruta no admitida: "${file.path}" (${problem})`);
    // Dos rutas que solo difieren en mayúsculas chocarían en un disco que no las distingue.
    const key = file.path.toLowerCase();
    if (seen.has(key)) throw invalid(`La ruta "${file.path}" está repetida`);
    seen.add(key);
    if (file.content.length > SKILL_LIMITS.maxFileBytes) {
      throw invalid(`"${file.path}" pasa del tamaño máximo por archivo`);
    }
    total += file.content.length;
  }
  if (total > SKILL_LIMITS.maxTotalBytes) throw invalid('La skill pasa del tamaño máximo');
  return { name: parsed.name, description: parsed.description };
}

export async function latestVersion(db: DbOrTx, skillId: string) {
  const [row] = await db
    .select()
    .from(skillVersions)
    .where(eq(skillVersions.skillId, skillId))
    .orderBy(desc(skillVersions.version))
    .limit(1);
  return row;
}

export async function loadContent(
  db: DbOrTx,
  versionId: string,
  skillMd: string,
): Promise<SkillContent> {
  const files = await db
    .select({ path: skillFiles.path, content: skillFiles.content })
    .from(skillFiles)
    .where(eq(skillFiles.skillVersionId, versionId))
    .orderBy(asc(skillFiles.path));
  return { skillMd, files };
}

/** Convierte los archivos de una petición en contenido; los que no traen bytes se copian de `base`. */
export function resolveFiles(
  inputs: SkillFileInput[],
  base: SkillContent | null,
): SkillContent['files'] {
  const previous = new Map(base?.files.map((file) => [file.path, file.content]));
  return inputs.map((input) => {
    if (input.contentBase64 !== undefined) {
      return { path: input.path, content: Buffer.from(input.contentBase64, 'base64') };
    }
    const kept = previous.get(input.path);
    if (kept === undefined) {
      throw invalid(`"${input.path}" no trae contenido y no existe en la versión vigente`);
    }
    return { path: input.path, content: kept };
  });
}

export function sameContent(a: SkillContent, b: SkillContent): boolean {
  if (a.skillMd !== b.skillMd || a.files.length !== b.files.length) return false;
  const other = new Map(b.files.map((file) => [file.path, file.content]));
  return a.files.every((file) => other.get(file.path)?.equals(file.content) === true);
}

/** Inserta una versión con sus archivos. El número lo decide quien llama, con la skill bloqueada. */
export async function insertVersion(
  tx: DbOrTx,
  skillId: string,
  version: number,
  content: SkillContent,
  userId: string | null,
): Promise<string> {
  const [row] = await tx
    .insert(skillVersions)
    .values({ skillId, version, skillMd: content.skillMd, createdByUserId: userId })
    .returning({ id: skillVersions.id });
  if (!row) throw new Error('no se pudo crear la versión de la skill');
  if (content.files.length > 0) {
    await tx.insert(skillFiles).values(
      content.files.map((file) => ({
        skillVersionId: row.id,
        path: file.path,
        content: file.content,
        sizeBytes: file.content.length,
      })),
    );
  }
  return row.id;
}

const MAX_TEXT_BYTES = 256 * 1024;

function asText(content: Buffer): string | null {
  if (content.length > MAX_TEXT_BYTES || content.includes(0)) return null;
  const text = content.toString('utf8');
  // Si al volver a codificar no salen los mismos bytes, no era UTF-8: se trata como binario.
  return Buffer.from(text, 'utf8').equals(content) ? text : null;
}

export function describeVersion(
  row: { id: string; version: number; createdAt: Date },
  content: SkillContent,
): SkillVersionContent {
  return {
    id: row.id,
    version: row.version,
    createdAt: row.createdAt,
    skillMd: content.skillMd,
    files: content.files.map((file) => ({
      path: file.path,
      sizeBytes: file.content.length,
      sha256: createHash('sha256').update(file.content).digest('hex'),
      text: asText(file.content),
    })),
  };
}
