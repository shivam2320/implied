ALTER TABLE "Market"
  ADD COLUMN "clobTokenId" TEXT,
  ADD COLUMN "bestBid" DOUBLE PRECISION,
  ADD COLUMN "bestAsk" DOUBLE PRECISION,
  ADD COLUMN "depthWithin1cUsd" DOUBLE PRECISION,
  ADD COLUMN "bookUpdatedAt" TIMESTAMP(3);

ALTER TABLE "MarketSnapshot"
  ADD COLUMN "depthWithin1cUsd" DOUBLE PRECISION;

CREATE INDEX "Market_clobTokenId_idx" ON "Market"("clobTokenId");
