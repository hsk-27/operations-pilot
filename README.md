# OperationsPilot

**Inventory, Order Management, and AI-Assisted Operations Platform.**

OperationsPilot is a full-stack TypeScript monorepo built with Express 5, PostgreSQL 16, Prisma 6, React 19, Vite, and the official `@google/genai` SDK. It implements role-based access control, rotating cookie sessions with CSRF protection, deadlock-free concurrent order checkout, idempotent retries, an append-only hash-chained audit trail, hardened document extraction, and a read-only streaming operations assistant.

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Backend** | Node.js 24 LTS, TypeScript 5 (`strict`, `noUncheckedIndexedAccess`), Express 5, Prisma 6, Zod 4, `bcryptjs`, `jsonwebtoken`, `helmet`, `multer`, `pdf-parse`, `swagger-ui-express`, `@google/genai` |
| **Database** | PostgreSQL 16 with versioned SQL migrations, row/advisory locks, `CHECK` constraints, and PL/pgSQL triggers |
| **Frontend** | React 19, TypeScript 5 (`strict`), Vite 6, React Router 7, Tailwind CSS 4 |
| **Infrastructure** | Docker Compose, Nginx 1.27 (non-root Node.js backend, CSP, SSE proxy), GitHub Actions |
| **Testing** | Vitest 4, Supertest, React Testing Library, Playwright (Chromium) |

---

## Architecture

```mermaid
flowchart LR
  Browser["React 19 SPA"]
  Nginx["Nginx Reverse Proxy"]
  API["Express 5 API (Node.js 24)"]
  PG["PostgreSQL 16"]
  Gemini["Google Gemini API / Mock Mode"]

  Browser -->|HTTP / HTTPS| Nginx
  Nginx -->|Static assets| Browser
  Nginx -->|/api & /health| API
  API -->|Prisma 6 + raw SQL locks| PG
  API -->|Timeout + bounded retry| Gemini
```

The backend follows a flat layered flow with direct module imports and zero dependency-injection frameworks:

`routes -> controllers -> services -> repositories -> PostgreSQL`

For deeper technical details, see:
- [Architecture Overview](./docs/ARCHITECTURE.md)
- [Engineering Decisions](./docs/ENGINEERING_DECISIONS.md)
- [Security Policy](./SECURITY.md)
- [Threat Model](./docs/THREAT_MODEL.md)
- [Security Hardening Controls](./docs/SECURITY_HARDENING.md)
- [Data Retention & Lifecycle](./docs/DATA_RETENTION.md)
- [Verification & Operations Runbook](./docs/DEMO_RUNBOOK.md)

---

## Key Capabilities

### Authentication, Sessions & CSRF
- Short-lived access JWTs (`15m` default) are kept strictly in React memory (`localStorage` and `sessionStorage` are never written).
- Rotating refresh JWTs (`7d` default) are delivered via `HttpOnly`, `SameSite=Lax`, `Path=/api/auth` cookies (`Secure` by default in production and `docker-compose.yml`). Refresh tokens are omitted from JSON responses.
- Per-device `Session` records store only SHA-256 digests (`refreshTokenHash`, `prevRefreshTokenHash`), supporting single-session `POST /api/auth/logout` and global `POST /api/auth/logout-all`.
- State-changing cookie routes (`/api/auth/refresh`, `/api/auth/logout`, `/api/auth/logout-all`) require `requireCsrfProtection`: strict `Origin`/`Referer` allowlist validation (when present) plus constant-time double-submit comparison between `opspilot_csrf` and `X-CSRF-Token`.
- Cross-tab refresh concurrency is coordinated via Web Locks (`navigator.locks`) and `BroadcastChannel` client-side, plus a `5_000ms` server-side grace window returning `409 REFRESH_IN_PROGRESS` without issuing duplicate tokens or revoking active sessions. Unrecognized or expired-grace replays revoke the session and record `REFRESH_TOKEN_REUSE_DETECTED`.
- `bcryptjs` (cost 12), uniform login error messages, and a precomputed dummy hash comparison mitigate email enumeration.

### Role-Based Access Control & Ownership Matrix
Self-registration always assigns `VIEWER`. Every protected endpoint verifies `User.tokenVersion` and an active `Session` row against PostgreSQL.

