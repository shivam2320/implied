import { chromium } from '/Users/shivamalekar/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import {mkdir,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
const root=new URL('.',import.meta.url).pathname;
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',args:['--autoplay-policy=no-user-gesture-required']});
const page=await browser.newPage({viewport:{width:1920,height:1080}});let errors=[];page.on('pageerror',e=>errors.push(e.message));
await page.goto(pathToFileURL(root+'index.html').href+'?clean=1');await page.waitForFunction(()=>window.OPENER?.ready);await page.evaluate(()=>document.fonts.ready);
const times=[.7,2.8,6,11,16,19,22,24,26,29,35,39,41,45.5];
await mkdir(root+'out/revised-frames',{recursive:true});
for(const t of times){await page.evaluate(t=>OPENER.seek(t),t);await page.screenshot({path:root+`out/revised-frames/t${t}.png`});}
if(errors.length)throw Error(errors.join('\n'));console.log('Verified runtime and captured revised key frames.');
if(process.argv.includes('--export')){
 const duration=await page.evaluate(()=>OPENER.DURATION);const total=Math.ceil(duration*60);
 const ff=spawn('ffmpeg',['-y','-loglevel','error','-f','image2pipe','-framerate','60','-vcodec','mjpeg','-i','pipe:0','-i',root+'out/revised-soundtrack.m4a','-map','0:v','-map','1:a','-c:v','libx264','-preset','fast','-crf','18','-pix_fmt','yuv420p','-c:a','copy','-t',String(duration),'-movflags','+faststart',root+'out/implied-launch-v2-preview.mp4'],{stdio:['pipe','inherit','inherit']});
 ff.stdin.on('error',e=>{throw e});
 for(let i=0;i<total;i++){
  const jpg=await page.evaluate(t=>{OPENER.seek(t);return document.querySelector('canvas').toDataURL('image/jpeg',.94).split(',')[1]},i/60);
  if(!ff.stdin.write(Buffer.from(jpg,'base64')))await once(ff.stdin,'drain');
  if(i%300===0)console.log(`Export ${i}/${total} (${i/60}s)`);
 }
 ff.stdin.end();const [code]=await once(ff,'close');if(code!==0)throw Error('ffmpeg exited '+code);console.log(`Rendered ${duration}s MP4, 1920×1080, 60fps.`);
}
await browser.close();
