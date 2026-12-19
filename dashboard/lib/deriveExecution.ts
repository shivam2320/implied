import {BrowserProvider,TypedDataEncoder,verifyTypedData,formatUnits,parseUnits,type Eip1193Provider} from 'ethers';
import {encodeRfqExecute} from '@derivexyz/derive-ts/codecs';
import type {Position} from './trade';
export type Direction='buy'|'sell';
export type Instrument={instrument_name:string;instrument_type:string;is_active:boolean;base_currency:string;quote_currency:string;risk_universe_id:number;minimum_amount:string;maximum_amount:string;amount_step:string;tick_size:string;base_asset_address:string;base_asset_sub_id:string;scheduled_activation:number;scheduled_deactivation:number;option_details:{expiry:number;strike:string;option_type:'C'|'P';index:string}};
export type WireLeg={instrument_name:string;amount:string;direction:Direction};
export type PricedLeg=WireLeg&{price:string};
export type Quote={quote_id:string;rfq_id:string;direction:Direction;legs:PricedLeg[];status:string;fill_pct:string;liquidity_role:string};
export type Rfq={rfq_id:string;valid_until:number;status:string;legs:WireLeg[];filled_pct:string};
export type Check={estimated_fee:string;is_valid:boolean;within_price_band:boolean|null;post_initial_margin:string;invalid_reason?:string};
export type Auth={wallet:string;timestamp:string;signature:string};
export type Session={wallet:string;provider:BrowserProvider;injected:Eip1193Provider;auth?:Auth};
const SCALE=10n**12n;
export const decimal=(n:string)=>{if(!/^\d+(\.\d{1,12})?$/.test(n))throw Error('Invalid venue decimal.');return parseUnits(n,12);};
const fmt=(n:bigint)=>formatUnits(n,12);
const flip=(side:Direction):Direction=>side==='buy'?'sell':'buy';
const gcd=(a:bigint,b:bigint):bigint=>b?gcd(b,a%b):a;
export async function rpc<T>(method:string,params:object,auth?:Auth):Promise<T>{
 const response=await fetch('/api/derive',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,params,auth}),cache:'no-store'});
 const body=await response.json();if(!response.ok||body.error)throw Error(typeof body.error==='string'?body.error:body.error?.message??'Derive rejected the request.');if(body.result==null)throw Error('Derive returned no result.');return body.result;
}
export async function connectWallet(injected:Eip1193Provider):Promise<Session>{
 await injected.request({method:'eth_requestAccounts'});await injected.request({method:'wallet_switchEthereumChain',params:[{chainId:'0x1'}]});
 const provider=new BrowserProvider(injected),wallet=await(await provider.getSigner()).getAddress();return {wallet,provider,injected};
}
export async function authenticate(s:Session){
 const accounts=await s.injected.request({method:'eth_accounts'}) as string[];
 if(!accounts.some(a=>a.toLowerCase()===s.wallet.toLowerCase())||await s.injected.request({method:'eth_chainId'})!=='0x1')throw Error('Wallet or network changed. Reconnect on Ethereum.');
 if(!s.auth||Date.now()-Number(s.auth.timestamp)>20000){const timestamp=String(Date.now()),signature=await(await s.provider.getSigner()).signMessage(timestamp);s.auth={wallet:s.wallet,timestamp,signature};}
 return s.auth;
}
export function validateInstrument(i:Instrument,leg:Position['legs'][number],expiry:string,now=Date.now()){
 if(i.instrument_name!==leg.instrument||i.instrument_type!=='option'||!i.is_active||i.base_currency!=='BTC'||i.quote_currency!=='USDC'||i.risk_universe_id!==1||i.option_details?.index!=='BTC-USD'||i.option_details.expiry*1000!==Date.parse(expiry)||Number(i.option_details.strike)!==leg.strike||i.option_details.option_type!==(leg.type==='call'?'C':'P')||i.scheduled_activation*1000>now||i.scheduled_deactivation*1000<=now)throw Error('An option is inactive or does not match this BTC/USDC expiry. Refresh the preview.');
 for(const n of [i.minimum_amount,i.maximum_amount,i.amount_step,i.tick_size])if(decimal(n)<=0n)throw Error('Invalid venue size or price increment.');
}
export function roundedPackage(p:Position,instruments:Instrument[],budget:string,feeCap:string):WireLeg[]{
 const b=decimal(budget),fee=decimal(feeCap);if(fee>=b)throw Error('Fee limit must be smaller than your loss budget.');
 // The preview reserves user-entered fees already. Resize the underlying exposure to reserve the execution fee cap.
 const previewRisk=p.maxLoss-p.fees;if(!(previewRisk>0))throw Error('Invalid preview risk.');
 const desired=p.quantity*Number(fmt(b-fee))/previewRisk;
 if(!Number.isFinite(desired)||desired<=0)throw Error('Invalid trade size.');
 let step=1n;for(const i of instruments){const v=decimal(i.amount_step);step=step/gcd(step,v)*v;}
 const raw=decimal(desired.toFixed(12)),amount=raw/step*step;
 if(instruments.some(i=>amount<decimal(i.minimum_amount)||amount>decimal(i.maximum_amount)))throw Error('This budget is outside Derive’s permitted order size. Adjust the budget; size will never be rounded up.');
 return p.legs.map(l=>({instrument_name:l.instrument,amount:fmt(amount),direction:l.side===1?'buy':'sell'}));
}
export function reviewQuote(quote:Quote,rfqId:string,requested:WireLeg[],instruments:Instrument[],feeCap:string,budget:string){
 if(quote.rfq_id!==rfqId||quote.status!=='open'||decimal(quote.fill_pct)!==0n||quote.liquidity_role!=='maker'||!['buy','sell'].includes(quote.direction)||quote.legs.length!==requested.length)throw Error('Quote is no longer an unfilled maker quote for this request.');
 const direction=flip(quote.direction),seen=new Set<string>();let entry=0n;
 const legs=quote.legs.map(l=>{
  const r=requested.find(v=>v.instrument_name===l.instrument_name),i=instruments.find(v=>v.instrument_name===l.instrument_name);
  if(!r||!i||seen.has(l.instrument_name))throw Error('Quote legs do not match the requested package.');seen.add(l.instrument_name);
  const side=direction==='buy'?l.direction:flip(l.direction),amount=decimal(l.amount),price=decimal(l.price);
  if(!['buy','sell'].includes(l.direction)||side!==r.direction||amount!==decimal(r.amount)||price<=0n||price%decimal(i.tick_size)!==0n)throw Error('Quote direction, size or price increment does not match the request.');
  entry+=(side==='buy'?1n:-1n)*price*amount;
  return {strike:decimal(i.option_details.strike),type:i.option_details.option_type,side:side==='buy'?1n:-1n,amount};
 });
 const fees=decimal(feeCap)*SCALE;
 const values=[0n,...legs.map(l=>l.strike)].map(s=>legs.reduce((sum,l)=>{const intrinsic=l.type==='C'?s-l.strike:l.strike-s;return sum+l.side*(intrinsic>0n?intrinsic:0n)*l.amount;},0n)-entry-fees);
 // Reject unbounded high-price exposure or unequal quantities rather than extrapolating finite endpoints.
 if(legs.filter(l=>l.type==='C').reduce((s,l)=>s+l.side*l.amount,0n)!==0n)throw Error('Unbounded option package.');
 const min=values.reduce((a,b)=>a<b?a:b),max=values.reduce((a,b)=>a>b?a:b),maxLoss=min<0n?-min:0n;
 if(maxLoss>decimal(budget)*SCALE)throw Error('Quoted maximum loss including your fee limit exceeds the budget. Request a new quote or reduce size.');
 return {direction,entry:Number(formatUnits(entry,24)),maxLoss:Number(formatUnits(maxLoss,24)),maxProfit:Number(formatUnits(max,24)),feeCap:Number(feeCap)};
}
export const domain={name:'Matching',version:'1.0',chainId:1,verifyingContract:'0xeB8d770ec18DB98Db922E9D83260A585b9F0DeAD'};
export const actionTypes={Action:[{name:'subaccountId',type:'uint256'},{name:'nonce',type:'uint256'},{name:'module',type:'address'},{name:'data',type:'bytes'},{name:'expiry',type:'uint256'},{name:'owner',type:'address'},{name:'signer',type:'address'}]};
export function executionAction(wallet:string,subaccount:number,quote:Quote,instruments:Instrument[],feeCap:string,nonce:string,expiry:number){
 const direction=flip(quote.direction);
 const legs=[...quote.legs].sort((a,b)=>a.instrument_name.localeCompare(b.instrument_name));
 const data=encodeRfqExecute({direction,maxFee:feeCap,legs:legs.map(l=>{const i=instruments.find(i=>i.instrument_name===l.instrument_name);if(!i)throw Error('Missing instrument metadata.');return {instrumentName:l.instrument_name,assetAddress:i.base_asset_address,subId:i.base_asset_sub_id,amount:l.amount,price:l.price,direction:l.direction};})});
 return {action:{subaccountId:subaccount,nonce,module:'0x9371352CCef6f5b36EfDFE90942fFE622Ab77F1D',data,expiry,owner:wallet,signer:wallet},payload:{subaccount_id:subaccount,rfq_id:quote.rfq_id,quote_id:quote.quote_id,direction,legs,max_fee:feeCap,nonce,signer:wallet,signature_expiry_sec:expiry,enable_taker_protection:true,label:'implied'}};
}
export async function signExecution(s:Session,subaccount:number,quote:Quote,instruments:Instrument[],feeCap:string,rfq:Rfq){
 const random=new Uint32Array(1);crypto.getRandomValues(random);const nonce=(BigInt(Date.now())*1000000n+BigInt(random[0]!%1000000)).toString();
 // RFQ valid_until is milliseconds; the signature must cover it plus sixty seconds.
 const expiry=Math.ceil(rfq.valid_until/1000)+120;
 if(rfq.valid_until<=Date.now()||expiry>Math.floor(Date.now()/1000)+86400)throw Error('RFQ has expired or has an invalid lifetime.');
 const {action,payload}=executionAction(s.wallet,subaccount,quote,instruments,feeCap,nonce,expiry);
 const debug=await rpc<{encoded_data:string;typed_data_hash:string}>('public/execute_quote_debug',{...payload,signature:'0x'+'00'.repeat(65)});
 if(debug.encoded_data.toLowerCase()!==action.data.toLowerCase()||debug.typed_data_hash.toLowerCase()!==TypedDataEncoder.hash(domain,actionTypes,action).toLowerCase())throw Error('Signing payload differs from Derive’s encoding. Trading is blocked.');
 await authenticate(s);const signature=await(await s.provider.getSigner()).signTypedData(domain,actionTypes,action);
 if(verifyTypedData(domain,actionTypes,action,signature).toLowerCase()!==s.wallet.toLowerCase())throw Error('Unexpected signing wallet.');
 return {...payload,signature};
}
