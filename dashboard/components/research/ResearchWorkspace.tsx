'use client';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage, type Status } from '@/lib/intelligence';
import ResearchDesk from '../ResearchDesk';
import Overview from './Overview';
import PredictionMarkets from './PredictionMarkets';
import Icon from './Icon';
import Dialog from './Dialog';
import { useTheme } from './ThemeProvider';
import type { ResearchInput } from '../../../src/intelligence/research.schema';
import { OPTIONS_SOURCES, OPTIONS_SOURCE_NAMES, type OptionsSource } from '../../../src/options/types';

export type ResearchView = 'overview' | 'prediction' | 'compare' | 'findings';
const navigation = [{ id: 'overview', name: 'Overview', icon: 'overview' }, { id: 'prediction', name: 'Prediction markets', icon: 'chart' }, { id: 'compare', name: 'Repricing', icon: 'chart' }, { id: 'findings', name: 'Findings', icon: 'file' }] as const;
export default function ResearchWorkspace() {
  const [view, setView] = useState<ResearchView>('overview'), [mobile, setMobile] = useState(false);
  const [source, setSource] = useState<OptionsSource>('deribit');
  const [status, setStatus] = useState<Status>();
  const [connection, setConnection] = useState(false), [key, setKey] = useState(''), [keyMessage, setKeyMessage] = useState('');
  const [at, setAt] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  const { theme, setTheme } = useTheme();
  const [focus, setFocus] = useState<{ expiry: string; model: string; request?: ResearchInput }>();
  const go = (next: ResearchView) => {
    setView(next); setMobile(false);
    const url = new URL(location.href); url.searchParams.set('view', next); url.searchParams.set('source', source); history.pushState(null, '', url);
  };
  const chooseSource = (next: OptionsSource) => {
    setSource(next); setFocus(undefined);
    const url = new URL(location.href); url.searchParams.set('source', next); history.pushState(null, '', url);
  };
  useEffect(() => {
    const readView = () => {
      const params = new URLSearchParams(location.search), v = params.get('view'), venue = params.get('source');
      setView(v === 'compare' || v === 'findings' || v === 'prediction' ? v : 'overview');
      setSource(OPTIONS_SOURCES.find(value => value === venue) ?? 'deribit'); setFocus(undefined);
    };
    readView(); window.addEventListener('popstate', readView); return () => window.removeEventListener('popstate', readView);
  }, []);
  useEffect(() => {
    const controller = new AbortController(); setBusy(true); setError('');
    api<Status>('/intelligence/BTC/status', { signal: controller.signal }).then(result => { if (!controller.signal.aborted) { setAt(result.checked_at); setStatus(result); } })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [revision]);
  const links = <>{navigation.map(item => <button key={item.id} aria-current={view === item.id ? 'page' : undefined} onClick={() => go(item.id)}><Icon name={item.icon} /><span>{item.name}</span>{view === item.id && <span className="nav-marker" />}</button>)}</>;
  const title = view === 'overview' ? 'BTC market intelligence' : view === 'prediction' ? 'Prediction markets' : view === 'compare' ? 'Market repricing' : 'Research findings';
  return <div className="product research-app">
    <a className="product-skip" href="#research-main">Skip to research</a>
    <aside className="research-sidebar">
      <Link className="product-brand" href="/">Implied<span className="brand-dot">.</span></Link>
      <div className="nav-caption">Workspace</div><nav aria-label="Research navigation">{links}</nav>
      <div className="sidebar-bottom"><div className="desk-label"><div><strong>BTC research desk</strong><small>Research workspace</small></div></div><button className="connection-link" onClick={() => setConnection(true)}><Icon name="settings" />Connection</button><div className="theme-switch" aria-label="Color theme"><button aria-pressed={theme === 'light'} onClick={() => setTheme('light')}><Icon name="sun" size={16} />Light</button><button aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}><Icon name="moon" size={16} />Dark</button></div></div>
    </aside>
    <div className="research-body">
      <header className="research-header"><div className="header-title"><button className="icon-button mobile-menu" aria-label="Open navigation" onClick={() => setMobile(true)}><Icon name="menu" /></button><div><h1>{title}</h1><p>{view === 'overview' ? 'Options-implied risk. The evidence behind your next note.' : view === 'prediction' ? 'What prediction markets price into BTC settlement.' : view === 'compare' ? 'One outcome. Two reporting cutoffs.' : 'Your original readings, preserved for review.'}</p></div></div>
        <div className="header-tools">{view === 'prediction' ? <span className="venue-tag">Polymarket</span> : view !== 'findings' ? <label className="venue-picker">Options venue<select aria-label="Options venue" value={source} onChange={e => chooseSource(e.target.value as OptionsSource)}>
          {OPTIONS_SOURCES.map(venue => { const state = status?.sources.find(row => row.source === venue); return <option key={venue} value={venue}>{OPTIONS_SOURCE_NAMES[venue]}{state && state.status !== 'available' ? ` · ${state.status === 'unavailable' ? 'no recorded data' : state.status}` : ''}</option>; })}
        </select></label> : <span className="venue-tag">All saved venues</span>}<button className="icon-button" disabled={busy} aria-label="Refresh recorded data" title="Refresh recorded data" onClick={() => setRevision(n => n + 1)}><Icon name="refresh" /></button></div>
      </header>
      <main id="research-main" className="research-main-content">
         {error && view !== 'prediction' && <div className="feedback" role="alert"><Icon name="info" /><span>{error}</span><button onClick={() => setConnection(true)}>Connection settings</button><button onClick={() => setRevision(n => n + 1)}>Retry</button></div>}
        {view === 'overview' ? <Overview key={`${revision}:${source}`} at={at} source={source} loading={busy && !at} onCompare={(expiry, model, request) => { setFocus(expiry && model ? { expiry, model, request } : undefined); go('compare'); }} /> :
          view === 'prediction' ? <PredictionMarkets revision={revision} /> : <ResearchDesk key={`${revision}:${view}:${source}`} at={at} source={source} mode={view} focus={focus} onConnect={() => setConnection(true)} />}
      </main>
      <footer className="research-footer"><span>{view === 'prediction' ? 'Prediction-market pricing, not a forecast.' : 'Options-implied pricing, not a forecast.'}</span>{view !== 'prediction' && <span>{at ? `Data cutoff ${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'Awaiting a recorded-data cutoff'}</span>}</footer>
    </div>
    {mobile && <Dialog title="Workspace" onClose={() => setMobile(false)}><nav className="mobile-links">{links}</nav><div className="theme-switch"><button aria-pressed={theme === 'light'} onClick={() => setTheme('light')}><Icon name="sun" />Light</button><button aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}><Icon name="moon" />Dark</button></div><button className="secondary-button" onClick={() => { setMobile(false); setConnection(true); }}>Connection settings</button></Dialog>}
    {connection && <Dialog title="API connection" onClose={() => { setConnection(false); setKeyMessage(''); }}><p className="dialog-description">Use your dedicated research access key to open private findings.</p><form onSubmit={e => { e.preventDefault(); try { localStorage.setItem('imp_key', key.trim()); setKey(''); setRevision(n => n + 1); setConnection(false); } catch { setKeyMessage('Browser storage is unavailable. Enable storage for this site, then try again.'); } }}><label>Research access key<input autoComplete="off" type="password" required value={key} onChange={e => setKey(e.target.value)} placeholder="Enter access key" /></label><p className="field-note">Stored in this browser. Use a dedicated, limited-lifetime key.</p>{keyMessage && <p role="alert">{keyMessage}</p>}<div className="dialog-actions"><button className="primary-button" type="submit">Save &amp; reconnect</button></div></form></Dialog>}
  </div>;
}
