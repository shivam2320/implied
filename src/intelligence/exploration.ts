import type { ResearchInput, ResearchReading } from './research.schema.js';
import type { ExplorationInput } from './exploration.schema.js';
import { compare } from './distributions.js';
import { AppError } from '../lib/errors.js';

const DAY = 86400000;
export function explorationRequest(input: ExplorationInput): ResearchInput {
  return { source: input.source, expires_at: input.expires_at, settlement_reference: input.settlement_reference,
    model_version: input.model_version, threshold: input.threshold, operator: input.operator,
    current_cutoff: input.as_of, reference_cutoff: new Date(Date.parse(input.as_of) - DAY).toISOString() };
}
export function checkAsOf(asOf: string, now = Date.now()) {
  if (Date.parse(asOf) > now) throw new AppError(400, 'INVALID_TIME_RANGE', 'The reporting cutoff cannot be in the future.');
}
export function historyCutoffs(from: string, asOf: string, minutes: number) {
  checkAsOf(asOf);
  const start = Date.parse(from), end = Date.parse(asOf), step = minutes * 60000;
  if (start >= end || end - start > 90 * DAY || Math.ceil((end - start) / step) + 1 > 241)
    throw new AppError(400, 'INVALID_TIME_RANGE', 'Choose a positive window up to 90 days and at most 241 reporting points.');
  const times: string[] = [];
  for (let at = start; at < end; at += step) times.push(new Date(at).toISOString());
  times.push(asOf);
  return times;
}
/** A midrank empirical percentile, not the min/max statistic commonly called IV rank. */
export function empiricalRank(current: number | null, values: Array<number | null>, minimum = 20) {
  const sample = values.filter((value): value is number => value != null && Number.isFinite(value));
  if (current == null || !Number.isFinite(current)) return { current: null, percentile: null, samples: sample.length, reason: 'Current metric unavailable.' };
  if (sample.length < minimum) return { current, percentile: null, samples: sample.length, reason: `At least ${minimum} eligible daily observations required.` };
  const less = sample.filter(value => value < current).length, equal = sample.filter(value => value === current).length;
  return { current, percentile: 100 * (less + .5 * equal) / sample.length, samples: sample.length, reason: null };
}
export function compatibleReadings(anchor: ResearchReading, candidate: ResearchReading, threshold: number, operator: 'lte' | 'gt') {
  if (anchor.status !== 'eligible' || candidate.status !== 'eligible' || !anchor.evidence || !candidate.evidence)
    return { reasons: ['quality_unavailable', ...anchor.reasons.map(reason => `anchor:${reason}`), ...candidate.reasons], difference_pp: null };
  const a = anchor.evidence, b = candidate.evidence;
  if (a.model_version !== b.model_version) return { reasons: ['model_mismatch'], difference_pp: null };
  if (a.measure !== b.measure) return { reasons: ['probability_measure_mismatch'], difference_pp: null };
  try {
    const result = compare(a, b, threshold, operator);
    return { reasons: [], difference_pp: -result.probability_difference * 100 };
  } catch (error) {
    if (!(error instanceof AppError) || error.statusCode !== 422) throw error;
    const details = error.details as { reasons?: string[] } | undefined;
    return { reasons: details?.reasons ?? ['incompatible_contracts'], difference_pp: null };
  }
}
/** A fresh pre-event snapshot is still not post-event evidence. */
export function postEventReading(reading: ResearchReading, eventAt: string): ResearchReading {
  if (reading.snapshot && Date.parse(reading.snapshot.observed_at) < Date.parse(eventAt)) return {
    ...reading, status: 'unavailable', probability: null, context: null,
    reasons: [...reading.reasons, 'no_post_event_observation'],
  };
  return reading;
}
