// Fatıma Sevde Türker, 2024502066
import { assertEquals, assertExists } from "@std/assert";
import { freshApp } from "./helpers.ts";

Deno.test("register creates a user (201) without exposing passwordHash", async () => {
  const app = await freshApp();
  const res = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "sevde@example.com", password: "password123" }),
  });
  assertEquals(res.status, 201);
  const body = await res.json();
  assertEquals(body.email, "sevde@example.com");
  assertExists(body.id);
  assertEquals("passwordHash" in body, false);
  assertEquals("password" in body, false);
});

Deno.test("register with duplicate email returns 409", async () => {
  const app = await freshApp();
  const payload = JSON.stringify({ email: "dup@example.com", password: "password123" });
  await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  const res = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: payload,
  });
  assertEquals(res.status, 409);
  const body = await res.json();
  assertExists(body.error);
});

Deno.test("register with bad body returns 400 and issues array", async () => {
  const app = await freshApp();
  const res = await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "not-an-email", password: "short" }),
  });
  assertEquals(res.status, 400);
  const body = await res.json();
  assertEquals(body.error, "validation failed");
  assertEquals(Array.isArray(body.issues), true);
  assertEquals(body.issues.length >= 2, true);
});

Deno.test("login with valid credentials returns 200 and token", async () => {
  const app = await freshApp();
  await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "login@example.com", password: "password123" }),
  });
  const res = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "login@example.com", password: "password123" }),
  });
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(typeof body.token, "string");
  assertEquals(body.token.length > 10, true);
});

Deno.test("login with wrong password or wrong email gives identical 401 error", async () => {
  const app = await freshApp();
  await app.request("/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", password: "password123" }),
  });

  const wrongPass = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "user@example.com", password: "wrongpassword" }),
  });
  const wrongEmail = await app.request("/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "nobody@example.com", password: "password123" }),
  });

  assertEquals(wrongPass.status, 401);
  assertEquals(wrongEmail.status, 401);
  const bodyPass = await wrongPass.json();
  const bodyEmail = await wrongEmail.json();
  assertEquals(bodyPass.error, bodyEmail.error);
});
