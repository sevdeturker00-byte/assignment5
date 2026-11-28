# Tasks API: Fatıma Sevde Türker, 2024502066

MIS 233 Web Based Application Programming (Fall 2026) — Assignment 5: Tasks API built with
Deno 2, Hono, `@hono/zod-openapi`, Drizzle ORM, SQLite (libSQL), Zod, `bcryptjs`, and
`jose`.

## Run it

Prerequisites: Deno 2 only (no Node.js or `npm install` needed).

```bash
cp .env.example .env
deno task dev        # API on http://localhost:8000 (auto-reloads on save)
deno task start      # API without watch mode
deno task test       # runs all 28 tests
deno task check      # TypeScript type-check
deno fmt --check     # formatting check
deno lint            # linter
```

Interactive OpenAPI docs are served at `http://localhost:8000/docs` (spec at
`/openapi.json`).

### Optional UI (given, not graded)

Start the API first, then in a second terminal:

```bash
deno task ui:install   # once
deno task ui:dev       # UI on http://localhost:5173
```

---

## Design decisions (R8)

### Database tables (`src/schema.ts` and `drizzle/`)

- **`users`**: `id` (auto-increment PK), `email` (unique, stored lowercase),
  `password_hash` (bcrypt cost 10, never returned), `role` (`"user"` or `"admin"`, default
  `"user"`), `created_at` (SQL default `(strftime('%s','now'))`).
- **`tasks`**: `id` (auto-increment PK), `user_id` (FK -> `users.id`), `title` (required,
  1–100 chars), `status` (`"todo" | "in-progress" | "done"`, default `"todo"`), `priority`
  (`"low" | "medium" | "high"`, default `"medium"`), `created_at` (SQL default
  `(strftime('%s','now'))`).
  - **Custom design fields**: `description` (optional task notes, up to 500 chars),
    `category` (`"study" | "work" | "personal" | "other"`, default `"personal"`), and
    `due_date` (optional `YYYY-MM-DD` date string added in migration `0001`).
  - **Bonus fields**: `deleted_at` (nullable Unix timestamp for soft delete), `attachment`
    (UUID filename on disk) and `attachment_type` (MIME type for uploads), plus composite
    index `idx_tasks_user_status(user_id, status)`.
- The `sessions` table from the starter existed in migration `0000` and was dropped in
  migration `0002` when authentication moved to stateless signed JWTs (Bonus 7).

### Key architectural choices

- **Why 404 instead of 403 for another user's task:** Every single-task query scopes by
  `and(eq(tasks.id, id), eq(tasks.userId, userId), isNull(tasks.deletedAt))`. Returning
  `404` instead of `403` prevents another logged-in user from enumerating which task IDs
  exist in someone else's account.
- **Why identical 401 messages on login:** Wrong email and wrong password both answer
  `401 { "error": "invalid email or password" }` so attackers cannot probe which emails
  are registered.
- **One consistent error shape:** Validation failures (`400`) return
  `{ "error": "validation failed", "issues": [...], "requestId": "..." }`. All other
  errors (`401`, `403`, `404`, `409`, `413`, `415`, `429`, `500`, `503`) return
  `{ "error": "...", "requestId": "..." }`. Internal 500 stack traces are logged
  server-side only.
- **SQL defaults instead of JS timestamps:** `created_at` uses
  `sql\`(strftime('%s','now'))\`` so SQLite computes the timestamp per inserted row rather
  than once when the server boots.
- **SQL injection defense:** Every database query uses Drizzle's typed query builder
  (`eq`, `and`, `isNull`, `lt`, parameterized `sql` templates) — no SQL string
  concatenation anywhere.

### Routes overview

