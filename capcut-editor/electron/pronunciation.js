'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {execFile} = require('node:child_process');
const {randomUUID} = require('node:crypto');
const home = process.env.OMNIVOICE_HOME || path.join(require('node:os').homedir(),'Downloads','hooloi surgalt');
const file = path.join(home,'pronunciation.json');
const read = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : [];
function audioTask(audio,voice) {
  if(typeof audio!=='string'||!audio.length||audio.length>8500000) throw Error('Бичлэг 6 МБ-аас бага байна.');
  if(voice && !require('./voice-training').voices().some(v=>v.id==='local:'+voice)) throw Error('Хоолой олдсонгүй.');
  return new Promise((resolve,reject)=>{
    const child=execFile(path.join(home,'.venv','Scripts','python.exe'),['-X','utf8','scripts/pronunciation.py'],
      {cwd:home,windowsHide:true,timeout:120000,maxBuffer:4*1024*1024,env:{...process.env,HF_HUB_OFFLINE:'1'}},
      (err,stdout)=>{
        try {
          if(err) throw Error('Бичлэг боловсруулахад алдаа гарлаа. Voice Studio-г шалгана уу.');
          const result=JSON.parse(stdout);
          if(result.error) throw Error(result.error);
          resolve(result);
        }catch(e){reject(e);}
      });
    child.stdin.on('error',reject);
    child.stdin.end(JSON.stringify({audio,voice}));
  });
}
function change(op,r) {
  const list=read();
  if(op==='list') return list;
  const key=r.key.trim().replace(/\s+/g,' ');
  const index=list.findIndex(item=>item.key.toLowerCase()===key.toLowerCase());
  if(op==='delete'){
    if(index>=0) list.splice(index,1);
  } else if(op==='save'){
    const say=r.say.trim();
    if(!/[\p{L}\p{N}]/u.test(key)||key.length>180||say.length>240||(!r.transfer&&!/[\p{L}\p{N}]/u.test(say))) throw Error('Үг болон унших хэлбэрийг шалгана уу.');
    if(r.transfer && (!r.audio?.startsWith('UklGR')||r.audio.length>1100000)) throw Error('Эхлээд зөв дуудлагаа бичнэ үү.');
    const rule={key,say,transfer:!!r.transfer,...(r.transfer?{audio:r.audio}:{})};
    if(index>=0) list[index]=rule;
    else list.push(rule);
  }else throw Error('Unknown operation');
  const tmp=file+'.'+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(list));
  fs.renameSync(tmp,file);
  return list;
}
module.exports={change,audioTask,register(ipc){
  ipc.handle('pronunciation:preview',(_,voice,text,current)=>require('./tts-omnivoice').preview(voice,text,current===true));
  ipc.handle('pronunciation:rules',(_,op,r)=>change(op,r));
  ipc.handle('pronunciation:audio',(_,audio,voice)=>audioTask(audio,voice));
}};