| Endpoint | `ADMIN` | `OPERATOR` | `VIEWER` |
| --- | :---: | :---: | :---: |
| `GET /api/products` | All | All | All |
| `POST /api/products` | Yes | Yes | `403` |
| `PATCH /api/products/:id/stock` | Yes | Yes | `403` |
| `GET /api/orders`, `GET /api/orders/:id` | All | All | Own only (`403` otherwise) |
| `POST /api/orders` | Yes | Yes | Own order |
| `PATCH /api/orders/:id/status` | Yes | Yes | `403` |
| `POST /api/ai/extract-document` | Yes | Yes | Yes |
| `GET /api/ai/extractions`, `/:id` | All | All | Own only (`403` otherwise) |
| `POST /api/ai/ops-assistant` | All tools | All tools | RBAC-scoped tools |
| `GET /api/audit-logs`, `GET /api/audit-logs/verify` | Yes | Yes | `403` |

### Concurrency-Safe Checkout, Inventory & Idempotency
Inside a single Prisma interactive `$transaction`:
1. Acquires a transaction-scoped advisory lock on `(userId, idempotencyKey)` when `Idempotency-Key` is supplied so concurrent duplicate retries serialize cleanly. Matching request hashes replay the saved `201` response with `Idempotency-Replayed: true`; payload mismatches return `409 IDEMPOTENCY_KEY_REUSED`.
2. Locks requested `Product` rows in deterministic sorted SKU order (`ORDER BY sku ASC FOR UPDATE`) to eliminate AB-BA deadlocks and overselling.
3. Computes all totals server-side from authoritative `Product.unitPriceCents`, decrements stock, inserts `Order` + historical `OrderItem` snapshots, appends a hash-chained `AuditLog` entry, and persists the idempotency record atomically.
4. Order cancellation enforces a strict state machine (`PENDING -> CONFIRMED|CANCELLED`, `CONFIRMED -> FULFILLED|CANCELLED`, terminal `FULFILLED`/`CANCELLED`) and locks `Order` before `Product` (`ORDER BY sku ASC`) to restore stock once.
5. PostgreSQL `CHECK` constraints enforce non-negative stock, non-negative low-stock thresholds, positive quantities, positive unit prices, and non-negative order/extraction totals.

### Append-Only Hash-Chained Audit Log
- `AuditLog` entries maintain contiguous `sequenceNumber`, `prevHash`, and canonical SHA-256 `eventHash` serialized by `pg_advisory_xact_lock(91827364501)`.
- Sensitive metadata keys (`password`, `secret`, `token`, `authorization`, `cookie`, `apiKey`, `databaseUrl`, `dsn`, `csrf`, `credential`) are recursively redacted to `[REDACTED]`.
- PostgreSQL trigger `audit_log_no_update_delete` blocks standard `UPDATE` and `DELETE` statements (`ERRCODE 55000`).
- Integrity verification is available via `GET /api/audit-logs/verify` (`200` valid, `409` mismatch/gap) and `npm --workspace=backend run audit:verify`.

### AI Document Extraction & Read-Only Ops Assistant
- **Upload validation:** Enforces exact `.txt <-> text/plain` and `.pdf <-> application/pdf` pairing, `<= 5 MB` single-file limit, `%PDF-` signature check, unpooled `Uint8Array.from(buffer)` isolation for `pdf-parse`, `10s` parse timeout, null-byte rejection and strict fatal UTF-8 decoding for `.txt`, and `50,000` character truncation limit.
- **Structured extraction (`POST /api/ai/extract-document`):** Wraps source text inside `<untrusted_document>` delimiters, validates output at runtime with Zod (`502 AI_INVALID_OUTPUT` on invalid JSON/schema without persisting anything), and computes arithmetic mismatch flags (`TOTAL_MISMATCH`). When `GEMINI_MOCK_MODE=true`, missing fields return `null` / `[]` with explicit flags rather than fabricated values.
- **Streaming assistant (`POST /api/ai/ops-assistant`):** Streams Server-Sent Events (`tool_call`, `tool_result`, `token`, `done`, `error`) using an allowlist of three read-only tools (`getLowStockProducts`, `getOrderStatus`, `getRecentAuditLogs`). RBAC and ownership checks execute inside the backend tool handler. Loops enforce `MAX_TOOL_ITERATIONS = 5`, `MAX_TOTAL_TOOL_CALLS = 8`, duplicate `(toolName, canonicalJson(args))` deduplication, bounded timeouts/retries, and zero retries after the first streamed chunk.

