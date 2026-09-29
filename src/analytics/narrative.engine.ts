import type { MarketCategory } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { publishEvent } from '../realtime/eventBus.js';
import { RealtimeEvents } from '../types/domain.js';
import { clamp, ratePerHour, weightedMean } from './math.js';

/**
 * Narrative Engine
 * ────────────────
 * Aggregates many individual event/macro/regulation markets into a handful of
 * tradable *narratives* (ETF approval, Fed easing, recession risk, regulatory
 * crackdown, ...). For each narrative we track a volume-weighted aggregate
 * probability, its momentum, conviction and the markets feeding it.
 */

interface NarrativeDef {
  key: string;
  label: string;
  category: MarketCategory;
  affectedAssets: string[];
  match: RegExp;
}

const NARRATIVES: NarrativeDef[] = [
  {
    key: 'eth-etf',
    label: 'ETH ETF / staking approval',
    category: 'ETF',
    affectedAssets: ['ETH'],
    match: /\beth\b.*etf|etf.*\beth\b|ethereum.*etf/i,
  },
  {
    key: 'sol-etf',
    label: 'Spot SOL ETF approval',
    category: 'ETF',
    affectedAssets: ['SOL'],
    match: /\bsol(ana)?\b.*etf|etf.*\bsol/i,
  },
  {
    key: 'fed-easing',
    label: 'Fed rate cuts / easing cycle',
    category: 'MACRO',
    affectedAssets: ['BTC', 'ETH', 'SOL'],
    // Polymarket phrases these as "Fed decrease interest rates by 25 bps", so
    // match decrease/cut/ease/lower — word-anchored so "inCREASE"/"hike"/"no
    // change" don't match, and only genuine easing markets feed the odds.
    match: /(fed|fomc).*\b(cuts?|lowers?|eas(e|ing)|decreases?)\b|rate cut/i,
  },
  {
    key: 'recession-risk',
    label: 'US recession risk',
    category: 'MACRO',
    affectedAssets: ['BTC', 'ETH'],
    match: /recession|hard landing|gdp contraction/i,
  },
  {
    key: 'regulatory-crackdown',
    label: 'Crypto regulatory action',
    category: 'REGULATION',
    affectedAssets: ['BTC', 'ETH', 'SOL'],
    match: /sec.*(suit|sue|lawsuit|charge)|crackdown|ban\b/i,
  },
  {
    key: 'crypto-legislation',
    label: 'Favorable crypto legislation',
    category: 'REGULATION',
    affectedAssets: ['BTC', 'ETH', 'SOL'],
    match: /market structure bill|crypto bill|stablecoin (bill|act)|legislation/i,
  },
];

const WINDOW_MS = 24 * 3_600_000;
const SHIFT_THRESHOLD = 0.04; // |momentum| over window that constitutes a "shift"

export interface NarrativeResult {
  key: string;
  label: string;
  aggregateProbability: number;
  momentum: number; // prob/hour
  velocity: number; // % points change over a 48h window
  acceleration: number; // % points change in velocity
  conviction: number;
  capitalFlow: number; // signed 24h Δbelief × ln(volume) — capital behind the narrative move
  marketCount: number;
  affectedAssets: string[];
}

