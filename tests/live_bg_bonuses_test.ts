// Fatıma Sevde Türker, 2024502066
import { assertEquals, assertExists } from "@std/assert";
import { createApp } from "../src/app.ts";
import { purgeOldDone } from "../src/jobs.ts";
import { LoginRateLimiter } from "../src/rate_limit.ts";
import { tasks, users } from "../src/schema.ts";
import { WsHub } from "../src/ws.ts";
import { createTask, freshApp, freshDb, registerAndLogin } from "./helpers.ts";

Deno.test("Bonus 13: WebSocket rejects missing/bad token with 401 and broadcasts events only to owner", async () => {
  const db = await freshDb();
  const wsHub = new WsHub();
  const app = createApp(db, { wsHub, logger: () => {} });

  // Missing and invalid tokens both return 401 before upgrading.
  const noToken = await app.request("/ws");
  assertEquals(noToken.status, 401);
  const badToken = await app.request("/ws?token=invalid.jwt.token");
  assertEquals(badToken.status, 401);

  const tokenA = await registerAndLogin(app, "ws-a@example.com");
  const tokenB = await registerAndLogin(app, "ws-b@example.com");

  // Attach two simulated open sockets (one for user 1, one for user 2) to verify per-user routing.
  const receivedA: string[] = [];
  const receivedB: string[] = [];
  const fakeSocketA = {
    readyState: WebSocket.OPEN,
    send: (data: string) => receivedA.push(data),
  } as unknown as WebSocket;
  const fakeSocketB = {
    readyState: WebSocket.OPEN,
    send: (data: string) => receivedB.push(data),
  } as unknown as WebSocket;

  wsHub.add(1, fakeSocketA);
  wsHub.add(2, fakeSocketB);

  const { body: created } = await createTask(app, tokenA, { title: "Live sync task" });
  assertEquals(receivedA.length, 1);
  assertEquals(receivedB.length, 0);
  const createdEvent = JSON.parse(receivedA[0]);
  assertEquals(createdEvent.type, "task.created");
  assertEquals(createdEvent.task.id, created.id);

  await app.request(`/api/tasks/${created.id}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${tokenA}`,
    },
    body: JSON.stringify({ title: "Live sync updated", status: "in-progress" }),
  });
  assertEquals(receivedA.length, 2);
  assertEquals(JSON.parse(receivedA[1]).type, "task.updated");
  assertEquals(receivedB.length, 0);

  await app.request(`/api/tasks/${created.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${tokenA}` },
  });
  assertEquals(receivedA.length, 3);
  assertEquals(JSON.parse(receivedA[2]).type, "task.deleted");
  assertEquals(receivedB.length, 0);

  // Also ensure User B's task triggers User B's socket, not User A's.
  await createTask(app, tokenB, { title: "User B task" });
  assertEquals(receivedA.length, 3);
  assertEquals(receivedB.length, 1);

  wsHub.remove(1, fakeSocketA);
  wsHub.remove(2, fakeSocketB);
  assertEquals(wsHub.connectionCount(), 0);
  db.close();
});

Deno.test("Bonus 14: purgeOldDone removes only done tasks older than 30 days and is idempotent", async () => {
  const db = await freshDb();
  const [user] = await db.db
    .insert(users)
    .values({ email: "cron@example.com", passwordHash: "hash" })
    .returning();

  const now = Math.floor(Date.now() / 1000);
  const oldTs = now - 45 * 86_400; // 45 days ago
  const recentTs = now - 5 * 86_400; // 5 days ago

  await db.db.insert(tasks).values([
    { userId: user.id, title: "Old done 1", status: "done", createdAt: oldTs },
    { userId: user.id, title: "Old done 2", status: "done", createdAt: oldTs },
    { userId: user.id, title: "Recent done", status: "done", createdAt: recentTs },
    { userId: user.id, title: "Old todo", status: "todo", createdAt: oldTs },
  ]);

  const removedFirst = await purgeOldDone(db, 30, now);
  assertEquals(removedFirst, 2);

  const remaining = await db.db.select().from(tasks);
  assertEquals(remaining.length, 2);
  assertEquals(
    remaining.map((t) => t.title).sort(),
    ["Old todo", "Recent done"],
  );

  // Idempotent: second run removes 0 rows
  const removedSecond = await purgeOldDone(db, 30, now);
  assertEquals(removedSecond, 0);
  db.close();
});

Deno.test("Bonus 15: login rate limit returns 429 + Retry-After after 5 failures and resets after window", async () => {
  let fakeNow = 1_000_000;
  const rateLimiter = new LoginRateLimiter({
    maxFailures: 5,
    windowMs: 60_000,
    now: () => fakeNow,
  });
  const app = await freshApp({ rateLimiter, logger: () => {} });

  await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "limited@example.com", password: "correctpassword" }),
  });

  // 5 failed attempts -> 401 each
  for (let i = 0; i < 5; i++) {
    const res = await app.request("/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "limited@example.com", password: "wrongpassword" }),
    });
    assertEquals(res.status, 401);
  }

  // 6th attempt -> 429 with Retry-After EVEN WITH the right password!
  const blocked = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "limited@example.com", password: "correctpassword" }),
  });
  assertEquals(blocked.status, 429);
  const retryAfter = Number(blocked.headers.get("retry-after"));
  assertEquals(retryAfter >= 1 && retryAfter <= 60, true);
  assertExists((await blocked.json()).error);

  // After the 60s window expires, login succeeds again
  fakeNow += 61_000;
  const ok = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "limited@example.com", password: "correctpassword" }),
  });
  assertEquals(ok.status, 200);
});

Deno.test("Bonus 16: Deno KV caches GET /api/tasks/:id, invalidates on change, and isolates users", async () => {
  const kv = await Deno.openKv(":memory:");
  const db = await freshDb();
  let dbReads = 0;

  try {
    const app = createApp(db, {
      kv,
      logger: () => {},
      onTaskDbRead: () => {
        dbReads++;
      },
    });

    const tokenA = await registerAndLogin(app, "cache-a@example.com");
    const tokenB = await registerAndLogin(app, "cache-b@example.com");
    const { body: created } = await createTask(app, tokenA, {
      title: "Original title",
    });

    // 1st GET: cache miss -> reads DB (dbReads becomes 1)
    const first = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assertEquals(first.status, 200);
    assertEquals((await first.json()).title, "Original title");
    assertEquals(dbReads, 1);

    // 2nd GET: cache hit -> does NOT hit DB (dbReads stays 1)
    const second = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assertEquals(second.status, 200);
    assertEquals((await second.json()).title, "Original title");
    assertEquals(dbReads, 1);

    // User isolation: User B requesting the same task id MUST get 404 (not User A's cached copy)
    const otherUser = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    assertEquals(otherUser.status, 404);
    assertEquals(dbReads, 2);

    // PUT invalidates cache -> next GET reads fresh title from DB
    const putRes = await app.request(`/api/tasks/${created.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ title: "Updated title", status: "in-progress" }),
    });
    assertEquals(putRes.status, 200);

    const afterPut = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assertEquals(afterPut.status, 200);
    assertEquals((await afterPut.json()).title, "Updated title");
    assertEquals(dbReads, 3);

    // DELETE invalidates cache -> next GET returns 404 (not stale cached task)
    const delRes = await app.request(`/api/tasks/${created.id}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assertEquals(delRes.status, 200);

    const afterDel = await app.request(`/api/tasks/${created.id}`, {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assertEquals(afterDel.status, 404);
  } finally {
    kv.close();
    db.close();
  }
});
