'use client';
import { useState } from 'react';
import TradingViewPriceChart from './TradingViewPriceChart';
import type { DistributionRecord } from '@/lib/intelligence';
import s from './TradeWorkspace.module.css';

/** Reuse the dashboard's selected observation, without another series selector. */
export default function SnapshotPriceChart({ record, at }: { record: DistributionRecord; at: string }) {
  const [low, setLow] = useState(Math.round(record.spot * .9));
  const [high, setHigh] = useState(Math.round(record.spot * 1.1));
  const [active, setActive] = useState<'low' | 'high'>('low');
  return <div aria-label="Selected observation price context">
    <TradingViewPriceChart snapshot={record} asOf={at} expiry={record.expires_at} low={low} high={high}
      ranged active={active} onTarget={(which, value) => { (which === 'low' ? setLow : setHigh)(value); setActive(which === 'low' ? 'high' : 'low'); }}/>
    <div className={s.targets}>
      <label>Lower price (USD/BTC)<input type="number" min="1" value={low} onFocus={() => setActive('low')} onChange={e => setLow(Number(e.target.value))}/></label>
      <label>Upper price (USD/BTC)<input type="number" min="1" value={high} onFocus={() => setActive('high')} onChange={e => setHigh(Number(e.target.value))}/></label>
    </div>
  </div>;
}
