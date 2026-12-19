export type RfqEvent={account:string;type:string;rfq_id:string;result?:{request_id?:string;status:string;operation:string;allowed_side?:string;message?:string;never_sent?:boolean;order_id?:string}};
/** Private RFQ JSON channel. Subscribed before REST commands; buffers events that beat HTTP. */
export async function openRfqStream(token:string){
 const ws=new WebSocket('wss://ws.api.prod.paradex.trade/v1?sbeSchemaId=1&sbeSchemaVersion=1');
 const events:RfqEvent[]=[],listeners=new Set<()=>void>();let closed=false;
 const calls=new Map<number,{resolve:(x:unknown)=>void;reject:(e:Error)=>void}>();
 ws.onmessage=e=>{if(typeof e.data!=='string')return;try{const d=JSON.parse(e.data);if(d.id!==undefined){const c=calls.get(d.id);calls.delete(d.id);if(d.error)c?.reject(Error(d.error.message||'Paradex subscription failed.'));else c?.resolve(d.result);}else if(d.params?.channel==='rfq'&&d.params.data){events.push(d.params.data);if(events.length>500)events.shift();listeners.forEach(f=>f());}}catch{}};
 ws.onclose=()=>{closed=true;listeners.forEach(f=>f());calls.forEach(c=>c.reject(Error('Paradex connection closed.')));calls.clear();};
 const request=(id:number,method:string,params:object)=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>{calls.delete(id);reject(Error('Paradex subscription timed out.'));},15000);calls.set(id,{resolve:x=>{clearTimeout(timer);resolve(x);},reject:e=>{clearTimeout(timer);reject(e);}});ws.send(JSON.stringify({jsonrpc:'2.0',id,method,params}));});
 try{await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Paradex connection timed out.')),15000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error('Paradex connection failed.'));};});await request(1,'auth',{bearer:token});await request(2,'subscribe',{channel:'rfq'});}catch(e){ws.close();throw e;}
 return {close:()=>ws.close(),get ready(){return !closed&&ws.readyState===WebSocket.OPEN;},
  result:(requestId:string)=>new Promise<RfqEvent>((resolve,reject)=>{const timer=setTimeout(()=>{listeners.delete(check);reject(Error('Paradex has not confirmed this request. Check status before doing anything else.'));},30000);const check=()=>{const event=events.find(e=>e.type==='RESULT'&&e.result?.request_id===requestId);if(event||closed){clearTimeout(timer);listeners.delete(check);if(event)resolve(event);else reject(Error('Connection lost. Check request status before resubmitting.'));}};listeners.add(check);check();})};
}
