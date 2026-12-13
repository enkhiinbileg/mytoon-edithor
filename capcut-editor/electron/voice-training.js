'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const root = process.env.OMNIVOICE_HOME || path.join(require('node:os').homedir(), 'Downloads', 'hooloi surgalt');
const python = path.join(root, '.venv', 'Scripts', 'python.exe');
const extensions = ['mp3','wav','flac','m4a','ogg','mp4','mkv','mov','webm'];
const steps = ['Бичлэг бэлдэх','Хөгжим салгах','Яриа таних, шүүх','Аудио кодлох','Хоолой сургах','Хувилбаруудыг харьцуулж үнэлэх','Хадгалах'];
const files = ['01_separate_vocals.py','02_prepare_dataset.py','03_extract_tokens.py','train_windows.py','04_evaluate_and_listen.py','save_voice.py'];
const read = p => JSON.parse(fs.readFileSync(p,'utf8'));
const library = path.join(root,'voices');
function voices(){
  const list = [{id:'local:mvz',name:'MVZ'}, {id:'local:cheese_anime',name:'Cheese Anime'}];
  if (fs.existsSync(library)) for (const dir of fs.readdirSync(library)) {
    try {
      const meta = read(path.join(library,dir,'voice.json'));
      if (meta.slug===dir && meta.checkpoints?.length && !list.some(v=>v.id==='local:'+dir))
        list.push({id:'local:'+dir,name:meta.name});
    } catch { /* Incomplete profiles aren't available yet. */ }
  }
  return list;
}
function profile(name){
  name=String(name||'').trim();
  if(!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,47}$/u.test(name)) throw Error('Нэрэнд үсэг, тоо, зай, - эсвэл _ ашиглана уу (1–48 тэмдэгт).');
  const slug=name.replace(/\s+/g,'_').replace(/_+$/,'');
  if(/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(slug) || fs.existsSync(path.join(library,slug)) ||
     voices().some(v=>v.name.toLowerCase()===name.toLowerCase())) throw Error('Энэ нэрийг ашиглах боломжгүй. Өөр нэр өгнө үү.');
  return {slug,name};
}
function prepare(dir){
  for(const folder of ['scripts','raw_media','configs']) fs.mkdirSync(path.join(dir,folder),{recursive:true});
  for(const file of files){
    // Reuse cached models and DLLs. All input, intermediate and output paths stay job-local.
    const code=fs.readFileSync(path.join(root,'scripts',file),'utf8')
      .replace(/ROOT \/ "(models|\.venv)"/g,'Path('+JSON.stringify(root)+') / "$1"');
    fs.writeFileSync(path.join(dir,'scripts',file),code);
  }
  for(const file of ['configs/data_myvoice.json','configs/train_lora_voice2.json','eval_sentences.txt'])
    fs.copyFileSync(path.join(root,file),path.join(dir,file));
}
let picked=[], child, cancel=false, dir, state={status:'idle',stage:0};
const status=()=>({...state,steps,inputs:picked.map(f=>path.basename(f)),ready:fs.existsSync(python)&&files.every(f=>fs.existsSync(path.join(root,'scripts',f)))});
const running=()=>state.status==='running';
function requireSpace(config, completed=0, inputs=0){
  // Each existing r32 training state occupies ~3.06 GB. The saved voice
  // contains only the smaller adapters, with extra room for OS/GPU paging.
  const interval=config.save_steps || 400;
  const count=Math.ceil((config.steps || 2000)/interval);
  const remaining=Math.max(0,count-Math.floor(completed/interval));
  const needed=remaining*3.1e9+count*0.18e9+5e9+inputs;
  const free=fs.statfsSync(root);
  const available=free.bavail*free.bsize;
  if(available<needed) throw Error('Дискний сул зай '+(available/1e9).toFixed(1)+' GB байна. Сургалтад ойролцоогоор '+Math.ceil(needed/1e9)+' GB сул зай хэрэгтэй. Зай гаргаад «Дахин оролдох» дарна уу.');
}
function run(args){
  return new Promise((resolve,reject)=>{
    const log=fs.createWriteStream(path.join(dir,'training.log'),{flags:'a'});
    log.on('error',e=>{state.detail=e.message});
    const proc=child=spawn(python,['-X','utf8','-u',...args],{cwd:dir,windowsHide:true,stdio:['ignore','pipe','pipe'],
      env:{...process.env,PYTHONUTF8:'1',PYTHONUNBUFFERED:'1',WANDB_MODE:'disabled',HF_HUB_DISABLE_TELEMETRY:'1'}});
    let tail='',failure,diskFull=false;
    function output(s){
      log.write(s);
      tail=(tail+s).slice(-4000);
      if(/os error 112\b|not enough space on the disk|no space left on device|ENOSPC/i.test(tail)) diskFull=true;
      const lines=tail.replace(/\x1b\[[0-9;]*m/g,'').trim().split(/[\r\n]+/);
      state.detail=lines.at(-1).slice(-220);
      if(state.stage===4){
        const m=[...tail.matchAll(/(?:Step\s+(\d+)|(\d+)\s*\/\s*2000)/gi)].pop();
        if(m) state.step=Number(m[1]||m[2]);
      }
    }
    for(const stream of [proc.stdout,proc.stderr]) stream.setEncoding('utf8').on('data',output);
    proc.on('error',e=>{failure=e});
    proc.once('close',code=>{
      log.end(); child=null;
      if(cancel) reject(Error('Сургалтыг зогсоолоо.'));
      else if(code!==0 && diskFull) reject(Error('Дискний зай дууслаа. Зай гаргаад «Дахин оролдох» дарна уу. Хадгалсан хувилбаруудыг шалгаж үргэлжлүүлнэ.'));
      else if(failure||code!==0) reject(failure||Error(/out of memory/i.test(tail)?'GPU санах ой хүрэлцэхгүй байна. Voice Studio болон GPU ашиглаж буй програмаа хаагаад дахин оролдоно уу.':state.detail||'Сургалтын логийг шалгана уу.'));
      else resolve();
    });
  });
}
async function releaseIdleStudio(){
  let response;
  try {
    response=await fetch('http://127.0.0.1:7860/api/training/release',{
      method:'POST',redirect:'error',headers:{'X-Cutline-Training':'local'},signal:AbortSignal.timeout(15000)
    });
  } catch(e) {
    if(e.cause?.code==='ECONNREFUSED') return;
    throw Error('Voice Studio хариу өгөхгүй байна. Ажил дуусмагц дахин оролдоно уу.');
  }
  if(response.status===409) throw Error('Voice Studio уншиж байна. Уншиж дуусмагц дахин оролдоно уу.');
  if(response.status===404){
    const info=await fetch('http://127.0.0.1:7860/api/info',{redirect:'error',signal:AbortSignal.timeout(5000)});
    if(info.ok && (await info.json()).gpu_memory?.allocated_mb>500)
      throw Error('Хуучин Local Voice Studio GPU ашиглаж байна. Уншиж дууссаны дараа Voice Studio-г ажиллуулсан терминалыг хааж «Дахин оролдох» дарна уу.');
    return;
  }
  if(!response.ok) throw Error('Voice Studio GPU санах ойг чөлөөлж чадсангүй.');
}
async function pipeline(job,start){
  const local=(...parts)=>path.join(dir,...parts);
  const experiment='exp/lora_voice2_r32';
  try {
    if(start===0) requireSpace(read(path.join(root,'configs/train_lora_voice2.json')),0,picked.reduce((n,f)=>n+fs.statSync(f).size,0));
    if(start<6){
      await releaseIdleStudio();
      if(cancel) throw Error('Зогсоосон');
      await run(['-c','import shutil, torch, omnivoice; assert shutil.which("ffmpeg"), "FFmpeg олдсонгүй"; assert torch.cuda.is_available(), "NVIDIA CUDA олдсонгүй"; assert torch.cuda.mem_get_info()[0] > 5*1024**3, "GPU санах ой дүүрсэн байна. Local Voice Studio-г хаагаад дахин оролдоно уу."']);
    }
    for(let i=start;i<steps.length;i++){
      if(cancel) throw Error('Зогсоосон');
      state.stage=i; state.detail='';
      if(i===0){
        prepare(dir);
        for(const [j,file] of picked.entries()){
          if(cancel) throw Error('Зогсоосон');
          state.detail=path.basename(file);
          await fs.promises.copyFile(file,local('raw_media',String(j).padStart(4,'0')+path.extname(file)));
        }
        continue;
      }
      const args=['scripts/'+files[i-1]];
      if(i===1 && start===1){
        // A stopped ffmpeg conversion can leave a truncated WAV which the separator would skip.
        const vocals=local('data/vocals');
        if(fs.existsSync(vocals)) fs.renameSync(vocals,local('data/vocals-'+Date.now()));
      }
      if(i===3) args.push('--force');
      if(i===4){
        const config=read(local('configs/train_lora_voice2.json'));
        const ckpts=fs.existsSync(local(experiment))?fs.readdirSync(local(experiment)).filter(c=>/^checkpoint-\d+$/.test(c)&&
          ['train_config.json','adapter_model.safetensors','optimizer.bin'].every(f=>fs.existsSync(local(experiment,c,f)))).sort((a,b)=>Number(b.slice(11))-Number(a.slice(11))):[];
        const completed=ckpts.length ? Number(ckpts[0].slice(11)) : 0;
        if(completed===config.steps){
          // Evaluation only needs the adapter. Do not rewrite the full checkpoint.
          await run(['-c','from safetensors import safe_open; import sys; f=safe_open(sys.argv[1],framework="pt"); assert len(f.keys())>0',local(experiment,ckpts[0],'adapter_model.safetensors')]);
          state.step=completed;
          continue;
        }
        requireSpace(config,completed);
        if(ckpts.length) config.resume_from_checkpoint=local(experiment,ckpts[0]);
        fs.writeFileSync(local('train.json'),JSON.stringify(config));
        args.push('--train_config','train.json','--data_config','configs/data_myvoice.json','--output_dir',experiment);
      }
      if(i===5) args.push('--exp_dir',local(experiment),'--out_dir',local('out_v2'));
      if(i===6) args.push('--name',job.name);
      await run(args);
      if(i===2){
        const report=read(local('data/manifests/filter_report.json'));
        state.minutes=report.train_minutes;
        if(report.train_clips<4 || report.dev_clips<2 || !read(local('data/manifests/ref_candidates.json')).length)
          throw Error('Шүүлтийн дараа цэвэр яриа хүрэлцсэнгүй. Нэг хүн давамгай ярьсан урт бичлэг нэмж шинээр эхлүүлнэ үү.');
      }
      if(i===6){
        const source=local('voices',job.slug);
        const meta=read(path.join(source,'voice.json'));
        if(!meta.checkpoints.some(c=>c.id===meta.default_checkpoint && fs.existsSync(path.join(source,c.rel_path,'adapter_model.safetensors'))))
          throw Error('Сургалтын файл дутуу байна.');
        profile(job.name);
        fs.mkdirSync(library,{recursive:true});
        fs.renameSync(source,path.join(library,job.slug));
      }
    }
    state.status='done'; state.detail='';
  } catch(e){state.status=cancel?'stopped':'error'; state.detail=e.message;}
}
function start(name,retry=false){
  if(running()) throw Error('Сургалт явагдаж байна.');
  const job=profile(name);
  if(!picked.length) throw Error('Бичлэг сонгоно уу.');
  const resume=retry && dir && name===state.name && ['error','stopped'].includes(state.status);
  if(!resume){
    dir=path.join(root,'training_runs',randomUUID().slice(0,12));
    fs.mkdirSync(dir,{recursive:true});
    state={...job,stage:0,started:Date.now()};
  }
  cancel=false; state.status='running'; state.detail='GPU болон орчныг шалгаж байна…';
  void pipeline(job,state.stage);
  return status();
}
function register({ipcMain,dialog,shell}){
  ipcMain.handle('training:voices',voices);
  ipcMain.handle('training:status',status);
  ipcMain.handle('training:pick',async()=>{
    if(running()) return status();
    const res=await dialog.showOpenDialog({title:'Аудио, видео сонгох',properties:['openFile','multiSelections'],filters:[{name:'Аудио болон видео',extensions}]});
    if(!res.canceled && !running()){
      picked=res.filePaths.filter(f=>extensions.includes(path.extname(f).slice(1).toLowerCase()));
      state={status:'idle',stage:0}; dir=null;
    }
    return status();
  });
  ipcMain.handle('training:start',(_,name,retry)=>start(name,retry));
  ipcMain.handle('training:folder',()=>dir && shell.openPath(dir));
  ipcMain.handle('training:stop',()=>{
    if(running()){
      cancel=true;
      if(child?.pid) {
        const stopping=child;
        execFile(path.join(process.env.SystemRoot||'C:\\Windows','System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true},err=>{
          if(err && child===stopping){ cancel=false;state.detail='Зогсоож чадсангүй. Дахин оролдоно уу.'; }
        });
      }
    }
    return status();
  });

}
module.exports={register,voices,running,profile,prepare,start,status};
