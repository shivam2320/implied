UPDATE "Market"
SET
  "holderDataCapturedAt" = NULL,
  "holderSyncStatus" = CASE
    WHEN "holderSyncedAt" IS NOT NULL THEN 'EMPTY'
    ELSE NULL
  END
WHERE "holderData" IS NOT NULL
  AND jsonb_typeof("holderData") = 'null';
