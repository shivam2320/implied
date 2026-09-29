-- Calibration results are meaningful only within one model methodology.
ALTER TABLE "ModelFitEval"
ADD COLUMN "modelVersion" TEXT NOT NULL DEFAULT 'legacy';

DROP INDEX IF EXISTS "ModelFitEval_asset_bucket_firedAt_idx";
CREATE INDEX "ModelFitEval_asset_modelVersion_bucket_firedAt_idx"
ON "ModelFitEval"("asset", "modelVersion", "bucket", "firedAt");
