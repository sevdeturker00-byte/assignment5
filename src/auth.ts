// Fatıma Sevde Türker, 2024502066
import bcrypt from "bcryptjs";
import { jwtVerify, SignJWT } from "jose";
import type { MiddlewareHandler } from "hono";
import type { Role } from "./schema.ts";

export type AppVariables = {
  userId: number;
  role: Role;
  requestId: string;
};

export type Env = { Variables: AppVariables };

export const hashPassword = (plain: string) => bcrypt.hash(plain, 10);
export const checkPassword = (plain: string, hash: string) => bcrypt.compare(plain, hash);

const encodeSecret = (secret?: string) =>
  new TextEncoder().encode(secret ?? Deno.env.get("JWT_SECRET") ?? "dev-secret");

export interface SignTokenOptions {
  secret?: string;
  expiresIn?: string | number;
}

/** Sign an HS256 JWT containing userId in `sub` and `role` as a claim (Bonus 7 & 9). */
export function signToken(
  userId: number,
  role: Role = "user",
  options: SignTokenOptions = {},
): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? "1h")
    .sign(encodeSecret(options.secret));
}

export interface TokenPayload {
  userId: number;
  role: Role;
}

/** Verify a JWT signature and expiry without hitting the database (Bonus 7). */
export async function verifyToken(
  token: string,
  secret?: string,
): Promise<TokenPayload | null> {
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, encodeSecret(secret));
    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) return null;
    const role: Role = payload.role === "admin" ? "admin" : "user";
    return { userId, role };
  } catch {
    return null;
  }
}

/** Protect /api routes by requiring a valid Bearer JWT (Bonus 7). */
export const requireAuth =
  (jwtSecret?: string): MiddlewareHandler<Env> => async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    if (!header.startsWith("Bearer ")) {
      return c.json({ error: "unauthorized", requestId: c.get("requestId") }, 401);
    }
    const token = header.slice("Bearer ".length).trim();
    const payload = await verifyToken(token, jwtSecret);
    if (payload === null) {
      return c.json({ error: "unauthorized", requestId: c.get("requestId") }, 401);
    }
    c.set("userId", payload.userId);
    c.set("role", payload.role);
    await next();
  };

/** Require the authenticated user to hold one of the allowed roles (Bonus 9). */
export const requireRole =
  (...roles: Role[]): MiddlewareHandler<Env> => async (c, next) => {
    const role = c.get("role");
    if (!role) {
      return c.json({ error: "unauthenticated", requestId: c.get("requestId") }, 401);
    }
    if (!roles.includes(role)) {
      return c.json({ error: "forbidden", requestId: c.get("requestId") }, 403);
    }
    await next();
  };
