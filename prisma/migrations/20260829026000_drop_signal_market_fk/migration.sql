-- The SignalMarket -> Market relation was removed from the schema (the join
-- table is archived and @@ignore'd; marketId is now a plain column). Drop the
-- leftover foreign key.
ALTER TABLE "SignalMarket" DROP CONSTRAINT IF EXISTS "SignalMarket_marketId_fkey";
