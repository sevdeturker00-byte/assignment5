// Fatıma Sevde Türker, 2024502066
import { and, eq, lt } from "drizzle-orm";
import type { Db } from "./db.ts";
import { tasks } from "./schema.ts";

/**
 * Permanently remove tasks that are marked "done" and older than `days` days (Bonus 14).
 * Idempotent: running twice in a row removes 0 rows the second time.
 */
export async function purgeOldDone(
  database: Db,
  days = 30,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<number> {
  const cutoff = nowSeconds - days * 86_400;
  const removed = await database.pool.use((db) =>
    db
      .delete(tasks)
      .where(and(eq(tasks.status, "done"), lt(tasks.createdAt, cutoff)))
      .returning({ id: tasks.id })
  );
  return removed.length;
}
