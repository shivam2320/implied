import { Prisma } from '@prisma/client';
import { prisma } from './prisma.js';
import { config } from '../config/index.js';
import { AppError } from './errors.js';

// Closed allowlist. Findings and account records are deliberately never included.
export const retentionTables = [
  ['MarketSnapshot', 'capturedAt'], ['ClobQuoteObservation', 'receivedAt'],
  ['OptionsDistributionSnapshot', 'observedAt'], ['ImpliedDistributionSnapshot', 'observedAt'],
  ['OptionsCollectionAttempt', 'recordedAt'], ['PriceTick', 'at'],
  ['ReferencePriceTick', 'observedAt'], ['DistributionSnapshot', 'capturedAt'],
  ['ExpectedPriceSnapshot', 'capturedAt'], ['SentimentSnapshot', 'capturedAt'],
  ['VolatilitySnapshot', 'capturedAt'], ['SmartMoneySnapshot', 'capturedAt'],
  ['ModelFitEval', 'expiresAt'], ['ModelLevelEval', 'expiresAt'],
] as const;

/** Bounded transactions: no unbounded DELETE, no VACUUM FULL, no source rewrites. */
export async function pruneHistory(now = new Date(), apply = false) {
  const cutoff = new Date(now.getTime() - config.retention.days * 86_400_000);
  const result: Record<string, number> = {};
  for (const [table, column] of retentionTables) {
    result[table] = 0;
    for (let batch = 0; batch < (apply ? 5 : 1); batch++) {
      const removed = await prisma.$transaction(async tx => {
        await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
        await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
        const identity = Prisma.raw(`"${table}"`), time = Prisma.raw(`"${column}"`);
        // Preserve late-recorded evidence until it too is outside the window.
        const recorded = table === 'OptionsDistributionSnapshot' || table === 'ImpliedDistributionSnapshot'
          ? Prisma.sql`AND ("recordedAt" IS NULL OR "recordedAt" < ${cutoff})` : Prisma.empty;
        if (!apply) {
          const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
            SELECT "id" FROM ${identity} WHERE ${time} < ${cutoff} ${recorded} ORDER BY ${time} LIMIT 1000`);
          return rows.length;
        }
        return tx.$executeRaw(Prisma.sql`
          DELETE FROM ${identity} WHERE "id" IN (
            SELECT "id" FROM ${identity} WHERE ${time} < ${cutoff} ${recorded}
            ORDER BY ${time} LIMIT 1000 FOR UPDATE SKIP LOCKED
          )`);
      }, { timeout: 7000 });
      result[table] += removed;
      if (removed < 1000) break;
    }
  }
  // Do not cascade a potentially large backlog of raw observations in one delete.
  if (apply) result.Market = await prisma.$transaction(async tx => {
    await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
    await tx.$executeRaw`SET LOCAL lock_timeout = '1s'`;
    return tx.$executeRaw`
    DELETE FROM "Market" WHERE "id" IN (
      SELECT m."id" FROM "Market" m
      WHERE m."expiresAt" < ${cutoff} AND m."lastIngestedAt" < ${cutoff}
        AND NOT EXISTS (SELECT 1 FROM "MarketSnapshot" s WHERE s."marketId" = m."id")
        AND NOT EXISTS (SELECT 1 FROM "ClobQuoteObservation" q WHERE q."marketId" = m."id")
      ORDER BY m."expiresAt" LIMIT 1000
    )`;
  }, { timeout: 7000 });
  return { cutoff: cutoff.toISOString(), apply, rows: result };
}

let checkedAt = 0, lastBytes = 0;
/** Stop new collection before filling the disk. Maintenance/read/export still work. */
export async function checkStorageBudget() {
  if (!config.databaseBudgetMb) return;
  if (Date.now() - checkedAt > 30_000) {
    const [row] = await prisma.$queryRaw<{ bytes: bigint }[]>`SELECT pg_database_size(current_database()) AS bytes`;
    lastBytes = Number(row!.bytes);
    checkedAt = Date.now();
  }
  if (lastBytes >= config.databaseBudgetMb * 1024 * 1024)
    throw new AppError(503, 'STORAGE_BUDGET', 'Database storage budget reached; new writes are suspended. Maintenance and exports remain available.');
}
