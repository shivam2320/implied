import {NextRequest,NextResponse} from 'next/server';
export const runtime='nodejs';
/** Fixed production upstream. No credentials/body logging, persistence, or mutation retries. */
export async function POST(req:NextRequest){
 const headers={'Cache-Control':'no-store'};
 try {
  const origin=new URL(req.headers.get('origin')??'');
  if(!['http:','https:'].includes(origin.protocol)||origin.host!==req.headers.get('host'))return NextResponse.json({error:'Same-origin requests only.'},{status:403,headers});
 }catch{return NextResponse.json({error:'Same-origin requests only.'},{status:403,headers});}
 if(!req.headers.get('content-type')?.startsWith('application/json'))return NextResponse.json({error:'JSON required.'},{status:415,headers});
 try {
  const raw=await req.text();if(raw.length>24000)return NextResponse.json({error:'Request too large.'},{status:413,headers});
  const {path,method='GET',body,token,auth}=JSON.parse(raw);
  const publicRead=method==='GET'&&(/^(markets\?asset_kind=OPTION&base_asset=BTC|markets\/summary\?market=ALL&asset_kind=OPTION&base_asset=BTC)$/.test(path)||/^onboarding\?account_signer_type=eip191&eth_address=0x[\da-f]{40}$/i.test(path));
  const privateRead=method==='GET'&&(/^(account\/info|rfqs\/markets|rfqs\/platform-state|rfqs\?page_size=1000(?:&cursor=[\w%-]+)?)$/.test(path)||/^rfqs\/[\w-]+\/bbo$/.test(path));
  const mutation=method==='POST'&&(path==='rfqs'||/^rfqs\/[\w-]+\/execute$/.test(path));
  const cancel=method==='DELETE'&&/^rfqs\/[\w-]+$/.test(path);
  const login=method==='POST'&&path==='v2/auth';
  if(!publicRead&&!privateRead&&!mutation&&!cancel&&!login)return NextResponse.json({error:'Unsupported request.'},{status:400,headers});
  const h:Record<string,string>={'Content-Type':'application/json'};
  if(login){if(!/^0x[\da-f]{1,64}$/i.test(auth?.account??'')||!/^0x[\da-f]{130}$/i.test(auth?.signature??'')||typeof auth?.message!=='string'||auth.message.length>4000)return NextResponse.json({error:'Invalid wallet authentication.'},{status:400,headers});h['PARADEX-STARKNET-ACCOUNT']=auth.account;h['PARADEX-EVM-SIGNATURE']=auth.signature;h['PARADEX-SIWE-MESSAGE']=auth.message;}
  else if(!publicRead){if(typeof token!=='string'||!/^[-\w]+\.[-\w]+\.[-\w]+$/.test(token)||token.length>12000)return NextResponse.json({error:'Connect your Paradex account.'},{status:401,headers});h.Authorization=`Bearer ${token}`;}
  const upstream=await fetch(`https://api.prod.paradex.trade/${login?'v2/auth':`v1/${path}`}`,{method,headers:h,...(method==='POST'?{body:JSON.stringify(body??{})}:{}),cache:'no-store',signal:AbortSignal.timeout(15000)});
  const data=await upstream.json();return NextResponse.json(data,{status:upstream.status,headers});
 }catch{return NextResponse.json({error:'Paradex response unavailable. A submitted request may still have reached the venue. Check its status; do not resubmit.'},{status:502,headers});}
}
