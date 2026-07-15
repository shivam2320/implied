import { prisma } from '../../lib/prisma.js';
import { NotFoundError } from '../../lib/errors.js';
import { cached, hashParams } from '../../lib/cache.js';
import {
  loadHorizonSet,
  getDistributionShiftLive,
} from '../../analytics/analytics.service.js';
import { computeTailRisk } from '../../analytics/tailRisk.engine.js';
import { computeConvictionScore } from '../../analytics/conviction.engine.js';
import {
  collapseLevelsByTier,
  computeCliffs,
  computeLevels,
  computeRangeBands,
  type LevelTiers,
} from '../../analytics/cliff.engine.js';
import { computeRegime } from '../../analytics/regime.engine.js';
import { computeRepricing, type RepricingInput } from '../../analytics/repricing.engine.js';
import { computeFlow } from '../../analytics/flow.engine.js';
import { computeSentiment, computeSentimentTimeframes } from '../../analytics/sentiment.engine.js';
import { computeSkew } from '../../analytics/skew.engine.js';
import { computePositioning } from '../../analytics/positioning.engine.js';
import {
  computeSmartMoney,
  computeSmartMoneyMomentum,
  computeSmartMoneyTimeframes,
  leanLabel,
} from '../../analytics/smartMoney.engine.js';
import { buildTradeCandidates, type TradeCandidate } from '../../analytics/divergenceCandidates.engine.js';
import { computeContagion } from '../../analytics/contagion.engine.js';
import { computeNarrativeCorrelation } from '../../analytics/narrativeCorrelation.engine.js';

/**
 * Insights service — the read/orchestration layer for the Phase 2 trading
 * intelligence endpoints. Engines stay pure; this layer loads data (horizon
 * sets, snapshots), invokes engines, and caches results. Live recomputation
 * keeps responses fresh and consistent with the worker's persisted values.
 */

const TTL = 5; // seconds

async function resolveOr404(asset: string, horizon?: string) {
  const resolved = await loadHorizonSet(asset, horizon);
  if (!resolved) throw new NotFoundError('Asset analytics', asset);
  return resolved;
}

export function getTailRisk(asset: string, horizon?: string) {
  return cached(`cache:tailrisk:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    const { set, horizonServed, available } = await resolveOr404(asset, horizon);
    const result = computeTailRisk(set);
    return { ...result, horizon: horizonServed, available_horizons: available };
  });
}

export function getConviction(asset: string, horizon?: string) {
  return cached(`cache:conviction:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    const { full, horizonServed, available } = await resolveOr404(asset, horizon);
    // Sentiment is asset-global; computed on the full set regardless of horizon.
    const s = computeSentiment(full);
    const result = computeConvictionScore({
      sentiment: s.score,
      momentum: s.momentum,
      acceleration: s.acceleration,
      conviction: s.conviction,
    });
    return {
      asset,
      horizon: horizonServed,
      available_horizons: available,
      // Neutral institutional terminology; `score`/`label` kept for compatibility.
      metric: 'market_consensus_strength',
      market_consensus_strength: result.score,
      score: result.score,
      label: result.label,
      confidence: result.confidence,
      inputs: { sentiment: s.score, momentum: s.momentum, acceleration: s.acceleration, conviction: s.conviction },
    };
  });
}

export function getCliffs(asset: string, horizon?: string) {
  return cached(`cache:cliffs:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    const { set, horizonServed, available } = await resolveOr404(asset, horizon);
    const result = computeCliffs(set);
    return { ...result, horizon: horizonServed, available_horizons: available };
  });
}

export function getSkew(asset: string, horizon?: string) {
  return cached(`cache:skew:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    const { set, horizonServed, available } = await resolveOr404(asset, horizon);
    return { ...computeSkew(set), horizon: horizonServed, available_horizons: available };
  });
}

