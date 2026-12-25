'use client';
import Link from 'next/link';
import { useId, useState } from 'react';
import { mixtureCdf } from '@/lib/scenario';
import Icon from '../research/Icon';
import { useTheme } from '../research/ThemeProvider';
import s from './ResearchLanding.module.css';

const contact = 'https://x.com/implied_live';
const appUrl = process.env.NODE_ENV === 'production' ? 'https://app.implied.live' : '/dashboard';
function Brand() { return <span className="product-brand">Implied<span className="brand-dot">.</span></span>; }

function RiskSurface() {
  const id = useId();
  return <div className={s.surface} aria-label="Abstract options surface illustration, not market data"><svg viewBox="0 0 900 600" fill="none" aria-hidden="true"><defs><linearGradient id={id} x1="120" y1="520" x2="730" y2="80" gradientUnits="userSpaceOnUse"><stop stopColor="#ff7730" stopOpacity=".03" /><stop offset=".58" stopColor="#ffad6d" stopOpacity=".7" /><stop offset="1" stopColor="#ff7330" stopOpacity=".14" /></linearGradient><radialGradient id={`${id}-glow`}><stop stopColor="#ff914b" stopOpacity=".23" /><stop offset="1" stopColor="#ff914b" stopOpacity="0" /></radialGradient></defs><ellipse cx="540" cy="290" rx="310" ry="220" fill={`url(#${id}-glow)`} />
    {Array.from({ length: 16 }, (_, i) => <path key={`a${i}`} d={`M${20 + i * 8} ${510 + i * 3} C${200 + i * 4} ${510 + i * 2}, ${285 + i * 8} ${230 + i * 8}, ${420 + i * 9} ${200 + i * 5} S${660 + i * 7} ${410 - i * 4}, ${890 + i * 4} ${70 + i * 12}`} stroke={`url(#${id})`} strokeWidth={i === 8 ? 2 : .8} />)}
    {Array.from({ length: 14 }, (_, i) => <path key={`b${i}`} d={`M${75 + i * 55} ${540 - i * 13} C${240 + i * 24} ${500 - i * 22},${250 + i * 28} ${335 - i * 18},${410 + i * 34} ${220 - i * 9}`} stroke="#f0c6a5" strokeOpacity=".15" strokeWidth=".65" />)}
    <path d="M75 530C260 510 310 265 460 237S700 406 890 157" stroke="#ffb57b" strokeWidth="2" />
    <g transform="translate(460 237)"><circle r="19" stroke="#ff9e59" strokeOpacity=".25" /><circle r="10" stroke="#ff9e59" strokeOpacity=".65" /><circle r="4" fill="#ffac70" /><path d="M0 22v110" stroke="#ffb57b" strokeDasharray="3 5" strokeOpacity=".5" /></g>
  </svg><div className={s.surfaceCaption}><span><i />Market-implied risk</span><span>Probability / volatility / evidence</span></div></div>;
}

function OutcomeDemo() {
  const [threshold, setThreshold] = useState(90), id = useId();
  const models = [{ mu: Math.log(98), sigma: .22 }, { mu: Math.log(94), sigma: .24 }];
  const probs = models.map(m => mixtureCdf(threshold, { mu1: m.mu, mu2: m.mu, sigma1: m.sigma, sigma2: m.sigma, lambda: 1 }));
  const x = (n: number) => 42 + (n - 40) / 120 * 610;
  const y = (n: number, m: typeof models[0]) => 242 - 8500 * Math.exp(-.5 * ((Math.log(n) - m.mu) / m.sigma) ** 2) / (n * m.sigma * Math.sqrt(2 * Math.PI));
  const curve = (m: typeof models[0], end = 160) => Array.from({ length: Math.round((end - 40) * 2) + 1 }, (_, i) => { const n = 40 + i / 2; return `${i ? 'L' : 'M'}${x(n).toFixed(3)},${y(n, m).toFixed(3)}`; }).join(' ');
  return <div className={s.demo}>
    <header><div><span className={s.demoBadge}>Interactive example</span><h3>Same outcome. Different pricing.</h3></div><span className={s.demoLabel}>Synthetic distributions · not market data</span></header>
    <div className={s.demoGrid}><div className={s.demoChart}><div className={s.legend}><span><i />Reference</span><span><i />Current</span></div><svg viewBox="0 0 690 280" role="img" aria-label={`Synthetic terminal-price distributions. Probability at or below $${threshold}k: ${(probs[0] * 100).toFixed(1)}% reference and ${(probs[1] * 100).toFixed(1)}% current.`}><defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#ff863c" stopOpacity=".45" /><stop offset="1" stopColor="#ff863c" stopOpacity=".04" /></linearGradient></defs>{[65, 125, 185, 242].map(v => <line key={v} x1="42" x2="652" y1={v} y2={v} stroke="var(--ui-line)" strokeDasharray="3 5" />)}<path d={`${curve(models[1], threshold)}L${x(threshold)},242L42,242Z`} fill={`url(#${id})`} />{models.map((m, i) => <path key={i} d={curve(m)} fill="none" stroke={i ? 'var(--ui-orange)' : 'var(--ui-muted)'} strokeWidth={i ? 2.5 : 1.5} strokeDasharray={i ? undefined : '4 5'} />)}<line x1={x(threshold)} x2={x(threshold)} y1="28" y2="242" stroke="var(--ui-orange)" strokeDasharray="3 5" /><text x={x(threshold)} y="20" textAnchor="middle">${threshold}k</text>{[60, 80, 100, 120, 140, 160].map(n => <text key={n} x={x(n)} y="270" textAnchor="middle">${n}k</text>)}</svg><div className={s.thresholds}><span>BTC at or below</span>{[75, 90, 100].map(n => <button aria-pressed={threshold === n} key={n} onClick={() => setThreshold(n)}>${n}k</button>)}</div></div>
      <div className={s.demoReading}><span>Probability at settlement</span><div className={s.probabilities}><span>{(probs[0] * 100).toFixed(1)}<small>%</small></span><Icon name="arrow" size={22} /><strong>{(probs[1] * 100).toFixed(1)}<small>%</small></strong></div><div className={s.delta}><span>{((probs[1] - probs[0]) * 100) > 0 ? '+' : ''}{((probs[1] - probs[0]) * 100).toFixed(1)} pp</span><span>Change in pricing</span></div><div className={s.demoEvidence}><Icon name="check" size={15} /><span>Fixed price level</span><Icon name="check" size={15} /><span>Same settlement</span><Icon name="check" size={15} /><span>Inspectable inputs</span></div><p>Options-implied pricing is not a forecast of what will happen.</p></div>
    </div>
  </div>;
}

