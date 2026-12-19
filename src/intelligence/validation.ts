import { z } from 'zod';
import { timestamp } from '../lib/distributionValidation.js';
export { timestamp, component, components, stored } from '../lib/distributionValidation.js';

const positive = z.number().finite().positive();
const finite = z.number().finite();
export const mixtureParams = z.object({ mu1: finite, mu2: finite, sigma1: positive, sigma2: positive, lambda: finite.min(0).max(1) })
  .refine((p) => [p.mu1 + p.sigma1 ** 2 / 2, p.mu2 + p.sigma2 ** 2 / 2].every((v) => Number.isFinite(Math.exp(v))), 'Invalid mixture moments');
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
