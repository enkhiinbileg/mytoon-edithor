const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
test('pronunciation rules persist, update case-insensitively and remove cleanly',()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mytoon-voice-'));
  process.env.OMNIVOICE_HOME=home;
  const {change}=require('../electron/pronunciation');
  assert.deepEqual(change('list'),[]);
  assert.throws(()=>change('save',{key:'AI',say:'',transfer:true}));
  change('save',{key:' AI ',say:'Эй ай',audio:'discard'});
  assert.deepEqual(change('list'),[{key:'AI',say:'Эй ай',transfer:false}]);
  assert.equal(change('save',{key:'ai',say:'Эй Ай'}).length,1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(home,'pronunciation.json')))[0].say,'Эй Ай');
  assert.deepEqual(change('delete',{key:'AI'}),[]);
  fs.unlinkSync(path.join(home,'pronunciation.json'));
  fs.rmdirSync(home);
});
test('current voice uses saved rules on exact input, proposed correction bypasses them',async t=>{
 const api=require('../electron/tts-omnivoice');
 const bodies=[];
 const oldFetch=global.fetch;
 t.after(()=>{global.fetch=oldFetch;});
 global.fetch=async(url,opt)=>{
   if(url.endsWith('/api/info')) return Response.json({pronunciation:true,voices:[{slug:'mvz',default_path:'mvz-path'}]});
   if(url.endsWith('/api/speak')){
     bodies.push(JSON.parse(opt.body));
     return Response.json({url:'/audio/voice_123.wav'});
   }
   return new Response('wav');
 };
 await api.preview('local:mvz','800',true);
 await api.preview('local:mvz','Дурын үг',true);
 await api.preview('local:mvz','найман зуу');
 assert.deepEqual(bodies.map(x=>[x.text,x.preview_plain]),[['800',false],['Дурын үг',false],['найман зуу',true]]);
 await assert.rejects(api.preview('local:mvz','  ',true));
});