export default function LandingPage() {
  const { theme, setTheme } = useTheme();
  return <div className={`product ${s.landing}`}>
    <a className="product-skip" href="#landing-main">Skip to content</a>
    <header className={s.header}><Link href="/" aria-label="Implied home"><Brand /></Link><nav aria-label="Main navigation"><a href="#research">Research</a><a href="#workflow">How it works</a><a href="#contact">Contact</a></nav><div className={s.headerActions}><button className="icon-button" aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`} onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}><Icon name={theme === 'dark' ? 'sun' : 'moon'} size={17} /></button><Link className="secondary-button" href={appUrl}>Open workspace<Icon name="arrow" size={16} /></Link></div></header>
    <main id="landing-main" className={s.main}>
      <section className={s.hero}><div className={s.heroCopy}><div className={s.heroLabel}><span />Market-implied intelligence</div><h1>See risk.<br />Read the shift.<br /><em>Back it up.</em></h1><p>Read how risk is priced in prediction markets and across options exchanges. The evidence behind your next research note.</p><div className={s.heroActions}><Link className="primary-button" href={appUrl}>Explore Implied<Icon name="arrow" size={17} /></Link><a href={contact} target="_blank" rel="noopener noreferrer">Talk research<Icon name="arrow" size={15} /></a></div></div><RiskSurface /><div className={s.heroFoot}><span>Prediction markets</span><span>Options exchanges</span><span>Point-in-time evidence</span></div></section>
      <section id="research" className={s.research}><div className={s.sectionTitle}><h2>What changed<br />in Bitcoin risk?</h2><p>One price level. One settlement.<br />Compare the market’s pricing, not different questions.</p></div><OutcomeDemo /></section>
      <section id="workflow" className={s.workflow}><div className={s.sectionTitle}><h2>From observation<br />to publication.</h2><Link className="text-button" href={appUrl}>Inside the workspace<Icon name="arrow" size={17} /></Link></div><div className={s.steps}>
        <article><span className={s.stepIcon}><Icon name="chart" size={23} /></span><span className={s.stepNumber}>01</span><h3>Compare</h3><p>Hold the outcome fixed. See how its implied probability changed between two report cutoffs.</p><div className={s.stepVisual}><span>Reference</span><Icon name="arrow" size={18} /><span>Current</span></div></article>
        <article><span className={s.stepIcon}><Icon name="overview" size={23} /></span><span className={s.stepNumber}>02</span><h3>Inspect</h3><p>Put the change beside spot and volatility. Open the timestamps, inputs and quality checks.</p><div className={s.stepVisual}><span>Spot</span><span>Volatility</span><span>Skew</span></div></article>
        <article><span className={s.stepIcon}><Icon name="file" size={23} /></span><span className={s.stepNumber}>03</span><h3>Publish</h3><p>Save the original finding. Export a note and evidence another analyst can reproduce.</p><div className={s.stepVisual}><span>Note</span><span>CSV</span><span>Evidence JSON</span></div></article>
      </div></section>
      <section id="contact" className={s.contact}><div><span className={s.contactLabel}>For your next research note</span><h2>Bring a question.<br />Leave with evidence.</h2><p>Start with a real task from your desk’s workflow.</p></div><a className="primary-button" href={contact} target="_blank" rel="noopener noreferrer">Discuss a research pilot<Icon name="arrow" size={17} /></a><div className={s.contactGlow} aria-hidden="true" /></section>
    </main>
    <footer className={s.footer}><Link href="/" aria-label="Implied home"><Brand /></Link><span>Market pricing. Clearly evidenced.</span><small>Market-implied probabilities, not forecasts.</small></footer>
  </div>;
}
