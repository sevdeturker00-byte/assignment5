// Fatıma Sevde Türker, 2024502066
import type { Task } from "./schema.ts";

const DEFAULT_TTL_MS = 60_000;

/**
 * Deno KV cache for individual tasks (Bonus 16).
 * Every key includes userId so one user can never receive another user's cached task.
 */
export class TaskCache {
  #kv: Deno.Kv;
  #ttlMs: number;

  constructor(kv: Deno.Kv, ttlMs = DEFAULT_TTL_MS) {
    this.#kv = kv;
    this.#ttlMs = ttlMs;
  }

  #key(userId: number, taskId: number): Deno.KvKey {
    return ["task", userId, taskId];
  }

  async get(userId: number, taskId: number): Promise<Task | null> {
    const entry = await this.#kv.get<Task>(this.#key(userId, taskId));
    return entry.value ?? null;
  }

  async set(userId: number, taskId: number, task: Task): Promise<void> {
    await this.#kv.set(this.#key(userId, taskId), task, { expireIn: this.#ttlMs });
  }

  async invalidate(userId: number, taskId: number): Promise<void> {
    await this.#kv.delete(this.#key(userId, taskId));
  }
}
