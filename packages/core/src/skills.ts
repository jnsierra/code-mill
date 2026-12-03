/*
 * Reglas de una skill que comparten el servidor (que las impone) y el panel (que avisa antes
 * de guardar): nombre, frontmatter de SKILL.md, rutas de archivos adjuntos y límites de tamaño.
 */

/** Minúsculas, números y guiones; es también el nombre de la carpeta de la skill. */
export const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

export const SKILL_LIMITS = {
  maxFiles: 200,
  maxFileBytes: 2 * 1024 * 1024,
  /** SKILL.md más todos los adjuntos. */
  maxTotalBytes: 8 * 1024 * 1024,
  maxPathLength: 200,
} as const;

export type SkillMdResult =
  { ok: true; name: string; description: string } | { ok: false; error: string };

function unquote(value: string): string {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted?.[2] ?? value;
}

/** Lee `name` y `description` del frontmatter de un SKILL.md y comprueba que sean válidos. */
export function parseSkillMd(skillMd: string): SkillMdResult {
  const block = /^---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(skillMd)?.[1];
  if (block === undefined) {
    return { ok: false, error: 'SKILL.md debe empezar con un frontmatter entre líneas "---"' };
  }
  const lines = block.split(/\r?\n/);
  const field = (key: string): string | undefined => {
    const index = lines.findIndex((line) => line.startsWith(`${key}:`));
    if (index === -1) return undefined;
    const inline = (lines[index] ?? '').slice(key.length + 1).trim();
    if (!/^[>|][+-]?$/.test(inline)) return unquote(inline);
    // Valor en bloque de YAML: las líneas siguientes con sangría.
    const parts: string[] = [];
    for (const line of lines.slice(index + 1)) {
      if (line.trim() !== '' && !/^\s/.test(line)) break;
      parts.push(line.trim());
    }
    return parts.join(' ').trim();
  };

  const name = field('name');
  const description = field('description');
  if (name === undefined || name === '') {
    return { ok: false, error: 'Al frontmatter de SKILL.md le falta "name"' };
  }
  if (!SKILL_NAME_PATTERN.test(name)) {
    return {
      ok: false,
      error: '"name" solo admite minúsculas, números y guiones (máximo 64 caracteres)',
    };
  }
  if (description === undefined || description === '') {
    return { ok: false, error: 'Al frontmatter de SKILL.md le falta "description"' };
  }
  if (description.length > 1024) {
    return { ok: false, error: '"description" no puede pasar de 1024 caracteres' };
  }
  return { ok: true, name, description };
}

const SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Motivo por el que una ruta de archivo adjunto no es válida, o `null` si lo es. Las rutas son
 * relativas a la carpeta de la skill y no pueden salir de ella: se copian tal cual al sandbox.
 */
export function skillFilePathProblem(path: string): string | null {
  if (path === '') return 'la ruta está vacía';
  if (path.length > SKILL_LIMITS.maxPathLength) return 'la ruta es demasiado larga';
  if (path.includes('\\')) return 'usa "/" como separador, no "\\"';
  if (path.startsWith('/')) return 'la ruta debe ser relativa';
  for (const segment of path.split('/')) {
    if (segment === '') return 'la ruta tiene un segmento vacío';
    if (segment === '.' || segment === '..') return 'la ruta no puede contener "." ni ".."';
    if (!SEGMENT.test(segment)) {
      return 'solo se admiten letras sin acento, números, punto, guion y guion bajo';
    }
    if (segment.startsWith('-')) return 'ningún segmento puede empezar con guion';
  }
  if (path.toLowerCase() === 'skill.md') return 'SKILL.md se edita aparte, no es un adjunto';
  return null;
}
