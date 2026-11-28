// Fatıma Sevde Türker, 2024502066
import {
  assertEquals,
  assertExists,
  assertNotEquals,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { createApp } from "../src/app.ts";
import { signToken } from "../src/auth.ts";
import { parseConfig } from "../src/config.ts";
import { createTask, freshApp, freshDb, registerAndLogin } from "./helpers.ts";

Deno.test("Bonus 7: JWT rejects tampered, expired, and wrong-secret tokens (401)", async () => {
  const secret = "unit-test-jwt-secret-12345";
  const app = await freshApp({ config: { JWT_SECRET: secret } });
  const token = await registerAndLogin(app, "jwt@example.com");

  // Tamper with a middle signature character (avoiding the final Base64URL char's 2 unused padding bits).
  const idx = token.length - 10;
  const replacement = token[idx] === "A" ? "B" : "A";
  const tampered = token.slice(0, idx) + replacement + token.slice(idx + 1);
  const tamperedRes = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${tampered}` },
  });
  assertEquals(tamperedRes.status, 401);

  // Expired token (signed 10 seconds in the past).
  const expired = await signToken(1, "user", { secret, expiresIn: "-10s" });
  const expiredRes = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${expired}` },
  });
  assertEquals(expiredRes.status, 401);

  // Token signed with a different secret.
  const wrongSecret = await signToken(1, "user", {
    secret: "completely-different-secret-999",
  });
  const wrongSecretRes = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${wrongSecret}` },
  });
  assertEquals(wrongSecretRes.status, 401);
});

Deno.test("Bonus 8: /openapi.json lists routes + Bearer security and /docs serves Swagger UI", async () => {
  const app = await freshApp();

  const specRes = await app.request("/openapi.json");
  assertEquals(specRes.status, 200);
  const spec = await specRes.json();
  assertEquals(spec.openapi, "3.0.0");
  assertEquals(spec.components.securitySchemes.Bearer.scheme, "bearer");
  assertExists(spec.paths["/auth/register"]);
  assertExists(spec.paths["/auth/login"]);
  assertExists(spec.paths["/api/tasks"]);
  assertExists(spec.paths["/api/tasks/{id}"]);
  assertExists(spec.paths["/api/tasks/{id}/restore"]);
  assertExists(spec.paths["/api/me/summary"]);
  assertExists(spec.paths["/api/admin/users"]);
  assertExists(spec.paths["/api/tasks/{id}/attachment"]);
  assertExists(spec.paths["/healthz"]);
  assertExists(spec.paths["/readyz"]);
  // Verify error responses are documented on task routes
  assertExists(spec.paths["/api/tasks/{id}"].put.responses["400"]);
  assertExists(spec.paths["/api/tasks/{id}"].put.responses["401"]);
  assertExists(spec.paths["/api/tasks/{id}"].put.responses["404"]);

  const docsRes = await app.request("/docs");
  assertEquals(docsRes.status, 200);
  const html = await docsRes.text();
  assertStringIncludes(html, "SwaggerUIBundle");
  assertStringIncludes(html, "/openapi.json");
});

Deno.test("Bonus 9: RBAC enforces 401 (no token), 403 (user), and 200 (admin)", async () => {
  const app = await freshApp({
    config: { ADMIN_EMAIL: "boss@example.com" },
  });

  // No token -> 401
  const anonRes = await app.request("/api/admin/users");
  assertEquals(anonRes.status, 401);

  // Normal user -> 403
  const userToken = await registerAndLogin(app, "regular@example.com");
  const userRes = await app.request("/api/admin/users", {
    headers: { authorization: `Bearer ${userToken}` },
  });
  assertEquals(userRes.status, 403);
  assertEquals((await userRes.json()).error, "forbidden");

  // Admin user -> 200
  const adminToken = await registerAndLogin(app, "boss@example.com");
  const adminRes = await app.request("/api/admin/users", {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  assertEquals(adminRes.status, 200);
  const body = await adminRes.json();
  assertEquals(body.users.length, 2);
  assertEquals("passwordHash" in body.users[0], false);
});

Deno.test("Bonus 10: structured JSON logs, x-request-id header, error body id, no secret leaks", async () => {
  const logs: string[] = [];
  const secretPassword = "SuperSecretPassword!999";
  const app = await freshApp({
    logger: (line) => logs.push(line),
  });

  const token = await registerAndLogin(app, "logger@example.com", secretPassword);

  const okRes = await app.request("/api/tasks", {
    headers: { authorization: `Bearer ${token}` },
  });
  const headerId = okRes.headers.get("x-request-id");
  assertExists(headerId);

  const notFoundRes = await app.request("/missing-route-check");
  assertEquals(notFoundRes.status, 404);
  const nfHeaderId = notFoundRes.headers.get("x-request-id");
  const nfBody = await notFoundRes.json();
  assertExists(nfHeaderId);
  assertEquals(nfBody.requestId, nfHeaderId);

  // Verify every log line is valid JSON and never contains passwords or tokens.
  assertEquals(logs.length >= 4, true);
  for (const line of logs) {
    const parsed = JSON.parse(line);
    assertExists(parsed.requestId);
    assertExists(parsed.method);
    assertExists(parsed.path);
    assertExists(parsed.status);
    assertEquals(typeof parsed.ms, "number");
    assertEquals(line.includes(secretPassword), false);
    assertEquals(line.includes(token), false);
  }
});

Deno.test("Bonus 11: /healthz, /readyz (200 and 503), and config validation", async () => {
  const db = await freshDb();
  const app = createApp(db);

  const healthz = await app.request("/healthz");
  assertEquals(healthz.status, 200);
  assertEquals((await healthz.json()).ok, true);

  const readyOk = await app.request("/readyz");
  assertEquals(readyOk.status, 200);
  assertEquals(await readyOk.json(), { ready: true });

  // Close the DB connections so SELECT 1 fails and /readyz returns 503.
  db.close();
  const readyFail = await app.request("/readyz");
  assertEquals(readyFail.status, 503);
  const failBody = await readyFail.json();
  assertEquals(failBody.ready, false);

  // Config validation rejects production with default secret and bad PORT.
  assertThrows(
    () => parseConfig({ APP_ENV: "production", JWT_SECRET: "dev-secret" }),
    Error,
    "JWT_SECRET",
  );
  assertThrows(
    () => parseConfig({ PORT: "not-a-port" }),
    Error,
    "PORT",
  );
  const validProd = parseConfig({
    APP_ENV: "production",
    JWT_SECRET: "a-very-strong-production-secret-key",
    PORT: "9000",
  });
  assertEquals(validProd.PORT, 9000);
  assertEquals(validProd.APP_ENV, "production");
});

Deno.test("Bonus 12: file upload validates 400/413/415 and serves PNG only to owner", async () => {
  const uploadDir = await Deno.makeTempDir({ prefix: "tasks-uploads-" });
  try {
    const app = await freshApp({ config: { UPLOAD_DIR: uploadDir } });
    const tokenA = await registerAndLogin(app, "uploader@example.com");
    const tokenB = await registerAndLogin(app, "other@example.com");
    const { body: task } = await createTask(app, tokenA, { title: "Task with photo" });

    // 400: missing file
    const emptyForm = new FormData();
    const res400 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: emptyForm,
    });
    assertEquals(res400.status, 400);

    // 413: file larger than 1 MB
    const bigForm = new FormData();
    bigForm.append(
      "file",
      new File([new Uint8Array(1_000_001)], "big.png", { type: "image/png" }),
    );
    const res413 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: bigForm,
    });
    assertEquals(res413.status, 413);

    // 415: disallowed content type
    const badTypeForm = new FormData();
    badTypeForm.append(
      "file",
      new File(["hello"], "note.txt", { type: "text/plain" }),
    );
    const res415 = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: badTypeForm,
    });
    assertEquals(res415.status, 415);

    // 200: valid PNG upload
    const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3]);
    const okForm = new FormData();
    okForm.append(
      "file",
      new File([pngBytes], "../../evil.png", { type: "image/png" }),
    );
    const resOk = await app.request(`/api/tasks/${task.id}/attachment`, {
      method: "POST",
      headers: { authorization: `Bearer ${tokenA}` },
      body: okForm,
    });
    assertEquals(resOk.status, 200);
    const updated = await resOk.json();
    assertExists(updated.attachment);
    assertNotEquals(updated.attachment, "../../evil.png");
    assertEquals(updated.attachment.endsWith(".png"), true);

    // Owner downloads exact bytes with image/png
    const dlOwner = await app.request(`/api/tasks/${task.id}/attachment`, {
      headers: { authorization: `Bearer ${tokenA}` },
    });
    assertEquals(dlOwner.status, 200);
    assertEquals(dlOwner.headers.get("content-type"), "image/png");
    const downloadedBytes = new Uint8Array(await dlOwner.arrayBuffer());
    assertEquals(downloadedBytes, pngBytes);

    // Another user cannot download it (404)
    const dlOther = await app.request(`/api/tasks/${task.id}/attachment`, {
      headers: { authorization: `Bearer ${tokenB}` },
    });
    assertEquals(dlOther.status, 404);
  } finally {
    await Deno.remove(uploadDir, { recursive: true }).catch(() => {});
  }
});
