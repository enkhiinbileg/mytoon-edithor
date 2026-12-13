import { useEffect, useState } from 'react';

export default function LocalVoiceOptions() {
  const [extra,setExtra]=useState<{id:string;name:string}[]>([]);
  useEffect(()=>{
    const refresh=()=>window.api?.trainingVoices?.().then(list=>setExtra(list.filter(v=>!['local:mvz','local:cheese_anime'].includes(v.id))));
    refresh();
    window.addEventListener('voice-trained',refresh);
    return ()=>window.removeEventListener('voice-trained',refresh);
  },[]);
  return (
    <><optgroup label="OmniVoice · Local">
      <option value="local:mvz">MVZ</option>
      <option value="local:cheese_anime">Cheese Anime</option>
      {extra.map(v=><option key={v.id} value={v.id}>{v.name}</option>)}
    </optgroup>
    <optgroup label="Vast.ai · Төлбөртэй">
      <option value="vast:mvz">MVZ · Vast.ai</option>
      <option value="vast:cheese_anime">Cheese Anime · Vast.ai</option>
    </optgroup></>
  );
}
