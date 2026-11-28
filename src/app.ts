// Fatıma Sevde Türker, 2024502066
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { HTTPException } from "hono/http-exception";
import { and, count, desc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import type { Db, OrmDb } from "./db.ts";
import { type Role, tasks, users } from "./schema.ts";
import {
  checkPassword,
  type Env,
  hashPassword,
  requireAuth,
  requireRole,
  signToken,
  verifyToken,
} from "./auth.ts";
import { type AppConfig, parseConfig } from "./config.ts";
import { LoginRateLimiter } from "./rate_limit.ts";
import { TaskCache } from "./cache.ts";
import { WsHub } from "./ws.ts";

const ErrorSchema = z.object({
  error: z.string(),
  issues: z.array(z.unknown()).optional(),
  requestId: z.string().optional(),
});

const CredentialsSchema = z.object({
  email: z.email().openapi({ example: "demo@example.com" }),
  password: z.string().min(8).openapi({ example: "demo12345" }),
});

const UserPublicSchema = z.object({
  id: z.number().int(),
  email: z.string(),
  role: z.enum(["user", "admin"]),
  createdAt: z.number().int().optional(),
});

const TaskSchema = z.object({
  id: z.number().int(),
  userId: z.number().int(),
  title: z.string(),
  description: z.string().nullable(),
  category: z.enum(["study", "work", "personal", "other"]),
  status: z.enum(["todo", "in-progress", "done"]),
  priority: z.enum(["low", "medium", "high"]),
  dueDate: z.string().nullable(),
  deletedAt: z.number().int().nullable(),
  attachment: z.string().nullable(),
  attachmentType: z.string().nullable(),
  createdAt: z.number().int(),
});

const TaskBodySchema = z.object({
  title: z.string().trim().min(1).max(100).openapi({ example: "Submit Assignment 5" }),
  description: z.string().trim().max(500).nullable().optional().openapi({
    example: "Double check README and curl outputs",
  }),
  category: z.enum(["study", "work", "personal", "other"]).default("personal"),
  status: z.enum(["todo", "in-progress", "done"]).default("todo"),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
  dueDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .nullable()
    .optional()
    .openapi({ example: "2026-12-15" }),
});

const ListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(["todo", "in-progress", "done"]).optional(),
  priority: z.enum(["low", "medium", "high"]).optional(),
  category: z.enum(["study", "work", "personal", "other"]).optional(),
});

const IdParamSchema = z.object({
  id: z.string().openapi({ param: { name: "id", in: "path" }, example: "1" }),
});

const TaskIdSchema = z.coerce.number().int().positive();

const MAX_UPLOAD_BYTES = 1_000_000;
const ALLOWED_MIME_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
};

const ownActiveTask = (id: number, userId: number) =>
  and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt));

const SWAGGER_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Tasks API — OpenAPI Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      window.ui = SwaggerUIBundle({
        url: "/openapi.json",
        dom_id: "#swagger-ui",
        persistAuthorization: true,
      });
    </script>
  </body>