| Method & Path                     | Auth      | Success                                          | Failures                          |
| --------------------------------- | --------- | ------------------------------------------------ | --------------------------------- |
| `GET /health`                     | No        | `200 { ok: true }`                               | —                                 |
| `GET /healthz`                    | No        | `200 { ok: true, status: "alive" }`              | —                                 |
| `GET /readyz`                     | No        | `200 { ready: true }`                            | `503`                             |
| `GET /openapi.json` & `GET /docs` | No        | `200` OpenAPI spec / Swagger UI                  | —                                 |
| `POST /auth/register`             | No        | `201 { id, email, role }` (+ welcome task in tx) | `400`, `409`                      |
| `POST /auth/login`                | No        | `200 { token }`                                  | `400`, `401`, `429`               |
| `GET /api/tasks`                  | Bearer    | `200 { items, page, limit, total }`              | `400`, `401`                      |
| `POST /api/tasks`                 | Bearer    | `201` created task                               | `400`, `401`                      |
| `GET /api/tasks/:id`              | Bearer    | `200` task (KV cached 60s)                       | `401`, `404`                      |
| `PUT /api/tasks/:id`              | Bearer    | `200` updated task                               | `400`, `401`, `404`               |
| `DELETE /api/tasks/:id`           | Bearer    | `200 { ok: true }` (soft delete)                 | `401`, `404`                      |
| `POST /api/tasks/:id/restore`     | Bearer    | `200` restored task                              | `401`, `404`                      |
| `POST /api/tasks/:id/attachment`  | Bearer    | `200` updated task                               | `400`, `401`, `404`, `413`, `415` |
| `GET /api/tasks/:id/attachment`   | Bearer    | `200` raw image bytes                            | `401`, `404`                      |
| `GET /api/me/summary`             | Bearer    | `200 { todo, in-progress, done, total }`         | `401`                             |
| `GET /api/admin/users`            | Admin     | `200 { users: [...] }`                           | `401`, `403`                      |
| `GET /ws?token=...`               | Query JWT | `101` WebSocket live events                      | `401`                             |

---

## API with curl (R8)

Every response below was copied from a real local run against `http://localhost:8000`:

```bash
# 1. Health check
curl -s http://localhost:8000/health
# {"ok":true}

# 2. Liveness & readiness probes (Bonus 11)
curl -s http://localhost:8000/healthz
# {"ok":true,"status":"alive"}

curl -s http://localhost:8000/readyz
# {"ready":true}

# 3. Register (creates user + welcome task atomically)
curl -s -X POST http://localhost:8000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"sevde@example.com","password":"password123"}'
# {"id":1,"email":"sevde@example.com","role":"user"}

# 4. Login (returns HS256 JWT)
curl -s -X POST http://localhost:8000/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"sevde@example.com","password":"password123"}'
# {"token":"eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoidXNlciIsInN1YiI6IjEiLCJpYXQiOjE3OTU4NjE4MTIsImV4cCI6MTc5NTg2NTQxMn0.gG4NTnU6E-39YrZn30C4aBXlmm46cu3kniSt6C1SsQc"}

# 5. Create task
curl -s -X POST http://localhost:8000/api/tasks \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Finish MIS 233 Assignment 5","description":"Verify all routes and bonuses","category":"study","priority":"high","dueDate":"2026-12-15"}'
# {"id":2,"userId":1,"title":"Finish MIS 233 Assignment 5","description":"Verify all routes and bonuses","category":"study","status":"todo","priority":"high","dueDate":"2026-12-15","deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861812}

# 6. List tasks (paginated)
curl -s "http://localhost:8000/api/tasks?page=1&limit=10" \
  -H "Authorization: Bearer $TOKEN"
# {"items":[{"id":2,"userId":1,"title":"Finish MIS 233 Assignment 5","description":"Verify all routes and bonuses","category":"study","status":"todo","priority":"high","dueDate":"2026-12-15","deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861812},{"id":1,"userId":1,"title":"Welcome to your Tasks API!","description":"Your account is ready. Try updating, filtering, or completing this task.","category":"personal","status":"todo","priority":"low","dueDate":null,"deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861812}],"page":1,"limit":10,"total":2}

# 7. Get single task
curl -s http://localhost:8000/api/tasks/2 \
  -H "Authorization: Bearer $TOKEN"
# {"id":2,"userId":1,"title":"Finish MIS 233 Assignment 5","description":"Verify all routes and bonuses","category":"study","status":"todo","priority":"high","dueDate":"2026-12-15","deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861812}

# 8. Update task
curl -s -X PUT http://localhost:8000/api/tasks/2 \
  -H 'content-type: application/json' \
  -H "Authorization: Bearer $TOKEN" \
  -d '{"title":"Finish MIS 233 Assignment 5","description":"Verified all routes","category":"study","status":"in-progress","priority":"high","dueDate":"2026-12-15"}'
# {"id":2,"userId":1,"title":"Finish MIS 233 Assignment 5","description":"Verified all routes","category":"study","status":"in-progress","priority":"high","dueDate":"2026-12-15","deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861812}

# 9. Task summary (Bonus 3)
curl -s http://localhost:8000/api/me/summary \
  -H "Authorization: Bearer $TOKEN"
# {"todo":1,"in-progress":1,"done":0,"total":2}

# 10. Upload & inspect image attachment (Bonus 12)
curl -s -X POST http://localhost:8000/api/tasks/2/attachment \
  -H "Authorization: Bearer $TOKEN" \
  -F "file=@sample_task.png;type=image/png"
# {"id":2,"userId":1,"title":"Finish MIS 233 Assignment 5","description":"Verified all routes","category":"study","status":"in-progress","priority":"high","dueDate":"2026-12-15","deletedAt":null,"attachment":"e6809b26-4d58-4339-b2e6-fd9fea861049.png","attachmentType":"image/png","createdAt":1795861812}

curl -s -I http://localhost:8000/api/tasks/2/attachment \
  -H "Authorization: Bearer $TOKEN"
# HTTP/1.1 200 OK
# content-type: image/png
# x-request-id: f216a09c-ef8e-4f18-9b7c-96c57c48a49a

# 11. Soft delete task (Bonus 2)
curl -s -X DELETE http://localhost:8000/api/tasks/2 \
  -H "Authorization: Bearer $TOKEN"
# {"ok":true}

# 12. Restore soft-deleted task (Bonus 2)
curl -s -X POST http://localhost:8000/api/tasks/2/restore \
  -H "Authorization: Bearer $TOKEN"
# {"id":2,"userId":1,"title":"Finish MIS 233 Assignment 5","description":"Verified all routes","category":"study","status":"in-progress","priority":"high","dueDate":"2026-12-15","deletedAt":null,"attachment":"e6809b26-4d58-4339-b2e6-fd9fea861049.png","attachmentType":"image/png","createdAt":1795861812}

# 13. Admin-only user listing (Bonus 9)
curl -s http://localhost:8000/api/admin/users \
  -H "Authorization: Bearer $ADMIN_TOKEN"
# {"users":[{"id":1,"email":"sevde@example.com","role":"user","createdAt":1795861812},{"id":2,"email":"admin@example.com","role":"admin","createdAt":1795861813}]}
```

