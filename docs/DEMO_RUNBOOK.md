# OperationsPilot — Live Verification & Demo Runbook

Use a **disposable** local database only. Never commit `.env` or paste real secrets or personal documents.

## 1. Generate Local Secrets (Fail-Closed Requirement)

```bash
cp .env.example .env
# Generate three distinct strong secrets (36 random bytes each):
node -e "console.log('POSTGRES_PASSWORD=' + require('crypto').randomBytes(24).toString('base64url'))"
node -e "console.log('JWT_ACCESS_SECRET=' + require('crypto').randomBytes(36).toString('base64url'))"
node -e "console.log('JWT_REFRESH_SECRET=' + require('crypto').randomBytes(36).toString('base64url'))"
```

Paste those values into `.env`. For plain HTTP local smoke tests against `http://127.0.0.1:5173`, set `COOKIE_SECURE=false` in `.env` (leave `true` in production behind TLS).

## 2. Verify Fail-Closed Startup (Demo H)

```bash
# Must fail cleanly (exit non-zero) without required secrets:
docker compose --env-file /dev/null config

# Must validate both dev and prod Compose manifests cleanly with .env:
docker compose config --quiet
docker compose -f docker-compose.yml -f docker-compose.prod.yml config --quiet
```

## 3. Start Disposable Stack & Seed

For an isolated demo stack that never touches an existing volume, use a dedicated Compose project name:

```bash
docker compose -p opspilot-demo up -d --build
# Run seed and audit:verify from the host against the loopback Postgres port
# (the slim backend runner image intentionally omits devDependencies like tsx).
DATABASE_URL="postgresql://opspilot:<POSTGRES_PASSWORD>@127.0.0.1:5432/operations_pilot?schema=public" \
  JWT_ACCESS_SECRET="<JWT_ACCESS_SECRET>" \
  JWT_REFRESH_SECRET="<JWT_REFRESH_SECRET>" \
  npm --workspace=backend run seed
# Run a second time to verify idempotency, then verify the hash chain:
npm --workspace=backend run audit:verify
```

Inspect runtime hardening:
```bash
docker compose -p opspilot-demo exec backend id          # expected: uid=1000(node) gid=1000(node)
docker compose -p opspilot-demo ps                       # expected: 127.0.0.1 bindings only
```

## 4. Local Development Demo Credentials (NEVER for production)

| Role | Email | Password |
| --- | --- | --- |
| `ADMIN` | `admin@opspilot.local` | `AdminPass123!` |
| `OPERATOR` | `operator@opspilot.local` | `OperatorPass123!` |
| `VIEWER` | `viewer@opspilot.local` | `ViewerPass123!` |

*(Production Docker builds omit hardcoded quick-fill passwords from `LoginPage.tsx` unless `VITE_SHOW_DEMO_ACCOUNTS=true`.)*

## 5. Verification Workflows (Demos A–G)

- **A — Auth & multi-tab:** Register a `VIEWER`, sign in, inspect `localStorage`/`sessionStorage` (both empty), open two tabs, refresh/navigate, sign out, verify old session is rejected.
- **B — Inventory:** Sign in as `ADMIN`, search a SKU, filter low-stock SKUs, create a SKU, adjust stock, inspect `AuditLog` entry.
- **C — Checkout & idempotency:** Add 2 SKUs, submit checkout, resubmit identical request with same `Idempotency-Key` (verify `Replayed`), modify cart with same key (verify `409 IDEMPOTENCY_KEY_REUSED`), cancel order (verify stock restored once).
- **D — Concurrency:** Run `npm --workspace=backend run test` against `operations_pilot_test` (verifies competing buyers, simultaneous duplicate checkout, stock adjust vs checkout, opposite-order multi-SKU checkout, concurrent cancel, concurrent refresh `200`/`409`, and concurrent audit writes).
- **E — Document extraction:** Upload valid `.txt` and `.pdf`, verify unparseable doc yields `null`/`[]` (no synthetic items), test spoofed ext/MIME (`400`), malformed PDF (`400`), binary `.txt` (`400`), unsupported `.exe` (`400`).
- **F — AI assistant:** Query low-stock SKUs, order lookup, and audit logs (confirm `VIEWER` gets `FORBIDDEN` on audit tool), send mutation/prompt-injection message (confirm read-only refusal and unchanged DB stock), click Stop mid-stream.
- **G — Audit integrity:** Click **Verify Hash Chain** in Audit Log (valid `200`), run `npm --workspace=backend run audit:verify`.

## 6. Teardown

```bash
docker compose -p opspilot-demo down -v   # removes ONLY the disposable demo containers & volume
```
