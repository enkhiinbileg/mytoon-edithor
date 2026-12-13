import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import Pronunciation from './Pronunciation';
import type { VoiceTrainingState } from '../types';
import './VoiceTraining.css';

export default function VoiceTraining() {
  const [open,setOpen]=useState(false);
  const [job,setJob]=useState<VoiceTrainingState>();
  const [name,setName]=useState('');
  const [error,setError]=useState('');
  const [pending,setPending]=useState(false);
  const active=job?.status==='running';
  const done=job?.status==='done';
  const retry=(job?.status==='error'||job?.status==='stopped') && name.trim()===job.name;
  useEffect(()=>{
    if (!window.api?.trainingStatus) return;
    let live=true;
    const update=()=>window.api.trainingStatus().then(next=>{
      if(!live) return;
      setJob(next);
      if(next.status==='running') setName(next.name||'');
      if(next.status==='done' && active) window.dispatchEvent(new Event('voice-trained'));
    }).catch(e=>live&&setError(String(e)));
    update();
    const timer=active?window.setInterval(update,1400):undefined;
    return ()=>{live=false;window.clearInterval(timer);};
  },[open,active]);
  async function act(fn:()=>Promise<VoiceTrainingState>){
    setPending(true);setError('');
    try{setJob(await fn());}catch(e){setError(String(e).replace(/^.*?Error: /,''));}
    finally{setPending(false);}
  }
  const locked=active||pending;
  return <>
    <button type="button" className="btn vt-launch" onClick={()=>setOpen(true)}>
      <span aria-hidden="true">♫</span> {active?'Сургалт '+((job?.stage??0)+1)+'/7':'Хоолой сургах'}
    </button>
    {open && createPortal(<div className="vt-overlay" onKeyDown={e=>{e.stopPropagation();if(e.key==='Escape')setOpen(false);}}>
      <section role="dialog" aria-modal="true" aria-label="Хоолой сургах" className="vt-card">
        <header><div><small>OMNIVOICE　·　ЭНЭ КОМПЬЮТЕР</small>
          <h2>Хоолой сургах</h2></div>
          <button aria-label="Цонх хаах" onClick={()=>setOpen(false)}>✕</button></header>
        <p>Нэг хүний яриа давамгайлсан бичлэг сонгоорой. Хөгжмийг салгаж, монгол яриаг автоматаар танина.</p>
        <Pronunciation />
        <label>Хоолойн нэр
          <input autoFocus maxLength={48} disabled={locked} placeholder="Жишээ нь Номин" value={name} onChange={e=>setName(e.target.value)}/>
        </label>
        <button disabled={locked} className="vt-pick" onClick={()=>act(()=>window.api.trainingPick())}>
          <b>＋ {job?.inputs.length?'Бичлэгүүдийг солих':'Видео эсвэл аудио сонгох'}</b>
          <span>MP4, MKV, MOV, WEBM, WAV, MP3, FLAC, M4A, OGG · Олон файл сонгож болно</span>
        </button>
        {!!job?.inputs.length && <div className="vt-files">{job.inputs.length} файл · {job.inputs.join('  •  ')}</div>}
        {job && <>
          <ol>{job.steps.map((s,i)=>{
            const ok=done||job.stage>i;
            const current=!done&&job.stage===i&&job.status!=='idle';
            return <li key={s} className={ok?'ok':current?'current':''}>
              <i>{ok?'✓':i+1}</i>{s}
              {i===2&&job.minutes!=null&&<span>{job.minutes} мин</span>}
              {i===4&&job.step!=null&&<span>{job.step} / 2000</span>}
            </li>;
          })}</ol>
          <div aria-live="polite">
            {!job.ready && <p className="vt-error">OmniVoice сургалтын орчин олдсонгүй. Downloads доторх hooloi surgalt хавтсаа шалгана уу.</p>}
            {done&&<p className="vt-done">«{job.name}» бэлэн боллоо. Скрипт Студи → Хоолой → OmniVoice · Local жагсаалтаас сонгоорой.</p>}
            {active&&<p>Цонхыг хааж болно. Сургалт дуустал Editor-оо нээлттэй байлгаж, дотоод GPU дээр хоолой үүсгэхгүй байгаарай.</p>}
            {job.detail&&<div className={active?'vt-log':'vt-error'}>{job.detail}</div>}
          </div>
        </>}
        {error&&<p className="vt-error">{error}</p>}
        {!active&&<p>Өөрийн эсвэл ашиглах зөвшөөрөлтэй хоолойг сонгоорой. Эх файлууд хэвээр үлдэнэ. Сургалтын хуулбар, завсрын файлууд дискэнд хадгалагдана.</p>}
        <footer>
          {job?.started ? <button onClick={()=>window.api.trainingFolder()}>Хавтас нээх</button> : <span>Vast.ai ашиглахгүй</span>}
          {active ? <button disabled={pending} onClick={()=>{if(window.confirm('Сургалтыг зогсоох уу? Дууссан шат болон хадгалсан хувилбарууд үлдэнэ.'))void act(()=>window.api.trainingStop());}}>Зогсоох</button>
            : done && name.trim()===job?.name ? <button className="vt-go" onClick={()=>{setOpen(false);window.dispatchEvent(new CustomEvent('open-script-studio'));}}>Скрипт Студи нээх</button>
            : <button className="vt-go" disabled={!job?.ready||pending||!name.trim()||!job?.inputs.length} onClick={()=>act(()=>window.api.trainingStart(name.trim(),!!retry))}>{retry?'Дахин оролдох':'Сургалт эхлүүлэх'}</button>}
        </footer>
      </section>
    </div>,document.body)}
  </>;
}
