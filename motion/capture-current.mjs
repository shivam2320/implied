import {chromium} from '/Users/shivamalekar/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
const root=new URL('.',import.meta.url).pathname;
const env=Object.fromEntries((await readFile(root+'../dashboard/.env.local','utf8')).split('\n').filter(s=>s.includes('=')&&!s.startsWith('#')).map(s=>{const i=s.indexOf('=');return [s.slice(0,i),s.slice(i+1)]}));
const bundle=await readFile(root+'work/dashboard-current.json','utf8');
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
const page=await browser.newPage({viewport:{width:1600,height:1000},deviceScaleFactor:2});
await mkdir(root+'assets/current-ui',{recursive:true});
await page.route('**/v1/**',async route=>{const path=new URL(route.request().url());if(path.pathname.includes('/assets/BTC/dashboard')){return route.fulfill({contentType:'application/json',body:bundle})}const response=await page.request.get('https://implied.osirislabs.xyz'+path.pathname+path.search,{headers:{'x-api-key':env.NEXT_PUBLIC_API_KEY}});await route.fulfill({response})});
let shots={};
for(const [name,query] of [['overview','view=overview'],['distribution','view=surface&section=surface-distribution'],['threshold','view=surface&section=surface-probability'],['history','view=surface&section=surface-term'],['holders','view=holders'],['repricing','view=repricing&section=repricing-market&window=1h']]){
 await page.goto('http://localhost:3000/?'+query,{waitUntil:'networkidle'});await page.locator('.overview-theme').waitFor();await page.waitForFunction(()=>!document.querySelector('main')?.textContent.includes('Loading'));
 if(name==='threshold'){await page.locator('.threshold-query input').fill('80000')}
 await page.screenshot({path:root+'assets/current-ui/'+name+'.png'});
 shots[name]={title:await page.locator('.page-heading h1').innerText(),panels:await page.locator('main .panel:visible h3').allTextContents()};
 if(name==='distribution'){await page.locator('main .panel:visible').screenshot({path:root+'assets/current-ui/distribution-panel.png'})}
 if(name==='threshold'){await page.locator('main .panel:visible').screenshot({path:root+'assets/current-ui/threshold-panel.png'});shots.threshold.result=await page.locator('.threshold-result').innerText()}
 if(name==='holders'){await page.locator('main .panel:visible').screenshot({path:root+'assets/current-ui/holders-panel.png'})}
 if(name==='repricing'){await page.locator('main .panel:visible').filter({has:page.locator('h3',{hasText:'Distribution History'})}).screenshot({path:root+'assets/current-ui/history-panel.png'})}
 console.log('Captured '+name);
}
await writeFile(root+'work/current-ui.json',JSON.stringify(shots,null,2));await browser.close();
