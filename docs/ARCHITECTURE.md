# OperationsPilot Architecture

OperationsPilot is a full-stack TypeScript monorepo built with a deliberately flat, readable architecture (`routes -> controllers -> services -> repositories -> PostgreSQL`) without dependency-injection containers, Redux, message brokers, or microservices.

## System Topology

```mermaid
flowchart LR
  Browser["React 19 SPA (Vite / Tailwind CSS 4)"]
  Nginx["Nginx Reverse Proxy (CSP, headers, SSE proxy)"]
  API["Express 5 API (Node.js 24, TS strict)"]
  PG["PostgreSQL 16 (Prisma 6 + raw SQL locks)"]
  Gemini["Google Gemini API (@google/genai) or Mock Mode"]

  Browser -->|HTTPS / HTTP loopback| Nginx
  Nginx -->|Static assets| Browser
  Nginx -->|/api & /health| API
  API -->|Prisma Client + $transaction| PG
  API -->|Timeout + bounded retry| Gemini
```

## Backend Layer Responsibilities

- `src/config/env.ts` — Zod startup validation (`parseEnv`); fails closed in `NODE_ENV=production` on missing, weak, duplicated, or placeholder secrets, wildcard CORS, or invalid durations.
- `src/routes/` — Express 5 routers applying per-route rate limiters, `authenticate`, `authorize(...roles)`, `requireCsrfProtection`, `documentUpload`, and Zod validation middleware.
- `src/controllers/` — Thin HTTP adapters mapping validated inputs and `req.user` to service calls, cookies, SSE frames, and status codes.
- `src/services/` — Domain logic, transactions, state machines, auth session rotation, PDF/TXT validation, AI extraction, and allowlisted read-only assistant tool loop.
- `src/repositories/` — Data access helpers (Prisma queries + parameterized raw SQL row locks and advisory locks).
- `src/middleware/` — Auth/session verification, RBAC guard, CSRF double-submit + Origin check, bounded in-memory sliding-window rate limiter, Multer memory upload filter, request ID correlation, Zod validation, and centralized JSON error handler (`{ error: { code, message, details? } }`).
- `src/lib/` — Prisma singleton, JWT signing/verification, cookies, SHA-256/constant-time comparison/canonical JSON, structured redacting logger, custom `AppError`, and Gemini gateway wrapper.

## Key Security & Concurrency Flows

### Authentication & Session Lifecycle
- Access tokens are short-lived JWTs (`15m` default) held strictly in frontend JS memory (never `localStorage` or `sessionStorage`).
- Refresh tokens are rotating JWTs (`7d` default) stored as `HttpOnly`, `SameSite=Lax`, `Path=/api/auth` cookies (`Secure` in production / default). Only SHA-256 digests (`refreshTokenHash`, `prevRefreshTokenHash`) are persisted in PostgreSQL `Session`.
- Every protected request checks both `User.tokenVersion` and the backing `Session` row (`revokedAt IS NULL && expiresAt > NOW()`).
- State-changing cookie endpoints (`/api/auth/refresh`, `/api/auth/logout`, `/api/auth/logout-all`) require `requireCsrfProtection`: Origin/Referer allowlist check (when header is present) + constant-time double-submit match between `opspilot_csrf` cookie and `X-CSRF-Token` header.
- Concurrent multi-tab refresh coordination uses Web Locks (`navigator.locks`) + `BroadcastChannel` client-side, plus a `5_000ms` server-side grace window on `prevRefreshTokenHash` returning `409 REFRESH_IN_PROGRESS` (never issuing a duplicate token and never falsely revoking an active session). Late/unrecognized replays revoke the session and commit a `REFRESH_TOKEN_REUSE_DETECTED` audit entry before returning `401`.

### Global Lock Hierarchy (Deadlock Prevention)

Every transaction acquires PostgreSQL locks in one consistent order:

1. Optional `pg_advisory_xact_lock` on `(userId, idempotencyKey)` (`createOrder` only)
2. `Order` row `FOR UPDATE` (`updateStatus` only)
3. `Product` rows `ORDER BY sku ASC FOR UPDATE` (`createOrder`, `updateStatus` cancel restock, `adjustStock`)
4. `pg_advisory_xact_lock(91827364501)` (`auditRepository.create` always executes last before commit)

