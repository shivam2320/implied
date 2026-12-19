import { mixtureCdf } from './scenario';
import { densityPoints, path } from './intelligence';
import type { DistributionRecord, ProbabilityResult } from './intelligence';
import type { DistributionQuestion } from '../components/DistributionCurve';

export function componentsOf(record: DistributionRecord) {
  const d = record.distribution;
  return d.family === 'positive_lognormal_basis' ? d.components : [
    { mu: d.params.mu1, sigma: d.params.sigma1, weight: d.params.lambda },
    { mu: d.params.mu2, sigma: d.params.sigma2, weight: 1 - d.params.lambda },
  ];
}
export function summaryOf(record: DistributionRecord) {
  const components = componentsOf(record).filter((c) => c.weight > 0);
  const cdf = (x: number) => components.reduce((total, c) => total + c.weight * mixtureCdf(x, { mu1: c.mu, mu2: c.mu, sigma1: c.sigma, sigma2: c.sigma, lambda: 1 }), 0);
  const quantile = (p: number) => {
    let lo = Math.exp(Math.max(-700, Math.min(...components.map((c) => c.mu - 8 * c.sigma))));
    let hi = Math.exp(Math.min(700, Math.max(...components.map((c) => c.mu + 8 * c.sigma))));
    // Bisect log-price so widely separated mixture components remain resolved.
    for (let i = 0; i < 100; i++) { const mid = Math.exp((Math.log(lo) + Math.log(hi)) / 2); if (cdf(mid) < p) lo = mid; else hi = mid; }
    return (lo + hi) / 2;
  };
  return { p01: quantile(.01), p99: quantile(.99), median: quantile(.5), p05: quantile(.05), p95: quantile(.95) };
}
export function historyBlocker(current: DistributionRecord, earlier: DistributionRecord): string | null {
  if (current.source !== earlier.source || current.asset !== earlier.asset || current.expires_at !== earlier.expires_at || current.model_version !== earlier.model_version || current.measure !== earlier.measure)
    return 'Choose the same source, exact expiry, model version and probability measure.';
  if (current.observed_at <= earlier.observed_at) return 'The reference must be an earlier observation.';
  if (!current.quality.usable || !earlier.quality.usable || current.event_type !== 'terminal' || earlier.event_type !== 'terminal') return 'Both observations must contain usable terminal distributions.';
  if (!current.settlement_reference || current.settlement_reference !== earlier.settlement_reference) return 'A matching, verified settlement reference is required. These records cannot establish same-contract comparability.';
  return null;
}
export function historyOverlay(earlier: DistributionRecord) {
  const summary = summaryOf(earlier);
  return { domain: { min: summary.p01, max: summary.p99 }, label: `Earlier · ${earlier.observed_at}`, color: '#f0b96d', points: densityPoints(earlier) };
}
export function questionLabel(q: DistributionQuestion) {
  const price = (n: number | null) => `$${(n ?? 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
  return q.kind === 'between' || q.kind === 'outside' ? `Finish ${q.kind === 'between' ? 'inside' : 'outside'} ${price(q.lower)}–${price(q.upper)}`
    : `Finish ${q.kind === 'above' ? 'above' : 'at or below'} ${price(q.threshold)}${q.kind === 'percentile' ? ' (current percentile price)' : ''}`;
}
export async function evaluateQuestion(record: DistributionRecord, at: string, q: DistributionQuestion, read: (url: string) => Promise<ProbabilityResult>) {
  if (!q.valid) throw new Error('Choose a valid price or range.');
  const threshold = (price: number, operator: 'gt' | 'lte') => read(path(`distributions/${encodeURIComponent(record.id)}/probability`, { as_of: at, threshold: String(price), operator }));
  if (q.kind === 'between' || q.kind === 'outside') {
    if (q.lower == null || q.upper == null || !(q.lower > 0 && q.lower < q.upper)) throw new Error('Invalid price range.');
    const upperTail = q.lower >= record.spot;
    const [low, high] = await Promise.all([threshold(q.lower, upperTail ? 'gt' : 'lte'), threshold(q.upper, upperTail ? 'gt' : 'lte')]);
    const inside = Math.max(0, Math.min(1, upperTail ? low.probability - high.probability : high.probability - low.probability));
    return { probability: q.kind === 'between' ? inside : 1 - inside, flags: [...new Set([...low.quality_flags, ...high.quality_flags])], responses: [low, high] };
  }
  if (q.threshold == null || !Number.isFinite(q.threshold) || q.threshold <= 0) throw new Error('Invalid threshold.');
  const response = await threshold(q.threshold, q.kind === 'above' ? 'gt' : 'lte');
  return { probability: response.probability, flags: response.quality_flags, responses: [response] };
}

type Quote = { key: string; label: string; mid: number; spread: number | null };
function quotes(record: DistributionRecord): Quote[] {
  if (Array.isArray(record.inputs)) return record.inputs.flatMap((row) => {
    const r = row as Record<string, unknown>;
    return typeof r.instrument === 'string' && typeof r.bid === 'number' && typeof r.ask === 'number'
      ? [{ key: r.instrument, label: r.instrument, mid: (r.bid + r.ask) / 2, spread: r.ask - r.bid }] : [];
  });
  const inputs = record.inputs as { constraints?: Array<Record<string, unknown>> } | null;
  return (inputs?.constraints || []).flatMap((r) => typeof r.market_id === 'string' && typeof r.native_probability === 'number'
    ? [{ key: r.market_id, label: r.market_id, mid: r.native_probability, spread: typeof r.spread === 'number' ? r.spread : null }] : []);
}
export function quoteChanges(current: DistributionRecord, earlier: DistributionRecord) {
  const now = quotes(current), before = quotes(earlier), previous = new Map(before.map((q) => [q.key, q]));
  const matched = now.flatMap((q) => { const old = previous.get(q.key); return old ? [{ label: q.label, before: old.mid, now: q.mid, change: q.mid - old.mid, oldSpread: old.spread, newSpread: q.spread }] : []; });
  return { currentCount: now.length, previousCount: before.length, added: now.length - matched.length, removed: before.length - matched.length,
    matched: matched.length, changes: matched.filter((q) => q.change !== 0 || q.oldSpread !== q.newSpread).sort((a, b) => Math.abs(b.change) - Math.abs(a.change)) };
}
export function qualityChanges(current: DistributionRecord, earlier: DistributionRecord) {
  return { added: current.quality.flags.filter((f) => !earlier.quality.flags.includes(f)), cleared: earlier.quality.flags.filter((f) => !current.quality.flags.includes(f)) };
}

export function fitChanges(current: DistributionRecord, earlier: DistributionRecord) {
  const now = current.quality.diagnostics as Record<string, unknown> | null;
  const before = earlier.quality.diagnostics as Record<string, unknown> | null;
  const fields = [['Quotes', 'quote_count'], ['Strikes', 'strike_count'], ['RMSE (USD)', 'rmse_usd'], ['Spread-normalized RMSE', 'spread_normalized_rmse'], ['Effective markets', 'effectiveMarkets'], ['Maximum probability residual', 'maxAbsResidual']];
  return fields.flatMap(([label, key]) => typeof now?.[key!] === 'number' && typeof before?.[key!] === 'number' ? [{ label: label!, before: before[key!] as number, now: now[key!] as number }] : []);
}
