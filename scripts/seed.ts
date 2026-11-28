// Fatıma Sevde Türker, 2024502066
import { count, eq } from "drizzle-orm";
import { createDb, type Db, migrate } from "../src/db.ts";
import { tasks, users } from "../src/schema.ts";
import { hashPassword } from "../src/auth.ts";

export interface SeedResult {
  usersInserted: number;
  tasksInserted: number;
}

const DEMO_USERS = [
  { email: "demo@example.com", password: "demo12345", role: "user" as const },
  { email: "admin@example.com", password: "admin12345", role: "admin" as const },
];

const DEMO_TASKS_FOR_USER = [
  {
    title: "Review MIS 233 lecture slides",
    category: "study" as const,
    status: "done" as const,
    priority: "high" as const,
    dueDate: "2026-12-01",
  },
  {
    title: "Design tasks database schema",
    category: "study" as const,
    status: "done" as const,
    priority: "high" as const,
    dueDate: "2026-12-02",
  },
  {
    title: "Write Zod validation schemas",
    category: "study" as const,
    status: "in-progress" as const,
    priority: "high" as const,
    dueDate: "2026-12-04",
  },
  {
    title: "Test pagination edge cases",
    category: "study" as const,
    status: "todo" as const,
    priority: "medium" as const,
    dueDate: "2026-12-06",
  },
  {
    title: "Prepare sprint demo notes",
    category: "work" as const,
    status: "in-progress" as const,
    priority: "medium" as const,
    dueDate: "2026-12-07",
  },
  {
    title: "Organize course bookmarks",
    category: "personal" as const,
    status: "todo" as const,
    priority: "low" as const,
    dueDate: null,
  },
  {
    title: "Buy notebook and pens",
    category: "personal" as const,
    status: "done" as const,
    priority: "low" as const,
    dueDate: null,
  },
  {
    title: "Practice SQL EXPLAIN plans",
    category: "study" as const,
    status: "todo" as const,
    priority: "high" as const,
    dueDate: "2026-12-08",
  },
  {
    title: "Clean up desktop folders",
    category: "other" as const,
    status: "todo" as const,
    priority: "low" as const,
    dueDate: null,
  },
  {
    title: "Draft README design section",
    category: "study" as const,
    status: "in-progress" as const,
    priority: "medium" as const,
    dueDate: "2026-12-10",
  },
];

const DEMO_TASKS_FOR_ADMIN = [
  {
    title: "Audit user roles and permissions",
    category: "work" as const,
    status: "done" as const,
    priority: "high" as const,
    dueDate: "2026-12-01",
  },
  {
    title: "Check database WAL checkpoint",
    category: "work" as const,
    status: "done" as const,
    priority: "medium" as const,
    dueDate: "2026-12-02",
  },
  {
    title: "Verify healthz and readyz probes",
    category: "work" as const,
    status: "in-progress" as const,
    priority: "high" as const,
    dueDate: "2026-12-05",
  },
  {
    title: "Review OpenAPI documentation",
    category: "work" as const,
    status: "todo" as const,
    priority: "medium" as const,
    dueDate: "2026-12-06",
  },
  {
    title: "Rotate staging JWT secret",
    category: "work" as const,
    status: "todo" as const,
    priority: "high" as const,
    dueDate: "2026-12-09",
  },
  {
    title: "Test rate limiter threshold",
    category: "study" as const,
    status: "done" as const,
    priority: "medium" as const,
    dueDate: "2026-12-03",
  },
  {
    title: "Inspect Deno KV cache hits",
    category: "work" as const,
    status: "in-progress" as const,
    priority: "medium" as const,
    dueDate: "2026-12-07",
  },
  {
    title: "Monitor purge cron logs",
    category: "work" as const,
    status: "todo" as const,
    priority: "low" as const,
    dueDate: "2026-12-12",
  },
  {
    title: "Backup SQLite volume snapshot",
    category: "other" as const,
    status: "todo" as const,
    priority: "high" as const,
    dueDate: "2026-12-14",
  },
  {
    title: "Verify CI workflow green run",
    category: "work" as const,
    status: "in-progress" as const,
    priority: "high" as const,
    dueDate: "2026-12-15",
  },
];

/**
 * Idempotent seed helper (Bonus 5).
 * Refuses to run when APP_ENV === "production".
 */
export async function seedDatabase(
  database: Db,
  appEnv = Deno.env.get("APP_ENV") ?? "development",
): Promise<SeedResult> {
  if (appEnv === "production") {
    throw new Error("Refusing to run seed script when APP_ENV is production");
  }

  let usersInserted = 0;
  let tasksInserted = 0;

  for (const demo of DEMO_USERS) {
    const passwordHash = await hashPassword(demo.password);
    const inserted = await database.db
      .insert(users)
      .values({ email: demo.email, passwordHash, role: demo.role })
      .onConflictDoNothing()
      .returning({ id: users.id });

    if (inserted.length > 0) {
      usersInserted += inserted.length;
    }

    const [user] = await database.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, demo.email));

    if (!user) continue;

    const [existingTasks] = await database.db
      .select({ n: count() })
      .from(tasks)
      .where(eq(tasks.userId, user.id));

    if ((existingTasks?.n ?? 0) === 0) {
      const seedTasks = demo.role === "admin"
        ? DEMO_TASKS_FOR_ADMIN
        : DEMO_TASKS_FOR_USER;
      await database.db.insert(tasks).values(
        seedTasks.map((t) => ({
          userId: user.id,
          title: t.title,
          description: `Seeded sample task (${t.category})`,
          category: t.category,
          status: t.status,
          priority: t.priority,
          dueDate: t.dueDate,
        })),
      );
      tasksInserted += seedTasks.length;
    }
  }

  return { usersInserted, tasksInserted };
}

if (import.meta.main) {
  const appEnv = Deno.env.get("APP_ENV") ?? "development";
  if (appEnv === "production") {
    console.error(
      "Error: refusing to run seed script in production (APP_ENV=production)",
    );
    Deno.exit(1);
  }
  const url = Deno.env.get("DATABASE_URL") ?? "file:./tasks.db";
  const authToken = Deno.env.get("DATABASE_AUTH_TOKEN");
  const database = createDb(url, { authToken });
  await migrate(database);
  const result = await seedDatabase(database, appEnv);
  console.log(JSON.stringify({ ok: true, ...result }));
  database.close();
}
