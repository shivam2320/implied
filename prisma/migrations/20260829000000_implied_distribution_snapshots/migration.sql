-- CreateTable
CREATE TABLE "ImpliedDistributionSnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),
    "spot" DOUBLE PRECISION NOT NULL,
    "tauYears" DOUBLE PRECISION NOT NULL,
    "params" JSONB NOT NULL,
    "median" DOUBLE PRECISION NOT NULL,
    "p05" DOUBLE PRECISION NOT NULL,
    "p25" DOUBLE PRECISION NOT NULL,
    "p75" DOUBLE PRECISION NOT NULL,
    "p95" DOUBLE PRECISION NOT NULL,
    "sigmaMix" DOUBLE PRECISION NOT NULL,
    "sigmaRefSqrtTau" DOUBLE PRECISION NOT NULL,
    "dispersionGap" DOUBLE PRECISION NOT NULL,
    "drift" DOUBLE PRECISION NOT NULL,
    "skew5" DOUBLE PRECISION NOT NULL,
    "sentimentScore" DOUBLE PRECISION,
    "sentimentLabel" TEXT,
    "conviction" DOUBLE PRECISION NOT NULL,
    "fitRmse" DOUBLE PRECISION NOT NULL,
    "nMarkets" INTEGER NOT NULL,
    "coverage" DOUBLE PRECISION NOT NULL,
    "dislocations" JSONB,
    "modelVersion" TEXT NOT NULL,

    CONSTRAINT "ImpliedDistributionSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImpliedDistributionSnapshot_asset_bucket_observedAt_key"
ON "ImpliedDistributionSnapshot"("asset", "bucket", "observedAt");

-- CreateIndex
CREATE INDEX "ImpliedDistributionSnapshot_asset_observedAt_idx"
ON "ImpliedDistributionSnapshot"("asset", "observedAt");

-- CreateIndex
CREATE INDEX "ImpliedDistributionSnapshot_asset_bucket_observedAt_idx"
ON "ImpliedDistributionSnapshot"("asset", "bucket", "observedAt");
