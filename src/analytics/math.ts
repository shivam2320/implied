/**
 * Dependency-free numerical helpers shared by the analytics engines. Kept pure
 * and side-effect free so they are trivially testable and fast in the hot path.
 */

export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

export function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

export function mean(xs: number[]): number {
  return xs.length ? sum(xs) / xs.length : 0;
}

/** Weighted mean of values with matching weights. Returns null if no weight. */
export function weightedMean(values: number[], weights: number[]): number | null {
  const w = sum(weights);
  if (w <= 0) return null;
  let acc = 0;
  for (let i = 0; i < values.length; i++) acc += values[i]! * weights[i]!;
  return acc / w;
}

/** Weighted standard deviation. */
export function weightedStd(values: number[], weights: number[]): number {
  const m = weightedMean(values, weights);
  if (m == null) return 0;
  const w = sum(weights);
  if (w <= 0) return 0;
  let acc = 0;
  for (let i = 0; i < values.length; i++) acc += weights[i]! * (values[i]! - m) ** 2;
  return Math.sqrt(acc / w);
}

/** Shannon entropy of a probability vector, normalized to [0,1]. */
export function normalizedEntropy(probs: number[]): number {
  const total = sum(probs);
  if (total <= 0 || probs.length <= 1) return 0;
  const p = probs.map((x) => x / total).filter((x) => x > 0);
  const h = -sum(p.map((x) => x * Math.log(x)));
  return clamp(h / Math.log(probs.length), 0, 1);
}

/**
 * Weighted percentile from a discrete distribution of (value, weight) nodes.
 * Sorts by value and linearly interpolates the CDF.
 */
export function weightedPercentile(
  nodes: Array<{ value: number; weight: number }>,
  q: number,
): number | null {
  if (nodes.length === 0) return null;
  const sorted = [...nodes].sort((a, b) => a.value - b.value);
  const total = sum(sorted.map((n) => n.weight));
  if (total <= 0) return null;
  const target = clamp(q, 0, 1) * total;
  let cum = 0;
  for (let i = 0; i < sorted.length; i++) {
    const prev = cum;
    cum += sorted[i]!.weight;
    if (cum >= target) {
      if (i === 0) return sorted[0]!.value;
      // interpolate between previous node value and this one
      const span = cum - prev;
      const frac = span > 0 ? (target - prev) / span : 0;
      return sorted[i - 1]!.value + frac * (sorted[i]!.value - sorted[i - 1]!.value);
    }
  }
  return sorted[sorted.length - 1]!.value;
}

/**
 * Ordinary least-squares slope of y over x. Used to estimate momentum (rate of
 * change of probability over time). Returns 0 for degenerate input.
 */
export function linregSlope(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;
  const mx = mean(xs.slice(0, n));
  const my = mean(ys.slice(0, n));
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i]! - mx) * (ys[i]! - my);
    den += (xs[i]! - mx) ** 2;
  }
  return den === 0 ? 0 : num / den;
}

/** Logistic squashing into [-1, 1] for bounded scoring. */
export function tanhScale(x: number, k = 1): number {
  return Math.tanh(k * x);
}

/**
 * Rate of change of a probability series, expressed per hour, robust to tiny or
 * collapsed time spans.
 *
 * A naive OLS slope divides by the time span, so when samples are captured
 * milliseconds apart (e.g. backfilled/replayed data) the slope explodes. We
 * therefore floor the effective span at `minSpanHours`: with adequate spacing we
 * use the OLS slope; with collapsed spacing we fall back to the net change over
 * the floored span. This keeps momentum bounded and comparable across regimes.
 */
export function ratePerHour(
  points: Array<{ t: number; p: number }>,
  minSpanHours = 0.25,
): number {
  if (points.length < 2) return 0;
  const t0 = points[0]!.t;
  const spanHours = (points[points.length - 1]!.t - t0) / 3_600_000;
  if (spanHours >= minSpanHours) {
    return linregSlope(
      points.map((p) => (p.t - t0) / 3_600_000),
      points.map((p) => p.p),
    );
  }
  const change = points[points.length - 1]!.p - points[0]!.p;
  return change / minSpanHours;
}
