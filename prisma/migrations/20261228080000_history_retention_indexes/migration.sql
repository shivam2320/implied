-- Apply as a release step with writers stopped. Fail instead of waiting behind
-- an unexpected writer indefinitely.
SET lock_timeout = '5s';
CREATE INDEX IF NOT EXISTS "options_retention" ON "OptionsDistributionSnapshot" ("observedAt");
CREATE INDEX IF NOT EXISTS "implied_retention" ON "ImpliedDistributionSnapshot" ("observedAt");
CREATE INDEX IF NOT EXISTS "collection_retention" ON "OptionsCollectionAttempt" ("recordedAt");
CREATE INDEX IF NOT EXISTS "price_tick_retention" ON "PriceTick" ("at");
CREATE INDEX IF NOT EXISTS "distribution_retention" ON "DistributionSnapshot" ("capturedAt");
CREATE INDEX IF NOT EXISTS "expected_retention" ON "ExpectedPriceSnapshot" ("capturedAt");
CREATE INDEX IF NOT EXISTS "sentiment_retention" ON "SentimentSnapshot" ("capturedAt");
CREATE INDEX IF NOT EXISTS "volatility_retention" ON "VolatilitySnapshot" ("capturedAt");
CREATE INDEX IF NOT EXISTS "smart_money_retention" ON "SmartMoneySnapshot" ("capturedAt");
CREATE INDEX IF NOT EXISTS "fit_eval_retention" ON "ModelFitEval" ("expiresAt");
CREATE INDEX IF NOT EXISTS "level_eval_retention" ON "ModelLevelEval" ("expiresAt");
RESET lock_timeout;
