'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile, spawn } = require('node:child_process');
const safeProc = require('./safe-image-processor');

function resolveBundledExe() {
  const candidates = [
    path.join(process.resourcesPath || '', 'safe-recap', 'safe_analyzer', 'safe_analyzer.exe'),
    path.join(path.dirname(process.execPath || ''), 'resources', 'safe-recap', 'safe_analyzer', 'safe_analyzer.exe'),
    path.join(__dirname, '..', '..', 'resources', 'safe-recap', 'safe_analyzer', 'safe_analyzer.exe'),
    path.join(__dirname, 'safe_analyzer', 'safe_analyzer.exe')
  ].filter(Boolean);
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return '';
}

function isDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write_probe_${process.pid}_${Date.now()}`);
    fs.writeFileSync(probe, '1');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function resolveBundledHfCache(app, ensureWritable = false) {
  const candidates = [
    path.join(process.resourcesPath || '', 'hf'),
    path.join(path.dirname(process.execPath || ''), 'resources', 'hf'),
    path.join(process.resourcesPath || '', 'safe-recap', 'hf-cache'),
    path.join(path.dirname(process.execPath || ''), 'resources', 'safe-recap', 'hf-cache'),
    path.join(__dirname, '..', '..', 'resources', 'hf'),
    path.join(__dirname, 'hf-cache'),
    app?.getPath ? path.join(app.getPath('userData'), 'hf-cache') : ''
  ].filter(Boolean);
  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      if (!ensureWritable || isDirWritable(c)) return c;
    }
  }
  if (ensureWritable) {
    const preferred = [
      process.resourcesPath ? path.join(process.resourcesPath, 'hf') : '',
      app?.getPath ? path.join(app.getPath('userData'), 'hf-cache') : ''
    ].filter(Boolean);
    for (const c of preferred) {
      if (isDirWritable(c)) return c;
    }
  }
  return '';
}

function hasCompleteHfModels(hfCache) {
  if (!hfCache || !fs.existsSync(hfCache)) return false;
  if (fs.existsSync(path.join(hfCache, '.warmup-complete'))) return true;
  const requiredDirs = [
    'models--deepghs--wd14_tagger_with_embeddings',
    'models--deepghs--anime_censor_detection',
    'models--deepghs--nudenet_onnx'
  ];
  return requiredDirs.every((d) => fs.existsSync(path.join(hfCache, d)));
}

function buildAnalyzerEnv(baseEnv = process.env, options = {}) {
  const { app = null, allowOnline = false, ensureHfDir = false } = options || {};
  const env = {
    ...baseEnv,
    ORT_LOG_SEVERITY_LEVEL: '4',
    PYTHONIOENCODING: 'utf-8'
  };
  const hfCache = resolveBundledHfCache(app, ensureHfDir);
  if (hfCache) {
    env.HF_HUB_CACHE = hfCache;
    env.HUGGINGFACE_HUB_CACHE = hfCache;
    env.HF_HOME = path.join(path.dirname(hfCache), 'hf-home');
    if (!allowOnline && hasCompleteHfModels(hfCache)) {
      env.HF_HUB_OFFLINE = '1';
    } else {
      delete env.HF_HUB_OFFLINE;
    }
  }
  return env;
}

function resolveAnalyzerCommand(app) {
  const bundledExe = resolveBundledExe();
  if (bundledExe) {
    return {
      cmd: bundledExe,
      prefixArgs: [],
      displayPath: bundledExe,
      isBundledExe: true,
      env: buildAnalyzerEnv(process.env, { app })
    };
  }
  const pythonPath = findPythonExecutable(app);
  const scriptPath = resolveScriptPath();
  return {
    cmd: pythonPath,
    prefixArgs: [scriptPath],
    displayPath: pythonPath,
    isBundledExe: false,
    env: buildAnalyzerEnv(process.env, { app })
  };
}

function resolveScriptPath() {
  const candidates = [
    path.join(__dirname, 'safe_analyzer.py'),
    path.join(__dirname, 'safe-recap', 'safe_analyzer.py'),
    path.join(process.resourcesPath || '', 'app', 'electron', 'safe_analyzer.py'),
    path.join(process.resourcesPath || '', 'safe-recap', 'safe_analyzer.py'),
    path.resolve(path.dirname(process.execPath || ''), '..', '..', 'electron', 'safe-recap', 'safe_analyzer.py')
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return path.join(__dirname, 'safe_analyzer.py');
}

function findPythonExecutable(app) {
  const candidates = [
    path.join(process.resourcesPath || '', 'safe-recap', 'venv', 'Scripts', 'python.exe'),
    path.join(path.dirname(process.execPath || ''), 'resources', 'safe-recap', 'venv', 'Scripts', 'python.exe'),
    path.join(__dirname, '..', '..', '.venv-safe-recap', 'Scripts', 'python.exe'),
    path.join(__dirname, '..', '..', '.venv-safe-recap', 'bin', 'python'),
    path.resolve(path.dirname(process.execPath || ''), '..', '..', '.venv-safe-recap', 'Scripts', 'python.exe'),
    app?.getPath ? path.join(app.getPath('userData'), 'safe-recap-venv', 'Scripts', 'python.exe') : '',
    process.env.SAFE_RECAP_PYTHON || '',
    'python'
  ].filter(Boolean);

  for (const c of candidates) {
    if (c === 'python' || fs.existsSync(c)) return c;
  }
  return 'python';
}

function findUvExecutable(app) {
  const candidates = [
    path.join(process.resourcesPath || '', 'recap-tools', 'uv.exe'),
    path.join(path.dirname(process.execPath || ''), 'resources', 'recap-tools', 'uv.exe'),
    app?.getPath ? path.join(app.getPath('userData'), 'recap-tools', 'uv.exe') : '',
    path.join(os.homedir(), '.local', 'bin', 'uv.exe')
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return '';
}

async function ensureUvExecutable(app, onProgress) {
  const existing = findUvExecutable(app);
  if (existing) return existing;
  if (process.platform !== 'win32') return '';

  const targetDir = (process.resourcesPath && isDirWritable(path.join(process.resourcesPath, 'recap-tools')))
    ? path.join(process.resourcesPath, 'recap-tools')
    : path.join(app.getPath('userData'), 'recap-tools');
  fs.mkdirSync(targetDir, { recursive: true });
  const uvExe = path.join(targetDir, 'uv.exe');
  if (fs.existsSync(uvExe)) return uvExe;

  onProgress?.('Хурдан суулгагч (uv) татаж байна (~15 MB)...', 8);
  const zipPath = path.join(os.tmpdir(), `cutline_uv_${Date.now()}.zip`);
  const extractDir = path.join(os.tmpdir(), `cutline_uv_${Date.now()}`);
  try {
    const res = await fetch('https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip', {
      headers: { 'User-Agent': 'Cutline-App/1.0' }
    });
    if (!res.ok) throw new Error(`uv download failed (${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(zipPath, bytes);
    fs.mkdirSync(extractDir, { recursive: true });
    await runCmdStream('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`
    ], os.tmpdir());
    const found = fs.readdirSync(extractDir).find((f) => f.toLowerCase() === 'uv.exe');
    if (found) {
      fs.copyFileSync(path.join(extractDir, found), uvExe);
      return uvExe;
    }
  } catch {
    return '';
  } finally {
    try { fs.rmSync(zipPath, { force: true }); } catch {}
    try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
  }
  return '';
}

