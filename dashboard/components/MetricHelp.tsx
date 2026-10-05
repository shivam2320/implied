'use client';

import { useEffect, useRef, useState } from 'react';
import { METRIC_HELP } from '@/lib/metricHelp';

export function MetricHelpButton({ metric }: { metric: string }) {
  if (!METRIC_HELP[metric]) return null;
  return <button type="button" className="metric-help-button" data-metric-help={metric} aria-label={`Explain ${METRIC_HELP[metric].title}`} title="Explain this metric">i</button>;
}

export default function MetricHelpDrawer() {
  const [metric, setMetric] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const help = metric ? METRIC_HELP[metric] : null;

  const close = () => {
    triggerRef.current?.closest('.stat,.card,.distribution-kpi,th,td')?.classList.remove('metric-help-source');
    setMetric(null);
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-metric-help]') : null;
      const key = target?.dataset.metricHelp;
      if (!key || !METRIC_HELP[key]) return;
      event.preventDefault();
      event.stopPropagation();
      triggerRef.current?.closest('.stat,.card,.distribution-kpi,th,td')?.classList.remove('metric-help-source');
      triggerRef.current = target;
      target.closest('.stat,.card,.distribution-kpi,th,td')?.classList.add('metric-help-source');
      setMetric(key);
      requestAnimationFrame(() => closeRef.current?.focus());
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMetric((current) => {
        if (current) {
          triggerRef.current?.closest('.stat,.card,.distribution-kpi,th,td')?.classList.remove('metric-help-source');
          requestAnimationFrame(() => triggerRef.current?.focus());
        }
        return null;
      });
    };
    document.addEventListener('click', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      triggerRef.current?.closest('.stat,.card,.distribution-kpi,th,td')?.classList.remove('metric-help-source');
      document.removeEventListener('click', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    document.body.classList.toggle('metric-help-open', Boolean(help));
    document.body.classList.toggle('metric-help-wide', Boolean(help && expanded));
    return () => {
      document.body.classList.remove('metric-help-open', 'metric-help-wide');
    };
  }, [help, expanded]);

  if (!help) return null;
  return <>
    <button className="metric-help-scrim" aria-label="Close metric guide" onClick={close} />
    <aside className={'metric-help-drawer' + (expanded ? ' expanded' : '')} role="complementary" aria-labelledby="metric-help-title">
      <header>
        <div><span>Metric guide</span><h2 id="metric-help-title">{help.title}</h2></div>
        <div className="metric-help-actions">
          <button type="button" onClick={() => setExpanded((value) => !value)} aria-label={expanded ? 'Restore metric guide width' : 'Expand metric guide'} title={expanded ? 'Restore width' : 'Expand'}>{expanded ? '↦' : '↔'}</button>
          <button ref={closeRef} type="button" className="metric-help-close" onClick={close} aria-label="Close metric guide">×</button>
        </div>
      </header>
      {help.formula ? <div className="metric-help-formula">{help.formula}</div> : null}
      <section><span>01</span><div><h3>What it means</h3><p>{help.what}</p></div></section>
      <section><span>02</span><div><h3>How to read it</h3><p>{help.read}</p></div></section>
      <section><span>03</span><div><h3>Why it is useful</h3><p>{help.use}</p></div></section>
    </aside>
  </>;
}
