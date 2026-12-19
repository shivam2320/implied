CREATE TABLE "OptionsCollectionAttempt" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "modelVersion" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "settlementReference" TEXT,
    "observedAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT clock_timestamp(),
    "status" TEXT NOT NULL,
    "reason" TEXT,
    "diagnostics" JSONB NOT NULL,
    CONSTRAINT "OptionsCollectionAttempt_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "options_collection_scope" CHECK ("scope" IN ('source', 'expiry')),
    CONSTRAINT "options_collection_status" CHECK ("status" IN ('accepted', 'partial', 'rejected', 'empty', 'unavailable', 'error'))
);
CREATE INDEX "options_collection_source_history" ON "OptionsCollectionAttempt"("source", "asset", "recordedAt", "id");
CREATE INDEX "options_collection_expiry_history" ON "OptionsCollectionAttempt"("source", "asset", "expiresAt", "recordedAt", "id");
CREATE INDEX "OptionsCollectionAttempt_cycleId_idx" ON "OptionsCollectionAttempt"("cycleId");