export async function runNarratives(): Promise<NarrativeResult[]> {
  const since = new Date(Date.now() - WINDOW_MS);

  const eventMarkets = await prisma.market.findMany({
    where: {
      status: 'OPEN',
      OR: [{ marketType: 'EVENT' }, { category: { in: ['ETF', 'MACRO', 'REGULATION', 'POLITICS'] } }],
    },
    select: {
      id: true,
      title: true,
      question: true,
      rawProbability: true,
      volumeUsd: true,
      snapshots: {
        where: { capturedAt: { gte: since } },
        orderBy: { capturedAt: 'asc' },
        select: { probability: true, capturedAt: true, volumeUsd: true },
        take: 120,
      },
    },
  });

  const results: NarrativeResult[] = [];

  for (const def of NARRATIVES) {
    const members = eventMarkets.filter(
      (m) => m.rawProbability != null && def.match.test(`${m.title} ${m.question ?? ''}`),
    );
    if (members.length === 0) continue;

    const weights = members.map((m) => Math.max(1, m.volumeUsd));
    const aggregateProbability = weightedMean(
      members.map((m) => m.rawProbability!),
      weights,
    ) ?? 0;

    // Momentum: build a volume-weighted aggregate probability series across the
    // window by bucketing each member's snapshots, then regress.
    const { momentum, acceleration } = aggregateMomentum(members);
    // Trader-facing framing: % points moved over a 48h window, and the change in
    // that rate. (momentum is prob/hour ⇒ ×48×100 = pct points per 48h.)
    const velocity = round3(momentum * 48 * 100);
    const accelerationPct = round3(acceleration * 48 * 100);

    // Conviction: volume scale × cross-market agreement.
    const meanProb = aggregateProbability;
    const spread =
      members.reduce((acc, m) => acc + Math.abs(m.rawProbability! - meanProb), 0) / members.length;
    const totalVol = weights.reduce((a, b) => a + b, 0);
    const conviction = clamp(
      0.6 * clamp(Math.log10(totalVol + 1) / 7, 0, 1) + 0.4 * clamp(1 - spread / 0.5, 0, 1),
      0,
      1,
    );

    // Capital flow: 24h belief change with the narrative's capital behind it.
    const capitalFlow = round3(momentum * 24 * Math.log(totalVol + 1));

    const result: NarrativeResult = {
      key: def.key,
      label: def.label,
      aggregateProbability: round3(aggregateProbability),
      momentum: round4(momentum),
      velocity,
      acceleration: accelerationPct,
      conviction: round3(conviction),
      capitalFlow,
      marketCount: members.length,
      affectedAssets: def.affectedAssets,
    };
    results.push(result);

    const prev = await prisma.narrative.findUnique({
      where: { key: def.key },
      select: { history: true, momentum: true },
    });
    const history = appendHistory(prev?.history, aggregateProbability);

    await prisma.narrative.upsert({
      where: { key: def.key },
      create: {
        key: def.key,
        label: def.label,
        category: def.category,
        affectedAssets: def.affectedAssets,
        aggregateProbability: result.aggregateProbability,
        momentum: result.momentum,
        velocity: result.velocity,
        acceleration: result.acceleration,
        conviction: result.conviction,
        capitalFlow: result.capitalFlow,
        marketCount: result.marketCount,
        history,
      },
      update: {
        aggregateProbability: result.aggregateProbability,
        momentum: result.momentum,
        velocity: result.velocity,
        acceleration: result.acceleration,
        conviction: result.conviction,
        capitalFlow: result.capitalFlow,
        marketCount: result.marketCount,
        affectedAssets: def.affectedAssets,
        history,
      },
    });

    if (Math.abs(momentum) >= SHIFT_THRESHOLD) {
      await publishEvent(RealtimeEvents.NarrativeShifted, {
        key: def.key,
        label: def.label,
        aggregateProbability: result.aggregateProbability,
        momentum: result.momentum,
        direction: momentum > 0 ? 'rising' : 'falling',
        affectedAssets: def.affectedAssets,
      });
    }
  }

  logger.info({ narratives: results.length }, 'narrative cycle complete');
  return results;
}

function aggregateMomentum(
  members: Array<{ snapshots: Array<{ probability: number; capturedAt: Date; volumeUsd: number }> }>,
): { momentum: number; acceleration: number } {
  // Combine all member snapshots into (time → prob) and regress slope.
  const points: Array<{ t: number; p: number }> = [];
  for (const m of members) {
    for (const s of m.snapshots) points.push({ t: s.capturedAt.getTime(), p: s.probability });
  }
  if (points.length < 3) return { momentum: 0, acceleration: 0 };
  points.sort((a, b) => a.t - b.t);

  const momentum = ratePerHour(points);
  // Acceleration: slope of the recent half minus slope of the older half.
  const mid = Math.floor(points.length / 2);
  const acceleration = ratePerHour(points.slice(mid)) - ratePerHour(points.slice(0, mid + 1));
  return { momentum, acceleration };
}

function appendHistory(prev: unknown, value: number): { points: Array<{ p: number }> } {
  const existing =
    prev && typeof prev === 'object' && 'points' in prev
      ? ((prev as { points: Array<{ p: number }> }).points ?? [])
      : [];
  const points = [...existing, { p: round3(value) }].slice(-60);
  return { points };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
function round4(x: number): number {
  return Math.round(x * 1e4) / 1e4;
}
