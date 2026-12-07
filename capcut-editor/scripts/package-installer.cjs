'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const releaseDir = path.join(root, 'release');
const installerSrc = path.join(__dirname, 'installer', 'CutlineInstaller.cs');
const manifestSrc = path.join(__dirname, 'installer', 'app.manifest');

function findCscExe() {
  const candidates = [
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  throw new Error('.NET Framework 4 csc.exe олдсонгүй.');
}

function readElectronVersion() {
  const elPkg = path.join(root, 'node_modules', 'electron', 'package.json');
  if (fs.existsSync(elPkg)) {
    const parsed = JSON.parse(fs.readFileSync(elPkg, 'utf8'));
    if (parsed && parsed.version) return String(parsed.version).trim();
  }
  return '34.5.8';
}

function createZip(sourceDir, outZipPath) {
  if (fs.existsSync(outZipPath)) fs.unlinkSync(outZipPath);
  const ps = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    `[System.IO.Compression.ZipFile]::CreateFromDirectory('${sourceDir.replace(/'/g, "''")}', '${outZipPath.replace(/'/g, "''")}', [System.IO.Compression.CompressionLevel]::Optimal, $false)`
  ].join('; ');
  execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { stdio: 'inherit' });
}

function findAsset(name) {
  const candidates = [
    path.join(root, 'electron', name),
    path.join(root, name),
    path.join(root, '..', name)
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return '';
}

(async () => {
  const appVersion = '0.2.0';
  const electronVersion = readElectronVersion();
  const cscExe = findCscExe();
  const distDir = path.join(root, 'dist');

  if (!fs.existsSync(path.join(distDir, 'index.html'))) {
    throw new Error('dist/index.html олдсонгүй. Эхлээд "npm run build" ажиллуулна уу.');
  }

  fs.mkdirSync(releaseDir, { recursive: true });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cutline-web-installer-'));
  const stageDir = path.join(workDir, 'payload');
  const appDir = path.join(stageDir, 'resources', 'app');
  const appElectronDir = path.join(appDir, 'electron');

  try {
    fs.mkdirSync(appElectronDir, { recursive: true });

    console.log(`[installer] Bundling Electron main process (app v${appVersion}, Electron v${electronVersion})...`);
    await esbuild.build({
      entryPoints: [path.join(root, 'electron', 'main.js')],
      outfile: path.join(appElectronDir, 'main.js'),
      bundle: true,
      platform: 'node',
      target: 'node20',
      external: ['electron'],
      minify: true,
      logLevel: 'warning'
    });

    fs.copyFileSync(path.join(root, 'electron', 'preload.js'), path.join(appElectronDir, 'preload.js'));

    const safePySrc = path.join(root, 'electron', 'safe-recap', 'safe_analyzer.py');
    if (fs.existsSync(safePySrc)) {
      fs.copyFileSync(safePySrc, path.join(appElectronDir, 'safe_analyzer.py'));
    }

    // Copy clean Vite dist output
    fs.cpSync(distDir, path.join(appDir, 'dist'), { recursive: true });

    // Copy root icon.ico for Desktop/Start Menu shortcuts (dist/ already holds icon.ico & logo.png for Electron)
    const iconSrc = findAsset('icon.ico');
    if (iconSrc) {
      fs.copyFileSync(iconSrc, path.join(stageDir, 'icon.ico'));
    }

    // Include encrypted bundled-keys.dat if present (NEVER include plaintext key files)
    const keysCandidates = [
      path.join(releaseDir, 'Cutline', 'resources', 'bundled-keys.dat'),
      path.join(root, 'bundled-keys.dat')
    ];
    const keysSrc = keysCandidates.find((p) => fs.existsSync(p));
    if (keysSrc) {
      fs.copyFileSync(keysSrc, path.join(stageDir, 'resources', 'bundled-keys.dat'));
      console.log('[installer] Included encrypted bundled-keys.dat');
    } else {
      console.warn('[installer] bundled-keys.dat not found (recipient will enter their own API keys)');
    }

    // App package.json
    fs.writeFileSync(
      path.join(appDir, 'package.json'),
      JSON.stringify(
        {
          name: 'capcut-editor',
          productName: 'Cutline',
          version: appVersion,
          main: 'electron/main.js'
        },
        null,
        2
      ),
      'utf8'
    );

    // Pack app-payload.zip
    const payloadZip = path.join(workDir, 'app-payload.zip');
    createZip(stageDir, payloadZip);
    const payloadMb = (fs.statSync(payloadZip).size / (1024 * 1024)).toFixed(2);
    console.log(`[installer] Packed app-payload.zip (${payloadMb} MB)`);

    // Prepare stamped C# source
    const rawCs = fs.readFileSync(installerSrc, 'utf8');
    const stampedCs = rawCs
      .replace(/__APP_VERSION__/g, appVersion)
      .replace(/__ELECTRON_VERSION__/g, electronVersion);
    const tempCsPath = path.join(workDir, 'CutlineInstaller.cs');
    fs.writeFileSync(tempCsPath, stampedCs, 'utf8');

    const outExe = path.join(releaseDir, 'Cutline-Setup.exe');
    const cscArgs = [
      '/nologo',
      '/target:winexe',
      '/platform:x64',
      '/optimize+',
      '/utf8output',
      `/out:${outExe}`,
      `/resource:${payloadZip},app-payload.zip`,
      '/r:System.Windows.Forms.dll',
      '/r:System.Drawing.dll',
      '/r:System.IO.Compression.dll',
      '/r:System.IO.Compression.FileSystem.dll',
      '/r:System.Core.dll',
      '/r:Microsoft.CSharp.dll',
      '/r:System.Web.Extensions.dll'
    ];
    if (iconSrc) cscArgs.push(`/win32icon:${iconSrc}`);
    if (fs.existsSync(manifestSrc)) cscArgs.push(`/win32manifest:${manifestSrc}`);
    cscArgs.push(tempCsPath);

    console.log('[installer] Compiling Cutline-Setup.exe...');
    execFileSync(cscExe, cscArgs, { stdio: 'inherit' });

    // Create a clean shareable zip with instructions
    const shareDir = path.join(workDir, 'share');
    fs.mkdirSync(shareDir, { recursive: true });
    fs.copyFileSync(outExe, path.join(shareDir, 'Cutline-Setup.exe'));
    const readmeText = [
      '========================================',
      '   CUTLINE — ХЯЛБАР СУУЛГАГЧ',
      '========================================',
      '',
      '1. "Cutline-Setup.exe" дээр давхар дарж нээнэ үү.',
      '   * Windows SmartScreen анхааруулга гарвал:',
      '     "More info" -> "Run anyway" дарна уу.',
      '',
      '2. Нээгдсэн цонхон дээр "Суулгах" товч дарна уу.',
      '   - Програм таны компьютер дээр Electron, FFmpeg, yt-dlp болон',
      '     Safe +18 AI шүүгчийг интернэтээс автоматаар татаж суулгана.',
      '   - Нэмэлтээр Python эсвэл өөр ямар нэг зүйл суулгах шаардлагагүй.',
      '   - Хэрэв Safe +18 AI шүүгч одоохондоо хэрэггүй бол чагтыг нь',
      '     авч хурдан суулгаад, дараа нь програм дотроосоо суулгаж болно.',
      '',
      '3. Суулгалт дуусахад Desktop дээр "Cutline" товчлол үүсэж,',
      '   програм автоматаар нээгдэнэ.',
      '',
      '4. Дараа нь шинэ хувилбар гарвал дахин Cutline-Setup.exe нээж',
      '   "Шинэчлэх" дарахад 2 секундэд шинэчлэгдэнэ (том файлуудыг',
      '   дахиж татахгүй).',
      ''
    ].join('\r\n');
    fs.writeFileSync(path.join(shareDir, 'СУУЛГАХ_ЗААВАР.txt'), readmeText, 'utf8');
    fs.writeFileSync(path.join(releaseDir, 'СУУЛГАХ_ЗААВАР.txt'), readmeText, 'utf8');

    const outZip = path.join(releaseDir, 'Cutline-Setup.zip');
    createZip(shareDir, outZip);

    const exeMb = (fs.statSync(outExe).size / (1024 * 1024)).toFixed(2);
    const zipMb = (fs.statSync(outZip).size / (1024 * 1024)).toFixed(2);
    console.log('');
    console.log(`[installer] DONE!`);
    console.log(`  EXE: ${outExe} (${exeMb} MB)`);
    console.log(`  ZIP: ${outZip} (${zipMb} MB)`);
  } finally {
    try { fs.rmSync(workDir, { recursive: true, force: true }); } catch {}
  }
})().catch((err) => {
  console.error('[installer] FAILED:', err && err.message ? err.message : err);
  process.exitCode = 1;
});
