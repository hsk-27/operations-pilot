# Security Policy

## Supported Versions

OperationsPilot is a single-branch portfolio/reference application maintained on `main`. Security fixes are applied directly to `main`.

## Reporting a Vulnerability

If you discover a security issue in this repository:

1. **Do not** open a public GitHub issue containing exploit details or live credentials.
2. Report privately to the repository maintainer via GitHub Private Vulnerability Reporting (Security tab → *Report a vulnerability*) or direct maintainer contact.
3. Include:
   - Affected endpoint, file, or component.
   - Minimal steps to reproduce (using disposable local data only).
   - Impact assessment and suggested remediation, if known.

## Security Design Overview

- **Fail-closed configuration:** Production startup rejects missing secrets, weak secrets, reused secrets, known development placeholder values, and wildcard CORS origins.
- **Session & token model:** Short-lived JWT access tokens held in React memory only (never `localStorage` or `sessionStorage`) paired with rotating, hashed, server-tracked refresh tokens stored in `HttpOnly`, `SameSite=Lax` (and `Secure` in production) cookies.
- **CSRF defense:** Cookie-authenticated endpoints (`/api/auth/refresh`, `/api/auth/logout`) enforce both strict `Origin` allowlist checks and a double-submit CSRF cookie/header check (`opspilot_csrf` ↔ `X-CSRF-Token`).
- **Authorization:** Every protected endpoint enforces RBAC and record-ownership checks server-side using the live database role and `tokenVersion`.
- **Transactional integrity:** Order checkout, cancellation, and stock adjustment execute inside PostgreSQL transactions with deterministic row locking and DB-level `CHECK` constraints.
- **Audit trail:** Security- and business-relevant events append to a SHA-256 hash-chained `AuditLog` protected by a PostgreSQL trigger blocking normal `UPDATE`/`DELETE` operations. See `docs/THREAT_MODEL.md` for honest limits (e.g., DB superusers can disable triggers).
- **AI & uploads:** Documents and chat history are treated as untrusted data. Gemini tool execution is strictly read-only, allowlisted, budget-limited, Zod-validated, and RBAC-scoped inside the backend executor.

## Explicit Non-Claims

- This repository does **not** claim GDPR certification, SOC 2 compliance, absolute audit immutability against database superusers, or complete protection against every LLM hallucination/jailbreak.
- Single-instance in-memory rate limiting does **not** coordinate limits across multiple backend replicas.
