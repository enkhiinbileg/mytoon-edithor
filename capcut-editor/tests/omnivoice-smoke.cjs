// Run manually with node tests/omnivoice-smoke.cjs while Local Voice Studio is running.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const studio = require('../electron/script-studio');
const tts = require('../electron/tts');
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutline-voices-'));

(async () => {
  const voices = await tts.listVoices('omnivoice');
  assert.deepEqual(voices.map(v => v.name), ['MVZ', 'Cheese Anime']);
  for (const voice of voices.reverse()) {
    const result = await studio.buildScriptRecap({
      scriptText: 'Сайн байна уу? Өнөөдөр бид хамтдаа нэгэн сонирхолтой түүх сонсох болно.',
      voiceId: voice.id, audioOnly: true, outDir
    });
    assert.ok(result.ok && result.voiceDuration > 0 && fs.statSync(result.audioPath).size > 1000);
    assert.ok(Math.abs(result.sentences.at(-1).end - result.voiceDuration) < 0.2);
    console.log(voice.name, result.voiceDuration, result.audioPath);
  }
})().catch(err => { console.error(err); process.exitCode = 1; });
