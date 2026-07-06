// Shared formatters + label humanizers (ported from the static dashboard).

export const ASSETS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE'];

export const num = (x: any, d = 2): string =>
  x == null || Number.isNaN(x) ? '—' : Number(x).toLocaleString(undefined, { maximumFractionDigits: d });

export function usd(x: any): string {
  if (x == null) return '—';
  const a = Math.abs(x);
  if (a >= 1000) return '$' + Number(x).toLocaleString(undefined, { maximumFractionDigits: 0 });
  if (a >= 1) return '$' + num(x, 2);
  return '$' + num(x, 6);
}

export const pct = (x: any, d = 2): string => (x == null ? '—' : (x >= 0 ? '+' : '') + num(x, d) + '%');
export const cls = (x: any): string => (x == null ? 'muted' : x > 0 ? 'green' : x < 0 ? 'red' : 'muted');

export function sigClass(s: any): 'up' | 'down' | 'flat' {
  if (!s) return 'flat';
  s = String(s).toLowerCase();
  if (/bull|up|undervalue|risk_on|expansion/.test(s)) return 'up';
  if (/bear|down|overvalue|risk_off/.test(s)) return 'down';
  return 'flat';
}

const LABELS: Record<string, string> = {
  STRONGLY_BULLISH: 'Strongly Bullish', BULLISH: 'Bullish', NEUTRAL: 'Neutral', BEARISH: 'Bearish', STRONGLY_BEARISH: 'Strongly Bearish',
  RISK_ON: 'Risk On', RISK_OFF: 'Risk Off', LIQUIDITY_EXPANSION: 'Liquidity Expansion', LIQUIDITY_CONTRACTION: 'Liquidity Contraction',
  REGULATORY_OPTIMISM: 'Regulatory Optimism', REGULATORY_FEAR: 'Regulatory Fear',
  VERY_LOW: 'Very Low', LOW: 'Low', NORMAL: 'Normal', MODERATE: 'Moderate', ELEVATED: 'Elevated', HIGH: 'High', EXTREME: 'Extreme',
  EXPANSION: 'Expanding', COMPRESSION: 'Compressing', STABLE: 'Stable',
  UPSIDE: 'Upside', DOWNSIDE: 'Downside', BALANCED: 'Balanced',
  SMART_BULLISH_DIVERGENCE: 'Smart Money Bullish', SMART_BEARISH_DIVERGENCE: 'Smart Money Bearish', ALIGNED: 'Aligned',
  BULLISH_DIVERGENCE: 'Bullish Divergence', BEARISH_DIVERGENCE: 'Bearish Divergence',
  VOLATILITY_EXPANSION: 'Volatility Expansion', VOLATILITY_COMPRESSION: 'Volatility Compression',
  BREAKOUT_MOMENTUM: 'Breakout Momentum', NARRATIVE_ACCELERATION: 'Narrative Acceleration',
  PM_BULLISH_SPOT_FLAT: 'Markets bullish · spot flat', PM_BULLISH_SPOT_FALLING: 'Markets bullish · spot falling',
  PM_BEARISH_SPOT_FLAT: 'Markets bearish · spot flat', PM_BEARISH_SPOT_RISING: 'Markets bearish · spot rising',
  SMART_MONEY_BULLISH: 'Smart money loading up', SMART_MONEY_BEARISH: 'Smart money selling',
  NARRATIVE_AHEAD_OF_SPOT: 'Narrative ahead of spot',
  'market.updated': 'Market update', 'signal.created': 'New signal', 'volatility.changed': 'Volatility regime',
  'narrative.shifted': 'Narrative shift', 'regime.changed': 'Regime change', 'distribution.shifted': 'Distribution shift',
  decent: 'Decent', strong: 'Strong', very_strong: 'Very Strong',
};

export function hz(s: any): string {
  if (s == null || s === '') return '—';
  const k = String(s);
  if (LABELS[k]) return LABELS[k];
  if (LABELS[k.toUpperCase()]) return LABELS[k.toUpperCase()];
  return k.toLowerCase().replace(/[._]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function band(x: any): string {
  if (x == null) return '—';
  if (x < 25) return 'Weak';
  if (x < 50) return 'Moderate';
  if (x < 75) return 'Strong';
  return 'Very Strong';
}
