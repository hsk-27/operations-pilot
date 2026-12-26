# OperationsPilot — Verification & Operations Runbook

Run verification commands against a **disposable** local database only. Never commit `.env` files or upload sensitive documents.

## 1. Generate Local Secrets

```bash
cp .env.example .env
node -e "console.log('POSTGRES_PASSWORD=' + require('node:crypto').randomBytes(24).toString('base64url'))"
node -e "console.log('JWT_ACCESS_SECRET=' + require('node:crypto').randomBytes(36).toString('base64url'))"
node -e "console.log('JWT_REFRESH_SECRET=' + require('node:crypto').randomBytes(36).toString('base64url'))"
```

Populate `.env` with the generated values. Set `COOKIE_SECURE=false` only when testing over plain HTTP locally; leave `COOKIE_SECURE=true` behind HTTPS.

## 2. Validate Fail-Closed Compose Configuration

```bash
# Must fail (exit non-zero) without required secrets:
docker compose --env-file /dev/null config

# Must succeed with a populated .env (and GEMINI_API_KEY for prod override):
docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet
```

## 3. Start an Isolated Disposable Stack

Use a dedicated Compose project name so existing databases and volumes remain untouched:

```bash
docker compose -p opspilot-verify up -d --build
```

Run seed (twice to verify idempotency) and audit verification from the host against the loopback PostgreSQL port:

```bash
DATABASE_URL="postgresql://opspilot:<POSTGRES_PASSWORD>@127.0.0.1:5432/operations_pilot?schema=public" \
  JWT_ACCESS_SECRET="<JWT_ACCESS_SECRET>" \
  JWT_REFRESH_SECRET="<JWT_REFRESH_SECRET>" \
  npm --workspace=backend run seed
DATABASE_URL="postgresql://opspilot:<POSTGRES_PASSWORD>@127.0.0.1:5432/operations_pilot?schema=public" \
  JWT_ACCESS_SECRET="<JWT_ACCESS_SECRET>" \
  JWT_REFRESH_SECRET="<JWT_REFRESH_SECRET>" \
  npm --workspace=backend run seed
DATABASE_URL="postgresql://opspilot:<POSTGRES_PASSWORD>@127.0.0.1:5432/operations_pilot?schema=public" \
  JWT_ACCESS_SECRET="<JWT_ACCESS_SECRET>" \
  JWT_REFRESH_SECRET="<JWT_REFRESH_SECRET>" \
  npm --workspace=backend run audit:verify
```

Inspect runtime hardening:

```bash
docker compose -p opspilot-verify exec backend id   # expected: uid=1000(node) gid=1000(node)
docker compose -p opspilot-verify ps                # expected: 127.0.0.1 bindings only
```

## 4. Development Seed Credentials

For disposable local databases only:

| Role | Email | Password |
| --- | --- | --- |
| `ADMIN` | `admin@opspilot.local` | `AdminPass123!` |
| `OPERATOR` | `operator@opspilot.local` | `OperatorPass123!` |
| `VIEWER` | `viewer@opspilot.local` | `ViewerPass123!` |

Production frontend builds exclude the quick-fill credentials panel unless built with `VITE_SHOW_DEMO_ACCOUNTS=true`.

## 5. End-to-End Verification Checklist

1. **Auth & sessions:** Register a `VIEWER`, verify Web Storage remains empty, confirm multi-tab reload stays authenticated, sign out, and confirm revoked credentials are rejected.
2. **Inventory & RBAC:** Sign in as `ADMIN`, search and filter low-stock SKUs, create a SKU, adjust stock, and inspect the corresponding `AuditLog` entry.
3. **Checkout & idempotency:** Place an order, replay with the same `Idempotency-Key` (`Idempotency-Replayed: true`), alter payload with the same key (`409 IDEMPOTENCY_KEY_REUSED`), cancel an order, and confirm stock restores once.
4. **Concurrency & DB constraints:** Execute `npm test` against disposable `operations_pilot_test`.
5. **Document extraction:** Upload valid `.txt` and `.pdf` documents, verify unparseable inputs return `null` / `[]` with anomaly flags, and confirm spoofed ext/MIME, malformed PDF, binary `.txt`, and unsupported extensions fail with `400`.
6. **Ops assistant:** Query low stock, orders, and audit logs (confirming `VIEWER` receives `FORBIDDEN` for audit logs), submit a state-mutation prompt (confirming read-only refusal and unchanged DB stock), and verify mid-stream abort.
7. **Audit integrity:** Confirm **Verify Hash Chain** returns `200` on clean chains, `UPDATE`/`DELETE` statements raise `ERRCODE 55000`, and `npm --workspace=backend run audit:verify` detects tampering or sequence gaps.

## 6. Teardown

```bash
docker compose -p opspilot-verify down -v
```
