// Fatıma Sevde Türker, 2024502066
// Bonus 4: Benchmark 20,000 tasks across 20 users with EXPLAIN QUERY PLAN before & after index.
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import * as schema from "../src/schema.ts";

const file = await Deno.makeTempFile({ suffix: ".db" });
const client = createClient({ url: `file:${file}` });
const db = drizzle(client, { schema });

// Create tables WITHOUT the index first so we can measure the true "before" state.
await client.batch([
  `CREATE TABLE users (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     email TEXT NOT NULL UNIQUE,
     password_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'user',
     created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
   )`,
  `CREATE TABLE tasks (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     user_id INTEGER NOT NULL REFERENCES users(id),
     title TEXT NOT NULL,
     description TEXT,
     category TEXT NOT NULL DEFAULT 'personal',
     status TEXT NOT NULL DEFAULT 'todo',
     priority TEXT NOT NULL DEFAULT 'medium',
     due_date TEXT,
     deleted_at INTEGER,
     attachment TEXT,
     attachment_type TEXT,
     created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
   )`,
]);

const userRows = Array.from({ length: 20 }, (_, i) => ({
  email: `bench${i + 1}@example.com`,
  passwordHash: "hash",
}));
await db.insert(schema.users).values(userRows);

const statuses: ("todo" | "in-progress" | "done")[] = ["todo", "in-progress", "done"];
const batchSize = 500;
const totalTasks = 20_000;

for (let offset = 0; offset < totalTasks; offset += batchSize) {
  const batch = Array.from({ length: batchSize }, (_, i) => {
    const idx = offset + i;
    return {
      userId: (idx % 20) + 1,
      title: `Task #${idx + 1}`,
      status: statuses[idx % 3],
    };
  });
  await db.insert(schema.tasks).values(batch);
}

const querySql = "SELECT * FROM tasks WHERE user_id = ? AND status = ?";
const countSql = "SELECT COUNT(*) FROM tasks WHERE user_id = ? AND status = ?";
const args = [7, "done"];
const runs = 100;

const planBefore = await client.execute({
  sql: `EXPLAIN QUERY PLAN ${querySql}`,
  args,
});

const startBefore = performance.now();
for (let i = 0; i < runs; i++) {
  await client.execute({ sql: querySql, args });
}
const msBefore = performance.now() - startBefore;

const startCountBefore = performance.now();
for (let i = 0; i < runs; i++) {
  await client.execute({ sql: countSql, args });
}
const msCountBefore = performance.now() - startCountBefore;

await client.execute(
  "CREATE INDEX idx_tasks_user_status ON tasks(user_id, status)",
);

const planAfter = await client.execute({
  sql: `EXPLAIN QUERY PLAN ${querySql}`,
  args,
});

const startAfter = performance.now();
for (let i = 0; i < runs; i++) {
  await client.execute({ sql: querySql, args });
}
const msAfter = performance.now() - startAfter;

const startCountAfter = performance.now();
for (let i = 0; i < runs; i++) {
  await client.execute({ sql: countSql, args });
}
const msCountAfter = performance.now() - startCountAfter;

console.log("=== BEFORE INDEX (20,000 rows, 20 users) ===");
console.log("Plan:", planBefore.rows.map((r) => r.detail).join(" | "));
console.log(
  `SELECT * (${runs} runs): ${msBefore.toFixed(2)} ms (avg ${
    (msBefore / runs).toFixed(3)
  } ms)`,
);
console.log(
  `SELECT COUNT(*) (${runs} runs): ${msCountBefore.toFixed(2)} ms (avg ${
    (msCountBefore / runs).toFixed(3)
  } ms)`,
);

console.log("\n=== AFTER INDEX idx_tasks_user_status(user_id, status) ===");
console.log("Plan:", planAfter.rows.map((r) => r.detail).join(" | "));
console.log(
  `SELECT * (${runs} runs): ${msAfter.toFixed(2)} ms (avg ${
    (msAfter / runs).toFixed(3)
  } ms, ${(msBefore / msAfter).toFixed(2)}x)`,
);
console.log(
  `SELECT COUNT(*) (${runs} runs): ${msCountAfter.toFixed(2)} ms (avg ${
    (msCountAfter / runs).toFixed(3)
  } ms, ${(msCountBefore / msCountAfter).toFixed(2)}x)`,
);

client.close();
await Deno.remove(file).catch(() => {});
