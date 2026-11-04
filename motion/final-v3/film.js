/* Bang Motion fixed stage + camera/world + deterministic GSAP timeline.
   Visual story follows the user's 17-shot PDF, using current captured UI. */
const W=1920,H=1080,DURATION=TIMING.duration;
const canvas=document.querySelector('canvas'),c=canvas.getContext('2d'),audio=document.querySelector('audio');
const ORANGE='#ff4b22',IVORY='#f4f1eb',MUTE='#a6a49f',GREEN='#3fe08f',RED='#f6465d',BLUE='#3b9dff',YELLOW='#f0b90b',TEAL='#2dd4bf';
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v));
const mix=(a,b,p)=>a+(b-a)*p;
const out=p=>1-Math.pow(1-clamp(p),3);
const smooth=p=>{p=clamp(p);return p*p*(3-2*p)};
const usd=x=>'$'+Math.round(x).toLocaleString('en-US');
const pct=x=>(x*100).toFixed(1)+'%';
const signed=x=>(x>=0?'+':'')+x.toFixed(2)+'%';
const B=TIMING.boundaries;
function type(s,x,y,size=50,col=IVORY,weight=500,align='left',family='Space',italic=false){c.save();c.fillStyle=col;c.font=`${italic?'italic ':''}${weight} ${size}px ${family}`;c.textAlign=align;c.fillText(s,x,y);c.restore()}
function line(x,y,x2,y2,color='#333',width=1){c.beginPath();c.moveTo(x,y);c.lineTo(x2,y2);c.strokeStyle=color;c.lineWidth=width;c.stroke()}
function box(x,y,w,h,fill='#0b0d0e',stroke='#363738',r=4){c.beginPath();c.roundRect(x,y,w,h,r);if(fill){c.fillStyle=fill;c.fill()}if(stroke){c.strokeStyle=stroke;c.lineWidth=1.5;c.stroke()}}
function dot(x,y,r,col=ORANGE){c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=col;c.fill()}
function enter(s,x,y,size,t,start,col=IVORY,align='left'){const p=out((t-start)/.55);c.save();c.globalAlpha*=p;c.translate(0,(1-p)*35);c.filter=`blur(${(1-p)*9}px)`;type(s,x,y,size,col,650,align);c.restore()}
function logo(x,y,size=145){type('Implied',x,y,size,IVORY,900,'center','Arial',true);c.save();c.font=`italic 900 ${size}px Arial`;const w=c.measureText('Implied').width;dot(x+w/2+size*.1,y-size*.08,size*.065,ORANGE);c.restore()}
function camera(x=960,y=540,z=1){c.translate(960,540);c.scale(z,z);c.translate(-x,-y)}
function background(t){c.resetTransform();c.fillStyle='#050708';c.fillRect(0,0,W,H);let g=c.createRadialGradient(1300+Math.sin(t*.19)*90,900,10,1300,850,1150);g.addColorStop(0,'#23110e');g.addColorStop(.5,'#0b0b0d');g.addColorStop(1,'#050708');c.fillStyle=g;c.fillRect(0,0,W,H);c.save();c.globalAlpha=.08;for(let i=0;i<500;i++){const k=Math.floor(t*8);let x=(i*613+k*71)%W,y=(i*337+k*29)%H;c.fillStyle=i%3===0?'#fff':'#202124';c.fillRect(x,y,2,2)}c.restore()}
function cursor(x,y,click=0){c.save();c.translate(x,y);c.beginPath();c.moveTo(0,0);c.lineTo(0,32);c.lineTo(9,24);c.lineTo(17,39);c.lineTo(23,35);c.lineTo(16,22);c.lineTo(28,22);c.closePath();c.fillStyle=IVORY;c.fill();c.lineWidth=2;c.strokeStyle='#000';c.stroke();if(click>0&&click<1){c.beginPath();c.arc(7,10,click*46,0,Math.PI*2);c.strokeStyle=`rgba(255,75,34,${1-click})`;c.lineWidth=3;c.stroke()}c.restore()}
function erf(x){const s=x<0?-1:1;let t=1/(1+.3275911*Math.abs(x));return s*(1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-.284496736)*t+.254829592)*t*Math.exp(-x*x))}
function cdf(p,a=DATA.params){const n=(m,s)=>(1+erf((Math.log(p)-m)/(s*Math.SQRT2)))/2;return a.lambda*n(a.mu1,a.sigma1)+(1-a.lambda)*n(a.mu2,a.sigma2)}
function pdf(p,a=DATA.params){const n=(m,s)=>Math.exp(-.5*((Math.log(p)-m)/s)**2)/(p*s*Math.sqrt(2*Math.PI));return a.lambda*n(a.mu1,a.sigma1)+(1-a.lambda)*n(a.mu2,a.sigma2)}
const LO=Math.min(79500,DATA.q.p05-1500),HI=DATA.q.p95+2200;
const MAXPDF=Math.max(...Array.from({length:400},(_,i)=>pdf(mix(LO,HI,i/399))),...Array.from({length:400},(_,i)=>pdf(mix(LO,HI,i/399),DATA.previous)));
const P={x:170,y:395,w:1580,h:450,base:845};
const sx=p=>P.x+(p-LO)/(HI-LO)*P.w,sy=(p,a=DATA.params)=>P.base-pdf(p,a)/MAXPDF*P.h;
function curve(a=DATA.params,progress=1,col=IVORY,fill=false,width=4){let n=Math.floor(360*clamp(progress));c.beginPath();for(let i=0;i<=n;i++){let p=mix(LO,HI,i/360);i?c.lineTo(sx(p),sy(p,a)):c.moveTo(sx(p),sy(p,a))}c.strokeStyle=col;c.lineWidth=width;c.lineJoin='round';c.stroke();if(fill){c.lineTo(sx(mix(LO,HI,n/360)),P.base);c.lineTo(P.x,P.base);c.closePath();let g=c.createLinearGradient(0,390,0,P.base);g.addColorStop(0,'#f4f1eb25');g.addColorStop(1,'#f4f1eb04');c.fillStyle=g;c.fill()}}
function region(a,b,col,params=DATA.params){c.beginPath();c.moveTo(sx(a),P.base);for(let i=0;i<=100;i++){const p=mix(a,b,i/100);c.lineTo(sx(p),sy(p,params))}c.lineTo(sx(b),P.base);c.closePath();c.fillStyle=col;c.fill()}
function axes(){for(let i=0;i<4;i++)line(P.x,845-i*140,P.x+P.w,845-i*140,'#ffffff0b');line(P.x,P.base,P.x+P.w,P.base,'#ffffff24',2);for(let p=80000;p<=88000;p+=2000){line(sx(p),P.base,sx(p),P.base+8,'#ffffff35',2);type('$'+p/1000+'K',sx(p),P.base+52,30,MUTE,500,'center','monospace')}}
function settlement(){type('BTC · Oct 8 settlement',1735,270,30,MUTE,500,'right','monospace')}
function range50(p=1){region(mix(DATA.median,DATA.q.p25,p),mix(DATA.median,DATA.q.p75,p),'#f4f1eb45');line(sx(DATA.q.p25),902,sx(DATA.q.p75),902,IVORY,3);type('50% range',960,968,35,IVORY,500,'center');type(usd(DATA.q.p25)+' — '+usd(DATA.q.p75),960,1020,32,MUTE,500,'center','monospace')}
function tailLabels(){type('Downside',sx(DATA.q.p05)-55,770,35,RED,600,'right');type('Upside',sx(DATA.q.p95)+55,770,35,BLUE,600);region(LO,DATA.q.p05,'#f6465d50');region(DATA.q.p95,HI,'#3b9dff50')}
function threshold(price,answer=true){let x=sx(price);line(x,360,x,P.base,TEAL,3);dot(x,sy(price),9,TEAL);box(180,380,420,172,'#090b0cf0','#2dd4bf70');type('Finish above '+usd(price),212,430,31,MUTE);if(answer)type(pct(1-cdf(price)),212,516,78,TEAL,650)}
const imgs={};const loaded=Promise.all(Object.entries(ASSETS).map(([key,src])=>new Promise((resolve,reject)=>{const im=new Image();im.onload=()=>{imgs[key]=im;resolve()};im.onerror=()=>reject(Error('Image failed: '+key));im.src=src})));
function image(key,x,y,w,h,crop=null){const im=imgs[key];if(!im)throw Error('Missing UI asset '+key);if(crop)c.drawImage(im,crop[0]*im.width,crop[1]*im.height,crop[2]*im.width,crop[3]*im.height,x,y,w,h);else c.drawImage(im,x,y,w,h)}
function city(t,zoom=1){c.save();camera(960,530,zoom);for(let layer=0;layer<3;layer++){const parallax=layer*.45;for(let i=0;i<18;i++){const x=i*140-150+Math.sin(t*.18)*12*parallax;const h=210+(i*137+layer*171)%500;const y=900-h;const width=115+layer*25;c.fillStyle=['#080d13','#0c1219','#10161c'][layer];c.fillRect(x,y,width,h+250);for(let r=0;r<h/36;r++)for(let col=0;col<4;col++){if((r*7+col*3+i+layer)%5===0){c.fillStyle=(i+col)%3===0?'#655448':'#253b46';c.globalAlpha=.3+layer*.07;c.fillRect(x+15+col*24,y+r*36+14,7,12);c.globalAlpha=1}}}}
 let g=c.createLinearGradient(0,800,0,1080);g.addColorStop(0,'#080b0c');g.addColorStop(1,'#212022');c.fillStyle=g;c.fillRect(-100,900,2120,220);for(let i=0;i<20;i++){c.globalAlpha=.08;line(100+i*90,950,120+i*91,1100,i%2?ORANGE:'#81b8c8',3)}c.globalAlpha=1;
 const k=out(t/1.5);c.translate(mix(1110,960,k),mix(550,510,k));c.transform(1,mix(-.14,-.035,k),0,1,0,0);c.rotate(-.02+Math.sin(t*.12)*.003);c.shadowColor='#000';c.shadowBlur=60;box(-615,-228,1230,430,'#06090d','#66727a',2);c.shadowBlur=0;box(-594,-207,1188,388,'#081017','#2c3941',2);
 dot(-460,-26,97,'#f7931a');type('₿',-460,30,148,'#fff',700,'center','Arial');type('BITCOIN',-302,-113,43,'#8698a4',650,'left','monospace');type(usd(DATA.spot),-302,33,139,IVORY,700);line(-302,89,520,89,'#2b3740',2);type('BTC / USD',-302,135,27,'#84929a',600,'left','monospace');c.restore()}
