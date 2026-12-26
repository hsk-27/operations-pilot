# Threat Model — OperationsPilot

Practical risk-rating methodology:
- **Critical:** Remote compromise, broad unauthorized access, or silent financial/stock corruption.
- **High:** Cross-user data access, session theft/hijack, privilege escalation, or insecure production defaults.
- **Medium:** Localized DoS, unreliable audit/data integrity, misleading AI output, or weak operational defenses.
- **Low:** Defense-in-depth gaps, information leakage of non-secret metadata, or UX/hygiene risks.

## Assets

| Asset | Location | Sensitivity |
| --- | --- | --- |
| User accounts & bcrypt password hashes | PostgreSQL `User` | High |
| Access JWTs & refresh token credentials | In-memory (client), `HttpOnly` cookie, SHA-256 digest in `Session` | High |
| Inventory quantities, prices & SKU metadata | PostgreSQL `Product` | High |
| Orders, line-item price snapshots & totals | PostgreSQL `Order`, `OrderItem` | High |
| Uploaded invoices / POs & extracted data | Request memory, PostgreSQL `DocumentExtraction` | High |
| Audit event log & hash chain | PostgreSQL `AuditLog` | High |
| Gemini API key, JWT secrets, DB credentials | Environment variables / Compose secrets | Critical |

## Threat Actors

1. Unauthenticated internet clients probing `/api/*`, `/health`, or `/api/docs`.
2. Malicious authenticated `VIEWER` attempting RBAC escalation or IDOR against other users.
3. Compromised user account or stolen refresh cookie.
4. Attacker submitting spoofed, oversized, or malformed `.txt`/`.pdf` uploads.
5. Attacker embedding prompt-injection instructions inside invoice text or chat history.
6. Operator deploying with default/weak environment variables or exposed DB ports.
7. Compromised or vulnerable npm/container dependencies.

## Verified Findings & Remediation Register

