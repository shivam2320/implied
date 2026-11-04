'use client';

import { useMemo, useRef, useState } from 'react';
import { num, usd } from '@/lib/format';
import { MetricHelpButton } from './MetricHelp';
import {
  contractProbability,
  isMixtureParams,
  mixtureCdf,
  mixturePdf,
  mixtureQuantile,
  portfolioSummary,
  transformMixture,
  type MixtureParams,
  type ScenarioContract,
  type ScenarioPosition,
} from '@/lib/scenario';

type EligibleContract = ScenarioContract & {
  bestBid: number;
  bestAsk: number;
  midpoint: number;
  observedAt: string | null;
  depth: number | null;
};

type Props = { snapshot?: any; markets?: any[]; levels?: any; asset: string };

const W = 920;
const H = 570;
const PAD = { left: 56, right: 20, top: 30, bottom: 42 };

function normalizeContract(market: any): EligibleContract | null {
  const structure = market?.structure;
  const quote = market?.executable_quote;
  const bestBid = Number(quote?.best_bid);
  const bestAsk = Number(quote?.best_ask);
  const midpoint = Number(quote?.midpoint);
  if (!market?.id || !structure || !(bestBid > 0 && bestBid < bestAsk) || !(bestAsk < 1) || !(midpoint > 0 && midpoint < 1)) return null;
  const common = {
    id: String(market.id),
    title: String(market.title || market.question || market.id),
    bestBid,
    bestAsk,
    midpoint,
    observedAt: quote.observed_at ? String(quote.observed_at) : null,
    depth: Number.isFinite(quote.depth_within_1c_usd) ? Number(quote.depth_within_1c_usd) : null,
  };
  if (market.market_type === 'HIT_PRICE' && structure.kind === 'HIT_PRICE' && structure.basis === 'terminal') {
    const strike = Number(structure.strike);
    if (!(strike > 0) || (structure.comparator !== 'gte' && structure.comparator !== 'lte')) return null;
    return { ...common, kind: structure.comparator === 'gte' ? 'above' : 'below', strike };
  }
  if (market.market_type === 'PRICE_RANGE' && structure.kind === 'PRICE_RANGE') {
    const lower = Number(structure.lower);
    const upper = Number(structure.upper);
    if (!(lower > 0) || !(upper > lower)) return null;
    return { ...common, kind: 'range', lower, upper };
  }
  return null;
}

function contractLevel(contract: ScenarioContract): number {
  return contract.kind === 'range' ? (contract.lower + contract.upper) / 2 : contract.strike;
}

function contractLabel(contract: ScenarioContract): string {
  if (contract.kind === 'range') return `${usd(contract.lower)}–${usd(contract.upper)}`;
  return `${contract.kind === 'above' ? 'Above' : 'Below'} ${usd(contract.strike)}`;
}

function outcomeLabel(contract: ScenarioContract, side: 'yes' | 'no', asset: string): string {
  if (contract.kind === 'above') return side === 'yes'
    ? `${asset} finishes at or above ${usd(contract.strike)}`
    : `${asset} finishes below ${usd(contract.strike)}`;
  if (contract.kind === 'below') return side === 'yes'
    ? `${asset} finishes at or below ${usd(contract.strike)}`
    : `${asset} finishes above ${usd(contract.strike)}`;
  return side === 'yes'
    ? `${asset} finishes between ${usd(contract.lower)} and ${usd(contract.upper)}`
    : `${asset} finishes outside ${usd(contract.lower)}–${usd(contract.upper)}`;
}

function signedMoney(value: number): string {
  const sign = value > 0 ? '+' : value < 0 ? '−' : '';
  if (value !== 0 && Math.abs(value) < 0.005) return `${sign}<$0.01`;
  return `${sign}$${Math.abs(value).toFixed(2)}`;
}

function exactCost(value: number): string {
  const hasFractionalCent = Math.abs(value * 100 - Math.round(value * 100)) > 1e-7;
  return `$${value.toFixed(hasFractionalCent ? 3 : 2)}`;
}

