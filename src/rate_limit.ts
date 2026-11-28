// Fatıma Sevde Türker, 2024502066

interface FailureEntry {
  n: number;
  reset: number;
}

export interface RateLimitStatus {
  blocked: boolean;
  retryAfterSeconds: number;
}

/**
 * Per-email failed-login rate limiter (Bonus 15).
 * Blocks after `maxFailures` failed attempts within `windowMs` with a Retry-After duration.
 */
export class LoginRateLimiter {
  #fails = new Map<string, FailureEntry>();
  readonly maxFailures: number;
  readonly windowMs: number;
  readonly now: () => number;

  constructor(
    options: { maxFailures?: number; windowMs?: number; now?: () => number } = {},
  ) {
    this.maxFailures = options.maxFailures ?? 5;
    this.windowMs = options.windowMs ?? 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  check(email: string): RateLimitStatus {
    const key = email.toLowerCase();
    const entry = this.#fails.get(key);
    const current = this.now();
    if (!entry || entry.reset <= current) {
      return { blocked: false, retryAfterSeconds: 0 };
    }
    if (entry.n >= this.maxFailures) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.reset - current) / 1000));
      return { blocked: true, retryAfterSeconds };
    }
    return { blocked: false, retryAfterSeconds: 0 };
  }

  recordFailure(email: string): void {
    const key = email.toLowerCase();
    const current = this.now();
    const entry = this.#fails.get(key);
    if (!entry || entry.reset <= current) {
      this.#fails.set(key, { n: 1, reset: current + this.windowMs });
    } else {
      entry.n++;
    }
  }

  clear(email: string): void {
    this.#fails.delete(email.toLowerCase());
  }
}