async function checkEnvironment(app) {
  const runner = resolveAnalyzerCommand(app);
  const pythonPath = runner.displayPath;
  return new Promise((resolve) => {
    execFile(
      runner.cmd,
      [...runner.prefixArgs, '--mode', 'env'],
      { windowsHide: true, timeout: 30000, env: runner.env },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            pythonPath,
            isBundledExe: runner.isBundledExe,
            hasImgutils: false,
            hasOnnxGpu: false,
            hasOpencv: false,
            error: stderr || err.message
          });
          return;
        }
        try {
          const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
          const last = JSON.parse(lines[lines.length - 1] || '{}');
          resolve({
            ok: Boolean(last.hasImgutils),
            pythonPath,
            isBundledExe: runner.isBundledExe,
            hasImgutils: Boolean(last.hasImgutils),
            hasOnnxGpu: Boolean(last.hasOnnxGpu),
            hasOpencv: Boolean(last.hasOpencv),
            providers: last.providers || [],
            error: last.error
          });
        } catch (parseErr) {
          resolve({
            ok: false,
            pythonPath,
            isBundledExe: runner.isBundledExe,
            hasImgutils: false,
            hasOnnxGpu: false,
            hasOpencv: false,
            error: parseErr.message
          });
        }
      }
    );
  });
}

