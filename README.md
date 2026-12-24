# Operations Pilot

**Inventory, Order Management & AI-Assisted Operations Platform** — a full-stack TypeScript monorepo structured to stay readable, auditable, and straightforward to debug without microservices, Redux, GraphQL, or dependency-injection frameworks.

- **Backend (`/backend`):** Node.js 24 LTS, TypeScript 5 (`strict: true`, `noUncheckedIndexedAccess: true`), Express 5, PostgreSQL 16, Prisma 6, Zod, `bcryptjs`, `jsonwebtoken`, `swagger-ui-express`, `@google/genai`
- **Frontend (`/frontend`):** React 19, TypeScript 5 (`strict: true`), Vite, React Router 7, Tailwind CSS 4
- **Infrastructure & Verification:** Docker Compose (`postgres:16-alpine`, non-root Node.js backend, Nginx frontend), GitHub Actions, Vitest 4, Supertest, React Testing Library, Playwright

---

## Documentation

- [Security Policy](./SECURITY.md)
- [Architecture Overview](./docs/ARCHITECTURE.md)
- [Threat Model & Findings Register](./docs/THREAT_MODEL.md)
- [Security Hardening Checklist](./docs/SECURITY_HARDENING.md)
- [Engineering Decisions Log](./docs/ENGINEERING_DECISIONS.md)
- [Data Retention & Lifecycle](./docs/DATA_RETENTION.md)
- [Live Verification & Demo Runbook](./docs/DEMO_RUNBOOK.md)

---

## Features & Security Model

### 1. Authentication, Sessions & CSRF
- Short-lived access JWTs (`15m` default) are held strictly in **React JS memory** (never `localStorage` or `sessionStorage`).
- Rotating refresh JWTs (`7d` default) are issued in `HttpOnly`, `SameSite=Lax`, `Path=/api/auth` cookies (`Secure` by default in production and `docker-compose.yml`). Refresh tokens are omitted from JSON responses.
- Per-device `Session` table stores only SHA-256 digests (`refreshTokenHash`, `prevRefreshTokenHash`), supporting single-device `logout` and `logout-all`.
- State-changing cookie routes (`/api/auth/refresh`, `/api/auth/logout`, `/api/auth/logout-all`) require `requireCsrfProtection`: strict `Origin`/`Referer` allowlist check (when present) plus constant-time double-submit validation (`opspilot_csrf` cookie ↔ `X-CSRF-Token` header).
- **Multi-tab refresh coordination:** Web Locks (`navigator.locks`) + `BroadcastChannel` client-side, plus a `5_000ms` server-side grace window returning `409 REFRESH_IN_PROGRESS` (without issuing a duplicate token or falsely revoking an active session). Replays outside the grace window or with mismatched tokens revoke the session and log `REFRESH_TOKEN_REUSE_DETECTED`.
- Uniform login errors and a dummy bcrypt comparison mitigate email enumeration; password hashing uses `bcryptjs` cost 12.

### 2. RBAC & IDOR Matrix
Self-registration always assigns `VIEWER`. Every protected route validates `User.tokenVersion` and the active `Session` row in PostgreSQL.

| Endpoint | `ADMIN` | `OPERATOR` | `VIEWER` |
| --- | :---: | :---: | :---: |
| `GET /api/products` | All | All | All |
| `POST /api/products` | Yes | Yes | `403` |
| `PATCH /api/products/:id/stock` | Yes | Yes | `403` |
| `GET /api/orders` / `GET /api/orders/:id` | All | All | Own only (`403` otherwise) |
| `POST /api/orders` | Yes | Yes | Yes (own order) |
| `PATCH /api/orders/:id/status` | Yes | Yes | `403` |
| `POST /api/ai/extract-document` | Yes | Yes | Yes |
| `GET /api/ai/extractions` / `/:id` | All | All | Own only (`403` otherwise) |
| `POST /api/ai/ops-assistant` | All tools | All tools | RBAC-scoped tools |
| `GET /api/audit-logs` / `GET /api/audit-logs/verify` | Yes | Yes | `403` |