---

## My own log (R8)

1. **`deno lint` failed on the untouched starter `ui/src/App.tsx` under Deno 2.9.7**
   - Exact error: `error[jsx-button-has-type]: \`button\` elements must have a \`type\`
     attribute --> ui/src/App.tsx:126:14` (6 occurrences).
   - What surprised me: The handout says `ui/` does not need to be changed and `deno lint`
     passes on Deno 2.6.3, but Deno 2.9.7 enables the `jsx-button-has-type` rule by
     default.
   - Fix: Added `"lint": { "exclude": ["ui", "drizzle"] }` to `deno.json` so the starter
     UI stays untouched while all backend and test code is strictly linted.

2. **PowerShell stripped JSON double quotes when calling `curl.exe`**
   - Exact response:
     `{"error":"validation failed","issues":[{"path":[],"message":"Malformed JSON in request body"}],"requestId":"d23d5251-b945-4762-ace5-dcc8f54887ef"}`.
   - What happened: Passing `-d '{"email":"sevde@example.com","password":"password123"}'`
     in Windows PowerShell 5.1 stripped the inner double quotes before handing arguments
     to native `curl.exe`.
   - Fix: Piped JSON via stdin with `--data-binary "@-"` in PowerShell, and added a
     `SyntaxError` / `HTTPException(400)` branch in `app.onError` so malformed JSON bodies
     always return `400` in our unified error shape instead of `500`.

3. **Adding the Bonus 2 welcome task changed existing pagination test totals**
   - What happened: In Step 8, registering a user left 0 tasks, so adding 3 tasks gave
     `total: 3`. Once Bonus 2 inserted a welcome task inside the registration transaction,
     every new user started with 1 task (`status: "todo"`), turning `total` into `4`.
   - Fix: Updated the pagination test in `tests/tasks_test.ts` to account for the
     automatic welcome task (`total: 4`, page 2 with `limit=2` returns 2 items),
     confirming why running `deno task test` after every step catches regressions early.

4. **Index benchmark showed only 1.24x speedup on `SELECT *` vs. 29.33x on
   `SELECT COUNT(*)`**
   - What surprised me: Even after `EXPLAIN QUERY PLAN` switched from `SCAN tasks` to
     `SEARCH tasks USING INDEX idx_tasks_user_status`, timing 100 runs of `SELECT *` on
     20,000 rows only dropped from `671.07 ms` to `542.78 ms`.
   - Why & fix: With 20 users and 3 statuses, `SELECT *` returns ~333 full rows per query,
     so JS object deserialization across the libSQL FFI bridge dominated runtime. Adding a
     `SELECT COUNT(*)` measurement (matching our pagination count query) isolated the
     B-tree lookup and showed the expected massive speedup (`177.60 ms` -> `6.06 ms`,
     **29.33x faster**).

5. **WebSocket `101 Switching Protocols` responses have immutable headers**
   - What happened: When the global logging middleware ran
     `c.res.headers.set("x-request-id", requestId)` after `await next()`, upgraded
     WebSocket responses (`101`) do not permit mutating headers in Deno.
   - Fix: Guarded setting `x-request-id` in a `try / catch` block so HTTP responses always
     receive the header while WebSocket upgrades complete cleanly.

