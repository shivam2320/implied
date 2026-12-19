import { normalCdf, normalSurvivalStable } from '../../src/analytics/sentimentCore/numeric';
import { componentsOf, historyBlocker, summaryOf } from './distributionHistory';
import type { DistributionRecord } from './intelligence';

export type SavedQuestion = { threshold: number; operator: 'gt' | 'lte' };
export function questionScope(record: DistributionRecord) {
  return JSON.stringify([record.asset, record.source, record.expires_at, record.model_version, record.measure, record.settlement_reference]);
}
export function readSavedQuestions(value: string | null): SavedQuestion[] {
  try {
    const rows: unknown = JSON.parse(value || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.filter((r): r is SavedQuestion => !!r && typeof r === 'object' &&
      typeof r.threshold === 'number' && Number.isFinite(r.threshold) && r.threshold > 0 &&
      (r.operator === 'gt' || r.operator === 'lte')).slice(0, 20);
  } catch { return []; }
}
export function savedProbability(record: DistributionRecord, question: SavedQuestion) {
  if (!record.quality.usable || record.event_type !== 'terminal' || !Number.isFinite(question.threshold) || question.threshold <= 0) return null;
  // Reuse the API's numerical primitives without bundling the server-side fitter.
  const cdf = question.operator === 'gt' ? normalSurvivalStable : normalCdf;
  return componentsOf(record).reduce((total, c) => total + c.weight * cdf((Math.log(question.threshold) - c.mu) / c.sigma), 0);
}
export function probabilityMoves(current: DistributionRecord, earlier: DistributionRecord) {
  if (historyBlocker(current, earlier)) return [];
  const range = summaryOf(earlier);
  // Fixed prices for both observations; sample the reference's central 90% range.
  const step = 10 ** Math.floor(Math.log10((range.p95 - range.p05) / 20));
  const thresholds = [...new Set(Array.from({ length: 21 }, (_, i) =>
    Math.round((range.p05 + (range.p95 - range.p05) * i / 20) / step) * step))].filter((n) => n > 0);
  return thresholds.map((threshold) => {
    const question: SavedQuestion = { threshold, operator: 'gt' };
    const before = savedProbability(earlier, question)!, now = savedProbability(current, question)!;
    return { threshold, before, now, change: now - before };
  }).sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || a.threshold - b.threshold);
}
export function questionHistory(current: DistributionRecord, observations: DistributionRecord[], question: SavedQuestion) {
  return [...new Map([current, ...observations].map((r) => [r.id, r])).values()]
    .filter((r) => r.id === current.id || !historyBlocker(current, r))
    .sort((a, b) => b.observed_at.localeCompare(a.observed_at)).slice(0, 20)
    .map((r) => ({ id: r.id, observed_at: r.observed_at, probability: savedProbability(r, question), flags: r.quality.flags }));
}
