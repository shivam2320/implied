-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "MarketType" AS ENUM ('UP_DOWN', 'PRICE_RANGE', 'HIT_PRICE', 'EVENT', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MarketCategory" AS ENUM ('CRYPTO_PRICE', 'MACRO', 'ETF', 'REGULATION', 'POLITICS', 'OTHER');

-- CreateEnum
CREATE TYPE "MarketStatus" AS ENUM ('OPEN', 'CLOSED', 'RESOLVED');

-- CreateEnum
CREATE TYPE "SignalType" AS ENUM ('BULLISH_DIVERGENCE', 'BEARISH_DIVERGENCE', 'VOLATILITY_EXPANSION', 'VOLATILITY_COMPRESSION', 'BREAKOUT_MOMENTUM', 'NARRATIVE_ACCELERATION');

-- CreateEnum
CREATE TYPE "SignalStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'INVALIDATED');

-- CreateEnum
CREATE TYPE "VolatilityRegime" AS ENUM ('LOW', 'NORMAL', 'ELEVATED', 'HIGH', 'EXTREME');

-- CreateEnum
CREATE TYPE "SentimentLabel" AS ENUM ('STRONGLY_BEARISH', 'BEARISH', 'NEUTRAL', 'BULLISH', 'STRONGLY_BULLISH');

-- CreateEnum
CREATE TYPE "ApiKeyTier" AS ENUM ('FREE', 'PRO', 'INSTITUTIONAL');

-- CreateTable
CREATE TABLE "Market" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'polymarket',
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "question" TEXT,
    "description" TEXT,
    "category" "MarketCategory" NOT NULL DEFAULT 'OTHER',
    "marketType" "MarketType" NOT NULL DEFAULT 'UNKNOWN',
    "status" "MarketStatus" NOT NULL DEFAULT 'OPEN',
    "asset" TEXT,
    "structure" JSONB,
    "rawProbability" DOUBLE PRECISION,
    "volumeUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "liquidityUsd" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "holderData" JSONB,
    "holderSyncedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "resolvedAt" TIMESTAMP(3),
    "resolvedOutcome" TEXT,
    "lastIngestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Market_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MarketSnapshot" (
    "id" TEXT NOT NULL,
    "marketId" TEXT NOT NULL,
    "probability" DOUBLE PRECISION NOT NULL,
    "volumeUsd" DOUBLE PRECISION NOT NULL,
    "liquidityUsd" DOUBLE PRECISION NOT NULL,
    "bestBid" DOUBLE PRECISION,
    "bestAsk" DOUBLE PRECISION,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssetAnalytics" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "horizon" TEXT NOT NULL,
    "medianPrice" DOUBLE PRECISION,
    "ciLow" DOUBLE PRECISION,
    "ciHigh" DOUBLE PRECISION,
    "medianMovePct" DOUBLE PRECISION,
    "volatilityScore" DOUBLE PRECISION,
    "volatilityRegime" "VolatilityRegime" NOT NULL DEFAULT 'NORMAL',
    "ucDispersion" DOUBLE PRECISION,
    "ucEntropy" DOUBLE PRECISION,
    "ucDirectionalIndecision" DOUBLE PRECISION,
    "volFlowScore" DOUBLE PRECISION,
    "volFlowRegime" TEXT,
    "volProbVelocity" DOUBLE PRECISION,
    "volProbAcceleration" DOUBLE PRECISION,
    "volRepricingDensity" DOUBLE PRECISION,
    "volDisagreement" DOUBLE PRECISION,
    "volDistributionDrift" DOUBLE PRECISION,
    "volCapitalScore" DOUBLE PRECISION,
    "volSignal" TEXT,
    "volMomentum1h" DOUBLE PRECISION,
    "volMomentum4h" DOUBLE PRECISION,
    "volMomentum24h" DOUBLE PRECISION,
    "sentimentScore" DOUBLE PRECISION,
    "sentimentLabel" "SentimentLabel" NOT NULL DEFAULT 'NEUTRAL',
    "momentum" DOUBLE PRECISION,
    "acceleration" DOUBLE PRECISION,
    "conviction" DOUBLE PRECISION,
    "sentimentChange1h" DOUBLE PRECISION,
    "sentimentChange4h" DOUBLE PRECISION,
    "sentimentChange24h" DOUBLE PRECISION,
    "trendStrength" DOUBLE PRECISION,
    "confidenceScore" DOUBLE PRECISION,
    "beliefFlow" DOUBLE PRECISION,
    "informationVelocity" DOUBLE PRECISION,
    "breakoutProbability" DOUBLE PRECISION,
    "tailRiskScore" DOUBLE PRECISION,
    "convictionScore" DOUBLE PRECISION,
    "convictionLabel" TEXT,
    "distShiftPct" DOUBLE PRECISION,
    "distShiftVelocity" DOUBLE PRECISION,
    "distShiftSignal" TEXT,
    "smartMoneySentiment" DOUBLE PRECISION,
    "retailSentiment" DOUBLE PRECISION,
    "smartMoneyGap" DOUBLE PRECISION,
    "smartMoneyMomentum" DOUBLE PRECISION,
    "smartMoneyAccumulation" BOOLEAN NOT NULL DEFAULT false,
    "distribution" JSONB,
    "marketCount" INTEGER NOT NULL DEFAULT 0,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AssetAnalytics_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExpectedPriceSnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "horizon" TEXT NOT NULL,
    "medianPrice" DOUBLE PRECISION NOT NULL,
    "spot" DOUBLE PRECISION,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExpectedPriceSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SentimentSnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "conviction" DOUBLE PRECISION NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SentimentSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VolatilitySnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "VolatilitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmartMoneySnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "smart" DOUBLE PRECISION NOT NULL,
    "retail" DOUBLE PRECISION NOT NULL,
    "gap" DOUBLE PRECISION NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmartMoneySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Signal" (
    "id" TEXT NOT NULL,
    "type" "SignalType" NOT NULL,
    "status" "SignalStatus" NOT NULL DEFAULT 'ACTIVE',
    "asset" TEXT,
    "assets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "confidence" DOUBLE PRECISION NOT NULL,
    "strength" DOUBLE PRECISION NOT NULL,
    "reason" TEXT NOT NULL,
    "evidence" JSONB,
    "dedupeKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "Signal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignalMarket" (
    "signalId" TEXT NOT NULL,
    "marketId" TEXT NOT NULL,

    CONSTRAINT "SignalMarket_pkey" PRIMARY KEY ("signalId","marketId")
);

-- CreateTable
CREATE TABLE "Narrative" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "category" "MarketCategory" NOT NULL DEFAULT 'MACRO',
    "affectedAssets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "aggregateProbability" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "momentum" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "velocity" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "acceleration" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "conviction" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "capitalFlow" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "marketCount" INTEGER NOT NULL DEFAULT 0,
    "history" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Narrative_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceTick" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'reference',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PriceTick_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DistributionSnapshot" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "horizon" TEXT NOT NULL,
    "median" DOUBLE PRECISION,
    "spot" DOUBLE PRECISION,
    "distribution" JSONB,
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DistributionSnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SignalOutcome" (
    "id" TEXT NOT NULL,
    "signalId" TEXT,
    "type" "SignalType" NOT NULL,
    "asset" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "strength" DOUBLE PRECISION NOT NULL,
    "entrySpot" DOUBLE PRECISION NOT NULL,
    "firedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "regime" TEXT,
    "spot1d" DOUBLE PRECISION,
    "spot7d" DOUBLE PRECISION,
    "return1dPct" DOUBLE PRECISION,
    "return7dPct" DOUBLE PRECISION,
    "hit1d" BOOLEAN,
    "hit7d" BOOLEAN,
    "evaluated1d" BOOLEAN NOT NULL DEFAULT false,
    "evaluated7d" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "SignalOutcome_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "tier" "ApiKeyTier" NOT NULL DEFAULT 'FREE',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "rateLimitPerMin" INTEGER NOT NULL DEFAULT 120,
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Market_externalId_key" ON "Market"("externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Market_slug_key" ON "Market"("slug");

-- CreateIndex
CREATE INDEX "Market_asset_status_idx" ON "Market"("asset", "status");

-- CreateIndex
CREATE INDEX "Market_category_status_idx" ON "Market"("category", "status");

-- CreateIndex
CREATE INDEX "Market_marketType_idx" ON "Market"("marketType");

-- CreateIndex
CREATE INDEX "Market_expiresAt_idx" ON "Market"("expiresAt");

-- CreateIndex
CREATE INDEX "Market_asset_marketType_status_idx" ON "Market"("asset", "marketType", "status");

-- CreateIndex
CREATE INDEX "MarketSnapshot_marketId_capturedAt_idx" ON "MarketSnapshot"("marketId", "capturedAt");

-- CreateIndex
CREATE INDEX "MarketSnapshot_capturedAt_idx" ON "MarketSnapshot"("capturedAt");

-- CreateIndex
CREATE INDEX "AssetAnalytics_asset_idx" ON "AssetAnalytics"("asset");

-- CreateIndex
CREATE UNIQUE INDEX "AssetAnalytics_asset_horizon_key" ON "AssetAnalytics"("asset", "horizon");

-- CreateIndex
CREATE INDEX "ExpectedPriceSnapshot_asset_horizon_capturedAt_idx" ON "ExpectedPriceSnapshot"("asset", "horizon", "capturedAt");

-- CreateIndex
CREATE INDEX "SentimentSnapshot_asset_capturedAt_idx" ON "SentimentSnapshot"("asset", "capturedAt");

-- CreateIndex
CREATE INDEX "VolatilitySnapshot_asset_capturedAt_idx" ON "VolatilitySnapshot"("asset", "capturedAt");

-- CreateIndex
CREATE INDEX "SmartMoneySnapshot_asset_capturedAt_idx" ON "SmartMoneySnapshot"("asset", "capturedAt");

-- CreateIndex
CREATE UNIQUE INDEX "Signal_dedupeKey_key" ON "Signal"("dedupeKey");

-- CreateIndex
CREATE INDEX "Signal_asset_status_createdAt_idx" ON "Signal"("asset", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Signal_type_status_idx" ON "Signal"("type", "status");

-- CreateIndex
CREATE INDEX "Signal_status_createdAt_idx" ON "Signal"("status", "createdAt");

-- CreateIndex
CREATE INDEX "SignalMarket_marketId_idx" ON "SignalMarket"("marketId");

-- CreateIndex
CREATE UNIQUE INDEX "Narrative_key_key" ON "Narrative"("key");

-- CreateIndex
CREATE INDEX "Narrative_category_idx" ON "Narrative"("category");

-- CreateIndex
CREATE INDEX "PriceTick_asset_at_idx" ON "PriceTick"("asset", "at");

-- CreateIndex
CREATE INDEX "DistributionSnapshot_asset_horizon_capturedAt_idx" ON "DistributionSnapshot"("asset", "horizon", "capturedAt");

-- CreateIndex
CREATE INDEX "SignalOutcome_type_asset_idx" ON "SignalOutcome"("type", "asset");

-- CreateIndex
CREATE INDEX "SignalOutcome_evaluated1d_idx" ON "SignalOutcome"("evaluated1d");

-- CreateIndex
CREATE INDEX "SignalOutcome_evaluated7d_idx" ON "SignalOutcome"("evaluated7d");

-- CreateIndex
CREATE INDEX "SignalOutcome_firedAt_idx" ON "SignalOutcome"("firedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "ApiKey_active_idx" ON "ApiKey"("active");

-- AddForeignKey
ALTER TABLE "MarketSnapshot" ADD CONSTRAINT "MarketSnapshot_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignalMarket" ADD CONSTRAINT "SignalMarket_signalId_fkey" FOREIGN KEY ("signalId") REFERENCES "Signal"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SignalMarket" ADD CONSTRAINT "SignalMarket_marketId_fkey" FOREIGN KEY ("marketId") REFERENCES "Market"("id") ON DELETE CASCADE ON UPDATE CASCADE;