</html>`;

export interface AppOptions {
  config?: Partial<AppConfig>;
  logger?: (line: string) => void;
  kv?: Deno.Kv;
  rateLimiter?: LoginRateLimiter;
  wsHub?: WsHub;
  /** Optional hook invoked whenever GET /api/tasks/:id reads from the database (cache miss). */
  onTaskDbRead?: () => void;
  /** Optional hook executed inside the registration transaction (used to test rollback). */
  onRegisterInTx?: (
    tx: Parameters<Parameters<OrmDb["transaction"]>[0]>[0],
    userId: number,
  ) => Promise<void>;
}

/** Build the whole application around a database, so tests can give it their own. */
export function createApp(database: Db, options: AppOptions = {}) {
  const baseConfig = parseConfig({
    PORT: options.config?.PORT !== undefined ? String(options.config.PORT) : undefined,
    DATABASE_URL: options.config?.DATABASE_URL,
    DATABASE_AUTH_TOKEN: options.config?.DATABASE_AUTH_TOKEN,
    JWT_SECRET: options.config?.JWT_SECRET ?? Deno.env.get("JWT_SECRET"),
    APP_ENV: options.config?.APP_ENV ?? "test",
    ADMIN_EMAIL: options.config?.ADMIN_EMAIL ?? Deno.env.get("ADMIN_EMAIL"),
    POOL_SIZE: options.config?.POOL_SIZE !== undefined
      ? String(options.config.POOL_SIZE)
      : undefined,
    UPLOAD_DIR: options.config?.UPLOAD_DIR,
  });

  const log = options.logger ?? ((line: string) => console.log(line));
  const rateLimiter = options.rateLimiter ?? new LoginRateLimiter();
  const wsHub = options.wsHub ?? new WsHub();
  const cache = options.kv ? new TaskCache(options.kv) : null;

  const app = new OpenAPIHono<Env>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          {
            error: "validation failed",
            issues: result.error.issues,
            requestId: c.get("requestId"),
          },
          400,
        );
      }
    },
  });

  // Bonus 10: structured JSON logging and x-request-id on every response.
  app.use("*", async (c, next) => {
    const requestId = crypto.randomUUID();
    c.set("requestId", requestId);
    const start = performance.now();
    await next();
    try {
      c.res.headers.set("x-request-id", requestId);
    } catch {
      // Upgraded WebSocket (101) responses have immutable headers.
    }
    log(
      JSON.stringify({
        requestId,
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - start),
      }),
    );
  });

  // Bonus 8: OpenAPI Bearer security scheme & Swagger UI page.
  app.openAPIRegistry.registerComponent("securitySchemes", "Bearer", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  const healthRoute = createRoute({
    method: "get",
    path: "/health",
    tags: ["Health"],
    summary: "Basic health check",
    responses: {
      200: {
        description: "Service is up",
        content: {
          "application/json": { schema: z.object({ ok: z.boolean() }) },
        },
      },
    },
  });
  app.openapi(healthRoute, (c) => c.json({ ok: true }, 200));

  const healthzRoute = createRoute({
    method: "get",
    path: "/healthz",
    tags: ["Health"],
    summary: "Liveness probe (Bonus 11)",
    responses: {
      200: {
        description: "Process is alive",
        content: {
          "application/json": {
            schema: z.object({ ok: z.boolean(), status: z.string() }),
          },
        },
      },
    },
  });
  app.openapi(healthzRoute, (c) => c.json({ ok: true, status: "alive" }, 200));

  const readyzRoute = createRoute({
    method: "get",
    path: "/readyz",
    tags: ["Health"],
    summary: "Readiness probe checking database connectivity (Bonus 11)",
    responses: {
      200: {
        description: "Database is reachable",
        content: {
          "application/json": { schema: z.object({ ready: z.boolean() }) },
        },
      },
      503: {
        description: "Database is unavailable",
        content: {
          "application/json": {
            schema: z.object({
              ready: z.boolean(),
              error: z.string(),
              requestId: z.string().optional(),
            }),
          },
        },
      },
    },
  });
  app.openapi(readyzRoute, async (c) => {
    try {
      await database.pool.use((db) => db.run(sql`SELECT 1`));
      return c.json({ ready: true }, 200);
    } catch {
      return c.json(
        { ready: false, error: "database not ready", requestId: c.get("requestId") },
        503,
      );
    }
  });

  // Bonus 13: authenticated WebSocket endpoint for live per-user task updates.
  app.get("/ws", async (c) => {
    const token = c.req.query("token") ?? "";
    const payload = await verifyToken(token, baseConfig.JWT_SECRET);
    if (payload === null) {
      return c.json({ error: "unauthorized", requestId: c.get("requestId") }, 401);
    }
    const { socket, response } = Deno.upgradeWebSocket(c.req.raw);
    socket.onopen = () => wsHub.add(payload.userId, socket);
    socket.onclose = () => wsHub.remove(payload.userId, socket);
    socket.onerror = () => wsHub.remove(payload.userId, socket);
    return response;
  });

  const registerRoute = createRoute({
    method: "post",
    path: "/auth/register",
    tags: ["Auth"],
    summary: "Register a new user and create a welcome task in one transaction",
    request: {
      body: {
        content: { "application/json": { schema: CredentialsSchema } },
      },
    },
    responses: {
      201: {
        description: "User registered",
        content: { "application/json": { schema: UserPublicSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      409: {
        description: "Email already registered",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(registerRoute, async (c) => {
    const parsed = c.req.valid("json");
    const email = parsed.email.toLowerCase();

    const existing = await database.pool.use(async (db) => {
      const [row] = await db.select({ id: users.id }).from(users).where(
        eq(users.email, email),
      );
      return row;
    });
    if (existing) {
      return c.json(
        { error: "email already registered", requestId: c.get("requestId") },
        409,
      );
    }

    const passwordHash = await hashPassword(parsed.password);
    const assignedRole: Role =
      baseConfig.ADMIN_EMAIL && email === baseConfig.ADMIN_EMAIL.toLowerCase()
        ? "admin"
        : "user";

    const created = await database.pool.use((db) =>
      db.transaction(async (tx) => {
        const [user] = await tx
          .insert(users)
          .values({ email, passwordHash, role: assignedRole })
          .returning({ id: users.id, email: users.email, role: users.role });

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

  const loginRoute = createRoute({
    method: "post",
    path: "/auth/login",
    tags: ["Auth"],
    summary: "Log in and receive a signed JWT (rate-limited after 5 failures)",
    request: {
      body: {
        content: { "application/json": { schema: CredentialsSchema } },
      },
    },
    responses: {
      200: {
        description: "Login succeeded",
        content: { "application/json": { schema: z.object({ token: z.string() }) } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Invalid email or password",
        content: { "application/json": { schema: ErrorSchema } },
      },
      429: {
        description: "Too many failed login attempts",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(loginRoute, async (c) => {
    const parsed = c.req.valid("json");
    const email = parsed.email.toLowerCase();

    // Bonus 15: check rate limit before verifying credentials.
    const limitStatus = rateLimiter.check(email);
    if (limitStatus.blocked) {
      c.header("Retry-After", String(limitStatus.retryAfterSeconds));
      return c.json(
        {
          error: "too many failed login attempts, try again later",
          requestId: c.get("requestId"),
        },
        429,
      );
    }

    const user = await database.pool.use(async (db) => {
      const [row] = await db.select().from(users).where(eq(users.email, email));
      return row;
    });
    if (!user || !(await checkPassword(parsed.password, user.passwordHash))) {
      rateLimiter.recordFailure(email);
      return c.json(
        { error: "invalid email or password", requestId: c.get("requestId") },
        401,
      );
    }

    rateLimiter.clear(email);
    const token = await signToken(user.id, user.role, {
      secret: baseConfig.JWT_SECRET,
    });
    return c.json({ token }, 200);
  });

  app.use("/api/*", requireAuth(baseConfig.JWT_SECRET));
  app.use("/api/admin/*", requireRole("admin"));

  const adminUsersRoute = createRoute({
    method: "get",
    path: "/api/admin/users",
    tags: ["Admin"],
    summary: "List all users (admin role required — Bonus 9)",
    security: [{ Bearer: [] }],
    responses: {
      200: {
        description: "All registered users without password hashes",
        content: {
          "application/json": {
            schema: z.object({ users: z.array(UserPublicSchema) }),
          },
        },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      403: {
        description: "Forbidden (non-admin role)",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(adminUsersRoute, async (c) => {
    const list = await database.pool.use((db) =>
      db
        .select({
          id: users.id,
          email: users.email,
          role: users.role,
          createdAt: users.createdAt,
        })
        .from(users)
    );
    return c.json({ users: list }, 200);
  });

  const summaryRoute = createRoute({
    method: "get",
    path: "/api/me/summary",
    tags: ["Tasks"],
    summary: "Return task counts grouped by status in one query (Bonus 3)",
    security: [{ Bearer: [] }],
    responses: {
      200: {
        description: "Task counts per status",
        content: {
          "application/json": {
            schema: z.object({
              todo: z.number().int(),
              "in-progress": z.number().int(),
              done: z.number().int(),
              total: z.number().int(),
            }),
          },
        },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(summaryRoute, async (c) => {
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
    return c.json(summary, 200);
  });

  const listTasksRoute = createRoute({
    method: "get",
    path: "/api/tasks",
    tags: ["Tasks"],
    summary: "List your active tasks with pagination and filters",
    security: [{ Bearer: [] }],
    request: { query: ListQuerySchema },
    responses: {
      200: {
        description: "Paginated tasks",
        content: {
          "application/json": {
            schema: z.object({
              items: z.array(TaskSchema),
              page: z.number().int(),
              limit: z.number().int(),
              total: z.number().int(),
            }),
          },
        },
      },
      400: {
        description: "Invalid query parameters",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(listTasksRoute, async (c) => {
    const userId = c.get("userId");
    const { page, limit, status, priority, category } = c.req.valid("query");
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

    return c.json({ items, page, limit, total }, 200);
  });

  const createTaskRoute = createRoute({
    method: "post",
    path: "/api/tasks",
    tags: ["Tasks"],
    summary: "Create a new task",
    security: [{ Bearer: [] }],
    request: {
      body: { content: { "application/json": { schema: TaskBodySchema } } },
    },
    responses: {
      201: {
        description: "Task created",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(createTaskRoute, async (c) => {
    const parsed = c.req.valid("json");
    const userId = c.get("userId");

    const created = await database.pool.use(async (db) => {
      const [row] = await db
        .insert(tasks)
        .values({
          userId,
          title: parsed.title,
          description: parsed.description ?? null,
          category: parsed.category,
          status: parsed.status,
          priority: parsed.priority,
          dueDate: parsed.dueDate ?? null,
        })
        .returning();
      return row;
    });

    wsHub.broadcast(userId, { type: "task.created", task: created });
    return c.json(created, 201);
  });

  const getTaskRoute = createRoute({
    method: "get",
    path: "/api/tasks/{id}",
    tags: ["Tasks"],
    summary: "Get one task by id (cached for 60s in Deno KV — Bonus 16)",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task found",
        content: { "application/json": { schema: TaskSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(getTaskRoute, async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.valid("param").id);
    if (!parsedId.success) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const userId = c.get("userId");
    const taskId = parsedId.data;

    if (cache) {
      const cached = await cache.get(userId, taskId);
      if (cached) {
        return c.json(cached, 200);
      }
    }

    options.onTaskDbRead?.();
    const task = await database.pool.use(async (db) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(ownActiveTask(taskId, userId));
      return row;
    });

    if (!task) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    if (cache) {
      await cache.set(userId, taskId, task);
    }
    return c.json(task, 200);
  });

  const updateTaskRoute = createRoute({
    method: "put",
    path: "/api/tasks/{id}",
    tags: ["Tasks"],
    summary: "Update one task by id",
    security: [{ Bearer: [] }],
    request: {
      params: IdParamSchema,
      body: { content: { "application/json": { schema: TaskBodySchema } } },
    },
    responses: {
      200: {
        description: "Task updated",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Validation error",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(updateTaskRoute, async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.valid("param").id);
    if (!parsedId.success) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    const parsed = c.req.valid("json");
    const userId = c.get("userId");

    const updated = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({
          title: parsed.title,
          description: parsed.description ?? null,
          category: parsed.category,
          status: parsed.status,
          priority: parsed.priority,
          dueDate: parsed.dueDate ?? null,
        })
        .where(ownActiveTask(parsedId.data, userId))
        .returning();
      return row;
    });

    if (!updated) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    if (cache) await cache.invalidate(userId, parsedId.data);
    wsHub.broadcast(userId, { type: "task.updated", task: updated });
    return c.json(updated, 200);
  });

  const deleteTaskRoute = createRoute({
    method: "delete",
    path: "/api/tasks/{id}",
    tags: ["Tasks"],
    summary: "Soft-delete a task (Bonus 2)",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task soft-deleted",
        content: { "application/json": { schema: z.object({ ok: z.boolean() }) } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(deleteTaskRoute, async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.valid("param").id);
    if (!parsedId.success) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    const userId = c.get("userId");

    const deleted = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: Math.floor(Date.now() / 1000) })
        .where(ownActiveTask(parsedId.data, userId))
        .returning();
      return row;
    });

    if (!deleted) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    if (cache) await cache.invalidate(userId, parsedId.data);
    wsHub.broadcast(userId, { type: "task.deleted", task: deleted });
    return c.json({ ok: true }, 200);
  });

  const restoreTaskRoute = createRoute({
    method: "post",
    path: "/api/tasks/{id}/restore",
    tags: ["Tasks"],
    summary: "Restore a soft-deleted task (Bonus 2)",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Task restored",
        content: { "application/json": { schema: TaskSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found or not deleted",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(restoreTaskRoute, async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.valid("param").id);
    if (!parsedId.success) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    const userId = c.get("userId");

    const restored = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ deletedAt: null })
        .where(
          and(
            eq(tasks.id, parsedId.data),
            eq(tasks.userId, userId),
            isNotNull(tasks.deletedAt),
          ),
        )
        .returning();
      return row;
    });

    if (!restored) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    if (cache) await cache.invalidate(userId, parsedId.data);
    wsHub.broadcast(userId, { type: "task.restored", task: restored });
    return c.json(restored, 200);
  });

  const uploadAttachmentRoute = createRoute({
    method: "post",
    path: "/api/tasks/{id}/attachment",
    tags: ["Tasks"],
    summary: "Upload a PNG or JPEG attachment (max 1 MB) for a task (Bonus 12)",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Attachment saved",
        content: { "application/json": { schema: TaskSchema } },
      },
      400: {
        description: "Missing file field",
        content: { "application/json": { schema: ErrorSchema } },
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
      413: {
        description: "File larger than 1 MB",
        content: { "application/json": { schema: ErrorSchema } },
      },
      415: {
        description: "Unsupported media type",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(uploadAttachmentRoute, async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.valid("param").id);
    if (!parsedId.success) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const userId = c.get("userId");
    const existing = await database.pool.use(async (db) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(ownActiveTask(parsedId.data, userId));
      return row;
    });
    if (!existing) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const body = await c.req.parseBody().catch(() => ({} as Record<string, unknown>));
    const file = body["file"];
    if (!(file instanceof File)) {
      return c.json({ error: "file required", requestId: c.get("requestId") }, 400);
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      return c.json(
        { error: "file too large (max 1 MB)", requestId: c.get("requestId") },
        413,
      );
    }
    const ext = ALLOWED_MIME_TYPES[file.type];
    if (!ext) {
      return c.json(
        {
          error: "type not allowed (use image/png or image/jpeg)",
          requestId: c.get("requestId"),
        },
        415,
      );
    }

    await Deno.mkdir(baseConfig.UPLOAD_DIR, { recursive: true });
    const filename = `${crypto.randomUUID()}.${ext}`;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await Deno.writeFile(`${baseConfig.UPLOAD_DIR}/${filename}`, bytes);

    const updated = await database.pool.use(async (db) => {
      const [row] = await db
        .update(tasks)
        .set({ attachment: filename, attachmentType: file.type })
        .where(ownActiveTask(parsedId.data, userId))
        .returning();
      return row;
    });

    if (!updated) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }
    if (cache) await cache.invalidate(userId, parsedId.data);
    wsHub.broadcast(userId, { type: "task.updated", task: updated });
    return c.json(updated, 200);
  });

  const downloadAttachmentRoute = createRoute({
    method: "get",
    path: "/api/tasks/{id}/attachment",
    tags: ["Tasks"],
    summary: "Download the image attachment of a task (owner only — Bonus 12)",
    security: [{ Bearer: [] }],
    request: { params: IdParamSchema },
    responses: {
      200: {
        description: "Raw image bytes",
      },
      401: {
        description: "Unauthorized",
        content: { "application/json": { schema: ErrorSchema } },
      },
      404: {
        description: "Task or attachment not found",
        content: { "application/json": { schema: ErrorSchema } },
      },
    },
  });
  app.openapi(downloadAttachmentRoute, async (c) => {
    const parsedId = TaskIdSchema.safeParse(c.req.valid("param").id);
    if (!parsedId.success) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    const task = await database.pool.use(async (db) => {
      const [row] = await db
        .select()
        .from(tasks)
        .where(ownActiveTask(parsedId.data, c.get("userId")));
      return row;
    });
    if (!task || !task.attachment) {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    let bytes: Uint8Array;
    try {
      bytes = await Deno.readFile(`${baseConfig.UPLOAD_DIR}/${task.attachment}`);
    } catch {
      return c.json({ error: "not found", requestId: c.get("requestId") }, 404);
    }

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": task.attachmentType ?? "application/octet-stream",
      },
    });
  });

  app.doc("/openapi.json", {
    openapi: "3.0.0",
    info: {
      title: "Tasks API",
      version: "1.0.0",
      description:
        "MIS 233 Assignment 5 Tasks API built with Deno 2, Hono, Drizzle, SQLite, Zod, and OpenAPI.",
    },
  });

  app.get("/docs", (c) => c.html(SWAGGER_HTML));

  app.notFound((c) => c.json({ error: "not found", requestId: c.get("requestId") }, 404));
  app.onError((err, c) => {
    if (err instanceof HTTPException && err.status === 400) {
      return c.json(
        {
          error: "validation failed",
          issues: [{ path: [], message: err.message }],
          requestId: c.get("requestId"),
        },
        400,
      );
    }
    if (err instanceof SyntaxError) {
      return c.json(
        {
          error: "validation failed",
          issues: [{ path: [], message: "Invalid JSON body" }],
          requestId: c.get("requestId"),
        },
        400,
      );
    }
    console.error(err);
    return c.json({ error: "internal error", requestId: c.get("requestId") }, 500);
  });

  return app;
}
