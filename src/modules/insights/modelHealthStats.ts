export type GateStatus = 'insufficient_sample' | 'pass' | 'warning' | 'fail';

export interface StatisticalGate {
  status: GateStatus;
  reason_code: string;
  n: number;
  estimate: number | null;
  target: number | null;
  effect: number | null;
  practical_tolerance: number;
  p_value: number | null;
  confidence_level: number;
  confidence_interval: { low: number; high: number } | null;
  test: string;
}

export const MODEL_HEALTH_GATE_POLICY = Object.freeze({
  confidenceLevel: 0.99,
  alpha: 0.01,
  pit: { minN: 50, bins: 10, practicalTolerance: 0.03 },
  coverage50: { minN: 30, practicalTolerance: 0.10 },
  coverage90: { minN: 50, practicalTolerance: 0.05 },
  median: { minN: 30, practicalTolerance: 0.10 },
  tailSymmetry: { minTailEvents: 20, practicalTolerance: 0.05 },
  directionalInterpretation: { minN: 30, practicalTolerance: 0.05 },
  levels: { minN: 30, practicalTolerance: 0.05 },
});

const Z_99 = 2.5758293035489004;
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const roundStat = (x: number) => Math.round(x * 1_000_000) / 1_000_000;

/** Keep the first frozen declaration for each independent settlement identity. */
export function earliestIndependentByKey<T extends { firedAt: Date }>(rows: T[], keyOf: (row: T) => string): T[] {
  const selected = new Map<string, T>();
  for (const row of [...rows].sort((a, b) => a.firedAt.getTime() - b.firedAt.getTime())) {
    const key = keyOf(row);
    if (!selected.has(key)) selected.set(key, row);
  }
  return [...selected.values()];
}

export function wilsonInterval(successes: number, n: number, z = Z_99): { low: number; high: number } | null {
  if (n <= 0) return null;
  const phat = successes / n;
  const z2 = z * z;
  const denominator = 1 + z2 / n;
  const center = (phat + z2 / (2 * n)) / denominator;
  const half = z * Math.sqrt((phat * (1 - phat) + z2 / (4 * n)) / n) / denominator;
  return { low: roundStat(clamp01(center - half)), high: roundStat(clamp01(center + half)) };
}

function logGamma(z: number): number {
  const coefficients = [
    676.5203681218851, -1259.1392167224028, 771.3234287776531,
    -176.6150291621406, 12.507343278686905, -0.13857109526572012,
    9.984369578019571e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - logGamma(1 - z);
  let x = 0.9999999999998099;
  const shifted = z - 1;
  for (let i = 0; i < coefficients.length; i++) x += coefficients[i]! / (shifted + i + 1);
  const t = shifted + coefficients.length - 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (shifted + 0.5) * Math.log(t) - t + Math.log(x);
}

function regularizedGammaQ(a: number, x: number): number {
  if (x < 0 || a <= 0) return Number.NaN;
  if (x === 0) return 1;
  const eps = 1e-14;
  if (x < a + 1) {
    let sum = 1 / a;
    let term = sum;
    let ap = a;
    for (let i = 1; i <= 200; i++) {
      ap += 1;
      term *= x / ap;
      sum += term;
      if (Math.abs(term) < Math.abs(sum) * eps) break;
    }
    const p = sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    return clamp01(1 - p);
  }
  let b = x + 1 - a;
  let c = 1 / 1e-300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i <= 200; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < eps) break;
  }
  return clamp01(Math.exp(-x + a * Math.log(x) - logGamma(a)) * h);
}

function binomialPmf(k: number, n: number, probability: number): number {
  if (k < 0 || k > n) return 0;
  if (probability === 0) return k === 0 ? 1 : 0;
  if (probability === 1) return k === n ? 1 : 0;
  const logCombination = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1);
  return Math.exp(logCombination + k * Math.log(probability) + (n - k) * Math.log1p(-probability));
}

