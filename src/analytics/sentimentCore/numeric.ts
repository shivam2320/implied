/**
 * Dependency-free numerical primitives for the sentiment core: the normal CDF,
 * a bounded Levenberg–Marquardt least-squares solver (our scipy-`trf` stand-in),
 * bisection root-finding, pool-adjacent-violators isotonic regression, and EWMA /
 * trailing-std helpers. All pure and deterministic.
 */

const SQRT2 = Math.SQRT2;

/** Error function (Abramowitz & Stegun 7.1.26, max abs error ~1.5e-7). */
export function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

/** Standard normal CDF Φ(x). */
export function normalCdf(x: number): number {
  // Keep this expression identical to @sozu/implied-core. The fitted curve and
  // modelP residual must share Sozu's validated numerical accuracy floor.
  return 0.5 * (1 + erf(x / SQRT2));
}

/** Standard normal survival Φ(−x), evaluated without upper-tail cancellation. */
export function normalSurvival(x: number): number {
  return normalCdf(-x);
}

/** Stable tail for the versioned probability API; legacy fitter numerics stay unchanged. */
export function normalSurvivalStable(x: number): number {
  // Evaluate the erfc polynomial directly; 1-erf loses small tail probabilities.
  const ax = Math.abs(x) / SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const tail = 0.5 * ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return x >= 0 ? tail : 1 - tail;
}

/** Log-odds. Caller should clamp p away from {0,1} first. */
export function logit(p: number): number {
  return Math.log(p / (1 - p));
}

/** Logistic sigmoid (inverse of logit). */
export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

/** Clamp helper (local copy to keep this module self-contained). */
export function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

// ─── Linear solve (small dense, Gaussian elimination w/ partial pivoting) ────────

export function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  // Augmented copy.
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    // Partial pivot.
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    }
    if (Math.abs(M[pivot]![col]!) < 1e-14) return null; // singular
    [M[col], M[pivot]] = [M[pivot]!, M[col]!];
    const pivVal = M[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r]![col]! / pivVal;
      if (factor === 0) continue;
      for (let c = col; c <= n; c++) M[r]![c]! -= factor * M[col]![c]!;
    }
  }
  return M.map((row, i) => row[n]! / M[i]![i]!);
}

// ─── Bounded Levenberg–Marquardt least squares ───────────────────────────────────

export interface LmResult {
  x: number[];
  cost: number; // Σ residual²
  iterations: number;
  success: boolean;
}

export interface LmOptions {
  maxIterations: number;
  ftol: number;
  xtol: number;
  jacobianStep: number;
  initialLambda: number;
  lambdaUp: number;
  lambdaDown: number;
}

function sumSq(v: number[]): number {
  let s = 0;
  for (const x of v) s += x * x;
  return s;
}

function project(x: number[], lower: number[], upper: number[]): number[] {
  return x.map((v, i) => clamp(v, lower[i]!, upper[i]!));
}

/** Forward/backward finite-difference Jacobian, bounds-aware. */
function jacobian(
  resid: (x: number[]) => number[],
  x: number[],
  r0: number[],
  lower: number[],
  upper: number[],
  step: number,
): number[][] {
  const m = r0.length;
  const n = x.length;
  const J: number[][] = Array.from({ length: m }, () => new Array<number>(n).fill(0));
  for (let j = 0; j < n; j++) {
    let h = step * (1 + Math.abs(x[j]!));
    const xj = x[j]!;
    let dir = 1;
    if (xj + h > upper[j]!) dir = -1; // step inward near the upper bound
    h *= dir;
    const xp = [...x];
    xp[j] = clamp(xj + h, lower[j]!, upper[j]!);
    const actualH = xp[j]! - xj;
    if (actualH === 0) continue;
    const rp = resid(xp);
    for (let i = 0; i < m; i++) J[i]![j] = (rp[i]! - r0[i]!) / actualH;
  }
  return J;
}

/**
 * Levenberg–Marquardt with box constraints (projection). Deterministic: no random
 * restarts, fixed damping schedule. Adequate for the smooth, warm-started 5-param
 * mixture problem — a lightweight stand-in for scipy's trust-region solver.
 */
