import type { OptionQuote } from '../../src/options/types';
export type Intent = 'above' | 'below' | 'inside' | 'outside';
export type Leg = OptionQuote & { side: 1 | -1; premium: number };
export type Position = { name: string; legs: Leg[]; entry: number; quantity: number; fees: number; maxLoss: number; maxProfit: number; breakevens: number[]; lower: number; upper: number };
export const intrinsic = (type: 'call' | 'put', strike: number, spot: number) => Math.max(0, type === 'call' ? spot - strike : strike - spot);
export function payoff(p: Pick<Position, 'legs' | 'entry' | 'quantity' | 'fees'>, spot: number) {
  return (p.legs.reduce((n, l) => n + l.side * intrinsic(l.type, l.strike, spot), 0) - p.entry) * p.quantity - p.fees;
}
export function buildPosition(inputs: OptionQuote[], intent: Intent, low: number, high: number, budget: number, fees: number, now: number): { position: Position | null; error: string } {
  const fail = (error: string) => ({ position: null, error });
  if (![low, high].every(v=>Number.isFinite(v)&&v>0)) return fail('Enter a positive target price to see your payoff.');
  if (![budget, fees, now].every(Number.isFinite) || budget <= 0 || fees < 0 || fees >= budget) return fail('Enter a positive loss budget larger than the total fee estimate.');
  const quotes = inputs.filter(q => Number.isFinite(q.strike) && q.strike > 0 && Number.isFinite(q.ask) && Number.isFinite(q.bid) && q.bid > 0 && q.ask >= q.bid && now-q.observedAt >= 0 && now-q.observedAt <= 180000 && (q.ask-q.bid)/((q.ask+q.bid)/2) <= .6);
  const chain = (type: 'call' | 'put') => [...new Map(quotes.filter(q=>q.type===type).sort((a,b)=>(b.ask-b.bid)-(a.ask-a.bid)).map(q=>[q.strike,q])).values()].sort((a,b)=>a.strike-b.strike);
  const calls = chain('call'), puts = chain('put');
  const nearest = (qs: OptionQuote[], value: number) => qs.reduce<OptionQuote | undefined>((best,q)=>!best || Math.abs(q.strike-value)<Math.abs(best.strike-value)?q:best,undefined);
  const legs: Leg[]=[];
  const add = (q: OptionQuote | undefined, side: 1|-1) => { if(q) legs.push({...q,side,premium:side===1?q.ask:q.bid}); };
  const viableDebit=(buy:OptionQuote,sell:OptionQuote)=>{const cost=buy.ask-sell.bid,width=Math.abs(buy.strike-sell.strike);return cost>0&&(width-cost)*(budget-fees)/cost-fees>0;};
  let lower=low, upper=high;
  if(intent==='above') {
    const sell=nearest(calls,low), candidates=sell?calls.filter(q=>q.strike<sell.strike).reverse():[];
    const buy=sell&&(candidates.find(q=>viableDebit(q,sell))??candidates.find(q=>q.ask>sell.bid));
    if(!sell || !buy) return fail('No fresh call spread at this target. Move the target or change expiry.');
    add(buy,1);add(sell,-1);lower=buy.strike;upper=sell.strike;
  } else if(intent==='below') {
    const sell=nearest(puts,low), candidates=sell?puts.filter(q=>q.strike>sell.strike):[];
    const buy=sell&&(candidates.find(q=>viableDebit(q,sell))??candidates.find(q=>q.ask>sell.bid));
    if(!sell || !buy) return fail('No fresh put spread at this target. Move the target or change expiry.');
    add(buy,1);add(sell,-1);lower=sell.strike;upper=buy.strike;
  } else {
    if(low>=high) return fail('The lower target must be below the upper target.');
    const lp=nearest(puts,low), uc=nearest(calls,high);
    const wingPut=lp && uc && puts.filter(q=>q.strike<lp.strike && calls.some(c=>c.strike>uc.strike && Math.abs((c.strike-uc.strike)-(lp.strike-q.strike))<1e-8)).at(-1);
    const wingCall=lp && uc && wingPut && calls.find(q=>Math.abs(q.strike-uc.strike-(lp.strike-wingPut.strike))<1e-8);
    if(!lp || !uc || !wingPut || !wingCall || lp.strike>=uc.strike) return fail('Four fresh strikes with equal-width wings are needed. Widen the range or change expiry.');
    const side=intent==='inside'?1:-1;
    add(wingPut,side);add(lp,side===1?-1:1);add(uc,side===1?-1:1);add(wingCall,side);lower=lp.strike;upper=uc.strike;
  }
  const entry=legs.reduce((n,l)=>n+l.side*l.premium,0);
  const strikes=[0,...new Set(legs.map(l=>l.strike))].sort((a,b)=>a-b);
  const unit={legs,entry,quantity:1,fees:0};
  const extrema=strikes.map(s=>payoff(unit,s));
  const risk=-Math.min(...extrema), reward=Math.max(...extrema);
  if(!(risk>0) || !Number.isFinite(reward)) return fail('These quotes cannot price a bounded-loss position. Refresh quotes or select another expiry.');
  const quantity=(budget-fees)/risk;
  if (!Number.isFinite(quantity) || quantity<=0 || !Number.isFinite(reward*quantity-fees)) return fail('This size cannot be calculated reliably. Use a smaller budget or refresh quotes.');
  const position: Position={name:({above:'Bull call spread',below:'Bear put spread',inside:'Iron condor',outside:'Reverse iron condor'})[intent],legs,entry,quantity,fees,maxLoss:budget,maxProfit:reward*quantity-fees,breakevens:[],lower,upper};
  for(let i=1;i<strikes.length;i++) { const a=strikes[i-1]!, b=strikes[i]!, pa=payoff(position,a), pb=payoff(position,b); if(pa===0) position.breakevens.push(a); if(pa*pb<0) position.breakevens.push(a+(b-a)*(-pa)/(pb-pa)); if(i===strikes.length-1 && pb===0) position.breakevens.push(b); }
  position.breakevens=[...new Set(position.breakevens)];
  return {position,error:''};
}
