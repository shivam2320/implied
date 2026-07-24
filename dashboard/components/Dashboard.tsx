'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ASSETS, hz, num, sigClass } from '@/lib/format';
import { tryApi, ENV_API_KEY } from '@/lib/api';
import * as P from '@/lib/panels';
import dynamic from 'next/dynamic';
const LevelsHeatmap = dynamic(() => import('./LevelsHeatmap'), { ssr: false });
const DistributionCurve = dynamic(() => import('./DistributionCurve'), { ssr: false });

type Group = { group: string; items: { v: string; label: string; ic: string; badge?: string }[] };
const NAV: Group[] = [
  { group: 'OVERVIEW', items: [{ v: 'overview', label: 'Overview', ic: '◎' }] },
  {
    group: 'ANALYTICS',
    items: [
      { v: 'levels', label: 'Support / Resistance', ic: '≣' },
      { v: 'sentiment', label: 'Sentiment & Trend', ic: '◔' },
      { v: 'volatility', label: 'Volatility', ic: '∿' },
      { v: 'flow', label: 'Flow & Surprises', ic: '⇄' },
      { v: 'divergences', label: 'Divergences', ic: '⤬' },
      { v: 'smart', label: 'Smart Money', ic: '◆' },
      { v: 'narratives', label: 'Narratives', ic: '❝' },
      { v: 'signals', label: 'Signals', ic: '✦', badge: 'LIVE' },
    ],
  },
  { group: 'MARKET', items: [{ v: 'assets', label: 'All Assets', ic: '▦' }, { v: 'live', label: 'Live Stream', ic: '≈' }] },
];

const H = ({ html, className }: { html: string; className?: string }) => (
  <div className={className} dangerouslySetInnerHTML={{ __html: html }} />
);

type Ev = { ts: number; event: string; who: string; extra: string };

