import { lstat, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { BUNDLE_MAIN_FILE, BUNDLE_MANIFEST_FILE } from '@code-mill/core';
import { z } from 'zod';
import { MAX_ARTIFACT_BYTES } from './artifacts.js';

/*
 * El bundle de JavaScript de una ejecución que escribe (fase 21), empaquetado en un solo
 * artefacto: el bundle, sus imágenes y un manifiesto con el commit del branch. Lo arma el runner
 * que corrió el agente (`packBundle`) y lo abre el runner que graba (`unpackBundle`), en el host.
 *
 * El contenido lo generó un agente: es un dato. Por eso el formato es un tar USTAR mínimo, que
 * escribe y lee este mismo módulo sin programas externos, y que solo admite archivos normales con
 * rutas relativas de forma conocida: nada de enlaces, carpetas fuera de sitio, `..` ni rutas
 * absolutas. Abrirlo nunca escribe fuera de la carpeta de destino.
 */

/** Archivos que puede llevar un bundle (el bundle, el manifiesto y las imágenes). */
export const MAX_BUNDLE_FILES = 5000;
/** Lo que puede pesar el paquete entero: es un artefacto. */
export const MAX_BUNDLE_BYTES = MAX_ARTIFACT_BYTES;
const MAX_DEPTH = 24;

/** Un tramo de ruta: sin espacios, sin empezar por punto (ni `.` ni `..`), sin barras. */
const SEGMENT = /^[A-Za-z0-9_@+-][A-Za-z0-9_@+.=,~-]{0,99}$/;

export class BundleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'BundleError';
  }
}

/** `null` si la ruta relativa vale dentro de un bundle, o el motivo. */
export function bundlePathProblem(path: string): string | null {
  if (path.length === 0 || path.length > 255) return 'ruta vacía o demasiado larga';
  const parts = path.split('/');
  if (parts.length > MAX_DEPTH) return 'demasiadas carpetas';
  if (!parts.every((part) => SEGMENT.test(part))) {
    return 'solo admite letras sin acento, números y _ @ + - . = , ~, y ningún tramo empieza por punto';
  }
  return null;
}

export const bundleManifestSchema = z.object({
  /** Commit del branch del requerimiento que tenía el sandbox al generar el bundle. */
  commit: z.string().regex(/^[0-9a-f]{40,64}$/),
  branch: z.string(),
});
export type BundleManifest = z.infer<typeof bundleManifestSchema>;

/** Lo que dejó el agente en la carpeta del bundle, antes de empaquetarlo. */
export async function readBundleDir(
  dir: string,
): Promise<{ files: Map<string, Buffer> } | { problem: string }> {
  const files = new Map<string, Buffer>();
  let total = 0;
  const root = resolve(dir);
  const walk = async (current: string, depth: number): Promise<string | null> => {
    if (depth > MAX_DEPTH) return 'demasiadas carpetas';
    const entries = await readdir(current, { withFileTypes: true }).catch(() => null);
    if (entries === null) return null;
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = join(current, entry.name);
      const shown = relative(root, path).split(sep).join('/');
      const info = await lstat(path);
      if (info.isDirectory()) {
        const problem = await walk(path, depth + 1);
        if (problem !== null) return problem;
        continue;
      }
      // Un enlace creado por el agente podría apuntar a cualquier archivo del host.
      if (!info.isFile()) return `${shown} no es un archivo normal`;
      // El manifiesto lo escribe el runner: uno del agente no cuenta.
      if (shown === BUNDLE_MANIFEST_FILE) continue;
      const problem = bundlePathProblem(shown);
      if (problem !== null) return `${shown}: ${problem}`;
      total += info.size;
      if (total > MAX_BUNDLE_BYTES) {
        return `pesa más de ${String(MAX_BUNDLE_BYTES / 1024 / 1024)} MiB`;
      }
      if (files.size >= MAX_BUNDLE_FILES)
        return `tiene más de ${String(MAX_BUNDLE_FILES)} archivos`;
      files.set(shown, await readFile(path));
    }
    return null;
  };
  const problem = await walk(root, 0);
  if (problem !== null) return { problem };
  if (!files.has(BUNDLE_MAIN_FILE)) return { problem: `no está ${BUNDLE_MAIN_FILE}` };
  return { files };
}

/** Empaqueta los archivos del bundle con su manifiesto. */
export function packBundle(files: ReadonlyMap<string, Buffer>, manifest: BundleManifest): Buffer {
  const blocks: Buffer[] = [];
  const all = new Map(files);
  all.set(BUNDLE_MANIFEST_FILE, Buffer.from(`${JSON.stringify(manifest)}\n`));
  for (const [path, content] of all) {
    const problem = bundlePathProblem(path);
    if (problem !== null) throw new BundleError(`${path}: ${problem}`);
    blocks.push(header(path, content.length), content);
    const padding = (512 - (content.length % 512)) % 512;
    if (padding > 0) blocks.push(Buffer.alloc(padding));
  }
  blocks.push(Buffer.alloc(1024));
  const archive = Buffer.concat(blocks);
  if (archive.length > MAX_BUNDLE_BYTES) {
    throw new BundleError(
      `el bundle empaquetado pesa más de ${String(MAX_BUNDLE_BYTES / 1024 / 1024)} MiB`,
    );
  }
  return archive;
}

