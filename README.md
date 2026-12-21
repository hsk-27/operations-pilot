# Operations Pilot

A clean, production-structured full-stack TypeScript monorepo built to be easy to read, debug, and walk through in an engineering interview.

- **Backend (`/backend`):** Node.js 24 LTS, TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`), Express 5, PostgreSQL 16, Prisma 6 ORM, Zod, `bcryptjs`, `jsonwebtoken`, `swagger-ui-express`, `@google/genai`
- **Frontend (`/frontend`):** React 19, TypeScript (`strict: true`), Vite, React Router 7, Tailwind CSS 4
- **Infrastructure:** Docker Compose (PostgreSQL 16 + backend + frontend via Nginx), GitHub Actions CI

---

## Architecture Overview

Intentionally flat, readable, and free of DI frameworks, Redux, microservices, or `any` types:

```text
operations-pilot/
├── backend/
│   ├── prisma/
│   │   ├── migrations/        # SQL migrations + DB-level CHECK constraints
│   │   ├── schema.prisma      # Normalized relational schema & composite indexes
│   │   └── seed.ts            # Idempotent demo data seeder
│   ├── src/
│   │   ├── routes/            # Express 5 route wiring + auth/role/Zod middleware
│   │   ├── controllers/       # HTTP translation only (no business logic)
│   │   ├── services/          # Transactions, RBAC scoping, AI orchestration
│   │   ├── repositories/      # Prisma & parameterized raw SQL data access
│   │   ├── middleware/        # authenticate, requireRoles, validate*, errorHandler
│   │   ├── validators/        # Zod request/query/AI tool argument schemas
│   │   ├── lib/               # prisma, jwt, crypto, errors, gemini gateway
│   │   ├── config/            # Zod-validated environment configuration
│   │   ├── docs/              # OpenAPI 3.0.3 specification
│   │   ├── types/             # Express module augmentation
│   │   ├── app.ts             # Express app factory (used by server & Supertest)
│   │   └── server.ts          # HTTP listener + graceful shutdown
│   └── tests/                 # Vitest + Supertest integration & concurrency suite
├── frontend/
│   └── src/
│       ├── context/           # AuthContext (single-flight JWT refresh)
│       ├── lib/               # Typed fetch wrapper + POST SSE stream reader
│       ├── components/        # Layout, ProtectedRoute, Badges, StateViews
│       └── pages/             # Login, Register, Inventory, Extractions, Assistant, AuditLogs
├── .github/workflows/ci.yml
├── docker-compose.yml
└── .env.example
```

---

## Key Engineering Highlights

### 1. Auth, RBAC & IDOR Protection
- Access tokens (`15m`) and refresh tokens (`7d`) use **separate signing secrets** and explicit `typ: 'access' | 'refresh'` claims.
- Only a **SHA-256 digest** of the active refresh token is stored in PostgreSQL; presenting a rotated/old refresh token triggers immediate **session revocation** via `tokenVersion++`.
- `authenticate` checks `tokenVersion` and reloads the user's current `role` from PostgreSQL so demotions and logouts take effect immediately.
- Self-registration always assigns `VIEWER` (never accepts role from the request body).
- Accurate HTTP semantics: `401` when unauthenticated, `403` when role or record ownership fails (`GET /api/orders/:id` and `GET /api/ai/extractions/:id` enforce ownership for `VIEWER`).

| Endpoint | `ADMIN` | `OPERATOR` | `VIEWER` |
| --- | :---: | :---: | :---: |
| `GET /api/products` | All | All | All |
| `POST /api/products` | Yes | Yes | `403` |
| `PATCH /api/products/:id/stock` | Yes | Yes | `403` |
| `GET /api/orders` / `GET /api/orders/:id` | All | All | Own only (`403` otherwise) |
| `POST /api/orders` | Yes | Yes | Yes (own order) |
| `PATCH /api/orders/:id/status` | Yes | Yes | `403` |
| `POST /api/ai/extract-document` | Yes | Yes | Yes |
| `GET /api/ai/extractions` | All | All | Own only (`403` otherwise) |
| `POST /api/ai/ops-assistant` | All tools | All tools | RBAC-scoped tools |
| `GET /api/audit-logs` | Yes | Yes | `403` |

### 2. Concurrency-Safe Checkout & Idempotency
Inside `orderService.createOrder` (single Prisma interactive `$transaction`):
1. **Idempotency Serialization:** When an `Idempotency-Key` header is sent, acquires `pg_advisory_xact_lock(hashtextextended(userId || ':' || key, 0))` so simultaneous retries serialize cleanly. Matching `requestHash` replays the stored `201` JSON response with `Idempotency-Replayed: true`; mismatched payloads return `409 IDEMPOTENCY_KEY_REUSED`.
2. **Deadlock-Free Row Locking:** Deduplicates line items and locks all requested products in deterministic sorted SKU order:
   ```sql
   SELECT id, sku, name, stock, "unitPriceCents", version
   FROM "Product"
   WHERE id = ANY($1::uuid[])
   ORDER BY sku ASC
   FOR UPDATE
   ```
   Two concurrent checkouts touching `[SKU-A, SKU-Z]` and `[SKU-Z, SKU-A]` always acquire locks in the same global order (`AAA` then `ZZZ`), preventing AB-BA deadlocks and overselling.
3. **Atomic Write:** Decrements stock, increments `version`, creates `Order` + `OrderItem` snapshots using authoritative server-side prices (`unitPriceCents`), writes an immutable `AuditLog` entry, and stores the `IdempotencyKey` record together.
4. **Database Defense-in-Depth:** SQL `CHECK` constraints guarantee `"stock" >= 0` and `"quantity" > 0`.

### 3. Express 5 Error Handling, Validation & Hardening
- Route handlers and middleware rely on **Express 5 native async error propagation** (no `try/catch` wrapper boilerplate).
- One centralized error middleware returns `{ error: { code, message, details? } }` across Zod, Multer, oversized JSON (`413`), Prisma (`P2002`, `P2025`, `P2003`), and `AppError` cases.
- Because `req.query` is a read-only getter in Express 5, `validateQuery` stores parsed/coerced query params on `req.validatedQuery`.
- Lightweight `X-Request-Id` correlation header, sliding-window rate limiting on `/api/auth` and `/api/ai`, uniform login timing check (dummy bcrypt compare on unknown email), `REFRESH_TOKEN_REUSE_DETECTED` security audit events, and `%PDF-` magic-byte verification on uploads.

### 4. AI Document Extraction & Streaming Ops Assistant (`@google/genai`)
- Uses the official `@google/genai` SDK (never the deprecated `@google/generative-ai` package).
- `POST /api/ai/extract-document` accepts pasted JSON text or `.txt`/`.pdf` multipart uploads, requests structured JSON output via `responseJsonSchema`, validates the output at runtime with Zod (rejecting malformed AI output with `502 AI_INVALID_OUTPUT`), flags total mismatches, and persists valid extractions.
- `POST /api/ai/ops-assistant` runs a bounded tool-calling loop (max 5 iterations) with timeout + retry/exponential backoff + jitter, strictly allowlisted read-only tools (`getLowStockProducts`, `getOrderStatus`, `getRecentAuditLogs`), full RBAC enforcement inside each tool (preventing prompt-injection privilege escalation), and streams `tool_call`, `tool_result`, `token`, `done`, and `error` events over SSE.
- `GEMINI_MOCK_MODE=true` enables deterministic extraction and live-DB-backed assistant tool execution with zero API key required.

---

## Demo Credentials (created by `npm run seed`)

| Role | Email | Password |
| --- | --- | --- |
| `ADMIN` | `admin@opspilot.local` | `AdminPass123!` |
| `OPERATOR` | `operator@opspilot.local` | `OperatorPass123!` |
| `VIEWER` | `viewer@opspilot.local` | `ViewerPass123!` |

---

## Quick Start (Docker Compose)

```bash
cp .env.example .env
docker compose up --build
```

- **Frontend:** http://localhost:5173
- **Backend API:** http://localhost:4000
- **Swagger UI:** http://localhost:4000/api/docs
- **Health Check:** http://localhost:4000/health

To seed sample users, 10 SKUs, orders, audit logs, and an extraction inside Docker:

```bash
docker compose exec backend npx tsx prisma/seed.ts
```

*(Note: when using the `production` runner image, `tsx` is a devDependency; you can also run `npm run seed` from the host pointing `DATABASE_URL` at `localhost:5432`.)*

---

## Local Development (Without Docker for App Servers)

1. Start PostgreSQL 16 (e.g. `docker compose up -d postgres`).
2. Configure environment variables:
   ```bash
   cp .env.example backend/.env
   ```
3. Install dependencies, generate Prisma client, run migrations, and seed:
   ```bash
   npm install
   npm --workspace=backend run prisma:generate
   npm --workspace=backend run prisma:deploy
   npm run seed
   ```
4. Run backend and frontend in separate terminals:
   ```bash
   npm run dev:backend
   npm run dev:frontend
   ```

To enable live Gemini API calls, set `GEMINI_MOCK_MODE=false` and `GEMINI_API_KEY=<your-key>` in `.env` / `backend/.env`.

---

## Running Type-Checks, Tests & Builds

Ensure a PostgreSQL test database exists matching `TEST_DATABASE_URL` (defaults to `operations_pilot_test` on `localhost:5432`):

```bash
# Type-check both backend and frontend
npm run typecheck