function runCmdStream(bin, args, cwd, onLine, env = process.env) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { cwd, windowsHide: true, env });
    let errBuf = '';
    let buf = '';
    proc.stdout.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        if (line.trim()) onLine?.(line);
      }
    });
    proc.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8');
      errBuf = (errBuf + txt).slice(-6000);
      for (const line of txt.split(/\r?\n/)) {
        if (line.trim()) onLine?.(line);
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (buf.trim()) onLine?.(buf);
      if (code === 0) resolve();
      else reject(new Error(errBuf || `Exited with code ${code}`));
    });
  });
}

async function setupEnvironment(app, onProgress) {
  const envCurrent = await checkEnvironment(app);
  const existingHf = resolveBundledHfCache(app, false);
  if (envCurrent.ok && envCurrent.hasImgutils && envCurrent.hasOpencv && (envCurrent.isBundledExe || hasCompleteHfModels(existingHf))) {
    onProgress?.('Локал ONNX шүүгч бэлэн байна!', 100);
    return envCurrent;
  }

  const projectVenvDir = path.join(__dirname, '..', '..', '.venv-safe-recap');
  const isDevRepo = fs.existsSync(path.join(__dirname, '..', '..', 'package.json'));
  const resourcesSafeDir = process.resourcesPath ? path.join(process.resourcesPath, 'safe-recap') : '';
  const venvDir = isDevRepo
    ? projectVenvDir
    : (resourcesSafeDir && isDirWritable(resourcesSafeDir)
      ? path.join(resourcesSafeDir, 'venv')
      : path.join(app.getPath('userData'), 'safe-recap-venv'));

  fs.mkdirSync(path.dirname(venvDir), { recursive: true });

  const pyExe = process.platform === 'win32'
    ? path.join(venvDir, 'Scripts', 'python.exe')
    : path.join(venvDir, 'bin', 'python');

  const uvExe = await ensureUvExecutable(app, onProgress);
  const uvEnv = {
    ...process.env,
    UV_PYTHON_INSTALL_DIR: path.join(path.dirname(venvDir), 'uv-python'),
    UV_CACHE_DIR: path.join(os.tmpdir(), 'cutline-uv-cache')
  };

  if (!fs.existsSync(pyExe)) {
    if (uvExe) {
      onProgress?.('Python 3.12 орчин автоматаар татаж үүсгэж байна...', 15);
      await runCmdStream(uvExe, ['venv', '--managed-python', '--python', '3.12', venvDir], path.dirname(venvDir), null, uvEnv);
    } else {
      onProgress?.('Тусгаарлагдсан Python орчин үүсгэж байна...', 15);
      await runCmdStream('python', ['-m', 'venv', venvDir], path.dirname(venvDir));
    }
  }

  const envBefore = await checkEnvironment(app);
  if (!envBefore.hasImgutils || !envBefore.hasOpencv) {
    onProgress?.('Локал ONNX +18 болон царай таних сан суулгаж байна...', 35);
    if (uvExe) {
      await runCmdStream(
        uvExe,
        ['pip', 'install', '--python', pyExe, 'dghs-imgutils', 'onnxruntime', 'opencv-python-headless', 'pillow'],
        venvDir,
        (line) => {
          if (line.includes('Downloading') || line.includes('Installed') || line.includes('Resolved')) {
            onProgress?.(line.slice(0, 80), 50);
          }
        },
        uvEnv
      );
    } else {
      await runCmdStream(
        pyExe,
        ['-m', 'pip', 'install', '--upgrade', 'dghs-imgutils', 'onnxruntime', 'opencv-python-headless', 'pillow'],
        venvDir,
        (line) => {
          if (line.includes('Downloading') || line.includes('Installing')) {
            onProgress?.(line.slice(0, 80), 50);
          }
        }
      );
    }
  }

  onProgress?.('ONNX моделуудыг бэлдэж байна (~570 MB, анх удаа хэсэг хүлээнэ)...', 60);
  const scriptPath = resolveScriptPath();
  const warmupEnv = buildAnalyzerEnv(process.env, { app, allowOnline: true, ensureHfDir: true });
  await runCmdStream(
    pyExe,
    [scriptPath, '--mode', 'warmup'],
    venvDir,
    (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.type === 'progress') {
          const pct = Math.round(60 + ((Number(msg.percent) || 0) / 100) * 38);
          onProgress?.(msg.message || 'ONNX модел татаж байна...', Math.min(98, pct));
        }
      } catch {}
    },
    warmupEnv
  );

  if (warmupEnv.HF_HUB_CACHE) {
    try {
      fs.writeFileSync(path.join(warmupEnv.HF_HUB_CACHE, '.warmup-complete'), new Date().toISOString(), 'utf8');
    } catch {}
  }

  onProgress?.('Локал шүүгч бэлэн боллоо!', 100);
  return checkEnvironment(app);
}

