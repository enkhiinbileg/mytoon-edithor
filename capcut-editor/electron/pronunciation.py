"""Local pronunciation rules. ONNX weights: seasonstudio/openvoice_tone_clone_onnx."""
import base64, io, json, re, sys, os, threading
from functools import lru_cache
from pathlib import Path
if __package__:
    from .mn_phrases import link_text
    from .mn_numbers import standard_rule
    from .mn_english import spoken_text
else:
    from mn_phrases import link_text
    from mn_numbers import standard_rule
    from mn_english import spoken_text
import numpy as np
import soundfile as sf

HOME = Path(os.environ.get("OMNIVOICE_HOME") or Path.home()/"Downloads"/"hooloi surgalt")
RULES = HOME/"pronunciation.json"
lock = threading.Lock()

def parts(text, rules):
    by_key = {r["key"].lower(): r for r in rules if r["key"] and not standard_rule(r["key"], r)}
    if not by_key:
        return [(link_text(spoken_text(text)),None)]
    alt = "|".join(re.escape(k) for k in sorted(by_key,key=len,reverse=True))
    pending, result, pos = "", [], 0
    for match in re.finditer(r"(?<!\w)(?:"+alt+r")(?!\w)",text,re.I):
        pending += link_text(spoken_text(text[pos:match.start()]))
        rule = by_key[match[0].lower()]
        if rule.get("transfer"):
            if re.search(r"\w",pending):
                result.append((pending.strip(),None))
            result.append((rule["say"],rule))
            pending = ""
        else:
            pending += rule["say"]
        pos = match.end()
    pending += link_text(spoken_text(text[pos:]))
    if not result or re.search(r"\w",pending):
        result.append((pending.strip(" ,;") if result else pending,None))
    return result

def wav64(x):
    buf=io.BytesIO()
    sf.write(buf,x,24000,format="WAV",subtype="PCM_16")
    return base64.b64encode(buf.getvalue()).decode()

def wave_data(data):
    return sf.read(io.BytesIO(base64.b64decode(data)),dtype="float32")[0]

def decode(data):
    import av
    frames=[]
    with av.open(io.BytesIO(base64.b64decode(data))) as container:
        resampler=av.AudioResampler(format="flt",layout="mono",rate=24000)
        for frame in container.decode(audio=0):
            frames.extend(x.to_ndarray().ravel() for x in resampler.resample(frame))
            if sum(map(len,frames)) > 24_000*16:
                raise ValueError("Бичлэг 15 секундээс урт байна.")
        frames.extend(x.to_ndarray().ravel() for x in resampler.resample(None))
    x=np.concatenate(frames)
    if len(x)>24000*15.2 or not np.isfinite(x).all():
        raise ValueError("15 секунд хүртэлх бичлэг сонгоно уу.")
    active=np.flatnonzero(abs(x)>max(.004,abs(x).max()*.025))
    if not len(active) or active[-1]-active[0]<3600:
        raise ValueError("Яриа сонсогдохгүй байна. Дахин бичнэ үү.")
    x=x[max(0,active[0]-1200):active[-1]+1800]
    return x*(.8/abs(x).max())

def recognize(x):
    import torch
    from scipy.signal import resample_poly
    from transformers import Wav2Vec2ForCTC,Wav2Vec2Processor
    torch.set_num_threads(4)
    repo="bayartsogt/wav2vec2-large-xlsr-mongolian"
    proc=Wav2Vec2Processor.from_pretrained(repo,local_files_only=True)
    net=Wav2Vec2ForCTC.from_pretrained(repo,local_files_only=True,use_kernels=False).eval()
    with torch.inference_mode():
        inp=proc(resample_poly(x,2,3),sampling_rate=16000,return_tensors="pt")
        return proc.batch_decode(net(inp.input_values).logits.argmax(-1))[0].strip()

@lru_cache(maxsize=2)
def model(name):
    import onnxruntime as ort
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=4
    return ort.InferenceSession(str(HOME/"models"/"tone_onnx"/name),opts,providers=["CPUExecutionProvider"])

def spectrogram(x,sr):
    from scipy.signal import resample_poly
    from math import gcd
    g=gcd(22050,sr)
    x=resample_poly(x,22050//g,sr//g)
    frames=np.lib.stride_tricks.sliding_window_view(np.pad(x,384,mode="reflect"),1024)[::256]
    return np.abs(np.fft.rfft(frames*np.hanning(1025)[:-1])).T[None].astype("float32")

def convert(data,ref,speed=1):
    from scipy.signal import resample_poly
    x=wave_data(data)
    y,sr=sf.read(ref,dtype="float32",always_2d=True)
    src=spectrogram(x,24000)
    dest=spectrogram(y[:sr*15].mean(axis=1),sr)
    with lock:
        enc=model("tone_color_extract_model.onnx")
        def tone(spec):
            return enc.run(None,{"input":spec.transpose(0,2,1)})[0][:,:,None]
        net=model("tone_clone_model.onnx")
        out=net.run([net.get_outputs()[0].name],dict(audio=src,audio_length=np.array([src.shape[2]],np.int64),
            src_tone=tone(src),dest_tone=tone(dest),tau=np.array([.3],np.float32)))[0].ravel()
    out=resample_poly(out,160,147)
    if not np.isfinite(out).all() or abs(out).max()<.001:
        raise ValueError("Хоолойн өнгө хувиргаж чадсангүй.")
    if speed!=1:
        import librosa
        out=librosa.effects.time_stretch(out,rate=float(speed))
    return out*min(.65/abs(out).max(),.065/(np.mean(out**2)**.5+1e-8))

def render(synth,reference,text,ckpt,use_ref,speed,steps,seed,path):
    rules=json.loads(RULES.read_text("utf8")) if RULES.exists() else []
    segments=parts(text,rules)
    if len(segments)==1 and not segments[0][1]:
        return synth(segments[0][0],ckpt,use_ref,speed,steps,seed,path)
    import tempfile,time
    start=time.perf_counter()
    ref,_=reference(ckpt)
    if not ref:
        raise ValueError("Сонгосон хоолойн жишиг бичлэг алга.")
    waves=[]
    with tempfile.TemporaryDirectory() as tmp:
        for piece,rule in segments:
            if rule:
                a=convert(rule["audio"],ref,speed)
            else:
                p=Path(tmp)/"part.wav"
                _,_,seed=synth(piece,ckpt,use_ref,speed,steps,seed,p)
                a,sr=sf.read(p,dtype="float32")
                if sr!=24000: raise ValueError("24 kHz required")
            n=min(120,len(a)//2)
            a[:n]*=np.linspace(0,1,n)
            a[-n:]*=np.linspace(1,0,n)
            if waves: waves.append(np.zeros(960))
            waves.append(a)
    audio=np.concatenate(waves)
    sf.write(path,audio,24000,subtype="PCM_16")
    return len(audio)/24000,time.perf_counter()-start,seed

if __name__=="__main__":
    try:
        req=json.load(sys.stdin)
        if req.get("voice"):
            slug=req["voice"]
            if Path(slug).name!=slug or slug in (".",".."): raise ValueError()
            print(json.dumps(dict(audio=wav64(convert(req["audio"],HOME/"voices"/slug/"ref.wav")))))
        else:
            audio=decode(req["audio"])
            try: say=recognize(audio)
            except Exception: say=""
            print(json.dumps(dict(say=say,audio=wav64(audio))))
    except Exception as e:
        print(json.dumps(dict(error=str(e)[:220] or "Бичлэгийг шалгана уу.")))
