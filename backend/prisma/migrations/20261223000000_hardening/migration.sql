-- Hardening migration:
-- 1. Multi-device `Session` table for HttpOnly rotating refresh cookies & grace-window concurrency
-- 2. Hash-chained, append-only trigger-protected `AuditLog`
-- 3. Nullable `DocumentExtraction` vendor/invoiceNumber/totalAmount (no fabricated financial data)
-- 4. Additional PostgreSQL CHECK constraints

-- CreateTable Session
CREATE TABLE "public"."Session" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "refreshTokenHash" TEXT NOT NULL,
    "prevRefreshTokenHash" TEXT,
    "rotatedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "userAgent" TEXT,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "Session_userId_revokedAt_idx" ON "public"."Session"("userId", "revokedAt");
CREATE INDEX "Session_expiresAt_idx" ON "public"."Session"("expiresAt");

ALTER TABLE "public"."Session"
  ADD CONSTRAINT "Session_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "public"."User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Drop legacy single-token column from User (superseded by Session)
ALTER TABLE "public"."User" DROP COLUMN IF EXISTS "refreshTokenHash";

-- Extend AuditLog with sequential hash-chain columns (backfill existing rows safely)
ALTER TABLE "public"."AuditLog"
  ADD COLUMN "sequenceNumber" BIGINT,
  ADD COLUMN "prevHash" TEXT,
  ADD COLUMN "eventHash" TEXT;

WITH numbered AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (ORDER BY "createdAt" ASC, "id" ASC) AS seq
  FROM "public"."AuditLog"
)
UPDATE "public"."AuditLog" a
SET
  "sequenceNumber" = n.seq,
  "prevHash" = REPEAT('0', 64),
  -- Legacy pre-migration rows are sealed deterministically during migration;
  -- new rows written via auditRepository.create compute canonical SHA-256 chain hashes.
  "eventHash" = encode(
    sha256(
      convert_to(
        CONCAT_WS('|', 'migrated', n.seq::text, a."id"::text, a."actorEmail", a."action", a."entityType", a."entityId"),
        'UTF8'
      )
    ),
    'hex'
  )
FROM numbered n
WHERE a."id" = n."id";

ALTER TABLE "public"."AuditLog"
  ALTER COLUMN "sequenceNumber" SET NOT NULL,
  ALTER COLUMN "prevHash" SET NOT NULL,
  ALTER COLUMN "eventHash" SET NOT NULL;

CREATE UNIQUE INDEX "AuditLog_sequenceNumber_key" ON "public"."AuditLog"("sequenceNumber");
CREATE UNIQUE INDEX "AuditLog_eventHash_key" ON "public"."AuditLog"("eventHash");

-- Append-only guard: blocks UPDATE/DELETE on AuditLog for normal database sessions.
-- Honest caveat: a DB superuser/owner can still disable triggers or TRUNCATE.
CREATE OR REPLACE FUNCTION "public"."prevent_audit_log_mutation"()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only: % operations are prohibited', TG_OP
    USING ERRCODE = '55000';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_log_no_update_delete"
  BEFORE UPDATE OR DELETE ON "public"."AuditLog"
  FOR EACH ROW EXECUTE FUNCTION "public"."prevent_audit_log_mutation"();

-- Allow DocumentExtraction fields to be NULL instead of fabricated values when unparseable.
ALTER TABLE "public"."DocumentExtraction"
  ALTER COLUMN "vendor" DROP NOT NULL,
  ALTER COLUMN "invoiceNumber" DROP NOT NULL,
  ALTER COLUMN "totalAmount" DROP NOT NULL;

-- Defense-in-depth numeric CHECK constraints
ALTER TABLE "public"."Product"
  ADD CONSTRAINT "product_low_stock_threshold_non_negative" CHECK ("lowStockThreshold" >= 0);

ALTER TABLE "public"."Order"
  ADD CONSTRAINT "order_total_non_negative" CHECK ("totalCents" >= 0);

ALTER TABLE "public"."OrderItem"
  ADD CONSTRAINT "order_item_unit_price_positive" CHECK ("unitPriceCents" > 0),
  ADD CONSTRAINT "order_item_line_total_non_negative" CHECK ("lineTotalCents" >= 0);

ALTER TABLE "public"."DocumentExtraction"
  ADD CONSTRAINT "extraction_total_non_negative" CHECK ("totalAmount" IS NULL OR "totalAmount" >= 0);