export function getPositioning(asset: string, horizon?: string) {
  return cached(`cache:positioning:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    // Positioning is computed on the full market set (all directional markets).
    const { full, horizonServed, available } = await resolveOr404(asset, horizon);
    return { ...computePositioning(full), horizon: horizonServed, available_horizons: available };
  });
}

export function getSentiment(asset: string, horizon?: string) {
  return cached(`cache:sentiment:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    // Sentiment is asset-global (all directional markets); the timeframe split
    // buckets those markets by expiry (daily/weekly/monthly/longer).
    const { full, horizonServed, available } = await resolveOr404(asset, horizon);
    // Holder-backed smart-money lean sharpens conviction (alignment term).
    const sm = computeSmartMoney(full);
    const smartLean = sm.proxy === 'holders' ? sm.smartMoneySentiment : null;
    const s = computeSentiment(full, { smartLean });
    const timeframes = computeSentimentTimeframes(full);
    return {
      asset: s.asset,
      score: s.score,
      label: s.label,
      momentum: s.momentum,
      acceleration: s.acceleration,
      conviction: s.conviction,
      timeframes,
      horizon: horizonServed,
      available_horizons: available,
    };
  });
}

export function getSmartMoney(asset: string, horizon?: string) {
  return cached(`cache:smartmoney:${asset}:${horizon ?? 'auto'}`, TTL, async () => {
    // Cohorts are formed across the full market set (all directional markets).
    const { full, horizonServed, available } = await resolveOr404(asset, horizon);
    const sm = computeSmartMoney(full);
    // Directional verdict + per-timeframe lean (daily/weekly/monthly/longer).
    const verdict = leanLabel(sm.smartMoneySentiment);
    const timeframes = computeSmartMoneyTimeframes(full);
    let momentum: ReturnType<typeof computeSmartMoneyMomentum> = { momentum: null, accumulation: false };
    if (sm.smartMoneySentiment != null && sm.gap != null) {
      const hist = await prisma.smartMoneySnapshot.findMany({
        where: { asset, capturedAt: { gte: new Date(Date.now() - 25 * 3_600_000) } },
        orderBy: { capturedAt: 'asc' },
        select: { smart: true, gap: true, capturedAt: true },
      });
      momentum = computeSmartMoneyMomentum(
        sm.smartMoneySentiment,
        sm.gap,
        Date.now(),
        hist.map((h) => ({ t: h.capturedAt.getTime(), smart: h.smart, gap: h.gap })),
      );
    }
    return { ...sm, ...momentum, verdict, timeframes, horizon: horizonServed, available_horizons: available };
  });
}

/** Trailing 24h spot return (%) for an asset, or null without two ticks. */
async function trailingSpotReturnPct(asset: string): Promise<number | null> {
  const now = await prisma.priceTick.findFirst({ where: { asset }, orderBy: { at: 'desc' }, select: { price: true } });
  if (!now) return null;
  const past = await prisma.priceTick.findFirst({
    where: { asset, at: { lte: new Date(Date.now() - 24 * 3_600_000) } },
    orderBy: { at: 'desc' },
    select: { price: true },
  });
  if (!past || past.price <= 0) return null;
  return ((now.price - past.price) / past.price) * 100;
}

/**
 * Divergences — trade candidates from spot, smart-money and narrative divergence
 * across all tracked assets, ranked by confidence.
 */
export function getDivergences(opts: { asset?: string; limit: number }) {
  const key = `cache:divergences:${hashParams(opts as unknown as Record<string, unknown>)}`;
  return cached(key, TTL, async () => {
    const rows = await prisma.assetAnalytics.findMany({
      where: { sentimentScore: { not: null }, ...(opts.asset ? { asset: opts.asset } : {}) },
      orderBy: [{ asset: 'asc' }, { marketCount: 'desc' }],
    });
    const seen = new Set<string>();
    const perAsset = rows.filter((r) => (seen.has(r.asset) ? false : (seen.add(r.asset), true)));

    const narrs = await prisma.narrative.findMany({
      select: { key: true, label: true, momentum: true, aggregateProbability: true, affectedAssets: true },
    });

    const candidates: TradeCandidate[] = [];
    for (const r of perAsset) {
      const spotReturnPct = await trailingSpotReturnPct(r.asset);
      const assetNarratives = narrs
        .filter((n) => n.affectedAssets.includes(r.asset))
        .map((n) => ({ key: n.key, label: n.label, momentum: n.momentum, aggregateProbability: n.aggregateProbability }));
      candidates.push(
        ...buildTradeCandidates({
          asset: r.asset,
          sentimentScore: r.sentimentScore ?? 0,
          conviction: r.conviction ?? 0,
          spotReturnPct,
          smartMoneyGap: r.smartMoneyGap,
          // Smart-money confidence isn't persisted; proxy from cohort presence.
          smartMoneyConfidence: r.smartMoneySentiment != null ? 0.6 : 0,
          narratives: assetNarratives,
        }),
      );
    }
    const sorted = candidates.sort((a, b) => b.confidence - a.confidence);
    return { data: sorted.slice(0, opts.limit), meta: { total: sorted.length, limit: opts.limit } };
  });
}

