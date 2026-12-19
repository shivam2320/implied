import {NextRequest,NextResponse} from 'next/server';
export const runtime='nodejs';
const methods=new Set(['public/get_instrument','public/get_subaccounts','public/execute_quote_debug','private/get_subaccount','private/send_rfq','private/poll_quotes','private/simulate_block_trade','private/execute_quote','private/get_rfqs','private/cancel_rfq']);
/** Fixed upstream only. No keys, signatures or request bodies are persisted/logged. */
export async function POST(req:NextRequest){
  const headers={'Cache-Control':'no-store'};
  let sameOrigin=false;try{const origin=new URL(req.headers.get('origin')??'');sameOrigin=['http:','https:'].includes(origin.protocol)&&origin.host===req.headers.get('host');}catch{}
  if(!sameOrigin)return NextResponse.json({error:'Same-origin requests only.'},{status:403,headers});
  if(!req.headers.get('content-type')?.startsWith('application/json'))return NextResponse.json({error:'JSON required.'},{status:415,headers});
  try{
    const text=await req.text();if(text.length>24000)return NextResponse.json({error:'Request too large.'},{status:413,headers});
    const {method,params,auth}=JSON.parse(text);
    if(!methods.has(method)||!params||typeof params!=='object')return NextResponse.json({error:'Unsupported request.'},{status:400,headers});
    const h:Record<string,string>={'Content-Type':'application/json'};
    if(method.startsWith('private/')){
      if(!/^0x[\da-f]{40}$/i.test(auth?.wallet??'')||!/^\d{13}$/.test(auth?.timestamp??'')||!/^0x[\da-f]{130}$/i.test(auth?.signature??'')||Math.abs(Date.now()-Number(auth.timestamp))>60000)return NextResponse.json({error:'Reconnect your wallet session.'},{status:401,headers});
      h['X-DeriveWallet']=auth.wallet;h['X-DeriveTimestamp']=auth.timestamp;h['X-DeriveSignature']=auth.signature;
    }
    const response=await fetch(`https://api.derive.xyz/v3/${method}`,{method:'POST',headers:h,body:JSON.stringify(params),cache:'no-store',signal:AbortSignal.timeout(15000)});
    if(!response.ok)return NextResponse.json({error:`Derive returned HTTP ${response.status}. No automatic retry was made.`},{status:502,headers});
    const data=await response.json();return NextResponse.json(data,{headers});
  }catch{return NextResponse.json({error:'Derive request did not complete. If submitting a trade, check its status before trying again.'},{status:502,headers});}
}
