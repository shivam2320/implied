import Link from 'next/link';
import localFont from 'next/font/local';
import Arrow from './Arrow';
import MarketField from './MarketField';
import PlatformPreview from './PlatformPreview';
import RepricingModel from './RepricingModel';
import s from './landing.module.css';

const sans = localFont({ src: [
  { path: '../../public/fonts/inter-tight-regular.ttf', weight: '400', style: 'normal' },
  { path: '../../public/fonts/inter-tight-bold.ttf', weight: '700', style: 'normal' },
], variable: '--landing-sans', display: 'swap' });
const mono = localFont({ src: '../../public/fonts/ibm-plex-mono.ttf', weight: '400', variable: '--landing-mono', display: 'swap' });
const contact = 'https://x.com/implied_live';
const appUrl = process.env.NODE_ENV === 'production' ? 'https://app.implied.live' : '/dashboard';

const metrics = [
  { name: 'ATM implied vol', value: '52.4', unit: '%', detail: '30D · annualised', points: '0,35 15,33 29,34 44,29 59,31 74,25 89,28 104,21 119,26 134,23 149,18 165,20 180,15', color: '#16cdb6' },
  { name: '25Δ risk reversal', value: '−3.2', unit: 'vol pts', detail: '30D · call IV − put IV', points: '0,30 15,27 29,29 44,22 59,24 74,20 89,28 104,31 119,28 134,33 149,35 165,31 180,30', color: '#ff4b22' },
  { name: 'Term spread', value: '+4.6', unit: 'vol pts', detail: '90D ATM IV − 30D ATM IV', points: '0,35 15,32 29,34 44,29 59,29 74,26 89,29 104,24 119,22 134,24 149,19 165,20 180,16', color: '#16cdb6' },
  { name: 'Downside tail', value: '8.7', unit: '%', detail: '30D · P(return ≤ −15%)', points: '0,31 15,30 29,32 44,25 59,28 74,29 89,33 104,35 119,33 134,28 149,24 165,19 180,17', color: '#ff4b22' },
];

function Wordmark() { return <span className={s.wordmark}>IMPLIED<span className={s.wordmarkPeriod}>.</span></span>; }