/** Standard probability-ordering two-sided exact binomial p-value. */
export function exactBinomialPValue(successes: number, n: number, probability: number): number | null {
  if (n <= 0 || successes < 0 || successes > n || probability < 0 || probability > 1) return null;
  const observed = binomialPmf(successes, n, probability);
  let pValue = 0;
  for (let k = 0; k <= n; k++) {
    const pmf = binomialPmf(k, n, probability);
    if (pmf <= observed * (1 + 1e-12)) pValue += pmf;
  }
  return roundStat(clamp01(pValue));
}

function gateStatus(n: number, minN: number, effect: number, tolerance: number, pValue: number): Pick<StatisticalGate, 'status' | 'reason_code'> {
  if (n < minN) return { status: 'insufficient_sample', reason_code: 'minimum_independent_outcomes_not_met' };
  if (effect < tolerance) return { status: 'pass', reason_code: 'within_practical_tolerance' };
  if (pValue <= MODEL_HEALTH_GATE_POLICY.alpha) return { status: 'fail', reason_code: 'material_and_statistically_resolved_miscalibration' };
  return { status: 'warning', reason_code: 'material_estimate_not_statistically_resolved' };
}

export function proportionGate(successes: number, n: number, target: number, minN: number, tolerance: number, test = 'exact_binomial_two_sided'): StatisticalGate {
  const estimate = n > 0 ? successes / n : null;
  const effect = estimate == null ? null : Math.abs(estimate - target);
  const pValue = exactBinomialPValue(successes, n, target);
  const status = estimate == null || effect == null || pValue == null
    ? { status: 'insufficient_sample' as const, reason_code: 'no_evaluated_outcomes' }
    : gateStatus(n, minN, effect, tolerance, pValue);
  return {
    ...status, n, estimate: estimate == null ? null : roundStat(estimate), target,
    effect: effect == null ? null : roundStat(effect), practical_tolerance: tolerance,
    p_value: pValue, confidence_level: MODEL_HEALTH_GATE_POLICY.confidenceLevel,
    confidence_interval: wilsonInterval(successes, n), test,
  };
}

export function pitUniformityGate(histogramCounts: number[]): StatisticalGate {
  const n = histogramCounts.reduce((sum, count) => sum + count, 0);
  const bins = histogramCounts.length;
  const expected = bins > 0 ? n / bins : 0;
  const chiSquare = expected > 0 ? histogramCounts.reduce((sum, count) => sum + ((count - expected) ** 2) / expected, 0) : 0;
  const pValue = n > 0 && bins > 1 ? regularizedGammaQ((bins - 1) / 2, chiSquare / 2) : null;
  const calibrationError = n > 0 && bins > 0
    ? histogramCounts.reduce((sum, count) => sum + Math.abs(count / n - 1 / bins), 0) / bins
    : null;
  const effect = calibrationError;
  const status = effect == null || pValue == null
    ? { status: 'insufficient_sample' as const, reason_code: 'no_evaluated_outcomes' }
    : gateStatus(n, MODEL_HEALTH_GATE_POLICY.pit.minN, effect, MODEL_HEALTH_GATE_POLICY.pit.practicalTolerance, pValue);
  return {
    ...status, n, estimate: effect == null ? null : roundStat(effect), target: 0,
    effect: effect == null ? null : roundStat(effect), practical_tolerance: MODEL_HEALTH_GATE_POLICY.pit.practicalTolerance,
    p_value: pValue == null ? null : roundStat(pValue), confidence_level: MODEL_HEALTH_GATE_POLICY.confidenceLevel,
    confidence_interval: null, test: 'pearson_chi_square_uniform_10_bin',
  };
}

