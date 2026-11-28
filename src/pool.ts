// Fatıma Sevde Türker, 2024502066

/**
 * Generic bounded resource pool (Bonus 6, Option B).
 * Hands out idle items immediately or queues callers until one is released.
 */
export class Pool<T> {
  #idle: T[];
  #waiting: ((item: T) => void)[] = [];
  readonly size: number;

  constructor(items: T[]) {
    if (items.length === 0) {
      throw new Error("Pool requires at least one item");
    }
    this.#idle = [...items];
    this.size = items.length;
  }

  get idleCount(): number {
    return this.#idle.length;
  }

  get waitingCount(): number {
    return this.#waiting.length;
  }

  acquire(): Promise<T> {
    const item = this.#idle.pop();
    if (item !== undefined) return Promise.resolve(item);
    return new Promise((resolve) => this.#waiting.push(resolve));
  }

  release(item: T): void {
    const next = this.#waiting.shift();
    if (next) {
      next(item);
    } else {
      this.#idle.push(item);
    }
  }

  async use<R>(fn: (item: T) => Promise<R>): Promise<R> {
    const item = await this.acquire();
    try {
      return await fn(item);
    } finally {
      this.release(item);
    }
  }
}