// Classify a market's *resolution period* from its title, so support/resistance
// groups by what the market actually is (daily/weekly/monthly), not by how many
// days happen to be left. A "...in June?" market is monthly even on June 23 when
// it's only ~a week from resolving — time-to-expiry alone can't tell it from a
// weekly market late in the month.
const DAY = 24 * 3_600_000;
const HOUR = 3_600_000;
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
const HOURLY_TIME = /\b\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i; // "9AM", "9:30am", "8:40AM" → intraday hourly
const WEEKLY_RANGE = /\b\d{1,2}\s*[-–—]\s*\d{1,2}\b/; // a day range like "22-28" / "22–28" (any dash)
const DAILY_ON = new RegExp(`\\bon (?:${MONTHS})\\.?\\s+\\d{1,2}\\b`, 'i'); // "on June 24"
const MONTHLY_IN = new RegExp(`\\bin (?:${MONTHS})\\b`, 'i'); // "in June"

type LevelPeriod = 'hourly' | 'daily' | 'weekly' | 'monthly';

function periodFromTitle(title: string): LevelPeriod | null {
  // Hourly first: these markets ("...on June 23, 9AM ET?") also contain "on June
  // 23", so the time-of-day cue must win over the daily pattern.
  if (HOURLY_TIME.test(title)) return 'hourly';
  if (WEEKLY_RANGE.test(title) || /\b(this|next) week\b/i.test(title)) return 'weekly';
  if (DAILY_ON.test(title) || /\b(today|tonight)\b/i.test(title)) return 'daily';
  if (MONTHLY_IN.test(title) || /\bend of (?:the )?month\b/i.test(title)) return 'monthly';
  return null;
}

// Fallback when the title carries no period cue: bucket by time-to-expiry.
function periodFromExpiry(expiresAt: number | null, now: number): LevelPeriod | null {
  if (expiresAt == null || expiresAt <= now) return null;
  const ms = expiresAt - now;
  if (ms <= 6 * HOUR) return 'hourly';
  const days = ms / DAY;
  if (days <= 2) return 'daily';
  if (days <= 9) return 'weekly';
  if (days <= 40) return 'monthly';
  return null; // too far out to be a tradable level
}

/**
 * Market-implied support & resistance via the near-certain (98.5c) rule, grouped
 * by the market's resolution period: daily markets → intraday range, weekly →
 * swing, monthly → position. Each level is tiered decent / strong / very_strong by
 * how certain the market is, with thresholds that scale by timeframe (a 75%-sure
 * monthly floor is meaningful; an hourly one needs to be near-certain). Period
 * comes from the market title first, time-to-expiry as fallback.
 */
const LEVEL_TIERS: Record<LevelPeriod, LevelTiers> = {
  hourly: { decent: 0.85, strong: 0.9, veryStrong: 0.98 },
  daily: { decent: 0.85, strong: 0.9, veryStrong: 0.98 },
  weekly: { decent: 0.8, strong: 0.85, veryStrong: 0.95 },
  monthly: { decent: 0.75, strong: 0.8, veryStrong: 0.9 },
};

