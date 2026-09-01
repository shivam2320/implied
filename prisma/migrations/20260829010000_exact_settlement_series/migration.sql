-- Canonical distributions are persisted per exact settlement series rather
-- than one mixed-expiry row per broad navigation bucket.
DROP INDEX IF EXISTS "ImpliedDistributionSnapshot_asset_bucket_observedAt_key";

CREATE UNIQUE INDEX "ImpliedDistributionSnapshot_asset_expiresAt_observedAt_key"
ON "ImpliedDistributionSnapshot"("asset", "expiresAt", "observedAt");

CREATE INDEX "ImpliedDistributionSnapshot_asset_expiresAt_observedAt_idx"
ON "ImpliedDistributionSnapshot"("asset", "expiresAt", "observedAt");
