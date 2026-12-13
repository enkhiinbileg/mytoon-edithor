import React, { useState, useEffect } from 'react';

export default function VastKey({ busy }: { busy: boolean }) {
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => { window.api.readSettings().then(s => setSaved(!!s.vastApiKey)); }, []);
  async function check() {
    setMessage('Шалгаж байна…');
    try {
      await window.api.checkVast();
      setMessage('mytoon-voice · 48746 холбогдлоо');
    } catch (e) {
      const status = String(e).match(/HTTP [0-9]+/)?.[0];
      setMessage((status || '') + ' Түлхүүр, эрх болон сүлжээг шалгана уу.');
    }
  }
  async function save(value: string) {
    try {
      if (!('vastApiKey' in await window.api.readSettings())) {
        setMessage('Cutline-ийг бүрэн хааж дахин нээнэ үү.');
        return;
      }
      const settings = await window.api.updateSettings({ vastApiKey: value });
      setSaved(!!settings.vastApiKey);
      setDraft('');
      setMessage(settings.vastApiKey ? 'Хадгаллаа' : 'Устгалаа');
    } catch { setMessage('Түлхүүр хадгалж чадсангүй.'); }
  }
  return <div style={{display:'grid', gap:6, fontSize:12, minWidth:0}}>
    <strong>Vast.ai · mytoon-voice</strong>
    <span>Текстийг серверт илгээнэ. GPU, диск, сүлжээний төлбөр гарна.</span>
    <input type="password" aria-label="Vast.ai API Key" autoComplete="off" value={draft}
      style={{minWidth:0,padding:7,background:'#191a22',color:'white',border:'1px solid #535569',borderRadius:6}}
      placeholder={saved ? 'Түлхүүр хадгалагдсан' : 'Vast.ai API Key'}
      onChange={e=>{setDraft(e.target.value); setMessage('');}} />
    <div style={{display:'flex',flexWrap:'wrap',gap:8,alignItems:'center'}}>
      <button type="button" className="btn" disabled={busy || !draft.trim()} onClick={()=>save(draft.trim())}>Хадгалах</button>
      {saved && <button type="button" className="btn" disabled={busy || !!draft} onClick={check}>Шалгах</button>}
      {saved && <button type="button" className="btn" disabled={busy} onClick={()=>save('')}>Устгах</button>}
      <span role="status">{message}</span>
    </div>
  </div>;
}