export function getLevels(asset: string, horizon?: string) {
  return cached(`cache:levels:${asset}`, TTL, async () => {
    const { full } = await resolveOr404(asset, horizon);
    const now = Date.now();

    const groups: Record<LevelPeriod, typeof full.markets> = { hourly: [], daily: [], weekly: [], monthly: [] };
    for (const m of full.markets) {
      if (m.expiresAt != null && m.expiresAt <= now) continue; // skip resolved markets
      const period = periodFromTitle(m.title) ?? periodFromExpiry(m.expiresAt, now);
      if (period) groups[period].push(m);
    }

    // Within a timeframe the same strike or price-band can appear in successive
    // ladders (e.g. "$60k on June 23" and "$60k on June 24"). Keep one row per
    // strike (HIT_PRICE) and one per band (PRICE_RANGE) — the nearest-expiry
    // market, which is the most relevant for that timeframe.
    const dedupeNearest = (markets: typeof full.markets) => {
      const byKey = new Map<string, (typeof markets)[number]>();
      const others: typeof markets = [];
      for (const m of markets) {
        const key =
          m.structure.kind === 'HIT_PRICE'
            ? `h:${m.structure.strike}`
            : m.structure.kind === 'PRICE_RANGE'
              ? `r:${m.structure.lower}-${m.structure.upper}`
              : null;
        if (key == null) {
          others.push(m);
          continue;
        }
        const cur = byKey.get(key);
        if (!cur || (m.expiresAt ?? Infinity) < (cur.expiresAt ?? Infinity)) {
          byKey.set(key, m);
        }
      }
      return [...byKey.values(), ...others];
    };

    const rangeFor = (period: LevelPeriod) => {
      const markets = dedupeNearest(groups[period]);
      const lv = computeLevels({ ...full, markets }, LEVEL_TIERS[period]);
      // Tiered nested price bands from the partitioned "what price?" event —
      // decent (modal core) → strong → very_strong, each wider and more certain
      // price lands inside. Confidence omitted for now (trader-data driven later).
      const range = computeRangeBands({ ...full, markets });
      return {
        window: `${period} markets`,
        tiers: LEVEL_TIERS[period],
        range, // { decent, strong, very_strong: {low,high}|null }
        // One level per strength tier (innermost) — deeper strikes that merely
        // repeat a tier are redundant once the boundary is shown.
        support: collapseLevelsByTier(lv.support), // highest floor first
        resistance: collapseLevelsByTier(lv.resistance), // lowest ceiling first
        market_count: markets.filter((m) => m.marketType === 'HIT_PRICE').length,
      };
    };

    return {
      asset,
      spot: full.spot,
      hourly: rangeFor('hourly'),
      daily: rangeFor('daily'),
      weekly: rangeFor('weekly'),
      monthly: rangeFor('monthly'),
    };
  });
}

export async function getDistributionShift(asset: string, horizon?: string) {
  const result = await getDistributionShiftLive(asset, horizon);
  if (!result) throw new NotFoundError('Asset analytics', asset);
  return result;
}

const SEVEN_DAYS_MS = 7 * 24 * 3_600_000;

/** Load open markets (optionally for one asset) with their recent probability series. */
async function loadFlowInputs(asset?: string): Promise<RepricingInput[]> {
  const since = new Date(Date.now() - SEVEN_DAYS_MS);
  const cutoff24h = Date.now() - 24 * 3_600_000;
  const markets = await prisma.market.findMany({
    where: { status: 'OPEN', rawProbability: { not: null }, ...(asset ? { asset } : {}) },
    select: {
      id: true,
      title: true,
      asset: true,
      rawProbability: true,
      volumeUsd: true,
      liquidityUsd: true,
      snapshots: {
        where: { capturedAt: { gte: since } },
        orderBy: { capturedAt: 'asc' },
        select: { probability: true, volumeUsd: true, capturedAt: true },
        take: 400,
      },
    },
  });
  return markets.map((m) => {
    // Recent capital: 24h volume = current cumulative − cumulative at ~24h ago
    // (from the snapshot volume series). Null when there's no 24h baseline.
    let baseVol: number | null = null;
    for (const s of m.snapshots) {
      if (s.capturedAt.getTime() <= cutoff24h) baseVol = s.volumeUsd;
      else break;
    }
    return {
      id: m.id,
      title: m.title,
      asset: m.asset,
      probability: m.rawProbability!,
      volumeUsd: m.volumeUsd,
      volume24h: baseVol != null ? Math.max(0, m.volumeUsd - baseVol) : null,
      liquidity: m.liquidityUsd,
      series: m.snapshots.map((s) => ({ t: s.capturedAt.getTime(), p: s.probability })),
    };
  });
}