| ID | Threat Class | Affected Component | Attack Scenario & Impact | Severity | Baseline Control | Target Remediation | Regression Test |
| --- | --- | --- | --- | --- | --- | --- | --- |
| TM-01 | Weak production config / secrets | `docker-compose.yml`, `env.ts` | Backend runs with `NODE_ENV=production` using hardcoded fallback DB/JWT secrets; compromised token signing allows forging any `ADMIN` JWT. | **Critical** | Length check `>= 32`, distinct secrets | Fail-closed required Compose vars (`:?`), reject known placeholders & weak entropy in prod, bind Postgres to `127.0.0.1` in dev, separate prod override. | `env.test.ts` + Compose checks |
| TM-02 | Session theft via XSS | `auth.controller.ts`, `frontend/src/lib/api.ts` | Both access and refresh tokens live in `localStorage` and JSON bodies; any future XSS steals a 7-day refresh credential. | **High** | React escaping, no `dangerouslySetInnerHTML` | Access token in memory only; refresh token in `HttpOnly`, `SameSite=Lax`, `Secure` (prod) cookie; never returned in JSON. | `auth-rbac.test.ts` + Playwright |
| TM-03 | CSRF on cookie refresh/logout | `auth.routes.ts`, `auth.controller.ts` | Once refresh uses cookies, a malicious third-party site could trigger `/api/auth/refresh` or `/api/auth/logout`. | **High** | None (was Bearer-only) | Enforce strict `Origin` allowlist + double-submit CSRF cookie/header (`opspilot_csrf` ↔ `X-CSRF-Token`) on cookie endpoints. | `auth-rbac.test.ts` |
| TM-04 | Refresh-token concurrency race | `auth.service.ts`, `AuthContext.tsx` | Two simultaneous tabs refreshing the same token serialize at `FOR UPDATE`; the second request triggers reuse revocation and signs out a legitimate user. | **High** | Single-flight within one tab only | Cross-tab `navigator.locks` + `BroadcastChannel` + per-device `Session` table + short 5s grace returning `409 REFRESH_IN_PROGRESS` (no token issued; replay after grace or mismatch still revokes session). | `concurrency.test.ts` + Playwright multi-tab |
| TM-05 | Audit tampering & inaccurate claims | `schema.prisma`, `audit.repository.ts`, `README.md` | README claimed audit logs were "immutable", but app could `UPDATE`/`DELETE` `AuditLog` with no DB trigger or hash chain. | **High** | Append-only by app convention only | Hash-chained `AuditLog` (`sequenceNumber`, `prevHash`, `eventHash`) serialized via advisory lock, PostgreSQL `BEFORE UPDATE OR DELETE` trigger, verifier CLI (`audit:verify`), honest DB-owner caveats. | `audit-integrity.test.ts` |
| TM-06 | Synthetic financial fabrication | `ai.service.ts` (`buildMockExtractionJson`) | Fallback invented `SKU-GEN-001`, `$99.00`, `Mock Industrial Supply Co.`, and `MOCK-INV-1001` when parsing failed. | **High** | Mock badge in UI | Return empty `lineItems: []`, `null` for missing vendor/invoiceNumber/totalAmount, and explicit anomaly flags. | `unit.test.ts` + `ai.test.ts` |
| TM-07 | Upload MIME/extension mismatch & text abuse | `upload.middleware.ts`, `pdf.service.ts` | `invoice.pdf` with spoofed `image/png` MIME or `invoice.txt` with `application/pdf` passed filter; invalid UTF-8 / binary `.txt` not rejected. | **High** | `%PDF-` header check, 5 MB limit | Strict ext↔MIME pairing, PDF header check, fatal UTF-8 decode + null-byte check for `.txt`, parser failure handling. | `unit.test.ts` + `ai.test.ts` |
| TM-08 | AI tool exhaustion / prompt injection | `ai.service.ts`, `gemini.ts` | One model turn could emit excessive parallel tool calls; untrusted document text lacked clear framing delimiters; repeated identical tool calls wasted DB queries. | **Medium** | Allowlist + RBAC inside tool executor + 5 iterations | Hard total tool-call budget (`MAX_TOTAL_TOOL_CALLS = 8`), duplicate `(tool, args)` dedupe, `<untrusted_data>` delimiters, per-tool caps. | `ai.test.ts` |
| TM-09 | Vulnerable dev/CLI dependencies | `package-lock.json` | Baseline `npm audit`: 2 critical (`vitest`/`tinypool` dev), 1 moderate (`@vitest/mocker` dev), 4 high (`prisma@6.16.2` CLI transitive `@prisma/config`). | **High (dev) / Low-Med (CLI)** | `zod` already upgraded to `4.6.7` | Upgrade `vitest` to `4.x`, evaluate Prisma 6.19.x / document remaining CLI-only advisories, add CI `npm audit --omit=dev` gate. | CI audit step |
| TM-10 | Over-privileged/non-reproducible Docker build | `backend/Dockerfile`, `frontend/Dockerfile`, `docker-compose.yml` | Both Dockerfiles ran `npm install` instead of `npm ci`; Compose published `5432:5432` on `0.0.0.0`. | **Medium** | Non-root `USER node` on backend | Root-lockfile `npm ci` reproducibility, bind Postgres `127.0.0.1:5432:5432` in dev, no public DB port in prod override, CSP & hardening headers in Nginx. | Docker checks |
| TM-11 | Missing RBAC/IDOR/frontend/E2E coverage | `frontend/`, `.github/workflows/ci.yml` | Zero frontend component tests and zero Playwright E2E tests. | **Medium** | Backend Vitest + Supertest (23 tests) | Add Vitest + React Testing Library suite, Playwright E2E suite (incl. multi-tab session test), expand concurrency tests (stock adjust vs checkout, concurrent refresh, concurrent audit). | CI pipeline |
| TM-12 | Rate limiter spoofing / memory limits | `rateLimit.middleware.ts`, `app.ts` | Single-instance Map limiter (acceptable for single replica; must be documented honestly). Needs `trust proxy` verification and explicit auth/AI route separation. | **Low-Medium** | `trust proxy: 1` in prod, `MAX_BUCKETS = 10_000` | Document single-instance limitation, split login/register/refresh/extract/assistant limits, add HTTP request timeouts (`server.requestTimeout`, `headersTimeout`). | `unit.test.ts` + `auth-rbac.test.ts` |
| TM-13 | Missing data retention & log redaction | `server.ts`, `error.middleware.ts` | Ad-hoc `console.error` could accidentally log error objects with sensitive fields; no retention policy or pruning job for expired sessions/idempotency keys. | **Low-Medium** | No raw password/token logs in services | Minimal structured logger with key redaction, `data:prune` CLI preserving `AuditLog`, documented `docs/DATA_RETENTION.md`. | `unit.test.ts` |

## Residual / Theoretical Risks

- **DB superuser / host compromise:** A PostgreSQL superuser or owner can drop triggers or rewrite `AuditLog` chains; external WORM log shipping would be needed for stronger compliance guarantees.
- **LLM output inaccuracy:** Valid JSON passing Zod validation can still contain semantically wrong values extracted from noisy scans; human review flags mitigate, not eliminate, error.
- **Multi-replica deployment:** In-memory rate limiting resets on restart and does not share counters across replicas.
- **PDF complexity:** `pdf-parse` runs in-process on Node.js memory with a 5 MB upload cap; adversarial PDFs could still trigger elevated CPU/memory until parsed or timed out.
