import test from 'node:test';import assert from 'node:assert/strict';
import {paradexChains} from '../src/options/paradex.js';
import type { AdapterOmission } from '../src/options/adapterDiagnostics.js';
const now=Date.now(),market={symbol:'BTC-test-C',asset_kind:'OPTION',base_currency:'BTC',quote_currency:'USD',settlement_currency:'USDC',expiry_at:now+86400000,open_at:now-1000,strike_price:'50000',option_type:'CALL',trading_mode:'STANDARD'};
const quote={symbol:market.symbol,created_at:now,underlying_price:'49000',bid:'100',ask:'120',bid_size:'1',ask_size:'1',risk_free_rate:'0'};
const mock=(m:unknown[],q:unknown[])=>async(input:unknown)=>new Response(JSON.stringify({results:String(input).includes('/summary?')?q:m}));
test('Paradex dated premiums preserve USD per BTC, oracle settlement, and parity forward',async()=>{const chains=await paradexChains('BTC',mock([market],[quote]) as typeof fetch);assert.equal(chains.length,1);assert.equal(chains[0]!.quotes[0]!.ask,120);assert.equal(chains[0]!.forward,null);assert.equal(chains[0]!.discountFactor,1);assert.match(chains[0]!.settlementReference,/oracle-twap-30m/);});
test('Paradex rejects perpetual options, wrong currency and settlement window',async()=>{for(const change of [{asset_kind:'PERP_OPTION'},{settlement_currency:'BTC'},{expiry_at:now+1000},{open_at:now+86400000}])assert.equal((await paradexChains('BTC',mock([{...market,...change}],[quote]) as typeof fetch)).length,0);});
test('Paradex rejects empty, stale, future, crossed and no-size quotes',async()=>{for(const change of [{bid:''},{created_at:now-181000},{created_at:now+60000},{bid:'130'},{ask_size:'0'},{risk_free_rate:'NaN'}])assert.equal((await paradexChains('BTC',mock([market],[{...quote,...change}]) as typeof fetch)).length,0);});
test('Paradex feed failure is explicit and unsupported assets do not fetch',async()=>{await assert.rejects(paradexChains('BTC',async()=>new Response('',{status:503})),/503/);assert.deepEqual(await paradexChains('ETH',async()=>{throw Error('must not fetch');}),[]);});
test('Paradex reference provenance belongs to the selected underlying-price snapshot',async()=>{
 const [chain]=await paradexChains('BTC',mock([market],[quote]) as typeof fetch);
 assert.equal(chain!.spotReference?.source,'paradex');
 assert.equal(chain!.spotReference?.reference,'BTC-USD');
 assert.equal(chain!.spotReference?.field,'underlying_price');
 assert.equal(chain!.spotReference?.instrument,market.symbol);
 assert.equal(chain!.spotReference?.timestamp_basis,'provider_snapshot');
 assert.equal(chain!.spotReference?.observed_at,new Date(quote.created_at).toISOString());
 assert.ok(Date.parse(chain!.spotReference!.received_at)<=chain!.observedAt);
});
test('Paradex reports only omitted supported expiries, grouping contracts and retaining healthy chains',async()=>{
 const omissions:AdapterOmission[]=[];
 const markets=[market,{...market,symbol:'same-expiry-missing'}, {...market,symbol:'empty',expiry_at:now+2*86400000},
  {...market,symbol:'empty-put',expiry_at:now+2*86400000}, {...market,symbol:'near',expiry_at:now+900000},
  {...market,symbol:'unsupported',expiry_at:now+3*86400000,settlement_currency:'BTC'},
  {...market,symbol:'invalid',expiry_at:1e30}];
 const chains=await paradexChains('BTC',mock(markets,[quote]) as typeof fetch,omissions);
 assert.equal(chains.length,1);
 assert.equal(omissions.length,2);
 assert.equal(omissions.find(o=>o.reason==='no_usable_quotes')?.diagnostics.instruments,2);
 assert.equal(omissions.find(o=>o.reason==='settlement_window')?.expiresAt,now+900000);
});
