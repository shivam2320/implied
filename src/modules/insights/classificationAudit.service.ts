import { prisma } from '../../lib/prisma.js';
import { classifyMarket } from '../../ingestion/categorizer.js';

const SUPPORTED = new Set(['UP_DOWN', 'HIT_PRICE', 'PRICE_RANGE']);

function stable(value: unknown): string {
  if (value == null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${stable(v)}`).join(',')}}`;
}

function evidence(title: string, description: string | null): string[] {
  const text = `${title} ${description ?? ''}`;
  const out: string[] = [];
  if (/up or down|higher or lower/i.test(text)) out.push('direction phrase');
  if (/reach|hit|touch|dip/i.test(text)) out.push('barrier phrase');
  if (/between|range/i.test(text)) out.push('range phrase');
  if (/\$\s*[0-9][0-9,.]*\s*[kmb]?/i.test(text)) out.push('currency strike');
  if (/UTC|ET|EST|EDT|AM|PM/i.test(text)) out.push('explicit clock/timezone text');
  return out;
}

function rejection(row: any, nowMs: number): string[] {
  const reasons: string[] = [];
  if (!row.asset) reasons.push('no supported asset');
  if (!SUPPORTED.has(row.marketType)) reasons.push('unsupported market type');
  if (!row.expiresAt || row.expiresAt.getTime() <= nowMs) reasons.push('missing or elapsed settlement');
  if (row.bestBid == null || row.bestAsk == null || row.bestBid <= 0 || row.bestAsk >= 1 || row.bestBid >= row.bestAsk) reasons.push('invalid or missing two-sided CLOB');
  if (row.depthWithin1cUsd == null || row.depthWithin1cUsd <= 0) reasons.push('missing executable depth');
  if (!row.bookUpdatedAt) reasons.push('missing book timestamp');
  if (row.marketType === 'UP_DOWN' && (row.referencePrice == null || !row.referenceSource)) reasons.push('unverified UP/DOWN reference');
  if (row.marketType === 'HIT_PRICE' && row.referenceSource === 'binance_1m_high_low' && row.barrierState !== 'hit' && row.barrierState !== 'verified_not_hit') reasons.push('unverified barrier path');
  return reasons;
}

export async function getClassificationAudit(asset?: string): Promise<unknown> {
  const rows = await prisma.market.findMany({
    where: { status: 'OPEN', ...(asset ? { asset } : {}) },
    orderBy: [{ asset: 'asc' }, { expiresAt: 'asc' }],
    take: 5000,
    select: {
      id: true, title: true, question: true, description: true, asset: true, category: true, marketType: true, structure: true,
      expiresAt: true, bestBid: true, bestAsk: true, depthWithin1cUsd: true, bookUpdatedAt: true,
      referencePrice: true, referenceSource: true, referenceObservedAt: true, barrierState: true,
    },
  });
  const nowMs = Date.now();
  const audited = rows.map((row) => {
    const inferred = classifyMarket(row.title, row.question);
    const reasons = rejection(row, nowMs);
    const mismatch = inferred.asset !== row.asset || inferred.marketType !== row.marketType || inferred.category !== row.category || stable(inferred.structure) !== stable(row.structure);
    return {
      market_id: row.id,
      title: row.title,
      stored: { asset: row.asset, category: row.category, market_type: row.marketType, structure: row.structure },
      inferred: { asset: inferred.asset, category: inferred.category, market_type: inferred.marketType, structure: inferred.structure },
      evidence: evidence(row.title, row.description),
      settlement: row.expiresAt?.toISOString() ?? null,
      reference: { source: row.referenceSource, observed_at: row.referenceObservedAt?.toISOString() ?? null, barrier_state: row.barrierState },
      fit_candidate: reasons.length === 0,
      rejection_reasons: reasons,
      classification_mismatch: mismatch,
      needs_review: mismatch || reasons.some((reason) => reason.includes('unverified')),
    };
  });
  const byType: Record<string, { total: number; candidates: number; mismatches: number; needs_review: number }> = {};
  for (const row of audited) {
    const key = row.stored.market_type;
    const group = byType[key] ?? { total: 0, candidates: 0, mismatches: 0, needs_review: 0 };
    group.total += 1; group.candidates += row.fit_candidate ? 1 : 0; group.mismatches += row.classification_mismatch ? 1 : 0; group.needs_review += row.needs_review ? 1 : 0;
    byType[key] = group;
  }
  return {
    observed_at: new Date(nowMs).toISOString(),
    scope: asset ?? 'all assets',
    total: audited.length,
    fit_candidates: audited.filter((row) => row.fit_candidate).length,
    rejected: audited.filter((row) => !row.fit_candidate).length,
    mismatches: audited.filter((row) => row.classification_mismatch).length,
    by_market_type: byType,
    validation: { labeled_sample_size: 0, precision: null, recall: null, note: 'Precision/recall require human-labeled ground truth; rule self-consistency is not accuracy.' },
    markets: audited,
    recommendation: null,
  };
}