function header(path: string, size: number): Buffer {
  const block = Buffer.alloc(512);
  let name = path;
  let prefix = '';
  if (Buffer.byteLength(path) > 100) {
    // USTAR: lo que no cabe en el nombre va en el prefijo, partido en una barra.
    const cut = path.lastIndexOf('/', 155);
    if (cut <= 0 || Buffer.byteLength(path.slice(cut + 1)) > 100) {
      throw new BundleError(`${path}: ruta demasiado larga`);
    }
    prefix = path.slice(0, cut);
    name = path.slice(cut + 1);
  }
  block.write(name, 0, 100, 'utf8');
  block.write('0000644\0', 100, 8, 'ascii');
  block.write('0000000\0', 108, 8, 'ascii');
  block.write('0000000\0', 116, 8, 'ascii');
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
  block.write('00000000000\0', 136, 12, 'ascii');
  block.write('        ', 148, 8, 'ascii');
  block.write('0', 156, 1, 'ascii');
  block.write('ustar\0', 257, 6, 'ascii');
  block.write('00', 263, 2, 'ascii');
  block.write(prefix, 345, 155, 'utf8');
  let sum = 0;
  for (const byte of block) sum += byte;
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
  return block;
}

function field(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? length : end).toString('utf8');
}

export interface UnpackedBundle {
  manifest: BundleManifest;
  /** Carpeta donde quedó. */
  dir: string;
  /** Ruta relativa de cada archivo (sin el manifiesto) y su tamaño. */
  files: Map<string, number>;
}

/**
 * Abre un bundle en `dest` (una carpeta nueva). Solo acepta lo que escribe `packBundle`:
 * archivos normales con rutas de la forma admitida, sin repetir y dentro de los topes.
 */
export async function unpackBundle(archive: Buffer, dest: string): Promise<UnpackedBundle> {
  if (archive.length > MAX_BUNDLE_BYTES) throw new BundleError('el bundle pesa más del tope');
  const root = resolve(dest);
  await mkdir(root, { recursive: true });
  const files = new Map<string, number>();
  let manifest: BundleManifest | null = null;
  let offset = 0;
  for (;;) {
    if (offset + 512 > archive.length) throw new BundleError('el paquete está cortado');
    const block = archive.subarray(offset, offset + 512);
    if (block.every((byte) => byte === 0)) break;
    if (field(block, 257, 6) !== 'ustar') throw new BundleError('no es un paquete USTAR');
    let sum = 0;
    for (const [index, byte] of block.entries()) sum += index >= 148 && index < 156 ? 32 : byte;
    if (Number.parseInt(field(block, 148, 8).trim(), 8) !== sum) {
      throw new BundleError('una cabecera del paquete está dañada');
    }
    const type = field(block, 156, 1);
    if (type !== '0' && type !== '') {
      throw new BundleError('el paquete trae algo que no es un archivo normal');
    }
    const prefix = field(block, 345, 155);
    const path = prefix === '' ? field(block, 0, 100) : `${prefix}/${field(block, 0, 100)}`;
    const problem = bundlePathProblem(path);
    if (problem !== null) throw new BundleError(`${path}: ${problem}`);
    const sizeText = field(block, 124, 12).trim();
    if (!/^[0-7]{1,11}$/.test(sizeText)) throw new BundleError(`${path}: tamaño inválido`);
    const size = Number.parseInt(sizeText, 8);
    const start = offset + 512;
    if (start + size > archive.length) throw new BundleError('el paquete está cortado');
    const content = archive.subarray(start, start + size);
    offset = start + size + ((512 - (size % 512)) % 512);

    if (path === BUNDLE_MANIFEST_FILE) {
      if (manifest !== null) throw new BundleError('el paquete trae dos manifiestos');
      try {
        manifest = bundleManifestSchema.parse(JSON.parse(content.toString('utf8')));
      } catch {
        throw new BundleError('el manifiesto del bundle no se puede leer');
      }
      continue;
    }
    if (files.has(path)) throw new BundleError(`${path} está repetido`);
    if (files.size >= MAX_BUNDLE_FILES)
      throw new BundleError('el paquete trae demasiados archivos');
    const target = resolve(root, ...path.split('/'));
    if (!target.startsWith(root + sep)) throw new BundleError(`${path} queda fuera del destino`);
    await mkdir(dirname(target), { recursive: true });
    // `wx`: nada se pisa, ni siquiera un archivo de este mismo paquete.
    await writeFile(target, content, { flag: 'wx', mode: 0o644 });
    files.set(path, size);
  }
  if (manifest === null) throw new BundleError('el paquete no trae su manifiesto');
  if (!files.has(BUNDLE_MAIN_FILE)) throw new BundleError(`el paquete no trae ${BUNDLE_MAIN_FILE}`);
  return { manifest, dir: root, files };
}

/**
 * Lo que la app pide al servidor de JavaScript, traducido a un archivo del bundle, o `null`.
 * Las imágenes que React Native toma de fuera del proyecto llevan `../` en su ruta; al
 * generarlo con `--assets-dest` quedan con `_` en su lugar, y aquí se hace lo mismo.
 */
export function bundleAssetPath(urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (!decoded.startsWith('/assets/')) return null;
  const path = posix.normalize(decoded.slice(1).replace(/\.\.\//g, '_'));
  return bundlePathProblem(path) === null ? path : null;
}