### Append-Only Hash-Chained Audit Log
- `auditRepository.create` takes the transaction-scoped advisory lock, reads the highest `sequenceNumber` and `eventHash`, redacts sensitive metadata keys, computes `sha256Hex(canonicalJson(...))`, and inserts inside the caller's transaction so audit records commit or roll back atomically with business state.
- PostgreSQL trigger `audit_log_no_update_delete` blocks normal `UPDATE` and `DELETE` statements (`ERRCODE 55000`).
- `auditService.verifyChain` (`GET /api/audit-logs/verify` and `npm --workspace=backend run audit:verify`) validates contiguous sequences, `prevHash` links, and recomputed digests.

### AI Document Extraction & Read-Only Assistant
- Uploads require matching `.txt <-> text/plain` or `.pdf <-> application/pdf`, `<= 5 MB`, single file, `%PDF-` magic bytes (for PDF), unpooled `Uint8Array.from(buffer)` isolation for `pdf-parse`, `10s` parse timeout, null-byte rejection and strict fatal UTF-8 decoding (for TXT), and `50,000` char cap.
- Source text is wrapped inside `<untrusted_document>...</untrusted_document>` delimiters.
- Mock mode never fabricates vendors, invoice numbers, SKUs, prices, or totals (`null` / `[]` + explicit missing flags).
- Assistant tools are strictly allowlisted read-only functions (`getLowStockProducts`, `getOrderStatus`, `getRecentAuditLogs`), validated with Zod, and RBAC/IDOR-enforced inside `executeAllowlistedTool`.
- Tool loops cap at `MAX_TOOL_ITERATIONS = 5` and `MAX_TOTAL_TOOL_CALLS = 8` with duplicate `(toolName, canonicalJson(args))` deduplication. Streaming never retries after emitting the first token chunk.

## Database Schema Summary

- `User` — Accounts, bcrypt hash, role (`ADMIN`, `OPERATOR`, `VIEWER`), `tokenVersion`.
- `Session` — Per-device refresh cookie hashes, grace window fields, expiry/revocation.
- `Product` — SKUs, integer cent prices, stock with `CHECK (stock >= 0)`, `lowStockThreshold` with `CHECK (>= 0)`, `version`.
- `Order` — Orders with `orderNumber`, `status` state machine, `CHECK ("totalCents" >= 0)`.
- `OrderItem` — Historical SKU/name/price snapshots, `CHECK (quantity > 0)`, `CHECK ("unitPriceCents" > 0)`, `CHECK ("lineTotalCents" >= 0)`.
- `IdempotencyKey` — Composite unique `(userId, key)` with `requestHash`, `statusCode`, `responseBody`, `expiresAt`.
- `DocumentExtraction` — Nullable `vendor`, `invoiceNumber`, `totalAmount` (`CHECK IS NULL OR >= 0`), `lineItems`, `flags`, `isMock`.
- `AuditLog` — Sequential `sequenceNumber`, `prevHash`, `eventHash`, trigger-guarded append-only table.

## Frontend Architecture

- `src/context/AuthContext.tsx` — In-memory auth session state, cookie-based hydration (only when `opspilot_csrf` exists), `BroadcastChannel` cross-tab sync, `logout`, `logoutAll`.
- `src/lib/api.ts` — `fetch` wrapper attaching in-memory Bearer token, `credentials: 'include'`, optional `X-CSRF-Token`, Web Locks single-flight refresh, `409` grace retry without false sign-out, and POST-based SSE stream reader.
- `src/pages/` — `LoginPage` (demo quick-fill gated behind `DEV` / `VITE_SHOW_DEMO_ACCOUNTS=true`), `RegisterPage`, `InventoryPage`, `ExtractionsPage`, `AssistantPage`, `AuditLogsPage`.
- `src/components/` — `Layout` (accessible responsive nav), `ProtectedRoute`, `Badge`, `StateViews`.
