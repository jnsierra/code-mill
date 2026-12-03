import { describe, expect, it } from 'vitest';
import { diffLines, hasChanges } from './diff.js';

const compact = (before: string, after: string) =>
  diffLines(before, after).map(
    (line) => `${line.kind === 'same' ? ' ' : line.kind === 'added' ? '+' : '-'}${line.text}`,
  );

describe('diffLines', () => {
  it('textos iguales no tienen cambios', () => {
    expect(hasChanges(diffLines('a\nb', 'a\nb'))).toBe(false);
  });

  it('marca líneas agregadas, quitadas y las que siguen igual', () => {
    expect(compact('uno\ndos\ntres', 'uno\ndos y medio\ntres\ncuatro')).toEqual([
      ' uno',
      '-dos',
      '+dos y medio',
      ' tres',
      '+cuatro',
    ]);
  });

  it('aplicar el resultado reconstruye los dos textos', () => {
    const before = 'a\nb\nc\nd\ne';
    const after = 'b\nx\nd\ne\nf';
    const lines = diffLines(before, after);

    expect(
      lines
        .filter((line) => line.kind !== 'added')
        .map((line) => line.text)
        .join('\n'),
    ).toBe(before);
    expect(
      lines
        .filter((line) => line.kind !== 'removed')
        .map((line) => line.text)
        .join('\n'),
    ).toBe(after);
  });
});
