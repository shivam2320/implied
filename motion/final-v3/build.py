from pathlib import Path
import base64,json,subprocess,io
from PIL import Image
root=Path(__file__).parent
timing=json.loads((root/'timing.json').read_text());duration=timing['duration']
voice=root/'assets/justin-narration.wav'
normalized=root/'assets/justin-normalized.wav'
subprocess.run(['ffmpeg','-y','-loglevel','error','-i',str(voice),'-af','loudnorm=I=-16:TP=-1.5:LRA=9','-ar','48000',str(normalized)],check=True)
sound=root/'out/final-soundtrack.m4a'
subprocess.run(['ffmpeg','-y','-loglevel','error','-i',str(root.parent/'work/score.wav'),'-i',str(normalized),'-filter_complex',f'[0:a]volume=0.16,afade=t=in:d=0.3,afade=t=out:st={duration-1.4}:d=1.4[m];[1:a]apad=whole_dur={duration}[v];[m][v]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.97:level=false[a]','-map','[a]','-t',str(duration),'-ar','48000','-c:a','aac','-b:a','256k',str(sound)],check=True)
assets={}
for key,file in [('distribution','distribution.png'),('distributionPanel','distribution-panel.png'),('repricing','repricing.png')]:
    im=Image.open(root.parent/'assets/current-ui'/file).convert('RGB');out=io.BytesIO();im.save(out,format='JPEG',quality=97,subsampling=0)
    assets[key]='data:image/jpeg;base64,'+base64.b64encode(out.getvalue()).decode()
font=base64.b64encode((root.parent/'assets/space-grotesk.ttf').read_bytes()).decode()
audio=base64.b64encode(sound.read_bytes()).decode()
gsap=(root.parent/'assets/gsap.min.js').read_text();js=(root/'film.js').read_text();data=(root/'data.json').read_text();candles=(root/'candles.json').read_text()
html=f'''<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Implied — See the odds behind Bitcoin</title>
<!-- Bang Motion by Bang Tutorial, MIT. Adapted journalism starter's fixed-stage camera-world and deterministic GSAP timeline. -->
<style>@font-face{{font-family:Space;src:url(data:font/ttf;base64,{font})}}*{{box-sizing:border-box;margin:0}}body{{background:#050708;overflow:hidden;color:#f4f1eb}}#stage{{position:fixed;left:50%;top:50%;width:1920px;height:1080px;transform:translate(-50%,-50%) scale(var(--fit));overflow:hidden}}#world{{position:absolute;inset:0}}canvas{{width:1920px;height:1080px}}#debug{{display:none;position:fixed;bottom:12px;left:10%;width:80%;gap:12px;align-items:center;background:#0b0d0e;padding:12px;color:#fff;font:14px monospace}}#debug input{{flex:1}}button{{padding:8px}}</style></head><body><div id="stage"><div id="world"><canvas width="1920" height="1080"></canvas></div></div><audio preload="auto" src="data:audio/mp4;base64,{audio}"></audio><div id="debug"><button id="play">Play</button><input id="scrub" type="range" min="0" max="{duration}" step=".01"><span id="clock"></span></div><script>{gsap}</script><script>const DATA={data};const TIMING={json.dumps(timing)};const ASSETS={json.dumps(assets)};
const CANDLES={candles};{js}</script></body></html>'''
(root/'index.html').write_text(html)
print('Built offline film and final Justin soundtrack:',duration,'seconds')
