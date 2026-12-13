const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const https = require('node:https');
const {PassThrough} = require('node:stream');
const {EventEmitter} = require('node:events');
const root = path.resolve('release/Cutline/resources/recap-tools');
if (fs.existsSync(root)) {
  process.env.FFMPEG_PATH = path.join(root,'ffmpeg.exe');
  process.env.FFPROBE_PATH = path.join(root,'ffprobe.exe');
}
const vast = require('../electron/tts-vast');
test('worker address and split',()=>{
  for (const url of ['http://8.8.8.8:1234','https://127.0.0.1:234','https://169.254.169.254:80','https://10.0.0.2:8888']) assert.throws(()=>vast.workerURL(url));
  const text = 'Монгол хэл. '.repeat(220);
  const lines = vast.split(text);
  assert.ok(lines.every(l=>l.length<=210));
  assert.equal(lines.join(' '),text.trim());
});
test('Script Studio through mock Vast router and worker, real MP3',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vast-audio-test-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const studio = require('../electron/script-studio');
  t.mock.method(require('../electron/settings'),'secret',k=>{assert.equal(k,'vastApiKey');return 'account-only'});
  t.mock.method(global,'fetch',async(url,opts)=>{
    if(url.includes('/endptjobs/')){
      assert.equal(opts.headers.Authorization,'Bearer account-only');
      return Response.json({results:[{id:48746,endpoint_name:'mytoon-voice',api_key:'endpoint-only'}]});
    }
    if(url.endsWith('.cer'))return new Response('fake');
    assert.equal(url,'https://run.vast.ai/route/');
    assert.equal(JSON.parse(opts.body).api_key,'endpoint-only');
    return Response.json({url:'https://8.8.8.8:9000',signature:'signed'});
  });
  const wav=Buffer.alloc(44+48000);
  wav.write('RIFF');wav.write('WAVEfmt ',8);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(24000,24);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(48000,40);
  const batches=[];
  t.mock.method(https,'request',(url,opts,cb)=>{
    assert.equal(url.pathname,'/speak');
    assert.equal(opts.headers.Authorization,undefined);
    const req=new EventEmitter();
    req.end=body=>{
      assert.ok(!body.includes('-only'));
      const {payload,auth_data}=JSON.parse(body);
      assert.equal(auth_data.signature,'signed');
      batches.push([payload.voice,payload.texts.length]);
      const res=new PassThrough();
      res.statusCode=200;
      cb(res);
      res.end(JSON.stringify({clips:payload.texts.map(()=>({wav:wav.toString('base64')}))}));
    };
    return req;
  });
  for (const voice of ['mvz','cheese_anime']){
    const result=await studio.buildScriptRecap({scriptText:'Сайн байна уу? '.repeat(70),voiceId:'vast:'+voice,audioOnly:true,outDir:dir});
    assert.ok(result.ok && result.voiceDuration>4 && fs.statSync(result.audioPath).size>1000);
    assert.ok(Math.abs(result.sentences.at(-1).end-result.voiceDuration)<0.2);
    assert.deepEqual(batches.splice(0),[[voice,4],[voice,1]]);
  }
});
test('Vast progress separates cold start from speech and reports the timeout stage',()=>{
  const measure = require('../electron/voice-progress').createVoiceProgress([{char_count:10,chunk_count:1}]);
  const job = {done_chunks:0,total_chunks:1,total_audio_s:0,chunks:[]};
  const waiting = measure(0,{...job,status:'routing'});
  assert.equal(waiting.percent,0);
  assert.match(waiting.message,/10 минут/);
  assert.match(measure(0,{...job,status:'synthesizing'}).message,/Аудио/);
  assert.match(vast.timeoutError('routing',true).message,/10 минут.*GPU/);
  assert.doesNotMatch(vast.timeoutError('routing',false).message,/10 минут/);
  assert.match(vast.timeoutError('synthesizing',true).message,/аудио/);
});
