import type { OptionChain } from './types.js';

export interface AdapterOmission {
  expiresAt: number;
  settlementReference: string;
  status: 'rejected' | 'unavailable';
  reason: 'settlement_window' | 'no_usable_quotes' | 'expiry_feed_unavailable';
  diagnostics: { stage: 'adapter'; instruments: number };
}

/** Only validated contract identities can establish an omitted expiry. */
export class AdapterDiagnostics {
  private candidates = new Map<string, AdapterOmission>();

  constructor(private readonly output: AdapterOmission[]) {}

  add(expiresAt: number, settlementReference: string, reason: AdapterOmission['reason'] = 'no_usable_quotes') {
    if (!Number.isFinite(new Date(expiresAt).getTime()) || expiresAt <= Date.now()) return;
    const key = `${expiresAt}:${settlementReference}`;
    const previous = this.candidates.get(key);
    this.candidates.set(key, { expiresAt, settlementReference,
      status: reason === 'expiry_feed_unavailable' ? 'unavailable' : 'rejected', reason,
      diagnostics: { stage: 'adapter', instruments: (previous?.diagnostics.instruments ?? 0) + 1 } });
  }

  finish(chains: OptionChain[]) {
    const returned = new Set(chains.map((chain) => `${chain.expiresAt}:${chain.settlementReference}`));
    for (const [key, attempt] of this.candidates) if (!returned.has(key)) this.output.push(attempt);
  }
}
