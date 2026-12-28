'use client';
import { downloadFile } from '@/lib/pilot';
import { utc } from '@/lib/intelligence';

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const text = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value) : '—';

export default function MarketInputs({ inputs, prediction = false }: { inputs: unknown; prediction?: boolean }) {
  const list = prediction ? object(inputs).constraints : inputs;
  const rows = Array.isArray(list) ? list.map(object) : [];
  return <div>
    <p className="field-note">{prediction ? 'YES-token bid/ask probabilities and the resolution rules used in this fit.' : 'Option bid/ask premiums in USD and observation times used in this fit.'} These are recorded inputs, not live executable quotes.</p>
    {!rows.length ? <p>No input-level evidence was stored for this reading.</p> : <>
      <div className="data-table"><table><thead><tr><th>Contract</th><th>Price level · USD</th><th>{prediction ? 'YES bid' : 'Bid · USD'}</th><th>{prediction ? 'YES ask' : 'Ask · USD'}</th><th>Observed · UTC</th></tr></thead>
        <tbody>{rows.map((row, i) => {
          const metadata = object(row.contract_metadata);
          const quote = (value: unknown) => typeof value === 'number' ? prediction ? `${(value * 100).toFixed(2)}%` : value.toLocaleString('en-US', { maximumFractionDigits: 4 }) : '—';
          const observed = prediction ? row.quote_observed_at : row.observedAt;
          const observedMs = typeof observed === 'number' ? observed : typeof observed === 'string' ? Date.parse(observed) : NaN;
          return <tr key={i}><th scope="row">{prediction ? <details><summary>{text(metadata.title ?? row.market_id)}</summary><p className="field-note">{text(metadata.ruleText)}</p><small>{text(row.market_id)}</small></details> : text(row.instrument)}</th>
            <td>{Array.isArray(row.strikes) ? row.strikes.map(text).join(' – ') : text(row.strike)}</td>
            <td>{quote(prediction ? row.best_bid : row.bid)}</td><td>{quote(prediction ? row.best_ask : row.ask)}</td>
            <td>{Number.isFinite(observedMs) ? utc(new Date(observedMs).toISOString()) : '—'}</td></tr>;
        })}</tbody></table></div>
      <button className="text-button" onClick={() => downloadFile('implied-market-inputs.json', JSON.stringify(inputs, null, 2), 'application/json')}>Export displayed inputs</button>
    </>}
  </div>;
}
