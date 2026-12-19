import type { OptionsDistributionSnapshot } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { databaseRead } from './service.js';
import { fromOptions } from './distributions.js';
import type { OptionsSource } from '../options/types.js';

/** Read-only preview: one venue, exact expiry, and recorded venue spot samples. */
export async function tradeWorkspace(source: OptionsSource, expiry?: string) {
  const at = new Date();
  const rows = await databaseRead(() => prisma.$queryRaw<OptionsDistributionSnapshot[]>`
    SELECT * FROM (SELECT DISTINCT ON ("expiresAt") * FROM "OptionsDistributionSnapshot"
      WHERE asset='BTC' AND source=${source} AND "expiresAt">${at}
        AND "observedAt"<=${at} AND "observedAt">=${new Date(+at - 86400000)} AND "recordedAt"<=${at}
      ORDER BY "expiresAt", "observedAt" DESC, id DESC) latest ORDER BY "expiresAt" LIMIT 24`);
  const selected = expiry ? rows.find(r => r.expiresAt.toISOString() === expiry) : rows.find(r => +r.expiresAt - +at > 43200000) ?? rows[0];
  if (expiry && !selected) throw new AppError(404, 'EXPIRY_UNAVAILABLE', 'This expiry has no recent recorded snapshot. Choose another expiry.');
  const history = await databaseRead(() => prisma.$queryRaw<Array<{ observedAt: Date; spot: number }>>`
    SELECT "observedAt", spot FROM (
      SELECT DISTINCT ON (floor(extract(epoch FROM "observedAt")/300)) "observedAt", (payload->>'spot')::double precision AS spot
      FROM "OptionsDistributionSnapshot" WHERE asset='BTC' AND source=${source}
        AND "observedAt">=${new Date(+at - 86400000)} AND "observedAt"<=${at} AND "recordedAt"<=${at}
      ORDER BY floor(extract(epoch FROM "observedAt")/300), "observedAt" DESC, id DESC
    ) samples ORDER BY "observedAt" LIMIT 289`);
  return { as_of: at.toISOString(), source,
    expiries: rows.map(r => ({ expires_at: r.expiresAt.toISOString(), observed_at: r.observedAt.toISOString() })),
    record: selected ? fromOptions(selected, at) : null,
    prices: history.filter(p => Number.isFinite(p.spot) && p.spot > 0).map(p => ({ at: p.observedAt.toISOString(), price: p.spot })),
    price_method: 'Recorded venue spot, last observation per 5-minute bucket. Gaps are not filled.' };
}