### 3. Transactional Inventory, Checkout & Idempotency
Inside `orderService.createOrder` (one Prisma interactive `$transaction`):
1. Acquires `pg_advisory_xact_lock` on `(userId, idempotencyKey)` when `Idempotency-Key` is provided so concurrent duplicate retries serialize cleanly. Identical payloads replay the saved response with `Idempotency-Replayed: true`; mismatched payloads return `409 IDEMPOTENCY_KEY_REUSED`. Keys are scoped per user.
2. Locks requested products in deterministic sorted SKU order (`ORDER BY sku ASC FOR UPDATE`) to avoid AB-BA deadlocks and overselling under concurrent checkouts.
3. Computes all totals server-side from authoritative `Product.unitPriceCents`, decrements stock, inserts `Order` + `OrderItem` snapshots, writes a hash-chained `AuditLog` event, and persists the idempotency record atomically.
4. Order cancellation locks `Order` before `Product` (`ORDER BY sku ASC`), restoring stock once and keeping `FULFILLED`/`CANCELLED` terminal.
5. PostgreSQL `CHECK` constraints enforce `stock >= 0`, `lowStockThreshold >= 0`, `quantity > 0`, `unitPriceCents > 0`, `lineTotalCents >= 0`, `totalCents >= 0`, and `extraction.totalAmount IS NULL OR >= 0`.

### 4. Append-Only, Hash-Chained Audit Log
- `AuditLog` rows carry contiguous `sequenceNumber`, `prevHash`, and canonical SHA-256 `eventHash` serialized by `pg_advisory_xact_lock(91827364501)`.
- Sensitive metadata keys (`password`, `token`, `secret`, `apiKey`, `authorization`, `cookie`, etc.) are recursively replaced with `[REDACTED]`.
- PostgreSQL trigger `audit_log_no_update_delete` blocks normal `UPDATE` and `DELETE` statements (`ERRCODE 55000`).
- Verify integrity via `GET /api/audit-logs/verify` or `npm --workspace=backend run audit:verify`.

### 5. AI Document Extraction & Read-Only Ops Assistant (`@google/genai`)
- Strict upload validation: matching `.txt <-> text/plain` or `.pdf <-> application/pdf`, `<= 5 MB`, single file, `%PDF-` magic byte inspection, unpooled `Uint8Array.from(buffer)` isolation for `pdf-parse`, `10s` parse timeout, null-byte and strict fatal UTF-8 validation for `.txt`, and `50,000` char cap.
- Source document text is framed inside `<untrusted_document>` delimiters.
- Mock mode (`GEMINI_MOCK_MODE=true`) **never fabricates** missing vendors, invoice numbers, SKUs, prices, or totals — returning `null` / `[]` with explicit anomaly flags (`VENDOR_MISSING`, `INVOICE_NUMBER_MISSING`, `NO_LINE_ITEMS_FOUND`, `TOTAL_AMOUNT_MISSING`).
- Live Gemini extraction output is validated at runtime with Zod; invalid responses fail with `502 AI_INVALID_OUTPUT` and persist nothing.
- Ops Assistant exposes only allowlisted read-only tools (`getLowStockProducts`, `getOrderStatus`, `getRecentAuditLogs`) with RBAC/IDOR checks inside `executeAllowlistedTool`, caps at `5` iterations and `8` total tool calls with duplicate `(toolName, args)` deduplication, and never retries `generateContentStream` after the first token chunk is emitted.

---

## Repository Layout

```text
operations-pilot/
├── backend/
│   ├── prisma/                # schema.prisma, versioned migrations, idempotent seed.ts
│   ├── src/
│   │   ├── config/            # Fail-closed Zod env validation (parseEnv)
│   │   ├── routes/            # Express 5 routers + rate limiters + auth/RBAC/CSRF
│   │   ├── controllers/       # Thin HTTP adapters
│   │   ├── services/          # Transactions, sessions, PDF/TXT extraction, AI tools
│   │   ├── repositories/      # Prisma & raw SQL lock/advisory queries
│   │   ├── middleware/        # auth, csrf, rbac, rateLimit, upload, validate, error
│   │   ├── validators/        # Zod request/query/AI schemas
│   │   ├── lib/               # prisma, jwt, cookies, crypto, logger, errors, gemini
│   │   ├── scripts/           # verify-audit.ts, prune-data.ts
│   │   └── docs/              # OpenAPI 3.0.3 spec served at /api/docs
│   └── tests/                 # Unit, env, auth/RBAC/CSRF, concurrency, audit, AI tests
├── frontend/
│   ├── nginx.conf             # Hardened Nginx proxy (CSP, security headers, SSE)
│   └── src/
│       ├── context/           # AuthContext (in-memory token + BroadcastChannel sync)
│       ├── lib/               # API client (Web Locks refresh, SSE reader)
│       ├── components/        # Layout, ProtectedRoute, Badge, StateViews
│       ├── pages/             # Login, Register, Inventory, Extractions, Assistant, AuditLogs
│       └── test/              # Vitest + React Testing Library tests
├── e2e/                       # Playwright end-to-end tests (incl. multi-tab session test)
├── docs/                      # Architecture, threat model, hardening, retention, runbook
├── docker-compose.yml         # Fail-closed local/demo stack (loopback-only ports)
├── docker-compose.prod.yml    # Production override (no host DB/API ports, read-only rootfs)
└── .github/workflows/ci.yml
```

