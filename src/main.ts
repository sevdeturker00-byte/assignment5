// Fatıma Sevde Türker, 2024502066
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDb, migrate } from "./db.ts";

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

Deno.serve({ port: config.PORT }, createApp(db, { config }).fetch);
