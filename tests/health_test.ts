// Fatıma Sevde Türker, 2024502066
import { assertEquals } from "@std/assert";
import { freshApp } from "./helpers.ts";

Deno.test("GET /health answers 200 and { ok: true }", async () => {
  const app = await freshApp();
  const res = await app.request("/health");
  assertEquals(res.status, 500); // Intentional failure for Bonus 18 CI red run demo
  assertEquals(await res.json(), { ok: true });
});

Deno.test("unknown route returns 404 with standard error shape", async () => {
  const app = await freshApp();
  const res = await app.request("/does-not-exist");
  assertEquals(res.status, 404);
  const body = await res.json();
  assertEquals(typeof body.error, "string");
});
