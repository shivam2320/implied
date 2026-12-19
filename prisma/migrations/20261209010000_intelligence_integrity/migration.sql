-- Use insertion wall time, rather than transaction start, for future observations.
ALTER TABLE "OptionsDistributionSnapshot" ALTER COLUMN "recordedAt" SET DEFAULT clock_timestamp();
ALTER TABLE "ImpliedDistributionSnapshot" ALTER COLUMN "recordedAt" SET DEFAULT clock_timestamp();

CREATE INDEX "options_intelligence_history" ON "OptionsDistributionSnapshot"("source", "asset", "expiresAt", "modelVersion", "observedAt", "id");
CREATE INDEX "implied_intelligence_history" ON "ImpliedDistributionSnapshot"("asset", "expiresAt", "modelVersion", "observedAt", "id");
-- Preserve multiple model versions at the same observation without overwriting.
CREATE UNIQUE INDEX "implied_distribution_identity" ON "ImpliedDistributionSnapshot"("asset", "expiresAt", "observedAt", "modelVersion");
DROP INDEX "ImpliedDistributionSnapshot_asset_expiresAt_observedAt_key";

CREATE FUNCTION protect_intelligence_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."recordedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'Recorded distribution snapshots cannot be updated; insert a new model version' USING ERRCODE = '23514';
  END IF;
  -- Legacy rows must never acquire an invented availability timestamp.
  IF NEW."recordedAt" IS NOT NULL THEN
    RAISE EXCEPTION 'Legacy distribution availability cannot be backfilled' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER options_snapshot_immutable BEFORE UPDATE ON "OptionsDistributionSnapshot"
  FOR EACH ROW EXECUTE FUNCTION protect_intelligence_snapshot();
CREATE TRIGGER implied_snapshot_immutable BEFORE UPDATE ON "ImpliedDistributionSnapshot"
  FOR EACH ROW EXECUTE FUNCTION protect_intelligence_snapshot();
