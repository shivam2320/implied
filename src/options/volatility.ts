import { normalCdf } from '../analytics/sentimentCore/numeric.js';
import { MAX_QUOTE_AGE_MS } from './distribution.js';
import type { DistributionRecord } from '../intelligence/distributions.js';
import type { OptionQuote } from './types.js';

const YEAR_MS = 365 * 86_400_000;
export const VOLATILITY_METHOD = 'quote-mid-black76-forward-delta-v1';

/** USD premium, non-premium-adjusted forward delta, ACT/365. */
export function blackPrice(forward: number, strike: number, years: number, vol: number, discount = 1, put = false): number {
  if (vol <= 0 || years <= 0) return discount * Math.max(put ? strike - forward : forward - strike, 0);
  const s = vol * Math.sqrt(years), d1 = Math.log(forward / strike) / s + s / 2, d2 = d1 - s;
  return discount * (put ? strike * normalCdf(-d2) - forward * normalCdf(-d1) : forward * normalCdf(d1) - strike * normalCdf(d2));
}
export function impliedVol(price: number, forward: number, strike: number, years: number, discount = 1, put = false): number | null {
  if (![price, forward, strike, years, discount].every((v) => Number.isFinite(v) && v > 0)) return null;
  const intrinsic = discount * Math.max(put ? strike - forward : forward - strike, 0);
  if (price <= intrinsic + forward * 1e-10 || price >= discount * (put ? strike : forward)) return null;
  let lo = 0, hi = 8;
  if (blackPrice(forward, strike, years, hi, discount, put) < price) return null;
  for (let i = 0; i < 70; i++) {
    const mid = (lo + hi) / 2;
    if (blackPrice(forward, strike, years, mid, discount, put) < price) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
export type IvPoint = { instrument: string; strike: number; type: 'call' | 'put'; iv: number; delta_abs: number; mid_usd: number; spread_fraction: number; observed_at: string };
export type VolMetrics = {
  atm_iv: number | null; put25_iv: number | null; call25_iv: number | null; put_premium_vp: number | null;
  butterfly_vp: number | null; days_to_expiry: number; accepted_quotes: number; rejected_quotes: number;
  reasons: string[]; points: IvPoint[];
};

/** Linear total-variance interpolation; no extrapolation, reject broad brackets. */
function interpolate(points: Array<{ x: number; iv: number }>, x: number, maxGap: number): number | null {
  const rows = [...points].sort((a, b) => a.x - b.x);
  const exact = rows.find((p) => Math.abs(p.x - x) < 1e-10);
  if (exact) return exact.iv;
  const upper = rows.findIndex((p) => p.x > x);
  if (upper <= 0) return null;
  const a = rows[upper - 1]!, b = rows[upper]!;
  if (b.x - a.x > maxGap) return null;
  const w = (x - a.x) / (b.x - a.x);
  return Math.sqrt(a.iv ** 2 * (1 - w) + b.iv ** 2 * w);
}

export function volatilityMetrics(record: DistributionRecord): VolMetrics {
  const years = (Date.parse(record.expires_at ?? '') - Date.parse(record.observed_at)) / YEAR_MS;
  const empty: VolMetrics = { atm_iv: null, put25_iv: null, call25_iv: null, put_premium_vp: null, butterfly_vp: null,
    days_to_expiry: Number.isFinite(years) ? years * 365 : 0, accepted_quotes: 0, rejected_quotes: 0, reasons: [], points: [] };
  if (record.measure !== 'risk_neutral' || !record.quality.usable || !record.forward || !record.discount_factor || !Number.isFinite(years) || years <= 0 ||
      record.quality.flags.some((f) => ['stale', 'expired', 'future_quote', 'availability_time_unknown'].includes(f))) {
    return { ...empty, reasons: ['Snapshot is stale, expired, unverified or unusable.'] };
  }
  const forward = record.forward, at = Date.parse(record.observed_at);
  const quotes = record.inputs as OptionQuote[];
  const selected = new Map<number, IvPoint>();
  for (const q of quotes) {
    const mid = (q.bid + q.ask) / 2, spread = (q.ask - q.bid) / mid;
    if (q.bid <= 0 || q.ask < q.bid || spread > .6 || q.observedAt > at || at - q.observedAt > MAX_QUOTE_AGE_MS ||
        (q.type === 'call' ? q.strike < forward : q.strike > forward)) continue;
    const iv = impliedVol(mid, forward, q.strike, years, record.discount_factor, q.type === 'put');
    if (iv == null) continue;
    const s = iv * Math.sqrt(years), d1 = Math.log(forward / q.strike) / s + s / 2;
    const point: IvPoint = { instrument: q.instrument, strike: q.strike, type: q.type, iv,
      delta_abs: normalCdf(q.type === 'put' ? -d1 : d1), mid_usd: mid, spread_fraction: spread, observed_at: new Date(q.observedAt).toISOString() };
    // One quote per strike, favor tighter spread if duplicates exist.
    if (!selected.has(q.strike) || selected.get(q.strike)!.spread_fraction > spread) selected.set(q.strike, point);
  }
  const points = [...selected.values()].sort((a, b) => a.strike - b.strike);
  const atm = interpolate(points.map((p) => ({ x: Math.log(p.strike / forward), iv: p.iv })), 0, .15);
  const wing = (type: 'call' | 'put') => interpolate(points.filter((p) => p.type === type).map((p) => ({ x: p.delta_abs, iv: p.iv })), .25, .25);
  const put = wing('put'), call = wing('call');
  const reasons = [];
  if (atm == null) reasons.push('ATM lacks a supported strike bracket.');
  if (put == null || call == null) reasons.push('25-delta wings lack supported delta brackets.');
  return { ...empty, atm_iv: atm, put25_iv: put, call25_iv: call,
    put_premium_vp: put != null && call != null ? (put - call) * 100 : null,
    butterfly_vp: put != null && call != null && atm != null ? ((put + call) / 2 - atm) * 100 : null,
    accepted_quotes: points.length, rejected_quotes: quotes.length - points.length, reasons, points };
}

export type TenorPoint = { id: string; observed_at: string; model_version: string; settlement_reference: string; metrics: VolMetrics | null };
/** Standardize maturity by interpolating total variance, never annualized IV directly. */
export function constantTenor(points: TenorPoint[], days: number) {
  const usable = points.filter((p) => p.metrics?.atm_iv != null).sort((a, b) => a.metrics!.days_to_expiry - b.metrics!.days_to_expiry);
  const lo = usable.filter((p) => p.metrics!.days_to_expiry <= days).at(-1), hi = usable.find((p) => p.metrics!.days_to_expiry >= days);
  const missing = (reason: string) => ({ days, atm_iv: null as number | null, snapshot_ids: [] as string[], reason });
  if (!lo || !hi) return missing('No expiries bracket this tenor; no extrapolation.');
  if (lo.model_version !== hi.model_version || lo.settlement_reference !== hi.settlement_reference || Math.abs(Date.parse(lo.observed_at) - Date.parse(hi.observed_at)) > 60_000)
    return missing('Bracket identities or observation times are incompatible.');
  const a = lo.metrics!, b = hi.metrics!, gap = b.days_to_expiry - a.days_to_expiry;
  if (gap > 45) return missing('Maturity bracket exceeds the 45-day coverage limit.');
  const w = gap === 0 ? 0 : (days - a.days_to_expiry) / gap;
  const variance = ((1 - w) * a.atm_iv! ** 2 * a.days_to_expiry + w * b.atm_iv! ** 2 * b.days_to_expiry) / days;
  return { days, atm_iv: Math.sqrt(variance), snapshot_ids: [...new Set([lo.id, hi.id])], reason: '' };
}