const TV={bg:'#131722',panel:'#1e222d',grid:'#2a2e39',ink:'#d1d4dc',muted:'#787b86',up:'#089981',down:'#f23645',blue:'#2962ff'};
const bars=CANDLES.candles;
const CH={x:98,y:205,w:1580,h:566,base:794,axis:1708,volumeTop:821,volumeBase:928};
const chartLow=Math.min(DATA.spot,...bars.map(b=>b.low)),chartHigh=Math.max(DATA.spot,...bars.map(b=>b.high));
const chartPad=(chartHigh-chartLow)*.18;
const chartY=price=>CH.base-(price-chartLow+chartPad)/(chartHigh-chartLow+chartPad*2)*CH.h;
const chartX=i=>CH.x+24+i*(CH.w-82)/(bars.length-1);
const chartPriceY=chartY(DATA.spot);
const volumeMax=Math.max(...bars.map(b=>b.volume));
function uiText(s,x,y,size=28,col=TV.ink,weight=500,align='left'){type(s,x,y,size,col,weight,align,'Arial')}
function chartToolbar(){
 c.fillStyle=TV.bg;c.fillRect(0,0,W,H);c.fillStyle='#151923';c.fillRect(0,0,W,70);c.fillRect(0,70,72,H-70);
 line(0,70,W,70,TV.grid,2);line(72,70,72,H,TV.grid,2);line(CH.axis,70,CH.axis,976,TV.grid,2);
 uiText('BTCUSD',94,45,30,TV.ink,700);uiText('⌄',241,44,24,TV.muted);line(279,17,279,54,TV.grid,2);
 ['1m','5m','15m','1h','4h','D'].forEach((s,j)=>{const x=305+j*70;if(s==='5m')box(x-8,14,56,43,'#2962ff26',null,5);uiText(s,x,44,25,s==='5m'?TV.blue:TV.ink,600)});
 line(747,18,747,54,TV.grid,2);line(772,42,772,25,TV.ink,3);line(794,49,794,18,TV.ink,3);line(816,36,816,24,TV.ink,3);
 line(851,18,851,54,TV.grid,2);uiText('Indicators',876,45,27);uiText('Replay',1078,45,27);uiText('↶',1265,48,33,TV.muted);uiText('↷',1322,48,33,TV.muted);uiText('BTC chart',1530,45,27);uiText('⚙',1750,46,29);uiText('⛶',1820,45,29);
 // Familiar drawing-tool rail, drawn as vector geometry instead of glyphs.
 line(22,109,51,109,TV.ink,2);line(36,94,36,124,TV.ink,2);
 line(21,179,51,154,TV.ink,2);dot(21,179,3,TV.ink);dot(51,154,3,TV.ink);
 for(let j=0;j<3;j++)line(21,221+j*10,51,221+j*10,TV.ink,2);
 c.strokeStyle=TV.ink;c.lineWidth=2;c.strokeRect(21,291,30,24);
 uiText('T',24,376,30,TV.ink,500);line(20,424,51,433,TV.ink,2);line(20,434,51,420,TV.ink,2);
 c.beginPath();c.arc(36,506,15,0,Math.PI*2);c.stroke();line(22,578,51,578,TV.ink,2);line(23,571,23,585,TV.ink,2);line(50,571,50,585,TV.ink,2);
 uiText('+',25,656,31);uiText('⌕',24,731,32);uiText('⌁',22,806,32);uiText('↔',21,885,27);uiText('⌫',23,947,25);
 uiText('Bitcoin / U.S. Dollar · 5',98,116,31,TV.ink,600);
 box(98,139,126,41,null,TV.down,4);uiText('BTC / USD',110,166,19,TV.down,600);box(240,139,64,41,null,TV.grid,4);uiText('5m',258,167,21,TV.ink,600);
 uiText('USD',1741,116,23,TV.muted);uiText('⌄',1846,116,25,TV.muted);
}
function tradingChart(t,zoom=0){
 c.save();const z=1+zoom*1.5;camera(mix(960,CH.axis-180,zoom*.8),mix(540,chartPriceY,zoom*.8),z);chartToolbar();
 // Price scale is anchored to genuine OHLC prices, with evenly spaced ticks.
 const step=Math.max(50,Math.ceil((chartHigh-chartLow+2*chartPad)/8/50)*50);
 for(let price=Math.ceil((chartLow-chartPad)/step)*step;price<chartHigh+chartPad;price+=step){const y=chartY(price);line(CH.x,y,CH.axis,y,TV.grid,1);uiText(price.toLocaleString('en-US',{minimumFractionDigits:0}),1733,y+8,24,TV.muted)}
 for(let j=0;j<7;j++){const i=Math.round(j*(bars.length-1)/6),x=chartX(i);line(x,CH.y,x,CH.volumeBase,TV.grid,1);const date=new Date(bars[i].time*1000);uiText(date.toISOString().slice(11,16),x,972,24,TV.muted,500,'center')}
 line(CH.x,809,CH.axis,809,TV.grid,1);uiText('Volume · BTC',99,838,24,TV.muted);
 const reveal=clamp((t+.15)/1.45);const shown=Math.min(bars.length-1,Math.floor(reveal*(bars.length-1)));
 c.save();c.beginPath();c.rect(CH.x,CH.y,CH.axis-CH.x,CH.volumeBase-CH.y);c.clip();
 bars.forEach((b,i)=>{const a=out((reveal*(bars.length-1)-i+.8)/1.3);if(a<=0)return;const x=chartX(i),col=b.close>=b.open?TV.up:TV.down,y1=chartY(b.open),y2=chartY(b.close);c.globalAlpha=a;line(x,chartY(b.high),x,chartY(b.low),col,2);box(x-6,Math.min(y1,y2),12,Math.max(3,Math.abs(y1-y2)),col,null,0);c.globalAlpha=a*.58;box(x-6,CH.volumeBase-b.volume/volumeMax*85,12,b.volume/volumeMax*85,col,null,0)});
 c.restore();
 // Crosshair selects actual historical bars; the replay does not invent ticks.
 const index=t<1.4?shown:Math.round(mix(Math.min(50,bars.length-1),bars.length-1,smooth((t-1.4)/.7)));
 const b=bars[index],x=chartX(index),y=chartY(b.close),col=b.close>=b.open?TV.up:TV.down;
 uiText(`O ${b.open.toFixed(2)}  H ${b.high.toFixed(2)}  L ${b.low.toFixed(2)}  C ${b.close.toFixed(2)}`,740,116,24,col,500);
 c.save();c.setLineDash([5,7]);line(x,CH.y,x,CH.volumeBase,'#9598a160',1.5);line(CH.x,y,CH.axis,y,'#9598a160',1.5);c.restore();
 box(x-78,947,156,34,TV.panel,null,3);uiText(new Date(b.time*1000).toISOString().slice(11,16)+' UTC',x,971,22,TV.ink,500,'center');
 const referenceVisible=out((t-1.3)/.5);c.save();c.globalAlpha=referenceVisible;c.setLineDash([4,5]);line(CH.x,chartPriceY,CH.axis,chartPriceY,TV.down,1.5);c.setLineDash([]);box(CH.axis,chartPriceY-19,170,40,TV.down,null,3);uiText(DATA.spot.toFixed(2),CH.axis+86,chartPriceY+10,28,'#fff',600,'center');c.restore();
 line(72,985,W,985,TV.grid,2);uiText('1D   5D   1M   3M   6M   YTD   1Y   All',98,1021,25,TV.ink);uiText('7 Oct 2026',1030,1021,24,TV.muted);uiText('UTC',1400,1021,24,TV.muted);uiText('log   auto',1750,1021,25,TV.muted);
 uiText('Stock Screener     Pine Editor     Strategy Tester     Trading Panel',98,1065,24,TV.muted);
 c.restore();
}
function priceCloud(t,phase=0){const texts=['$75K','$80K','$82K','$90K','$100K'];const pos=[[385,480,92],[960,595,142],[1510,430,96],[1460,790,66],[400,825,57]];pos.forEach(([x,y,size],i)=>{const start=TIMING.clips[3+Math.min(i,2)].start;const p=out((t-(phase?start:B[2]+i*.13))/.6);if(!p)return;c.save();c.globalAlpha=p*(i>2?.16:1);c.translate(x+Math.sin(t*.25+i)*23,y+Math.cos(t*.29+i)*12);c.scale(mix(.7,1,p),mix(.7,1,p));type(texts[i],0,0,size,i===1?IVORY:'#c3c1bb',500,'center');if(phase&&i<3){const times=[TIMING.clips[6].start,TIMING.clips[7].start,TIMING.clips[8].start];const a=out((t-times[i])/.4);c.globalAlpha*=a;type(['TONIGHT','FRIDAY','MONTH-END'][i],0,65,31,ORANGE,600,'center','monospace')}c.restore()})}
function cards(t,gather=0){const rows=DATA.rows.filter(r=>r.strike>=78000&&r.strike<=88000).sort((a,b)=>a.strike-b.strike).slice(0,6);rows.forEach((r,i)=>{const col=i%3,row=Math.floor(i/3);const xx=160+col*560,yy=330+row*290;let x=mix(xx,sx(r.strike)-8,gather),y=mix(yy,sy(r.strike),gather);c.save();c.translate(x,y+Math.sin(t*.5+i)*9*(1-gather));c.rotate((i%2?1:-1)*.042*(1-gather));c.globalAlpha=1-gather*.4;const w=mix(480,14,gather),h=mix(224,14,gather);box(0,0,w,h,'#0b1014','#47545d',8*(1-gather));if(gather<.7){c.globalAlpha*=1-gather/ .7;type('POLYMARKET',24,47,26,'#94a6b7',600,'left','monospace');type('BTC above '+usd(r.strike),24,99,34,IVORY,600);type(pct(r.quote),24,164,55,ORANGE,650);type('Oct 8 · 16:00 UTC',24,202,27,MUTE,500,'left','monospace')}c.restore()})}
function uiFrame(t,x=140,y=170,w=1640,h=880){box(x-2,y-32,w+4,h+36,'#0b0d0e','#646463',9);dot(x+24,y-15,5,'#f6465d');dot(x+43,y-15,5,'#f0b90b');dot(x+62,y-15,5,GREEN);c.save();c.beginPath();c.rect(x,y,w,h);c.clip();image('distribution',x,y,w,w*1000/1600);c.restore()}
function chartShot(t){axes();settlement();curve(DATA.params,1,IVORY,true)}
function compare(t,progress=1){axes();settlement();curve(DATA.previous,1,'#80817e',false,3);curve(DATA.params,progress,ORANGE,true,5);type('1h earlier',180,335,32,'#929390',600);type('Now',1735,335,32,ORANGE,650,'right');const k=smooth((t-B[10])/.8);line(sx(DATA.previousMedian),920,sx(mix(DATA.previousMedian,DATA.median,k)),920,ORANGE,4);dot(sx(DATA.previousMedian),920,6,'#80817e');dot(sx(mix(DATA.previousMedian,DATA.median,k)),920,7,ORANGE)}
function draw(t){background(t);let i=0;while(i<16&&t>=B[i+1])i++;const start=B[i],end=B[i+1],local=t-start,p=clamp(local/(end-start));c.save();
 if(i===0){tradingChart(t);box(0,0,W,H,'rgba(5,7,8,.57)',null,0);[['EVERYONE WATCHES',380,48,IVORY,.12],["BITCOIN’S",540,125,IVORY,.65],['PRICE.',718,154,ORANGE,1.15]].forEach(([s,y,size,col,at])=>{const a=out((local-at)/.3);c.save();c.globalAlpha=a;c.translate(0,(1-a)*24);type(s,960,y,size,col,300,'center');c.restore()})}
 if(i===1){tradingChart(t,smooth(local/.9));const a=out((local-.28)/.62);c.fillStyle=`rgba(5,7,8,${.57+.43*a})`;c.fillRect(0,0,W,H);c.globalAlpha=a;type(usd(DATA.spot),960,510,215,IVORY,600,'center');enter('One number',960,725,83,t,start+.65,ORANGE,'center');line(960,785,960,882,IVORY,2);dot(960,906,8,IVORY)}
 if(i===2){const a=out(local/.7);c.save();c.globalAlpha=1-a;type(usd(DATA.spot),960,510,215,IVORY,600,'center');c.restore();const labels=['ETF flows','Rates','Global liquidity','Macro data','Demand'];const positions=[[380,465,67],[1350,385,56],[1050,645,87],[380,835,53],[1510,815,63]];positions.forEach(([x,y,z],j)=>{const q=out((local-j*.12)/.8);c.save();c.globalAlpha=q;c.translate(x+Math.sin(t*.6+j)*22,y+Math.cos(t*.4+j)*17);c.scale(mix(.75,1,q),mix(.75,1,q));type(labels[j],0,0,z,j===2?IVORY:'#92979b',500,'center');c.restore()});enter('The market sees more',960,224,70,t,start+.1,IVORY,'center');for(let j=0;j<14;j++){const ang=j*.448,rad=mix(80,700,a);dot(960+Math.cos(ang)*rad,585+Math.sin(ang)*rad*.5,2,'#70675f')}}
 if(i===3){priceCloud(t,1);line(180,940,1740,940,'#3a312b',1);let a=out((t-TIMING.clips[8].start)/.45);c.globalAlpha=a;type('Different prices. Different horizons.',960,1000,35,MUTE,500,'center')}
 if(i===4){c.save();camera(960+Math.sin(local*.35)*30,540,1.02);cards(t);c.restore();enter('Scattered everywhere',960,197,80,t,start+.25,IVORY,'center')}
 if(i===5){const g=out(local/(end-start-.25));cards(t,g);c.save();c.globalAlpha=g;axes();curve(DATA.params,g,IVORY,true);c.restore();for(let j=0;j<20;j++){const z=clamp(g+j*.015),price=mix(LO,HI,j/19);const x=mix(150+(j*181)%1700,sx(price),z),y=mix(150+(j*137)%850,sy(price),z);dot(x,y,3+j%3,j%3?ORANGE:IVORY)}enter('One view of Bitcoin',960,198,83,t,start+.2,IVORY,'center')}
 if(i===6){c.fillStyle='#050708';c.fillRect(0,0,W,H);const z=mix(.92,1.02,out(local/.7));camera(960,540,z);logo(960,610,200);line(915,710,1005,710,ORANGE,4)}
 if(i===7){const reveal=out(local/.9);c.save();camera(960,590,mix(.88,1.04,reveal));uiFrame(t,140,155,1640,860);c.restore();const morph=out((local-2.15)/1.0);if(morph>0){c.save();c.globalAlpha=morph;box(105,278,1710,715,'#08090a','#555753',3);image('distributionPanel',106,278,1708,724);c.restore()}enter('One probability surface',960,110,64,t,start+.18,IVORY,'center')}
 if(i===8){const active=out((t-TIMING.clips[15].start+.12)/.45);c.save();c.globalAlpha=1-active;type('$80K',960,495,180,IVORY,600,'center');enter("isn't a guess",960,610,90,t,start+.1,IVORY,'center');c.restore();if(active>0){c.globalAlpha=active;chartShot(t);threshold(80000,t>=TIMING.clips[15].start);enter('It has odds',960,182,86,t,TIMING.clips[15].start,IVORY,'center');cursor(mix(1350,sx(80000),out(local/1.2)),mix(950,630,out(local/1.2)),clamp((local-1.3)/.6))}}
 if(i===9){chartShot(t);const clips=TIMING.clips;let step=t<clips[17].start?0:t<clips[18].start?1:t<clips[19].start?2:3;const anchor=[clips[16].start,clips[17].start,clips[18].start,clips[19].start][step];enter(['The median','The expected range','The tails','Any price you care about'][step],960,195,85,t,anchor-.12,IVORY,'center');
 if(step===0){let x=sx(DATA.median);line(x,365,x,P.base,TEAL,3);dot(x,sy(DATA.median),10,TEAL);type(usd(DATA.median),x,329,48,TEAL,600,'center');cursor(x+42,550)}
 if(step===1){region(DATA.q.p05,DATA.q.p95,'#f4f1eb14');range50(out((t-anchor)/.45));line(sx(80000),355,sx(80000),845,YELLOW,3);line(sx(86000),355,sx(86000),845,BLUE,3);type('SUP '+usd(80000),sx(80000),328,31,YELLOW,600,'center');type('RES '+usd(86000),sx(86000),328,31,BLUE,600,'center')}
 if(step===2){tailLabels();type('90% range',960,980,35,MUTE,500,'center');type(usd(DATA.q.p05)+' — '+usd(DATA.q.p95),960,1030,32,IVORY,600,'center','monospace')}
 if(step===3){let k=out((t-anchor)/.65),price=mix(80000,84000,k);threshold(price);cursor(sx(price)+25,650)}
 }
 if(i===10){enter('The market changed',960,191,83,t,start+.06,IVORY,'center');compare(t,out(local/1.1));type('Same settlement. Recorded snapshots.',960,1003,34,MUTE,500,'center')}
 if(i===11){const clips=TIMING.clips;let step=t<clips[23].start?0:t<clips[24].start?1:2;const anchor=clips[22+step].start;
 if(step===0){compare(t);enter('Did expectations move higher?',960,188,72,t,anchor-.1,IVORY,'center');type('Median · 1h change',1400,500,31,MUTE,500,'center');type(signed((DATA.median/DATA.previousMedian-1)*100),1400,593,82,RED,600,'center')}
 if(step===1){compare(t);region(LO,DATA.q.p05,'#f6465d68');enter('Did downside widen?',960,188,79,t,anchor-.1,IVORY,'center');type('Lower 5% boundary',340,590,31,MUTE,500,'center');type(usd(DATA.q.p05),340,665,56,RED,600,'center')}
 if(step===2){image('repricing',110,250,1700,1062);c.fillStyle='#050708';c.fillRect(0,0,W,230);enter('What repriced?',960,172,94,t,anchor-.1,IVORY,'center');cursor(1450,410,clamp((t-anchor-.35)/.6))}
 }
 if(i===12){const a=out(local/.6);enter('Where is capital positioned?',960,195,76,t,start+.06,IVORY,'center');box(150,290,1620,590,'#090b0c','#343638',3);type('Covered capital · '+DATA.coverage+' markets',190,355,31,MUTE,500,'left','monospace');box(190,397,1540,38,'#25282b',null);box(190,397,1540*DATA.holderAbove*a,38,GREEN,null);type(pct(DATA.holderAbove)+' Above',190,493,43,GREEN,650);type(pct(1-DATA.holderAbove)+' Below',1730,493,43,RED,650,'right');const label=t>=TIMING.clips[26].start;
 DATA.cohorts.forEach((row,j)=>{let y=592+j*102;type(row.label,195,y+20,38,IVORY,600);box(540,y-14,955,25,'#25282b',null);if(row.above_fraction!==null){box(540,y-14,955*row.above_fraction*out((local-.35-j*.1)/.6),25,j===1?ORANGE:TEAL,null);type(pct(row.above_fraction)+' Above',1685,y+21,38,j===1?ORANGE:TEAL,650,'right')}else type('No positions',1685,y+21,36,MUTE,500,'right')});
 if(label)enter('Different holders. Different views.',960,1005,51,t,TIMING.clips[26].start,IVORY,'center')}
 if(i===13){const k=out(local/.7);line(250,735,1660,735,'#858882',2);const x=mix(960,480,k);dot(x,735,13,IVORY);type(usd(DATA.spot),x,660,75,IVORY,600,'center');type('What happened',480,882,44,MUTE,500,'center');enter('Watching price tells you',960,282,88,t,start+.04,IVORY,'center');enter('what happened',960,395,100,t,start+.3,IVORY,'center');line(1090,705,1120,735,ORANGE,3);line(1120,735,1090,765,ORANGE,3)}
 if(i===14){enter('What is the market',960,182,88,t,start+.02,IVORY,'center');enter('pricing next?',960,290,100,t,start+.3,ORANGE,'center');const k=out(local/1.1);axes();curve(DATA.params,k,IVORY,true);region(DATA.q.p25,DATA.q.p75,'#f4f1eb22');dot(sx(DATA.spot),P.base,8,ORANGE);type('BTC · Oct 8 settlement',960,1000,34,MUTE,500,'center','monospace')}
 if(i===15){const a=TIMING.clips[31].start;const k=out((t-a+.28)/.8);type(k>.12?'The market is a distribution':'Price is a point',960,200,80,IVORY,650,'center');c.save();c.globalAlpha=1-k;dot(sx(DATA.spot),680,14,IVORY);line(sx(DATA.spot),704,sx(DATA.spot),848,'#f4f1eb70',3);c.restore();if(k>0){c.globalAlpha=k;axes();curve(DATA.params,k,IVORY,true);region(DATA.q.p25,DATA.q.p75,'#f4f1eb30');tailLabels();type('50% range '+usd(DATA.q.p25)+' — '+usd(DATA.q.p75),960,990,35,MUTE,500,'center')}}
 if(i===16){c.fillStyle='#050708';c.fillRect(0,0,W,H);const z=mix(.96,1.02,smooth(p));camera(960,540,z);logo(960,557,180);const a=out((t-TIMING.clips[33].start+.1)/.55);c.globalAlpha=a;type('See the odds behind Bitcoin.',960,686,43,IVORY,500,'center');line(908,756,1012,756,ORANGE,4)}
 c.restore();
}
const state={t:0};const tl=gsap.timeline({paused:true,onUpdate(){draw(state.t);document.querySelector('#clock').textContent=state.t.toFixed(2);document.querySelector('#scrub').value=state.t},onComplete(){audio.currentTime=0;audio.play().catch(()=>{});tl.play(0)}});tl.to(state,{t:DURATION,duration:DURATION,ease:'none'},0);
function seek(t){tl.pause();tl.time(clamp(t,0,DURATION));draw(t)}
window.OPENER={W,H,DURATION,tl,seek,ready:false,DATA,TIMING};
const params=new URLSearchParams(location.search),clean=params.has('clean'),debug=params.has('debug');
function fit(){document.documentElement.style.setProperty('--fit',Math.min(innerWidth/W,innerHeight/H))}addEventListener('resize',fit);fit();
async function play(){if(audio.paused){audio.currentTime=state.t;try{await audio.play();tl.play()}catch{tl.pause(0);draw(0)}}else{audio.pause();tl.pause()}}
if(debug)document.querySelector('#debug').style.display='flex';
document.querySelector('#play').onclick=play;document.querySelector('#scrub').oninput=e=>{audio.pause();seek(+e.target.value);audio.currentTime=+e.target.value};
document.addEventListener('keydown',e=>{if(e.code==='Space'){e.preventDefault();play()}if(e.key.toLowerCase()==='r'){audio.pause();seek(0);play()}});
document.addEventListener('click',e=>{if(!clean&&!debug&&tl.paused()&&state.t===0)play()});
Promise.all([loaded,document.fonts.ready]).then(()=>{OPENER.ready=true;draw(0);if(!clean)play()});
