// Fatıma Sevde Türker, 2024502066
import type { Task } from "./schema.ts";

export type TaskEventType =
  | "task.created"
  | "task.updated"
  | "task.deleted"
  | "task.restored";

export interface TaskEvent {
  type: TaskEventType;
  task: Pick<Task, "id"> & Partial<Task>;
}

/**
 * Per-user WebSocket registry (Bonus 13).
 * Broadcasts task changes only to the sockets owned by that user.
 */
export class WsHub {
  #clients = new Map<number, Set<WebSocket>>();

  add(userId: number, socket: WebSocket): void {
    let set = this.#clients.get(userId);
    if (!set) {
      set = new Set<WebSocket>();
      this.#clients.set(userId, set);
    }
    set.add(socket);
  }

  remove(userId: number, socket: WebSocket): void {
    const set = this.#clients.get(userId);
    if (!set) return;
    set.delete(socket);
    if (set.size === 0) {
      this.#clients.delete(userId);
    }
  }

  broadcast(userId: number, event: TaskEvent): void {
    const set = this.#clients.get(userId);
    if (!set) return;
    const payload = JSON.stringify(event);
    for (const socket of set) {
      if (socket.readyState === WebSocket.OPEN) {
        socket.send(payload);
      }
    }
  }

  connectionCount(userId?: number): number {
    if (userId !== undefined) {
      return this.#clients.get(userId)?.size ?? 0;
    }
    let total = 0;
    for (const set of this.#clients.values()) total += set.size;
    return total;
  }
}
