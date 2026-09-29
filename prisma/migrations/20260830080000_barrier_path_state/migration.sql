ALTER TABLE "Market"
  ADD COLUMN "barrierState" TEXT,
  ADD COLUMN "barrierCheckedThrough" TIMESTAMP(3),
  ADD COLUMN "barrierExtremePrice" DOUBLE PRECISION,
  ADD COLUMN "barrierHitAt" TIMESTAMP(3);

CREATE INDEX "Market_barrierState_barrierCheckedThrough_idx"
  ON "Market"("barrierState", "barrierCheckedThrough");