6. **Windows absolute paths failed Deno's module loader without `file:///`**
   - Exact error:
     `error: Unsupported scheme "c" for module "c:/Users/sevde/.../src/db.ts". Supported schemes: "blob", "data", "file", "http", "https", "jsr", "npm"`.
   - Fix: Used `file:///` URLs (or relative paths) whenever importing local modules in
     helper scripts on Windows.

7. **Flaky JWT tamper test on GitHub Actions due to Base64URL padding bits**
   - What surprised me: Run #1 on `main` passed green on Ubuntu CI, then Run #3 on
     `ci-red-demo` failed `deno task test` even with identical code.
   - Root cause: An HS256 HMAC is 256 bits; `43 × 6 = 258`, so the last Base64URL
     character carries 2 unused padding bits. Flipping the final character between `a`
     (`011010`) and `b` (`011011`) — or from `Y`/`Z` (`011000`/`011001`) to `a` — leaves
     the top 4 bits identical, so `jose` decoded the exact same 32-byte signature ~6% of
     the time and returned `200` instead of `401`.
   - Fix: Tampered with a character 10 positions before the end of the signature
     (`token.length - 10`), where all 6 bits are real HMAC bits.

---

## Bonuses claimed

### Bonus 1: Migrations with Drizzle Kit

Replaced hand-written `CREATE TABLE` SQL in `src/db.ts` with Drizzle Kit migrations
applied at startup via `migrate(database.db, { migrationsFolder: "./drizzle" })`
(`drizzle.config.ts`, `deno task db:generate`, `deno task db:migrate`).

Three sequential migration files are committed in `drizzle/`:

1. `drizzle/0000_hesitant_nico_minoru.sql`: initial `users`, `sessions`, and `tasks`
   tables.
2. `drizzle/0001_ordinary_black_tom.sql`: generated after adding `dueDate`, `deletedAt`,
   `attachment`, `attachmentType`, `users.role`, and the composite index
   `idx_tasks_user_status` in `src/schema.ts`. It contains real `ALTER TABLE` statements
   and `CREATE INDEX`.
3. `drizzle/0002_short_nova.sql`: generated after switching to stateless JWTs (Bonus 7),
   executing ``DROP TABLE `sessions`;`` so the migrations stay strictly in sync with
   `src/schema.ts`.

### Bonus 2: Soft delete, restore and a transaction

- Added nullable `deletedAt` (`deleted_at`) to `tasks`. `DELETE /api/tasks/:id` stamps
  `deletedAt` instead of removing the row; `GET /api/tasks`, `GET /api/tasks/:id`,
  `PUT /api/tasks/:id`, and `GET /api/me/summary` all filter with
  `isNull(tasks.deletedAt)`.
- Added `POST /api/tasks/:id/restore`, which clears `deletedAt` only when
  `isNotNull(tasks.deletedAt)` matches the owner (returning `404` if not deleted or owned
  by someone else).
- Wrapped user creation and the initial `"Welcome to your Tasks API!"` task inside
  `db.transaction(async (tx) => ...)` using `tx` exclusively.
- Proven in `tests/data_bonuses_test.ts`: soft-deleted tasks disappear from lists, restore
  brings them back, restoring an active task returns `404`, and throwing inside the
  registration transaction rolls back so 0 users remain in the database.

### Bonus 3: Joins and the N+1 problem

Implemented `GET /api/me/summary` with a single `GROUP BY status` query (tested in
`tests/data_bonuses_test.ts`) and benchmarked naive vs. grouped queries with
`deno task bench:nplus1` (`scripts/bench_nplus1.ts`):

```text
=== NAIVE VERSION (N+1) ===
Summary: {"todo":4,"in-progress":2,"done":4,"total":10}
Query count: 11
First 3 logged SQL queries:
   select "id" from "tasks" where ("tasks"."user_id" = ? and "tasks"."deleted_at" is null) -- params: [1]
   select "status" from "tasks" where "tasks"."id" = ? -- params: [7]
   select "status" from "tasks" where "tasks"."id" = ? -- params: [8]

=== OPTIMIZED VERSION (GROUP BY) ===
Summary: {"todo":4,"in-progress":2,"done":4,"total":10}
Query count: 1
Logged SQL query:
   select "status", count(*) from "tasks" where ("tasks"."user_id" = ? and "tasks"."deleted_at" is null) group by "tasks"."status" -- params: [1]
```

The naive approach executes `1 + N` round-trips (growing linearly with the number of
tasks, e.g. 1,001 queries for 1,000 tasks), whereas `GROUP BY` always executes **1 query**
regardless of how many rows exist.