export default function Dashboard() {
  const [asset, setAsset] = useState('BTC');
  const [view, setView] = useState('overview');
  const [horizon, setHorizon] = useState('');
  const [apiKey, setApiKey] = useState(ENV_API_KEY);
  const [keyDraft, setKeyDraft] = useState(ENV_API_KEY);
  const [updated, setUpdated] = useState('—');
  const [live, setLive] = useState(false);
  const [events, setEvents] = useState<Ev[]>([]);
  const [gd, setGd] = useState<any>({});
  const [ad, setAd] = useState<any>({});

  // hydrate persisted prefs after mount (avoids SSR mismatch)
  useEffect(() => {
    setAsset(localStorage.getItem('imp_asset') || 'BTC');
    setView(localStorage.getItem('imp_view') || 'overview');
    setHorizon(localStorage.getItem('imp_horizon') || '');
    const k = localStorage.getItem('imp_key') || ENV_API_KEY;
    setApiKey(k);
    setKeyDraft(k);
  }, []);

  const hq = useMemo(() => (horizon ? `?horizon=${encodeURIComponent(horizon)}` : ''), [horizon]);

  const loadGlobal = useCallback(async () => {
    const [assets, regime, divergences, narratives, signals] = await Promise.all([
      tryApi('/assets'), tryApi('/regime'), tryApi('/divergences?limit=12'),
      tryApi('/narratives'), tryApi('/signals?limit=25'),
    ]);
    setGd({ assets, regime, divergences, narratives, signals });
  }, []);

  const loadAsset = useCallback(async () => {
    const a = asset;
    // Flow & surprises are scoped to the selected asset so the table shows only
    // that asset's markets, not the whole global book.
    const [meta, skew, positioning, smart, tail, levels, flow, surprises, upDown, sentimentTf, sentimentV2] = await Promise.all([
      tryApi(`/assets/${a}${hq}`), tryApi(`/assets/${a}/skew${hq}`), tryApi(`/assets/${a}/positioning${hq}`),
      tryApi(`/assets/${a}/smart-money${hq}`), tryApi(`/assets/${a}/tail-risk${hq}`), tryApi(`/assets/${a}/levels${hq}`),
      tryApi(`/flow?asset=${a}&limit=12`), tryApi(`/top-surprises?asset=${a}&limit=10`),
      // Resolve the asset's up/down markets so Holders can show a real yes-vs-no book.
      tryApi(`/markets?asset=${a}&market_type=UP_DOWN&status=OPEN&limit=50`),
      tryApi(`/assets/${a}/sentiment${hq}`),
      // Experimental distribution-fitted sentiment (per-bucket, not horizon-scoped).
      tryApi(`/assets/${a}/sentiment-v2`),
    ]);
    // Pick the nearest-dated up/down market (soonest future expiry) and pull its holders.
    let holders = null;
    if (Array.isArray(upDown) && upDown.length) {
      const now = Date.now();
      const future = upDown.filter((m: any) => m.expires_at && new Date(m.expires_at).getTime() > now);
      const pool = future.length ? future : upDown;
      const pick = [...pool].sort(
        (x: any, y: any) => new Date(x.expires_at || 0).getTime() - new Date(y.expires_at || 0).getTime(),
      )[0];
      if (pick) holders = await tryApi(`/markets/${pick.id}/holders`);
    }
    setAd({ meta, skew, positioning, smart, tail, levels, flow, surprises, holders, sentimentTf, sentimentV2 });
  }, [asset, hq]);

  // poll everything (keeps view-switching instant); re-runs when asset/horizon/key change
  useEffect(() => {
    let alive = true;
    const run = async () => {
      await Promise.all([loadGlobal(), loadAsset()]);
      if (alive) setUpdated('updated ' + new Date().toLocaleTimeString());
    };
    run();
    const id = setInterval(run, 12000);
    return () => { alive = false; clearInterval(id); };
  }, [loadGlobal, loadAsset, apiKey]);

  // live websocket
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_WS_URL || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/stream`;
    let ws: WebSocket | null = null;
    let retry: any;
    const connect = () => {
      try {
        ws = new WebSocket(url);
        ws.onopen = () => setLive(true);
        ws.onclose = () => { setLive(false); retry = setTimeout(connect, 4000); };
        ws.onerror = () => ws?.close();
        ws.onmessage = (e) => {
          let m: any; try { m = JSON.parse(e.data); } catch { return; }
          if (m.event === 'welcome' || m.event === 'subscribed') return;
          const d = m.data || {};
          const who = d.asset || (d.assets && d.assets[0]) || d.regime || d.label || '';
          const extra = [d.probability != null ? num(d.probability * 100, 0) + '%' : '', d.delta != null ? 'Δ' + num(d.delta * 100, 1) + 'pt' : '', d.signal ? hz(d.signal) : d.to ? hz(d.to) : ''].filter(Boolean).join(' ');
          setEvents((prev) => [{ ts: m.ts || Date.now(), event: m.event, who, extra }, ...prev].slice(0, 80));
        };
      } catch { setLive(false); }
    };
    connect();
    return () => { clearTimeout(retry); ws?.close(); };
  }, []);

  const pickAsset = (a: string) => { setAsset(a); localStorage.setItem('imp_asset', a); };
  const pickView = (v: string) => { setView(v); localStorage.setItem('imp_view', v); };
  const pickHorizon = (h: string) => { const val = h === 'auto' ? '' : h; setHorizon(val); localStorage.setItem('imp_horizon', val); };
  const saveKey = () => { setApiKey(keyDraft.trim()); localStorage.setItem('imp_key', keyDraft.trim()); };

  // delegated row-click in the All Assets table
  const onAssetsClick = (e: React.MouseEvent) => {
    const tr = (e.target as HTMLElement).closest('[data-a]') as HTMLElement | null;
    if (tr?.dataset.a) pickAsset(tr.dataset.a);
  };

  const meta = ad.meta;
  // Daily-timeframe reads for the overview surfaces (already fetched, no extra call).
  const dailySent = (ad.sentimentTf?.timeframes || []).find((t: any) => t.timeframe === 'daily' && t.score != null) || null;
  const dailySmart = (ad.smart?.timeframes || []).find((t: any) => t.timeframe === 'daily' && t.smartMoneySentiment != null) || null;
  const horizonOpts = ['auto', ...((meta && meta.available_horizons) || [])];

  const Panel = ({ title, tag, html, onClick, className }: { title: string; tag?: string; html: string; onClick?: any; className?: string }) => (
    <div className="panel">
      <h3>{title}{tag ? <span className="tag">{tag}</span> : null}</h3>
      <div className={className} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );

  return (
    <>
      <nav className="sidebar">
        <div className="side-brand">IMPLIED<span>.</span></div>
        {NAV.map((g) => (
          <div key={g.group}>
            <div className="side-group-label">{g.group}</div>
            {g.items.map((it) => (
              <div key={it.v} className={'navitem' + (view === it.v ? ' active' : '')} onClick={() => pickView(it.v)}>
                <span className="ic">{it.ic}</span> {it.label}
                {it.badge ? <span className="badge">{it.badge}</span> : null}
              </div>
            ))}
          </div>
        ))}
        <div className="side-foot">
          <div className={'navitem' + (view === 'settings' ? ' active' : '')} onClick={() => pickView('settings')}>
            <span className="ic">⚙</span> Settings
          </div>
        </div>
      </nav>

      <div className="content">
        <header>
          <div className="tabs">
            {ASSETS.map((a) => (
              <div key={a} className={'tab' + (a === asset ? ' active' : '')} onClick={() => pickAsset(a)}>{a}</div>
            ))}
          </div>
          <div className="spacer" />
          <div className="sticker"><span className={'dot' + (live ? ' on' : '')} />{live ? 'live' : 'offline'}</div>
          <div className="sticker">{updated}</div>
          <button onClick={() => { loadGlobal(); loadAsset(); }}>↻ Refresh</button>
        </header>

        <main>
          {/* snapshot */}
          <div className="snap">
            <div className="sticker">STRUCTURE SNAPSHOT
              <span style={{ float: 'right', display: 'flex', gap: 5 }}>
                {horizonOpts.map((h) => {
                  const active = (h === 'auto' && !horizon) || h === horizon;
                  return <span key={h} className="tab" style={{ padding: '3px 9px', fontSize: 11, ...(active ? { background: 'var(--green)', color: '#000' } : {}) }} onClick={() => pickHorizon(h)}>{h}</span>;
                })}
              </span>
            </div>
            <div className="title gold">{asset} Intelligence Board</div>
            <H className="chips" html={P.renderSnapshotChips(asset, meta, dailySent, dailySmart, ad.sentimentV2)} />
            <H className="stats" html={P.renderSnapshotStats(meta, dailySent, dailySmart, ad.sentimentV2)} />
          </div>

          {/* views */}
          <section className={'view' + (view === 'overview' ? ' active' : '')}>
            <div className="panel" style={{ marginBottom: 14 }}>
              <h3>Implied Distribution <span className="tag">the object every metric reads off · fitted every 60s</span></h3>
              <DistributionCurve v2={ad.sentimentV2} />
            </div>
            <div className="grid cols-3">
              <div className="panel" style={{ gridColumn: 'span 1' }}><h3>Market Regime</h3><H html={P.renderRegime(gd.regime)} /></div>
              <div className="panel" style={{ gridColumn: 'span 2' }}><h3>Asset Snapshot <span className="tag">key metrics</span></h3><H className="cards" html={P.renderMetrics(meta, dailySent, dailySmart)} /></div>
            </div>
          </section>

          <section className={'view' + (view === 'levels' ? ' active' : '')}>
            <div className="view-head">Support / Resistance</div>
            <div className="view-sub">Market-implied floors, ceilings & expected range bands — heatmap by timeframe</div>
            <div className="panel">
              <h3>Support / Resistance Heatmap <span className="tag">price × conviction</span></h3>
              <LevelsHeatmap lv={ad.levels} asset={asset} />
            </div>
            <div className="grid cols-2">
              <Panel title="Levels (detail)" html={P.renderLevels(ad.levels)} />
              <Panel title="Probability Skew" tag="upside vs downside tail" html={P.renderSkew(ad.skew)} />
            </div>
          </section>

          <section className={'view' + (view === 'sentiment' ? ' active' : '')}>
            <div className="view-head">Sentiment &amp; Trend</div>
            <div className="view-sub">Directional belief: level, momentum, conviction & crowd positioning</div>
            <div className="panel" style={{ marginBottom: 14 }}>
              <h3>Implied Distribution <span className="tag">drift · skew · median · sentiment all read off this</span></h3>
              <DistributionCurve v2={ad.sentimentV2} />
            </div>
            <div className="grid cols-2">
              <Panel title="Sentiment Detail" html={P.renderSentimentDetail(meta)} />
              <Panel title="Sentiment by Timeframe" tag="daily / weekly / monthly" html={P.renderSentimentTimeframes(ad.sentimentTf)} />
              <Panel title="Sentiment v2" tag="distribution-fitted · experimental" html={P.renderSentimentV2(ad.sentimentV2)} />
              <Panel title="Crowd Positioning" tag="volume-weighted" html={P.renderPositioning(ad.positioning)} />
            </div>
          </section>

          <section className={'view' + (view === 'volatility' ? ' active' : '')}>
            <div className="view-head">Volatility</div>
            <div className="view-sub">Repricing intensity (primary) & outcome uncertainty (distribution shape)</div>
            <div className="grid cols-2">
              <Panel title="Volatility Flow + Outcome Uncertainty" tag="fitted distribution · v2" html={P.renderVolDetail(ad.sentimentV2, meta)} />
              <Panel title="Tail Risk · Downside Ladder" html={P.renderTail(ad.tail)} />
            </div>
          </section>

          <section className={'view' + (view === 'flow' ? ' active' : '')}>
            <div className="view-head">Flow &amp; Surprises</div>
            <div className="view-sub">Where capital is moving belief, and what moved against its own trend</div>
            <div className="grid cols-2">
              <Panel title={`Belief Flow · ${asset}`} tag="Δbelief × capital · 24h" html={P.renderFlow(ad.flow)} />
              <Panel title="Top Surprises" tag="move vs own trend" html={P.renderSurprises(ad.surprises)} />
            </div>
          </section>

          <section className={'view' + (view === 'divergences' ? ' active' : '')}>
            <div className="view-head">Divergences</div>
            <div className="view-sub">Where prediction markets disagree with spot — trade candidates</div>
            <Panel title="Top Divergences" html={P.renderDivergences(gd.divergences)} />
          </section>

          <section className={'view' + (view === 'smart' ? ' active' : '')}>
            <div className="view-head">Smart Money</div>
            <div className="view-sub">Which way informed (whale/dolphin) money is leaning — by timeframe, vs the retail tail</div>
            <Panel title="Smart Money vs Retail" html={P.renderSmart(ad.smart)} />
            <Panel title="Holders · Up/Down Book" tag="real per-wallet AUM · nearest up/down market" html={P.renderHolders(ad.holders)} />
          </section>

          <section className={'view' + (view === 'narratives' ? ' active' : '')}>
            <div className="view-head">Narratives</div>
            <div className="view-sub">Theme-level belief shifts — momentum, conviction & capital flow</div>
            <Panel title="Top Narrative Shifts" tag="by velocity" html={P.renderNarratives(gd.narratives)} />
          </section>

          <section className={'view' + (view === 'signals' ? ' active' : '')}>
            <div className="view-head">Signals</div>
            <div className="view-sub">Confidence · quality · empirical performance</div>
            <Panel title="Best Signals" html={P.renderSignals(gd.signals)} />
          </section>

          <section className={'view' + (view === 'assets' ? ' active' : '')}>
            <div className="view-head">All Assets</div>
            <div className="view-sub">Click a row to focus that asset</div>
            <Panel title="Sentiment & Smart Money" html={P.renderOverview(gd.assets)} onClick={onAssetsClick} />
          </section>

          <section className={'view' + (view === 'live' ? ' active' : '')}>
            <div className="view-head">Live Stream</div>
            <div className="view-sub">Realtime market / signal / regime events</div>
            <div className="panel"><h3>Event Stream</h3>
              <div className="ticker">
                {events.length === 0 ? <div className="empty">Waiting for live events… run the worker to stream updates</div> :
                  events.map((e, i) => (
                    <div key={i} className="ev">
                      <span className="t mono">{new Date(e.ts).toLocaleTimeString().slice(0, 8)}</span>
                      <span className={'n ' + sigClass(e.event)}>{hz(e.event)}</span>
                      <span className="muted">{e.who} {e.extra}</span>
                    </div>
                  ))}
              </div>
            </div>
          </section>

          <section className={'view' + (view === 'settings' ? ' active' : '')}>
            <div className="view-head">Settings</div>
            <div className="panel"><h3>API Key</h3>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input className="key" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder="x-api-key" />
                <button className="primary" onClick={saveKey}>Save &amp; reload</button>
              </div>
              <div className="sticker" style={{ marginTop: 8 }}>The key defaults to <span className="mono">NEXT_PUBLIC_API_KEY</span> from the deploy env; a value entered here overrides it for this browser.</div>
              <div className="sticker" style={{ marginTop: 6 }}>API origin is set server-side via <span className="mono">API_ORIGIN</span> (proxied at <span className="mono">/v1</span>).</div>
            </div>
          </section>
        </main>
      </div>
    </>
  );
}
