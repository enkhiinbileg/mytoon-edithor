import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PronRule } from '../types';

const empty:PronRule={key:'',say:'',transfer:false};
const wav=(s:string)=>'data:audio/wav;base64,'+s;

export default function Pronunciation(){
  const [open,show]=useState(false);
  return <>
    <button className="vt-pick" onClick={()=>show(true)}>Дуудлага засах · Бүх локал хоолой</button>
    {open && createPortal(<Dictionary close={()=>show(false)}/>,document.body)}
  </>;
}

function Dictionary({close}:{close:()=>void}){
  const [rules,setRules]=useState<PronRule[]>([]);
  const [rule,set]=useState(empty);
  const [voices,setVoices]=useState<{name:string;id:string}[]>([]);
  const [voice,select]=useState('');
  const [currentAudio,setCurrentAudio]=useState('');
  const [checking,setChecking]=useState(false);
  const [checkError,setCheckError]=useState('');
  const [preview,listen]=useState('');
  const [busy,work]=useState('');
  const [msg,note]=useState('');
  const [recording,record]=useState(false);
  const mic=useRef<MediaRecorder|null>(null);
  const timer=useRef<number | undefined>(undefined);
  const live=useRef(true);
  function release(){
    clearTimeout(timer.current);
    mic.current?.stream.getTracks().forEach(t=>t.stop());
    mic.current=null;
  }
  useEffect(()=>{
    live.current=true;
    window.api.pronunciationRules('list').then(setRules).catch(e=>note(String(e)));
    window.api.trainingVoices().then(v=>{setVoices(v);select(v[0]?.id||'');}).catch(e=>note(String(e)));
    return ()=>{live.current=false;release();};
  },[]);
  function reset(r=empty){setCurrentAudio('');setCheckError('');set(/^\d+$/.test(r.key.trim())?{...r,transfer:false}:r);listen('');note('');}
  async function task(label:string,fn:()=>Promise<void>){
    work(label);note('');
    try{await fn();}catch(e){note(String(e).split('Error: ').pop()||'Алдаа гарлаа');}
    finally{work('');}
  }
  function load(blob:Blob){
    void task('Яриаг таньж байна…',async()=>{
      if(blob.size>6*1024*1024)throw Error('6 МБ хүртэлх файл сонгоно уу.');
      const data=await new Promise<string>((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(String(reader.result).split(',')[1]);
        reader.onerror=reject;reader.readAsDataURL(blob);
      });
      const r=await window.api.pronunciationAudio(data);
      listen('');
      set(prev=>({...prev,audio:r.audio,say:prev.say||r.say||'',transfer:false}));
      note(r.say?'Унших хэлбэрийг шалгаад сонсоорой.':'Текст танигдсангүй. Унших хэлбэрийг гараар бичиж болно.');
    });
  }
  function start(){
    void task('Микрофон бэлдэж байна…',async()=>{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true});
      try{
        if(!live.current){stream.getTracks().forEach(t=>t.stop());return;}
        const m=new MediaRecorder(stream);
        mic.current=m;
        const chunks:Blob[]=[];
        m.ondataavailable=e=>chunks.push(e.data);
        m.onstop=()=>{
          release();
          if(live.current){record(false);load(new Blob(chunks,{type:m.mimeType}));}
        };
        m.start();record(true);
        timer.current=window.setTimeout(()=>{if(m.state==='recording')m.stop();},14900);
      }catch(e){stream.getTracks().forEach(t=>t.stop());throw e;}
    });
  }
  const locked=!!busy||recording||checking;
  async function checkCurrent(){
    if(locked||!voice||!rule.key.trim())return;
    setChecking(true);setCheckError('');setCurrentAudio('');
    try{setCurrentAudio(await window.api.pronunciationPreview(voice,rule.key.trim(),true));}
    catch(e){setCheckError(String(e).split('Error: ').pop()||'Уншуулж чадсангүй.');}
    finally{setChecking(false);}
  }
  const exists=rules.some(r=>r.key.toLowerCase()===rule.key.trim().replace(/\s+/g,' ').toLowerCase());
  function update(op:'save'|'delete',item:PronRule){
    void task('Хадгалж байна…',async()=>{
      setRules(await window.api.pronunciationRules(op,item));
      reset();note(op==='save'?'Хадгаллаа. Дараагийн уншилтад үйлчилнэ.':'Устгалаа.');
    });
  }
  return <div className="vt-overlay pron" onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape')close();}}>
    <section onPlayCapture={e=>{for(const audio of e.currentTarget.querySelectorAll('audio'))if(audio!==e.target)audio.pause();}} className="vt-card" role="dialog" aria-modal="true" aria-label="Дуудлага засах">
      <header><div><small>OMNIVOICE · БҮХ ЛОКАЛ ХООЛОЙ</small><h2>Дуудлага засах</h2></div>
        <button onClick={close} aria-label="Хаах">✕</button></header>
      <div className="pr-test">
        <label>Зохиол дээрх бичвэр
          <input autoFocus disabled={locked} maxLength={180} placeholder="Үг эсвэл өгүүлбэр бичээрэй" value={rule.key}
            onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing){e.preventDefault();void checkCurrent();}}}
            onChange={e=>{listen('');setCurrentAudio('');setCheckError('');set({...rule,key:e.target.value,transfer:false});}}/>
        </label>
        <div className="pr-line">
          <select aria-label="Хоолой" disabled={locked} value={voice} onChange={e=>{select(e.target.value);listen('');setCurrentAudio('');setCheckError('');}}>
            {voices.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
          <button type="button" className="vt-go" disabled={locked||!voice||!rule.key.trim()} onClick={checkCurrent}>
            {checking?'Уншиж байна…':'▶ Одоогийн дуудлагыг сонсох'}
          </button>
        </div>
        <p>Enter дарж хадгалсан дүрмээрээ сонсоно. Шинэ засвар хадгалах шаардлагагүй.</p>
        {checkError&&<div role="alert" className="vt-error">{checkError}</div>}
        {currentAudio&&<audio aria-label="Одоогийн дуудлага" controls autoPlay src={wav(currentAudio)}/>}
      </div>
      <h3>Дуудлага өөрчлөх</h3>
      <p>Өөрийн эсвэл зөвшөөрөлтэй бичлэг ашиглаарай.</p>
      <div className="pr-line">
        <button disabled={!!busy||checking} className="vt-go" onClick={()=>recording?mic.current?.stop():start()}>{recording?'■ Зогсоох':'● Дуудлага бичих'}</button>
        <button disabled={locked} onClick={e=>e.currentTarget.nextElementSibling instanceof HTMLInputElement && e.currentTarget.nextElementSibling.click()}>Аудио сонгох</button>
        <input hidden style={{display:'none'}} type="file" accept="audio/*" onChange={e=>{const file=e.target.files?.[0];if(file)load(file);e.target.value='';}}/>
        <span>15 сек хүртэл</span>
      </div>
      {rule.audio && <audio controls src={wav(rule.audio)}/>}
      <label>Унших хэлбэр<input disabled={locked} maxLength={240} value={rule.say} placeholder="найман зуу" onChange={e=>{listen('');set({...rule,say:e.target.value,transfer:false});}}/></label>
      {rule.audio&&!/^\d+$/.test(rule.key.trim())&&<>
        <label className="pr-line"><input type="checkbox" disabled={locked} checked={rule.transfer} onChange={e=>{listen("");set({...rule,transfer:e.target.checked});}}/>Бичлэгийн өнгийг хувиргах · Туршилтын горим</label>
        {rule.transfer&&<>
          <p>Энэ горимд бичлэгийн өнгийг хувиргана. Бүтэн өгүүлбэрт илүү тохиромжтой. Энд текстийг зассан ч бичлэгийн дуудлага өөрчлөгдөхгүй. Эх хоолой танигдаж магадгүй.</p>
        </>}
      </>}
      {!rule.transfer&&<p>Сонгосон хоолой «Унших хэлбэр»-ийг уншина. Бичлэгийн чимээ орохгүй.</p>}
      <div className="pr-line">
            <button disabled={locked||!voice||(!rule.transfer&&!rule.say.trim())} onClick={()=>task('Аудио бэлдэж байна…',async()=>{
              listen('');
              const text=rule.say.trim();
              const sample=/^\d+$/.test(rule.key.trim()) ? 'Энд '+text+' гаруй үнэгүй бүлэг байна.' : text;
              listen(rule.transfer ? (await window.api.pronunciationAudio(rule.audio!,voice.slice(6))).audio : await window.api.pronunciationPreview(voice,sample));
            })}>{rule.transfer?'Хувиргаж сонсох':'Засварыг сонсох'}</button></div>
      {!rule.transfer&&/^\d+$/.test(rule.key.trim())&&<p>Сонсох жишээ — Энд {rule.say} гаруй үнэгүй бүлэг байна. Зөвхөн тооны дуудлага хадгалагдана.</p>}
      {preview&&<audio controls autoPlay src={wav(preview)}/>}
      <div role="status">{busy||msg}</div>
      <footer><button disabled={locked} onClick={()=>reset()}>Цэвэрлэх</button>
        <button className="vt-go" disabled={locked||!rule.key.trim()||(!rule.transfer&&!rule.say.trim())} onClick={()=>update('save',rule)}>{exists?'Шинэчлэх':'Хадгалах'}</button></footer>
      <h3>Хадгалсан дуудлага · {rules.length}</h3>
      {rules.map(r=><div key={r.key} className="pr-line pr-row">
        <button disabled={locked} onClick={()=>reset(r)}>{r.key} → {r.transfer?'Бичлэг':r.say}</button>
        <button disabled={locked} onClick={()=>{if(window.confirm('«'+r.key+'» дүрмийг устгах уу?'))update('delete',r);}}>Устгах</button>
      </div>)}
    </section>
  </div>
}
