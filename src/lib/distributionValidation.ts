import { z } from 'zod';
import { AppError } from './errors.js';

export const timestamp = z.string().datetime({ offset: true });
const finite = z.number().finite();
export const component = z.object({ mu: finite, sigma: finite.positive(), weight: finite.min(0).max(1) });
export const components = z.array(component).min(1).max(1000).refine(
  (cs) => Math.abs(cs.reduce((sum, c) => sum + c.weight, 0) - 1) < 1e-8 &&
    cs.every((c) => Number.isFinite(Math.exp(c.mu + c.sigma ** 2 / 2))), 'Invalid mixture mass or moments');

export function stored<T>(schema: z.ZodType<T, unknown>, value: unknown, id: string): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored distribution failed validation.', { distribution_id: id });
  return result.data;
}
