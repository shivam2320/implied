ALTER TABLE "ApiKey" ADD COLUMN "expiresAt" TIMESTAMP(3);
CREATE TABLE "PilotMonitor" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ownerKeyId" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "modelVersion" TEXT NOT NULL,
  "settlementReference" TEXT NOT NULL,
  "baselineId" TEXT NOT NULL,
  "threshold" DOUBLE PRECISION NOT NULL CHECK ("threshold" > 0 AND "threshold" < 'Infinity'::float8),
  "operator" TEXT NOT NULL CHECK ("operator" IN ('gt','lte')),
  "changePp" DOUBLE PRECISION NOT NULL CHECK ("changePp" > 0 AND "changePp" <= 100),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "PilotMonitor_ownerKeyId_createdAt_idx" ON "PilotMonitor"("ownerKeyId", "createdAt");
CREATE UNIQUE INDEX "PilotMonitor_identity_key" ON "PilotMonitor"("ownerKeyId", "source", "expiresAt", "modelVersion", "settlementReference", "threshold", "operator");
