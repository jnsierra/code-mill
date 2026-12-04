import { describe, expect, it } from 'vitest';
import {
  matchQuestionOption,
  questionStepInputSchema,
  questionStepOutputSchema,
  reviewStepOutputSchema,
} from './flow-runs-api.js';

describe('matchQuestionOption', () => {
  const options = [
    { value: 'si', label: 'Sí, sigue' },
    { value: 'no', label: 'No' },
  ];

  it('elige la opción cuyo valor o etiqueta es el texto, sin mirar mayúsculas ni extremos', () => {
    expect(matchQuestionOption(options, 'si')).toEqual(options[0]);
    expect(matchQuestionOption(options, 'Sí, sigue')).toEqual(options[0]);
    expect(matchQuestionOption(options, '  sí, SIGUE \n')).toEqual(options[0]);
    expect(matchQuestionOption(options, 'NO')).toEqual(options[1]);
  });

  it('un texto que no es una opción no elige nada: no se interpreta', () => {
    for (const text of ['', '   ', 'sí', 'si.', 'no gracias', 'si no', 'yes', 'la primera']) {
      expect(matchQuestionOption(options, text), text).toBeNull();
    }
  });

  it('si el texto coincide con más de una opción, no elige ninguna', () => {
    const ambiguous = [
      { value: 'a', label: 'Seguir' },
      { value: 'b', label: 'seguir' },
    ];
    expect(matchQuestionOption(ambiguous, 'seguir')).toBeNull();
    expect(matchQuestionOption(ambiguous, 'a')).toEqual(ambiguous[0]);
    // El valor de una opción y la etiqueta de otra.
    const crossed = [
      { value: 'no', label: 'Seguir' },
      { value: 'x', label: 'No' },
    ];
    expect(matchQuestionOption(crossed, 'no')).toBeNull();
  });
});

describe('forma de una Pregunta en la ejecución', () => {
  it('acepta lo que guarda el motor', () => {
    expect(
      questionStepInputSchema.safeParse({
        text: '¿Sigo?',
        options: [{ value: 'si', label: 'Sí' }],
        defaultOption: 'si',
      }).success,
    ).toBe(true);
    expect(questionStepInputSchema.safeParse({ text: '¿Sigo?' }).success).toBe(false);
    expect(questionStepOutputSchema.parse({ respuesta: 'si', via: 'button' })).toEqual({
      respuesta: 'si',
      via: 'button',
    });
    expect(questionStepOutputSchema.safeParse({ via: 'button' }).success).toBe(false);
  });
});

describe('salida de una Revisión', () => {
  it('acepta aprobado sin observaciones y observaciones con al menos una', () => {
    expect(
      reviewStepOutputSchema.safeParse({ veredicto: 'aprobado', observaciones: [] }).success,
    ).toBe(true);
    expect(
      reviewStepOutputSchema.parse({
        veredicto: 'observaciones',
        observaciones: ['Falta la prueba'],
      }),
    ).toEqual({ veredicto: 'observaciones', observaciones: ['Falta la prueba'] });
  });

  it('unas "observaciones" sin ninguna no valen: el autor no tendría qué corregir', () => {
    const result = reviewStepOutputSchema.safeParse({
      veredicto: 'observaciones',
      observaciones: [],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toMatch(/sin dejar ninguna observación/);
  });
});