# Run pure unit tests (no database required)
npm --workspace=backend run test:unit

# Run full backend Vitest + Supertest suite (requires PostgreSQL test DB)
DATABASE_URL=postgresql://opspilot:opspilot_dev_password@localhost:5432/operations_pilot_test?schema=public npm --workspace=backend run prisma:deploy
npm test

# Production builds
npm run build
```

---

## Interview Walkthrough Guide

1. Start at `backend/src/services/order.service.ts` to walk through advisory-lock idempotency + sorted-SKU `FOR UPDATE` row locking.
2. Open `backend/prisma/schema.prisma` and the migration SQL to discuss `@db.Uuid`, composite indexes, integer cents money storage, and DB-level `CHECK` constraints.
3. Open `backend/src/middleware/auth.middleware.ts` and `backend/src/services/auth.service.ts` for token rotation, reuse detection, `tokenVersion`, and `401` vs `403` semantics.
4. Open `backend/src/services/ai.service.ts` and `backend/src/lib/gemini.ts` for runtime Zod validation of LLM output, allowlisted RBAC-checked tool calling, timeouts/retries, and SSE streaming.
5. Run `backend/tests/orders-concurrency.test.ts` to demonstrate the simultaneous checkout race test (`201` + `409`, stock = `1`) and reverse-order deadlock test.
