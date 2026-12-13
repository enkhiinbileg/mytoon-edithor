'use strict';
const fs = require('node:fs');
const https = require('node:https');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');


const voices = [{id:'vast:mvz', name:'MVZ · Vast.ai'}, {id:'vast:cheese_anime', name:'Cheese Anime · Vast.ai'}];
const MODELS = [{id:'mytoon-voice', label:'OmniVoice · Vast.ai', note:'GPU төлбөртэй', credits:0}];

function split(text) {
  let rest = text.trim();
  const lines = [];
  while (rest.length > 210) {
    const head = rest.slice(0,210);
    const boundaries = [...head.matchAll(/[.!?…]\s|[\r\n]/g)];
    let cut = (boundaries.at(-1)?.index ?? -1) + 1;
    if (cut < 70) cut = head.lastIndexOf(' ');
    if (cut <= 0) cut = /[\uD800-\uDBFF]$/.test(head) ? 209 : 210;
    lines.push(rest.slice(0,cut).trim());
    rest = rest.slice(cut).trimStart();
  }
  if (rest) lines.push(rest);
  if (!lines.length) throw new Error('Хоосон текст');
  return lines;
}

const blocked = new net.BlockList();
for (const subnet of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12','192.0.0.0/24','192.0.2.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24','224.0.0.0/3']) {
  const [ip,bits] = subnet.split('/');
  blocked.addSubnet(ip, Number(bits));
}
function workerURL(url) {
  const m = /^https:\/\/([\d.]+):(\d+)\/?$/.exec(url);
  if (!m || !net.isIPv4(m[1]) || blocked.check(m[1]) || +m[2]<1 || +m[2]>65535)
    throw new Error('Vast.ai GPU хаяг буруу эсвэл HTTPS идэвхгүй байна.');
  return new URL('/speak',url);
}

async function endpointKey(signal) {
  const account = require('./settings').secret('vastApiKey');
  if (!account) throw new Error('Script Studio → Vast.ai хоолой сонгоод API Key хадгална уу.');
  const timeout = AbortSignal.timeout(20000);
  const r = await fetch('https://console.vast.ai/api/v0/endptjobs/?client_id=me', {
    headers:{Authorization:'Bearer '+account}, redirect:'error',
    signal:signal ? AbortSignal.any([signal,timeout]) : timeout
  });
  if (!r.ok) throw new Error('Vast.ai endpoints HTTP '+r.status+' · API Key болон эрхийг шалгана уу.');
  const endpoint = (await r.json()).results?.find(e=>Number(e.id)===48746 && e.endpoint_name==='mytoon-voice');
  if (!endpoint?.api_key) throw new Error('mytoon-voice (48746) олдсонгүй эсвэл хандах эрх хүрэхгүй байна.');
  return endpoint.api_key;
}

let ca;
async function requestBatch(payload, key, signal, phase) {
  phase('preparing');
  if (!ca) {
    const r = await fetch('https://console.vast.ai/static/jvastai_root.cer', {redirect:'error',signal:AbortSignal.any([signal, AbortSignal.timeout(20000)])});
    if (!r.ok) throw new Error('Vast.ai TLS certificate HTTP ' + r.status);
    ca = await r.text();
  }
  const cost = payload.texts.reduce((n,t)=>n+Array.from(t).length,0);
  let request_idx = 0;
  phase('routing');
  for (;;) {
    const r = await fetch('https://run.vast.ai/route/', {
      method:'POST', redirect:'error', signal:AbortSignal.any([signal,AbortSignal.timeout(30000)]),
      headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({endpoint:'mytoon-voice', api_key:key, cost, request_idx, replay_timeout:60})
    });
    if (!r.ok) throw new Error('Vast.ai route HTTP '+r.status + ([401,403].includes(r.status) ? ' · API Key болон эрхийг шалгана уу.' : ''));
    const auth_data = await r.json();
    if (auth_data.url) {
      const url = workerURL(auth_data.url);
      // Only signed routing data goes to the rented machine.
      if (JSON.stringify(auth_data).includes(key)) throw new Error('Unsafe Vast.ai route response');
      phase('synthesizing');
      return new Promise((resolve,reject)=>{
        const req = https.request(url,{ca,signal,method:'POST',headers:{'Content-Type':'application/json'}},res=>{
          res.on('error',reject);
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new Error('Vast.ai GPU HTTP '+res.statusCode));
          }
          const data = [];
          let size = 0;
          res.on('data',buf=>{
            size += buf.length;
            if (size > 32000000) return res.destroy(new Error('GPU response too large'));
            data.push(buf);
          });
          res.on('end',()=>{
            try { resolve(JSON.parse(Buffer.concat(data).toString()).clips); }
            catch { reject(new Error('Vast.ai GPU JSON буруу байна.')); }
          });
        });
        req.on('error',reject);
        req.end(JSON.stringify({auth_data,session_id:null,payload}));
      });
    }
    if (auth_data.error || auth_data.request_idx == null) throw new Error('Vast.ai route алдаа. Endpoint болон түлхүүрийн эрхийг шалгана уу.');
    request_idx = auth_data.request_idx;
    await wait(2500,undefined,{signal});
  }
}

