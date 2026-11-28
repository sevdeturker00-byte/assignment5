// Fatıma Sevde Türker, 2024502066
import { z } from "zod";

const DEFAULT_SECRETS = new Set(["dev-secret", "change-me", "secret"]);

export const ConfigSchema = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(8000),
    DATABASE_URL: z.string().min(1).default("file:./tasks.db"),
    DATABASE_AUTH_TOKEN: z.string().optional(),
    JWT_SECRET: z.string().min(1).default("dev-secret"),
    APP_ENV: z.enum(["development", "test", "production"]).default("development"),
    ADMIN_EMAIL: z.email().optional(),
    POOL_SIZE: z.coerce.number().int().min(1).max(32).default(4),
    UPLOAD_DIR: z.string().min(1).default("./uploads"),
  })
  .superRefine((cfg, ctx) => {
    if (cfg.APP_ENV === "production") {
      if (DEFAULT_SECRETS.has(cfg.JWT_SECRET) || cfg.JWT_SECRET.length < 16) {
        ctx.addIssue({
          code: "custom",
          path: ["JWT_SECRET"],
          message:
            "Production requires a non-default JWT_SECRET of at least 16 characters",
        });
      }
    }
  });

export type AppConfig = z.infer<typeof ConfigSchema>;

/** Parse and validate configuration from a raw environment map (Bonus 11). */
export function parseConfig(env: Record<string, string | undefined>): AppConfig {
  const cleaned: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    // Treat empty strings as unset so Zod defaults apply cleanly.
    cleaned[k] = v === "" ? undefined : v;
  }
  const result = ConfigSchema.safeParse(cleaned);
  if (!result.success) {
    const details = result.error.issues
      .map((i) => `${i.path.join(".") || "config"}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid configuration: ${details}`);
  }
  return result.data;
}

/** Read Deno.env once at startup and return the validated config object. */
export function loadConfig(): AppConfig {
  return parseConfig(Deno.env.toObject());
}
