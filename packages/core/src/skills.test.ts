import { describe, expect, it } from 'vitest';
import { parseSkillMd, skillFilePathProblem } from './skills.js';

describe('parseSkillMd', () => {
  it('lee name y description', () => {
    expect(parseSkillMd('---\nname: mi-skill\ndescription: Hace algo.\n---\n# Hola')).toEqual({
      ok: true,
      name: 'mi-skill',
      description: 'Hace algo.',
    });
  });

  it('acepta comillas, saltos de Windows y descripción en bloque', () => {
    expect(
      parseSkillMd('---\r\nname: "a-1"\r\ndescription: \'Con comillas\'\r\n---\r\n'),
    ).toMatchObject({
      ok: true,
      name: 'a-1',
      description: 'Con comillas',
    });
    expect(
      parseSkillMd('---\nname: a\ndescription: >\n  Línea uno\n  línea dos\n---\n'),
    ).toMatchObject({
      ok: true,
      description: 'Línea uno línea dos',
    });
  });

  it.each([
    '# sin frontmatter',
    '---\ndescription: x\n---\n',
    '---\nname: x\n---\n',
    '---\nname: Con Mayúsculas\ndescription: x\n---\n',
    '---\nname: ../x\ndescription: x\n---\n',
    '---\nname: x\ndescription: x\n',
  ])('rechaza %j', (skillMd) => {
    expect(parseSkillMd(skillMd).ok).toBe(false);
  });
});

describe('skillFilePathProblem', () => {
  it.each(['a.txt', 'scripts/run.sh', 'ref/sub/guia_v2.md', '.config'])('acepta %s', (path) => {
    expect(skillFilePathProblem(path)).toBeNull();
  });

  it.each([
    '',
    '/abs',
    '../x',
    'a/../x',
    'a/./x',
    'a//x',
    'a\\x',
    'C:/x',
    'con espacio',
    '-x',
    'a/-x',
    'SKILL.md',
    'ñ.txt',
    'a\u0000b',
  ])('rechaza %j', (path) => {
    expect(skillFilePathProblem(path)).not.toBeNull();
  });
});
