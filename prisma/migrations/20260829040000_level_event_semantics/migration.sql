-- Level calibration must preserve both methodology version and event semantics.
ALTER TABLE "ModelLevelEval"
ADD COLUMN "modelVersion" TEXT NOT NULL DEFAULT 'legacy',
ADD COLUMN "basis" TEXT NOT NULL DEFAULT 'terminal',
ADD COLUMN "event" TEXT;

DROP INDEX IF EXISTS "ModelLevelEval_asset_bucket_firedAt_idx";
CREATE INDEX "ModelLevelEval_asset_modelVersion_basis_bucket_firedAt_idx"
ON "ModelLevelEval"("asset", "modelVersion", "basis", "bucket", "firedAt");