function pcm(clip) {
  const wav = Buffer.from(clip.wav,'base64');
  if (wav.toString('ascii',0,4)!=='RIFF' || wav.toString('ascii',8,16)!=='WAVEfmt ' ||
      wav.readUInt16LE(20)!==1 || wav.readUInt16LE(22)!==1 || wav.readUInt16LE(34)!==16 ||
      wav.toString('ascii',36,40)!=='data' || wav.length<=44 || wav.readUInt32LE(40)!==wav.length-44 || wav.length%2)
    throw new Error('Vast.ai WAV формат буруу байна.');
  const rate = wav.readUInt32LE(24);
  if (rate < 8000 || rate > 96000) throw new Error('Invalid sample rate');
  return {rate, samples:wav.subarray(44)};
}

function timeoutError(state, limitReached) {
  const duration = limitReached ? '10 минутын хязгаар дууслаа.' : 'Сүлжээний хүсэлтийн хугацаа дууслаа.';
  const detail = state === 'synthesizing' ? 'GPU-ээс аудио ирсэнгүй. Дахин илгээхээс өмнө worker-ийн бүртгэлийг шалгана уу.'
    : state === 'routing' ? 'GPU бэлэн болсон хариу ирсэнгүй. Vast.ai → Serverless → mytoon-voice → Workers хэсгийг шалгана уу.'
    : 'Vast.ai холболт бэлтгэж чадсангүй.';
  return new Error('Vast.ai · '+duration+' '+detail);
}

async function render({voiceId, text, speed=1, file, signal, onProgress}, batch=requestBatch, key) {
  if (!voices.some(v=>v.id===voiceId)) throw new Error('Unknown Vast.ai voice');
  key ??= await endpointKey(signal);
  if (!(speed>=0.7 && speed<=1.3)) throw new Error('Vast.ai хурд 0.7–1.3 байна.');
  const lines = split(text);
  const chunks = [];
  let rate, total_audio_s = 0;
  const report = status=>onProgress?.({status,chunks,total_chunks:lines.length,done_chunks:chunks.length,total_audio_s});
  const raw = file+'.'+randomUUID()+'.pcm';
  try {
    report('queued');
    for (let i=0;i<lines.length;i+=4) {
      const texts = lines.slice(i,i+4);
      let started = Date.now();
      const limit = AbortSignal.timeout(600000);
      const combined = signal ? AbortSignal.any([signal,limit]) : limit;
      let state = 'preparing';
      let clips;
      try {
        clips = await batch({voice:voiceId.slice(5),texts,speed:Number(speed)}, key, combined, stage=>{
          state = stage;
          if (stage === 'synthesizing') started = Date.now();
          report(stage);
        });
      } catch (err) {
        if (signal?.aborted) throw err;
        if (limit.aborted || err.name === 'TimeoutError') throw timeoutError(state,limit.aborted);
        throw err;
      }
      if (!Array.isArray(clips) || clips.length!==texts.length) throw new Error('Vast.ai аудио дутуу ирлээ.');
      const gen_s = (Date.now()-started)/1000/texts.length;
      for (const [j,clip] of clips.entries()) {
        const audio = pcm(clip);
        rate ??= audio.rate;
        if (rate!==audio.rate) throw new Error('WAV sample rates differ');
        const audio_s = audio.samples.length/2/rate;
        const pause = chunks.length+1===lines.length ? 0 : Math.round(rate*0.18);
        fs.appendFileSync(raw,audio.samples);
        if (pause) fs.appendFileSync(raw,Buffer.alloc(pause*2));
        chunks.push({text:texts[j],audio_s,pause_after_s:pause/rate,status:'done',gen_s});
        total_audio_s += audio_s + pause/rate;
      }
      report('running');
    }
    signal?.throwIfAborted();
    const ff = require('./ffmpeg');
    await ff.run(ff.FFMPEG,['-v','error','-y','-f','s16le','-ar',String(rate),'-ac','1','-i',raw,'-c:a','libmp3lame','-b:a','192k','-f','mp3',file]);
    report('done');
    return chunks;
  } finally { fs.rmSync(raw,{force:true}); }
}
module.exports = {id:'vast',label:'OmniVoice · Vast.ai (төлбөртэй)',keyField:'vastApiKey',needsRegion:false,
  MODELS,listModels:async()=>MODELS,listVoices:async()=>voices,quota:async()=>null,
  speak:opts=>render(opts),endpointKey,split,workerURL,render,timeoutError};
