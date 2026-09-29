ALTER TABLE "ModelFitEval"
  ADD COLUMN "seriesId" TEXT,
  ADD COLUMN "leadHours" DOUBLE PRECISION,
  ADD COLUMN "realizedAt" TIMESTAMP(3),
  ADD COLUMN "realizedLagSeconds" INTEGER;

ALTER TABLE "ModelLevelEval"
  ADD COLUMN "seriesId" TEXT,
  ADD COLUMN "realizedAt" TIMESTAMP(3),
  ADD COLUMN "realizedLagSeconds" INTEGER;

CREATE INDEX "ModelFitEval_asset_modelVersion_expiresAt_idx"
  ON "ModelFitEval"("asset", "modelVersion", "expiresAt");
CREATE INDEX "ModelLevelEval_asset_modelVersion_expiresAt_idx"
  ON "ModelLevelEval"("asset", "modelVersion", "expiresAt");
