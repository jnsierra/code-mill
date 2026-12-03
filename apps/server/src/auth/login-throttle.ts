/*
 * Límite de intentos fallidos de inicio de sesión. Vive en memoria: hay un solo proceso `app`.
 * Se cuenta por correo y por dirección de origen; da igual si el correo existe o no.
 */

export interface LoginThrottleOptions {
  /** Fallos permitidos por correo dentro de la ventana. */
  maxPerEmail?: number;
  /** Fallos permitidos por dirección dentro de la ventana. Más alto: varias personas comparten IP. */
  maxPerAddress?: number;
  windowMs?: number;
  now?: () => number;
}

interface Bucket {
  failures: number;
  resetAt: number;
}

const MAX_BUCKETS = 10_000;

export class LoginThrottle {
  private readonly buckets = new Map<string, Bucket>();
  private readonly maxPerEmail: number;
  private readonly maxPerAddress: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(options: LoginThrottleOptions = {}) {
    this.maxPerEmail = options.maxPerEmail ?? 5;
    this.maxPerAddress = options.maxPerAddress ?? 30;
    this.windowMs = options.windowMs ?? 15 * 60_000;
    this.now = options.now ?? Date.now;
  }

  /** Segundos que faltan para poder intentar de nuevo; 0 si se puede ya. */
  retryAfterSeconds(email: string, address: string): number {
    const waits = [
      this.wait(`e:${email.toLowerCase()}`, this.maxPerEmail),
      this.wait(`a:${address}`, this.maxPerAddress),
    ];
    return Math.ceil(Math.max(...waits) / 1000);
  }

  recordFailure(email: string, address: string): void {
    this.bump(`e:${email.toLowerCase()}`);
    this.bump(`a:${address}`);
  }

  /** Un inicio de sesión correcto limpia los fallos de ese correo. */
  recordSuccess(email: string): void {
    this.buckets.delete(`e:${email.toLowerCase()}`);
  }

  private wait(key: string, max: number): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return 0;
    const remaining = bucket.resetAt - this.now();
    if (remaining <= 0) {
      this.buckets.delete(key);
      return 0;
    }
    return bucket.failures >= max ? remaining : 0;
  }

  private bump(key: string): void {
    const now = this.now();
    const bucket = this.buckets.get(key);
    if (bucket && bucket.resetAt > now) {
      bucket.failures += 1;
      return;
    }
    if (this.buckets.size >= MAX_BUCKETS) this.prune(now);
    this.buckets.set(key, { failures: 1, resetAt: now + this.windowMs });
  }

  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
    // Si aun así no cabe, se descarta lo más antiguo: es preferible a crecer sin límite.
    for (const key of this.buckets.keys()) {
      if (this.buckets.size < MAX_BUCKETS) break;
      this.buckets.delete(key);
    }
  }
}
