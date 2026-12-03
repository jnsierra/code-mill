import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from './health.js';

describe('healthResponseSchema', () => {
  it('acepta una respuesta sana', () => {
    expect(healthResponseSchema.parse({ status: 'ok', db: 'up' })).toEqual({
      status: 'ok',
      db: 'up',
    });
  });

  it('rechaza estados desconocidos', () => {
    expect(healthResponseSchema.safeParse({ status: 'ok', db: 'quizá' }).success).toBe(false);
  });
});
