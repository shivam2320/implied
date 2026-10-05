
const W=1920,H=1080,DURATION=TIMING.duration,canvas=document.querySelector('canvas'),c=canvas.getContext('2d'),audio=document.querySelector('audio');
const green='#3fe08f',teal='#2dd4bf',white='#e9eaec',muted='#8b9390';
const clamp=(v,a=0,b=1)=>Math.max(a,Math.min(b,v)),ease=v=>1-Math.pow(1-clamp(v),3),lerp=(a,b,v)=>a+(b-a)*v;
const gate=(t,a,b)=>ease((t-a)/.65)*(1-ease((t-b)/.4));
const usd=v=>'$'+Math.round(v).toLocaleString('en-US'),pct=v=>(v*100).toFixed(1)+'%';
function text(s,x,y,size=40,color=white,weight=500,align='left'){c.fillStyle=color;c.font=`${weight} ${size}px Space`;c.textAlign=align;c.fillText(s,x,y);}
function line(x1,y1,x2,y2,color,width=1){c.strokeStyle=color;c.lineWidth=width;c.beginPath();c.moveTo(x1,y1);c.lineTo(x2,y2);c.stroke();}
function round(x,y,w,h,r=20,fill='#0c0d0f',stroke='#26312c'){c.beginPath();c.roundRect(x,y,w,h,r);if(fill){c.fillStyle=fill;c.fill()}if(stroke){c.strokeStyle=stroke;c.lineWidth=1.5;c.stroke()}}
function dot(x,y,r=6,color=green){c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
function erf(x){const sign=x<0?-1:1;x=Math.abs(x);let t=1/(1+.3275911*x);return sign*(1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-.284496736)*t+.254829592)*t*Math.exp(-x*x))}
function cdf(p,a=DATA.params){const norm=(m,s)=>(1+erf((Math.log(p)-m)/(s*Math.SQRT2)))/2;return a.lambda*norm(a.mu1,a.sigma1)+(1-a.lambda)*norm(a.mu2,a.sigma2)}
function pdf(p,a=DATA.params){const n=(m,s)=>Math.exp(-.5*((Math.log(p)-m)/s)**2)/(p*s*Math.sqrt(2*Math.PI));return a.lambda*n(a.mu1,a.sigma1)+(1-a.lambda)*n(a.mu2,a.sigma2)}
const plot={x:200,y:430,w:1520,h:440},lo=79000,hi=92000,base=850;
const sx=p=>plot.x+(p-lo)/(hi-lo)*plot.w,sy=(p,a)=>base-pdf(p,a)*1450000;
function curve(a,progress=1,color=green,fill=true){c.beginPath();let count=Math.floor(300*clamp(progress));for(let i=0;i<=count;i++){let p=lerp(lo,hi,i/300),x=sx(p),y=sy(p,a);i?c.lineTo(x,y):c.moveTo(x,y)}c.strokeStyle=color;c.lineWidth=5;c.lineJoin='round';if(color===green){c.shadowColor=green;c.shadowBlur=12}c.stroke();c.shadowBlur=0;if(fill&&count>1){c.lineTo(sx(lerp(lo,hi,count/300)),base);c.lineTo(sx(lo),base);c.closePath();let g=c.createLinearGradient(0,450,0,base);g.addColorStop(0,'#3fe08f30');g.addColorStop(1,'#3fe08f03');c.fillStyle=g;c.fill()}}
function region(l,h,color){c.beginPath();c.moveTo(sx(l),base);for(let i=0;i<=80;i++){let p=lerp(l,h,i/80);c.lineTo(sx(p),sy(p,DATA.params))}c.lineTo(sx(h),base);c.closePath();c.fillStyle=color;c.fill()}
function cursor(x,y,t,click=0){c.save();c.translate(x,y);c.beginPath();c.moveTo(0,0);c.lineTo(0,34);c.lineTo(10,25);c.lineTo(18,42);c.lineTo(25,38);c.lineTo(17,23);c.lineTo(31,23);c.closePath();c.fillStyle=white;c.fill();c.strokeStyle='#050907';c.lineWidth=3;c.stroke();if(click>0){c.beginPath();c.arc(8,12,35*click,0,Math.PI*2);c.strokeStyle=`rgba(63,224,143,${1-click})`;c.stroke()}c.restore()}
function headline(lines,t,start,end,x=140,y=210,size=82){const a=gate(t,start,end);if(!a)return;c.save();c.globalAlpha=a;const k=ease((t-start)/.8);c.translate(x+(1-k)*55,y);c.filter=`blur(${(1-k)*9}px)`;lines.forEach((s,i)=>text(s,0,i*(size*1.12),size));c.restore()}
function chip(s,x,y,w,color=green){round(x,y,w,54,12,'#13261c','#2c553f');text(s,x+20,y+37,30,color)}
function grid(t){c.save();let drift=Math.sin(t*.22)*12;c.translate(drift,Math.cos(t*.18)*8);for(let x=80;x<1920;x+=95)line(x,310,x,990,'#193026',1);for(let y=330;y<1000;y+=82)line(65,y,1860,y,'#193026',1);c.restore()}
function draw(seconds){let t=storyTime(seconds);c.resetTransform();c.clearRect(0,0,W,H);c.fillStyle='#060908';c.fillRect(0,0,W,H);let g=c.createRadialGradient(1200+Math.sin(t*.18)*80,730,0,1200,730,1000);g.addColorStop(0,'#10251b');g.addColorStop(.7,'#080d0b');g.addColorStop(1,'#060908');c.fillStyle=g;c.fillRect(0,0,W,H);
 c.save();c.globalAlpha=.23;grid(t);c.restore();
 // Persistent camera/world. Gentle parallax plus motivated framing of the chart.
 let zoom=1+Math.sin(t*.24)*.008,camX=0,camY=0;
 if(t<4){zoom=1;camY=0}
 if(t>=25&&t<32){const phase=t<27.3?0:t<29.6?1:2;const target=phase===0?-160:phase===1?160:0;camX=target*Math.sin(clamp((t-25)/7)*Math.PI);zoom+=.07*Math.sin(clamp((t-25)/7)*Math.PI)}
 c.save();c.translate(W/2+camX,H/2+camY);c.scale(zoom,zoom);c.translate(-W/2,-H/2);
 const curveO=ease((t-11)/3),fragmentO=gate(t,4,12.7);
 if(t<4){c.save();const first=t<1.4;const entry=ease(t/.45);c.globalAlpha=entry;
 if(first){c.translate(480,615);c.rotate(-.16);dot(0,0,140,'#f7931a');text('₿',0,76,210,'#fff',600,'center');c.restore();c.save();text('Trading',710,585,142);text('Bitcoin?',710,735,142)}
 else{const k=ease((t-1.4)/.5);c.translate(lerp(30,0,k),0);text('Want to know what future',960,478,79,white,500,'center');text('the market is pricing',960,588,92,white,500,'center');text('for Bitcoin?',960,703,98,green,500,'center');line(280,850,1640,850,'#345544',2);dot(sx(DATA.spot),850,8,green)}c.restore()}
 if(t>=4&&t<14){const gather=ease((t-10)/3);const visible=DATA.rows.filter(r=>r.strike>=80000&&r.strike<=92000);visible.forEach((row,i)=>{const col=i%4,r=Math.floor(i/4),xx=100+col*440,yy=420+r*230;let cx=lerp(xx,sx(row.strike)-80,gather),cy=lerp(yy,sy(row.strike,DATA.params),gather);c.save();c.globalAlpha=fragmentO*(1-gather*.6);c.translate(cx,cy+Math.sin(t*.8+i)*5*(1-gather));c.rotate((i%2?1:-1)*.035*(1-gather));round(0,0,400*(1-gather)+14*gather,180*(1-gather)+14*gather,18,'#111916','#304238');if(gather<.7){text('BTC above '+usd(row.strike),22,53,32);text(pct(row.native),22,117,49,green);text('Oct 6 · 16:00 UTC',22,154,30,muted)}c.restore()})}
 if(t>=10){c.save();c.globalAlpha=curveO;for(let p=80000;p<=92000;p+=2000){line(sx(p),425,sx(p),base,'#23392e',1);text('$'+p/1000+'k',sx(p),base+54,31,muted,500,'center')}line(plot.x,base,plot.x+plot.w,base,'#3d5246',2);curve(DATA.params,ease((t-11)/3));c.restore()}
 if(t>=10&&t<17){c.save();c.globalAlpha=gate(t,10.1,16.6);chip('Selected settlement · Oct 6',1080,328,560);DATA.rows.forEach((row,i)=>{if(row.strike<lo||row.strike>hi)return;let v=ease((t-10.2-i*.055)/1.9);dot(sx(row.strike),lerp(1000-i%3*160,sy(row.strike,DATA.params),v),5,white)});c.restore()}
 if(t>=17&&t<25){c.save();let a=gate(t,17,24.65);c.globalAlpha=a;let b=ease((t-18.1)/1.2);region(DATA.q.p05,DATA.q.p95,'#3fe08f12');region(lerp(DATA.median,DATA.q.p25,b),lerp(DATA.median,DATA.q.p75,b),'#3fe08f32');let x=sx(DATA.median);line(x,460,x,850,teal,2);text('Median '+usd(DATA.median),x-80,390,38,green,500,'center');
 if(t>18.8){let s=sx(DATA.support),r=sx(DATA.resistance);line(s,440,s,850,'#f0b90b',3);line(r,440,r,850,'#f6465d',3);text('Support',s-12,475,32,'#f0b90b',500,'right');text(usd(DATA.support),s-12,516,34,'#f0b90b',500,'right');text('Resistance',r+15,475,32,'#f6465d');text(usd(DATA.resistance),r+15,516,34,'#f6465d')}
 text('50% range',sx(DATA.median),760,33,white,500,'center');text(usd(DATA.q.p25)+' – '+usd(DATA.q.p75),sx(DATA.median),805,30,white,500,'center');chip('Settlement · Oct 6',1270,325,425);
 if(t>20.3){c.globalAlpha=a*ease((t-20.3)/.65);round(1230,585,480,210,20,'#0b1711','#356347');text('Probability above '+usd(86000),1262,633,32,muted);text(pct(1-cdf(86000)),1262,710,76,green);text('Fitted · selected settlement',1262,763,30,muted);line(sx(86000),450,sx(86000),850,green,2);cursor(lerp(1510,1260,ease((t-20.5)/.6)),lerp(365,613,ease((t-20.5)/.6)),t,clamp((t-21.1)/.6))}c.restore()}
 if(t>=25&&t<32){c.save();c.globalAlpha=gate(t,25,31.65);
 const phase=t<27.3?0:t<29.6?1:2;
 if(phase===0){region(lo,DATA.q.p05,'#2dd4bf65');line(sx(DATA.q.p05),470,sx(DATA.q.p05),850,teal,3);text('5% lower-tail boundary',sx(DATA.q.p05)-30,540,35,teal,500,'right');text(usd(DATA.q.p05),sx(DATA.q.p05)-30,599,55,white,500,'right')}
 else if(phase===1){region(DATA.q.p95,hi,'#3fe08f65');line(sx(DATA.q.p95),470,sx(DATA.q.p95),850,green,3);text('5% upper-tail boundary',sx(DATA.q.p95)+30,540,35,green);text(usd(DATA.q.p95),sx(DATA.q.p95)+30,599,55)}
 else{region(DATA.q.p05,DATA.q.p95,'#3fe08f25');let x1=sx(DATA.q.p05),x2=sx(DATA.q.p95);line(x1,950,x2,950,teal,4);line(x1,937,x1,963,teal,4);line(x2,937,x2,963,teal,4);text('Implied dispersion',960,949,38,white,500,'center');text(pct(DATA.dispersion)+' · annualized fitted width',960,1005,35,muted,500,'center')}
 c.restore()}
 if(t>=32&&t<39){c.save();c.globalAlpha=gate(t,32,38.65);round(220,380,1480,555,24,'#0d1611','#355441');text('Holder Positioning',265,445,38);text('Historical smart score',285,530,33,muted);text('Bullish-side capital',825,530,33,green);text('Bearish-side capital',1325,530,33,'#f6465d');
 DATA.smart.slice(0,3).forEach((row,i)=>{let y=620+i*100;let p=ease((t-32.6-i*.18)/.7);text(row.score.toFixed(1),285,y,48,white);round(825,y-36,Math.max(5,260*row.above/DATA.smartMax*p),35,7,green,null);text(usd(row.above),825,y+43,33,white);round(1325,y-36,Math.max(5,260*row.below/DATA.smartMax*p),35,7,'#f6465d',null);text(usd(row.below),1325,y+43,33,white)});
 text('Scored holder positions · '+DATA.holderCoverage+' covered markets',265,901,30,muted);c.restore()}
 if(t>=39&&t<45){c.save();c.globalAlpha=gate(t,39,44.65);const points=DATA.sentiment;const k=clamp((t-39.7)/3.8),i=Math.round(k*(points.length-1)),current=points[i];round(1210,410,480,250,22,'#0b1711','#35543f');text('Market-implied sentiment',1240,470,31,muted);text(current.label,1240,547,45,green);text(current.at.slice(11,16)+' UTC',1240,609,31,muted);const x=lerp(300,1610,k);line(300,950,1610,950,'#3b5145',3);dot(x,950,10,green);text(points[0].at.slice(11,16)+' UTC',300,1007,31,muted);text(points.at(-1).at.slice(11,16)+' UTC',1610,1007,31,muted,500,'right');curve(DATA.previous,1,teal,false);c.restore()}
 if(t>=45&&t<55){const role=t<48.25?0:t<51.5?1:2;c.save();c.globalAlpha=gate(t,45,54.65);if(role===0){let x=sx(DATA.spot);line(x,440,x,850,teal,2);region(DATA.spot,hi,'#3fe08f22');round(1260,450,430,210,20,'#101a14','#395a47');text('Above reference spot',1290,503,31,muted);text(pct(DATA.above),1290,585,75,green);text('Fitted probability',1290,632,30,muted)}else if(role===1){region(DATA.q.p05,DATA.q.p95,'#3fe08f16');region(lo,DATA.q.p05,'#2dd4bf44');region(DATA.q.p95,hi,'#3fe08f44');text('50% and 90% ranges · tail probabilities',960,974,39,muted,500,'center')}else{round(1230,430,500,350,20,'#0b1510','#35543f');text('Inspect the evidence',1265,492,36);text('Raw quotes',1265,565,34,muted);text('Fit provenance',1265,634,34,muted);text('Coverage & calibration',1265,703,34,green)}c.restore()}
 if(t>=55){c.save();let b=ease((t-55)/.8);c.globalAlpha=b;round(160,320,1600,620,24,null,'#32533f');region(DATA.q.p05,DATA.q.p95,'#3fe08f15');region(DATA.q.p25,DATA.q.p75,'#3fe08f32');region(lo,DATA.q.p05,'#2dd4bf65');region(DATA.q.p95,hi,'#3fe08f65');text('Downside',450,555,38,teal,500,'center');text('Upside',1470,555,38,green,500,'center');text('50% range',sx(DATA.median),740,35,white,500,'center');text(usd(DATA.q.p25)+' – '+usd(DATA.q.p75),sx(DATA.median),790,32,white,500,'center');text('90% range  '+usd(DATA.q.p05)+' – '+usd(DATA.q.p95),960,902,34,muted,500,'center');c.restore()}
 c.restore();
 // Brand and timeline persist outside the camera, as product identity.
 text('IMPLIED',100,92,40,white,600);dot(274,83,6,green);text('What prediction markets imply',100,131,30,muted);
 
 
 headline(['Probabilities, scattered across contracts'],t,4,9.65,140,255,68);
 headline(['One settlement. One probability distribution.'],t,10,16.65,140,254,68);
 headline(['Explore the market-implied outlook'],t,17,24.65,140,248,76);
 headline(['What is the downside risk?'],t,25,27.05,140,244,80);headline(['What is the upside chance?'],t,27.3,29.35,140,244,80);headline(['How volatile is the outlook?'],t,29.6,31.65,140,244,80);
 headline(['Smart money: bullish or bearish?'],t,32,38.65,140,248,82);
 headline(['Is trader sentiment changing?'],t,39,44.65,140,248,82);
 headline(['Traders → bullish or bearish?'],t,45,48.05,140,248,80);
 headline(['Risk teams → study ranges and tails'],t,48.25,51.3,140,248,70);
 headline(['Quants & researchers → test measurements'],t,51.5,54.7,140,248,63);
 headline(['What is the market pricing in?'],t,55,60.1,140,248,80);
 if(t>=56.3){c.save();c.globalAlpha=ease((t-56.3)/.8);chip('Explore the dashboard →',1260,952,555);text('implied-chi.vercel.app',100,995,43,green);c.restore()}
 
 
 
}
function storyTime(seconds){const real=TIMING.boundaries,story=[0,4,10,17,25,32,39,45,55,60];let i=0;while(i<8&&seconds>=real[i+1])i++;return lerp(story[i],story[i+1],clamp((seconds-real[i])/(real[i+1]-real[i])))}
const clock={t:0},tl=gsap.timeline({paused:true,onUpdate(){draw(clock.t);document.querySelector('#clock').textContent=clock.t.toFixed(1);document.querySelector('#scrub').value=clock.t},onComplete(){audio.currentTime=0;if(AUDIO_READY)audio.play().catch(()=>{});tl.play(0)}});tl.to(clock,{t:DURATION,duration:DURATION,ease:'none'},0);
function seek(t){tl.pause();tl.time(clamp(t,0,DURATION));draw(t)}
window.OPENER={W,H,DURATION,tl,seek,ready:false};
function fit(){document.documentElement.style.setProperty('--fit',Math.min(innerWidth/W,innerHeight/H))}window.addEventListener('resize',fit);fit();
const params=new URLSearchParams(location.search),clean=params.has('clean'),debug=params.has('debug');if(debug)document.querySelector('#debug').style.display='block';
async function play(){if(audio.paused){audio.currentTime=clock.t;try{if(AUDIO_READY)await audio.play();tl.play()}catch{tl.pause(0);draw(0)}}else{audio.pause();tl.pause()}}
document.querySelector('#play').onclick=play;document.querySelector('#scrub').oninput=e=>{audio.pause();seek(+e.target.value);audio.currentTime=+e.target.value};document.addEventListener('keydown',e=>{if(e.code==='Space'){e.preventDefault();play()}if(e.key.toLowerCase()==='r'){seek(0);audio.currentTime=0;play()}});document.addEventListener('click',()=>{if(!clean&&!debug&&tl.paused()&&clock.t===0)play()});
document.fonts.ready.then(()=>{window.OPENER.ready=true;draw(0);if(!clean){if(AUDIO_READY)play();else tl.play()}});
