import {chromium} from '/Users/shivamalekar/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import {mkdir,writeFile,readFile,readdir,unlink} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
const root=new URL('.',import.meta.url).pathname;
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--autoplay-policy=no-user-gesture-required']});
const page=await browser.newPage({viewport:{width:1920,height:1080}});let errors=[];
page.on('pageerror',e=>errors.push(e.message));
await page.goto(pathToFileURL(root+'index.html').href+'?clean=1');await page.waitForFunction(()=>window.OPENER?.ready);await page.evaluate(()=>document.fonts.ready);
const timing=JSON.parse(await readFile(root+'timing.json','utf8'));
await mkdir(root+'out/qa',{recursive:true});
for(const f of await readdir(root+'out/qa'))if(f.endsWith('.png'))await unlink(root+'out/qa/'+f);
const times=timing.boundaries.slice(0,-1).map((b,i)=>Math.min(timing.boundaries[i+1]-.15,b+(timing.boundaries[i+1]-b)*.65));
times.push(...[0,.4,2,12.7,15,17,18,19,23,24,26.8,27.8,29,30,31.5,32.5,37.5,38.8,39.8,42.8,49.7,50.8,51.7,53.5,56.8,1.6,2.3,2.6,3.1]);
for(let i=0;i<times.length;i++){const t=times[i];await page.evaluate(t=>OPENER.seek(t),t);await page.screenshot({path:root+`out/qa/${String(i).padStart(2,'0')}-${t.toFixed(2)}.png`})}
// Verify all transitions and every quarter second for runtime correctness.
for(let t=0;t<timing.duration;t+=.25)await page.evaluate(t=>OPENER.seek(t),t);
if(errors.length)throw Error(errors.join('\n'));
const verified=await page.evaluate(()=>({duration:OPENER.DURATION,ready:OPENER.ready,thresholdProbability:1-cdf(80000),baseline:DATA.previousAt,observed:DATA.observed}));
await writeFile(root+'out/qa/runtime.json',JSON.stringify(verified,null,2));console.log('Verified runtime and captured '+times.length+' key frames.',verified);
if(process.argv.includes('--export')){
 const total=Math.ceil(timing.duration*60);
 const ff=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-framerate','60','-vcodec','mjpeg','-i','pipe:0','-i',root+'out/final-soundtrack.m4a','-map','0:v','-map','1:a','-c:v','libx264','-preset','fast','-crf','17','-pix_fmt','yuv420p','-c:a','copy','-t',String(timing.duration),'-movflags','+faststart',root+'out/implied-launch-final-v5.mp4'],{stdio:['pipe','inherit','inherit']});
 ff.stdin.on('error',e=>{throw e});
 for(let i=0;i<total;i++){
  const jpg=await page.evaluate(t=>{OPENER.seek(t);return document.querySelector('canvas').toDataURL('image/jpeg',.96).split(',')[1]},i/60);
  if(!ff.stdin.write(Buffer.from(jpg,'base64')))await once(ff.stdin,'drain');
  if(i%300===0)console.log(`Export ${i}/${total} (${i/60}s)`);
 }
 ff.stdin.end();const [code]=await once(ff,'close');if(code!==0)throw Error('ffmpeg exited '+code);console.log('Rendered final MP4 at 1920×1080, 60fps, with Justin Case narration.');
}
await browser.close();
