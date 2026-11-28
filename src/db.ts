// Fatıma Sevde Türker, 2024502066
import { drizzle } from "drizzle-orm/libsql";
import { migrate as drizzleMigrate } from "drizzle-orm/libsql/migrator";
import { type Client, createClient } from "@libsql/client";
import * as schema from "./schema.ts";
import { Pool } from "./pool.ts";

export type OrmDb = ReturnType<typeof drizzle<typeof schema>>;

export interface Db {
  db: OrmDb;
  client: Client;
  clients: Client[];
  pool: Pool<OrmDb>;
  url: string;
  close: () => void;
}

export interface CreateDbOptions {
  authToken?: string;
  poolSize?: number;
}

/**
 * Open a libSQL/SQLite database with a bounded connection pool (Bonus 6B)
 * and optional authToken for hosted libSQL / Turso (Bonus 19).
 */
export function createDb(url: string, options: CreateDbOptions = {}): Db {
  const isMemory = url === ":memory:" || url.includes(":memory:");
  const poolSize = isMemory ? 1 : Math.max(1, options.poolSize ?? 4);

  const clients: Client[] = [];
  const orms: OrmDb[] = [];
  for (let i = 0; i < poolSize; i++) {
    const c = createClient({
      url,
      ...(options.authToken ? { authToken: options.authToken } : {}),
    });
    clients.push(c);
    orms.push(drizzle(c, { schema }));
  }

  return {
    db: orms[0],
    client: clients[0],
    clients,
    pool: new Pool<OrmDb>(orms),
    url,
    close: () => {
      for (const c of clients) {
        c.close();
      }
    },
  };
}

/**
 * Apply Drizzle Kit migrations from ./drizzle (Bonus 1) and configure SQLite
 * WAL mode + busy_timeout on local file connections (Bonus 6B).
 */
export async function migrate(database: Db, migrationsFolder = "./drizzle") {
  const isLocalFile = database.url.startsWith("file:") &&
    !database.url.includes(":memory:");

  if (isLocalFile) {
    // Enable WAL once on the primary client, then set busy_timeout on every pooled client.
    await database.client.execute("PRAGMA journal_mode = WAL");
    for (const c of database.clients) {
      await c.execute("PRAGMA busy_timeout = 5000");
    }
  }

  await drizzleMigrate(database.db, { migrationsFolder });
}
