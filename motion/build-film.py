from pathlib import Path
import json,base64,subprocess
root=Path(__file__).parent
bundle=json.loads((root/'work/dashboard-source.json').read_text());d=bundle.get('data',bundle)
snap=d['distribution'];cur=snap['distribution'];hist=d['distribution_history']['points']
from datetime import datetime
now=datetime.fromisoformat(snap['observed_at'].replace('Z','+00:00'))
previous=min(hist,key=lambda p:abs((now-datetime.fromisoformat(p['observed_at'].replace('Z','+00:00'))).total_seconds()-3600))
raw=[m for m in d['raw_markets'] if m.get('structure',{}).get('basis')=='terminal' and m['structure'].get('comparator')=='gte' and m.get('selected_fit_input')]
raw.sort(key=lambda m:m['structure']['strike'])
rows=[dict(strike=m['structure']['strike'],quote=m['executable_quote']['midpoint'],native=m['selected_fit_input']['native_probability']) for m in raw]
levels=next(l for l in d['sentiment_core']['levels'] if l['expiry_date']==snap['expires_at'])
support=max(l['price'] for l in levels['support'] if l['price']<snap['spot']);resistance=min(l['price'] for l in levels['resistance'] if l['price']>snap['spot'])
smart={}
for outcome in d['holder_snapshot']['outcomes']:
 for h in outcome.get('top_holders',[]):
  if h.get('smart_score') is None:continue
  key=h['wallet_address'];row=smart.setdefault(key,dict(score=h['smart_score'],above=0,below=0));row[outcome['label']]+=h['aum_usd']
smart=sorted(smart.values(),key=lambda r:r['score'],reverse=True)[:3]
DATA=dict(params=cur['params'],previous=previous['distribution']['params'],spot=snap['spot'],median=cur['median'],q=cur['quantiles'],above=cur['probability_above_spot'],rows=rows,observed=snap['observed_at'],expiry=snap['expires_at'],previousAt=previous['observed_at'],constraints=snap['quality']['market_count'],support=support,resistance=resistance,dispersion=cur['annualized_dispersion'],smart=smart,smartMax=max(max(r['above'],r['below']) for r in smart),holderCoverage=d['holder_snapshot']['coverage']['included_markets'],sentiment=[dict(at=p['observed_at'],label=p['interpretation']['sentiment_label'],score=p['interpretation']['sentiment_score']) for p in hist])
(root/'work/capture.json').write_text(json.dumps(DATA,indent=2))
timing=json.loads((root/'timing.json').read_text());duration=timing['duration']
# A Jasper file and an approved timing map can be supplied without changing the renderer.
voice=root/'assets/jasper-narration.mp3';narration_ready=voice.exists()
score=root/'work/score.wav';audio=root/'out/revised-soundtrack.m4a'
if narration_ready:
 subprocess.run(['ffmpeg','-y','-loglevel','error','-i',str(score),'-i',str(voice),'-filter_complex',f'[0:a]volume=0.45,afade=t=out:st={duration-1}:d=1[m];[m][1:a]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.94[a]','-map','[a]','-t',str(duration),'-c:a','aac','-b:a','192k',str(audio)],check=True)
else:
 subprocess.run(['ffmpeg','-y','-loglevel','error','-i',str(score),'-af',f'afade=t=out:st={duration-1}:d=1','-t',str(duration),'-c:a','aac','-b:a','192k',str(audio)],check=True)
font=base64.b64encode((root/'assets/space-grotesk.ttf').read_bytes()).decode();gsap=(root/'assets/gsap.min.js').read_text();js=(root/'film.js').read_text()
header='''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>IMPLIED — Trading Bitcoin?</title>
<!-- Bang Motion, Bang Tutorial (MIT). Adapted fixed-stage, camera-world, GSAP timeline and deterministic export architecture. -->
<style>@font-face{font-family:Space;src:url(data:font/ttf;base64,FONT)}*{box-sizing:border-box;margin:0}body{background:#000;overflow:hidden;color:#e9eaec;font-family:Space,system-ui}#stage{position:fixed;left:50%;top:50%;width:1920px;height:1080px;transform:translate(-50%,-50%) scale(var(--fit));overflow:hidden}#world{position:absolute;inset:0}canvas{width:1920px;height:1080px}#debug{display:none;position:fixed;bottom:10px;left:10%;width:80%;background:#141518;padding:12px;z-index:10}#debug input{width:90%}button{padding:8px}</style></head><body><div id="stage"><div id="world"><canvas id="film" width="1920" height="1080"></canvas></div></div><audio id="sound" preload="auto" src="data:audio/mp4;base64,AUDIO"></audio><div id="debug"><button id="play">▶</button> <input id="scrub" type="range" min="0" max="DURATION" step=".01"><span id="clock"></span></div><script>GSAP</script><script>const DATA=DATAJSON;const TIMING=TIMINGJSON;const NARRATION_READY=READY;const AUDIO_READY=true;
'''
header=header.replace('FONT',font).replace('AUDIO"',base64.b64encode(audio.read_bytes()).decode()+'"').replace('DURATION',str(duration)).replace('<script>GSAP</script>','<script>'+gsap+'</script>').replace('DATAJSON',json.dumps(DATA)).replace('TIMINGJSON',json.dumps(timing)).replace('READY;',str(narration_ready).lower()+';')
(root/'index.html').write_text(header+js+'</script></body></html>')
print(f'Built {duration}s animation; Jasper narration ready: {narration_ready}.')
