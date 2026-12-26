# Data Retention & Lifecycle Policy

This document describes what OperationsPilot stores in PostgreSQL, why it is stored, who can access it, and how expired operational data is pruned without breaking audit integrity. It does **not** claim regulatory certifications (e.g., SOC 2 or GDPR compliance certification).

## Data Inventory

| Table / Record | Contents | Purpose | Access Control | Retention & Cleanup |
| --- | --- | --- | --- | --- |
| `User` | `id`, `email`, `name`, `passwordHash` (bcrypt cost 12), `role`, `tokenVersion`, timestamps | Authentication & RBAC | Authenticated user (`GET /api/auth/me`, excluding `passwordHash`) | Retained while account is active; if an account is deleted by an operator/DBA, `Session` cascades while `AuditLog.actorId` sets `NULL` (`actorEmail` remains for audit continuity) |
| `Session` | `id`, `userId`, SHA-256 hashes of current/previous refresh token, `rotatedAt`, `expiresAt`, `revokedAt`, `userAgent` (max 255 chars), `ipAddress` (max 64 chars) | Per-device rotating refresh cookie lifecycle, reuse detection, multi-tab race grace | Backend auth service only (never returned in JSON) | Pruned by `npm --workspace=backend run data:prune` when `expiresAt` or `revokedAt` is older than `SESSION_RETENTION_DAYS` (default `30`) |
| `Product` | `sku`, `name`, `description`, `unitPriceCents`, `stock`, `lowStockThreshold`, `version` | Inventory catalog & optimistic/pessimistic concurrency control | All authenticated users read; `ADMIN`/`OPERATOR` mutate | Retained as operational catalog data |
| `Order` / `OrderItem` | `orderNumber`, `userId`, `status`, `totalCents`, `notes`, historical SKU/name/price snapshots | Order fulfillment & historical financial integrity | `ADMIN`/`OPERATOR` read all; `VIEWER` scoped strictly to own orders | Retained for order reconciliation and audit references |
| `IdempotencyKey` | `(userId, key)`, `requestHash`, `statusCode`, `responseBody`, `orderId`, `expiresAt` | Duplicate checkout replay protection | Backend order service only (never exposed across users) | TTL `24h`; expired rows deleted inline on reuse or in bulk by `data:prune` |
| `DocumentExtraction` | `createdById`, sanitized `fileName` (max 180 chars), `mimeType`, extracted `sourceText` (truncated at 50,000 chars), nullable `vendor`/`invoiceNumber`/`totalAmount`, `lineItems`, `flags`, `modelName`, `isMock` | Invoice/PO structured extraction history & anomaly review | `ADMIN`/`OPERATOR` read all; `VIEWER` scoped strictly to own records | Original uploaded binary PDF/TXT files are **not** persisted to disk or object storage (memory-only via `multer.memoryStorage()`). Only extracted text and parsed fields are stored. Retention period should be defined by deploying organization |
| `AuditLog` | `sequenceNumber`, `actorId`, `actorEmail`, `action`, `entityType`, `entityId`, redacted `metadata`, `prevHash`, `eventHash`, `createdAt` | Append-only, hash-chained security and operations trail | `ADMIN`/`OPERATOR` read & verify only (`403` for `VIEWER`) | **Never deleted by `data:prune`.** Protected by PostgreSQL `BEFORE UPDATE OR DELETE` trigger (`ERRCODE 55000`). Historical events survive session pruning and user deletion |

## Sensitive Data Exclusions

- **Never stored in `AuditLog` or application logs:** plaintext passwords, bcrypt hashes, access JWTs, refresh JWTs, CSRF tokens, `GEMINI_API_KEY`, `DATABASE_URL`, `Authorization` headers, `Cookie` headers.
- Both `backend/src/lib/logger.ts` (`redactValue`) and `backend/src/repositories/audit.repository.ts` recursively replace keys matching `/password|secret|token|authorization|cookie(?!Secure$|SameSite$)|api[-_]?key|database[-_]?url|dsn|csrf|credential/i` with `[REDACTED]`.
- Uploaded document text is **not** copied into `AuditLog.metadata` — only summary fields (`vendor`, `invoiceNumber`, `lineItemCount`, `totalAmount`, `flagCount`, `isMock`).

## Operational Pruning Job

Run manually or via scheduled cron/job outside the web process:

```bash
SESSION_RETENTION_DAYS=30 npm --workspace=backend run data:prune
```

The script executes inside a single PostgreSQL transaction:
1. Deletes `IdempotencyKey` rows where `expiresAt < NOW()`.
2. Deletes `Session` rows where `expiresAt < NOW() - 30d` or `revokedAt < NOW() - 30d`.
3. Appends a hash-chained `DATA_PRUNED` audit record summarizing deleted counts.
4. Intentionally leaves `AuditLog` untouched.

## Account Deletion & Audit Continuity

If an organization implements account deletion via DBA or future admin endpoint:
- Deleting a `User` row cascades to `Session` (immediate session invalidation).
- `Order.userId` uses `Restrict` (orders with financial history cannot silently disappear).
- `AuditLog.actorId` uses `SetNull` while retaining `actorEmail` so the SHA-256 hash chain stays intact.
- Document extractions created by that user remain referenced via `DocumentExtraction.createdById` (`Restrict`) unless explicitly archived/anonymized by operator policy.

## Known Privacy Limitations

- `DocumentExtraction.sourceText` stores raw extracted text from uploaded invoices/POs (up to 50,000 characters), which could include vendor contact names, addresses, or bank details present on the invoice. Do not upload sensitive personal documents in local demos.
- `Session.ipAddress` and `Session.userAgent` are stored for session forensics until pruned after `SESSION_RETENTION_DAYS`.
- Automated PII scrubbing inside free-form document text is not implemented.
