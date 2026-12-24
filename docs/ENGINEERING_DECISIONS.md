# Engineering Decisions Log

Key architectural, security, and database trade-offs made in OperationsPilot, framed around the problem each solves and what simpler or heavier alternatives were rejected.

## 1. Flat Monorepo Layers (`routes -> controllers -> services -> repositories`)
- **Problem:** Keep the codebase easy to navigate, test, and explain without DI magic or microservice sprawl.
- **Decision:** Direct ES module imports across thin controllers, transactional services, and repository wrappers.
- **Trade-off:** Harder to swap implementations automatically at runtime, mitigated by keeping external boundaries thin (e.g., `geminiGateway` object spyable in Vitest).

## 2. In-Memory Access Tokens + HttpOnly Rotating Refresh Cookies
- **Problem:** Storing JWTs in `localStorage` exposes 7-day refresh credentials to any XSS payload.
- **Decision:** Keep short-lived access JWTs strictly in JS memory and store rotating refresh tokens in `HttpOnly`, `SameSite=Lax`, `Path=/api/auth` cookies (`Secure` in production/default). Store only SHA-256 hashes in a per-device `Session` table.
- **Trade-off:** Page reloads trigger one silent cookie refresh (`POST /api/auth/refresh`, skipped when `opspilot_csrf` cookie is absent). Cookie endpoints require CSRF protection (`Origin` check + double-submit `X-CSRF-Token`).

## 3. Refresh-Token Concurrency: Grace Window (`409`) + Web Locks
- **Problem:** Two browser tabs refreshing the same cookie simultaneously race against the `FOR UPDATE` row lock; naive rotation treats the second tab as a replay attack and revokes the user's legitimate session.
- **Decision:** Combine client-side Web Locks (`navigator.locks`) + `BroadcastChannel` with a server-side `5_000ms` window checking `prevRefreshTokenHash`. Inside the window, return `409 REFRESH_IN_PROGRESS` **without** issuing a second token and **without** revoking the session. Replays outside the window or with any other digest still revoke the session and log `REFRESH_TOKEN_REUSE_DETECTED`.
- **Trade-off:** Adds `prevRefreshTokenHash` and `rotatedAt` columns on `Session`, but avoids both false-positive logouts and widening token-theft replay exposure.

## 4. Global Lock Hierarchy + Advisory-Locked Idempotency
- **Problem:** Concurrent checkouts can oversell stock or deadlock on opposite SKU orderings; duplicate retries can double-charge/double-deduct; concurrent cancellations can double-restore stock.
- **Decision:** Single PostgreSQL transaction per mutation acquiring locks strictly in order: idempotency advisory lock (`createOrder`) -> `Order FOR UPDATE` (`updateStatus`) -> `Product ORDER BY sku ASC FOR UPDATE` -> audit advisory lock (`91827364501`). Monetary totals are always computed server-side from authoritative `Product.unitPriceCents`.
- **Trade-off:** Serializes overlapping mutations on the same SKU or audit tip slightly, which is well within throughput needs for a single PostgreSQL 16 operations platform.

## 5. Hash-Chained, Trigger-Guarded `AuditLog` (With Honest Limits)
- **Problem:** README previously called `AuditLog` "immutable" without database enforcement or tamper evidence.
- **Decision:** Add contiguous `sequenceNumber`, `prevHash`, and canonical SHA-256 `eventHash` serialized by `pg_advisory_xact_lock`, plus a `BEFORE UPDATE OR DELETE` trigger raising `ERRCODE 55000`. Provide `GET /api/audit-logs/verify` and `npm --workspace=backend run audit:verify`.
- **Trade-off & honesty:** A PostgreSQL superuser/owner can still disable triggers or `TRUNCATE` the table. This provides tamper **evidence** and blocks normal application mutations, not absolute immutability against host compromise.

## 6. Strict Upload Verification & `Uint8Array.from(buffer)` PDF Isolation
- **Problem:** Browser-provided MIME types and extensions can be spoofed; additionally, `pdf-parse` v1.1.1's bundled `pdf.js` v1.10.100 throws `bad XRef entry` on pooled Node.js `Buffer` views in Node 24/26.
- **Decision:** Enforce exact `.txt <-> text/plain` and `.pdf <-> application/pdf` pairing, `%PDF-` magic byte inspection, null-byte and fatal UTF-8 validation for TXT, `10s` parse timeout, `50,000` char truncation cap, and pass `Uint8Array.from(file.buffer)` (unpooled copy) to `pdf-parse`.
- **Trade-off:** Allocates a brief copy of uploaded PDF bytes (bounded to `5 MB` by Multer), eliminating intermittent slab-offset parse failures.

## 7. Zero Fabricated AI Fallback Values & Bounded Read-Only Tool Loop
- **Problem:** Older mock extraction invented fallback vendors, invoice numbers, SKUs, and `$99.00` line items when documents were unparseable; unbounded tool calls risk excessive DB queries or prompt-injection abuse.
- **Decision:** Return `null` / `[]` with explicit anomaly flags (`VENDOR_MISSING`, `INVOICE_NUMBER_MISSING`, `NO_LINE_ITEMS_FOUND`, `TOTAL_AMOUNT_MISSING`). Wrap source text in `<untrusted_document>` delimiters, enforce allowlisted read-only tools with RBAC/IDOR checks inside `executeAllowlistedTool`, cap total calls at `8` (`MAX_TOOL_ITERATIONS = 5`), deduplicate identical `(toolName, canonicalJson(args))`, and disallow retrying `generateContentStream` after the first emitted token.

## 8. Single-Instance In-Memory Rate Limiter
- **Problem:** Abuse protection is needed on login, registration, refresh, document extraction, and assistant streaming without adding Redis infrastructure.
- **Decision:** Bounded `Map` (`MAX_BUCKETS = 10_000`) with expired bucket sweeping and sliding-window `Retry-After` / `RateLimit-*` headers.
- **Trade-off:** Resets on restart and does **not** synchronize limits across multiple backend replicas. Documented explicitly as a single-instance control.

## 9. Fail-Closed Production Config & Separate Demo Quick-Fill Gate
- **Problem:** Local convenience defaults (fallback DB/JWT secrets, `COOKIE_SECURE=false`, plaintext demo passwords in login UI) silently leak into production deployments if unguarded.
- **Decision:** `parseEnv` rejects placeholders, low-entropy secrets (`< 12` unique chars), identical access/refresh secrets, wildcard CORS, and missing Gemini keys when `GEMINI_MOCK_MODE=false` under `NODE_ENV=production`. Compose uses `:?` required vars and a separate `docker-compose.prod.yml` override. `LoginPage.tsx` ships demo quick-fill credentials only when `DEV` or `VITE_SHOW_DEMO_ACCOUNTS=true`.

## 10. Dependency Upgrade Restraint (`vitest` 4.x vs `prisma` 6.x)
- **Problem:** Baseline `npm audit` showed 2 critical + 1 moderate dev advisories (`vitest`/`tinypool`/`@vitest/mocker`) and 4 high CLI-only advisories (`prisma@6.16.2 -> @prisma/config -> deepmerge-ts, effect`).
- **Decision:** Upgrade `vitest` to `4.1.12` (eliminating all critical and moderate advisories). Keep `prisma@6.16.2` pinned rather than forcing a breaking major upgrade to `prisma@8.0.0-rc.46`, and document the CLI-only risk transparently.
