import { createHash } from 'node:crypto';
import { z } from 'zod';

const contracts = z.object({
  inputProvenance: z.object({ constraints: z.array(z.object({
    market_id: z.string().min(1), kind: z.enum(['ABOVE', 'RANGE', 'UP_DOWN']),
    strikes: z.array(z.number().finite().positive()).min(1),
    contract_metadata: z.object({ title: z.string().min(1), ruleText: z.string().min(1), expiresAt: z.string().datetime() }),
  })).min(1) }),
});

/** Contract-set identity, NOT certified settlement equivalence across venues.
 * Prices, weights and observation times are excluded; contract/rule changes
 * must break a historical comparison rather than silently change the question.
 */
export function predictionIdentity(diagnostics: unknown, expiry: Date | null): string | null {
  const parsed = contracts.safeParse(diagnostics);
  if (!parsed.success || !expiry) return null;
  const inputs = parsed.data.inputProvenance.constraints;
  if (inputs.some(c => Date.parse(c.contract_metadata.expiresAt) !== expiry.getTime()) ||
      new Set(inputs.map(c => c.market_id)).size !== inputs.length) return null;
  const canonical = inputs.map(c => ({ ...c, strikes: [...c.strikes].sort((a, b) => a - b) }))
    .sort((a, b) => a.market_id < b.market_id ? -1 : a.market_id > b.market_id ? 1 : 0);
  return `polymarket:contract-set-v1:${createHash('sha256').update(JSON.stringify(canonical)).digest('hex')}`;
}
