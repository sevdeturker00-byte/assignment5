// Fatıma Sevde Türker, 2024502066
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db.ts";
import { purgeOldDone } from "./jobs.ts";

let config;
try {
  config = loadConfig();
} catch (err) {
  console.error((err as Error).message);
  Deno.exit(1);
}

const db = createDb(config.DATABASE_URL, {
  authToken: config.DATABASE_AUTH_TOKEN,
  poolSize: config.POOL_SIZE,
});
await migrate(db);

// Bonus 16: open Deno KV once at startup for task caching.
const kv = await Deno.openKv();

// Bonus 14: nightly background job removing done tasks older than 30 days.
Deno.cron("purge old done tasks", "0 3 * * *", async () => {
  const removed = await purgeOldDone(db, 30);
  console.log(JSON.stringify({ job: "purge", removed }));
});

Deno.serve(
  { port: config.PORT, hostname: "0.0.0.0" },
  createApp(db, { config, kv }).fetch,
);
