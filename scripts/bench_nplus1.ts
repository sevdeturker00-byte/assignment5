// Fatıma Sevde Türker, 2024502066
// Bonus 3: Compare naive N+1 summary queries vs. single GROUP BY query.
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate as drizzleMigrate } from "drizzle-orm/libsql/migrator";
import { and, count, eq, isNull } from "drizzle-orm";
import * as schema from "../src/schema.ts";

const file = await Deno.makeTempFile({ suffix: ".db" });
const client = createClient({ url: `file:${file}` });

let queryCount = 0;
const loggedQueries: string[] = [];

const db = drizzle(client, {
  schema,
  logger: {
    logQuery(query: string, params: unknown[]) {
      queryCount++;
      loggedQueries.push(`${query} -- params: ${JSON.stringify(params)}`);
    },
  },
});

await drizzleMigrate(db, { migrationsFolder: "./drizzle" });

const [user] = await db
  .insert(schema.users)
  .values({ email: "nplus1@example.com", passwordHash: "hash" })
  .returning();

const statuses: ("todo" | "in-progress" | "done")[] = [
  "todo",
  "todo",
  "todo",
  "todo",
  "in-progress",
  "in-progress",
  "done",
  "done",
  "done",
  "done",
];

await db.insert(schema.tasks).values(
  statuses.map((status, i) => ({
    userId: user.id,
    title: `Sample task ${i + 1}`,
    status,
  })),
);

// 1. Naive version: load all tasks, then run a separate query per task (N+1)
queryCount = 0;
loggedQueries.length = 0;

const allTasks = await db
  .select({ id: schema.tasks.id })
  .from(schema.tasks)
  .where(and(eq(schema.tasks.userId, user.id), isNull(schema.tasks.deletedAt)));

const naiveSummary = { todo: 0, "in-progress": 0, done: 0, total: 0 };
for (const row of allTasks) {
  const [full] = await db
    .select({ status: schema.tasks.status })
    .from(schema.tasks)
    .where(eq(schema.tasks.id, row.id));
  if (full) {
    naiveSummary[full.status]++;
    naiveSummary.total++;
  }
}

console.log("=== NAIVE VERSION (N+1) ===");
console.log("Summary:", JSON.stringify(naiveSummary));
console.log("Query count:", queryCount);
console.log("First 3 logged SQL queries:");
for (const q of loggedQueries.slice(0, 3)) {
  console.log("  ", q);
}

// 2. Optimized version: single GROUP BY query
queryCount = 0;
loggedQueries.length = 0;

const grouped = await db
  .select({ status: schema.tasks.status, n: count() })
  .from(schema.tasks)
  .where(and(eq(schema.tasks.userId, user.id), isNull(schema.tasks.deletedAt)))
  .groupBy(schema.tasks.status);

const goodSummary = { todo: 0, "in-progress": 0, done: 0, total: 0 };
for (const row of grouped) {
  goodSummary[row.status] = row.n;
  goodSummary.total += row.n;
}

console.log("\n=== OPTIMIZED VERSION (GROUP BY) ===");
console.log("Summary:", JSON.stringify(goodSummary));
console.log("Query count:", queryCount);
console.log("Logged SQL query:");
for (const q of loggedQueries) {
  console.log("  ", q);
}

client.close();
await Deno.remove(file).catch(() => {});
