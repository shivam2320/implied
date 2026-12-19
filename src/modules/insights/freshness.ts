/** Three missed one-minute cycles make a measurement unsuitable for live use. */
export const MAX_LIVE_MEASUREMENT_AGE_MS = 180_000;

export function isFreshObservation(observedAt: Date | string | null | undefined, nowMs: number): boolean {
  if (!observedAt) return false;
  const time = observedAt instanceof Date ? observedAt.getTime() : Date.parse(observedAt);
  return Number.isFinite(time) && time <= nowMs && nowMs - time <= MAX_LIVE_MEASUREMENT_AGE_MS;
}

export function hasFreshDistributionSpot(row: { spot: number; fitDiagnostics: unknown }, nowMs: number): boolean {
  const diagnostics = row.fitDiagnostics as { spotProvenance?: { observed_at?: string; price?: number } } | null;
  const reference = diagnostics?.spotProvenance;
  return Number.isFinite(row.spot) && row.spot > 0 && reference?.price === row.spot &&
    isFreshObservation(reference.observed_at, nowMs);
}
