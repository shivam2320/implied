ALTER TABLE "Market"
  ADD COLUMN "observationStartedAt" TIMESTAMP(3),
  ADD COLUMN "referencePrice" DOUBLE PRECISION,
  ADD COLUMN "referenceSource" TEXT,
  ADD COLUMN "referenceWindowSeconds" INTEGER,
  ADD COLUMN "referenceObservedAt" TIMESTAMP(3);

CREATE INDEX "Market_referenceSource_observationStartedAt_idx"
  ON "Market"("referenceSource", "observationStartedAt");

CREATE TABLE "ReferencePriceTick" (
  "id" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "asset" TEXT NOT NULL,
  "windowSeconds" INTEGER NOT NULL,
  "price" DOUBLE PRECISION NOT NULL,
  "exactValue" TEXT NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ReferencePriceTick_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ReferencePriceTick_source_asset_windowSeconds_observedAt_key"
  ON "ReferencePriceTick"("source", "asset", "windowSeconds", "observedAt");
CREATE INDEX "ReferencePriceTick_observedAt_idx" ON "ReferencePriceTick"("observedAt");
