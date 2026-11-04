'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import s from './landing.module.css';

const views = ['Distribution', 'Positioning', 'Repricing'] as const;
const heat = Array.from({ length: 7 }, (_, row) => Array.from({ length: 20 }, (_, col) => {
  const value = Math.sin(col * .22 - row * .31 - .8) * .65 + (col - 10) * .045;
  const alpha = Math.min(.8, .07 + Math.abs(value) * .6);
  return value > 0 ? `rgba(255,75,34,${alpha})` : `rgba(14,190,170,${alpha})`;
}));

export default function PlatformPreview() {
  const [selected, setSelected] = useState(2);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    if (event.key === 'ArrowRight') next = (index + 1) % views.length;
    else if (event.key === 'ArrowLeft') next = (index + views.length - 1) % views.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = views.length - 1;
    else return;
    event.preventDefault();
    setSelected(next);
    tabs.current[next]?.focus();
  }

  return (
    <div className={s.preview}>
      <div className={s.previewTabs} role="tablist" aria-label="Preview platform views">
        {views.map((view, i) => (
          <button key={view} type="button" ref={el => { tabs.current[i] = el; }} role="tab" id={`preview-tab-${i}`} aria-selected={selected === i} aria-controls="platform-preview-panel" tabIndex={selected === i ? 0 : -1} onClick={() => setSelected(i)} onKeyDown={event => navigate(event, i)}>{view}</button>
        ))}
      </div>
      <div id="platform-preview-panel" role="tabpanel" tabIndex={0} aria-labelledby={`preview-tab-${selected}`} className={s.previewPanel}>
        <svg viewBox="0 0 620 194" role="img" aria-label={selected === 2 ? 'Example repricing heatmap across thresholds and expiries' : selected === 1 ? 'Example positioning comparison by market cohort' : 'Example current and prior outcome distributions'}>
          {selected === 2 ? (
            <>
              {heat.map((row, y) => <g key={y}>
                <rect x="0" y={20 + y * 23} width={28 + (y % 3) * 7} height="5" fill="#5f6669" opacity=".6" />
                {row.map((fill, x) => <rect key={x} x={63 + x * 27.7} y={12 + y * 23} width="26.7" height="22" fill={fill} />)}
              </g>)}
            </>
          ) : selected === 1 ? (
            <>
              <line x1="305" y1="10" x2="305" y2="180" stroke="#343939" />
              {[.35, .7, .53, .83, .46, .62].map((value, i) => <g key={i}>
                <rect x="0" y={23 + i * 27} width="36" height="5" fill="#5f6669" />
                <rect x={305 - value * 230} y={17 + i * 27} width={value * 230} height="14" fill="#13baa6" opacity={.35 + value * .5} />
                <rect x="307" y={17 + i * 27} width={(1 - value) * 280} height="14" fill="#ff4b22" opacity=".65" />
              </g>)}
            </>
          ) : (
            <>
              {[45, 90, 135, 180].map(y => <line key={y} x1="10" y1={y} x2="615" y2={y} stroke="#1b2222" />)}
              <path d="M10 180 C110 180 143 160 198 100 S270 18 309 68 S383 174 615 180" fill="none" stroke="#ff4b22" strokeWidth="2" />
              <path d="M10 180 C155 180 220 157 280 98 S352 54 401 101 S472 176 615 180" fill="none" stroke="#16c9b4" strokeWidth="1.5" />
            </>
          )}
        </svg>
        <div className={s.previewFoot}><span>Interface preview · example data</span><span>BTC / {views[selected]}</span></div>
      </div>
    </div>
  );
}
