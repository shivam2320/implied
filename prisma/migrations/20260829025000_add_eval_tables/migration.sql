-- ModelFitEval and ModelLevelEval were originally created with `prisma db push`
-- during development; no migration ever created them, so `migrate deploy` failed
-- on any database that never received them that way. Create them here in their
-- pre-`modelVersion` shape — later migrations add the remaining columns
-- (20260829030000, 20260829040000, 20260830090000).

CREATE TABLE "ModelFitEval" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "spot" DOUBLE PRECISION NOT NULL,
    "median" DOUBLE PRECISION NOT NULL,
    "params" JSONB NOT NULL,
    "fitRmse" DOUBLE PRECISION,
    "coverage" DOUBLE PRECISION,
    "sentimentScore" DOUBLE PRECISION,
    "sentimentLabel" TEXT,
    "p05" DOUBLE PRECISION NOT NULL,
    "p25" DOUBLE PRECISION NOT NULL,
    "p75" DOUBLE PRECISION NOT NULL,
    "p95" DOUBLE PRECISION NOT NULL,
    "firedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "realized" DOUBLE PRECISION,
    "pit" DOUBLE PRECISION,
    "in50" BOOLEAN,
    "in90" BOOLEAN,
    "evaluated" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "ModelFitEval_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ModelFitEval_evaluated_expiresAt_idx" ON "ModelFitEval"("evaluated", "expiresAt");

CREATE TABLE "ModelLevelEval" (
    "id" TEXT NOT NULL,
    "asset" TEXT NOT NULL,
    "bucket" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "price" DOUBLE PRECISION NOT NULL,
    "certainty" DOUBLE PRECISION NOT NULL,
    "firedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "realized" DOUBLE PRECISION,
    "held" BOOLEAN,
    "evaluated" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "ModelLevelEval_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ModelLevelEval_evaluated_expiresAt_idx" ON "ModelLevelEval"("evaluated", "expiresAt");
