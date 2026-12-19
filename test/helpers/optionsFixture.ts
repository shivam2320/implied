import { optionsCallPrice } from '../../src/options/distribution.js';
import type { OptionChain } from '../../src/options/types.js';

export function optionsFixture(observedAt = Date.now() - 10_000): OptionChain {
  const components = [{ mu: Math.log(100) - 0.02, sigma: 0.2, weight: 1 }];
  return {
    source: 'deribit', asset: 'BTC', observedAt, expiresAt: observedAt + 30 * 86_400_000,
    spot: 100, forward: 100, discountFactor: 1, settlementReference: 'test-index:USD',
    quotes: Array.from({ length: 21 }, (_, i) => 60 + i * 4).flatMap((strike) =>
      (['call', 'put'] as const).map((type) => {
        const call = optionsCallPrice(strike, components), premium = type === 'call' ? call : call - 100 + strike;
        return { instrument: `${type}-${strike}`, strike, type, observedAt,
          bid: Math.max(0.0001, premium - 0.04), ask: premium + 0.04 };
      })),
  };
}