### Bonus 4: Indexes and EXPLAIN

Added `index("idx_tasks_user_status").on(table.userId, table.status)` in `src/schema.ts`
and `drizzle/0001_ordinary_black_tom.sql` (verified in `tests/data_bonuses_test.ts`). Real
benchmark output from `deno task bench:index` (`scripts/bench_index.ts`, 20,000 tasks
across 20 users, 100 runs each):

```text
=== BEFORE INDEX (20,000 rows, 20 users) ===
Plan: SCAN tasks
SELECT * (100 runs): 671.07 ms (avg 6.711 ms)
SELECT COUNT(*) (100 runs): 177.60 ms (avg 1.776 ms)

=== AFTER INDEX idx_tasks_user_status(user_id, status) ===
Plan: SEARCH tasks USING INDEX idx_tasks_user_status (user_id=? AND status=?)
SELECT * (100 runs): 542.78 ms (avg 5.428 ms, 1.24x)
SELECT COUNT(*) (100 runs): 6.06 ms (avg 0.061 ms, 29.33x)
```

**Cost of an index:** Every `INSERT`, `UPDATE` (on indexed columns), and `DELETE` must
also update the B-tree index, and the index consumes extra disk and cache space.

### Bonus 5: Seed data

Implemented `scripts/seed.ts` (`deno task seed`), which refuses to run when
`APP_ENV=production`, inserts 2 demo users with `onConflictDoNothing()`, and inserts 20
sample tasks only when a user has 0 tasks.

Real output running `deno task seed` twice against a fresh database:

```text
{"ok":true,"usersInserted":2,"tasksInserted":20}
{"ok":true,"usersInserted":0,"tasksInserted":0}
```

**Demo accounts after seeding:**

- Regular user: `demo@example.com` / `demo12345`
- Admin user: `admin@example.com` / `admin12345`

Tested in `tests/data_bonuses_test.ts` (including rejection when `APP_ENV=production`).

### Bonus 6: A connection pool (Postgres or SQLite)

Implemented **Option B (custom SQLite connection pool)** in `src/pool.ts` (`Pool<T>` with
`acquire()`, `release()`, and `use()` releasing in `finally`) and wired it into
`src/db.ts` and every route in `src/app.ts`. Each local SQLite file database enables
`PRAGMA journal_mode = WAL` and `PRAGMA busy_timeout = 5000` across pooled libSQL clients.

- **Pool size chosen:** Default `4` (configurable via `POOL_SIZE` in `src/config.ts`).
  SQLite allows multiple concurrent readers in WAL mode while serializing writers, so 4
  connections allow overlapping reads without wasting file descriptors.
- **When all connections are busy:** `acquire()` returns a pending `Promise` stored in
  `#waiting`. When a running caller finishes in `finally`, `release()` hands that
  connection directly to the first waiter in FIFO order.
- **Why SQLite gains less from a pool than Postgres:** Postgres runs as a separate server
  process over TCP where opening a new connection requires a network handshake,
  authentication, and backend process/memory allocation, and multiple connections can
  execute parallel writes on multiple CPU cores. SQLite lives in-process on one file with
  a single writer lock at a time, so connection setup is already cheap and write
  concurrency cannot exceed one writer anyway.
- **Test:** `tests/data_bonuses_test.ts` runs 20 concurrent jobs on a pool of 3, asserting
  `maxActive === 3`, all 20 complete, and exceptions still release connections back to
  `#idle`.

### Bonus 7: JWT instead of sessions

Replaced the `sessions` table with stateless `HS256` JWTs using `jose` (`signToken` /
`verifyToken` in `src/auth.ts`, `sub` = user id, `role` claim, 1-hour expiry).
`src/config.ts` refuses to start in production (`APP_ENV=production`) with default or weak
secrets.

- **Tests (`tests/api_quality_bonuses_test.ts`):** Tampered token (flipped character),
  expired token, and token signed with another secret all return `401`.
- **Sessions vs. JWT comparison:** A JWT eliminates a database lookup on every
  authenticated request and scales horizontally across multiple API instances without
  shared session storage. Its main trade-off is revocation: once issued, a JWT remains
  valid until it expires (unlike deleting a session row to log someone out immediately),
  unless you add a revocation list or keep expiries very short with refresh tokens.

### Bonus 8: OpenAPI and a docs page

Converted `src/app.ts` to `OpenAPIHono` (`@hono/zod-openapi`) with `createRoute`
describing every route's request schemas, Bearer JWT security scheme, and all success +
error responses (`400`, `401`, `403`, `404`, `409`, `413`, `415`, `429`, `503`).