async function analyzePanels({
  app,
  panels,
  cacheDir,
  strictness = 'balanced',
  defaultCensorMode = 'blur',
  onProgress
}) {
  if (!Array.isArray(panels) || !panels.length) {
    return [];
  }

  const runner = resolveAnalyzerCommand(app);
  const env = await checkEnvironment(app);
  if (!env.hasImgutils) {
    throw new Error('Локал ONNX шүүгч суугаагүй байна. "Суулгах / Шалгах" товч дарна уу.');
  }

  fs.mkdirSync(cacheDir, { recursive: true });
  const manifestPath = path.join(os.tmpdir(), `safe_manifest_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.json`);
  const resultPath = path.join(os.tmpdir(), `safe_result_${Date.now()}_${Math.random().toString(36).slice(2, 6)}.json`);

  fs.writeFileSync(
    manifestPath,
    JSON.stringify({
      panels: panels.map((p) => ({ id: p.id, path: p.path, width: p.width, height: p.height })),
      strictness,
      defaultCensorMode,
      cacheDir
    }),
    'utf8'
  );

  try {
    await new Promise((resolve, reject) => {
      const proc = spawn(
        runner.cmd,
        [...runner.prefixArgs, '--mode', 'analyze', '--input', manifestPath, '--output', resultPath],
        { windowsHide: true, env: runner.env }
      );

      let buf = '';
      let stderr = '';

      proc.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const msg = JSON.parse(line);
            if (msg.type === 'progress') {
              onProgress?.(msg.message || 'Шалгаж байна...', msg.percent || 0);
            }
          } catch {}
        }
      });

      proc.stderr.on('data', (chunk) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-6000);
      });

      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr || `Analyzer exited with code ${code}`));
      });
    });

    const rawOut = JSON.parse(fs.readFileSync(resultPath, 'utf8'));
    const byId = new Map((rawOut.results || []).map((r) => [r.id, r]));

    const thumbDir = path.join(cacheDir, 'sanitized-thumbs');
    const renderDir = path.join(cacheDir, 'sanitized-render');

    const enriched = [];
    for (let i = 0; i < panels.length; i++) {
      const p = panels[i];
      const r = byId.get(p.id) || {};
      const next = {
        ...p,
        safetyStatus: r.safetyStatus || 'safe',
        nsfwScore: Number(r.nsfwScore || 0),
        explicitScore: Number(r.explicitScore || 0),
        suggestiveScore: Number(r.suggestiveScore || 0),
        faceBoxes: Array.isArray(r.faceBoxes) ? r.faceBoxes : [],
        nsfwBoxes: Array.isArray(r.nsfwBoxes) ? r.nsfwBoxes : [],
        cropRect: r.cropRect || null,
        censorBoxes: Array.isArray(r.censorBoxes) ? r.censorBoxes : [],
        recheckSafe: r.recheckSafe !== false,
        needsReview: Boolean(r.needsReview),
        safetyReason: r.safetyReason || ''
      };

      if (next.safetyStatus !== 'excluded') {
        onProgress?.(
          `Цэвэр хувилбар бэлдэж байна (${i + 1}/${panels.length})...`,
          Math.round(80 + ((i + 1) / panels.length) * 20)
        );
        try {
          const thumb = await safeProc.materializeSanitizedImage({
            imagePath: next.path,
            origW: next.width,
            origH: next.height,
            cropRect: next.cropRect,
            censorBoxes: next.censorBoxes,
            outDir: thumbDir,
            maxWidth: 480,
            quality: 3
          });
          next.sanitizedThumbPath = thumb.path;

          if (next.cropRect || (next.censorBoxes && next.censorBoxes.length > 0)) {
            const full = await safeProc.materializeSanitizedImage({
              imagePath: next.path,
              origW: next.width,
              origH: next.height,
              cropRect: next.cropRect,
              censorBoxes: next.censorBoxes,
              outDir: renderDir,
              maxWidth: 0,
              quality: 2
            });
            next.sanitizedRenderPath = full.path;
            next.sanitizedWidth = full.width;
            next.sanitizedHeight = full.height;
          } else {
            next.sanitizedRenderPath = next.path;
            next.sanitizedWidth = next.width;
            next.sanitizedHeight = next.height;
          }
        } catch {}
      }

      enriched.push(next);
    }

    return enriched;
  } finally {
    try { if (fs.existsSync(manifestPath)) fs.unlinkSync(manifestPath); } catch {}
    try { if (fs.existsSync(resultPath)) fs.unlinkSync(resultPath); } catch {}
  }
}

