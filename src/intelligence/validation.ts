import { z } from 'zod';
import { AppError } from '../lib/errors.js';

export const timestamp = z.string().datetime({ offset: true });
const positive = z.number().finite().positive();
const finite = z.number().finite();
export const component = z.object({ mu: finite, sigma: positive, weight: finite.min(0).max(1) });
export const components = z.array(component).min(1).max(1000).refine(
  (cs) => Math.abs(cs.reduce((sum, c) => sum + c.weight, 0) - 1) < 1e-8 &&
    cs.every((c) => Number.isFinite(Math.exp(c.mu + c.sigma ** 2 / 2))), 'Invalid mixture mass or moments');
export const mixtureParams = z.object({ mu1: finite, mu2: finite, sigma1: positive, sigma2: positive, lambda: finite.min(0).max(1) })
  .refine((p) => [p.mu1 + p.sigma1 ** 2 / 2, p.mu2 + p.sigma2 ** 2 / 2].every((v) => Number.isFinite(Math.exp(v))), 'Invalid mixture moments');
export const optionPayload = z.object({
  source: z.enum(['derive', 'deribit', 'delta-india', 'delta-global', 'paradex']), asset: z.literal('BTC'),
  observed_at: timestamp, expires_at: timestamp, settlement_reference: z.string().min(1), model_version: z.string().min(1),
  measure: z.literal('risk_neutral'), method: z.literal('breeden_litzenberger'),
  spot: positive, forward: positive, discount_factor: positive,
  distribution: z.object({ family: z.literal('positive_lognormal_basis'), components }),
  inputs: z.array(z.object({ instrument: z.string().min(1), strike: positive, type: z.enum(['call', 'put']),
    bid: finite.nonnegative(), ask: finite.nonnegative(), observedAt: finite }).refine((q) => q.ask >= q.bid)).min(7).max(20000),
  quality: z.object({
    oldest_quote_at: timestamp, rejected_quotes: finite.int().nonnegative(),
    quote_count: positive.int(), strike_count: positive.int(), rmse_usd: finite.nonnegative(),
    spread_normalized_rmse: finite.nonnegative(), strike_min: positive, strike_max: positive,
    extrapolated_probability: finite.min(0).max(1), forward_source: z.enum(['exchange', 'put_call_parity']),
  }).passthrough().refine((q) => q.strike_max > q.strike_min),
  assumptions: z.array(z.string()),
});
export const predictionDiagnostics = z.object({
  constraintKinds: z.record(z.string(), z.number().int().nonnegative()).optional(),
  identification: z.object({ status: z.enum(['identified', 'underidentified']) }).passthrough().optional(),
  qualityGate: z.object({ status: z.enum(['passed', 'warning', 'failed']) }).passthrough().optional(),
  inputProvenance: z.object({ constraints: z.array(z.object({
    kind: z.enum(['ABOVE', 'RANGE', 'UP_DOWN', 'DIP', 'TOUCH_UP']),
    market_id: z.string(), quote_observed_at: timestamp.nullable(),
    strikes: z.array(positive),
  }).passthrough()) }).passthrough().optional(),
  estimatorUncertainty: z.unknown().optional(),
}).passthrough();

export function stored<T>(schema: z.ZodType<T, unknown>, value: unknown, id: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored distribution failed validation.', { distribution_id: id });
  return result.data;
}
