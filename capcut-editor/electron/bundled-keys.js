'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// Bundle key used strictly to wrap bundled API tokens in portable distributions
// so plaintext keys are not exposed casually on disk in .txt files.
const BUNDLE_KEY = crypto
  .createHash('sha256')
  .update('Cutline::PortableBundle::2026::SafeRecap::v1')
  .digest();

let cachedBundle = undefined;

function findBundlePaths() {
  return [
    path.join(process.resourcesPath || '', 'bundled-keys.dat'),
    path.join(path.dirname(process.execPath || ''), 'resources', 'bundled-keys.dat'),
    path.join(__dirname, '..', 'bundled-keys.dat'),
    path.join(__dirname, 'bundled-keys.dat')
  ].filter(Boolean);
}

function sealBundledKeys(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', BUNDLE_KEY, iv);
  const json = Buffer.from(JSON.stringify(payload || {}), 'utf8');
  const enc = Buffer.concat([cipher.update(json), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('CTLB1', 'ascii'), iv, tag, enc]);
}

function unsealBundledKeys(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 5 + 12 + 16) return null;
  if (buf.subarray(0, 5).toString('ascii') !== 'CTLB1') return null;
  const iv = buf.subarray(5, 17);
  const tag = buf.subarray(17, 33);
  const enc = buf.subarray(33);
  const decipher = crypto.createDecipheriv('aes-256-gcm', BUNDLE_KEY, iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
  return JSON.parse(plain);
}

function loadBundledKeys() {
  if (cachedBundle !== undefined) return cachedBundle;
  for (const p of findBundlePaths()) {
    try {
      if (fs.existsSync(p)) {
        const parsed = unsealBundledKeys(fs.readFileSync(p));
        if (parsed && typeof parsed === 'object') {
          cachedBundle = parsed;
          return cachedBundle;
        }
      }
    } catch {}
  }
  cachedBundle = null;
  return null;
}

function getBundledSecret(name) {
  const b = loadBundledKeys();
  if (!b || typeof b[name] !== 'string') return '';
  return b[name].trim();
}

function getBundledGroqKeys() {
  const b = loadBundledKeys();
  if (!b) return [];
  const out = [];
  if (Array.isArray(b.groqApiKeys)) {
    for (const k of b.groqApiKeys) {
      if (typeof k === 'string' && k.trim()) out.push(k.trim());
    }
  }
  if (typeof b.groqApiKey === 'string' && b.groqApiKey.trim()) {
    out.push(b.groqApiKey.trim());
  }
  return Array.from(new Set(out));
}

function seedSettingsFromBundle({ settingsObj, write, encrypt, decrypt, maskKey }) {
  const b = loadBundledKeys();
  if (!b || !settingsObj || typeof settingsObj !== 'object') return false;

  let changed = false;
  const scalarFields = ['anthropicApiKey', 'geminiApiKey', 'openaiApiKey', 'elevenLabsApiKey', 'azureSpeechKey', 'groqApiKey'];

  for (const field of scalarFields) {
    const existingPlain = decrypt(settingsObj[field]);
    if (!existingPlain && typeof b[field] === 'string' && b[field].trim()) {
      settingsObj[field] = encrypt(b[field].trim());
      changed = true;
    }
  }

  if (!settingsObj.azureRegion && typeof b.azureRegion === 'string' && b.azureRegion.trim()) {
    settingsObj.azureRegion = b.azureRegion.trim();
    changed = true;
  }

  if (Array.isArray(b.elevenLabsKeyPool) && b.elevenLabsKeyPool.length > 0) {
    const curPool = Array.isArray(settingsObj.elevenLabsKeyPool) ? [...settingsObj.elevenLabsKeyPool] : [];
    const existingSet = new Set(curPool.map((it) => decrypt(it.encryptedKey)).filter(Boolean));
    for (const entry of b.elevenLabsKeyPool) {
      const key = String(entry?.apiKey || '').trim();
      if (!key || existingSet.has(key)) continue;
      existingSet.add(key);
      curPool.push({
        id: entry.id || `key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        label: entry.label || `Түлхүүр #${curPool.length + 1}`,
        encryptedKey: encrypt(key),
        maskedKey: maskKey(key),
        enabled: entry.enabled !== false,
        quota: entry.quota || null,
        status: entry.status || 'ready'
      });
      changed = true;
    }
    if (curPool.length > 0 && !decrypt(settingsObj.elevenLabsApiKey)) {
      settingsObj.elevenLabsApiKey = curPool[0].encryptedKey;
      changed = true;
    }
    if (changed) {
      settingsObj.elevenLabsKeyPool = curPool;
    }
  }

  if (changed) {
    try {
      write(settingsObj);
    } catch {}
  }
  return changed;
}

module.exports = {
  sealBundledKeys,
  unsealBundledKeys,
  loadBundledKeys,
  getBundledSecret,
  getBundledGroqKeys,
  seedSettingsFromBundle
};