---

## Setup & Environment Configuration

1. Copy `.env.example` to `.env` and generate strong distinct secrets (Compose fails closed if missing; `NODE_ENV=production` rejects placeholder strings and low entropy):
   ```bash
   cp .env.example .env
   node -e "console.log(require('crypto').randomBytes(36).toString('base64url'))"
   ```
2. For plain HTTP local smoke tests against `http://localhost:5173`, set `COOKIE_SECURE=false` in `.env` (leave `true` behind TLS in production).
3. Start the Docker Compose stack:
   ```bash
   docker compose up -d --build
   ```
   - **Frontend (Nginx proxy):** `http://localhost:5173`
   - **API Docs (Swagger UI):** `http://localhost:5173/api/docs` (or `http://localhost:4000/api/docs`)
   - **Health Check:** `http://localhost:5173/health`
4. Production hardening override (requires `GEMINI_API_KEY`, removes Postgres & backend host ports, enables read-only backend rootfs and `COOKIE_SECURE=true`):
   ```bash
   docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
   ```
5. Seed sample data from the host against the loopback Postgres port (the slim backend image omits devDependencies like `tsx`):
   ```bash
   DATABASE_URL="postgresql://opspilot:<POSTGRES_PASSWORD>@127.0.0.1:5432/operations_pilot?schema=public" \
     JWT_ACCESS_SECRET="<JWT_ACCESS_SECRET>" \
     JWT_REFRESH_SECRET="<JWT_REFRESH_SECRET>" \
     npm --workspace=backend run seed
   ```

### Local Development Demo Credentials (for disposable local databases only)

| Role | Email | Password |
| --- | --- | --- |
| `ADMIN` | `admin@opspilot.local` | `AdminPass123!` |
| `OPERATOR` | `operator@opspilot.local` | `OperatorPass123!` |
| `VIEWER` | `viewer@opspilot.local` | `ViewerPass123!` |

*(Production frontend builds omit hardcoded quick-fill buttons unless built with `VITE_SHOW_DEMO_ACCOUNTS=true`.)*

---

## Verification Commands

```bash
# Type-check both workspaces
npm run typecheck

# Backend unit & fail-closed env tests (no DB required)
npm --workspace=backend exec vitest run tests/unit.test.ts tests/env.test.ts

# Full backend integration, RBAC/CSRF, concurrency & audit integrity tests (disposable PostgreSQL test DB)
npm test

# Frontend component tests (Vitest + React Testing Library)
npm run test:frontend

# Playwright browser E2E tests (against running stack at E2E_BASE_URL, default http://localhost:5173)
npm run test:e2e

# Verify audit hash chain / prune expired sessions & idempotency keys (retains AuditLog)
npm --workspace=backend run audit:verify
npm --workspace=backend run data:prune

# Production builds
npm run build
```

---

## Known Limitations

- **Audit log trust boundary:** Trigger `audit_log_no_update_delete` blocks `UPDATE`/`DELETE` for normal DB sessions, but a PostgreSQL superuser/owner can disable triggers or `TRUNCATE` the table. External append-only log shipping is required for stronger tamper resistance.
- **Pre-migration audit rows:** Existing databases upgraded via `20261223000000_hardening` seal pre-migration rows with a `migrated` digest (`prevHash` = zeros); fresh databases verify continuously from sequence `1`.
- **Single-instance rate limiting:** `rateLimit.middleware.ts` uses a bounded in-memory `Map` (`MAX_BUCKETS = 10_000`). Counters reset on restart and do not coordinate across multiple backend replicas.
- **AI & PDF parsing:** Valid JSON passing Zod validation can still misread ambiguous scans. `pdf-parse` runs in-process (capped at 5 MB and 10s timeout); adversarial PDFs can still spike CPU/memory.
- **Dependency audit:** `npm audit` reports `4 high` advisories confined to the `prisma@6.16.2 -> @prisma/config -> deepmerge-ts / effect` CLI chain (not imported at runtime by Express). Fixing them currently requires a breaking major upgrade to `prisma@8.0.0-rc.46`, deferred to keep the Prisma 6 stack.
- **Not certified for compliance regimes:** No claim of GDPR certification, SOC 2 compliance, absolute immutability, or immunity to all prompt-injection attacks.
