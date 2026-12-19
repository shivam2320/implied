import {BrowserProvider,type Eip1193Provider} from 'ethers';
import {intrinsic,type Position} from './trade';
export type Market={symbol:string;asset_kind:string;base_currency:string;quote_currency:string;settlement_currency:string;expiry_at:number;open_at:number;strike_price:string;option_type:string;trading_mode:string;order_size_increment:string;max_order_size:string;fee_config:{api_fee:{taker_fee:{fee:string;fee_cap:string}}}};
export type WireLeg={market:string;side:'BUY'|'SELL';ratio:'1'};
export type Package={legs:WireLeg[];quantity:string;position:Position;expiry:string;budget:number;feeReserve:number;label:string};
export type Session={wallet:string;account:string;token:string;until:number;provider:BrowserProvider;injected:Eip1193Provider};
export type Rfq={id:string;state:string;expires_at:number;filled_quantity?:string;quantity:string;legs:WireLeg[];closed_reason?:string};
export async function rpc<T>(path:string,method='GET',body?:object,token?:string,auth?:object):Promise<T>{
 const r=await fetch('/api/paradex',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({path,method,body,token,auth}),cache:'no-store'});const d=await r.json();if(!r.ok||d.error)throw Error(d.message||d.error||`Paradex HTTP ${r.status}`);return d as T;
}
export function siwe(wallet:string,nonce:string,now:number){return `app.paradex.trade wants you to sign in with your Ethereum account:\n${wallet}\n\nParadex Auth\n\nURI: https://app.paradex.trade\nVersion: 1\nChain ID: 1\nNonce: ${nonce}\nIssued At: ${new Date(now).toISOString()}\nExpiration Time: ${new Date(now+300000).toISOString()}`;}
export async function authenticate(injected:Eip1193Provider):Promise<Session>{
 const provider=new BrowserProvider(injected);await provider.send('eth_requestAccounts',[]);await provider.send('wallet_switchEthereumChain',[{chainId:'0x1'}]);const signer=await provider.getSigner(),wallet=await signer.getAddress();
 const account=await rpc<{address:string;exists:boolean;account_signer_type:string}>(`onboarding?account_signer_type=eip191&eth_address=${wallet}`);
 if(!account.exists||account.account_signer_type!=='eip191'||!/^0x[\da-f]{1,64}$/i.test(account.address))throw Error('An existing EVM Paradex account is required. Set up and fund it on Paradex first. Legacy Starknet accounts are not supported by this wallet flow.');
 const now=Date.now(),message=siwe(wallet,crypto.randomUUID().replace(/-/g,''),now),signature=await signer.signMessage(message);
 const result=await rpc<{jwt_token:string}>('v2/auth','POST',{},undefined,{account:account.address,signature,message:btoa(message)});
 if(!result.jwt_token)throw Error('Paradex did not return a session.');
 return {wallet,account:account.address,token:result.jwt_token,until:now+240000,provider,injected};
}
export async function assertSession(s:Session){const accounts=await s.provider.send('eth_accounts',[]) as string[];if(Date.now()>=s.until||accounts[0]?.toLowerCase()!==s.wallet.toLowerCase()||await s.provider.send('eth_chainId',[])!=='0x1')throw Error('Wallet changed or session expired. Reconnect before continuing.');}
const scale=1000000000000n;
export function fixed(s:string){if(!/^-?\d+(\.\d{1,12})?$/.test(s))throw Error('Invalid decimal precision.');const negative=s.startsWith('-'),[a,b='']=s.replace('-','').split('.');return (BigInt(a!)*scale+BigInt(b.padEnd(12,'0')))*(negative?-1n:1n);}
const gcd=(a:bigint,b:bigint):bigint=>b?gcd(b,a%b):a;
const dec=(v:bigint)=>`${v/scale}.${String(v%scale).padStart(12,'0')}`.replace(/\.?0+$/,'');
export function prepare(p:Position,markets:Market[],grids:Array<{symbol:string;venue_size_increment:string}>,expiry:string,budget:number,feeReserve:number):Package{
 if(!Number.isFinite(budget)||!Number.isFinite(feeReserve)||feeReserve<0||budget<=feeReserve)throw Error('Fee reserve must be below your loss budget.');
 let step=1n;
 for(const l of p.legs){const m=markets.find(m=>m.symbol===l.instrument),g=grids.find(g=>g.symbol===l.instrument);
  if(!m||m.asset_kind!=='OPTION'||m.base_currency!=='BTC'||m.quote_currency!=='USD'||m.settlement_currency!=='USDC'||m.trading_mode!=='STANDARD'||m.expiry_at!==Date.parse(expiry)||m.expiry_at-Date.now()<=1800000||m.open_at>Date.now()||Number(m.strike_price)!==l.strike||m.option_type!==(l.type==='call'?'CALL':'PUT'))throw Error('Instrument or settlement does not match this position.');
  for(const grid of [m.order_size_increment,g?.venue_size_increment??'']){const v=fixed(grid);if(v<=0n)throw Error('RFQ size grid unavailable.');step=step/gcd(step,v)*v;}
 }
 const q=fixed((p.quantity*(budget-feeReserve)/(p.maxLoss-p.fees)).toFixed(12))/step*step;
 if(q<=0n)throw Error('Budget is too small for Paradex’s contract increments.');
 for(const m of markets.filter(m=>p.legs.some(l=>l.instrument===m.symbol)))if(q>fixed(m.max_order_size))throw Error('Size exceeds the venue limit.');
 return {position:p,legs:p.legs.map(l=>({market:l.instrument,side:l.side===1?'BUY':'SELL',ratio:'1'})),quantity:dec(q),expiry,budget,feeReserve,label:`implied-${crypto.randomUUID()}`};
}
export function validateRfq(r:Rfq,p:Package){
 if(!r.id||r.state!=='OPEN'||!Number.isFinite(r.expires_at)||r.expires_at<=Date.now()||fixed(r.quantity)!==fixed(p.quantity)||r.filled_quantity===undefined||fixed(r.filled_quantity)!==0n||r.legs.length!==p.legs.length)throw Error('RFQ is expired, already traded, or does not match this package.');
 const unique=new Set(r.legs.map(l=>l.market));if(unique.size!==p.legs.length||r.legs.some(l=>!p.legs.some(w=>w.market===l.market&&w.side===l.side)||fixed(l.ratio)!==scale||'price' in l))throw Error('RFQ legs differ from your reviewed position.');
}
export type Bbo={rfq_id:string;created_at:number;best_executable_ask_price?:string;best_executable_ask_quantity?:string};
export function review(p:Package,r:Rfq,b:Bbo){validateRfq(r,p);
 if(b.rfq_id!==r.id||!Number.isFinite(b.created_at)||Date.now()-b.created_at>15000||b.created_at>Date.now()+1000||b.best_executable_ask_price===undefined||b.best_executable_ask_quantity===undefined||fixed(b.best_executable_ask_quantity)<fixed(p.quantity))throw Error('No fresh maker quote for the full package.');
 const price=fixed(b.best_executable_ask_price),q=fixed(p.quantity),strikes=[0,...p.position.legs.map(l=>l.strike)];
 if(p.position.legs.filter(l=>l.type==='call').reduce((n,l)=>n+l.side,0)!==0)throw Error('Unbounded payoff is not supported.');
 const values=strikes.map(s=>(p.position.legs.reduce((n,l)=>n+BigInt(l.side)*fixed(intrinsic(l.type,l.strike,s).toFixed(12)),0n)-price)*q);
 const reserve=fixed(p.feeReserve.toFixed(12))*scale,min=values.reduce((a,b)=>a<b?a:b),max=values.reduce((a,b)=>a>b?a:b);
 const loss=-min+reserve;if(loss<=0n||loss>fixed(p.budget.toFixed(12))*scale)throw Error('Maker price exceeds your loss budget including the fee reserve.');
 return {price:b.best_executable_ask_price,entry:Number(price*q)/1e24,maxLoss:Number(loss)/1e24,maxProfit:Number(max-reserve)/1e24};
}
/** Conservative entry-fee estimate: ignore premium fee cap; no fee-free UI assumption. */
export function entryFee(markets:Market[],quantity:string,spot:number,accountRate=0){if(!Number.isFinite(spot)||spot<=0)throw Error('Fresh underlying price required.');return markets.reduce((sum,m)=>{const rate=Math.max(accountRate,Number(m.fee_config?.api_fee?.taker_fee?.fee));if(!Number.isFinite(rate)||rate<0||rate>1)throw Error('API fee schedule unavailable.');return sum+rate*spot*Number(quantity);},0);}

export async function findRfq(read:<T>(path:string)=>Promise<T>,id:string):Promise<Rfq>{
 let cursor:string|null=null;
 for(let page=0;page<20;page++){
  const result:{results:Rfq[];next:string|null}=await read(`rfqs?page_size=1000${cursor?`&cursor=${encodeURIComponent(cursor)}`:''}`);
  const match=result.results.find(r=>r.id===id);if(match)return match;
  cursor=result.next;if(!cursor)break;
 }
 throw Error('RFQ not found in account history. Check Paradex before retrying.');
}