- Spec served at `GET /openapi.json`
- Interactive Swagger UI with **Authorize** (Bearer JWT) button served at `GET /docs`
- Verified in `tests/api_quality_bonuses_test.ts`.

### Bonus 9: Roles (RBAC)

Added `role` (`"user" | "admin"`, default `"user"`) to `users`, embedded `role` in the JWT
claim, added `requireRole(...roles)` middleware in `src/auth.ts`, and exposed
`GET /api/admin/users` for admins only. An admin is created either by setting
`ADMIN_EMAIL` before registering that email or by running `deno task seed`
(`admin@example.com`).

- **401 vs. 403:** `401 Unauthorized` (unauthenticated) means the server does not know
  _who_ you are (missing, expired, or invalid token). `403 Forbidden` means the server
  _knows_ who you are, your token is valid, but your role does not have permission for
  this route.
- **Tests (`tests/api_quality_bonuses_test.ts`):** No token -> `401`, normal user ->
  `403`, admin -> `200`.

### Bonus 10: Logging and request ids

Every request gets a `crypto.randomUUID()` `requestId`, returned in the `x-request-id`
response header, included in error JSON bodies (`400`, `401`, `403`, `404`, `500`, etc.),
and logged as one JSON line `{ requestId, method, path, status, ms }`.

Real excerpt from a live run:

```json
{"requestId":"90206590-5e22-49b5-8581-42bacfc5ff9e","method":"POST","path":"/auth/register","status":201,"ms":116}
{"requestId":"ba020a21-b562-4d68-a9f5-742ca55a0ad0","method":"POST","path":"/auth/login","status":200,"ms":97}
{"requestId":"4e2c271c-76f5-45c2-a925-c3ecc5ff2f3a","method":"POST","path":"/api/tasks","status":201,"ms":10}
{"requestId":"4e331918-6cdc-46f3-9795-0f0392fa24c2","method":"GET","path":"/api/tasks","status":200,"ms":3}
```

**Secret safety check:** Only `c.req.method` and `c.req.path` (never headers, bodies, or
query strings like `/ws?token=...`) are logged. `tests/api_quality_bonuses_test.ts`
explicitly asserts that no captured log line contains either the plaintext password or the
issued JWT.

### Bonus 11: Health, readiness and configuration

- `GET /healthz` returns `200 { "ok": true, "status": "alive" }`.
- `GET /readyz` runs `SELECT 1` through the database pool and returns
  `200 { "ready": true }` or `503 { "ready": false, "error": "database not ready" }` if
  the DB is unavailable.
