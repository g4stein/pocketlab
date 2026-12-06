import json, base64, os, urllib.request
K=open('.secrets/xi_key').read().strip()
VOICE="cjVigY5qzO86Huf0OWal"  # Eric · smooth, trustworthy
lines=json.load(open('vo.json'))
os.makedirs('public/vo',exist_ok=True)
total=0
for i,l in enumerate(lines):
    body={"text":l["text"],"model_id":"eleven_multilingual_v2",
          "voice_settings":{"stability":0.45,"similarity_boost":0.8,"style":0.25,"use_speaker_boost":True,"speed":1.04}}
    if i: body["previous_text"]=lines[i-1]["text"]
    if i+1<len(lines): body["next_text"]=lines[i+1]["text"]
    req=urllib.request.Request(f"https://api.elevenlabs.io/v1/text-to-speech/{VOICE}/with-timestamps?output_format=mp3_44100_128",
        data=json.dumps(body).encode(),headers={"xi-api-key":K,"content-type":"application/json"})
    d=json.load(urllib.request.urlopen(req,timeout=120))
    open(f'public/vo/{l["id"]}.mp3','wb').write(base64.b64decode(d["audio_base64"]))
    a=d["alignment"]; dur=a["character_end_times_seconds"][-1]
    words=[];cur="";st=None;last=0
    for ch,s,e in zip(a["characters"],a["character_start_times_seconds"],a["character_end_times_seconds"]):
        if ch.strip()=="":
            if cur: words.append({"w":cur,"s":st,"e":last}); cur=""; st=None
        else:
            if st is None: st=s
            cur+=ch; last=e
    if cur: words.append({"w":cur,"s":st,"e":last})
    json.dump({"dur":dur,"words":words},open(f'public/vo/{l["id"]}.json','w'))
    total+=dur; print(l["id"], round(dur,2),"s", len(l["text"]),"chars")
print("total voice", round(total,1),"s")