export function getRepricing(opts: { asset?: string; limit: number }) {
  const key = `cache:repricing:${hashParams(opts as unknown as Record<string, unknown>)}`;
  return cached(key, TTL, async () => {
    const rows = computeRepricing(await loadFlowInputs(opts.asset), Date.now());
    return { data: rows.slice(0, opts.limit), meta: { total: rows.length, limit: opts.limit } };
  });
}

/**
 * Flow — the primary information-flow surface. Ranks markets by belief flow
 * (Δbelief × capital), with per-market information velocity and per-asset net /
 * gross flow aggregates.
 */
export function getFlow(opts: { asset?: string; limit: number }) {
  const key = `cache:flow:${hashParams(opts as unknown as Record<string, unknown>)}`;
  return cached(key, TTL, async () => {
    const flow = computeFlow(await loadFlowInputs(opts.asset), Date.now());
    return {
      markets: flow.markets.slice(0, opts.limit),
      by_asset: flow.byAsset,
      meta: { total: flow.markets.length, limit: opts.limit },
    };
  });
}

/**
 * Top surprises — markets repricing *against their own recent trend*
 * (surprise = observed 24h move − prior 24h move). Highlights genuinely new
 * information rather than continuation of an existing drift.
 */
export function getTopSurprises(opts: { asset?: string; limit: number }) {
  const key = `cache:surprises:${hashParams(opts as unknown as Record<string, unknown>)}`;
  return cached(key, TTL, async () => {
    const rows = computeFlow(await loadFlowInputs(opts.asset), Date.now()).topSurprises.map((r) => ({
      marketId: r.marketId,
      title: r.title,
      asset: r.asset,
      probability: r.probability,
      surprise: r.surprise,
      change24h: r.change24h,
      volumeUsd: r.volumeUsd,
    }));
    return { data: rows.slice(0, opts.limit), meta: { total: rows.length, limit: opts.limit } };
  });
}

const CONTAGION_WINDOW_MS = 7 * 24 * 3_600_000;
const CONTAGION_BUCKET_MS = 60 * 60 * 1000; // 1h buckets

/**
 * Build index-aligned log-return series per asset from PriceTicks: bucket ticks
 * into 1h windows (last price wins), restrict to buckets common to all assets,
 * then difference. Feeds the contagion engine.
 */
async function buildAlignedReturns(): Promise<Record<string, number[]>> {
  const since = new Date(Date.now() - CONTAGION_WINDOW_MS);
  const ticks = await prisma.priceTick.findMany({
    where: { at: { gte: since } },
    orderBy: { at: 'asc' },
    select: { asset: true, price: true, at: true },
  });

  const byAsset = new Map<string, Map<number, number>>();
  for (const t of ticks) {
    const bucket = Math.floor(t.at.getTime() / CONTAGION_BUCKET_MS);
    const m = byAsset.get(t.asset) ?? byAsset.set(t.asset, new Map()).get(t.asset)!;
    m.set(bucket, t.price); // later tick in bucket overwrites → last price
  }
  if (byAsset.size === 0) return {};

  let common: number[] = [...byAsset.values().next().value!.keys()];
  for (const [, m] of byAsset) common = common.filter((b) => m.has(b));
  common.sort((a, b) => a - b);

  const returns: Record<string, number[]> = {};
  for (const [asset, m] of byAsset) {
    const series: number[] = [];
    for (let i = 1; i < common.length; i++) {
      const prev = m.get(common[i - 1]!)!;
      const cur = m.get(common[i]!)!;
      if (prev > 0 && cur > 0) series.push(Math.log(cur / prev));
    }
    returns[asset] = series;
  }
  return returns;
}

