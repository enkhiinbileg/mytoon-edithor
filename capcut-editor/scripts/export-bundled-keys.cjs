'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, safeStorage } = require('electron');
const { sealBundledKeys } = require('../electron/bundled-keys');

app.setName('Cutline');

function decrypt(stored) {
  if (!stored || typeof stored !== 'string') return '';
  try {
    if (stored.startsWith('enc:')) {
      return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    }
    if (stored.startsWith('raw:')) {
      return Buffer.from(stored.slice(4), 'base64').toString('utf8');
    }
    return stored;
  } catch {
    return '';
  }
}

function readLinesFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return [];
  try {
    return fs
      .readFileSync(filePath, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
  } catch {
    return [];
  }
}

app.whenReady().then(() => {
  try {
    const root = path.resolve(__dirname, '..');
    const userData = app.getPath('userData');
    const settingsPath = path.join(userData, 'settings.json');
    let rawSettings = {};
    if (fs.existsSync(settingsPath)) {
      rawSettings = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }

    const payload = {
      version: 1,
      exportedAt: new Date().toISOString()
    };

    const scalarFields = [
      'anthropicApiKey',
      'geminiApiKey',
      'openaiApiKey',
      'elevenLabsApiKey',
      'azureSpeechKey',
      'groqApiKey'
    ];
    for (const f of scalarFields) {
      const val = decrypt(rawSettings[f]).trim();
      if (val) payload[f] = val;
    }

    if (typeof rawSettings.azureRegion === 'string' && rawSettings.azureRegion.trim()) {
      payload.azureRegion = rawSettings.azureRegion.trim();
    }

    // Fallback Gemini key from gemini_key.txt if not present in settings
    if (!payload.geminiApiKey) {
      const gemLines = readLinesFile(path.join(root, 'gemini_key.txt'));
      if (gemLines[0]) payload.geminiApiKey = gemLines[0];
    }

    // Collect all Groq keys from settings + known groq_key.txt locations
    const groqCandidates = new Set();
    if (payload.groqApiKey) groqCandidates.add(payload.groqApiKey);
    for (const p of [
      path.join(root, 'groq_key.txt'),
      path.join(root, 'electron', 'groq_key.txt'),
      path.join(root, 'release', 'Cutline', 'resources', 'app', 'groq_key.txt'),
      path.join(root, 'release', 'Cutline', 'resources', 'app', 'electron', 'groq_key.txt'),
      path.join(userData, 'groq_key.txt')
    ]) {
      for (const k of readLinesFile(p)) groqCandidates.add(k);
    }
    const groqList = Array.from(groqCandidates);
    if (groqList.length > 0) {
      payload.groqApiKeys = groqList;
      if (!payload.groqApiKey) payload.groqApiKey = groqList[0];
    }

    // Collect decrypted ElevenLabs key pool
    const pool = [];
    const seenEl = new Set();
    if (Array.isArray(rawSettings.elevenLabsKeyPool)) {
      for (const item of rawSettings.elevenLabsKeyPool) {
        const key = decrypt(item?.encryptedKey).trim();
        if (!key || seenEl.has(key)) continue;
        seenEl.add(key);
        pool.push({
          id: item.id || `key_${pool.length + 1}`,
          label: item.label || `Түлхүүр #${pool.length + 1}`,
          apiKey: key,
          enabled: item.enabled !== false,
          quota: item.quota || null,
          status: item.status || 'ready'
        });
      }
    }
    if (payload.elevenLabsApiKey && !seenEl.has(payload.elevenLabsApiKey)) {
      seenEl.add(payload.elevenLabsApiKey);
      pool.unshift({
        id: 'key_primary',
        label: 'Үндсэн түлхүүр #1',
        apiKey: payload.elevenLabsApiKey,
        enabled: true,
        quota: null,
        status: 'ready'
      });
    }
    if (pool.length > 0) {
      payload.elevenLabsKeyPool = pool;
      if (!payload.elevenLabsApiKey) payload.elevenLabsApiKey = pool[0].apiKey;
    }

    const outPath = path.join(root, 'release', 'Cutline', 'resources', 'bundled-keys.dat');
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    const sealed = sealBundledKeys(payload);
    fs.writeFileSync(outPath, sealed);

    // Output ONLY non-sensitive metadata (NEVER print key values)
    console.log(JSON.stringify({
      ok: true,
      outPath,
      bytes: sealed.length,
      hasGemini: Boolean(payload.geminiApiKey),
      hasGroq: Boolean(payload.groqApiKey),
      groqKeyCount: (payload.groqApiKeys || []).length,
      hasElevenLabs: Boolean(payload.elevenLabsApiKey),
      elevenPoolCount: (payload.elevenLabsKeyPool || []).length,
      hasAnthropic: Boolean(payload.anthropicApiKey),
      hasOpenAI: Boolean(payload.openaiApiKey)
    }));
    app.exit(0);
  } catch (err) {
    console.error('EXPORT_KEYS_FAILED:', err && err.message ? err.message : String(err));
    app.exit(1);
  }
});