---

## Repository Structure

```text
operations-pilot/
├── backend/
│   ├── prisma/
│   │   ├── migrations/          # Versioned SQL migrations and constraints
│   │   ├── schema.prisma        # Relational schema and composite indexes
│   │   └── seed.ts              # Idempotent development seed script
│   ├── src/
│   │   ├── config/              # Fail-closed Zod env validation (parseEnv)
│   │   ├── routes/              # Express 5 routers, rate limiters, guards
│   │   ├── controllers/         # Thin HTTP/SSE adapters
│   │   ├── services/            # Domain logic, transactions, AI orchestration
│   │   ├── repositories/        # Prisma queries and raw SQL lock helpers
│   │   ├── middleware/          # Auth, CSRF, RBAC, rate limit, upload, validation, errors
│   │   ├── validators/          # Zod schemas
│   │   ├── lib/                 # Prisma, JWT, cookies, crypto, logger, errors, Gemini
│   │   ├── scripts/             # audit:verify and data:prune CLIs
│   │   └── docs/                # OpenAPI 3.0.3 specification (/api/docs)
│   └── tests/                   # Unit, env, auth/RBAC/CSRF, concurrency, audit, AI suites
├── frontend/
│   ├── nginx.conf               # Hardened reverse proxy (CSP, headers, SSE)
│   └── src/
│       ├── context/             # AuthContext (in-memory token + BroadcastChannel)
│       ├── lib/                 # Fetch client (Web Locks refresh, SSE reader)
│       ├── components/          # Layout, ProtectedRoute, Badges, StateViews
│       ├── pages/               # Login, Register, Inventory, Extractions, Assistant, AuditLogs
│       └── test/                # Vitest + React Testing Library suite
├── e2e/                         # Playwright Chromium end-to-end tests
├── docs/                        # Technical and operational documentation
├── docker-compose.yml           # Local stack (fail-closed secrets, loopback ports)
├── docker-compose.prod.yml      # Production override (no host DB/API ports, read-only rootfs)
└── .github/workflows/ci.yml     # CI pipeline
```

---

## Getting Started

### Prerequisites
- Node.js 24 LTS and npm 11+
- Docker Desktop / Docker Engine with Compose v2 (for containerized runs or PostgreSQL 16)

### 1. Configure Environment Variables

Copy `.env.example` to `.env` (for Docker Compose) and/or `backend/.env` (for local host development), then replace all placeholder values with unique random secrets:

```bash
cp .env.example .env
node -e "console.log(require('node:crypto').randomBytes(36).toString('base64url'))"
```

Startup fails closed under `NODE_ENV=production` (and inside Docker Compose) if secrets are missing, duplicated, weak (`< 12` unique characters), or match known development placeholders.

For plain-HTTP local smoke tests against `http://localhost:5173`, set `COOKIE_SECURE=false` in `.env`. Keep `COOKIE_SECURE=true` behind HTTPS.

### 2. Start with Docker Compose

```bash
docker compose up -d --build
```

Default loopback endpoints:
- **Web App (Nginx):** `http://localhost:5173`
- **API Docs (Swagger UI):** `http://localhost:5173/api/docs`
- **Health Check:** `http://localhost:5173/health`

Customize host bindings via `POSTGRES_PORT`, `BACKEND_PORT`, and `FRONTEND_PORT` in `.env` (and keep `CORS_ORIGIN` aligned with the frontend origin).

For production deployments behind a TLS-terminating reverse proxy:

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

`docker-compose.prod.yml` removes host port mappings for PostgreSQL and the backend, enables a read-only backend root filesystem with `/tmp` tmpfs, forces `COOKIE_SECURE=true`, sets `GEMINI_MOCK_MODE=false`, and requires `GEMINI_API_KEY`.

### 3. Seed Development Data

The slim backend runner image excludes `devDependencies` (including `tsx`), so run the idempotent seed script from the host against the database port:

```bash
DATABASE_URL="postgresql://opspilot:<POSTGRES_PASSWORD>@127.0.0.1:5432/operations_pilot?schema=public" \
  JWT_ACCESS_SECRET="<JWT_ACCESS_SECRET>" \
  JWT_REFRESH_SECRET="<JWT_REFRESH_SECRET>" \
  npm --workspace=backend run seed
```