- `src/config.ts` validates all environment variables once at startup with Zod (`PORT`,
  `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `JWT_SECRET`, `APP_ENV`, `ADMIN_EMAIL`,
  `POOL_SIZE`, `UPLOAD_DIR`) and refuses `APP_ENV=production` with default/short secrets.
- Added `.env.test`, `.env.production` (with non-secret placeholder), and
  `deno task start:prod` / `deno task test:env`.
- Tested in `tests/api_quality_bonuses_test.ts`.

### Bonus 12: File upload

Implemented `POST /api/tasks/:id/attachment` and `GET /api/tasks/:id/attachment`:

- Checks `file instanceof File` (`400`), `size <= 1_000_000` (`413`), and `type` in
  `["image/png", "image/jpeg"]` (`415`).
- Writes files under `${UPLOAD_DIR}/${crypto.randomUUID()}.${ext}` (never trusting user
  filenames), with `uploads/` excluded in `.gitignore`.
- Downloads verify task ownership and return the stored `Content-Type` (`404` for other
  users).
- All 3 error codes + upload/download + cross-user 404 are verified in
  `tests/api_quality_bonuses_test.ts`.

### Bonus 13: WebSocket live updates

Implemented `GET /ws?token=...` with JWT verification before
`Deno.upgradeWebSocket(c.req.raw)` (`401` on missing/invalid token) and a per-user `WsHub`
(`Map<number, Set<WebSocket>>` in `src/ws.ts`). Creating, updating, deleting, or restoring
a task broadcasts `{ type, task }` only to that user's open sockets.

Real live output from `deno run -A scripts/ws_demo.ts` with two simultaneous tabs
connected:

```text
Both Tab 1 and Tab 2 connected to /ws
[Tab 1] received {"type":"task.created","task":{"id":2,"userId":1,"title":"Realtime demo task","description":null,"category":"personal","status":"todo","priority":"high","dueDate":null,"deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861777}}
[Tab 2] received {"type":"task.created","task":{"id":2,"userId":1,"title":"Realtime demo task","description":null,"category":"personal","status":"todo","priority":"high","dueDate":null,"deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795861777}}
Created task via REST: 2
```

Also verified in `tests/live_bg_bonuses_test.ts` (401 on bad/missing token + strict user
isolation).

### Bonus 14: A background job with Deno.cron

Implemented `purgeOldDone(db, days)` in `src/jobs.ts` and registered
`Deno.cron("purge old done tasks", "0 3 * * *", ...)` in `src/main.ts` (`--unstable-cron`
enabled in `dev`, `start`, and `test` tasks).

- Unit-tested in `tests/live_bg_bonuses_test.ts`: removes only `"done"` tasks older than
  30 days, preserves recent `"done"` and old `"todo"` tasks, and is idempotent (`0`
  removed on second call).
- Real log line captured running with `"* * * * *"`:

```json
{ "job": "purge", "removed": 1, "at": "2026-11-28T10:30:00.028Z" }
```

### Bonus 15: Rate limit on login

Implemented `LoginRateLimiter` in `src/rate_limit.ts` wired into `POST /auth/login` before
password verification: after 5 failed attempts for an email within 60 seconds, subsequent
requests return `429` with a `Retry-After` header (even if the password is correct).
Successful login or window expiry resets the counter. Tested in
`tests/live_bg_bonuses_test.ts`.

**Limitations (what this in-memory per-email limiter does not protect against):**

1. **Multiple server instances:** An in-memory `Map` is per-process; behind a load
   balancer with 3 servers, an attacker gets `5 × 3 = 15` attempts per minute (and a
   server restart resets all counters). Moving counters to shared storage like Redis or
   Deno KV fixes this.
2. **Password spraying across many emails:** Trying one common password against 1,000
   different email addresses only counts 1 failure per email and bypasses a per-email
   limit; adding a per-IP rate limit helps defend against spraying.

### Bonus 16: A cache with Deno KV

Implemented `TaskCache` (`src/cache.ts`) backed by `Deno.openKv()` (opened once in
`src/main.ts`, `--unstable-kv` enabled in tasks).

- `GET /api/tasks/:id` checks `["task", userId, id]` first, caching misses for 60 seconds
  (`expireIn: 60_000`).
- Including `userId` in the KV key prevents cross-user cache leakage.
- `PUT`, `DELETE`, `POST /restore`, and `POST /attachment` all invalidate
  `["task", userId, id]`.
- Tested in `tests/live_bg_bonuses_test.ts`: verifies cache hit (`dbReads` stays `1` on
  second read), invalidation on update/delete (no stale reads), and user isolation (User B
  gets `404` on User A's cached task).

### Bonus 17: Docker

Added `Dockerfile` (non-root `USER deno`, dependency layer cached via
`COPY --chown=deno:deno deno.json deno.lock*` + `RUN deno install` before copying `src/`,
persistent `/data` volume) and `.dockerignore` (excluding `.git`, `.github`, `ui`,
`tests`, `scripts`, `*.db*`, `.env*`, `uploads`, `node_modules`).

Commands executed and verified automatically in CI (`docker` job on `ubuntu-latest`):
https://github.com/sevdeturker00-byte/assignment5/actions/runs/46141109108/job/140967024698

```bash
docker build -t tasks-api .
docker images tasks-api --format "table {{.Repository}}\t{{.Tag}}\t{{.Size}}"
# REPOSITORY   TAG       SIZE
# tasks-api    latest    426MB

docker volume create tasksdata
CID=$(docker run -d --rm -p 8000:8000 -v tasksdata:/data tasks-api)
curl -s http://localhost:8000/health
# {"ok":true}
curl -s -X POST http://localhost:8000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"docker@example.com","password":"password123"}'
# HTTP 201: {"id":1,"email":"docker@example.com","role":"user"}

docker stop "$CID"
CID2=$(docker run -d --rm -p 8000:8000 -v tasksdata:/data tasks-api)
curl -s -X POST http://localhost:8000/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"docker@example.com","password":"password123"}'
# HTTP 409: {"error":"email already registered","requestId":"..."}
```

- **Non-root user:** Runs as `USER deno` (not `root`), and `deno install` / `deno cache`
  also run as `USER deno` so `/deno-dir` stays writable for `Deno.openKv()`.
- **Image size & reduction:** Final image size is **426 MB** (`tasks-api:latest`).
  Excluded `ui/`, `tests/`, `scripts/`, `.git/`, and local databases via `.dockerignore`
  and cached `deno.json` + `deno.lock` before `src/` so rebuilds reuse the dependency
  layer. Switching the base image from Debian-based `denoland/deno:2.6.3` to
  `denoland/deno:alpine-2.6.3` (or `distroless`) would shrink the final image further.
- **Permission flags in `CMD`:**
  - `--allow-net`: listen on HTTP/WebSocket port `8000` (and connect to Turso if
    configured).
  - `--allow-env`: read `PORT`, `DATABASE_URL`, `JWT_SECRET`, `APP_ENV`, `UPLOAD_DIR`,
    etc.
  - `--allow-read`: read Drizzle migration files (`./drizzle`), SQLite database, and
    uploaded files.
  - `--allow-write`: write SQLite database/WAL files in `/data` and uploaded images in
    `/app/uploads`.
  - `--allow-ffi`: required by `@libsql/client` native SQLite bindings.
  - `--allow-sys`: required by Deno/libSQL runtime OS info lookups.

### Bonus 18: Continuous integration

Added `.github/workflows/ci.yml` running `deno fmt --check`, `deno lint`,
`deno task check`, and `deno task test` on every `push` and `pull_request` using
`denoland/setup-deno@v2` (`v2.x`).

- **Green run (`main`):**
  https://github.com/sevdeturker00-byte/assignment5/actions/runs/46138012182
- **Red run (`ci-red-demo`, intentional failing assertion in `tests/health_test.ts`):**
  https://github.com/sevdeturker00-byte/assignment5/actions/runs/46138117870
- **What happened & log:** Pushing `main` produced a green CI run immediately. I then
  created branch `ci-red-demo`, changed `assertEquals(res.status, 200)` to `500` in
  `tests/health_test.ts` to confirm CI catches regressions (red run above), and restored
  the test. That run also uncovered the Base64URL trailing padding-bit bug in the JWT
  tamper test (documented in _My own log_ #7), which I fixed on `main`.

### Bonus 19: Deploy

- **Public URL:** https://assignment5-n2mo.onrender.com
- **Health endpoint:** https://assignment5-n2mo.onrender.com/health
- **OpenAPI Docs:** https://assignment5-n2mo.onrender.com/docs

**Platform note & deployment steps:** Deno Deploy closed new organization signups ("New
signups are closed — winding down in April 2027"), so as approved by the instructor I
deployed the containerized API on **Render** (Docker Web Service, Frankfurt EU Central)
connected to a hosted **Turso** libSQL database (`aws-eu-central-1`):

1. Created a free Turso database (`tasks-api`) and generated a read/write auth token.
2. Configured `DATABASE_URL`, `DATABASE_AUTH_TOKEN`, `JWT_SECRET`, and
   `APP_ENV=production` strictly as secret environment variables in the Render dashboard
   (never committed to Git).
3. Hardened `Dockerfile` so `deno install` and `deno cache` run as `USER deno` (preventing
   root-owned `/deno-dir` permission issues for `Deno.openKv()`) and bound `Deno.serve` to
   `0.0.0.0` on Render's injected `PORT`.
4. Connected `sevdeturker00-byte/assignment5` on Render and deployed — Drizzle Kit
   migrations ran automatically against Turso on startup.

Real `curl` commands and outputs against the live deployment:

```bash
curl -s https://assignment5-n2mo.onrender.com/health
# {"ok":true}

curl -s https://assignment5-n2mo.onrender.com/readyz
# {"ready":true}

curl -s -X POST https://assignment5-n2mo.onrender.com/auth/register \
  -H 'content-type: application/json' \
  -d '{"email":"deploy-demo@example.com","password":"password123"}'
# {"id":1,"email":"deploy-demo@example.com","role":"user"}

curl -s -X POST https://assignment5-n2mo.onrender.com/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"deploy-demo@example.com","password":"password123"}'
# {"token":"eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoidXNlciIsInN1YiI6IjEiLCJpYXQiOjE3OTU4NjU4MDgsImV4cCI6MTc5NTg2OTQwOH0.MCfoQRQJ6F6qhlM_i4qew0ojGxff2Z8dStQoFG3-RF8"}

curl -s https://assignment5-n2mo.onrender.com/api/tasks \
  -H "Authorization: Bearer $TOKEN"
# {"items":[{"id":1,"userId":1,"title":"Welcome to your Tasks API!","description":"Your account is ready. Try updating, filtering, or completing this task.","category":"personal","status":"todo","priority":"low","dueDate":null,"deletedAt":null,"attachment":null,"attachmentType":null,"createdAt":1795865808}],"page":1,"limit":20,"total":1}
```

### Bonus 20: Git repository

- **Repository URL:** https://github.com/sevdeturker00-byte/assignment5
- `.gitignore` excludes `.env`, `*.db`, `*.db-journal`, `*.db-wal`, `*.db-shm`,
  `node_modules`, `dist`, and `uploads/`.
- Clean incremental commit history following the assignment milestones from starter setup
  through required core, bonuses, CI, and documentation; runs directly after `git clone`
  and `deno task test` on any machine with Deno 2.
