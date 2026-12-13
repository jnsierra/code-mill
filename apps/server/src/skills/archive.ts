import { SKILL_LIMITS, skillFilePathProblem, compareText } from '@code-mill/core';
import { unzipSync, zipSync } from 'fflate';
import { HttpError } from '../http-error.js';

export interface SkillContent {
  skillMd: string;
  /** Adjuntos, sin SKILL.md. */
  files: { path: string; content: Buffer }[];
}

function invalid(message: string): HttpError {
  return new HttpError(400, 'invalid_request', message);
}

/** Entradas que los sistemas operativos agregan solas y no forman parte de la skill. */
function isNoise(name: string): boolean {
  return (
    name.startsWith('__MACOSX/') ||
    name.endsWith('/.DS_Store') ||
    name === '.DS_Store' ||
    name.endsWith('/Thumbs.db') ||
    name === 'Thumbs.db'
  );
}

/**
 * Lee una skill de un archivo zip. Acepta `SKILL.md` en la raíz o dentro de una única carpeta.
 *
 * Nada del zip se escribe a disco: las rutas se validan y se guardan como datos. Cualquier ruta
 * que intente salir de la carpeta (`..`, absoluta, con `\`) rechaza el archivo entero, y los
 * tamaños se comprueban con lo que el zip declara antes de descomprimir.
 */
export function readSkillArchive(data: Uint8Array): SkillContent {
  let declaredTotal = 0;
  let entryCount = 0;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(data, {
      filter: (file) => {
        if (file.name.endsWith('/') || isNoise(file.name)) return false;
        entryCount += 1;
        if (entryCount > SKILL_LIMITS.maxFiles + 1) {
          throw invalid(`El archivo trae más de ${SKILL_LIMITS.maxFiles} archivos`);
        }
        if (file.originalSize > SKILL_LIMITS.maxFileBytes) {
          throw invalid(`"${file.name}" pasa del tamaño máximo por archivo`);
        }
        declaredTotal += file.originalSize;
        if (declaredTotal > SKILL_LIMITS.maxTotalBytes) {
          throw invalid('El contenido descomprimido pasa del tamaño máximo de una skill');
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw invalid('El archivo no es un zip válido');
  }

  const names = Object.keys(entries);
  if (names.length === 0) throw invalid('El archivo zip está vacío');

  // Si todo cuelga de una sola carpeta, esa carpeta es la skill.
  const firstSegments = new Set(names.map((name) => name.split('/')[0] ?? ''));
  const [onlyFolder] = firstSegments;
  const prefix =
    firstSegments.size === 1 && onlyFolder !== undefined && names.every((n) => n.includes('/'))
      ? `${onlyFolder}/`
      : '';

  let skillMd: string | undefined;
  const files: SkillContent['files'] = [];
  for (const name of names.sort(compareText)) {
    const bytes = entries[name];
    if (bytes === undefined) continue;
    const path = name.slice(prefix.length);
    if (path === 'SKILL.md') {
      skillMd = Buffer.from(bytes).toString('utf8');
      continue;
    }
    const problem = skillFilePathProblem(path);
    if (problem !== null) throw invalid(`Ruta no admitida en el zip: "${name}" (${problem})`);
    files.push({ path, content: Buffer.from(bytes) });
  }
  if (skillMd === undefined) {
    throw invalid('El zip no trae SKILL.md en la raíz ni dentro de una única carpeta');
  }
  return { skillMd, files };
}

/** Empaqueta una skill como `<nombre>/SKILL.md` más sus adjuntos. */
export function writeSkillArchive(name: string, content: SkillContent): Buffer {
  const entries: Record<string, Uint8Array> = {
    [`${name}/SKILL.md`]: Buffer.from(content.skillMd, 'utf8'),
  };
  for (const file of content.files) entries[`${name}/${file.path}`] = file.content;
  return Buffer.from(zipSync(entries, { level: 6 }));
}
