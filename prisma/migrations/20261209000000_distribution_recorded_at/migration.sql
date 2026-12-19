-- Do not invent historical availability times for pre-existing observations.
ALTER TABLE "OptionsDistributionSnapshot" ADD COLUMN "recordedAt" TIMESTAMP(3);
ALTER TABLE "OptionsDistributionSnapshot" ALTER COLUMN "recordedAt" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "ImpliedDistributionSnapshot" ADD COLUMN "recordedAt" TIMESTAMP(3);
ALTER TABLE "ImpliedDistributionSnapshot" ALTER COLUMN "recordedAt" SET DEFAULT CURRENT_TIMESTAMP;
