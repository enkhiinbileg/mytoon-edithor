'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createVoiceProgress } = require('../electron/voice-progress');

const job = (texts, count, status = count === texts.length ? 'done' : 'running') => ({
  status, done_chunks: count, total_chunks: texts.length, total_audio_s: count * 5,
  elapsed_s: 90, // includes model startup, which should not inflate the estimate
  chunks: texts.map((text, i) => ({ text, status: i < count ? 'done' : 'pending', gen_s: i < count ? 2 : 0 }))
});

test('Uses completed characters across uneven jobs, excluding model startup', () => {
  const measure = createVoiceProgress([{char_count: 5, chunk_count: 2}, {char_count: 3, chunk_count: 1}]);
  const texts = ['АБ', 'ВГД'];
  const start = measure(0, job(texts, 0));
  assert.equal(start.percent, 0);
  assert.equal(start.etaSeconds, null);
  const first = measure(0, job(texts, 1));
  assert.equal(first.percent, 25);
  assert.equal(first.etaSeconds, 6);
  assert.equal(measure(0, job(texts, 1)), undefined);
  const merged = measure(0, job(texts, 2));
  assert.equal(merged.percent, 62.5);
  assert.equal(measure(1, job(['ЕЁЖ'], 0)).percent, 62.5);
  const end = measure(1, job(['ЕЁЖ'], 1));
  assert.equal(end.percent, 100);
  assert.equal(end.completedCount, 3);
  assert.equal(end.totalChunks, 3);
  assert.equal(end.etaSeconds, null);
  assert.equal(end.audioSeconds, 15);
});

test('Wait for final status even if all speech is ready', () => {
  const measure = createVoiceProgress([{char_count: 2, chunk_count: 1}]);
  assert.equal(measure(0, job(['А😀'], 1, 'running')).percent, 99.9);
  assert.equal(measure(0, job(['А😀'], 1)).percent, 100);
});

test('No premature rounding to 100 on long scripts', () => {
  const measure = createVoiceProgress([{char_count: 5000, chunk_count: 2}]);
  assert.equal(measure(0, job(['а'.repeat(4999), 'б'], 1)).percent, 99.9);
});
