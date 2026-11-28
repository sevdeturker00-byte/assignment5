// Fatıma Sevde Türker, 2024502066
import { Hono } from "hono";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db.ts";
import { tasks, users } from "./schema.ts";
import {
  checkPassword,
  createSession,
  type Env,
  hashPassword,
  requireAuth,
} from "./auth.ts";

const CredentialsSchema = z.object({
  email: z.email(),
  password: z.string().min(8),
});

const TaskBodySchema = z.object({
  title: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).nullable().optional(),
  category: z.enum(["study", "work", "personal", "other"]).default("personal"),
  status: z.enum(["todo", "in-progress", "done"]).default("todo"),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
});

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["todo", "in-progress", "done"]).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  category: z.enum(["study", "work", "personal", "other"]).optional(),
});

const TaskIdSchema = z.coerce.number().int().positive();

const ownTask = (id: number, userId: number) =>
  and(eq(tasks.id, id), eq(tasks.userId, userId));

/** Build the whole application around a database, so tests can give it their own. */
export function createApp(database: Db) {
  const { db } = database;
  const app = new Hono<Env>();

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/auth/register", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const email = parsed.data.email.toLowerCase();
    const [existing] = await db.select({ id: users.id }).from(users).where(
      eq(users.email, email),
    );
    if (existing) {
      return c.json({ error: "email already registered" }, 409);
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const [created] = await db
      .insert(users)
      .values({ email, passwordHash })
      .returning({ id: users.id, email: users.email });

    return c.json(created, 201);
  });

  app.post("/auth/login", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const email = parsed.data.email.toLowerCase();
    const [user] = await db.select().from(users).where(eq(users.email, email));
    if (!user || !(await checkPassword(parsed.data.password, user.passwordHash))) {
      return c.json({ error: "invalid email or password" }, 401);
    }

    const token = await createSession(database, user.id);
    return c.json({ token }, 200);
  });

  app.use("/api/*", requireAuth(database));

  app.get("/api/tasks", async (c) => {
    const parsed = ListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const userId = c.get("userId");
    const { page, limit, status, priority, category } = parsed.data;
    const conditions = [eq(tasks.userId, userId)];
    if (status) conditions.push(eq(tasks.status, status));
    if (priority) conditions.push(eq(tasks.priority, priority));
    if (category) conditions.push(eq(tasks.category, category));
    const whereClause = and(...conditions);

    const items = await db
      .select()
      .from(tasks)
      .where(whereClause)
      .orderBy(desc(tasks.id))
      .limit(limit)
      .offset((page - 1) * limit);

    const [totalRow] = await db
      .select({ total: count() })
      .from(tasks)
      .where(whereClause);

    return c.json({ items, page, limit, total: totalRow?.total ?? 0 });
  });

  app.post("/api/tasks", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = TaskBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const userId = c.get("userId");
    const [created] = await db
      .insert(tasks)
      .values({
        userId,
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        category: parsed.data.category,
        status: parsed.data.status,
        priority: parsed.data.priority,
      })
      .returning();

    return c.json(created, 201);
  });

  app.get("/api/tasks/:id", async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: "not found" }, 404);
    }

    const [task] = await db
      .select()
      .from(tasks)
      .where(ownTask(parsedId.data, c.get("userId")));

    return task ? c.json(task) : c.json({ error: "not found" }, 404);
  });

  app.put("/api/tasks/:id", async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: "not found" }, 404);
    }

    const body = await c.req.json().catch(() => ({}));
    const parsed = TaskBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const [updated] = await db
      .update(tasks)
      .set({
        title: parsed.data.title,
        description: parsed.data.description ?? null,
        category: parsed.data.category,
        status: parsed.data.status,
        priority: parsed.data.priority,
      })
      .where(ownTask(parsedId.data, c.get("userId")))
      .returning();

    return updated ? c.json(updated) : c.json({ error: "not found" }, 404);
  });

  app.delete("/api/tasks/:id", async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: "not found" }, 404);
    }

    const [deleted] = await db
      .delete(tasks)
      .where(ownTask(parsedId.data, c.get("userId")))
      .returning({ id: tasks.id });

    return deleted ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}
