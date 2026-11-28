// Fatıma Sevde Türker, 2024502066
import { assertEquals, assertExists } from "@std/assert";
import { createTask, freshApp, registerAndLogin } from "./helpers.ts";

Deno.test("GET /api/tasks without token returns 401", async () => {
  const app = await freshApp();
  const res = await app.request("/api/tasks");
  assertEquals(res.status, 401);
  const body = await res.json();
  assertExists(body.error);
});

Deno.test("POST, GET, PUT, DELETE /api/tasks work for the owner", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "owner@example.com");

  const { res: createRes, body: created } = await createTask(app, token, {
    title: "Finish MIS 233 assignment",
    description: "Complete Steps 1 to 10",
    category: "study",
    priority: "high",
    dueDate: "2026-12-15",
  });
  assertEquals(createRes.status, 201);
  assertEquals(created.title, "Finish MIS 233 assignment");
  assertEquals(created.status, "todo");
  assertEquals(created.priority, "high");
  assertEquals(created.category, "study");
  assertEquals(created.dueDate, "2026-12-15");
  assertExists(created.createdAt);

  const getRes = await app.request(`/api/tasks/${created.id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(getRes.status, 200);
  const fetched = await getRes.json();
  assertEquals(fetched.id, created.id);

  const putRes = await app.request(`/api/tasks/${created.id}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      title: "Finish MIS 233 assignment",
      status: "in-progress",
      priority: "high",
      category: "study",
      dueDate: "2026-12-20",
    }),
  });
  assertEquals(putRes.status, 200);
  const updated = await putRes.json();
  assertEquals(updated.status, "in-progress");
  assertEquals(updated.dueDate, "2026-12-20");

  const delRes = await app.request(`/api/tasks/${created.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(delRes.status, 200);
  assertEquals(await delRes.json(), { ok: true });

  const afterDel = await app.request(`/api/tasks/${created.id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(afterDel.status, 404);
});

Deno.test("another user cannot read, update, or delete someone else's task (404)", async () => {
  const app = await freshApp();
  const tokenA = await registerAndLogin(app, "alice@example.com");
  const tokenB = await registerAndLogin(app, "bob@example.com");

  const { body: taskA } = await createTask(app, tokenA, { title: "Alice private task" });

  const getRes = await app.request(`/api/tasks/${taskA.id}`, {
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assertEquals(getRes.status, 404);
  assertExists((await getRes.json()).error);

  const putRes = await app.request(`/api/tasks/${taskA.id}`, {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${tokenB}`,
    },
    body: JSON.stringify({ title: "Hijacked" }),
  });
  assertEquals(putRes.status, 404);
  assertExists((await putRes.json()).error);

  const delRes = await app.request(`/api/tasks/${taskA.id}`, {
    method: "DELETE",
    headers: { authorization: `Bearer ${tokenB}` },
  });
  assertEquals(delRes.status, 404);
  assertExists((await delRes.json()).error);
});

Deno.test("POST /api/tasks with invalid status or empty title returns 400", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "val@example.com");

  const badStatus = await createTask(app, token, {
    title: "Valid title",
    status: "archived",
  });
  assertEquals(badStatus.res.status, 400);
  assertEquals(badStatus.body.error, "validation failed");
  assertEquals(Array.isArray(badStatus.body.issues), true);

  const emptyTitle = await createTask(app, token, { title: "" });
  assertEquals(emptyTitle.res.status, 400);
  assertEquals(emptyTitle.body.error, "validation failed");
});

Deno.test("GET /api/tasks supports pagination, filtering, and rejects bad query (400)", async () => {
  const app = await freshApp();
  const token = await registerAndLogin(app, "pager@example.com");

  // Registration automatically adds 1 welcome task (status: todo).
  await createTask(app, token, { title: "Task 1", status: "todo" });
  await createTask(app, token, { title: "Task 2", status: "done" });
  await createTask(app, token, { title: "Task 3", status: "todo" });
  // Total tasks for user = 4 (Welcome + Task 1 + Task 2 + Task 3).

  const page2Res = await app.request("/api/tasks?page=2&limit=2", {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(page2Res.status, 200);
  const page2 = await page2Res.json();
  assertEquals(page2.page, 2);
  assertEquals(page2.limit, 2);
  assertEquals(page2.total, 4);
  assertEquals(page2.items.length, 2);

  const doneRes = await app.request("/api/tasks?status=done", {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(doneRes.status, 200);
  const doneBody = await doneRes.json();
  assertEquals(doneBody.total, 1);
  assertEquals(doneBody.items[0].title, "Task 2");

  const badQuery = await app.request("/api/tasks?limit=1000", {
    headers: { authorization: `Bearer ${token}` },
  });
  assertEquals(badQuery.status, 400);
  const badBody = await badQuery.json();
  assertEquals(badBody.error, "validation failed");
});
