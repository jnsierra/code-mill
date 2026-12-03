import { describe, expect, it } from 'vitest';
import { sanitizeDetails } from './audit.js';
import { LoginThrottle } from './auth/login-throttle.js';

describe('sanitizeDetails', () => {
  it('quita contraseñas, tokens y hashes a cualquier profundidad', () => {
    const clean = sanitizeDetails({
      email: 'a@example.com',
      password: 'secreta',
      passwordHash: '$argon2id$…',
      sessionToken: 'abc',
      nested: { role: 'admin', token_hash: 'def', list: [{ csrfToken: 'x', name: 'n' }] },
    });

    expect(clean).toEqual({
      email: 'a@example.com',
      nested: { role: 'admin', list: [{ name: 'n' }] },
    });
  });
});

describe('LoginThrottle', () => {
  it('bloquea al llegar al máximo y libera al pasar la ventana', () => {
    let now = 0;
    const throttle = new LoginThrottle({ maxPerEmail: 2, windowMs: 60_000, now: () => now });

    throttle.recordFailure('A@example.com', '10.0.0.1');
    expect(throttle.retryAfterSeconds('a@example.com', '10.0.0.1')).toBe(0);
    throttle.recordFailure('a@example.com', '10.0.0.1');
    expect(throttle.retryAfterSeconds('a@EXAMPLE.com', '10.0.0.2')).toBe(60);

    now = 30_000;
    expect(throttle.retryAfterSeconds('a@example.com', '10.0.0.1')).toBe(30);
    now = 60_001;
    expect(throttle.retryAfterSeconds('a@example.com', '10.0.0.1')).toBe(0);
  });

  it('un acierto limpia los fallos del correo', () => {
    const throttle = new LoginThrottle({ maxPerEmail: 2 });
    throttle.recordFailure('a@example.com', '10.0.0.1');
    throttle.recordSuccess('a@example.com');
    throttle.recordFailure('a@example.com', '10.0.0.1');

    expect(throttle.retryAfterSeconds('a@example.com', '10.0.0.1')).toBe(0);
  });
});
