// Fatıma Sevde Türker, 2024502066
import { type AppOptions, createApp } from "../src/app.ts";
import { createDb, type Db, migrate } from "../src/db.ts";

export type TestApp = ReturnType<typeof createApp>;

/**
 * Every test gets a fresh, empty database in its own temporary file.
 * (An in-memory database loses its tables after a transaction with libSQL,
 * so a temporary file is the safe choice.)
 */
export async function freshDb(): Promise<Db> {
  const file = await Deno.makeTempFile({ suffix: ".db" });
  const db = createDb(`file:${file}`);
  await migrate(db);
  return db;
}

export async function freshApp(options: AppOptions = {}) {
  const db = await freshDb();
  return createApp(db, options);
}

/** Register a user and return their auth token. */
export async function registerAndLogin(
  app: TestApp,
  email: string,
  password = "password123",
): Promise<string> {
  await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const res = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  return body.token;
}

/** Create a task for a logged-in user and return the parsed JSON response. */
export async function createTask(
  app: TestApp,
  token: string,
  payload: Record<string, unknown>,
) {
  const res = await app.request("/api/tasks", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
  });
  return { res, body: await res.json() };
}
