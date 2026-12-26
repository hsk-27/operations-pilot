# Security Hardening Controls

Mapping of implemented security controls in OperationsPilot to findings tracked in [THREAT_MODEL.md](./THREAT_MODEL.md).

## Control Status

| Control Area | Key Controls | Finding IDs | Status |
| --- | --- | --- | --- |
| Configuration & Secrets | Fail-closed prod validation (`parseEnv`), placeholder & entropy rejection, distinct JWT secrets, duration regex, no wildcard CORS in prod, required Compose `:?` vars, `docker-compose.prod.yml` override | TM-01, TM-10 | Implemented & Tested |
| Auth & Session Security | In-memory access JWT, `HttpOnly` rotating refresh cookie (`Path=/api/auth`, `SameSite=Lax`, `Secure` in prod), issuer/audience validation, per-device `Session` table, reuse detection, CSRF double-submit + `Origin` check, `logout-all`, dummy bcrypt hash, gated demo quick-fill | TM-02, TM-03, TM-04 | Implemented & Tested |
| Refresh Concurrency | `navigator.locks` + `BroadcastChannel` client coordination, DB row lock + 5s `409 REFRESH_IN_PROGRESS` grace window (no duplicate token leaked, no false session revocation) | TM-04 | Implemented & Tested |
| RBAC & IDOR | Explicit permission matrix enforced in Express middleware, service ownership checks (`VIEWER` scoped to own orders/extractions; `403` on audit logs/verify), and inside AI tool executor | TM-08 | Implemented & Tested |
| Transactions & DB Invariants | Sorted-SKU `FOR UPDATE` locking, advisory-locked per-user idempotency, global lock hierarchy (`Order -> Product(sku ASC) -> audit lock`), DB `CHECK` constraints (stock, threshold, totals, unit price), versioned Prisma migrations | TM-05 | Implemented & Tested |
| Audit Integrity | SHA-256 hash chain (`sequenceNumber`, `prevHash`, `eventHash`), advisory-locked append, PostgreSQL `BEFORE UPDATE OR DELETE` trigger (`ERRCODE 55000`), `GET /api/audit-logs/verify`, `audit:verify` CLI | TM-05 | Implemented & Tested |
| Uploads & AI Safety | Strict ext↔MIME pairing, `%PDF-` magic bytes, unpooled `Uint8Array` isolation for `pdf-parse`, `10s` parse timeout, null-byte + fatal UTF-8 TXT check, zero fabricated fallback values, tool-call budget (`8`) + duplicate dedupe, `<untrusted_document>` delimiters, no mid-stream retry | TM-06, TM-07, TM-08 | Implemented & Tested |
| Frontend Hardening & Tests | No persistent token storage, safe React text rendering, sanitized error messages, `aria-label` landmarks, Vitest + React Testing Library suite, Playwright E2E suite | TM-02, TM-11 | Implemented & Tested |
| Operational Controls | Redacted structured JSON logger (`redactValue`), HTTP server timeouts, per-route single-instance rate limits, `data:prune` CLI preserving `AuditLog`, root-lockfile `npm ci` Dockerfiles, non-root `USER node`, `cap_drop: [ALL]`, loopback-only dev ports, hardened Nginx CSP/headers, CI pipeline | TM-09, TM-10, TM-12, TM-13 | Implemented & Tested |

## Dependency Audit Summary

- `vitest` runs on `4.1.12` (resolving prior critical `vitest`/`tinypool` and moderate `@vitest/mocker` dev advisories).
- `4 high` advisories remain in `npm audit` solely through the CLI dependency chain `prisma@6.16.2 -> @prisma/config -> deepmerge-ts / effect`. Resolving them currently requires a breaking upgrade to `prisma@8.0.0-rc.46`. `prisma` is a build/migration CLI, not imported by Express request handlers.

## Operational Limitations

- PostgreSQL superusers and table owners can disable the `audit_log_no_update_delete` trigger or `TRUNCATE` `AuditLog`.
- Pre-migration `AuditLog` rows upgraded in place by `20261223000000_hardening` carry a `migrated` digest (`prevHash` of zeros) rather than canonical JS chain hashes; fresh databases start a contiguous verified chain at sequence `1`.
- Rate limiting is in-memory per Node.js process and does not synchronize across multiple replicas.
- `LoginPage.tsx` omits demo quick-fill credentials from production builds unless built with `VITE_SHOW_DEMO_ACCOUNTS=true`.
