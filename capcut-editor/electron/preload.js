'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  saveProject: (data, path, saveAs) => ipcRenderer.invoke('project:save', data, path, saveAs),
  openProject: () => ipcRenderer.invoke('project:open'),
  openProjectPath: (path) => ipcRenderer.invoke('project:openPath', path),
  autosaveProject: (data, path) => ipcRenderer.invoke('project:autosave', data, path),
  restoreProject: () => ipcRenderer.invoke('project:restore'),

  // CapCut Project Library
  listProjects: () => ipcRenderer.invoke('projects:list'),
  openProjectById: (id) => ipcRenderer.invoke('projects:get', id),
  createProject: (name) => ipcRenderer.invoke('projects:create', name),
  autosaveProjectById: (id, payload, metaPatch) => ipcRenderer.invoke('projects:autosave', id, payload, metaPatch),
  duplicateProject: (id) => ipcRenderer.invoke('projects:duplicate', id),
  deleteProject: (id) => ipcRenderer.invoke('projects:delete', id),
  renameProjectById: (id, name) => ipcRenderer.invoke('projects:rename', id, name),
  showProjectInFolder: (id) => ipcRenderer.invoke('projects:showInFolder', id),
  getActiveProjectId: () => ipcRenderer.invoke('projects:getActiveId'),
  initialMedia: () => ipcRenderer.invoke('app:initialMedia'),
  openMedia: () => ipcRenderer.invoke('dialog:openMedia'),
  probe: (filePath) => ipcRenderer.invoke('media:probe', filePath),
  thumbnails: (filePath, duration, count) =>
    ipcRenderer.invoke('media:thumbnails', filePath, duration, count),
  waveform: (filePath) => ipcRenderer.invoke('media:waveform', filePath),
  clipThumbnails: (filePath, timestamps) =>
    ipcRenderer.invoke('media:clipThumbnails', { filePath, timestamps }),
  getCachedThumbnails: (filePath) =>
    ipcRenderer.invoke('media:getCachedThumbnails', filePath),
  sceneDetect: (filePath, threshold) =>
    ipcRenderer.invoke('media:sceneDetect', { filePath, threshold }),

  saveExportDialog: (defaultName) => ipcRenderer.invoke('dialog:saveExport', defaultName),
  runExport: (spec) => ipcRenderer.invoke('export:run', spec),
  detectEncoders: () => ipcRenderer.invoke('export:detectEncoders'),
  selectExportFolder: (defaultDir) => ipcRenderer.invoke('export:selectFolder', defaultDir),
  cancelExport: () => ipcRenderer.invoke('export:cancel'),
  openExportPath: (filePath) => ipcRenderer.invoke('export:openPath', filePath),
  getDefaultExportDir: () => ipcRenderer.invoke('export:getDefaultDir'),
  onExportProgress: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on('export:progress', handler);
    return () => ipcRenderer.removeListener('export:progress', handler);
  },
  showItemInFolder: (p) => ipcRenderer.invoke('shell:showItem', p),
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url),
  copyFile: (source, target) => ipcRenderer.invoke('file:copy', { source, target }),

  // --- settings (secrets are write-only: reads return booleans) ---
  pronunciationPreview: (voice,text,current) => ipcRenderer.invoke('pronunciation:preview',voice,text,current),
  pronunciationRules: (op,rule) => ipcRenderer.invoke('pronunciation:rules',op,rule),
  pronunciationAudio: (audio,voice) => ipcRenderer.invoke('pronunciation:audio',audio,voice),
  trainingStatus: () => ipcRenderer.invoke('training:status'),
  trainingVoices: () => ipcRenderer.invoke('training:voices'),
  trainingPick: () => ipcRenderer.invoke('training:pick'),
  trainingStart: (name, retry) => ipcRenderer.invoke('training:start', name, retry),
  trainingStop: () => ipcRenderer.invoke('training:stop'),
  trainingFolder: () => ipcRenderer.invoke('training:folder'),
  checkVast: () => ipcRenderer.invoke("vast:check"),
  readSettings: () => ipcRenderer.invoke('settings:read'),
  updateSettings: (patch) => ipcRenderer.invoke('settings:update', patch),

  prepareVoiceEdit: spec => ipcRenderer.invoke('voice-edit:prepare',spec),
  renderVoiceEdit: spec => ipcRenderer.invoke('voice-edit:render',spec),
  syncTimelineVoice: spec => ipcRenderer.invoke('voice-edit:sync',spec),
  openSrtFile: () => ipcRenderer.invoke('dialog:openSrt'),
  openTxtFile: () => ipcRenderer.invoke('dialog:openTxt'),
  openAudioFileDialog: () => ipcRenderer.invoke('dialog:openAudioFile'),
  openMultipleAudioFiles: () => ipcRenderer.invoke('dialog:openMultipleAudioFiles'),
  saveAudioFileDialog: (defaultName) => ipcRenderer.invoke('dialog:saveAudioFile', defaultName),
  mergeAudioFiles: (spec) => ipcRenderer.invoke('audio:mergeFiles', spec),
  alignAudioScript: (spec) => ipcRenderer.invoke('audio:alignScript', spec),
  renderTimelineSpeech: (spec) => ipcRenderer.invoke('audio:renderTimelineSpeech', spec),
  cancelCaptionAlignment: () => ipcRenderer.invoke('audio:cancelAlign'),
  aiFixMongolianCaptions: (lines) => ipcRenderer.invoke('captions:aiFixSpelling', lines),
  onVoiceAlignProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('voice-align:progress', h);
    return () => ipcRenderer.removeListener('voice-align:progress', h);
  },
  syncTimelineSrt: spec => ipcRenderer.invoke('srt:sync', spec),
  sliceSrtPreview: spec => ipcRenderer.invoke('srt:slicePreview', spec),
  saveTextFileDialog: spec => ipcRenderer.invoke('dialog:saveTextFile', spec),
  autoCutBySrt: (spec) => ipcRenderer.invoke('recap:autoCutBySrt', spec),
  onRecapCutProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('recap-cut:progress', h);
    return () => ipcRenderer.removeListener('recap-cut:progress', h);
  },
  buildScriptRecap: spec => ipcRenderer.invoke('script:buildRecap', spec),
  scanVoiceRecovery: () => ipcRenderer.invoke('script:scanRecovery'),
  pickAudioFolder: () => ipcRenderer.invoke('script:pickAudioFolder'),
  mergeAudioFolder: token => ipcRenderer.invoke('script:mergeAudioFolder', token),
  mergeVoiceRecovery: spec => ipcRenderer.invoke('script:mergeRecovery', spec),
  onScriptStudioProgress: cb => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('script:progress', h);
    return () => ipcRenderer.removeListener('script:progress', h);
  },

  // ElevenLabs Key Pool management
  getElevenKeyPool: () => ipcRenderer.invoke('eleven:getPool'),
  addElevenKey: (key, label) => ipcRenderer.invoke('eleven:addKey', { key, label }),
  removeElevenKey: (keyId) => ipcRenderer.invoke('eleven:removeKey', keyId),
  toggleElevenKey: (keyId, enabled) => ipcRenderer.invoke('eleven:toggleKey', { keyId, enabled }),
  refreshElevenQuotas: () => ipcRenderer.invoke('eleven:refreshQuotas'),
  cancelVoiceEdit: () => ipcRenderer.invoke('voice-edit:cancel'),
  onVoiceEditProgress: cb => {
    const h=(_e,p)=>cb(p);ipcRenderer.on('voice-edit:progress',h);
    return ()=>ipcRenderer.removeListener('voice-edit:progress',h);
  },
  recapStatus: () => ipcRenderer.invoke('recap:status'),
  setupRecapDownloader: () => ipcRenderer.invoke('recap:setup'),
  runFastRecap: (spec) => ipcRenderer.invoke('recap:run', spec),
  startDubPipeline: (spec) => ipcRenderer.invoke('recap:startDubPipeline', spec),
  cancelFastRecap: () => ipcRenderer.invoke('recap:cancel'),
  onRecapProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('recap:progress', h);
    return () => ipcRenderer.removeListener('recap:progress', h);
  },

  // --- auto-dub pipeline ---
  whisperStatus: () => ipcRenderer.invoke('whisper:status'),
  getGroqKeys: () => ipcRenderer.invoke('whisper:getGroqKeys'),
  saveGroqKeys: (text) => ipcRenderer.invoke('whisper:saveGroqKeys', text),
  downloadWhisperModel: (model) => ipcRenderer.invoke('whisper:download', model),
  onWhisperProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('whisper:progress', h);
    return () => ipcRenderer.removeListener('whisper:progress', h);
  },

  transcribe: (spec) => ipcRenderer.invoke('dub:transcribe', spec),
  openSubtitles: () => ipcRenderer.invoke('dub:openSubtitles'),
  autosaveDub: (payload) => ipcRenderer.invoke('dub:autosave', payload),
  restoreDub: () => ipcRenderer.invoke('dub:restore'),
  saveDubAs: (payload) => ipcRenderer.invoke('dub:saveAs', payload),
  openDubFrom: () => ipcRenderer.invoke('dub:openFrom'),
  exportDubSrt: (segments) => ipcRenderer.invoke('dub:exportSrt', segments),

  translateProviders: () => ipcRenderer.invoke('translate:providers'),
  translateModels: (providerId) => ipcRenderer.invoke('translate:models', providerId),
  translateSegments: (spec) => ipcRenderer.invoke('dub:translate', spec),
  synthesizeDub: (spec) => ipcRenderer.invoke('dub:synthesize', spec),
  onDubProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('dub:progress', h);
    return () => ipcRenderer.removeListener('dub:progress', h);
  },

  voiceProviders: () => ipcRenderer.invoke('tts:providers'),
  listVoices: (providerId) => ipcRenderer.invoke('tts:voices', providerId),
  listTtsModels: (providerId) => ipcRenderer.invoke('tts:models', providerId),
  voiceQuota: (providerId) => ipcRenderer.invoke('tts:quota', providerId),

  extractFreezeFrame: (spec) => ipcRenderer.invoke('freeze-frame:extract', spec),

  minimize: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  close: () => ipcRenderer.invoke('window:close'),

  // Fonts
  getAvailableFonts: () => ipcRenderer.invoke('fonts:getAvailable'),
  importCustomFonts: () => ipcRenderer.invoke('fonts:importCustom'),

  // Image Recap Studio (Voice + Subtitle + Image Panel Sync)
  openImagesOrFolder: (mode) => ipcRenderer.invoke('dialog:openImagesOrFolder', mode),
  prepareImagePanels: (paths, options) => ipcRenderer.invoke('image-recap:preparePanels', paths, options),
  alignImageRecap: (spec) => ipcRenderer.invoke('image-recap:align', spec),
  onImageRecapProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('image-recap:progress', h);
    return () => ipcRenderer.removeListener('image-recap:progress', h);
  },

  // Independent Safe +18 Webtoon Recap Module
  safeRecap: {
    checkEnv: () => ipcRenderer.invoke('safe-recap:checkEnv'),
    setupEnv: () => ipcRenderer.invoke('safe-recap:setupEnv'),
    pickScriptFile: () => ipcRenderer.invoke('safe-recap:pickScriptFile'),
    openSrtAndParse: () => ipcRenderer.invoke('safe-recap:openSrtAndParse'),
    pickAudioFile: () => ipcRenderer.invoke('safe-recap:pickAudioFile'),
    preparePanels: (spec) => ipcRenderer.invoke('safe-recap:preparePanels', spec),
    analyzePanels: (spec) => ipcRenderer.invoke('safe-recap:analyzePanels', spec),
    previewEdit: (spec) => ipcRenderer.invoke('safe-recap:previewEdit', spec),
    splitScriptToBeats: (spec) => ipcRenderer.invoke('safe-recap:splitScriptToBeats', spec),
    getWhisperStatus: () => ipcRenderer.invoke('safe-recap:getWhisperStatus'),
    generateVoiceFromScript: (spec) => ipcRenderer.invoke('safe-recap:generateVoiceFromScript', spec),
    fixSubtitlesWithScript: (spec) => ipcRenderer.invoke('safe-recap:fixSubtitlesWithScript', spec),
    align: (spec) => ipcRenderer.invoke('safe-recap:align', spec),
    materializePlan: (spec) => ipcRenderer.invoke('safe-recap:materializePlan', spec),
    saveSession: (session) => ipcRenderer.invoke('safe-recap:saveSession', session),
    loadSession: (sessionId) => ipcRenderer.invoke('safe-recap:loadSession', sessionId),
    listSessions: () => ipcRenderer.invoke('safe-recap:listSessions'),
    deleteSession: (sessionId) => ipcRenderer.invoke('safe-recap:deleteSession', sessionId),
    onProgress: (cb) => {
      const h = (_e, p) => cb(p);
      ipcRenderer.on('safe-recap:progress', h);
      return () => ipcRenderer.removeListener('safe-recap:progress', h);
    }
  },

  // 1-Click Full End-to-End Automation Pipeline
  openVideoFile: () => ipcRenderer.invoke('dialog:openVideo'),
  preflightAutoPipeline: (spec) => ipcRenderer.invoke('auto-pipeline:preflight', spec),
  runAutoPipeline: (spec) => ipcRenderer.invoke('auto-pipeline:run', spec),
  resumeAutoPipeline: (jobId, specOverrides) => ipcRenderer.invoke('auto-pipeline:resume', { jobId, specOverrides }),
  cancelAutoPipeline: () => ipcRenderer.invoke('auto-pipeline:cancel'),
  listAutoPipelineJobs: () => ipcRenderer.invoke('auto-pipeline:jobs'),
  onAutoPipelineProgress: (cb) => {
    const h = (_e, p) => cb(p);
    ipcRenderer.on('auto-pipeline:progress', h);
    return () => ipcRenderer.removeListener('auto-pipeline:progress', h);
  },

  // Absolute path -> URL the renderer can put in <video>/<img>.
  // `media` is registered as a *standard* scheme, and Chromium rejects standard
  // URLs with an empty authority, so a dummy host is required. Each segment is
  // encoded so "C:" is never parsed as host:port.
  toMediaUrl: (filePath) =>
    'media://local/' +
    filePath.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/')
});
