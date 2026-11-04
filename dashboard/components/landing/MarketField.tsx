'use client';

import { useState } from 'react';
import s from './landing.module.css';

const lenses = [
  { name: 'Volatility', path: 'M20 474 C210 458 279 389 379 273 S499 162 560 179 S691 257 821 193 S926 126 990 91', point: [560, 179] },
  { name: 'Skew', path: 'M20 474 C185 483 293 427 400 301 S511 150 590 145 S734 218 835 194 S935 124 990 91', point: [590, 145] },
  { name: 'Term', path: 'M20 474 C179 471 271 416 375 323 S529 217 630 187 S816 113 990 91', point: [630, 187] },
];

export default function MarketField() {
  const [lens, setLens] = useState(0);
  const active = lenses[lens];

  return (
    <div className={s.field}>
      <svg className={s.surface} viewBox="0 0 1000 650" fill="none" aria-hidden="true">
        <defs>
          <linearGradient id="field-fill" x1="400" y1="200" x2="670" y2="610" gradientUnits="userSpaceOnUse">
            <stop stopColor="#18d7c1" stopOpacity=".055" />
            <stop offset="1" stopColor="#18d7c1" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="field-line" x1="0" y1="600" x2="930" y2="100" gradientUnits="userSpaceOnUse">
            <stop stopColor="#18d7c1" stopOpacity=".4" />
            <stop offset=".65" stopColor="#18d7c1" stopOpacity=".2" />
            <stop offset="1" stopColor="#23768b" stopOpacity=".4" />
          </linearGradient>
        </defs>
        <path d="M0 574 C240 546 294 461 442 317 S724 129 1000 104 L1000 210 C692 249 582 399 440 502 S180 632 0 650Z" fill="url(#field-fill)" />
        {Array.from({ length: 9 }, (_, i) => (
          <path key={`h-${i}`} d={`M0 ${504 + i * 19} C${230 + i * 5} ${468 + i * 23} ${284 + i * 13} ${327 + i * 25} ${442 + i * 18} ${206 + i * 26} S800 ${38 + i * 23} 1000 ${32 + i * 24}`} stroke="url(#field-line)" strokeWidth=".7" />
        ))}
        {Array.from({ length: 9 }, (_, i) => (
          <path key={`v-${i}`} d={`M${80 + i * 112} 660 C${120 + i * 78} 463 ${277 + i * 57} ${144 + i * 7} ${810 + i * 24} ${56 + i * 17}`} stroke="#78958e" strokeOpacity=".16" strokeWidth=".7" />
        ))}
        <path className={s.tealCurve} d="M0 574 C240 546 294 461 442 317 S724 129 1000 104" stroke="#16d4bf" strokeWidth="2.1" />
        <path key={active.name} className={s.selectedCurve} d={active.path} stroke="#ff4b22" strokeWidth="2.4" pathLength="1" />
        <g className={s.fieldPoint} transform={`translate(${active.point[0]} ${active.point[1]})`}>
          <circle r="14" stroke="#ff4b22" strokeOpacity=".48" />
          <circle r="5" fill="#ff4b22" />
        </g>
      </svg>
      <aside className={s.researchPanel} aria-label="Research direction">
        <p className={s.researchLabel}>Research direction</p>
        <div className={s.lensButtons} role="group" aria-label="Select a research lens">
          {lenses.map(({ name }, i) => (
            <button key={name} type="button" aria-pressed={lens === i} onClick={() => setLens(i)}>{name}</button>
          ))}
        </div>
        <p className={s.researchCaption}>Crypto options market structure</p>
      </aside>
    </div>
  );
}
