'use client';

import { useState } from 'react';
import s from './landing.module.css';

// Synthetic lognormal distributions in USD thousands, not fitted market data.
const snapshots = [
  { label: '03 Nov', median: 98, sigma: .22, color: '#92989a' },
  { label: '04 Nov', median: 99, sigma: .17, color: '#16cdb6' },
];
function cdf(price: number, median: number, sigma: number) {
  const z = Math.log(price / median) / sigma / Math.SQRT2;
  const t = 1 / (1 + .3275911 * Math.abs(z));
  const erf = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-z * z);
  return .5 * (1 + Math.sign(z) * erf);
}
const x = (price: number) => 42 + (price - 40) * 5.1;
const y = (price: number, median: number, sigma: number) => 240 - 8000 * Math.exp(-.5 * (Math.log(price / median) / sigma) ** 2) / (price * sigma * Math.sqrt(2 * Math.PI));
const curve = (median: number, sigma: number, end = 160) => Array.from({ length: Math.round((end - 40) * 2) + 1 }, (_, i) => {
  const price = 40 + i / 2;
  return `${i ? 'L' : 'M'}${x(price).toFixed(2)},${y(price, median, sigma).toFixed(2)}`;
}).join(' ');
const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
const range = (median: number, sigma: number) => [median * Math.exp(-1.281551566 * sigma), median * Math.exp(1.281551566 * sigma)];

export default function RepricingModel() {
  const [threshold, setThreshold] = useState(75);
  const probabilities = snapshots.map(model => cdf(threshold, model.median, model.sigma));
  const delta = (probabilities[1] - probabilities[0]) * 100;
  return (
    <div className={s.modelWorkbench}>
      <div className={s.modelToolbar}><span>BTC / 31 DEC 2026 EXPIRY</span><span>03 → 04 NOV · SYNTHETIC MODEL</span></div>
      <div className={s.modelLayout}>
        <div className={s.modelPlot}>
          <div className={s.modelLegend}><span><i />03 Nov</span><span><i />04 Nov</span><span>Terminal-price density</span></div>
          <svg viewBox="0 0 690 405" role="img" aria-label={`Two example BTC terminal-price distributions. Shaded area shows probability below $${threshold},000. Previous ${pct(probabilities[0])}, current ${pct(probabilities[1])}. Bars show the middle 80% of outcomes; dots mark the median. Previous range $73.9k to $129.9k, current range $79.6k to $123.1k.`}>
            {[60, 80, 100, 120, 140, 160].map(price => <g key={price}><line x1={x(price)} x2={x(price)} y1="32" y2="240" stroke="#242a2b" /><text x={x(price)} y="262" textAnchor="middle" fill="#a1aaa7" fontSize="12">${price}k</text></g>)}
            <line x1="42" x2="654" y1="240" y2="240" stroke="#49524f" />
            {snapshots.map((model, i) => <g key={model.label}>
              <path d={`${curve(model.median, model.sigma, threshold)} L${x(threshold)},240 L42,240 Z`} fill={model.color} opacity={i ? '.22' : '.1'} />
              <path d={curve(model.median, model.sigma)} fill="none" stroke={model.color} strokeWidth={i ? '2.5' : '1.5'} strokeDasharray={i ? undefined : '5 5'} />
            </g>)}
            <line x1={x(threshold)} x2={x(threshold)} y1="32" y2="240" stroke="#ff4b22" strokeDasharray="3 5" />
            <text x={x(threshold) + 8} y="26" fill="#ff4b22" fontSize="12">${threshold}k price threshold</text>
            <text x="42" y="297" fill="#b6bebb" fontSize="12">MIDDLE 80% OF MODELLED OUTCOMES</text>
            {snapshots.map((model, i) => {
              const bounds = range(model.median, model.sigma);
              const rowY = 331 + i * 30;
              return <g key={`range-${model.label}`}>
                <text x="42" y={rowY + 4} fill={model.color} fontSize="12">{model.label}</text>
                <line x1={x(bounds[0])} x2={x(bounds[1])} y1={rowY} y2={rowY} stroke={model.color} strokeWidth="3" />
                <circle cx={x(model.median)} cy={rowY} r="4" fill={model.color} />
              </g>;
            })}
            <text x="42" y="395" fill="#a1aaa7" fontSize="12">Dot = median · Shorter bar = more concentrated outcomes</text>
          </svg>
          <div className={s.thresholdControl}><span>BTC below at expiry</span><div role="group" aria-label="BTC price threshold">{[75, 90, 100].map(value => <button key={value} type="button" aria-pressed={threshold === value} onClick={() => setThreshold(value)}>${value}k</button>)}</div></div>
        </div>
        <div className={s.modelReadout} aria-live="polite" aria-atomic="true">
          <span className={s.readoutLabel}>Probability BTC finishes below ${threshold}k</span>
          <div className={s.probabilityPair}><span>{pct(probabilities[0])}</span><span aria-hidden="true">→</span><strong>{pct(probabilities[1])}</strong></div>
          <p className={s.probabilityDelta}>{delta > 0 ? '+' : '−'}{Math.abs(delta).toFixed(1)} percentage points</p>
          <p className={s.modelExplanation}>The shaded area shows the probability of BTC finishing below ${threshold}k at expiry.</p>
          <dl className={s.modelMeasures}>
            <div><dt>Median outcome</dt><dd>$98k → $99k</dd></div>
            <div><dt>Probability above $100k</dt><dd>{snapshots.map(model => pct(1 - cdf(100, model.median, model.sigma))).join(' → ')}</dd></div>
          </dl>
        </div>
      </div>
    </div>
  );
}