/**
 * Cross-asset contagion: betas of each asset vs a base (default BTC) from
 * spot-price co-movement.
 */
export function getContagion(base = 'BTC') {
  return cached(`cache:contagion:${base}`, 15, async () => {
    const returns = await buildAlignedReturns();
    if (!returns[base]) throw new NotFoundError('Price history', base);
    return {
      ...computeContagion(base, returns),
      window: '7d',
      bucket: '1h',
      note: 'betas derived from spot co-movement; precision improves as price history accrues',
    };
  });
}

/**
 * Narrative → asset exposure graph. Correlates the narrative's aggregate-
 * probability history with each affected asset's per-cycle spot series (from
 * DistributionSnapshot, written on the same analytics cadence as the narrative
 * history, so the two are index-aligned by recency).
 */
export function getNarrativeCorrelation(key: string) {
  return cached(`cache:narrcorr:${key}`, 15, async () => {
    const narrative = await prisma.narrative.findUnique({
      where: { key },
      select: { key: true, label: true, affectedAssets: true, history: true },
    });
    if (!narrative) throw new NotFoundError('Narrative', key);

    const history = (narrative.history as { points?: Array<{ p: number }> } | null)?.points ?? [];
    const narrSeries = history.map((h) => h.p);

    const assets: Record<string, number[]> = {};
    for (const asset of narrative.affectedAssets) {
      // One spot value per analytics cycle (latest horizon row per timestamp).
      const snaps = await prisma.distributionSnapshot.findMany({
        where: { asset, spot: { not: null } },
        orderBy: { capturedAt: 'asc' },
        select: { spot: true, capturedAt: true },
        take: 240,
      });
      // Dedupe to one value per capturedAt (multiple horizons share a timestamp).
      const perCycle = new Map<number, number>();
      for (const s of snaps) perCycle.set(s.capturedAt.getTime(), s.spot!);
      assets[asset] = [...perCycle.values()];
    }

    return {
      ...computeNarrativeCorrelation(narrative.key, narrSeries, assets),
      label: narrative.label,
      note: 'first-difference correlation; impact strength sharpens as history accrues',
    };
  });
}

// Narratives whose rising probability is bearish for their exposed assets.
const BEARISH_NARRATIVES = new Set(['regulatory-crackdown', 'recession-risk']);

/**
 * Narrative → asset exposure heatmap. A matrix of which assets each narrative
 * touches and how strongly (conviction-weighted), with the sign of the exposure.
 */
export function getNarrativeHeatmap() {
  return cached('cache:narrheatmap', 15, async () => {
    const narrs = await prisma.narrative.findMany({
      orderBy: { conviction: 'desc' },
      select: { key: true, label: true, affectedAssets: true, conviction: true, momentum: true, capitalFlow: true },
    });
    const assets = [...new Set(narrs.flatMap((n) => n.affectedAssets))].sort();
    return {
      assets,
      narratives: narrs.map((n) => {
        const sign = BEARISH_NARRATIVES.has(n.key) ? -1 : 1;
        return {
          key: n.key,
          label: n.label,
          momentum: n.momentum,
          capital_flow: n.capitalFlow,
          cells: n.affectedAssets.map((asset) => ({
            asset,
            exposure: Math.round(n.conviction * 1000) / 1000,
            direction: sign > 0 ? 'bullish' : 'bearish',
          })),
        };
      }),
    };
  });
}

export function getRegime() {
  return cached('cache:regime:all', TTL, async () => {
    const [sentRows, narrs] = await Promise.all([
      prisma.assetAnalytics.findMany({
        where: { sentimentScore: { not: null } },
        distinct: ['asset'],
        orderBy: [{ asset: 'asc' }, { marketCount: 'desc' }],
        select: { asset: true, sentimentScore: true },
      }),
      prisma.narrative.findMany({ select: { key: true, aggregateProbability: true } }),
    ]);

    return computeRegime({
      assetSentiments: sentRows.map((r) => ({ asset: r.asset, score: r.sentimentScore ?? 0 })),
      narratives: narrs.map((n) => ({ key: n.key, aggregateProbability: n.aggregateProbability })),
    });
  });
}
