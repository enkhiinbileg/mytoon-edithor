const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
test('live audio dispatches each ready file once, in order, before merge',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cutline-live-'));
  process.env.OMNIVOICE_HOME=dir;
  const provider=require('../electron/tts-omnivoice');
  const folder=path.join(dir,'studio_outputs','jobs','123');
  fs.mkdirSync(folder,{recursive:true});
  const names=['chunk_0000.wav','chunk_0001.wav'];
  names.forEach(name=>fs.writeFileSync(path.join(folder,name),'wav'));
  const events=[];
  const original=global.fetch;
  t.after(()=>{global.fetch=original;fs.rmSync(dir,{recursive:true,force:true});});
  let poll=0;
  global.fetch=async url=>{
    if(url.endsWith('/merge')){
      events.push('merge');
      return Response.json({merged_mp3_url:'/jobs/123/files/full.mp3'});
    }
    if(url.endsWith('.mp3'))return new Response('mp3');
    const done=poll++>=2;
    return Response.json({job_id:'123',status:done?'done':'running',total_chunks:2,done_chunks:done?2:1,
      chunks:[{status:'done'},{status:done?'done':'running'}]});
  };
  await provider.speak({studio:{voices:[{slug:'mvz',default_path:'voice'}],pronunciation:true},
    file:path.join(dir,'full.mp3'),voiceId:'local:mvz',text:'abc',onAudio:file=>events.push(path.basename(file))});
  assert.deepEqual(events,[...names,'merge']);
});
