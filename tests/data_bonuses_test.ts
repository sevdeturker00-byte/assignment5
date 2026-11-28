// Fatıma Sevde Türker, 2024502066
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import { createApp } from "../src/app.ts";
import { Pool } from "../src/pool.ts";
import { users } from "../src/schema.ts";
import { seedDatabase } from "../scripts/seed.ts";
import { createTask, freshApp, freshDb, registerAndLogin } from "./helpers.ts";

Deno.test("Bonus 2: soft delete hides task from list and restore brings it back", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "soft@example.com");

  const { body: created } = await createTask(app, token, {
    title: "Recoverable task",
  });

  // Restore before deleting must answer 404.
  const restoreNotDeleted = await app.request(`/api/tasks/${created.id}/restore`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(restoreNotDeleted.status, 404);

  // Soft delete
  const delRes = await app.request(`/api/tasks/${created.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(delRes.status, 200);

  // Task no longer appears in list or single lookup
  const listAfterDel = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${token}` },
  });
  const listed = await listAfterDel.json();
  assertEquals(
    listed.items.some((t: { id: number }) => t.id === created.id),
    false,
  );

  // Restore clears deletedAt and makes it visible again
  const restoreRes = await app.request(`/api/tasks/${created.id}/restore`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(restoreRes.status, 200);
  const restored = await restoreRes.json();
  assertEquals(restored.id, created.id);
  assertEquals(restored.deletedAt, null);

  const getAfterRestore = await app.request(`/api/tasks/${created.id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(getAfterRestore.status, 200);
});

Deno.test("Bonus 2: registration transaction rolls back user when welcome task insert throws", async () => {
  const db = await freshDb();
  const app = createApp(db, {
    onRegisterInTx: () => {
      throw new Error("simulated failure inside registration transaction");
    },
  });

  const res = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "rollback@example.com", password: "password123" }),
  });
  assertEquals(res.status, 500);

  // Because the transaction rolled back, zero users remain in the database.
  const remainingUsers = await db.db.select().from(users);
  assertEquals(remainingUsers.length, 0);
  db.close();
});

Deno.test("Bonus 3: GET /api/me/summary returns accurate per-status counts", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "summary@example.com");

  // User starts with 1 welcome task (todo). Add 2 in-progress, 3 done, and 1 soft-deleted done.
  await createTask(app, token, { title: "IP 1", status: "in-progress" });
  await createTask(app, token, { title: "IP 2", status: "in-progress" });
  await createTask(app, token, { title: "Done 1", status: "done" });
  await createTask(app, token, { title: "Done 2", status: "done" });
  await createTask(app, token, { title: "Done 3", status: "done" });
  const { body: toDelete } = await createTask(app, token, {
    title: "Deleted done",
    status: "done",
  });
  await app.request(`/api/tasks/${toDelete.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });

  const res = await app.request("/api/me/summary", {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(res.status, 200);
  assertEquals(await res.json(), {
    todo: 1,
    "in-progress": 2,
    done: 3,
    total: 6,
  });
});

Deno.test("Bonus 4: migrated tasks table uses idx_tasks_user_status in EXPLAIN QUERY PLAN", async () => {
  const db = await freshDb();
  const plan = await db.client.execute({
    sql: "EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE user_id = ? AND status = ?",
    args: [1, "todo"],
  });
  const detail = plan.rows.map((r) => String(r.detail)).join(" ");
  assertStringIncludes(detail, "USING INDEX idx_tasks_user_status");
  db.close();
});

Deno.test("Bonus 5: seed script is idempotent and refuses production", async () => {
  const db = await freshDb();

  await assertRejects(
    () => seedDatabase(db, "production"),
    Error,
    "production",
  );

  const first = await seedDatabase(db, "development");
  assertEquals(first.usersInserted, 2);
  assertEquals(first.tasksInserted, 20);

  const second = await seedDatabase(db, "development");
  assertEquals(second.usersInserted, 0);
  assertEquals(second.tasksInserted, 0);
  db.close();
});

Deno.test("Bonus 6B: Pool limits 20 concurrent jobs to at most 3 at once and always releases", async () => {
  const pool = new Pool([1, 2, 3]);
  let active = 0;
  let maxActive = 0;
  let completed = 0;

  const jobs = Array.from({ length: 20 }, (_, i) =>
    pool.use(async (_conn) => {
      active++;
      if (active > maxActive) maxActive = active;
      await new Promise((r) => setTimeout(r, 5 + (i % 4) * 2));
      active--;
      completed++;
    }));

  await Promise.all(jobs);
  assertEquals(maxActive, 3);
  assertEquals(completed, 20);
  assertEquals(pool.idleCount, 3);

  // Verify release happens even when a callback throws
  await assertRejects(
    () =>
      pool.use(() => {
        throw new Error("boom");
      }),
    Error,
    "boom",
  );
  assertEquals(pool.idleCount, 3);
});
