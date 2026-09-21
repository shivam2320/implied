/** Export synchronized shadow streams for event-time residual research.
 *
 * Run:
 *   pnpm exec tsx research/src/export_event_time.ts research/data/event_time BTC 2026-09-01
 *
 * Writes `<prefix>.quotes.csv.gz`, `<prefix>.spots.csv.gz`, and
 * `<prefix>.fits.csv.gz`. Nothing here is imported by production.
 */
import { createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { resolve } from 'node:path';

import { prisma } from '../../src/lib/prisma.js';

const PAGE = 10_000;

function csv(value: unknown): string {
  if (value == null) return '';
  const text = value instanceof Date ? value.toISOString() : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function gzipWriter(path: string): Promise<{
  write: (values: unknown[]) => Promise<void>;
  close: () => Promise<void>;
}> {
  const file = createWriteStream(path);
  const completion = finished(file);
  const gzip = createGzip({ level: 1 });
  gzip.pipe(file);
  return {
    write: async (values) => {
      if (!gzip.write(values.map(csv).join(',') + '\n')) await once(gzip, 'drain');
    },
    close: async () => { gzip.end(); await completion; },
  };
}

async function exportQuotes(prefix: string, asset: string, since: Date): Promise<{ rows: number; first: Date | null; last: Date | null }> {
  const out = await gzipWriter(`${prefix}.quotes.csv.gz`);
  await out.write([
    'id', 'market_id', 'external_id', 'asset', 'title', 'market_type', 'structure', 'expires_at',
    'reference_price', 'reference_source',
    'token_id', 'best_bid', 'best_ask', 'midpoint', 'spread', 'bid_depth_1c_usd',
    'ask_depth_1c_usd', 'depth_1c_usd', 'observed_at', 'received_at', 'persisted_at',
    'observed_at_source',
  ]);
  let cursor: { observedAt: Date; id: string } | null = null;
  let rows = 0;
  let first: Date | null = null;
  let last: Date | null = null;
  while (true) {
    const page = await prisma.clobQuoteObservation.findMany({
      where: {
        market: { asset },
        observedAt: { gte: since },
        ...(cursor ? { OR: [
          { observedAt: { gt: cursor.observedAt } },
          { observedAt: cursor.observedAt, id: { gt: cursor.id } },
        ] } : {}),
      },
      orderBy: [{ observedAt: 'asc' }, { id: 'asc' }],
      take: PAGE,
      include: { market: { select: {
        externalId: true, asset: true, title: true, marketType: true, structure: true, expiresAt: true,
        referencePrice: true, referenceSource: true,
      } } },
    });
    if (!page.length) break;
    for (const row of page) {
      await out.write([
        row.id, row.marketId, row.market.externalId, row.market.asset, row.market.title,
        row.market.marketType, row.market.structure, row.market.expiresAt,
        row.market.referencePrice, row.market.referenceSource, row.tokenId,
        row.bestBid, row.bestAsk, row.midpoint, row.spread, row.bidDepthWithin1cUsd,
        row.askDepthWithin1cUsd, row.depthWithin1cUsd, row.observedAt, row.receivedAt,
        row.persistedAt, row.observedAtSource,
      ]);
      first ??= row.observedAt;
      last = row.observedAt;
      rows++;
    }
    const tail = page.at(-1)!;
    cursor = { observedAt: tail.observedAt, id: tail.id };
  }
  await out.close();
  return { rows, first, last };
}

async function exportSpots(prefix: string, asset: string, from: Date, to: Date): Promise<number> {
  const out = await gzipWriter(`${prefix}.spots.csv.gz`);
  await out.write(['asset', 'price', 'source', 'received_at']);
  const rows = await prisma.priceTick.findMany({
    where: { asset, at: { gte: from, lte: to } },
    orderBy: { at: 'asc' },
    select: { asset: true, price: true, source: true, at: true },
  });
  for (const row of rows) await out.write([row.asset, row.price, row.source, row.at]);
  await out.close();
  return rows.length;
}

async function exportFits(prefix: string, asset: string, from: Date, to: Date): Promise<number> {
  const out = await gzipWriter(`${prefix}.fits.csv.gz`);
  await out.write(['asset', 'expires_at', 'observed_at', 'spot', 'params', 'fit_rmse', 'model_version']);
  const rows = await prisma.impliedDistributionSnapshot.findMany({
    where: { asset, observedAt: { gte: from, lte: to } },
    orderBy: { observedAt: 'asc' },
    select: { asset: true, expiresAt: true, observedAt: true, spot: true, params: true, fitRmse: true, modelVersion: true },
  });
  for (const row of rows) await out.write([
    row.asset, row.expiresAt, row.observedAt, row.spot, row.params, row.fitRmse, row.modelVersion,
  ]);
  await out.close();
  return rows.length;
}

async function main(): Promise<void> {
  const prefix = resolve(process.cwd(), process.argv[2] ?? 'research/data/event_time');
  const asset = (process.argv[3] ?? 'BTC').toUpperCase();
  const since = new Date(process.argv[4] ?? Date.now() - 90 * 86_400_000);
  if (!Number.isFinite(since.getTime())) throw new Error('since must be an ISO date');
  const quotes = await exportQuotes(prefix, asset, since);
  const padMs = 3_600_000;
  const first = quotes.first ?? since;
  const last = quotes.last ?? new Date();
  const [spots, fits] = await Promise.all([
    exportSpots(prefix, asset, new Date(first.getTime() - padMs), new Date(last.getTime() + padMs)),
    exportFits(prefix, asset, new Date(first.getTime() - padMs), new Date(last.getTime() + padMs)),
  ]);
  console.error(JSON.stringify({ asset, quoteRows: quotes.rows, spotRows: spots, fitRows: fits, first, last }));
}

main().catch(async (error: unknown) => {
  console.error(error);
  await prisma.$disconnect();
  process.exitCode = 1;
}).finally(async () => prisma.$disconnect());
