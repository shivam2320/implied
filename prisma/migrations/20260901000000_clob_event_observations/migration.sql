ALTER TABLE "Market"
  ADD COLUMN "bookReceivedAt" TIMESTAMP(3);

CREATE TABLE "ClobQuoteObservation" (
  "id" TEXT NOT NULL,
  "marketId" TEXT NOT NULL,
  "tokenId" TEXT NOT NULL,
  "bestBid" DOUBLE PRECISION NOT NULL,
  "bestAsk" DOUBLE PRECISION NOT NULL,
  "midpoint" DOUBLE PRECISION NOT NULL,
  "spread" DOUBLE PRECISION NOT NULL,
  "bidDepthWithin1cUsd" DOUBLE PRECISION NOT NULL,
  "askDepthWithin1cUsd" DOUBLE PRECISION NOT NULL,
  "depthWithin1cUsd" DOUBLE PRECISION NOT NULL,
  "observedAt" TIMESTAMP(3) NOT NULL,
  "receivedAt" TIMESTAMP(3) NOT NULL,
  "persistedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "observedAtSource" TEXT NOT NULL,
  CONSTRAINT "ClobQuoteObservation_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ClobQuoteObservation_marketId_fkey" FOREIGN KEY ("marketId")
    REFERENCES "Market"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "ClobQuoteObservation_marketId_observedAt_observedAtSource_key"
  ON "ClobQuoteObservation"("marketId", "observedAt", "observedAtSource");
CREATE INDEX "ClobQuoteObservation_marketId_observedAt_idx"
  ON "ClobQuoteObservation"("marketId", "observedAt");
CREATE INDEX "ClobQuoteObservation_observedAt_idx"
  ON "ClobQuoteObservation"("observedAt");
CREATE INDEX "ClobQuoteObservation_receivedAt_idx"
  ON "ClobQuoteObservation"("receivedAt");
