import { capitalWeight, computeRepricing, valueAt, type RepricingInput, type RepricingRow } from './repricing.engine.js';

/**
 * Flow Engine
 * ───────────
 * The platform's primary product: information flow, not probabilities. Builds on
 * the repricing window-changes and adds three first-class flow metrics:
 *
 *   • Belief Flow         — signed Δbelief(24h) × capitalWeight. Belief change with
 *                           *recent* capital behind it (24h volume, else liquidity —
 *                           never stale lifetime volume). The headline "where is
 *                           conviction moving" number. Aggregates (net + gross) per asset.
 *   • Information Velocity — how fast belief is moving *right now*: the fastest
 *                           per-hour repricing rate across the 1h/4h/24h windows.
 *   • Surprise            — observed 24h move − expected (the prior 24h move).
 *                           Flags repricing that breaks from a market's own
 *                           recent trend, i.e. genuinely new information.
 *   • Flow Concentration  — per asset: HHI + top-3 share of |beliefFlow|. Is the
 *                           conviction broad-based or driven by one or two markets?
 *
 * Pure & deterministic given (markets, now).
 */

const HOUR = 3_600_000;

export interface FlowRow extends RepricingRow {
  beliefFlow: number; // signed Δbelief(24h) × ln(volume)
  informationVelocity: number; // |Δbelief| per hour, fastest recent window
  priorChange24h: number | null; // probability move during the preceding 24h window
  surprise: number | null; // observed24h − prior24h; null if <48h history
}

export interface AssetFlow {
  asset: string | null;
  netBeliefFlow: number; // directional: bullish flows − bearish flows
  grossBeliefFlow: number; // total churn: Σ|beliefFlow|
  informationVelocity: number; // volume-weighted mean market velocity
  flowConcentration: number; // HHI Σ(share²) of |beliefFlow|: 0≈broad, 0.4+≈concentrated
  top3FlowShare: number; // share of gross flow from the top-3 markets, 0..1
  marketCount: number;
}

export interface FlowResult {
  markets: FlowRow[]; // sorted by |beliefFlow| desc
  topSurprises: FlowRow[]; // surprise-bearing rows, sorted by |surprise| desc
  byAsset: AssetFlow[]; // sorted by grossBeliefFlow desc
}

function round4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}

/** Fastest per-hour repricing rate across the available windows. */
function velocity(row: RepricingRow): number {
  const rates: number[] = [];
  if (row.change1h != null) rates.push(Math.abs(row.change1h));
  if (row.change4h != null) rates.push(Math.abs(row.change4h) / 4);
  if (row.change24h != null) rates.push(Math.abs(row.change24h) / 24);
  return rates.length ? round4(Math.max(...rates)) : 0;
}

/** Probability move during the 24–48h window before the current observation. */
function prior24hChange(input: RepricingInput, now: number): number | null {
  const at24 = valueAt(input.series, now - 24 * HOUR);
  const at48 = valueAt(input.series, now - 48 * HOUR);
  if (at24 == null || at48 == null) return null;
  return round4(at24 - at48);
}

export function computeFlow(markets: RepricingInput[], now: number): FlowResult {
  const repriced = computeRepricing(markets, now);
  const byId = new Map(markets.map((m) => [m.id, m]));

  const rows: FlowRow[] = repriced.map((r) => {
    const input = byId.get(r.marketId)!;
    const beliefFlow = r.change24h == null ? 0 : round4(r.change24h * capitalWeight(input));
    const priorChange = prior24hChange(input, now);
    return {
      ...r,
      beliefFlow,
      informationVelocity: velocity(r),
      priorChange24h: priorChange,
      surprise: r.change24h == null || priorChange == null ? null : round4(r.change24h - priorChange),
    };
  });

  const marketsByFlow = [...rows].sort((a, b) => Math.abs(b.beliefFlow) - Math.abs(a.beliefFlow));
  const topSurprises = rows
    .filter((r): r is FlowRow & { surprise: number } => r.surprise != null)
    .sort((a, b) => Math.abs(b.surprise) - Math.abs(a.surprise));

  const groups = new Map<string | null, FlowRow[]>();
  for (const r of rows) {
    const arr = groups.get(r.asset) ?? groups.set(r.asset, []).get(r.asset)!;
    arr.push(r);
  }
  const byAsset: AssetFlow[] = [...groups]
    .map(([asset, rs]) => {
      const totalVol = rs.reduce((a, r) => a + r.volumeUsd, 0);
      const vw = totalVol > 0 ? rs.reduce((a, r) => a + r.informationVelocity * r.volumeUsd, 0) / totalVol : 0;
      const gross = rs.reduce((a, r) => a + Math.abs(r.beliefFlow), 0);
      // Breadth: Herfindahl index of flow shares + top-3 share. Distinguishes
      // broad-based conviction (many markets) from one-market-driven flow.
      const absFlows = rs.map((r) => Math.abs(r.beliefFlow)).sort((a, b) => b - a);
      const hhi = gross > 0 ? absFlows.reduce((a, f) => a + (f / gross) ** 2, 0) : 0;
      const top3 = gross > 0 ? absFlows.slice(0, 3).reduce((a, f) => a + f, 0) / gross : 0;
      return {
        asset,
        netBeliefFlow: round4(rs.reduce((a, r) => a + r.beliefFlow, 0)),
        grossBeliefFlow: round4(gross),
        informationVelocity: round4(vw),
        flowConcentration: round4(hhi),
        top3FlowShare: round4(top3),
        marketCount: rs.length,
      };
    })
    .sort((a, b) => b.grossBeliefFlow - a.grossBeliefFlow);

  return { markets: marketsByFlow, topSurprises, byAsset };
}
