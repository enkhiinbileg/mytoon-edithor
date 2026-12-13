import {useState} from 'react';

export type LiveResult={id:string; files:string[]; master?:string; failed?:boolean};

export default function LiveVoice({result}:{result:LiveResult}){
  const [index,setIndex]=useState(0);
  const [full,setFull]=useState(false);
  const [saving,setSaving]=useState(false);
  const [note,setNote]=useState('');
  const {files,master,failed}=result;
  const complete=!!master&&(full||index>=files.length);
  const file=complete?master:files[index];
  async function download(){
    if(!master||saving)return;
    setSaving(true);setNote('');
    try{
      const target=await window.api.saveAudioFileDialog('voice_'+Date.now()+'.mp3');
      if(!target)return;
      const res=await window.api.copyFile?.(master,target);
      if(!res?.ok)throw Error(res?.error||'MP3 хадгалж чадсангүй.');
      setNote('MP3 хадгалагдлаа.');
    }catch(e){setNote(String(e));}
    finally{setSaving(false);}
  }
  return <div style={{padding:'10px 20px',background:'#112422',color:'#94f0d4',fontSize:13}}>
    <div style={{display:'flex',gap:12,alignItems:'center',flexWrap:'wrap'}}>
      <strong>{complete?'Бүтэн аудио':file?'Сонсож буй хэсэг '+(index+1):failed?'Уншилт зогслоо':index?'Дараагийн хэсгийг бэлдэж байна…':'Эхний хэсэг бэлэн болмогц тоглоно…'}</strong>
      {file&&<audio key={file} controls autoPlay={!complete||files.length===0}
        style={{height:36,flex:'1 1 180px',minWidth:160}} src={window.api.toMediaUrl(file)}
        onEnded={()=>{if(!complete)setIndex(i=>i+1);}}
        onError={()=>{if(!complete)setIndex(i=>i+1);else setNote('Аудио тоглуулж чадсангүй.');}}/>}
      {master&&!complete&&<button className="btn" onClick={()=>setFull(true)}>Бүтнээр сонсох</button>}
      {master&&<button className="btn vt-launch" disabled={saving} onClick={download}>↓ MP3 татах</button>}
      {failed&&files.length>0&&<button className="btn" onClick={()=>setIndex(0)}>Дахин сонсох</button>}
    </div>
    {note&&<div role="status">{note}</div>}
  </div>;
}
