/*
 * Utilidades de texto sin expresiones regulares ni dependencia del idioma del equipo.
 */

/**
 * Comparador para `sort` que ordena por unidades de código UTF-16: el mismo orden que da
 * `sort()` sin argumentos. No es `localeCompare` a propósito: ese depende del idioma del equipo,
 * y con estos órdenes se arman huellas y formas canónicas que se guardan y se comparan.
 */
export function compareText(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/** Quita las barras del final: `a/b//` queda `a/b`. */
export function trimTrailingSlashes(text: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end -= 1;
  return text.slice(0, end);
}

/** Quita las barras del comienzo y del final: `//a/b/` queda `a/b`. */
export function trimSlashes(text: string): string {
  const trimmed = trimTrailingSlashes(text);
  let start = 0;
  while (start < trimmed.length && trimmed[start] === '/') start += 1;
  return trimmed.slice(start);
}
