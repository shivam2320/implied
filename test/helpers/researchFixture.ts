import type { OptionsDistributionSnapshot, Prisma } from '@prisma/client';
import { optionsFixture } from './optionsFixture.js';
import { fitOptionsDistribution } from '../../src/options/distribution.js';
import type { ResearchInput } from '../../src/intelligence/research.schema.js';
import type { OptionsSource } from '../../src/options/types.js';

export function researchFixture(model = 'research-test', now = Date.now(), source: OptionsSource = 'deribit', lookbackHours = 24) {
  const input: ResearchInput = { source, expires_at: new Date(now + 30 * 86400000).toISOString(),
    settlement_reference: 'test-index:USD', model_version: model, threshold: 100, operator: 'lte',
    reference_cutoff: new Date(now - lookbackHours * 3600000).toISOString(), current_cutoff: new Date(now - 10000).toISOString() };
  const row = (cutoff: string, scale: number, id: string): OptionsDistributionSnapshot => {
    const at = Date.parse(cutoff) - 1000, chain = optionsFixture(at);
    chain.source = source;
    chain.expiresAt = Date.parse(input.expires_at);
    chain.spot *= scale; chain.forward! *= scale;
    chain.quotes.forEach(q => { q.strike *= scale; q.bid *= scale; q.ask *= scale; });
    chain.spotReference = source === 'deribit'
      ? { source, reference: 'btc_usd', field: 'index_price', instrument: null,
        observed_at: null, received_at: new Date(at).toISOString(), timestamp_basis: 'receipt_only' }
      : { source, reference: 'BTC-USD', field: source === 'derive' ? 'I' : source === 'paradex' ? 'underlying_price' : 'spot_price',
        instrument: 'BTC-review-option', observed_at: new Date(at).toISOString(), received_at: new Date(at).toISOString(), timestamp_basis: 'provider_snapshot' };
    const fit = fitOptionsDistribution(chain);
    if (!fit) throw new Error('Research fixture must pass the real fitter');
    fit.model_version = model;
    return { id: source === 'deribit' ? id : `${id}-${source}`, asset: 'BTC', source, expiresAt: new Date(input.expires_at),
      observedAt: new Date(at), recordedAt: new Date(at + 500), settlementReference: fit.settlement_reference,
      modelVersion: model, payload: fit as unknown as Prisma.JsonValue };
  };
  return { input, snapshotAt: row, reference: row(input.reference_cutoff, 1, `${model}-reference`),
    current: row(input.current_cutoff, .95, `${model}-current`) };
}