Default accounts created strictly for local development:

| Role | Email | Password |
| --- | --- | --- |
| `ADMIN` | `admin@opspilot.local` | `AdminPass123!` |
| `OPERATOR` | `operator@opspilot.local` | `OperatorPass123!` |
| `VIEWER` | `viewer@opspilot.local` | `ViewerPass123!` |

Production frontend builds omit the quick-fill demo credentials panel unless explicitly built with `VITE_SHOW_DEMO_ACCOUNTS=true`.

### 4. Local Host Development

```bash
npm ci
cp .env.example backend/.env   # populate secrets and DB URL
npm --workspace=backend run prisma:generate
npm --workspace=backend run prisma:deploy
npm run seed
npm run dev:backend            # terminal 1
npm run dev:frontend           # terminal 2
```

Set `GEMINI_MOCK_MODE=false` and `GEMINI_API_KEY=<key>` to use the live Gemini API.

---

## Testing & Verification

```bash
# Type-check backend and frontend
npm run typecheck

# Backend unit and environment validation tests (no database required)
npm --workspace=backend exec vitest run tests/unit.test.ts tests/env.test.ts

# Backend PostgreSQL integration, RBAC/CSRF, concurrency, audit integrity, and AI tests
npm test

# Frontend component tests (Vitest + React Testing Library)
npm run test:frontend

# End-to-end Playwright Chromium suite (defaults to http://localhost:5173)
npm run test:e2e

# Production builds
npm run build
```

---

## Operational Maintenance

```bash
# Verify the SHA-256 AuditLog hash chain (exits non-zero on tamper or sequence gap)
npm --workspace=backend run audit:verify

# Prune expired IdempotencyKey rows and expired/revoked Session rows older than SESSION_RETENTION_DAYS (default 30)
# Never deletes AuditLog entries; records a hash-chained DATA_PRUNED event
SESSION_RETENTION_DAYS=30 npm --workspace=backend run data:prune
```

---

## API Overview

Full OpenAPI 3.0.3 documentation is served at `/api/docs`.

| Group | Endpoints |
| --- | --- |
| **Health** | `GET /health` |
| **Auth** | `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout`, `POST /api/auth/logout-all`, `GET /api/auth/me` |
| **Inventory** | `GET /api/products`, `POST /api/products`, `PATCH /api/products/:id/stock` |
| **Orders** | `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders`, `PATCH /api/orders/:id/status` |
| **AI & Docs** | `POST /api/ai/extract-document`, `GET /api/ai/extractions`, `GET /api/ai/extractions/:id`, `POST /api/ai/ops-assistant` |
| **Audit** | `GET /api/audit-logs`, `GET /api/audit-logs/verify` |

All errors follow a consistent envelope: `{ "error": { "code": "...", "message": "...", "details?": ... } }`.

---

## Security & Operational Limitations

- **Audit log trust boundary:** Trigger `audit_log_no_update_delete` blocks standard `UPDATE` and `DELETE` operations, but PostgreSQL superusers or table owners can disable triggers or `TRUNCATE` the table. External append-only log shipping is required for stronger tamper resistance.
- **Pre-migration audit rows:** Databases upgraded in place from `20261221000000_init` via `20261223000000_hardening` seal pre-existing rows with a migration digest (`prevHash` of zeros). Fresh databases verify continuously from sequence `1`.
- **Rate limiting scope:** The sliding-window rate limiter stores counters in process memory (`MAX_BUCKETS = 10_000`), resets on restart, and does not synchronize across multiple backend replicas.
- **Document parsing & LLM accuracy:** `pdf-parse` executes in-process (capped at 5 MB and a `10s` timeout). Runtime Zod validation guarantees schema validity only, not factual OCR accuracy.
- **CLI dependency advisories:** `npm audit` currently reports `4 high` advisories confined to the `prisma@6.16.2 -> @prisma/config -> deepmerge-ts / effect` CLI chain (not imported by Express runtime handlers). Remediation currently requires upgrading to the breaking `prisma@8.0.0-rc.46` release candidate.
- **Compliance scope:** OperationsPilot does not claim SOC 2 compliance, GDPR certification, absolute immutability, or immunity to all prompt-injection attacks.