export function levenbergMarquardt(
  resid: (x: number[]) => number[],
  x0: number[],
  lower: number[],
  upper: number[],
  opts: LmOptions,
): LmResult {
  const n = x0.length;
  let x = project([...x0], lower, upper);
  let r = resid(x);
  let cost = sumSq(r);
  let lambda = opts.initialLambda;
  let iterations = 0;
  let success = false;

  for (; iterations < opts.maxIterations; iterations++) {
    const J = jacobian(resid, x, r, lower, upper, opts.jacobianStep);
    const m = r.length;
    // JtJ (n×n), Jtr (n).
    const JtJ: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    const Jtr = new Array<number>(n).fill(0);
    for (let a = 0; a < n; a++) {
      for (let b = 0; b < n; b++) {
        let s = 0;
        for (let i = 0; i < m; i++) s += J[i]![a]! * J[i]![b]!;
        JtJ[a]![b] = s;
      }
      let g = 0;
      for (let i = 0; i < m; i++) g += J[i]![a]! * r[i]!;
      Jtr[a] = g;
    }

    let stepAccepted = false;
    for (let tries = 0; tries < 30; tries++) {
      // Marquardt damping: scale by the diagonal of JtJ.
      const A = JtJ.map((row, a) => row.map((v, b) => (a === b ? v + lambda * (v || 1) : v)));
      const delta = solveLinear(A, Jtr.map((g) => -g));
      if (!delta) {
        lambda *= opts.lambdaUp;
        continue;
      }
      const xNew = project(
        x.map((v, i) => v + delta[i]!),
        lower,
        upper,
      );
      const rNew = resid(xNew);
      const costNew = sumSq(rNew);
      if (costNew < cost) {
        const deltaNorm = Math.sqrt(sumSq(xNew.map((v, i) => v - x[i]!)));
        const relCostDrop = (cost - costNew) / Math.max(cost, 1e-30);
        x = xNew;
        r = rNew;
        cost = costNew;
        lambda = Math.max(lambda / opts.lambdaDown, 1e-12);
        stepAccepted = true;
        if (relCostDrop < opts.ftol || deltaNorm < opts.xtol) success = true;
        break;
      }
      lambda *= opts.lambdaUp;
      if (lambda > 1e12) break;
    }
    if (!stepAccepted || success) {
      success = success || stepAccepted;
      break;
    }
  }

  return { x, cost, iterations, success };
}

// ─── Bisection ───────────────────────────────────────────────────────────────────

/** Find x in [lo,hi] with f(x)=target. Assumes f monotone increasing on [lo,hi]. */
export function bisect(
  f: (x: number) => number,
  lo: number,
  hi: number,
  target: number,
  tol = 1e-8,
  maxIter = 200,
): number {
  let a = lo;
  let b = hi;
  for (let i = 0; i < maxIter; i++) {
    const mid = 0.5 * (a + b);
    const v = f(mid);
    if (Math.abs(v - target) < tol || (b - a) < tol) return mid;
    if (v < target) a = mid;
    else b = mid;
  }
  return 0.5 * (a + b);
}

// ─── Isotonic regression (pool-adjacent-violators) ───────────────────────────────

/**
 * Weighted isotonic regression. `ys` must already be ordered by ascending x.
 * Returns fitted values (monotone non-decreasing when `increasing`, else
 * non-increasing) at each input position.
 */
export function isotonic(ys: number[], ws: number[], increasing = true): number[] {
  const n = ys.length;
  if (n === 0) return [];
  const sign = increasing ? 1 : -1;
  // Blocks of (weightedSum, weight, size); value = weightedSum/weight.
  const val: number[] = [];
  const wt: number[] = [];
  const cnt: number[] = [];
  for (let i = 0; i < n; i++) {
    let v = sign * ys[i]!;
    let w = ws[i]!;
    let c = 1;
    // Merge while the previous block violates monotonicity.
    while (val.length > 0 && val[val.length - 1]! > v) {
      const pv = val.pop()!;
      const pw = wt.pop()!;
      const pc = cnt.pop()!;
      const totalW = pw + w;
      v = (pv * pw + v * w) / totalW;
      w = totalW;
      c += pc;
    }
    val.push(v);
    wt.push(w);
    cnt.push(c);
  }
  // Expand blocks back to per-position values.
  const out: number[] = [];
  for (let b = 0; b < val.length; b++) {
    for (let k = 0; k < cnt[b]!; k++) out.push(sign * val[b]!);
  }
  return out;
}

// ─── EWMA / trailing std ─────────────────────────────────────────────────────────

/** EWMA update with a time-based decay: alpha = 1 − 2^(−dt/halflife). */
export function ewmaUpdate(prev: number | null, x: number, dtMinutes: number, halflifeMinutes: number): number {
  if (prev == null) return x;
  const alpha = 1 - Math.pow(2, -Math.max(0, dtMinutes) / halflifeMinutes);
  return alpha * x + (1 - alpha) * prev;
}

export function stddev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length;
  return Math.sqrt(v);
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

/**
 * Percentile rank of `value` within `sample`, in [0,1] — the fraction of the
 * sample at or below `value` (midpoint convention for ties). Empty sample → 0.5.
 */
export function percentileRank(value: number, sample: number[]): number {
  const n = sample.length;
  if (n === 0) return 0.5;
  let below = 0;
  let equal = 0;
  for (const x of sample) {
    if (x < value) below++;
    else if (x === value) equal++;
  }
  return (below + 0.5 * equal) / n;
}