async function recheckSingleImage({ app, imagePath, strictness = 'balanced' }) {
  const runner = resolveAnalyzerCommand(app);
  return new Promise((resolve) => {
    execFile(
      runner.cmd,
      [...runner.prefixArgs, '--mode', 'recheck', '--image', imagePath, '--strictness', strictness],
      {
        windowsHide: true,
        timeout: 45000,
        env: runner.env
      },
      (err, stdout) => {
        if (err) {
          resolve({ safe: true, nsfwScore: 0, error: err.message });
          return;
        }
        try {
          const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch {
          resolve({ safe: true, nsfwScore: 0 });
        }
      }
    );
  });
}

async function materializePlan({ plan, cacheDir, onProgress }) {
  const renderDir = path.join(cacheDir, 'sanitized-render');
  const thumbDir = path.join(cacheDir, 'sanitized-thumbs');
  const out = [];

  for (let i = 0; i < plan.length; i++) {
    const row = plan[i];
    if (row.safetyStatus === 'excluded') continue;

    onProgress?.(`Гаралтын цэвэр зураг бэлдэж байна (${i + 1}/${plan.length})...`, Math.round(((i + 1) / plan.length) * 100));

    const needsMaterialize = Boolean(row.cropRect || (row.censorBoxes && row.censorBoxes.length > 0));
    if (!needsMaterialize) {
      out.push({
        ...row,
        sanitizedPath: row.imagePath
      });
      continue;
    }

    const mat = await safeProc.materializeSanitizedImage({
      imagePath: row.imagePath,
      origW: row.imageWidth,
      origH: row.imageHeight,
      cropRect: row.cropRect,
      censorBoxes: row.censorBoxes,
      outDir: renderDir,
      maxWidth: 0,
      quality: 2
    });

    await safeProc.materializeSanitizedImage({
      imagePath: row.imagePath,
      origW: row.imageWidth,
      origH: row.imageHeight,
      cropRect: row.cropRect,
      censorBoxes: row.censorBoxes,
      outDir: thumbDir,
      maxWidth: 480,
      quality: 3
    }).catch(() => {});

    out.push({
      ...row,
      sanitizedPath: mat.path,
      imageWidth: mat.width,
      imageHeight: mat.height
    });
  }

  return out;
}

module.exports = {
  checkEnvironment,
  setupEnvironment,
  analyzePanels,
  recheckSingleImage,
  materializePlan
};
