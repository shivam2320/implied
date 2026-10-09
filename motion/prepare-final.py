from pathlib import Path
import json,re,subprocess,wave
import numpy as np

root=Path(__file__).parent
dest=root/'final-v3'
(dest/'assets').mkdir(parents=True,exist_ok=True)
(dest/'out').mkdir(exist_ok=True)
source=root/'assets/justin-original.mp3'
wav=dest/'assets/justin-original.wav'
subprocess.run(['ffmpeg','-y','-loglevel','error','-i',str(source),'-ar','44100','-ac','1',str(wav)],check=True)
with wave.open(str(wav),'rb') as f:
    sr=f.getframerate(); samples=np.frombuffer(f.readframes(f.getnframes()),dtype=np.int16)
result=subprocess.run(['ffmpeg','-hide_banner','-i',str(source),'-af','silencedetect=noise=-35dB:d=0.2','-f','null','-'],capture_output=True,text=True,check=True)
starts=[float(x) for x in re.findall(r'silence_start: ([0-9.]+)',result.stderr)]
ends=[float(x) for x in re.findall(r'silence_end: ([0-9.]+)',result.stderr)]
assert len(starts)==len(ends)==35, 'Review required: narration pause structure changed'
# Keep the beginning and end of pauses to protect breath and consonant tails.
# Only remove the silent middle, with no pitch or speed changes.
cuts=[]
for a,b in zip(starts,ends):
    if b-a>.45: cuts.append((a+.14,b-.14))
offset=.12
def retime(t): return offset+t-sum(max(0,min(t,b)-a) for a,b in cuts if t>a)
parts=[np.zeros(round(offset*sr),dtype=np.int16)]; at=0
for a,b in cuts:
    parts.append(samples[at:round(a*sr)]);at=round(b*sr)
parts.append(samples[at:round(starts[-1]*sr)]);parts.append(np.zeros(round(.2*sr),dtype=np.int16))
audio=np.concatenate(parts)
with wave.open(str(dest/'assets/justin-narration.wav'),'wb') as f:
    f.setnchannels(1);f.setsampwidth(2);f.setframerate(sr);f.writeframes(audio.tobytes())
clip_starts=[0]+ends[:-1]
labels=["Everyone watches Bitcoin's price","But price is only one number","And the market is pricing a lot more than one number","It's pricing $75K","$80K","$82K","Tonight","Friday","Month-end","The problem is","those odds are scattered everywhere","We wanted to see the market's view of Bitcoin as one thing","So we built Implied","Implied takes compatible prediction markets and turns them into one probability surface","Now $80K isn't a guess","It has odds","You can see the median","The expected range","The tails","Any price you care about","And when the market changes","you can see exactly what changed","Did expectations move higher?","Did downside widen?","What repriced?","You can even see where capital is positioned","and where different holders disagree","Because watching price tells you what happened","We want to know what the market is pricing next","Price is a point","The market","is a distribution","Implied","See the odds behind","Bitcoin"]
clips=[dict(text=s,start=retime(a),end=retime(b),source_start=a,source_end=b) for s,a,b in zip(labels,clip_starts,starts)]
shot_first=[0,1,2,3,9,11,12,13,14,16,20,22,25,27,28,29,32]
boundaries=[0]+[clips[i]['start']-.1 for i in shot_first[1:]]
duration=round(len(audio)/sr+1.5,3)
timing=dict(duration=duration,boundaries=boundaries+[duration],clips=clips,voice_id='DtQLDxHbTiQTpVVanTy1',generation_id='wksejfkO6yhveOcsVlYL',original_duration=len(samples)/sr,pause_seconds_removed=sum(b-a for a,b in cuts),audio_duration=len(audio)/sr)
(dest/'timing.json').write_text(json.dumps(timing,indent=2))
bundle=json.loads((root/'work/dashboard-current.json').read_text())['data']
s=bundle['distribution'];cur=s['distribution'];hist=bundle['distribution_history']['points']
bytime={p['observed_at']:p for p in hist}
baseline=bundle['distribution_shift']['windows']['1h']
previous=bytime.get(baseline['baseline_at'])
assert previous, 'The actual comparison baseline must exist in captured history'
levels=next(l for l in bundle['sentiment_core']['levels'] if l['expiry_date']==s['expires_at'])
outcomes=bundle['holder_snapshot']['outcomes'];above=next(o for o in outcomes if o['label']=='above');below=next(o for o in outcomes if o['label']=='below')
cohorts=[]
for key,label in [('whales','Whales'),('dolphins','Dolphins'),('shrimps','Shrimps')]:
    a=above['composition'][key]['aum_usd'];b=below['composition'][key]['aum_usd']
    cohorts.append(dict(label=label,above=a,below=b,total=a+b,above_fraction=a/(a+b) if a+b else None))
rows=[dict(strike=m['structure']['strike'],quote=m['executable_quote']['midpoint'],title=m['title']) for m in bundle['raw_markets'] if m.get('structure',{}).get('basis')=='terminal' and m['structure'].get('comparator')=='gte' and m.get('selected_fit_input')]
data=dict(spot=s['spot'],median=cur['median'],params=cur['params'],previous=previous['distribution']['params'],previousMedian=previous['distribution']['median'],q=cur['quantiles'],previousQ=previous['distribution']['quantiles'],expiry=s['expires_at'],observed=s['observed_at'],previousAt=previous['observed_at'],above=cur['probability_above_spot'],rows=rows,cohorts=cohorts,holderAbove=above['aum_usd']/(above['aum_usd']+below['aum_usd']),coverage=bundle['holder_snapshot']['coverage']['included_markets'],support=levels['support'],resistance=levels['resistance'],history=hist)
(dest/'data.json').write_text(json.dumps(data,indent=2))
print(json.dumps({k:timing[k] for k in ['duration','audio_duration','pause_seconds_removed']}))
print('Shot boundaries:',[round(x,2) for x in boundaries])