export default function LandingPage() {
  return (
    <div className={`${s.landing} ${sans.variable} ${mono.variable}`}>
      <a className={s.skipLink} href="#main">Skip to content</a>
      <header className={s.header}>
        <Link href="/" className={s.brandLink} aria-label="Implied home"><Wordmark /></Link>
        <nav className={s.navigation} aria-label="Main navigation">
          <a href="#perspective">Observations</a><a href="#approach">Approach</a><a href="#platform">Platform</a><a href="#contact">Contact</a>
        </nav>
        <Link href={appUrl} className={`${s.button} ${s.orange} ${s.headerButton}`}>Open platform <Arrow /></Link>
      </header>
      <main id="main" className={s.main}>
        <section className={s.hero} aria-labelledby="hero-title">
          <MarketField />
          <div className={s.heroCopy}>
            <h1 id="hero-title">See the odds<br />behind crypto<br />markets.</h1>
            <p className={s.heroDescription}>Prediction markets and crypto options.<br className={s.desktopBreak} /> One perspective on probability, volatility and risk.</p>
            <div className={s.heroActions}>
              <a href={contact} target="_blank" rel="noopener noreferrer" className={`${s.button} ${s.white}`}>Let’s talk markets <Arrow /></a>
              <Link className={s.quietLink} href={appUrl}>Explore Implied <Arrow /></Link>
            </div>
          </div>
        </section>
        <section id="perspective" className={s.metricsSection} aria-labelledby="metrics-title">
          <div className={s.sectionMeta}>
            <h2 id="metrics-title" className={s.eyebrow}>Market structure, in numbers.</h2>
            <span className={s.snapshotLabel}>BTC <span>/</span> Example snapshot</span>
          </div>
          <div className={s.metrics}>
            {metrics.map(metric => (
              <div className={s.metric} key={metric.name}>
                <h3>{metric.name}</h3>
                <p className={s.metricValue}>{metric.value}<span className={metric.unit === '%' ? s.percent : s.metricUnit}>{metric.unit}</span></p>
                <p className={s.metricDetail}>{metric.detail}</p>
                <svg viewBox="0 0 182 44" preserveAspectRatio="none" aria-hidden="true">
                  <polyline points={metric.points} stroke={metric.color} strokeOpacity=".55" strokeWidth="1" fill="none" />
                  <circle cx="180" cy={metric.points.split(' ').at(-1)?.split(',')[1]} r="2.7" fill={metric.color} />
                </svg>
              </div>
            ))}
          </div>
          <div className={s.marketChanges} aria-labelledby="changes-title">
            <div className={s.changesHeading}>
              <h2 id="changes-title">What changed<br />in the market?</h2>
              <p>Same market. Same expiry.<br />A different view of risk.</p>
            </div>
            <RepricingModel />
          </div>
        </section>
        <section id="approach" className={s.platformSection} aria-labelledby="approach-title">
          <h2 id="approach-title">From market prices<br />to a market view.</h2>
          <div className={s.methodGrid}>
            <div className={s.methodStep}>
              <h3>Observe <Arrow diagonal={false} /></h3>
              <div className={s.quoteTable}><span>INPUT</span><span>CONTEXT</span><strong>Market price</strong><span>Bid / ask</span><strong>Probability</strong><span>Threshold / expiry</span><strong>Liquidity</strong><span>Depth / spread</span></div>
              <p>Read prices with their trading conditions.</p>
            </div>
            <div className={s.methodStep}>
              <h3>Model <Arrow diagonal={false} /></h3>
              <div className={s.modelSequence}><span>Market observations</span><i /><strong>Implied distribution</strong><i /><span>Probability · Range · Tails</span></div>
              <p>Make assumptions and uncertainty explicit.</p>
            </div>
            <div className={s.methodStep}>
              <h3>Interpret <Arrow diagonal={false} /></h3>
              <div className={s.interpretRows}><div><span>LEVEL</span><strong>What is priced in?</strong></div><div><span>ASYMMETRY</span><strong>Where does risk sit?</strong></div><div><span>REPRICING</span><strong>What has changed?</strong></div></div>
              <p>Compare like-for-like markets and horizons.</p>
            </div>
          </div>
        </section>
        <section id="platform" className={s.platformSection} aria-labelledby="platform-title">
          <p className={s.eyebrow}>The platform</p>
          <h2 id="platform-title">Models, open to inspection.</h2>
          <div className={s.platformBody}>
            <div className={s.platformCopy}>
              <p>Market-implied probabilities,<br />positioning and repricing.</p>
              <Link href={appUrl} className={s.textLink}>Open platform <Arrow /></Link>
              <span className={s.sourceNote}>Prediction markets + options · Polymarket, Deribit and Delta Exchange.</span>
            </div>
            <PlatformPreview />
          </div>
        </section>
        <section id="focus" className={s.platformSection} aria-labelledby="focus-title">
          <h2 id="focus-title">Questions we work on.</h2>
          <div className={s.focusRows}>
            <div><h3>Probability <span>↔</span> Price</h3><p>How do event probabilities relate to market pricing?</p><span className={s.focusTag}>CROSS-MARKET</span></div>
            <div><h3>Volatility <span>↔</span> Tails</h3><p>What does headline volatility miss about asymmetric outcomes?</p><span className={s.focusTag}>DISTRIBUTIONS</span></div>
            <div><h3>Time <span>↔</span> Repricing</h3><p>How do expectations shift across expiries and around events?</p><span className={s.focusTag}>MARKET STRUCTURE</span></div>
          </div>
        </section>
        <section id="contact" className={s.contactSection} aria-labelledby="contact-title">
          <div>
            <p className={s.eyebrow}>Let’s compare views.</p>
            <h2 id="contact-title">Pricing. Volatility.<br />Market structure.</h2>
          </div>
          <div className={s.contactCopy}>
            <a href={contact} target="_blank" rel="noopener noreferrer" className={`${s.button} ${s.orange}`}>Get in touch <Arrow /></a>
            <a href={contact} target="_blank" rel="noopener noreferrer" className={s.socialHandle}>@implied_live on X</a>
          </div>
        </section>
      </main>
      <footer className={s.footer}><Link href="/" aria-label="Implied home"><Wordmark /></Link><span>Prediction markets <b>/</b> Options <b>/</b> Probability</span></footer>
    </div>
  );
}