function probabilityExplanation(contract: ScenarioContract, side: 'yes' | 'no', scenarioMedian: number): string | null {
  if (contract.kind === 'range') return null;
  const lowerTail = (contract.kind === 'above' && side === 'no') || (contract.kind === 'below' && side === 'yes');
  const relation = contract.strike >= scenarioMedian ? 'above' : 'below';
  const difference = Math.abs(contract.strike - scenarioMedian);
  const aboveHalf = lowerTail ? contract.strike > scenarioMedian : contract.strike < scenarioMedian;
  return `${usd(contract.strike)} is ${usd(difference)} ${relation} the 50/50 price, so this outcome is ${aboveHalf ? 'more' : 'less'} likely than 50%.`;
}

function shortPrice(value: number): string {
  if (Math.abs(value) >= 1000) return `$${(value / 1000).toFixed(value >= 100000 ? 0 : 1)}k`;
  return `$${value.toFixed(0)}`;
}

function settlementRegionLabel(lower: number, upper: number): string {
  if (lower <= 0 && Number.isFinite(upper)) return `Below ${shortPrice(upper)}`;
  if (!Number.isFinite(upper)) return `${shortPrice(lower)} or higher`;
  return `${shortPrice(lower)} to ${shortPrice(upper)}`;
}

function niceTicks(lower: number, upper: number, count = 6): number[] {
  const raw = Math.max(1, (upper - lower) / count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((candidate) => candidate * magnitude >= raw) ?? 10) * magnitude;
  const ticks: number[] = [];
  for (let value = Math.ceil(lower / step) * step; value <= upper; value += step) ticks.push(value);
  return ticks;
}

