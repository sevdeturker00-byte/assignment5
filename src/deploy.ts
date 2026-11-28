// Fatıma Sevde Türker, 2024502066
// Deno Deploy entrypoint using pure-web @libsql/client/web (no native FFI required — Bonus 19).
import { createClient } from "@libsql/client/web";
import { drizzle } from "drizzle-orm/libsql/web";
import { migrate as drizzleMigrate } from "drizzle-orm/libsql/migrator";
import * as schema from "./schema.ts";
import { Pool } from "./pool.ts";
import type { Db, OrmDb } from "./db.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { purgeOldDone } from "./jobs.ts";

const config = loadConfig();

const poolSize = Math.max(1, config.POOL_SIZE);
const clients = Array.from({ length: poolSize }, () =>
  createClient({
    url: config.DATABASE_URL,
    ...(config.DATABASE_AUTH_TOKEN ? { authToken: config.DATABASE_AUTH_TOKEN } : {}),
  }));
const orms = clients.map((c) => drizzle(c, { schema })) as unknown as OrmDb[];

const database: Db = {
  db: orms[0],
  client: clients[0],
  clients,
  pool: new Pool<OrmDb>(orms),
  url: config.DATABASE_URL,
  close: () => {
    for (const c of clients) c.close();
  },
};

await drizzleMigrate(database.db, { migrationsFolder: "./drizzle" });

let kv: Deno.Kv | undefined;
try {
  kv = await Deno.openKv();
} catch {
  // Deno KV may be disabled on some environments; cache degrades gracefully.
}

if (typeof Deno.cron === "function") {
  Deno.cron("purge old done tasks", "0 3 * * *", async () => {
    const removed = await purgeOldDone(database, 30);
    console.log(JSON.stringify({ job: "purge", removed }));
  });
}

const app = createApp(database, { config, kv });

Deno.serve({ port: config.PORT }, app.fetch);
