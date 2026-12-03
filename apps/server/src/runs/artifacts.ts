import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Nombre de un artefacto: un solo segmento, sin rutas. */
export const ARTIFACT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
export const MAX_ARTIFACT_BYTES = 50 * 1024 * 1024;

/**
 * Almacén de artefactos: archivos en una carpeta del plano de control. La clave que se guarda
 * en `run_artifacts.storage_key` la genera el servidor; el nombre que da el runner nunca forma
 * parte de una ruta en disco.
 */
export class ArtifactStore {
  constructor(private readonly rootDir: string) {}

  async save(runId: string, content: Buffer): Promise<string> {
    const key = `${runId}/${randomUUID()}`;
    await mkdir(join(this.rootDir, runId), { recursive: true });
    await writeFile(join(this.rootDir, key), content, { flag: 'wx' });
    return key;
  }

  pathOf(storageKey: string): string {
    if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(storageKey)) {
      throw new Error('clave de artefacto con forma inesperada');
    }
    return join(this.rootDir, storageKey);
  }

  async remove(storageKey: string): Promise<void> {
    await rm(this.pathOf(storageKey), { force: true });
  }
}
