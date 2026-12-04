import { lstat, readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';

export const MAX_ARTIFACTS = 20;
export const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;

export interface CollectedArtifact {
  /** Nombre de un solo segmento, con las carpetas aplanadas: `informes__resumen.md`. */
  name: string;
  content: Buffer;
}

export interface ArtifactCollection {
  artifacts: CollectedArtifact[];
  /** Lo que se dejó fuera y por qué. */
  skipped: { reason: string; tooLarge?: { name: string; sizeBytes: number } }[];
}

/** Convierte una ruta relativa en un nombre que el plano de control acepta. */
export function artifactName(relativePath: string): string {
  const flat = relativePath
    .split('/')
    .join('__')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/^[^A-Za-z0-9]+/, '');
  return (flat === '' ? 'artefacto' : flat).slice(0, 120);
}

/**
 * Lee los archivos de una carpeta traída del sandbox. Solo archivos normales: un enlace
 * simbólico creado por el agente podría apuntar a cualquier archivo del host.
 */
export async function collectArtifacts(dir: string): Promise<ArtifactCollection> {
  const result: ArtifactCollection = { artifacts: [], skipped: [] };
  const names = new Set<string>();

  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = join(current, entry.name);
      const shown = relative(dir, path);
      if (entry.isDirectory()) {
        await walk(path);
        continue;
      }
      const info = await lstat(path);
      if (!info.isFile()) {
        result.skipped.push({ reason: `${shown}: no es un archivo normal` });
      } else if (info.size > MAX_ARTIFACT_BYTES) {
        result.skipped.push({
          reason: `${shown}: pesa más de ${MAX_ARTIFACT_BYTES / 1024 / 1024} MiB`,
          tooLarge: { name: artifactName(shown), sizeBytes: info.size },
        });
      } else if (result.artifacts.length >= MAX_ARTIFACTS) {
        result.skipped.push({ reason: `${shown}: ya hay ${MAX_ARTIFACTS} artefactos` });
      } else {
        let name = artifactName(shown);
        for (let copy = 2; names.has(name); copy += 1) name = `${copy}-${artifactName(shown)}`;
        names.add(name);
        result.artifacts.push({ name, content: await readFile(path) });
      }
    }
  };
  await walk(dir);
  return result;
}
