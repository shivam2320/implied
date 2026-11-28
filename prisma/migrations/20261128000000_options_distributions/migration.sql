CREATE TABLE "OptionsDistributionSnapshot" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "settlementReference" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    CONSTRAINT "OptionsDistributionSnapshot_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "options_distribution_identity" ON "OptionsDistributionSnapshot"("source", "asset", "expiresAt", "settlementReference", "observedAt", "modelVersion");
CREATE INDEX "OptionsDistributionSnapshot_asset_observedAt_idx" ON "OptionsDistributionSnapshot"("asset", "observedAt");
CREATE INDEX "OptionsDistributionSnapshot_source_asset_expiresAt_observedAt_idx" ON "OptionsDistributionSnapshot"("source", "asset", "expiresAt", "observedAt");
