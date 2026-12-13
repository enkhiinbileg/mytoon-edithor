const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const {EventEmitter} = require('node:events');
const {PassThrough} = require('node:stream');
const {setTimeout:wait} = require('node:timers/promises');

test('Local training keeps originals, resumes a failed stage, publishes once and lists new voice',async t=>{
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'train-'));
  const prev=process.env.OMNIVOICE_HOME;
  process.env.OMNIVOICE_HOME=base;
  t.after(()=>{
    if(prev===undefined) delete process.env.OMNIVOICE_HOME;
    else process.env.OMNIVOICE_HOME=prev;
    fs.rmSync(base,{recursive:true,force:true,maxRetries:3});
  });
  function put(name,str=''){
    const f=path.join(base,name);
    fs.mkdirSync(path.dirname(f),{recursive:true});
    fs.writeFileSync(f,str);
    return f;
  }
  const source=put('original/Бичлэг.mp4','intact');
  const existing=put('voices/mvz/voice.json','{}');
  for(const f of ['01_separate_vocals','02_prepare_dataset','03_extract_tokens','04_evaluate_and_listen','train_windows','save_voice'])
    put('scripts/'+f+'.py','MODEL_DIR = ROOT / "models"');
  for(const f of ['configs/data_myvoice.json','configs/train_lora_voice2.json','eval_sentences.txt','.venv/Scripts/python.exe']) put(f,'{}');
  t.mock.method(global,'fetch',async()=>({ok:true}));
  put('configs/train_lora_voice2.json','{"steps":2000,"save_steps":400}');
  let available=13e9;
  t.mock.method(fs,'statfsSync',()=>({bavail:available,bsize:1}));
  const calls=[];
  let first=true;
  t.mock.method(cp,'spawn',(_,argv,{cwd})=>{
    const proc=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough()});
    const stage=argv[3];
    calls.push(stage);
    function create(rel,v){put(path.relative(base,path.join(cwd,rel)),v)}
    let code=0;
    if(stage.includes('02_prepare')){
      create('data/manifests/filter_report.json','{"train_clips":12,"dev_clips":3,"train_minutes":3}');
      create('data/manifests/ref_candidates.json','[{}]');
    }
    if(stage.includes('train_windows')){
      if(first){
        first=false;
        for(const f of ['train_config.json','adapter_model.safetensors','optimizer.bin']) create('exp/lora_voice2_r32/checkpoint-400/'+f,'data');
        code=1;
      }else {
        assert.match(JSON.parse(fs.readFileSync(path.join(cwd,'train.json'))).resume_from_checkpoint,/checkpoint-400$/);
        for(const f of ['train_config.json','adapter_model.safetensors','optimizer.bin']) create('exp/lora_voice2_r32/checkpoint-2000/'+f,'data');
        proc.stderr.write('SafetensorError: disk full (os error 112)\nTraining: 100% 2000/2000\n');
        code=1;
      }
    }
    if(stage.includes('save_voice')){
      assert.ok(!argv.includes('--reset'));
      create('voices/Шинэ_нэр/voice.json',JSON.stringify({slug:'Шинэ_нэр',name:'Шинэ нэр',default_checkpoint:'best',checkpoints:[{id:'best',rel_path:'checkpoints/best'}]}));
      create('voices/Шинэ_нэр/checkpoints/best/adapter_model.safetensors','ok');
    }
    setImmediate(()=>proc.emit('close',code));
    return proc;
  });
  const tr=require('../electron/voice-training');
  const handlers={};
  tr.register({ipcMain:{handle:(k,fn)=>{handlers[k]=fn}},dialog:{showOpenDialog:async()=>({filePaths:[source]})}});
  for(const n of ['../bad','MVZ',' con ','','Cheese Anime']) assert.throws(()=>tr.profile(n));
  assert.throws(()=>tr.start('Шинэ нэр'));
  await handlers['training:pick']();
  async function finish(){
    for(let i=0;i<200&&tr.running();i++) await wait(10);
    await wait(30);
    return tr.status();
  }
  tr.start('Шинэ нэр');
  assert.match((await finish()).detail,/Дискний сул зай/);
  assert.equal(calls.length,0);
  available=30e9;
  tr.start('Шинэ нэр',true);
  assert.throws(()=>tr.start('test'));
  assert.equal((await finish()).status,'error');
  assert.equal(tr.status().stage,4);
  tr.start('Шинэ нэр',true);
  assert.match((await finish()).detail,/Дискний зай дууслаа/);
  available=6e9;
  tr.start('Шинэ нэр',true);
  assert.equal((await finish()).status,'done');
  assert.equal(calls.filter(f=>f.includes('train_windows')).length,2);
  assert.ok(calls.includes('scripts/04_evaluate_and_listen.py'));
  assert.equal(calls.filter(f=>f.includes('01_separate')).length,1);
  assert.equal(tr.voices().at(-1).id,'local:Шинэ_нэр');
  assert.throws(()=>tr.start('Шинэ нэр'));
  assert.equal(fs.readFileSync(source,'utf8'),'intact');
  assert.equal(fs.readFileSync(existing,'utf8'),'{}');
});
