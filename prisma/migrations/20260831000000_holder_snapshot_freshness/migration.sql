ALTER TABLE "Market"
  ADD COLUMN "holderDataCapturedAt" TIMESTAMP(3),
  ADD COLUMN "holderSyncAttemptedAt" TIMESTAMP(3),
  ADD COLUMN "holderSyncStatus" TEXT,
  ADD COLUMN "holderSyncError" TEXT;

UPDATE "Market"
SET
  "holderDataCapturedAt" = CASE
    WHEN "holderData" IS NOT NULL
      AND jsonb_typeof("holderData") = 'object'
      AND ("holderData"->>'capturedAt') ~ '^[0-9]+(?:\.[0-9]+)?$'
    THEN to_timestamp((("holderData"->>'capturedAt')::double precision) / 1000.0)
    ELSE "holderSyncedAt"
  END,
  "holderSyncAttemptedAt" = "holderSyncedAt",
  "holderSyncStatus" = CASE
    WHEN "holderData" IS NOT NULL THEN 'AVAILABLE'
    WHEN "holderSyncedAt" IS NOT NULL THEN 'EMPTY'
    ELSE NULL
  END;

CREATE INDEX "Market_status_holderSyncAttemptedAt_idx"
  ON "Market"("status", "holderSyncAttemptedAt");
