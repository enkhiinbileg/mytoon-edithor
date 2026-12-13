'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { createVoiceProgress } = require('./voice-progress');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');

const root = process.env.OMNIVOICE_HOME || path.join(os.homedir(), 'Downloads', 'hooloi surgalt');
const training = require('./voice-training');
const MODELS = [{ id: 'omnivoice', label: 'OmniVoice · MN', credits: 0, note: 'Local Voice Studio' }];
let child;
async function request(route, signal, body, binary = false) {
  const response = await fetch('http://127.0.0.1:7860' + route, {
    signal: AbortSignal.any([AbortSignal.timeout(60000), ...(signal ? [signal] : [])]),
    redirect: 'error',
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  if (!response.ok) throw new Error('Voice Studio ' + response.status + ': ' + (await response.text()).slice(0, 300));
  return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
}

async function connect(signal) {
  if (training.running()) throw Error('Хоолойн сургалт дууссаны дараа уншуулна уу.');
  try { return await request('/api/info', signal); }
  catch (err) { if (err.cause?.code !== 'ECONNREFUSED') throw err; }
  if (!child) {
    const python = path.join(root, '.venv', 'Scripts', 'python.exe');
    if (!fs.existsSync(python)) throw new Error('Local Voice Studio олдсонгүй. ' + root);
    child = spawn(python, ['-X', 'utf8', 'scripts/voice_studio.py'], {
      cwd: root, windowsHide: true, stdio: 'ignore',
      env: { ...process.env, CUTLINE_LAZY_VOICE: '1' }
    });
    child.once('error', () => { child = null; });
    child.once('exit', () => { child = null; });
    require('electron').app.once('will-quit', () => child?.kill());
  }
  for (let i = 0; i < 120 && child; i++) {
    await wait(1000, undefined, { signal: signal ?? undefined });
    try { return await request('/api/info', signal); }
    catch (err) { if (err.cause?.code !== 'ECONNREFUSED') throw err; }
  }
  throw new Error('Voice Studio ассангүй. Start_Voice_Studio.bat файлыг ажиллуулж шалгана уу.');
}

async function speak({ voiceId, text, speed = 1, file, signal, onProgress, studio, onAudio }) {
  if (!training.voices().some(v => v.id === voiceId)) throw new Error('Unknown OmniVoice voice');
  const info = studio || await connect(signal);
  if (!info.pronunciation && require('./pronunciation').change('list').length)
    throw Error('Дуудлагын дүрмийг идэвхжүүлэхийн тулд хуучин Voice Studio-г хааж дахин нээнэ үү.');
  const checkpoint = info.voices?.find(v => 'local:' + v.slug === voiceId)?.default_path;
  if (!checkpoint) throw new Error('Voice Studio-д хоолой олдсонгүй. ' + voiceId);
  let job = await request('/api/jobs', signal, { text, checkpoint, speed, num_step: 32, use_ref_prompt: false });
  let sent=0;
  function report(){
    onProgress?.(job);
    if(!onAudio || !/^[0-9_]+x*$/.test(job.job_id))return;
    while(job.chunks?.[sent]?.status==='done'){
      const filename='chunk_'+String(sent).padStart(4,'0')+'.wav';
      const file=path.join(root,'studio_outputs','jobs',job.job_id,filename);
      if(!fs.existsSync(file))break;
      onAudio(file);
      sent++;
    }
  }
  const route = '/api/jobs/' + encodeURIComponent(job.job_id);
  try {
    while (['running', 'queued'].includes(job.status)) {
      report();
      await wait(onAudio ? 200 : 600, undefined, { signal: signal ?? undefined });
      job = await request(route, signal);
    }
    if (job.status !== 'done' || job.done_chunks !== job.total_chunks)
      throw new Error(job.chunks.find(c => c.error)?.error || 'Voice Studio ' + job.status);
    report();
    const merged = await request(route + '/merge', signal, {});
    if (!merged.merged_mp3_url?.startsWith('/jobs/')) throw new Error('Voice Studio MP3 үүсгэсэнгүй.');
    const audio = await request(merged.merged_mp3_url, signal, null, true);
    if (!audio.length) throw new Error('Empty Voice Studio MP3');
    fs.writeFileSync(file, audio);
    // The HTTP response omits paragraph pauses. Read the matching job metadata when available.
    if (/^[0-9_]+x*$/.test(job.job_id)) {
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(root, 'studio_outputs', 'jobs', job.job_id, 'job.json'), 'utf8'));
        if (meta.checkpoint === checkpoint && meta.chunks.length === job.chunks.length)
          return meta.chunks;
      } catch { /* A separately installed server may have a different output directory. */ }
    }
    return job.chunks;
  } catch (err) {
    if (['running', 'queued'].includes(job.status)) await request(route + '/stop', undefined, {}).catch(() => {});
    throw err;
  }
}

async function dispatch({ chunks, voiceId, speed, outDir, signal, onProgress, onAudio }) {
  const results = [];
  const cloud = voiceId.startsWith('vast:') ? require('./tts-vast') : null;
  const studio = cloud ? null : await connect(signal);
  const plan = [];
  for (const text of chunks) {
    if (cloud) {
      const lines = cloud.split(text);
      plan.push({char_count:Array.from(lines.join('')).length, chunk_count:lines.length});
      continue;
    }
    plan.push(await request('/api/estimate', signal, { text, speed, num_step: 32 }));
  }
  const measure = createVoiceProgress(plan);
  for (const [pIdx, text] of chunks.entries()) {
    const partAudioFile = path.join(outDir, 'omnivoice_' + randomUUID() + '.mp3');
    const parts = await (cloud ? cloud.speak : speak)({ voiceId, text, speed, signal, file: partAudioFile,
      studio, onAudio, onProgress: job => {
        const update = measure(pIdx, job);
        if (update) onProgress?.(update);
      } });
    let offset = 0;
    const partSentences = parts.map((part, i) => {
      const start = offset;
      const end = start + part.audio_s;
      offset = end + (i === parts.length - 1 ? 0 : part.pause_after_s ?? 0.18);
      return { text: part.text, start, end };
    });
    results.push({ pIdx, partAudioFile, partSentences, partDuration: offset });
  }
  return results;
}

async function preview(voiceId,text,current=false){
  if(typeof text!=='string'||!text.trim()||text.length>320 || !training.voices().some(v=>v.id===voiceId))
    throw Error('Хоолой болон унших хэлбэрийг шалгана уу.');
  const info=await connect();
  const checkpoint=info.voices?.find(v=>'local:'+v.slug===voiceId)?.default_path;
  if(!checkpoint) throw Error('Хоолой олдсонгүй.');
  if(current && !info.pronunciation && require('./pronunciation').change('list').length)
    throw Error('Дүрмийг ашиглахын тулд Voice Studio-г дахин нээнэ үү.');
  const result=await request('/api/speak',undefined,{text:text.trim(),checkpoint,preview_plain:!current,seed:124});
  if(!/^\/audio\/voice_[0-9_]+\.wav$/.test(result.url)) throw Error('Аудио олдсонгүй.');
  return (await request(result.url,undefined,null,true)).toString('base64');
}

module.exports = { preview, id: 'omnivoice', label: 'OmniVoice · Local', keyField: '', needsRegion: false,
  MODELS, listModels: async () => MODELS, listVoices: async () => training.voices(), quota: async () => null, speak, dispatch };
