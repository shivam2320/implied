export const EXACT_SHIFT_WINDOWS_HOURS = [1, 4, 24, 168] as const;
export type ExactShiftWindowHours = typeof EXACT_SHIFT_WINDOWS_HOURS[number];

export interface MedianObservation {
  median: number;
  observedAt: Date;
}

const windowLabel = (hours: ExactShiftWindowHours) => hours === 168 ? '7d' : `${hours}h`;

/**
 * Descriptive change in one fitted exact-settlement median. A baseline is
 * accepted only when it is close enough to the requested lookback target;
 * sparse history is reported as unavailable rather than silently widening the
 * window.
 */
export function computeExactShiftWindow(current: MedianObservation, baseline: MedianObservation | null, lookbackHours: ExactShiftWindowHours) {
  const targetMs = current.observedAt.getTime() - lookbackHours * 3_600_000;
  const maxLagMs = Math.max(5 * 60_000, lookbackHours * 3_600_000 * 0.1);
  const lagMs = baseline ? targetMs - baseline.observedAt.getTime() : null;
  if (!baseline || baseline.median <= 0 || lagMs == null || lagMs < 0 || lagMs > maxLagMs) {
    return {
      window: windowLabel(lookbackHours), status: 'unavailable' as const,
      target_at: new Date(targetMs).toISOString(), baseline_at: baseline?.observedAt.toISOString() ?? null,
      baseline_lag_seconds: lagMs == null ? null : lagMs / 1000,
      median_now: current.median, median_then: baseline?.median ?? null,
      change_usd: null, change_pct: null, rate_pct_per_day: null,
      reason_code: baseline ? 'baseline_outside_tolerance' : 'insufficient_history',
    };
  }
  const changeUsd = current.median - baseline.median;
  const changePct = (changeUsd / baseline.median) * 100;
  const elapsedDays = (current.observedAt.getTime() - baseline.observedAt.getTime()) / 86_400_000;
  return {
    window: windowLabel(lookbackHours), status: 'available' as const,
    target_at: new Date(targetMs).toISOString(), baseline_at: baseline.observedAt.toISOString(),
    baseline_lag_seconds: lagMs / 1000,
    median_now: current.median, median_then: baseline.median,
    change_usd: changeUsd, change_pct: changePct,
    rate_pct_per_day: elapsedDays > 0 ? changePct / elapsedDays : null,
    reason_code: null,
  };
}
