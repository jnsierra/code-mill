import { compareText } from '@code-mill/core';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, readlink, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';

/**
 * Huella de lo nativo: un hash del contenido de los archivos que nombra la receta (archivos o
 * carpetas enteras, relativas al repo), sin lo excluido. Si coincide con la de la app instalada,
 * basta con cargar el JavaScript; si no, hay que recompilar.
 *
 * Entra la ruta de cada archivo y su contenido; un enlace simbólico entra por su destino escrito,
 * sin seguirlo, y una ruta que no existe entra como ausente.
 */
export async function nativeFingerprint(
  repoDir: string,
  paths: readonly string[],
  exclude: readonly string[] = [],
): Promise<string> {
  const entries = await nativeEntries(repoDir, paths, exclude);
  return createHash('sha256')
    .update([...entries.values()].join('\n'))
    .digest('hex');
}

/**
 * Lo que entra en la huella, por ruta relativa al repo y en el orden en que se recorre. Una ruta
 * de la receta que no existe entra como ausente.
 */
async function nativeEntries(
  repoDir: string,
  paths: readonly string[],
  exclude: readonly string[],
): Promise<Map<string, string>> {
  const entries = new Map<string, string>();
  const excluded = (path: string) =>
    exclude.some((item) => path === item || path.startsWith(`${item}/`));

  const walk = async (relative: string): Promise<void> => {
    if (excluded(relative)) return;
    const absolute = join(repoDir, relative);
    const info = await lstat(absolute).catch(() => null);
    if (info === null) {
      entries.set(relative, `ausente ${relative}`);
    } else if (info.isSymbolicLink()) {
      entries.set(relative, `enlace ${relative} ${await readlink(absolute)}`);
    } else if (info.isDirectory()) {
      const names = (await readdir(absolute)).sort(compareText);
      for (const name of names) await walk(`${relative}/${name}`);
    } else if (info.isFile()) {
      const hash = createHash('sha256')
        .update(await readFile(absolute))
        .digest('hex');
      entries.set(relative, `archivo ${relative} ${hash}`);
    }
  };
  for (const path of [...new Set(paths)].sort(compareText)) await walk(path);
  return entries;
}

/**
 * Los archivos de la huella que cambian entre dos copias del repo (el branch base y el del
 * requerimiento): agregados, quitados o con otro contenido. Vacía si lo nativo es igual. Una
 * carpeta de la receta que falta en una sola de las dos cuenta como cambiada.
 */
export async function nativeChanges(
  baseDir: string,
  branchDir: string,
  paths: readonly string[],
  exclude: readonly string[] = [],
): Promise<string[]> {
  const base = await nativeEntries(baseDir, paths, exclude);
  const branch = await nativeEntries(branchDir, paths, exclude);
  const changed = new Set<string>();
  for (const [path, entry] of base) if (branch.get(path) !== entry) changed.add(path);
  for (const path of branch.keys()) if (!base.has(path)) changed.add(path);
  return [...changed].sort(compareText);
}

const storeSchema = z.record(z.string(), z.string());

/**
 * Qué huella tiene la app que el runner instaló por última vez en cada simulador. Vive en un
 * archivo del host. Sin dato (primera vez, o el archivo se borró), la app instalada se da por
 * desconocida y se recompila.
 */
export class FingerprintStore {
  constructor(private readonly path: string) {}

  static key(project: string, device: string, appId: string): string {
    return `${project}|${device}|${appId}`;
  }

  async get(key: string): Promise<string | null> {
    const all = await this.read();
    return Object.hasOwn(all, key) ? (all[key] ?? null) : null;
  }

  async set(key: string, value: string | null): Promise<void> {
    const all = Object.fromEntries(
      Object.entries(await this.read()).filter(([name]) => name !== key),
    );
    if (value !== null) all[key] = value;
    await mkdir(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.tmp`;
    await writeFile(temporary, `${JSON.stringify(all, null, 2)}\n`);
    await rename(temporary, this.path);
  }

  private async read(): Promise<Record<string, string>> {
    const text = await readFile(this.path, 'utf8').catch(() => null);
    if (text === null) return {};
    try {
      const parsed = storeSchema.safeParse(JSON.parse(text));
      return parsed.success ? parsed.data : {};
    } catch {
      return {};
    }
  }
}
