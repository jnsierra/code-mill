import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { recordingTestNameProblem } from '@code-mill/core';

/** La prueba no se puede grabar: el motivo va tal cual al paso, sin ejecutar nada. */
export class InvalidTestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidTestError';
  }
}

/**
 * Comprueba que el nombre de una prueba (un dato que llega del plano de control) sea un archivo
 * de la carpeta de pruebas del repo: con la forma admitida, sin `..`, con una de las extensiones
 * de la receta, sin enlaces simbólicos en ningún tramo (ni en la propia carpeta de pruebas) y
 * que exista como archivo normal. Devuelve su ruta absoluta.
 */
export async function resolveTestFile(
  repoDir: string,
  testsDir: string,
  name: string,
  extensions: readonly string[],
): Promise<string> {
  const problem = recordingTestNameProblem(name);
  if (problem !== null) throw new InvalidTestError(`Nombre de prueba inválido: ${problem}`);
  if (!extensions.includes(extname(name))) {
    throw new InvalidTestError(
      `La prueba ${name} no tiene una extensión admitida (${extensions.join(', ')})`,
    );
  }
  const root = resolve(repoDir);
  const tests = resolve(root, testsDir);
  const target = resolve(tests, name);
  if (!target.startsWith(tests + sep) || !tests.startsWith(root + sep)) {
    throw new InvalidTestError(`La prueba ${name} queda fuera de la carpeta de pruebas`);
  }
  // Cada tramo desde la raíz del repo, uno por uno: ninguno puede ser un enlace.
  const parts = [...testsDir.split('/'), ...name.split('/')];
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const info = await lstat(current).catch(() => null);
    const shown =
      index < testsDir.split('/').length ? 'La carpeta de pruebas' : `La prueba ${name}`;
    if (info === null) {
      throw new InvalidTestError(
        index < testsDir.split('/').length
          ? `El repo no tiene la carpeta de pruebas ${testsDir} en el branch base`
          : `La prueba ${name} no existe en la carpeta de pruebas (${testsDir}) del branch base`,
      );
    }
    if (info.isSymbolicLink()) {
      throw new InvalidTestError(`${shown} pasa por un enlace simbólico (${part}): no se graba`);
    }
    const last = index === parts.length - 1;
    if (last ? !info.isFile() : !info.isDirectory()) {
      throw new InvalidTestError(
        last ? `La prueba ${name} no es un archivo` : `${shown}: ${part} no es una carpeta`,
      );
    }
  }
  return target;
}

/** Lo que puede pesar una prueba que se toma del branch del requerimiento. */
export const MAX_BRANCH_TEST_BYTES = 256 * 1024;

/**
 * Grabación del branch del requerimiento (fase 21): de ese branch solo se toma la prueba
 * indicada. Se valida en la copia del branch con las mismas reglas que `resolveTestFile` y se
 * copia a la misma ruta dentro de la copia del branch base, donde corre todo lo demás: así los
 * subflujos que cite y el script de soporte son los del base. Devuelve su ruta en la copia del
 * base. Ningún tramo de esa ruta en el base puede ser un enlace; las carpetas que falten se crean.
 */
export async function copyTestFromBranch(
  branchDir: string,
  baseDir: string,
  testsDir: string,
  name: string,
  extensions: readonly string[],
): Promise<string> {
  const source = await resolveTestFile(branchDir, testsDir, name, extensions);
  const info = await lstat(source);
  if (info.size > MAX_BRANCH_TEST_BYTES) {
    throw new InvalidTestError(
      `La prueba ${name} pesa más de ${String(MAX_BRANCH_TEST_BYTES / 1024)} KiB: no se graba`,
    );
  }
  const root = resolve(baseDir);
  const tests = resolve(root, testsDir);
  const target = resolve(tests, name);
  if (!target.startsWith(tests + sep) || !tests.startsWith(root + sep)) {
    throw new InvalidTestError(`La prueba ${name} queda fuera de la carpeta de pruebas`);
  }
  const parts = [...testsDir.split('/'), ...name.split('/')];
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const last = index === parts.length - 1;
    const found = await lstat(current).catch(() => null);
    if (found?.isSymbolicLink() === true) {
      throw new InvalidTestError(
        `La prueba ${name} pasa por un enlace simbólico (${part}) en el branch base: no se graba`,
      );
    }
    if (last) {
      if (found !== null && !found.isFile()) {
        throw new InvalidTestError(`La prueba ${name} no es un archivo en el branch base`);
      }
    } else if (found === null) {
      await mkdir(current);
    } else if (!found.isDirectory()) {
      throw new InvalidTestError(`${part} no es una carpeta en el branch base`);
    }
  }
  // Se copia el contenido, no el archivo: ni permisos ni enlaces del branch llegan al base.
  await writeFile(target, await readFile(source), { mode: 0o644 });
  return target;
}