export function tailSymmetryGate(left: number, right: number, totalOutcomes: number): StatisticalGate {
  const tailEvents = left + right;
  const conditional = proportionGate(left, tailEvents, 0.5, MODEL_HEALTH_GATE_POLICY.tailSymmetry.minTailEvents, 0.25, 'exact_binomial_tail_side_conditional');
  const effect = totalOutcomes > 0 ? Math.abs(left - right) / totalOutcomes : null;
  const enough = tailEvents >= MODEL_HEALTH_GATE_POLICY.tailSymmetry.minTailEvents;
  const status = !enough || effect == null || conditional.p_value == null
    ? { status: 'insufficient_sample' as const, reason_code: 'minimum_tail_events_not_met' }
    : gateStatus(tailEvents, MODEL_HEALTH_GATE_POLICY.tailSymmetry.minTailEvents, effect, MODEL_HEALTH_GATE_POLICY.tailSymmetry.practicalTolerance, conditional.p_value);
  return {
    ...status, n: tailEvents, estimate: effect == null ? null : roundStat(effect), target: 0,
    effect: effect == null ? null : roundStat(effect), practical_tolerance: MODEL_HEALTH_GATE_POLICY.tailSymmetry.practicalTolerance,
    p_value: conditional.p_value, confidence_level: MODEL_HEALTH_GATE_POLICY.confidenceLevel,
    confidence_interval: conditional.confidence_interval, test: 'exact_binomial_left_vs_right_conditional_on_tail_event',
  };
}

/** Exact probability-ordering test for heterogeneous declared probabilities. */
export function poissonBinomialPValue(successes: number, probabilities: number[]): number | null {
  const n = probabilities.length;
  if (!n || successes < 0 || successes > n || probabilities.some((p) => p < 0 || p > 1)) return null;
  let distribution = new Array(n + 1).fill(0) as number[];
  distribution[0] = 1;
  for (let i = 0; i < n; i++) {
    const p = probabilities[i]!;
    for (let k = i + 1; k >= 0; k--) distribution[k] = (distribution[k] ?? 0) * (1 - p) + (k > 0 ? (distribution[k - 1] ?? 0) * p : 0);
  }
  const observed = distribution[successes]!;
  return roundStat(clamp01(distribution.reduce((sum, probability) => sum + (probability <= observed * (1 + 1e-12) ? probability : 0), 0)));
}

export function heterogeneousCalibrationGate(outcomes: boolean[], declaredProbabilities: number[]): StatisticalGate {
  const n = outcomes.length;
  const successes = outcomes.filter(Boolean).length;
  const estimate = n ? successes / n : null;
  const target = n ? declaredProbabilities.reduce((sum, p) => sum + p, 0) / n : null;
  const effect = estimate == null || target == null ? null : Math.abs(estimate - target);
  const pValue = poissonBinomialPValue(successes, declaredProbabilities);
  const status = effect == null || pValue == null
    ? { status: 'insufficient_sample' as const, reason_code: 'no_evaluated_outcomes' }
    : gateStatus(n, MODEL_HEALTH_GATE_POLICY.levels.minN, effect, MODEL_HEALTH_GATE_POLICY.levels.practicalTolerance, pValue);
  return {
    ...status, n, estimate: estimate == null ? null : roundStat(estimate), target: target == null ? null : roundStat(target),
    effect: effect == null ? null : roundStat(effect), practical_tolerance: MODEL_HEALTH_GATE_POLICY.levels.practicalTolerance,
    p_value: pValue, confidence_level: MODEL_HEALTH_GATE_POLICY.confidenceLevel,
    confidence_interval: wilsonInterval(successes, n), test: 'exact_poisson_binomial_declared_probabilities',
  };
}

export function aggregateGateStatus(gates: StatisticalGate[]): 'insufficient_sample' | 'partial' | 'pass' | 'warning' | 'fail' {
  if (gates.some((gate) => gate.status === 'fail')) return 'fail';
  if (gates.some((gate) => gate.status === 'warning')) return 'warning';
  const ready = gates.filter((gate) => gate.status === 'pass').length;
  if (!ready) return 'insufficient_sample';
  return ready === gates.length ? 'pass' : 'partial';
}
