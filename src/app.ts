// Fatıma Sevde Türker, 2024502066
import { Hono } from "hono";
import { and, count, desc, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import type { Db, OrmDb } from "./db.ts";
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
  dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").nullable()
    .optional(),
});

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["todo", "in-progress", "done"]).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  category: z.enum(["study", "work", "personal", "other"]).optional(),
});

const TaskIdSchema = z.coerce.number().int().positive();

const ownActiveTask = (id: number, userId: number) =>
  and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt));

export interface AppOptions {
  /** Optional hook executed inside the registration transaction (used to test rollback). */
  onRegisterInTx?: (
    tx: Parameters<Parameters<OrmDb["transaction"]>[0]>[0],
    userId: number,
  ) => Promise<void>;
}

/** Build the whole application around a database, so tests can give it their own. */
export function createApp(database: Db, options: AppOptions = {}) {
  const app = new Hono<Env>();

  app.get("/health", (c) => c.json({ ok: true }));

  app.post("/auth/register", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const email = parsed.data.email.toLowerCase();
    const existing = await database.pool.use(async (db) => {
      const [row] = await db.select({ id: users.id }).from(users).where(
        eq(users.email, email),
      );
      return row;
    });
    if (existing) {
      return c.json({ error: "email already registered" }, 409);
    }

    const passwordHash = await hashPassword(parsed.data.password);
    // Bonus 2: create the user and their welcome task atomically in one transaction.
    const created = await database.pool.use((db) =>
      db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ email, passwordHash })
          .returning({ id: users.id, email: users.email });

        if (options.onRegisterInTx) {
          await options.onRegisterInTx(tx, user.id);
        }

        await tx.insert(tasks).values({
          userId: user.id,
          title: "Welcome to your Tasks API!",
          description:
            "Your account is ready. Try updating, filtering, or completing this task.",
          category: "personal",
          status: "todo",
          priority: "low",
        });

        return user;
      })
    );

    return c.json(created, 201);
  });

  app.post("/auth/login", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = CredentialsSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const email = parsed.data.email.toLowerCase();
    const user = await database.pool.use(async (db) => {
      const [row] = await db.select().from(users).where(eq(users.email, email));
      return row;
    });
    if (!user || !(await checkPassword(parsed.data.password, user.passwordHash))) {
      return c.json({ error: "invalid email or password" }, 401);
    }

    const token = await createSession(database, user.id);
    return c.json({ token }, 200);
  });

  app.use("/api/*", requireAuth(database));

  // Bonus 3: single GROUP BY query instead of N+1 queries.
  app.get("/api/me/summary", async (c) => {
    const userId = c.get("userId");
    const rows = await database.pool.use((db) =>
      db
        .select({ status: tasks.status, n: count() })
        .from(tasks)
        .where(and(eq(tasks.userId, userId), isNull(tasks.deletedAt)))
        .groupBy(tasks.status)
    );

    const summary = { todo: 0, "in-progress": 0, done: 0, total: 0 };
    for (const row of rows) {
      summary[row.status] = row.n;
      summary.total += row.n;
    }
    return c.json(summary);
  });

  app.get("/api/tasks", async (c) => {
    const parsed = ListQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const userId = c.get("userId");
    const { page, limit, status, priority, category } = parsed.data;
    const conditions = [eq(tasks.userId, userId), isNull(tasks.deletedAt)];
    if (status) conditions.push(eq(tasks.status, status));
    if (priority) conditions.push(eq(tasks.priority, priority));
    if (category) conditions.push(eq(tasks.category, category));
    const whereClause = and(...conditions);

    const { items, total } = await database.pool.use(async (db) => {
      const rows = await db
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

      return { items: rows, total: totalRow?.total ?? 0 };
    });

    return c.json({ items, page, limit, total });
  });

  app.post("/api/tasks", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = TaskBodySchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: "validation failed", issues: parsed.error.issues }, 400);
    }

    const userId = c.get("userId");
    const created = await database.pool.use(async (db) => {
      const [row] = await db
        .insert(tasks)
        .values({
          userId,
          title: parsed.data.title,
          description: parsed.data.description ?? null,
          category: parsed.data.category,
          status: parsed.data.status,
          priority: parsed.data.priority,
          dueDate: parsed.data.dueDate ?? null,
        })
        .returning();
      return row;
    });

    return c.json(created, 201);
  });

  app.get("/api/tasks/:id", async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: "not found" }, 404);
    }

    const task = await database.pool.use(async (db) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(ownActiveTask(parsedId.data, c.get("userId")));
      return row;
    });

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

    const updated = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({
          title: parsed.data.title,
          description: parsed.data.description ?? null,
          category: parsed.data.category,
          status: parsed.data.status,
          priority: parsed.data.priority,
          dueDate: parsed.data.dueDate ?? null,
        })
        .where(ownActiveTask(parsedId.data, c.get("userId")))
        .returning();
      return row;
    });

    return updated ? c.json(updated) : c.json({ error: "not found" }, 404);
  });

  // Bonus 2: soft delete marks deletedAt instead of removing the row.
  app.delete("/api/tasks/:id", async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: "not found" }, 404);
    }

    const deleted = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: Math.floor(Date.now() / 1000) })
        .where(ownActiveTask(parsedId.data, c.get("userId")))
        .returning({ id: tasks.id });
      return row;
    });

    return deleted ? c.json({ ok: true }) : c.json({ error: "not found" }, 404);
  });

  // Bonus 2: restore clears deletedAt on a previously soft-deleted task.
  app.post("/api/tasks/:id/restore", async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.param("id"));
    if (!parsedId.success) {
      return c.json({ error: "not found" }, 404);
    }

    const restored = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: null })
        .where(
          and(
            eq(tasks.id, parsedId.data),
            eq(tasks.userId, c.get("userId")),
            isNotNull(tasks.deletedAt),
          ),
        )
        .returning();
      return row;
    });

    return restored ? c.json(restored) : c.json({ error: "not found" }, 404);
  });

  app.notFound((c) => c.json({ error: "not found" }, 404));
  app.onError((err, c) => {
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  return app;
}