export default function ScenarioLab({ snapshot, markets = [], levels, asset }: Props) {
  const [medianShift, setMedianShift] = useState(0);
  const [width, setWidth] = useState(1);
  const [selectedId, setSelectedId] = useState('');
  const [selectedSide, setSelectedSide] = useState<'yes' | 'no'>('yes');
  const [positions, setPositions] = useState<ScenarioPosition[]>([]);
  const [hover, setHover] = useState<null | { x: number; price: number; baselineY: number; scenarioY: number; baselineBelow: number; scenarioBelow: number; payoff: number | null }>(null);
  const chartRef = useRef<SVGSVGElement>(null);

  const rawParams = snapshot?.distribution?.params;
  const median = Number(snapshot?.distribution?.median);
  const hasDistribution = isMixtureParams(rawParams) && median > 0;
  const baseline = hasDistribution ? rawParams as MixtureParams : null;
  const scenario = baseline ? transformMixture(baseline, median, medianShift, width) : null;
  const marketLevels = useMemo(() => {
    const windows = Array.isArray(levels) ? levels : Object.values(levels || {});
    const window: any = windows.find((item: any) => item?.bucket === 'daily') || windows[0];
    const support = (window?.support || []).filter((item: any) => Number.isFinite(Number(item.price)) && Number(item.price) < median)
      .sort((a: any, b: any) => Number(b.price) - Number(a.price)).slice(0, 1).map((item: any) => ({ ...item, kind: 'support' }));
    const resistance = (window?.resistance || []).filter((item: any) => Number.isFinite(Number(item.price)) && Number(item.price) > median)
      .sort((a: any, b: any) => Number(a.price) - Number(b.price)).slice(0, 1).map((item: any) => ({ ...item, kind: 'resistance' }));
    return [...support, ...resistance];
  }, [levels, median]);
  const eligible = useMemo(() => markets.map(normalizeContract).filter((market): market is EligibleContract => market != null)
    .sort((a, b) => contractLevel(a) - contractLevel(b)), [markets]);
  const contractMap = useMemo(() => new Map<string, EligibleContract>(eligible.map((market) => [market.id, market])), [eligible]);
  const selected = contractMap.get(selectedId) ?? eligible[0] ?? null;
  const activePositions = positions.filter((position) => contractMap.has(position.contractId));
  const summary = scenario ? portfolioSummary(activePositions, contractMap, scenario) : null;

  const rows = activePositions.map((position) => {
    const contract = contractMap.get(position.contractId)!;
    const eventBaselineProbability = baseline ? contractProbability(contract, baseline) : 0;
    const eventScenarioProbability = scenario ? contractProbability(contract, scenario) : 0;
    const baselineProbability = position.side === 'yes' ? eventBaselineProbability : 1 - eventBaselineProbability;
    const scenarioProbability = position.side === 'yes' ? eventScenarioProbability : 1 - eventScenarioProbability;
    return { position, contract, baselineProbability, scenarioProbability };
  });

  const chart = useMemo(() => {
    if (!baseline || !scenario) return null;
    const keyLevels = activePositions.flatMap((position) => {
      const contract = contractMap.get(position.contractId);
      if (!contract) return [];
      return contract.kind === 'range' ? [contract.lower, contract.upper] : [contract.strike];
    });
    // Stable but useful x-domain: cover the baseline's central mass plus every
    // selectable scenario median. Reserving space for the widest possible 1%
    // tails made the actual curves unreadably small.
    const baselineP01 = mixtureQuantile(0.01, baseline);
    const baselineP99 = mixtureQuantile(0.99, baseline);
    const leftTail = median - baselineP01;
    const rightTail = baselineP99 - median;
    const shiftedMedian = median * (1 + medianShift / 100);
    const scenarioLevels = marketLevels.map((level: any) => ({
      ...level,
      price: shiftedMedian * Math.pow(Number(level.price) / median, width),
    }));
    const marketLevelPrices = scenarioLevels.map((level: any) => Number(level.price));
    let lower = Math.min(baselineP01, median * 0.93 - leftTail * 1.1, ...keyLevels, ...marketLevelPrices);
    let upper = Math.max(baselineP99, median * 1.07 + rightTail * 1.1, ...keyLevels, ...marketLevelPrices);
    const span = Math.max(upper - lower, median * 0.04);
    lower = Math.max(1, lower - span * 0.06);
    upper += span * 0.06;
    const sx = (price: number) => PAD.left + ((price - lower) / (upper - lower)) * (W - PAD.left - PAD.right);

    const densityPoints = Array.from({ length: 241 }, (_, index) => {
      const price = lower + (index / 240) * (upper - lower);
      return { price, baseline: mixturePdf(price, baseline), scenario: mixturePdf(price, scenario) };
    });
    const maxDensity = Math.max(
      ...densityPoints.flatMap((point) => [point.baseline, point.scenario]),
      Number.EPSILON,
    ) * 1.05;
    const densityTop = 32;
    const densityBottom = 300;
    const densityY = (density: number) => densityBottom - (density / maxDensity) * (densityBottom - densityTop);
    const densityPath = (field: 'baseline' | 'scenario') => densityPoints.map((point, index) => `${index ? 'L' : 'M'}${sx(point.price).toFixed(1)},${densityY(point[field]).toFixed(1)}`).join(' ');
    const densityArea = (field: 'baseline' | 'scenario') => `${densityPath(field)} L${sx(upper).toFixed(1)},${densityBottom} L${sx(lower).toFixed(1)},${densityBottom} Z`;
    const densityAreaBetween = (field: 'baseline' | 'scenario', from: number, to: number) => {
      const points = densityPoints.filter((point) => point.price >= from && point.price <= to);
      if (points.length < 2) return '';
      return `M${sx(points[0].price).toFixed(1)},${densityBottom} ${points.map((point) => `L${sx(point.price).toFixed(1)},${densityY(point[field]).toFixed(1)}`).join(' ')} L${sx(points[points.length - 1].price).toFixed(1)},${densityBottom} Z`;
    };
    const scenarioP05 = mixtureQuantile(0.05, scenario);
    const scenarioP16 = mixtureQuantile(0.158655, scenario);
    const scenarioP25 = mixtureQuantile(0.25, scenario);
    const scenarioP75 = mixtureQuantile(0.75, scenario);
    const scenarioP95 = mixtureQuantile(0.95, scenario);

    const finiteRegions = summary?.regions ?? [];
    const maxAbsPnl = Math.max(1, ...finiteRegions.map((region) => Math.abs(region.pnl)));
    const payoffTop = 342;
    const payoffBottom = H - PAD.bottom;
    const payoffMid = (payoffTop + payoffBottom) / 2;
    const payoffY = (pnl: number) => payoffMid - (pnl / maxAbsPnl) * ((payoffBottom - payoffTop) * 0.4);
    const visiblePayoff = finiteRegions.map((region) => ({
      from: Math.max(lower, region.lower),
      to: Math.min(upper, Number.isFinite(region.upper) ? region.upper : upper),
      pnl: region.pnl,
    })).filter((region) => region.to > region.from);
    const payoffPath = visiblePayoff.map((region, index) => {
      const prefix = index === 0 ? `M${sx(region.from).toFixed(1)},${payoffY(region.pnl).toFixed(1)}` : `L${sx(region.from).toFixed(1)},${payoffY(region.pnl).toFixed(1)}`;
      return `${prefix} L${sx(region.to).toFixed(1)},${payoffY(region.pnl).toFixed(1)}`;
    }).join(' ');
    const payoffTransitions = visiblePayoff.slice(1).map((region, index) => ({
      price: region.from,
      from: visiblePayoff[index].pnl,
      to: region.pnl,
    })).filter((transition) => Math.sign(transition.from) !== Math.sign(transition.to));
    const spot = Number(snapshot?.spot);
    return {
      lower, upper, sx, densityArea, densityPath, densityY, densityTop, densityBottom, payoffTop, payoffBottom, payoffPath, payoffY, payoffMid,
      ticks: niceTicks(lower, upper), payoffTicks: [-maxAbsPnl, 0, maxAbsPnl], visiblePayoff, payoffTransitions,
      scenarioArea90: densityAreaBetween('scenario', scenarioP05, scenarioP95),
      scenarioArea50: densityAreaBetween('scenario', scenarioP25, scenarioP75),
      scenarioAreaDownside: densityAreaBetween('scenario', lower, scenarioP16),
      scenarioP05, scenarioP25, scenarioP75, scenarioP95,
      keyLevels: [...new Set(keyLevels)].filter((level) => level >= lower && level <= upper),
      marketLevels: scenarioLevels.filter((level: any) => Number(level.price) >= lower && Number(level.price) <= upper),
      baselineMedian: mixtureQuantile(0.5, baseline),
      scenarioMedian: mixtureQuantile(0.5, scenario),
      spot: Number.isFinite(spot) && spot >= lower && spot <= upper ? spot : null,
    };
  }, [baseline, scenario, activePositions, contractMap, median, medianShift, width, summary, marketLevels, snapshot?.spot]);

  const onChartMove = (event: React.PointerEvent<SVGSVGElement>) => {
    if (!chart || !baseline || !scenario || !chartRef.current) return;
    const rect = chartRef.current.getBoundingClientRect();
    const rawX = ((event.clientX - rect.left) / rect.width) * W;
    const x = Math.max(PAD.left, Math.min(W - PAD.right, rawX));
    const price = chart.lower + ((x - PAD.left) / (W - PAD.left - PAD.right)) * (chart.upper - chart.lower);
    const payoffRegion = chart.visiblePayoff.find((region) => price >= region.from && price <= region.to);
    setHover({
      x,
      price,
      baselineY: chart.densityY(mixturePdf(price, baseline)),
      scenarioY: chart.densityY(mixturePdf(price, scenario)),
      baselineBelow: mixtureCdf(price, baseline),
      scenarioBelow: mixtureCdf(price, scenario),
      payoff: payoffRegion?.pnl ?? null,
    });
  };

  const addPosition = () => {
    if (!selected) return;
    setPositions((current) => [...current, {
      id: `${selected.id}:${Date.now()}`,
      contractId: selected.id,
      side: selectedSide,
      quantity: 1,
      entryPrice: selectedSide === 'yes' ? selected.bestAsk : 1 - selected.bestBid,
    }]);
    if (!selectedId) setSelectedId(selected.id);
  };

  const updatePosition = (id: string, patch: Partial<ScenarioPosition>) => {
    setPositions((current) => current.map((position) => position.id === id ? { ...position, ...patch } : position));
  };

  const reset = () => {
    setMedianShift(0);
    setWidth(1);
    setSelectedSide('yes');
    setPositions([]);
  };

  if (!hasDistribution) return <div className="scenario-empty"><strong>Scenario Lab unavailable</strong><span>Not enough market data is available for this settlement.</span></div>;
  if (!eligible.length) return <div className="scenario-empty"><strong>No executable terminal contracts</strong><span>This settlement has no supported contract with a current two-sided CLOB quote. Barrier and session-direction markets are intentionally excluded.</span></div>;

  const settlement = snapshot?.expires_at ? new Date(snapshot.expires_at).toLocaleString() : 'settlement unavailable';
  const scenarioMedian = scenario ? mixtureQuantile(0.5, scenario) : median;
  const widthLabel = width === 1 ? 'Current' : width < 1 ? `${Math.round((1 - width) * 100)}% tighter` : `${Math.round((width - 1) * 100)}% wider`;
  const selectedPrice = selected ? (selectedSide === 'yes' ? selected.bestAsk : 1 - selected.bestBid) : 0;
  const selectedProbability = selected ? (selectedSide === 'yes' ? selected.midpoint : 1 - selected.midpoint) : 0;
  const expectedPayout = (summary?.netCost ?? 0) + (summary?.expectedPnl ?? 0);
  const totalContracts = rows.reduce((sum, row) => sum + row.position.quantity, 0);

  return (
    <div className="scenario-lab">
      <div className="scenario-notice">
        <div><strong>Explore “what if?” outcomes</strong></div>
        <p>Change your BTC settlement view, add a binary contract, and see the possible cost and payoff. This is a simulation: no money is deposited and no order is placed.</p>
      </div>

      <div className="scenario-meta">
        <span><b>{asset}</b> settles {settlement}</span>
        <button className="scenario-reset" type="button" onClick={reset}>Reset scenario</button>
      </div>

      <div className="scenario-workspace">
        <section className="scenario-controls" aria-label="Scenario controls">
          <div className="scenario-section-heading"><span>02</span><div><strong>Set your BTC scenario</strong><small>Choose the center and spread of possible settlement prices</small></div></div>
          <label className="scenario-control">
            <div><span>Scenario median—not an exact price <MetricHelpButton metric="median" /></span><output className={medianShift > 0 ? 'positive' : medianShift < 0 ? 'negative' : ''}>{usd(scenarioMedian)}</output></div>
            <input type="range" min="-7" max="7" step="0.25" value={medianShift} onChange={(event) => setMedianShift(Number(event.target.value))} />
            <div className="scenario-scale"><span>{usd(median * 0.93)}</span><span>Current {usd(median)}</span><span>{usd(median * 1.07)}</span></div>
          </label>
          <label className="scenario-control">
            <div><span>Uncertainty around that price <MetricHelpButton metric="dispersion" /></span><output>{widthLabel}</output></div>
            <input type="range" min="0.5" max="1.75" step="0.05" value={width} onChange={(event) => setWidth(Number(event.target.value))} />
            <div className="scenario-scale"><span>More concentrated</span><span>Current</span><span>More spread out</span></div>
          </label>
          <div className="scenario-transform-note"><strong>This is not one predicted settlement price.</strong> It is the middle of a distribution: 50% of possible outcomes are below it and 50% are above it. Contract probability includes every possible price where that contract wins.</div>
        </section>

        <section className="scenario-builder" aria-label="Position builder">
          <div className="scenario-section-heading"><span>01</span><div><strong>Choose an outcome</strong><small>Each contract pays $1 if your selected outcome happens</small></div></div>
          <div className="scenario-add-row">
            <label><span>Contract</span><select value={selected?.id ?? ''} onChange={(event) => setSelectedId(event.target.value)}>{eligible.map((contract) => <option key={contract.id} value={contract.id}>{contractLabel(contract)}</option>)}</select></label>
            <div className="scenario-side-picker" aria-label="Position outcome">
              <span>Will it happen?</span>
              <div><button type="button" className={selectedSide === 'yes' ? 'active yes' : ''} onClick={() => setSelectedSide('yes')}>YES</button><button type="button" className={selectedSide === 'no' ? 'active no' : ''} onClick={() => setSelectedSide('no')}>NO</button></div>
            </div>
            <button type="button" onClick={addPosition}>Add contract</button>
          </div>
          {selected ? <><div className="scenario-outcome-preview"><span>You are modeling</span><strong>{outcomeLabel(selected, selectedSide, asset)}</strong></div><div className="scenario-quote-strip">
            <span><small>Cost for 1 contract</small><b>{(selectedPrice * 100).toFixed(1)}¢</b></span>
            <span><small>Receive if correct</small><b>$1.00</b></span>
            <span><small>Current market chance</small><b>{num(selectedProbability * 100, 1)}%</b></span>
            <span><small>Quote time</small><b>{selected.observedAt ? new Date(selected.observedAt).toLocaleTimeString() : '—'}</b></span>
          </div></> : null}
          <div className="scenario-positions">
            {!rows.length ? <div className="scenario-builder-empty">Add one or more contracts to calculate portfolio outcomes.</div> : rows.map(({ position, contract, baselineProbability, scenarioProbability }) => (
              <div className="scenario-position" key={position.id}>
                <div className="scenario-position-name"><strong>{outcomeLabel(contract, position.side, asset)}</strong><span>Pay {num(position.entryPrice * 100, 1)}¢ · receive $1 if correct · receive $0 if wrong</span></div>
                <label><span>Contracts</span><input type="number" min="0.01" step="1" value={position.quantity} onChange={(event) => updatePosition(position.id, { quantity: Math.max(0.01, Number(event.target.value) || 0.01) })} /></label>
                <label><span>Cost each</span><div className="scenario-price-input"><input type="number" min="0.1" max="99.9" step="0.1" value={(position.entryPrice * 100).toFixed(1)} onChange={(event) => updatePosition(position.id, { entryPrice: Math.min(0.999, Math.max(0.001, (Number(event.target.value) || 0.1) / 100)) })} /><i>¢</i></div></label>
                <div className="scenario-prob"><span>Chance of receiving $1</span><b>Market {num(baselineProbability * 100, 1)}% <i>→</i> Scenario {num(scenarioProbability * 100, 1)}%</b>{probabilityExplanation(contract, position.side, scenarioMedian) ? <small>{probabilityExplanation(contract, position.side, scenarioMedian)}</small> : null}</div>
                <button className="scenario-remove" aria-label={`Remove ${contractLabel(contract)}`} type="button" onClick={() => setPositions((current) => current.filter((item) => item.id !== position.id))}>×</button>
              </div>
            ))}
          </div>
        </section>
      </div>

      <div className="scenario-summary">
        <div><span>Simulation cost <MetricHelpButton metric="scenarioCost" /></span><strong>{summary ? exactCost(summary.netCost) : '$0.00'}</strong><small>{rows.length ? `${num(totalContracts, 2)} ${totalContracts === 1 ? 'contract' : 'contracts'} · no money deposited` : 'no money deposited'}</small></div>
        <div><span>Scenario-weighted payout <MetricHelpButton metric="scenarioPayout" /></span><strong>{rows.length ? `$${expectedPayout.toFixed(2)}` : '—'}</strong><small>probability-weighted settlement payout</small></div>
        <div><span>Expected profit / loss <MetricHelpButton metric="expectedPnl" /></span><strong className={(summary?.expectedPnl ?? 0) > 0 ? 'positive' : (summary?.expectedPnl ?? 0) < 0 ? 'negative' : ''}>{rows.length && summary ? signedMoney(summary.expectedPnl) : '—'}</strong><small>scenario payout minus your cost</small></div>
        <div><span>Chance of positive P&amp;L <MetricHelpButton metric="profitProbability" /></span><strong>{summary && rows.length ? `${num(summary.profitProbability * 100, 1)}%` : '—'}</strong><small>frequency only—not profit size</small></div>
      </div>

      {rows.length && summary ? <section className="scenario-settlement-breakdown">
        <div className="scenario-breakdown-head"><div><strong>Your setup in plain English</strong><span>You model paying <b>{exactCost(summary.netCost)}</b> for {num(totalContracts, 2)} {totalContracts === 1 ? 'contract' : 'contracts'}. The table shows the combined result at settlement.</span></div><span className="scenario-sim-badge">SIMULATION ONLY</span></div>
        <div className="scenario-region-grid">{summary.regions.map((region, index) => {
          const payout = summary.netCost + region.pnl;
          return <div key={`${region.lower}:${region.upper}:${index}`} className={region.pnl > 0 ? 'profit' : region.pnl < 0 ? 'loss' : ''}>
            <span>If BTC settles</span><strong>{settlementRegionLabel(region.lower, region.upper)}</strong>
            <small>You receive ${payout.toFixed(2)}</small>
            <b>{region.pnl >= 0 ? 'Profit' : 'Loss'} {signedMoney(region.pnl)}</b>
          </div>;
        })}</div>
        <p>Exact strike equality follows each contract’s displayed “at or above / at or below” wording; the regions are abbreviated for readability.</p>
      </section> : null}

      <section className="scenario-chart-card">
        <div className="scenario-chart-head"><div><strong>Settlement probability &amp; payoff</strong><span>Compare possible BTC outcomes with your profit or loss at each settlement price</span></div><div className="scenario-legend"><span className="baseline">Current market view</span><span className="simulated">Your scenario</span><span className="profit">Profit</span><span className="loss">Loss</span></div></div>
        {chart ? <svg ref={chartRef} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Baseline and scenario distributions with portfolio settlement payoff" onPointerMove={onChartMove} onPointerLeave={() => setHover(null)}>
          <line x1={PAD.left} y1={chart.densityBottom} x2={W - PAD.right} y2={chart.densityBottom} className="scenario-divider" />
          <path d={chart.densityArea('baseline')} className="scenario-density-area baseline" />
          <path d={chart.scenarioArea90} className="scenario-range-area range90" />
          <path d={chart.scenarioArea50} className="scenario-range-area range50" />
          <path d={chart.scenarioAreaDownside} className="scenario-range-area downside" />
          <path d={chart.densityPath('baseline')} className="scenario-density-line baseline" />
          <path d={chart.densityPath('scenario')} className="scenario-density-line simulated" />
          <line x1={chart.sx(chart.baselineMedian)} y1={PAD.top} x2={chart.sx(chart.baselineMedian)} y2={chart.densityBottom} className="scenario-median baseline" />
          <line x1={chart.sx(chart.scenarioMedian)} y1={PAD.top} x2={chart.sx(chart.scenarioMedian)} y2={chart.densityBottom} className="scenario-median simulated" />
          <text x={chart.sx(chart.baselineMedian) - 5} y={42} textAnchor="end" className="scenario-marker-label baseline">Current {shortPrice(chart.baselineMedian)}</text>
          <text x={chart.sx(chart.scenarioMedian) + 5} y={55} textAnchor="start" className="scenario-marker-label simulated">Scenario {shortPrice(chart.scenarioMedian)}</text>
          <line x1={chart.sx(chart.scenarioP25)} y1={chart.densityBottom + 8} x2={chart.sx(chart.scenarioP75)} y2={chart.densityBottom + 8} className="scenario-range-caliper" />
          <text x={(chart.sx(chart.scenarioP25) + chart.sx(chart.scenarioP75)) / 2} y={chart.densityBottom + 20} textAnchor="middle" className="scenario-range-label">50% range</text>
          {chart.marketLevels.map((level: any, index: number) => <g key={`${level.kind}:${level.price}`}><line x1={chart.sx(Number(level.price))} x2={chart.sx(Number(level.price))} y1={76} y2={chart.densityBottom} className={`scenario-market-level ${level.kind}`} /><text x={chart.sx(Number(level.price))} y={88 + (index % 2) * 12} textAnchor="middle" className={`scenario-market-level-label ${level.kind}`}>{level.kind === 'support' ? 'Support' : 'Resistance'} {shortPrice(Number(level.price))}{Number.isFinite(Number(level.certainty)) ? ` · ${Math.round(Number(level.certainty) * 100)}%` : ''}</text></g>)}
          {chart.keyLevels.map((level) => <g key={level}><line x1={chart.sx(level)} x2={chart.sx(level)} y1={62} y2={H - PAD.bottom} className="scenario-contract-level" /><text x={chart.sx(level)} y={72} textAnchor="middle" className="scenario-contract-label">Contract {shortPrice(level)}</text></g>)}
          <line x1={PAD.left} y1={chart.payoffTop} x2={W - PAD.right} y2={chart.payoffTop} className="scenario-divider" />
          {chart.payoffTicks.map((tick) => <g key={`payoff-tick:${tick}`}><line x1={PAD.left} y1={chart.payoffY(tick)} x2={W - PAD.right} y2={chart.payoffY(tick)} className={tick === 0 ? 'scenario-zero' : 'scenario-payoff-grid'} /><text x={PAD.left - 8} y={chart.payoffY(tick) + 3} textAnchor="end" className="scenario-payoff-axis-label">{signedMoney(tick)}</text></g>)}
          {chart.visiblePayoff.map((region, index) => <rect key={`zone:${region.from}:${index}`} x={chart.sx(region.from)} y={Math.min(chart.payoffMid, chart.payoffY(region.pnl))} width={Math.max(1, chart.sx(region.to) - chart.sx(region.from))} height={Math.abs(chart.payoffY(region.pnl) - chart.payoffMid)} className={region.pnl > 0 ? 'scenario-payoff-zone profit' : region.pnl < 0 ? 'scenario-payoff-zone loss' : 'scenario-payoff-zone'} />)}
          <line x1={PAD.left} y1={chart.payoffMid} x2={W - PAD.right} y2={chart.payoffMid} className="scenario-zero" />
          {chart.visiblePayoff.map((region, index) => <line key={`${region.from}:${index}`} x1={chart.sx(region.from)} x2={chart.sx(region.to)} y1={chart.payoffY(region.pnl)} y2={chart.payoffY(region.pnl)} className={region.pnl > 0 ? 'scenario-payoff positive' : region.pnl < 0 ? 'scenario-payoff negative' : 'scenario-payoff'} />)}
          {chart.visiblePayoff.filter((region) => chart.sx(region.to) - chart.sx(region.from) > 52).map((region, index) => <text key={`pnl:${region.from}:${index}`} x={(chart.sx(region.from) + chart.sx(region.to)) / 2} y={chart.payoffY(region.pnl) - 7} textAnchor="middle" className={region.pnl >= 0 ? 'scenario-payoff-label positive' : 'scenario-payoff-label negative'}>{signedMoney(region.pnl)}</text>)}
          <path d={chart.payoffPath} className="scenario-payoff-join" />
          {chart.payoffTransitions.map((transition) => <line key={`transition:${transition.price}`} x1={chart.sx(transition.price)} x2={chart.sx(transition.price)} y1={chart.payoffTop + 8} y2={chart.payoffBottom} className="scenario-payoff-boundary" />)}
          {chart.spot != null ? <g><line x1={chart.sx(chart.spot)} x2={chart.sx(chart.spot)} y1={PAD.top} y2={chart.payoffBottom} className="scenario-spot" /><text x={chart.sx(chart.spot) + 5} y={chart.payoffTop - 8} className="scenario-spot-label">Spot {shortPrice(chart.spot)}</text></g> : null}
          {hover ? <g className="scenario-hover" pointerEvents="none">
            <line x1={hover.x} x2={hover.x} y1={PAD.top} y2={H - PAD.bottom} className="scenario-hover-guide" />
            <circle cx={hover.x} cy={hover.baselineY} r="4" className="scenario-hover-dot baseline" />
            <circle cx={hover.x} cy={hover.scenarioY} r="4" className="scenario-hover-dot simulated" />
            <g transform={`translate(${hover.x > W - 260 ? hover.x - 238 : hover.x + 12},${PAD.top + 8})`}>
              <rect width="226" height="102" rx="6" className="scenario-hover-box" />
              <text x="10" y="17" className="scenario-hover-price">BTC {usd(hover.price)}</text>
              <text x="10" y="38" className="scenario-hover-row baseline">Current: below {num(hover.baselineBelow * 100, 1)}% · above {num((1 - hover.baselineBelow) * 100, 1)}%</text>
              <text x="10" y="57" className="scenario-hover-row simulated">Scenario: below {num(hover.scenarioBelow * 100, 1)}% · above {num((1 - hover.scenarioBelow) * 100, 1)}%</text>
              <text x="10" y="77" className={hover.payoff == null ? 'scenario-hover-help' : hover.payoff >= 0 ? 'scenario-hover-row profit' : 'scenario-hover-row loss'}>Your P&amp;L: {hover.payoff == null ? 'add a contract' : signedMoney(hover.payoff)}</text>
              <text x="10" y="94" className="scenario-hover-help">Probability is area to the left or right of this price</text>
            </g>
          </g> : null}
          {chart.ticks.map((tick) => <g key={tick}><line x1={chart.sx(tick)} x2={chart.sx(tick)} y1={H - PAD.bottom} y2={H - PAD.bottom + 5} className="scenario-tick" /><text x={chart.sx(tick)} y={H - 16} textAnchor="middle" className="scenario-tick-label">{shortPrice(tick)}</text></g>)}
          <text x={8} y={52} className="scenario-axis-label">RELATIVE LIKELIHOOD</text><text x={14} y={(chart.payoffTop + chart.payoffBottom) / 2} textAnchor="middle" transform={`rotate(-90 14 ${(chart.payoffTop + chart.payoffBottom) / 2})`} className="scenario-axis-label">PROFIT / LOSS (USD)</text>
        </svg> : null}
      </section>

      <div className="scenario-footnote"><strong>How NO is priced:</strong> the dashboard currently derives NO from the YES book. NO cost is 1 − YES bid, and NO probability is 1 − YES probability. Fees and additional slippage are not included.</div>
    </div>
  );
}
