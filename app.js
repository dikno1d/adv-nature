(() => {
  'use strict';

  const STORAGE = Object.freeze({
    keys: 'canopySentinel.apiKeys.v1',
    settings: 'canopySentinel.settings.v1',
    logs: 'canopySentinel.logs.v1',
    pendingClear: 'canopySentinel.pendingClear.v1',
    models: 'canopySentinel.models.v1'
  });

  const DAY_MS = 24 * 60 * 60 * 1000;
  const RETENTION_MS = 7 * DAY_MS;
  const MAX_LOGS = 100;
  const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
  const REQUEST_TIMEOUT_MS = 60000;
  const MOTION_INTERVAL_MS = 700;
  const CAPTURE_WIDTH = 960;
  const CAPTURE_HEIGHT = 540;
  const MOTION_WIDTH = 160;
  const MOTION_HEIGHT = 90;
  const GRID_COLS = 20;
  const GRID_ROWS = 12;
  const THUMB_WIDTH = 384;
  const THUMB_HEIGHT = 216;
  const SYNC_TIMEOUT_MS = 12000;
  const SYNC_RETRY_MS = 15000;
  const API_BASE = (() => {
    const meta = document.querySelector('meta[name="canopy-api-base"]');
    const configured = meta && meta.content ? meta.content.trim().replace(/\/+$/, '') : '';
    if (configured) return configured;
    if (window.location.protocol === 'http:' || window.location.protocol === 'https:') return '/api';
    return '';
  })();

  const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
  const GEMINI_MODEL = 'gemini-3.8-flash';
  const NVIDIA_API_BASE = 'https://integrate.api.nvidia.com/v1';
  const NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  const NVIDIA_CHAT_ENDPOINT = `${NVIDIA_API_BASE}/chat/completions`;
  const NVIDIA_MODELS_ENDPOINT = `${NVIDIA_API_BASE}/models`;
  const MODEL_LIST_TIMEOUT_MS = 20000;

  const BUILTIN_MODELS = Object.freeze({
    gemini: Object.freeze([
      Object.freeze({ id: GEMINI_MODEL, label: 'Gemini 3.8 Flash' }),
      Object.freeze({ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' }),
      Object.freeze({ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' }),
      Object.freeze({ id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash Lite' }),
      Object.freeze({ id: 'gemini-2.0-flash', label: 'Gemini 2.0 Flash' })
    ]),
    nvidia: Object.freeze([
      Object.freeze({ id: NVIDIA_MODEL, label: 'Nemotron 3.5 Super VL' }),
      Object.freeze({ id: 'meta/llama-3.2-11b-vision-instruct', label: 'Llama 3.2 11B Vision' }),
      Object.freeze({ id: 'meta/llama-3.2-90b-vision-instruct', label: 'Llama 3.2 90B Vision' }),
      Object.freeze({ id: 'microsoft/phi-3.5-vision-instruct', label: 'Phi 3.5 Vision' }),
      Object.freeze({ id: 'nvidia/llama-3.1-nemotron-nano-vl-8b-v1', label: 'Nemotron Nano VL 8B' })
    ])
  });

  const PROVIDERS = Object.freeze({
    gemini: {
      label: 'Gemini',
      missingLabel: 'Gemini API key',
      pill: 'is-gemini',
      shortLabel: 'Gemini'
    },
    nvidia: {
      label: 'NVIDIA NIM',
      missingLabel: 'NVIDIA API key',
      pill: 'is-nvidia',
      shortLabel: 'NVIDIA'
    }
  });

  const RANGERS = Object.freeze([
    { code: 'A', name: 'Ranger Alpha', sector: 'North Ridge' },
    { code: 'B', name: 'Ranger Bravo', sector: 'River Basin' },
    { code: 'C', name: 'Ranger Charlie', sector: 'East Meadow' },
    { code: 'D', name: 'Ranger Delta', sector: 'High Canopy' }
  ]);

  const ENGINES = Object.freeze({
    gemini: {
      label: 'Gemini 3.8 Flash',
      shortLabel: 'Gemini 3.8',
      hint: 'Google AI Studio free tier',
      pill: 'is-gemini'
    },
    nvidia: {
      label: 'Nemotron 3.5 Super VL',
      shortLabel: 'Nemotron 3.5',
      hint: 'NVIDIA NIM free tier',
      pill: 'is-nvidia'
    },
    dual: {
      label: 'Dual-Verify',
      shortLabel: 'Dual-Verify',
      hint: 'Legacy dual-engine label',
      pill: 'is-dual'
    }
  });

  const SYSTEM_PROMPT = 'You are Canopy Sentinel, a conservation surveillance vision analyst. Inspect the field frame carefully for wildlife, people, fire, and smoke. Return only strict JSON with the exact requested keys. Never add markdown, commentary, or extra keys.';

  const IMAGE_PROMPT = `Analyze this field camera frame for wildlife and wildfire threats. Return ONLY one JSON object with no markdown or commentary. Use this exact schema:
{"animal_detected":false,"species":"","count":0,"behavior":"","movement_direction":"","fire_or_smoke_detected":false,"fire_severity":"NONE","threat_level":"NORMAL","ranger_summary":""}
Rules:
- animal_detected: true only if at least one wild or domestic animal is visibly present. Ignore insects unless they are the clear subject.
- species: common species name or best taxonomic group. If animal_detected is false, use "No animal detected".
- count: number of visible animals; 0 when animal_detected is false.
- behavior: short activity such as grazing, walking, resting, fleeing, hunting, or none observed.
- movement_direction: "Left to right", "Right to left", "Toward camera", "Away from camera", "Stationary", "Erratic", or "Unknown".
- fire_or_smoke_detected: true for visible flames, glowing embers, smoke plumes, or haze consistent with fire.
- fire_severity: "NONE" when no fire or smoke; "LOW" for distant smoke or a small contained fire; "CRITICAL" for active wildfire, dense smoke, large flames, or a spreading burn.
- threat_level: "NORMAL" for ordinary wildlife or an empty frame; "CAUTION" for uncertain identification, unusual smoke, distressed wildlife, or a human intruding on habitat; "EMERGENCY" for any fire or smoke, immediate danger to life, or a critical habitat threat.
- ranger_summary: one concise, actionable field note of 40 words or fewer mentioning what is visible, where it is in frame, and the priority for rangers.
Be factual and calibrated. Do not invent animals or fire. Return JSON only.`;

  const INITIAL_JSON = JSON.stringify({
    status: 'Awaiting analysis',
    engine: null,
    animal_detected: null
  }, null, 2);

  const $ = (id) => document.getElementById(id);

  const dom = {
    viewTabs: Array.from(document.querySelectorAll('.view-tab')),
    viewSwitch: document.querySelector('.view-switch'),
    cameraView: $('cameraView'),
    portalView: $('portalView'),
    clockDate: $('clockDate'),
    clockTime: $('clockTime'),
    alertBellBtn: $('alertBellBtn'),
    alertBadge: $('alertBadge'),
    settingsBtn: $('settingsBtn'),
    keyReadyDot: $('keyReadyDot'),
    emergencyBanner: $('emergencyBanner'),
    emergencySeverity: $('emergencySeverity'),
    emergencyTitle: $('emergencyTitle'),
    emergencyMeta: $('emergencyMeta'),
    emergencySummary: $('emergencySummary'),
    reviewIncidentBtn: $('reviewIncidentBtn'),
    acknowledgeAlertBtn: $('acknowledgeAlertBtn'),
    headingWatchState: $('headingWatchState'),
    headingNodeState: $('headingNodeState'),
    sourceStatusBadge: $('sourceStatusBadge'),
    sourceStatusText: $('sourceStatusText'),
    watchModeBadge: $('watchModeBadge'),
    feedStage: $('feedStage'),
    videoFeed: $('videoFeed'),
    imageFeed: $('imageFeed'),
    overlayCanvas: $('overlayCanvas'),
    stageMode: $('stageMode'),
    stageModeText: $('stageModeText'),
    stageAutoChip: $('stageAutoChip'),
    stageMotion: $('stageMotion'),
    stageResolution: $('stageResolution'),
    cameraBtn: $('cameraBtn'),
    cameraBtnIcon: $('cameraBtnIcon'),
    cameraBtnText: $('cameraBtnText'),
    uploadBtn: $('uploadBtn'),
    imageInput: $('imageInput'),
    analyzeBtn: $('analyzeBtn'),
    analyzeBtnText: $('analyzeBtnText'),
    analyzeSpinner: $('analyzeSpinner'),
    scanNote: $('scanNote'),
    autoToggle: $('autoToggle'),
    autoStatus: $('autoStatus'),
    sensitivityRange: $('sensitivityRange'),
    sensitivityValue: $('sensitivityValue'),
    motionThresholdLabel: $('motionThresholdLabel'),
    engineSelect: $('engineSelect'),
    engineHint: $('engineHint'),
    refreshModelsBtn: $('refreshModelsBtn'),
    openKeysInline: $('openKeysInline'),
    keyChipGemini: $('keyChipGemini'),
    keyChipNvidia: $('keyChipNvidia'),
    telemetryPanel: $('telemetryPanel'),
    telemetryEngine: $('telemetryEngine'),
    telemetryTime: $('telemetryTime'),
    speciesValue: $('speciesValue'),
    subjectMetaValue: $('subjectMetaValue'),
    countValue: $('countValue'),
    behaviorValue: $('behaviorValue'),
    movementValue: $('movementValue'),
    motionCaptureValue: $('motionCaptureValue'),
    fireStatusCard: $('fireStatusCard'),
    fireSeverityValue: $('fireSeverityValue'),
    fireStatusValue: $('fireStatusValue'),
    threatStatusCard: $('threatStatusCard'),
    threatStatusValue: $('threatStatusValue'),
    summaryValue: $('summaryValue'),
    jsonOutput: $('jsonOutput'),
    copyJsonBtn: $('copyJsonBtn'),
    exportBtn: $('exportBtn'),
    clearLogsBtn: $('clearLogsBtn'),
    kpiScans: $('kpiScans'),
    kpiScansNote: $('kpiScansNote'),
    kpiWildlife: $('kpiWildlife'),
    kpiWildlifeNote: $('kpiWildlifeNote'),
    kpiWildlifeTrend: $('kpiWildlifeTrend'),
    kpiFire: $('kpiFire'),
    kpiFireNote: $('kpiFireNote'),
    kpiFireDot: $('kpiFireDot'),
    kpiFireCard: $('kpiFireCard'),
    kpiRangers: $('kpiRangers'),
    kpiRangersNote: $('kpiRangersNote'),
    kpiRangerCard: $('kpiRangers').closest('.kpi-card'),
    unreadSummary: $('unreadSummary'),
    logCountLabel: $('logCountLabel'),
    logSyncBadge: $('logSyncBadge'),
    logSyncText: $('logSyncText'),
    logPanel: $('logPanel'),
    eventLogTable: $('eventLogTable'),
    logTableBody: $('logTableBody'),
    logEmptyState: $('logEmptyState'),
    emptyGoCameraBtn: $('emptyGoCameraBtn'),
    filterButtons: Array.from(document.querySelectorAll('.filter-chip')),
    filterAllCount: $('filterAllCount'),
    filterFireCount: $('filterFireCount'),
    filterWildlifeCount: $('filterWildlifeCount'),
    footerLogCount: $('footerLogCount'),
    footerSyncText: $('footerSyncText'),
    apiModal: $('apiModal'),
    apiModalBackdrop: document.querySelector('[data-close-modal]'),
    apiModalClose: $('apiModalClose'),
    apiForm: $('apiForm'),
    geminiKeyInput: $('geminiKeyInput'),
    nvidiaKeyInput: $('nvidiaKeyInput'),
    proxyUrlInput: $('proxyUrlInput'),
    modalGeminiStatus: $('modalGeminiStatus'),
    modalNvidiaStatus: $('modalNvidiaStatus'),
    clearKeysBtn: $('clearKeysBtn'),
    cancelKeysBtn: $('cancelKeysBtn'),
    toastRegion: $('toastRegion'),
    srAnnouncer: $('srAnnouncer')
  };

  const state = {
    view: 'camera',
    settings: loadSettings(),
    keys: loadKeys(),
    logs: loadLogs(),
    modelCatalog: loadModelCatalog(),
    filter: 'all',
    sourceType: null,
    sourceReady: false,
    cameraStream: null,
    cameraBusy: false,
    cameraRequestId: 0,
    uploadToken: 0,
    imageUrl: null,
    previousMotionFrame: null,
    motionScore: 0,
    motionZones: [],
    autoTriggerLatched: false,
    isAnalyzing: false,
    modalOpen: false,
    lastFocusedBeforeModal: null,
    audioContext: null,
    alertNodes: [],
    storageQuotaWarned: false,
    storageUnavailableWarned: false,
    lastKpiRefresh: 0,
    hasTelemetry: false,
    syncStatus: 'local',
    syncError: '',
    lastSyncAt: 0
  };

  const captureCanvas = document.createElement('canvas');
  captureCanvas.width = CAPTURE_WIDTH;
  captureCanvas.height = CAPTURE_HEIGHT;
  const captureCtx = captureCanvas.getContext('2d', { alpha: false });

  const thumbnailCanvas = document.createElement('canvas');
  thumbnailCanvas.width = THUMB_WIDTH;
  thumbnailCanvas.height = THUMB_HEIGHT;
  const thumbnailCtx = thumbnailCanvas.getContext('2d', { alpha: false });

  const motionCanvas = document.createElement('canvas');
  motionCanvas.width = MOTION_WIDTH;
  motionCanvas.height = MOTION_HEIGHT;
  const motionCtx = motionCanvas.getContext('2d', { willReadFrequently: true });

  const overlayCtx = dom.overlayCanvas.getContext('2d');

  function clampNumber(value, min, max, fallback) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  function clampInt(value, min, max, fallback) {
    return Math.round(clampNumber(value, min, max, fallback));
  }

  function pad(value, length = 2) {
    return String(value).padStart(length, '0');
  }

  function readStorage(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function readStoredJson(key) {
    const raw = readStorage(key);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (error) {
      return null;
    }
  }

  function isQuotaError(error) {
    if (!error) return false;
    return error.name === 'QuotaExceededError'
      || error.name === 'NS_ERROR_DOM_QUOTA_REACHED'
      || error.code === 22
      || error.code === 1014;
  }

  function writeStorageDetailed(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return { ok: true, quota: false };
    } catch (error) {
      return { ok: false, quota: isQuotaError(error) };
    }
  }

  function writeStorage(key, value) {
    return writeStorageDetailed(key, value).ok;
  }

  function createId(prefix, timestamp = Date.now()) {
    return `${prefix}_${timestamp}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function cleanText(value, fallback = '', maxLength = 200) {
    let text = value;
    if (Array.isArray(text)) {
      text = text.map((item) => (typeof item === 'string' || typeof item === 'number' ? String(item) : '')).join(' ');
    }
    if (text === null || text === undefined || typeof text === 'object') text = fallback;
    const cleaned = String(text).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return fallback;
    return cleaned.slice(0, maxLength).trim();
  }

  function toBool(value) {
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number') return value !== 0;
    if (typeof value === 'string') {
      return ['true', 'yes', 'y', '1', 'detected', 'present'].includes(value.trim().toLowerCase());
    }
    return false;
  }

  function normalizeFireSeverity(value) {
    const normalized = cleanText(value, '', 30).toUpperCase();
    if (['CRITICAL', 'HIGH', 'SEVERE', 'EXTREME'].includes(normalized)) return 'CRITICAL';
    if (['LOW', 'MINOR', 'MODERATE', 'MEDIUM', 'SMOKE', 'FIRE'].includes(normalized)) return 'LOW';
    if (normalized.includes('CRITICAL') || normalized.includes('SEVERE')) return 'CRITICAL';
    if (normalized.includes('LOW') || normalized.includes('SMOKE') || normalized.includes('FIRE')) return 'LOW';
    return 'NONE';
  }

  function normalizeThreatLevel(value) {
    const normalized = cleanText(value, '', 30).toUpperCase();
    if (['EMERGENCY', 'CRITICAL', 'SEVERE', 'HIGH', 'EXTREME'].includes(normalized)) return 'EMERGENCY';
    if (['CAUTION', 'ELEVATED', 'WATCH', 'MEDIUM', 'MODERATE', 'LOW'].includes(normalized)) return 'CAUTION';
    if (normalized.includes('EMERGENCY') || normalized.includes('CRITICAL')) return 'EMERGENCY';
    if (normalized.includes('CAUTION') || normalized.includes('ELEVATED')) return 'CAUTION';
    return 'NORMAL';
  }

  function buildDefaultSummary(analysis) {
    if (analysis.fire_or_smoke_detected) {
      const subject = analysis.animal_detected ? ` near ${analysis.count} ${analysis.species.toLowerCase()}` : '';
      return `Fire or smoke signature detected${subject}. Fire severity ${analysis.fire_severity}; threat level ${analysis.threat_level}. Immediate ranger verification is required.`;
    }
    if (analysis.animal_detected) {
      return `${analysis.count} ${analysis.species} observed; ${analysis.behavior.toLowerCase()}. Movement: ${analysis.movement_direction}. Threat level ${analysis.threat_level}.`;
    }
    if (analysis.threat_level === 'EMERGENCY') return 'Critical threat reported without a confirmed wildlife or fire signature. Immediate ranger verification is required.';
    if (analysis.threat_level === 'CAUTION') return 'An unclassified field anomaly requires visual verification. No wildlife, fire, or smoke signature was confirmed.';
    return 'No wildlife, fire, or smoke signatures detected in the captured frame.';
  }

  function normalizeAnalysis(raw) {
    let source = raw;
    if (typeof source === 'string') {
      try {
        source = parseModelJson(source);
      } catch (error) {
        source = {};
      }
    }
    if (!source || typeof source !== 'object' || Array.isArray(source)) source = {};

    const rawFire = toBool(source.fire_or_smoke_detected);
    const rawSeverity = normalizeFireSeverity(source.fire_severity);
    const fire = rawFire || rawSeverity !== 'NONE';
    const fireSeverity = fire ? (rawSeverity === 'NONE' ? 'LOW' : rawSeverity) : 'NONE';

    let threatLevel = normalizeThreatLevel(source.threat_level);
    if (fire && threatLevel === 'NORMAL') threatLevel = fireSeverity === 'CRITICAL' ? 'EMERGENCY' : 'CAUTION';
    if (fireSeverity === 'CRITICAL') threatLevel = 'EMERGENCY';

    const animal = toBool(source.animal_detected);
    let count = clampInt(source.count, 0, 999, 0);
    if (animal && count === 0) count = 1;
    if (!animal) count = 0;

    let species = cleanText(source.species, '', 80);
    if (animal && (!species || /^(no animal|none|n\/a|unknown|unidentified)$/i.test(species))) species = 'Unidentified wildlife';
    if (!animal) species = 'No animal detected';

    const behavior = cleanText(source.behavior, animal ? 'Activity not specified' : 'No animal activity', 140);
    const movement = cleanText(source.movement_direction, animal ? 'Unknown' : 'No movement', 80);
    const provisional = {
      animal_detected: animal,
      species,
      count,
      behavior,
      movement_direction: movement,
      fire_or_smoke_detected: fire,
      fire_severity: fireSeverity,
      threat_level: threatLevel,
      ranger_summary: ''
    };
    provisional.ranger_summary = cleanText(source.ranger_summary, buildDefaultSummary(provisional), 520);
    return provisional;
  }

  function pickAnalysisObject(value) {
    if (!value) return null;
    const identityKeys = ['animal_detected', 'fire_or_smoke_detected', 'threat_level', 'fire_severity', 'species', 'ranger_summary', 'count'];
    const looksLikeAnalysis = (candidate) => Boolean(candidate)
      && typeof candidate === 'object'
      && !Array.isArray(candidate)
      && identityKeys.some((key) => Object.prototype.hasOwnProperty.call(candidate, key));

    if (looksLikeAnalysis(value)) return value;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = pickAnalysisObject(item);
        if (found) return found;
      }
      return null;
    }
    if (typeof value === 'object') {
      for (const key of ['analysis', 'result', 'data', 'response', 'output', 'content']) {
        if (value[key]) {
          const found = pickAnalysisObject(value[key]);
          if (found) return found;
        }
      }
    }
    return null;
  }

  function scanBalancedObject(text) {
    for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < text.length; index += 1) {
        const character = text[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') inString = false;
          continue;
        }
        if (character === '"') inString = true;
        else if (character === '{') depth += 1;
        else if (character === '}') {
          depth -= 1;
          if (depth === 0) {
            const candidate = text.slice(start, index + 1);
            try {
              const picked = pickAnalysisObject(JSON.parse(candidate));
              if (picked) return picked;
            } catch (error) {
              break;
            }
            break;
          }
        }
      }
    }
    return null;
  }

  function parseModelJson(input) {
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const picked = pickAnalysisObject(input);
      if (picked) return picked;
    }
    if (typeof input !== 'string') throw new Error('The vision model did not return readable JSON.');
    const text = input.replace(/^\uFEFF/, '').trim();
    if (!text) throw new Error('The vision model returned an empty response.');

    const attempts = [];
    const fencePattern = /```(?:json)?\s*([\s\S]*?)```/gi;
    let match = fencePattern.exec(text);
    while (match) {
      if (match[1] && match[1].trim()) attempts.push(match[1].trim());
      match = fencePattern.exec(text);
    }
    attempts.push(text);

    for (const attempt of attempts) {
      const cleaned = attempt.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
      try {
        const picked = pickAnalysisObject(JSON.parse(cleaned));
        if (picked) return picked;
      } catch (error) {
        const scanned = scanBalancedObject(cleaned);
        if (scanned) return scanned;
      }
    }
    throw new Error('The vision model returned invalid JSON. Try the scan again or switch engines.');
  }

  function chooseBestText(values, fallback) {
    const unique = Array.from(new Set(values.map((value) => cleanText(value, '', 160)).filter(Boolean)));
    if (!unique.length) return fallback;
    if (unique.length === 1) return unique[0];
    const genericPattern = /^(unknown|unidentified|none|n\/a|unspecified|not specified|activity not specified|no animal activity|no movement|stationary)$/i;
    const specific = unique.filter((value) => !genericPattern.test(value));
    const pool = specific.length ? specific : unique;
    return pool.sort((a, b) => b.length - a.length)[0];
  }

  function mergeDualAnalyses(gemini, nemotron) {
    const severityRank = { NONE: 0, LOW: 1, CRITICAL: 2 };
    const threatRank = { NORMAL: 0, CAUTION: 1, EMERGENCY: 2 };
    const fire = gemini.fire_or_smoke_detected || nemotron.fire_or_smoke_detected;
    let fireSeverity = severityRank[gemini.fire_severity] >= severityRank[nemotron.fire_severity] ? gemini.fire_severity : nemotron.fire_severity;
    if (!fire) fireSeverity = 'NONE';
    else if (fireSeverity === 'NONE') fireSeverity = 'LOW';

    let threatLevel = threatRank[gemini.threat_level] >= threatRank[nemotron.threat_level] ? gemini.threat_level : nemotron.threat_level;
    if (fire && threatLevel === 'NORMAL') threatLevel = fireSeverity === 'CRITICAL' ? 'EMERGENCY' : 'CAUTION';
    if (fireSeverity === 'CRITICAL') threatLevel = 'EMERGENCY';

    const animal = gemini.animal_detected || nemotron.animal_detected;
    let count = Math.max(gemini.count, nemotron.count, animal ? 1 : 0);
    if (!animal) count = 0;

    const scoreResult = (result) => (result.fire_or_smoke_detected ? 4 : 0)
      + severityRank[result.fire_severity] * 2
      + threatRank[result.threat_level] * 3
      + (result.animal_detected ? 2 : 0)
      + (result.count > 0 ? 0.5 : 0);
    const primary = scoreResult(gemini) >= scoreResult(nemotron) ? gemini : nemotron;
    const animalSources = [gemini, nemotron].filter((result) => result.animal_detected);
    const textSources = animalSources.length ? animalSources : [gemini, nemotron];

    const species = animal ? chooseBestText(animalSources.map((result) => result.species), primary.species) : 'No animal detected';
    const behavior = animal ? chooseBestText(textSources.map((result) => result.behavior), primary.behavior) : 'No animal activity';
    const movement = animal ? chooseBestText(textSources.map((result) => result.movement_direction), primary.movement_direction) : 'No movement';
    const summary = gemini.ranger_summary === nemotron.ranger_summary
      ? gemini.ranger_summary
      : `Dual-Verify consensus. Gemini: ${gemini.ranger_summary} Nemotron: ${nemotron.ranger_summary}`;

    const merged = {
      animal_detected: animal,
      species,
      count,
      behavior,
      movement_direction: movement,
      fire_or_smoke_detected: fire,
      fire_severity: fireSeverity,
      threat_level: threatLevel,
      ranger_summary: ''
    };
    merged.ranger_summary = cleanText(summary, buildDefaultSummary(merged), 640);
    return normalizeAnalysis(merged);
  }

  function loadSettings() {
    const raw = readStoredJson(STORAGE.settings);
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      model: normalizeModelSelection(source.model, source.engine),
      sensitivity: clampInt(source.sensitivity, 0, 100, 65),
      auto: false
    };
  }

  function loadKeys() {
    const raw = readStoredJson(STORAGE.keys);
    const source = raw && typeof raw === 'object' ? raw : {};
    return {
      gemini: typeof source.gemini === 'string' ? source.gemini.trim() : '',
      nvidia: typeof source.nvidia === 'string' ? source.nvidia.trim() : '',
      proxy: typeof source.proxy === 'string' ? source.proxy.trim() : ''
    };
  }

  function cloneDefaultModels(provider) {
    return BUILTIN_MODELS[provider].map((entry) => ({ id: entry.id, label: entry.label }));
  }

  function sanitizeModelEntries(list) {
    if (!Array.isArray(list)) return [];
    const entries = [];
    const seen = new Set();
    for (const raw of list) {
      let id = '';
      let label = '';
      if (typeof raw === 'string') {
        id = raw;
        label = raw;
      } else if (raw && typeof raw === 'object') {
        id = cleanText(raw.id, '', 120);
        label = cleanText(raw.label, '', 120);
      }
      id = id.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      entries.push({ id, label: label || id });
    }
    return entries;
  }

  function buildCatalogWithExtras(provider, extras) {
    const base = cloneDefaultModels(provider);
    const seen = new Set(base.map((entry) => entry.id));
    for (const entry of sanitizeModelEntries(extras)) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      base.push(entry);
    }
    return base;
  }

  function loadModelCatalog() {
    const catalog = {
      gemini: cloneDefaultModels('gemini'),
      nvidia: cloneDefaultModels('nvidia'),
      updatedAt: 0
    };
    const raw = readStoredJson(STORAGE.models);
    if (!raw || typeof raw !== 'object') return catalog;
    catalog.gemini = buildCatalogWithExtras('gemini', raw.gemini);
    catalog.nvidia = buildCatalogWithExtras('nvidia', raw.nvidia);
    catalog.updatedAt = Number(raw.updatedAt) || 0;
    return catalog;
  }

  function persistModelCatalog() {
    state.modelCatalog.updatedAt = Date.now();
    return writeStorage(STORAGE.models, JSON.stringify({
      gemini: state.modelCatalog.gemini,
      nvidia: state.modelCatalog.nvidia,
      updatedAt: state.modelCatalog.updatedAt
    }));
  }

  function resetModelCatalog() {
    modelRefreshId += 1;
    modelsRefreshPromise = null;
    if (dom.refreshModelsBtn) dom.refreshModelsBtn.disabled = false;
    state.modelCatalog = {
      gemini: cloneDefaultModels('gemini'),
      nvidia: cloneDefaultModels('nvidia'),
      updatedAt: 0
    };
    removeStoredValue(STORAGE.models);
    renderModelSelect();
    updateModelHint();
  }

  function parseModelSelection(selection) {
    if (typeof selection === 'string') {
      for (const provider of ['gemini', 'nvidia']) {
        const prefix = `${provider}::`;
        if (selection.startsWith(prefix)) {
          const id = cleanText(selection.slice(prefix.length), '', 160);
          if (id) return { provider, id };
        }
      }
    }
    return { provider: 'auto', id: '' };
  }

  function formatModelSelection(provider, id) {
    return `${provider}::${id}`;
  }

  function normalizeModelSelection(value, legacyEngine = '') {
    if (typeof value === 'string') {
      if (value === 'auto') return 'auto';
      const parsed = parseModelSelection(value);
      if (parsed.provider !== 'auto') return formatModelSelection(parsed.provider, parsed.id);
    }
    const legacy = typeof legacyEngine === 'string' ? legacyEngine : '';
    if (legacy === 'nvidia') return formatModelSelection('nvidia', NVIDIA_MODEL);
    if (legacy === 'gemini') return formatModelSelection('gemini', GEMINI_MODEL);
    return 'auto';
  }

  function findCatalogModel(provider, id) {
    const catalog = state.modelCatalog && Array.isArray(state.modelCatalog[provider]) ? state.modelCatalog[provider] : [];
    return catalog.find((entry) => entry.id === id) || null;
  }

  function getModelLabel(provider, id) {
    const entry = findCatalogModel(provider, id);
    if (entry && entry.label) return entry.label;
    const builtin = Array.isArray(BUILTIN_MODELS[provider])
      ? BUILTIN_MODELS[provider].find((item) => item.id === id)
      : null;
    if (builtin) return builtin.label;
    return id;
  }

  function getModelShortLabel(provider, id) {
    let label = getModelLabel(provider, id);
    if (provider === 'nvidia' && label.includes('/')) label = label.split('/').pop();
    label = cleanText(label, id, 48);
    return label.length > 28 ? `${label.slice(0, 26).trim()}...` : label;
  }

  function getSelectionLabel(selection = state.settings.model) {
    const parsed = parseModelSelection(selection);
    if (parsed.provider === 'auto') return 'Auto model fallback';
    const info = PROVIDERS[parsed.provider];
    return `${info ? info.label : parsed.provider} - ${getModelLabel(parsed.provider, parsed.id)}`;
  }

  function renderModelSelect() {
    const select = dom.engineSelect;
    if (!select) return;
    const selection = normalizeModelSelection(state.settings.model, '');
    const parsedSelection = parseModelSelection(selection);
    while (select.firstChild) select.removeChild(select.firstChild);

    const autoOption = document.createElement('option');
    autoOption.value = 'auto';
    autoOption.textContent = 'Auto - all models (auto-fallback)';
    select.appendChild(autoOption);

    const groups = [
      { provider: 'gemini', label: 'Gemini models (free tier)' },
      { provider: 'nvidia', label: 'NVIDIA NIM models' }
    ];
    for (const spec of groups) {
      const group = document.createElement('optgroup');
      group.label = spec.label;
      const entries = (state.modelCatalog[spec.provider] || []).slice();
      if (parsedSelection.provider === spec.provider && !entries.some((entry) => entry.id === parsedSelection.id)) {
        entries.unshift({ id: parsedSelection.id, label: getModelLabel(spec.provider, parsedSelection.id) });
      }
      for (const entry of entries) {
        const option = document.createElement('option');
        option.value = formatModelSelection(spec.provider, entry.id);
        option.textContent = cleanText(entry.label || entry.id, entry.id, 90);
        option.title = entry.id;
        group.appendChild(option);
      }
      if (group.children.length) select.appendChild(group);
    }
    select.value = selection;
    if (select.value !== selection) select.value = 'auto';
  }

  function updateModelHint() {
    if (!dom.engineHint) return;
    if (modelsRefreshPromise) return;
    const parsed = parseModelSelection(state.settings.model);
    if (parsed.provider === 'auto') {
      const geminiCount = state.keys.gemini ? (state.modelCatalog.gemini || []).length : 0;
      const nvidiaCount = state.keys.nvidia ? (state.modelCatalog.nvidia || []).length : 0;
      const usable = geminiCount + nvidiaCount;
      dom.engineHint.textContent = usable
        ? `Auto-fallback ready - ${geminiCount} Gemini + ${nvidiaCount} NVIDIA models`
        : 'Auto-fallback - add Gemini or NVIDIA API key';
    } else {
      const info = PROVIDERS[parsed.provider];
      const keyReady = Boolean(state.keys[parsed.provider === 'gemini' ? 'gemini' : 'nvidia']);
      const short = getModelShortLabel(parsed.provider, parsed.id);
      dom.engineHint.textContent = keyReady
        ? `${short} - auto-fallback to other models if unavailable`
        : `${short} - ${info.missingLabel} missing; will fallback`;
    }
  }

  function sanitizeStoredLog(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rawDate = new Date(raw.createdAt);
    const createdAtMs = Number.isNaN(rawDate.getTime()) ? Date.now() : rawDate.getTime();
    const analysis = normalizeAnalysis(raw.analysis);
    const alert = Boolean(analysis.fire_or_smoke_detected || analysis.threat_level === 'EMERGENCY');
    const engine = Object.prototype.hasOwnProperty.call(ENGINES, raw.engine) ? raw.engine : 'gemini';
    const engineMode = Object.prototype.hasOwnProperty.call(ENGINES, raw.engineMode) ? raw.engineMode : engine;
    const safeId = cleanText(raw.id, '', 100).replace(/[^a-zA-Z0-9_-]/g, '');
    const snapshot = isSafeSnapshot(raw.snapshot) ? raw.snapshot : '';
    return {
      id: safeId || createId('evt', createdAtMs),
      createdAt: new Date(createdAtMs).toISOString(),
      engine,
      engineMode,
      model: cleanText(raw.model, '', 120),
      fallback: Boolean(raw.fallback),
      engineNote: cleanText(raw.engineNote, '', 280),
      trigger: raw.trigger === 'auto' ? 'auto' : 'manual',
      source: raw.source === 'camera' ? 'camera' : 'image',
      snapshot,
      motionScore: Math.round(clampNumber(raw.motionScore, 0, 100, 0) * 10) / 10,
      analysis,
      alert,
      acknowledged: alert ? Boolean(raw.acknowledged) : true,
      dispatch: cleanText(raw.dispatch, '', 320) || buildDispatchNote(analysis)
    };
  }

  function pruneLogs(logs, now = Date.now()) {
    return logs
      .filter((log) => {
        const created = new Date(log.createdAt).getTime();
        return Number.isFinite(created) && (now - created) <= RETENTION_MS && created <= now + 60000;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
      .slice(0, MAX_LOGS);
  }

  function loadLogs() {
    const raw = readStoredJson(STORAGE.logs);
    if (!Array.isArray(raw)) return [];
    return pruneLogs(raw.map(sanitizeStoredLog).filter(Boolean), Date.now());
  }

  function buildDispatchNote(analysis) {
    const emergency = analysis.fire_or_smoke_detected || analysis.threat_level === 'EMERGENCY';
    if (emergency) {
      const lead = analysis.fire_or_smoke_detected ? `Fire/smoke ${analysis.fire_severity}` : 'Critical threat';
      const subject = analysis.animal_detected ? ` near ${analysis.count} ${analysis.species.toLowerCase()}` : '';
      return `${lead}${subject}: Ranger Alpha and fire response dispatched to Sector 07. Verify immediately and keep personnel clear.`;
    }
    if (analysis.threat_level === 'CAUTION') {
      return analysis.animal_detected
        ? `Ranger Bravo alerted to verify ${analysis.species.toLowerCase()} (${analysis.movement_direction.toLowerCase()}) and secure the area.`
        : 'Ranger Bravo alerted to verify an unclassified field anomaly.';
    }
    if (analysis.animal_detected) {
      return `Ranger Charlie notified to log ${analysis.count} ${analysis.species.toLowerCase()} sighting; no intervention required.`;
    }
    return 'No dispatch required. Event archived for routine sector review.';
  }

  function getEngineLabel(log) {
    if (log && log.model) return getModelLabel(log.engine, log.model);
    const base = ENGINES[log.engine] ? ENGINES[log.engine].label : 'Vision engine';
    if (log.fallback && log.engineMode === 'dual' && log.engine !== 'dual') return `${base} (fallback)`;
    return base;
  }

  function getEngineModeLabel(log) {
    if (log.engineMode === 'dual') return 'Dual-Verify';
    if (log.model) return PROVIDERS[log.engine] ? PROVIDERS[log.engine].label : log.engine;
    return ENGINES[log.engineMode] ? ENGINES[log.engineMode].label : log.engineMode;
  }

  function formatClockTime(value = new Date()) {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '--:--:--';
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatClockDate(date = new Date()) {
    try {
      return date.toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
    } catch (error) {
      return '';
    }
  }

  function formatLogShort(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return 'Unknown time';
    const month = date.toLocaleString('en-GB', { month: 'short' });
    return `${pad(date.getDate())} ${month} · ${formatClockTime(date)}`;
  }

  function formatRelative(value) {
    const created = new Date(value).getTime();
    if (!Number.isFinite(created)) return '';
    const seconds = Math.floor((Date.now() - created) / 1000);
    if (seconds < 10) return 'just now';
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  }

  function prefersReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function updateClock() {
    const now = new Date();
    dom.clockTime.textContent = formatClockTime(now);
    dom.clockDate.textContent = formatClockDate(now);
  }

  function dismissToast(toast) {
    if (!toast || !toast.isConnected || toast.classList.contains('is-leaving')) return;
    toast.classList.add('is-leaving');
    window.setTimeout(() => toast.remove(), 190);
  }

  function showToast(title, message = '', type = 'info', duration = 4300) {
    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.setAttribute('role', type === 'error' ? 'alert' : 'status');
    const marker = document.createElement('span');
    marker.className = 'toast-marker';
    const copy = document.createElement('div');
    copy.className = 'toast-copy';
    const heading = document.createElement('strong');
    heading.textContent = title;
    copy.appendChild(heading);
    if (message) {
      const detail = document.createElement('span');
      detail.textContent = message;
      copy.appendChild(detail);
    }
    toast.append(marker, copy);
    toast.addEventListener('click', () => dismissToast(toast));
    while (dom.toastRegion.children.length >= 4) dom.toastRegion.firstElementChild.remove();
    dom.toastRegion.appendChild(toast);
    window.setTimeout(() => dismissToast(toast), duration);
  }

  function announce(message) {
    dom.srAnnouncer.textContent = '';
    window.setTimeout(() => {
      dom.srAnnouncer.textContent = message;
    }, 40);
  }

  function ensureAudioContext() {
    const AudioCtor = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtor) return null;
    if (!state.audioContext) {
      try {
        state.audioContext = new AudioCtor();
      } catch (error) {
        return null;
      }
    }
    if (state.audioContext.state === 'suspended') {
      state.audioContext.resume().catch(() => {});
    }
    return state.audioContext;
  }

  function stopAlertTone() {
    for (const oscillator of state.alertNodes) {
      try {
        oscillator.stop();
      } catch (error) {
        void error;
      }
    }
    state.alertNodes = [];
  }

  function playEmergencyTone() {
    const context = ensureAudioContext();
    if (!context) return;
    stopAlertTone();
    const schedule = () => {
      if (!state.audioContext) return;
      const start = context.currentTime + 0.04;
      const pattern = [
        [880, 0, 0.16],
        [660, 0.2, 0.16],
        [880, 0.4, 0.16],
        [660, 0.6, 0.16],
        [988, 0.8, 0.3]
      ];
      for (const [frequency, offset, duration] of pattern) {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'triangle';
        oscillator.frequency.setValueAtTime(frequency, start + offset);
        gain.gain.setValueAtTime(0.0001, start + offset);
        gain.gain.exponentialRampToValueAtTime(0.18, start + offset + 0.025);
        gain.gain.setValueAtTime(0.18, start + offset + duration - 0.05);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + offset + duration);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(start + offset);
        oscillator.stop(start + offset + duration + 0.03);
        state.alertNodes.push(oscillator);
        oscillator.onended = () => {
          state.alertNodes = state.alertNodes.filter((node) => node !== oscillator);
          try {
            gain.disconnect();
          } catch (error) {
            void error;
          }
        };
      }
    };
    if (context.state === 'running') schedule();
    else context.resume().then(schedule).catch(() => {});
  }

  function persistSettings() {
    const ok = writeStorage(STORAGE.settings, JSON.stringify({
      model: state.settings.model,
      sensitivity: state.settings.sensitivity
    }));
    if (!ok && !state.storageUnavailableWarned) {
      state.storageUnavailableWarned = true;
      showToast('Settings not saved', 'Local storage is unavailable in this browser context.', 'warning');
    }
    return ok;
  }

  function persistLogs() {
    state.logs = pruneLogs(state.logs);
    let candidate = state.logs.slice();
    let trimmed = false;
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const result = writeStorageDetailed(STORAGE.logs, JSON.stringify(candidate));
      if (result.ok) {
        state.logs = candidate;
        if (trimmed && !state.storageQuotaWarned) {
          state.storageQuotaWarned = true;
          showToast('Browser storage full', 'Older events were trimmed. Export a JSON report to keep a full copy.', 'warning', 6000);
        }
        return true;
      }
      if (!result.quota) {
        if (!state.storageUnavailableWarned) {
          state.storageUnavailableWarned = true;
          showToast('Local storage unavailable', 'Logs stay available for this session only. Check browser privacy settings.', 'warning', 6000);
        }
        return false;
      }
      trimmed = true;
      if (candidate.length > 1) {
        candidate = candidate.slice(0, Math.max(1, Math.floor(candidate.length * 0.7)));
      } else {
        candidate = candidate.map((log) => ({ ...log, snapshot: '' }));
      }
    }
    state.logs = candidate;
    return false;
  }

  function getMissingKeys() {
    if (!state.keys.gemini && !state.keys.nvidia) return ['Gemini or NVIDIA API key'];
    return [];
  }

  function formatList(items) {
    if (items.length <= 1) return items[0] || '';
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
  }

  function getMotionThreshold() {
    return Math.max(0.15, 1.8 - state.settings.sensitivity * 0.016);
  }

  function getPixelThreshold() {
    return 50 - state.settings.sensitivity * 0.35;
  }

  function updateScanNoteUI() {
    let note = 'Ready to scan';
    let tone = 'is-ready';
    if (state.isAnalyzing) {
      note = 'Analysis running in browser';
      tone = 'is-cooling';
    } else if (!state.sourceReady) {
      note = 'Awaiting visual feed';
      tone = '';
    } else if (getMissingKeys().length) {
      note = 'Add Gemini or NVIDIA API key to scan';
      tone = '';
    } else if (state.settings.auto) {
      note = 'Ready to scan - auto surveillance armed';
    }
    dom.scanNote.textContent = note;
    dom.scanNote.className = tone ? `scan-note ${tone}` : 'scan-note';
    dom.analyzeBtn.disabled = !state.sourceReady || state.isAnalyzing;
  }

  function updateAutoStatus() {
    const auto = state.settings.auto;
    let text = 'Off - motion-gated API scans';
    let tone = '';
    if (auto) {
      if (!state.sourceReady) {
        text = 'Armed - waiting for visual feed';
      } else if (state.isAnalyzing) {
        text = 'Motion trigger - analyzing';
        tone = 'is-live';
      } else if (getMissingKeys().length) {
        text = 'Paused - add Gemini or NVIDIA API key';
        tone = 'is-warn';
      } else if (state.motionScore >= getMotionThreshold()) {
        text = `Motion ${dom.stageMotion.textContent} - trigger ready`;
        tone = 'is-live';
      } else {
        text = 'Watching - static frames stay local';
      }
    }
    dom.autoStatus.textContent = text;
    dom.autoStatus.className = tone ? `control-hint ${tone}` : 'control-hint';
  }

  function applySettingsUI() {
    const auto = state.settings.auto;
    dom.autoToggle.checked = auto;
    dom.sensitivityRange.value = String(state.settings.sensitivity);
    dom.sensitivityValue.textContent = String(state.settings.sensitivity);
    dom.motionThresholdLabel.textContent = `Scan threshold ${getMotionThreshold().toFixed(1)}%`;
    const selection = normalizeModelSelection(state.settings.model, '');
    state.settings.model = selection;
    dom.engineSelect.value = selection;
    if (dom.engineSelect.value !== selection) {
      renderModelSelect();
      dom.engineSelect.value = selection;
    }
    updateModelHint();
    dom.watchModeBadge.hidden = !auto;
    dom.stageAutoChip.hidden = !auto;
    dom.headingWatchState.textContent = auto ? 'AUTO 24/7' : 'MANUAL';
    dom.headingWatchState.classList.toggle('is-active', auto);
    updateScanNoteUI();
    updateAutoStatus();
  }

  function setInputSavedStatus(element, saved, savedLabel = 'Saved') {
    element.textContent = saved ? savedLabel : 'Not saved';
    element.classList.toggle('is-saved', saved);
  }

  function applyKeyIndicatorsUI() {
    const hasGemini = Boolean(state.keys.gemini);
    const hasNvidia = Boolean(state.keys.nvidia);
    dom.keyChipGemini.classList.toggle('is-ready', hasGemini);
    dom.keyChipNvidia.classList.toggle('is-ready', hasNvidia);
    const readyForEngine = getMissingKeys().length === 0;
    dom.keyReadyDot.classList.toggle('is-ready', readyForEngine);
    dom.settingsBtn.title = `API keys · Gemini ${hasGemini ? 'ready' : 'missing'} · NVIDIA ${hasNvidia ? 'ready' : 'missing'}`;
    dom.settingsBtn.setAttribute('aria-label', `Configure API keys. Gemini ${hasGemini ? 'ready' : 'missing'}, NVIDIA ${hasNvidia ? 'ready' : 'missing'}`);
    setInputSavedStatus(dom.modalGeminiStatus, hasGemini);
    setInputSavedStatus(dom.modalNvidiaStatus, hasNvidia);
    updateScanNoteUI();
    updateAutoStatus();
    updateModelHint();
  }

  function applySourceUI() {
    const cameraActive = Boolean(state.cameraStream && state.sourceType === 'camera' && state.sourceReady);
    const imageActive = Boolean(state.sourceType === 'image' && state.sourceReady && state.imageUrl);
    const active = cameraActive || imageActive;

    dom.feedStage.classList.toggle('has-feed', active);
    dom.videoFeed.hidden = !cameraActive;
    dom.imageFeed.hidden = !imageActive;

    dom.cameraBtn.disabled = state.cameraBusy;
    dom.cameraBtn.classList.toggle('button--primary', !cameraActive);
    dom.cameraBtn.classList.toggle('button--danger-quiet', cameraActive);
    dom.cameraBtnIcon.setAttribute('href', cameraActive ? '#i-stop' : '#i-play');
    dom.cameraBtnText.textContent = state.cameraBusy ? 'Requesting camera' : (cameraActive ? 'Stop camera' : 'Start camera');
    dom.cameraBtn.setAttribute('aria-pressed', cameraActive ? 'true' : 'false');

    if (cameraActive) {
      dom.sourceStatusBadge.className = 'status-pill status-pill--live';
      dom.sourceStatusText.textContent = 'Camera live';
      dom.stageMode.className = 'stage-mode is-live';
      dom.stageModeText.textContent = 'LIVE';
      dom.headingNodeState.textContent = 'LIVE';
      dom.headingNodeState.classList.add('is-active');
      dom.stageResolution.textContent = dom.videoFeed.videoWidth
        ? `${dom.videoFeed.videoWidth} × ${dom.videoFeed.videoHeight}`
        : 'LIVE STREAM';
    } else if (imageActive) {
      dom.sourceStatusBadge.className = 'status-pill status-pill--image';
      dom.sourceStatusText.textContent = 'Image loaded';
      dom.stageMode.className = 'stage-mode is-image';
      dom.stageModeText.textContent = 'IMAGE';
      dom.headingNodeState.textContent = 'IMAGE';
      dom.headingNodeState.classList.add('is-active');
      dom.stageResolution.textContent = dom.imageFeed.naturalWidth
        ? `${dom.imageFeed.naturalWidth} × ${dom.imageFeed.naturalHeight}`
        : 'LOCAL IMAGE';
    } else {
      dom.sourceStatusBadge.className = 'status-pill status-pill--idle';
      dom.sourceStatusText.textContent = state.cameraBusy ? 'Requesting' : 'Standby';
      dom.stageMode.className = 'stage-mode';
      dom.stageModeText.textContent = 'STANDBY';
      dom.headingNodeState.textContent = 'OFFLINE';
      dom.headingNodeState.classList.remove('is-active');
      dom.stageResolution.textContent = 'NO SIGNAL';
    }
    updateScanNoteUI();
    updateAutoStatus();
  }

  function syncAllControlUI() {
    applySettingsUI();
    applyKeyIndicatorsUI();
    applySourceUI();
  }

  function setAnalysisBusyUI(busy) {
    dom.analyzeSpinner.hidden = !busy;
    dom.analyzeBtnText.textContent = busy ? 'Analyzing frame' : 'Snap & Analyze';
    dom.telemetryPanel.classList.toggle('is-analyzing', busy);
    dom.feedStage.classList.toggle('is-scanning', busy);
    updateScanNoteUI();
    updateAutoStatus();
  }

  function getErrorMessage(error) {
    if (error instanceof Error && error.message) return error.message;
    return cleanText(String(error || 'Unknown error'), 'Unknown error', 300);
  }

  async function fetchWithTimeout(url, options, timeoutMs) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function requestJson(url, options, provider, timeoutMs = REQUEST_TIMEOUT_MS) {
    let response;
    try {
      response = await fetchWithTimeout(url, options, timeoutMs);
    } catch (error) {
      const timedOut = Boolean(error && error.name === 'AbortError');
      const proxyHint = provider === 'NVIDIA NIM'
        ? ' Add or update a CORS proxy URL in API Keys if the endpoint blocks browser requests.'
        : ' Check network access and API key restrictions.';
      const failure = new Error(timedOut
        ? `${provider} request timed out after ${Math.round(timeoutMs / 1000)} seconds.`
        : `${provider} could not be reached from this browser.${proxyHint}`);
      failure.isNetwork = true;
      throw failure;
    }

    let rawText = '';
    let payload = null;
    try {
      rawText = await response.text();
      payload = rawText ? JSON.parse(rawText) : null;
    } catch (error) {
      payload = null;
    }

    if (!response.ok) {
      const payloadError = payload && typeof payload === 'object' ? payload.error : null;
      const detail = (payloadError && typeof payloadError === 'object' ? payloadError.message : payloadError)
        || (payload && payload.detail && typeof payload.detail === 'object' ? payload.detail.message : payload && payload.detail)
        || (payload && payload.message)
        || rawText.replace(/\s+/g, ' ').slice(0, 200)
        || `HTTP ${response.status}`;
      const failure = new Error(`${provider} error (${response.status}): ${cleanText(String(detail), 'Request failed', 300)}`);
      failure.status = response.status;
      throw failure;
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error(`${provider} returned a response that was not valid JSON.`);
    }
    return payload;
  }

  async function postJson(url, options, provider) {
    return requestJson(url, options, provider, REQUEST_TIMEOUT_MS);
  }

  function buildProxiedUrl(targetUrl) {
    const proxy = state.keys.proxy.trim();
    if (!proxy) return targetUrl;
    const encoded = encodeURIComponent(targetUrl);
    if (proxy.includes('{url}')) return proxy.replace(/\{url\}/g, encoded);
    if (proxy.includes('%s')) return proxy.replace(/%s/g, encoded);
    return proxy + encoded;
  }

  async function fetchGeminiModelList(key) {
    const url = `${GEMINI_API_BASE}/models?key=${encodeURIComponent(key)}&pageSize=1000`;
    const payload = await requestJson(url, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    }, 'Gemini', MODEL_LIST_TIMEOUT_MS);
    const rawModels = Array.isArray(payload.models) ? payload.models : [];
    const entries = [];
    const skippedPattern = /(?:embedding|embed|aqa|imagen|veo|tts|audio|live)/i;
    for (const model of rawModels) {
      if (!model || typeof model.name !== 'string') continue;
      const methods = Array.isArray(model.supportedGenerationMethods) ? model.supportedGenerationMethods : [];
      if (!methods.includes('generateContent')) continue;
      const id = model.name.replace(/^models\//, '').trim();
      if (!id || skippedPattern.test(id)) continue;
      const label = cleanText(model.displayName, '', 90) || id;
      entries.push({ id, label });
    }
    return entries;
  }

  function sortNvidiaModelEntries(entries) {
    const visionPattern = /(?:^|[/_-])(?:vl|vision|multimodal|omni|llava|pixtral|internvl|paligemma|fuyu|kosmos|deplot|florence|cogvlm|vit|mllama)(?:$|[/_-])|nemotron|gemma|maverick|scout|llama-?3\.2|llama-?4|phi-?3\.5|phi-?4|qwen.*(?:vl|omni)/i;
    return entries.slice().sort((a, b) => {
      const aVision = visionPattern.test(a.id) ? 0 : 1;
      const bVision = visionPattern.test(b.id) ? 0 : 1;
      if (aVision !== bVision) return aVision - bVision;
      return a.id.localeCompare(b.id);
    });
  }

  async function fetchNvidiaModelList(key) {
    const payload = await requestJson(buildProxiedUrl(NVIDIA_MODELS_ENDPOINT), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${key}`
      }
    }, 'NVIDIA NIM', MODEL_LIST_TIMEOUT_MS);
    const rawModels = Array.isArray(payload.data) ? payload.data : (Array.isArray(payload.models) ? payload.models : []);
    const entries = [];
    for (const model of rawModels) {
      const id = typeof model === 'string' ? model.trim() : (model && typeof model.id === 'string' ? model.id.trim() : '');
      if (!id) continue;
      entries.push({ id, label: id });
    }
    return sortNvidiaModelEntries(entries);
  }

  async function refreshModelCatalog(options = {}) {
    const notify = Boolean(options && options.notify);
    const providers = [];
    if (state.keys.gemini) providers.push('gemini');
    if (state.keys.nvidia) providers.push('nvidia');
    if (!providers.length) {
      resetModelCatalog();
      applySettingsUI();
      if (notify) {
        showToast('API keys required', 'Add Gemini or NVIDIA API keys to load the models available to your account.', 'warning', 4200);
      }
      return { updated: [], failed: [] };
    }
    const refreshId = ++modelRefreshId;
    const keysSnapshot = { gemini: state.keys.gemini, nvidia: state.keys.nvidia };
    if (dom.refreshModelsBtn) dom.refreshModelsBtn.disabled = true;
    if (dom.engineHint) dom.engineHint.textContent = `Loading ${providers.map((provider) => PROVIDERS[provider].label).join(' + ')} models...`;
    const run = (async () => {
      const updated = [];
      const failed = [];
      await Promise.all(providers.map(async (provider) => {
        try {
          const entries = provider === 'gemini'
            ? await fetchGeminiModelList(keysSnapshot.gemini)
            : await fetchNvidiaModelList(keysSnapshot.nvidia);
          if (refreshId !== modelRefreshId || state.keys[provider] !== keysSnapshot[provider]) return;
          state.modelCatalog[provider] = buildCatalogWithExtras(provider, entries);
          updated.push(provider);
        } catch (error) {
          if (refreshId !== modelRefreshId || state.keys[provider] !== keysSnapshot[provider]) return;
          failed.push({ provider, message: getErrorMessage(error) });
        }
      }));
      if (refreshId !== modelRefreshId) return { updated: [], failed: [], cancelled: true };
      if (updated.length) persistModelCatalog();
      renderModelSelect();
      applySettingsUI();
      if (notify) {
        const counts = (provider) => (state.modelCatalog[provider] || []).length;
        if (updated.length && !failed.length) {
          showToast('Model list refreshed', `Gemini ${counts('gemini')} + NVIDIA ${counts('nvidia')} models ready. Auto-fallback is active.`, 'success', 4200);
        } else if (updated.length) {
          showToast('Model list partially refreshed', failed.map((item) => `${PROVIDERS[item.provider].label}: ${item.message}`).join(' '), 'warning', 6200);
        } else {
          showToast('Model list unavailable', failed.map((item) => `${PROVIDERS[item.provider].label}: ${item.message}`).join(' '), 'warning', 6200);
        }
      }
      return { updated, failed };
    })();
    modelsRefreshPromise = run.finally(() => {
      if (refreshId === modelRefreshId) {
        modelsRefreshPromise = null;
        if (dom.refreshModelsBtn) dom.refreshModelsBtn.disabled = false;
        updateModelHint();
      }
    });
    return modelsRefreshPromise;
  }

  async function requestGeminiModel(modelId, base64, mimeType) {
    const key = state.keys.gemini;
    if (!key) throw new Error('Gemini API key is missing. Add it in API Keys.');
    const id = cleanText(modelId, GEMINI_MODEL, 120);
    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(id)}:generateContent?key=${encodeURIComponent(key)}`;
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{
        role: 'user',
        parts: [
          { text: IMAGE_PROMPT },
          { inlineData: { mimeType, data: base64 } }
        ]
      }],
      generationConfig: {
        temperature: 0.2,
        topP: 0.9,
        maxOutputTokens: 700,
        responseMimeType: 'application/json'
      }
    };
    const payload = await postJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, 'Gemini');

    const candidate = Array.isArray(payload.candidates) ? payload.candidates[0] : null;
    if (!candidate) {
      const blockReason = payload.promptFeedback && payload.promptFeedback.blockReason;
      throw new Error(blockReason ? `Gemini blocked the frame (${blockReason}).` : 'Gemini returned no candidates.');
    }
    const parts = candidate.content && Array.isArray(candidate.content.parts) ? candidate.content.parts : [];
    const text = parts.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('\n').trim();
    if (!text) {
      const finish = candidate.finishReason ? ` (${candidate.finishReason})` : '';
      throw new Error(`Gemini returned no analysis text${finish}.`);
    }
    return normalizeAnalysis(parseModelJson(text));
  }

  async function requestNvidiaModel(modelId, base64, mimeType) {
    const key = state.keys.nvidia;
    if (!key) throw new Error('NVIDIA API key is missing. Add it in API Keys.');
    const id = cleanText(modelId, NVIDIA_MODEL, 120);
    const body = {
      model: id,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: IMAGE_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${base64}` } }
          ]
        }
      ],
      temperature: 0.1,
      top_p: 0.9,
      max_tokens: 700,
      stream: false
    };
    const payload = await postJson(buildProxiedUrl(NVIDIA_CHAT_ENDPOINT), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(body)
    }, 'NVIDIA NIM');

    const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
    let content = choice && choice.message ? choice.message.content : '';
    if (Array.isArray(content)) {
      content = content.map((item) => (typeof item === 'string' ? item : (item && typeof item.text === 'string' ? item.text : ''))).join('\n');
    }
    if ((!content || !content.trim()) && choice && choice.message && typeof choice.message.reasoning_content === 'string') {
      content = choice.message.reasoning_content;
    }
    if (typeof content !== 'string' || !content.trim()) {
      const finish = choice && choice.finish_reason ? ` (${choice.finish_reason})` : '';
      throw new Error(`NVIDIA model returned no analysis text${finish}.`);
    }
    return normalizeAnalysis(parseModelJson(content));
  }

  function buildModelPlan(selection) {
    const parsed = parseModelSelection(selection);
    const candidates = [];
    const seen = new Set();
    const addCandidate = (provider, id) => {
      if (!provider || !id || !state.keys[provider]) return;
      const cleanId = cleanText(id, '', 160);
      if (!cleanId) return;
      const key = formatModelSelection(provider, cleanId);
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ provider, id: cleanId, key });
    };
    const providerModels = (provider) => (state.modelCatalog[provider] || []).map((entry) => entry.id);
    if (parsed.provider !== 'auto') {
      addCandidate(parsed.provider, parsed.id);
      for (const id of providerModels(parsed.provider)) addCandidate(parsed.provider, id);
      const other = parsed.provider === 'gemini' ? 'nvidia' : 'gemini';
      for (const id of providerModels(other)) addCandidate(other, id);
      return {
        candidates,
        preferredKey: formatModelSelection(parsed.provider, parsed.id),
        parsed
      };
    }

    const lists = [];
    if (state.keys.gemini) {
      lists.push(providerModels('gemini').map((id) => ({ provider: 'gemini', id })));
    }
    if (state.keys.nvidia) {
      lists.push(providerModels('nvidia').map((id) => ({ provider: 'nvidia', id })));
    }
    for (let index = 0; ; index += 1) {
      let added = false;
      for (const list of lists) {
        if (index < list.length) {
          addCandidate(list[index].provider, list[index].id);
          added = true;
        }
      }
      if (!added) break;
    }
    return {
      candidates,
      preferredKey: candidates.length ? candidates[0].key : '',
      parsed
    };
  }

  async function runVisionEngine(selection, base64, mimeType) {
    const plan = buildModelPlan(selection);
    const warnings = [];
    if (plan.parsed.provider !== 'auto' && !state.keys[plan.parsed.provider]) {
      warnings.push(`${PROVIDERS[plan.parsed.provider].label} key missing`);
    }
    if (!plan.candidates.length) {
      throw new Error('No vision model is ready. Add a Gemini or NVIDIA API key in API Keys.');
    }
    const skippedProviders = new Set();
    let attempts = 0;
    for (const candidate of plan.candidates) {
      if (skippedProviders.has(candidate.provider)) continue;
      attempts += 1;
      try {
        const analysis = candidate.provider === 'gemini'
          ? await requestGeminiModel(candidate.id, base64, mimeType)
          : await requestNvidiaModel(candidate.id, base64, mimeType);
        const fallback = candidate.key !== plan.preferredKey || attempts > 1;
        return {
          analysis,
          engineUsed: candidate.provider,
          modelUsed: candidate.id,
          fallback,
          warnings,
          attempts
        };
      } catch (error) {
        const message = getErrorMessage(error);
        warnings.push(`${getModelShortLabel(candidate.provider, candidate.id)}: ${cleanText(message, 'failed', 160)}`);
        if (warnings.length > 8) warnings.splice(0, warnings.length - 8);
        if (error && (error.isNetwork || error.status === 401 || error.status === 403)) {
          skippedProviders.add(candidate.provider);
        }
      }
    }
    const detail = warnings.slice(-3).join(' | ');
    throw new Error(`All available models failed (${attempts} tried).${detail ? ` ${detail}` : ''}`);
  }

  function createLog(options) {
    const alert = Boolean(options.analysis.fire_or_smoke_detected || options.analysis.threat_level === 'EMERGENCY');
    return {
      id: createId('evt', options.createdAt),
      createdAt: new Date(options.createdAt).toISOString(),
      engine: options.engineUsed,
      engineMode: options.engineMode,
      model: cleanText(options.modelUsed, '', 120),
      fallback: Boolean(options.fallback),
      engineNote: cleanText((options.warnings || []).join(' '), '', 280),
      trigger: options.trigger,
      source: options.source,
      snapshot: options.snapshot,
      motionScore: Math.round(clampNumber(options.motionScore, 0, 100, 0) * 10) / 10,
      analysis: options.analysis,
      alert,
      acknowledged: !alert,
      dispatch: cleanText(buildDispatchNote(options.analysis), '', 320)
    };
  }

  function captureCompositeSnapshot() {
    const media = getActiveMedia();
    if (!media) return null;
    const rect = drawMediaContain(captureCtx, captureCanvas, media, CAPTURE_WIDTH, CAPTURE_HEIGHT);
    if (!rect) return null;
    thumbnailCtx.fillStyle = '#020805';
    thumbnailCtx.fillRect(0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    thumbnailCtx.drawImage(captureCanvas, 0, 0, THUMB_WIDTH, THUMB_HEIGHT);
    return {
      snapshot: captureCanvas.toDataURL('image/jpeg', 0.82),
      thumbnail: thumbnailCanvas.toDataURL('image/jpeg', 0.64)
    };
  }

  function resetTelemetryUI() {
    state.hasTelemetry = false;
    dom.telemetryEngine.textContent = 'Awaiting';
    dom.telemetryEngine.className = 'engine-badge';
    dom.telemetryTime.textContent = 'No scan yet';
    dom.telemetryTime.removeAttribute('title');
    dom.speciesValue.textContent = 'No subject detected';
    dom.speciesValue.classList.add('is-empty');
    dom.subjectMetaValue.textContent = 'Awaiting first analysis';
    dom.countValue.textContent = '-';
    dom.behaviorValue.textContent = 'Awaiting first analysis';
    dom.behaviorValue.classList.add('is-empty');
    dom.movementValue.textContent = '-';
    dom.movementValue.classList.add('is-empty');
    dom.motionCaptureValue.textContent = '-';
    dom.motionCaptureValue.classList.add('is-empty');
    dom.fireStatusCard.className = 'status-card';
    dom.fireSeverityValue.textContent = 'NONE';
    dom.fireStatusValue.textContent = 'No signature';
    dom.threatStatusCard.className = 'status-card';
    dom.threatStatusValue.textContent = 'NORMAL';
    dom.summaryValue.textContent = 'No field intelligence yet. Start a feed and run a scan to populate the telemetry stack.';
    dom.jsonOutput.textContent = INITIAL_JSON;
  }

  function renderTelemetry(log) {
    const analysis = log.analysis;
    state.hasTelemetry = true;

    dom.telemetryEngine.textContent = getEngineLabel(log);
    const telemetryPill = log.model
      ? (PROVIDERS[log.engine] ? PROVIDERS[log.engine].pill : '')
      : (ENGINES[log.engine] ? ENGINES[log.engine].pill : '');
    dom.telemetryEngine.className = `engine-badge ${telemetryPill}`;
    dom.telemetryTime.textContent = `${formatClockTime(log.createdAt)} · ${log.trigger === 'auto' ? 'Auto' : 'Manual'}`;
    dom.telemetryTime.title = formatLogShort(log.createdAt);

    dom.speciesValue.textContent = analysis.species;
    dom.speciesValue.classList.toggle('is-empty', !analysis.animal_detected);
    if (analysis.animal_detected) {
      dom.subjectMetaValue.textContent = `Wildlife subject · threat ${analysis.threat_level.toLowerCase()}`;
    } else if (analysis.fire_or_smoke_detected) {
      dom.subjectMetaValue.textContent = 'No wildlife in frame · fire watch';
    } else {
      dom.subjectMetaValue.textContent = 'No wildlife subject in frame';
    }
    dom.countValue.textContent = String(analysis.count);

    dom.behaviorValue.textContent = analysis.behavior;
    dom.behaviorValue.classList.toggle('is-empty', !analysis.animal_detected);
    dom.movementValue.textContent = analysis.movement_direction;
    dom.movementValue.classList.toggle('is-empty', !analysis.animal_detected);
    dom.motionCaptureValue.textContent = `${Number(log.motionScore || 0).toFixed(1)}% frame change`;
    dom.motionCaptureValue.classList.toggle('is-empty', Number(log.motionScore || 0) <= 0);

    const fireCritical = analysis.fire_or_smoke_detected && (analysis.fire_severity === 'CRITICAL' || analysis.threat_level === 'EMERGENCY');
    dom.fireStatusCard.className = 'status-card';
    if (analysis.fire_or_smoke_detected) dom.fireStatusCard.classList.add(fireCritical ? 'is-critical' : 'is-warning');
    else dom.fireStatusCard.classList.add('is-safe');
    dom.fireSeverityValue.textContent = analysis.fire_severity;
    dom.fireStatusValue.textContent = analysis.fire_or_smoke_detected
      ? (analysis.fire_severity === 'CRITICAL' ? 'Critical fire / smoke' : 'Fire or smoke signature')
      : 'No signature';

    dom.threatStatusCard.className = 'status-card';
    if (analysis.threat_level === 'EMERGENCY') dom.threatStatusCard.classList.add('is-critical');
    else if (analysis.threat_level === 'CAUTION') dom.threatStatusCard.classList.add('is-warning');
    else dom.threatStatusCard.classList.add('is-safe');
    dom.threatStatusValue.textContent = analysis.threat_level;
    dom.summaryValue.textContent = analysis.ranger_summary;

    const telemetryJson = {
      animal_detected: analysis.animal_detected,
      species: analysis.species,
      count: analysis.count,
      behavior: analysis.behavior,
      movement_direction: analysis.movement_direction,
      fire_or_smoke_detected: analysis.fire_or_smoke_detected,
      fire_severity: analysis.fire_severity,
      threat_level: analysis.threat_level,
      ranger_summary: analysis.ranger_summary,
      engine: getEngineLabel(log),
      model: log.model || null,
      engine_mode: getEngineModeLabel(log),
      trigger: log.trigger,
      analyzed_at: log.createdAt,
      motion_score: Number(log.motionScore || 0)
    };
    dom.jsonOutput.textContent = JSON.stringify(telemetryJson, null, 2);
  }

  function fallbackCopy(text) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-1000px';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.focus();
    area.select();
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch (error) {
      copied = false;
    }
    area.remove();
    return copied;
  }

  async function copyJsonToClipboard() {
    const text = dom.jsonOutput.textContent || INITIAL_JSON;
    let copied = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch (error) {
      copied = false;
    }
    if (!copied) copied = fallbackCopy(text);
    if (copied) showToast('JSON copied', 'The telemetry payload is on your clipboard.', 'success', 2500);
    else showToast('Copy failed', 'Select the JSON text and copy it manually.', 'error', 3200);
  }

  function buildSuccessMessage(log, result) {
    const analysis = log.analysis;
    let message;
    if (analysis.fire_or_smoke_detected || analysis.threat_level === 'EMERGENCY') {
      const lead = analysis.fire_or_smoke_detected ? `${analysis.fire_severity} fire/smoke signature` : 'Emergency threat';
      const subject = analysis.animal_detected ? ` · ${analysis.species} ×${analysis.count}` : '';
      message = `${lead}${subject}. Ranger dispatch note created.`;
    } else if (analysis.animal_detected) {
      message = `${analysis.species} ×${analysis.count} · ${analysis.behavior}. Threat level ${analysis.threat_level}.`;
    } else {
      message = `No wildlife, fire, or smoke detected. Threat level ${analysis.threat_level}.`;
    }
    if (result.fallback) message += ` Auto-fallback: ${getModelShortLabel(result.engineUsed, result.modelUsed)} handled the request.`;
    return message;
  }

  function handleAnalyzeClick() {
    if (state.isAnalyzing) return;
    if (!state.sourceReady) {
      showToast('No visual feed', 'Start the camera or upload a field image first.', 'warning');
      return;
    }
    const missing = getMissingKeys();
    if (missing.length) {
      showToast('API keys required', `Add ${formatList(missing)} to run ${getSelectionLabel()}.`, 'warning');
      openApiModal();
      return;
    }
    ensureAudioContext();
    void triggerAnalysis('manual');
  }

  async function triggerAnalysis(trigger = 'manual') {
    if (state.isAnalyzing) return null;
    if (!state.sourceReady) {
      if (trigger === 'manual') showToast('No visual feed', 'Start the camera or upload a field image first.', 'warning');
      updateAutoStatus();
      return null;
    }

    const selection = normalizeModelSelection(state.settings.model, '');
    const missing = getMissingKeys();
    if (missing.length) {
      if (trigger === 'manual') {
        showToast('API keys required', `Add ${formatList(missing)} to run ${getSelectionLabel(selection)}.`, 'warning');
        openApiModal();
      }
      updateAutoStatus();
      return null;
    }

    const media = getActiveMedia();
    if (!media) {
      if (trigger === 'manual') showToast('Frame not ready', 'Wait for the camera or image to finish rendering, then scan again.', 'warning');
      return null;
    }

    const composite = captureCompositeSnapshot();
    if (!composite) {
      if (trigger === 'manual') showToast('Capture failed', 'The current frame could not be captured. Reload the feed and retry.', 'error');
      return null;
    }
    const base64 = composite.snapshot.split(',')[1] || '';
    if (!base64) {
      if (trigger === 'manual') showToast('Capture failed', 'The frame could not be encoded for analysis.', 'error');
      return null;
    }

    const capturedAt = Date.now();
    const motionAtCapture = state.motionScore;
    const source = state.sourceType === 'camera' ? 'camera' : 'image';

    state.isAnalyzing = true;
    setAnalysisBusyUI(true);
    updateAutoStatus();

    try {
      const result = await runVisionEngine(selection, base64, 'image/jpeg');
      const finishedAt = Date.now();
      const log = createLog({
        analysis: result.analysis,
        engineUsed: result.engineUsed,
        modelUsed: result.modelUsed,
        engineMode: result.engineUsed,
        fallback: result.fallback,
        warnings: result.warnings,
        trigger,
        source,
        snapshot: composite.thumbnail,
        motionScore: motionAtCapture,
        createdAt: finishedAt
      });

      state.logs.unshift(log);
      logsMutationVersion += 1;
      persistLogs();
      renderTelemetry(log);
      refreshLogUI();
      void requestSync('event');

      if (log.alert) {
        playEmergencyTone();
        const alertSpeech = log.analysis.fire_or_smoke_detected
          ? `Emergency alert. ${log.analysis.fire_severity} fire or smoke signature detected. ${log.analysis.ranger_summary}`
          : `Emergency alert. Critical threat level detected. ${log.analysis.ranger_summary}`;
        announce(alertSpeech);
      }

      const toastTitle = log.alert ? 'Emergency alert logged' : (result.fallback ? 'Analysis complete · fallback used' : 'Analysis complete');
      const toastType = log.alert || result.fallback ? 'warning' : 'success';
      showToast(toastTitle, buildSuccessMessage(log, result), toastType, log.alert ? 6500 : 4500);
      if (result.fallback && result.warnings.length) {
        const handledLabel = getModelShortLabel(result.engineUsed, result.modelUsed);
        showToast('Model auto-fallback', `${handledLabel} handled the scan. ${result.warnings.slice(-2).join(' ')}`, 'warning', 6500);
      }
      return log;
    } catch (error) {
      showToast('Analysis failed', getErrorMessage(error), 'error', 8500);
      return null;
    } finally {
      state.isAnalyzing = false;
      setAnalysisBusyUI(false);
      updateAutoStatus();
    }
  }

  let logsMutationVersion = 0;
  let syncPromise = null;
  let syncAgain = false;
  let syncRetryTimer = null;
  let syncOfflineNotified = false;
  let modelsRefreshPromise = null;
  let modelRefreshId = 0;
  let lightboxState = null;
  let clearArmed = false;
  let clearArmedTimer = null;

  const CELL_WIDTH = MOTION_WIDTH / GRID_COLS;
  const CELL_HEIGHT = MOTION_HEIGHT / GRID_ROWS;
  const pixelCellMap = new Uint16Array(MOTION_WIDTH * MOTION_HEIGHT);
  for (let y = 0; y < MOTION_HEIGHT; y += 1) {
    const row = Math.min(GRID_ROWS - 1, Math.floor(y / CELL_HEIGHT));
    for (let x = 0; x < MOTION_WIDTH; x += 1) {
      const col = Math.min(GRID_COLS - 1, Math.floor(x / CELL_WIDTH));
      pixelCellMap[(y * MOTION_WIDTH) + x] = (row * GRID_COLS) + col;
    }
  }

  function createIcon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', `#${name}`);
    svg.appendChild(use);
    return svg;
  }

  function isSafeSnapshot(value) {
    if (typeof value !== 'string' || value.length > 3000000) return false;
    const match = /^data:image\/(?:jpeg|png|webp);base64,/.exec(value);
    if (!match) return false;
    const body = value.slice(match[0].length);
    return body.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(body);
  }

  function normalizeKeyValue(value) {
    return String(value || '').trim().replace(/^bearer\s+/i, '').replace(/\s+/g, '').slice(0, 500);
  }

  function normalizeProxyValue(value) {
    return String(value || '').trim().slice(0, 600);
  }

  function getActiveMedia() {
    if (state.sourceType === 'camera' && state.cameraStream && state.sourceReady) {
      return dom.videoFeed.readyState >= 2 && dom.videoFeed.videoWidth > 0 ? dom.videoFeed : null;
    }
    if (state.sourceType === 'image' && state.sourceReady && state.imageUrl) {
      return dom.imageFeed.complete && dom.imageFeed.naturalWidth > 0 ? dom.imageFeed : null;
    }
    return null;
  }

  function getMediaGeometry(media, targetWidth, targetHeight) {
    if (!media) return null;
    const sourceWidth = Number(media.videoWidth || media.naturalWidth || 0);
    const sourceHeight = Number(media.videoHeight || media.naturalHeight || 0);
    if (!Number.isFinite(sourceWidth) || !Number.isFinite(sourceHeight) || sourceWidth <= 0 || sourceHeight <= 0) return null;
    if (!Number.isFinite(targetWidth) || !Number.isFinite(targetHeight) || targetWidth <= 0 || targetHeight <= 0) return null;
    const scale = Math.min(targetWidth / sourceWidth, targetHeight / sourceHeight);
    const width = sourceWidth * scale;
    const height = sourceHeight * scale;
    return {
      dx: (targetWidth - width) / 2,
      dy: (targetHeight - height) / 2,
      dw: width,
      dh: height,
      sourceWidth,
      sourceHeight
    };
  }

  function drawMediaContain(ctx, canvas, media, targetWidth, targetHeight) {
    const geometry = getMediaGeometry(media, targetWidth, targetHeight);
    if (!geometry || !ctx) return null;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#020805';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    try {
      ctx.drawImage(media, geometry.dx, geometry.dy, geometry.dw, geometry.dh);
    } catch (error) {
      ctx.restore();
      return null;
    }
    ctx.restore();
    return geometry;
  }

  function releaseMediaStream(stream) {
    if (!stream || typeof stream.getTracks !== 'function') return;
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch (error) {
        void error;
      }
    });
  }

  function revokeImageUrl() {
    if (!state.imageUrl) return;
    try {
      URL.revokeObjectURL(state.imageUrl);
    } catch (error) {
      void error;
    }
    state.imageUrl = null;
  }

  function describeCameraError(error) {
    const name = error && error.name ? error.name : '';
    if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(name)) {
      return 'Camera permission was denied. Allow camera access in the browser or upload a field image.';
    }
    if (['NotFoundError', 'DevicesNotFoundError', 'OverconstrainedError'].includes(name)) {
      return 'No compatible camera was found. Connect a camera or upload a field image.';
    }
    if (['NotReadableError', 'TrackStartError', 'AbortError'].includes(name)) {
      return 'The camera is busy or unavailable. Close other apps using it and try again.';
    }
    return getErrorMessage(error || 'Unknown camera error');
  }

  function waitForVideoReady(video, isCancelled, timeoutMs = 10000) {
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) window.clearInterval(timer);
        video.removeEventListener('loadedmetadata', check);
        video.removeEventListener('resize', check);
      };
      const finish = (callback, value) => {
        if (settled) return;
        settled = true;
        cleanup();
        callback(value);
      };
      function check() {
        if (isCancelled && isCancelled()) {
          const error = new Error('Camera request cancelled.');
          error.name = 'AbortError';
          finish(reject, error);
          return;
        }
        if (video.readyState >= 1 && video.videoWidth > 0 && video.videoHeight > 0) {
          finish(resolve, undefined);
          return;
        }
        if (Date.now() - startedAt >= timeoutMs) {
          finish(reject, new Error('Camera stream did not become ready in time.'));
        }
      }
      timer = window.setInterval(check, 80);
      video.addEventListener('loadedmetadata', check);
      video.addEventListener('resize', check);
      check();
    });
  }

  function resetMotionState() {
    state.previousMotionFrame = null;
    state.motionScore = 0;
    state.motionZones = [];
    state.autoTriggerLatched = false;
    dom.stageMotion.textContent = '0.0%';
    const chip = dom.stageMotion.closest('.stage-motion');
    if (chip) chip.classList.remove('is-active');
  }

  function updateMotionUI() {
    dom.stageMotion.textContent = `${state.motionScore.toFixed(1)}%`;
    const active = state.sourceType === 'camera' && state.sourceReady && state.motionScore >= getMotionThreshold();
    const chip = dom.stageMotion.closest('.stage-motion');
    if (chip) chip.classList.toggle('is-active', active);
  }

  function stopCamera(silent = false) {
    state.cameraRequestId += 1;
    const wasLive = Boolean(state.sourceType === 'camera' && state.sourceReady);
    if (state.cameraStream) {
      releaseMediaStream(state.cameraStream);
      state.cameraStream = null;
    }
    state.cameraBusy = false;
    try {
      dom.videoFeed.pause();
    } catch (error) {
      void error;
    }
    dom.videoFeed.srcObject = null;
    if (state.sourceType === 'camera') {
      state.sourceType = null;
      state.sourceReady = false;
    }
    resetMotionState();
    applySourceUI();
    renderOverlay();
    if (wasLive && !silent) announce('Camera stopped.');
  }

  function handleCameraTrackEnded() {
    if (state.sourceType !== 'camera') return;
    stopCamera(true);
    showToast('Camera feed ended', 'The camera stopped streaming. Reconnect it or upload a field image.', 'warning', 5200);
    announce('Camera feed ended.');
  }

  async function startCamera() {
    if (state.cameraStream && state.sourceType === 'camera') {
      stopCamera();
      return;
    }
    if (state.cameraBusy) return;
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      showToast('Camera unavailable', 'This browser cannot access a camera here. Use HTTPS or localhost, or upload a field image.', 'error', 5200);
      return;
    }
    const requestId = state.cameraRequestId + 1;
    state.cameraRequestId = requestId;
    state.cameraBusy = true;
    applySourceUI();
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      });
      if (requestId !== state.cameraRequestId) {
        releaseMediaStream(stream);
        return;
      }
      dom.videoFeed.muted = true;
      dom.videoFeed.playsInline = true;
      dom.videoFeed.srcObject = stream;
      await waitForVideoReady(dom.videoFeed, () => requestId !== state.cameraRequestId, 10000);
      if (requestId !== state.cameraRequestId) {
        releaseMediaStream(stream);
        if (dom.videoFeed.srcObject === stream) dom.videoFeed.srcObject = null;
        return;
      }
      dom.videoFeed.muted = true;
      await dom.videoFeed.play();
      if (requestId !== state.cameraRequestId) {
        releaseMediaStream(stream);
        if (dom.videoFeed.srcObject === stream) dom.videoFeed.srcObject = null;
        return;
      }
      const previousImageUrl = state.imageUrl;
      state.uploadToken += 1;
      if (previousImageUrl) URL.revokeObjectURL(previousImageUrl);
      state.imageUrl = null;
      dom.imageFeed.onload = null;
      dom.imageFeed.onerror = null;
      dom.imageFeed.removeAttribute('src');
      dom.imageFeed.alt = '';
      state.cameraStream = stream;
      state.cameraBusy = false;
      state.sourceType = 'camera';
      state.sourceReady = true;
      stream.getVideoTracks().forEach((track) => track.addEventListener('ended', handleCameraTrackEnded, { once: true }));
      resetMotionState();
      applySourceUI();
      renderOverlay();
      showToast('Camera live', 'Edge motion detection is active in this browser.', 'success', 3200);
      announce('Camera started. Motion detection active.');
    } catch (error) {
      if (stream && stream !== state.cameraStream) releaseMediaStream(stream);
      if (dom.videoFeed.srcObject === stream) dom.videoFeed.srcObject = null;
      if (requestId !== state.cameraRequestId) return;
      if (error && error.name === 'AbortError') return;
      state.cameraBusy = false;
      applySourceUI();
      showToast('Camera unavailable', describeCameraError(error), 'error', 6000);
    } finally {
      if (requestId === state.cameraRequestId && state.cameraBusy) {
        state.cameraBusy = false;
        applySourceUI();
      }
    }
  }

  function getAcceptedImageMime(file) {
    const type = String(file.type || '').toLowerCase();
    if (type === 'image/jpg' || type === 'image/pjpeg') return 'image/jpeg';
    if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(type)) return type;
    if (!type || type === 'application/octet-stream') {
      const extension = String(file.name || '').toLowerCase().split('.').pop();
      if (extension === 'png') return 'image/png';
      if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
      if (extension === 'webp') return 'image/webp';
      if (extension === 'gif') return 'image/gif';
    }
    return '';
  }

  function switchToUploadedImage(objectUrl, fileName, token) {
    if (token !== state.uploadToken) {
      URL.revokeObjectURL(objectUrl);
      return;
    }
    stopCamera(true);
    const previousUrl = state.imageUrl;
    state.imageUrl = objectUrl;
    state.sourceType = 'image';
    state.sourceReady = false;
    resetMotionState();
    dom.imageFeed.alt = `Uploaded field image: ${cleanText(fileName, 'Field image', 90)}`;
    dom.imageFeed.onload = () => {
      if (state.imageUrl !== objectUrl) return;
      dom.imageFeed.onload = null;
      dom.imageFeed.onerror = null;
      state.sourceReady = true;
      resetMotionState();
      applySourceUI();
      renderOverlay();
      showToast('Field image loaded', 'Ready for a manual vision scan. Auto-watch runs on live camera only.', 'success', 3600);
      announce('Field image loaded and ready for analysis.');
    };
    dom.imageFeed.onerror = () => {
      if (state.imageUrl !== objectUrl) return;
      dom.imageFeed.onload = null;
      dom.imageFeed.onerror = null;
      revokeImageUrl();
      dom.imageFeed.removeAttribute('src');
      dom.imageFeed.alt = '';
      state.sourceType = null;
      state.sourceReady = false;
      resetMotionState();
      applySourceUI();
      renderOverlay();
      showToast('Image failed to load', 'The file could not be displayed. Try another PNG, JPG, or WEBP image.', 'error', 4500);
    };
    dom.imageFeed.src = objectUrl;
    if (previousUrl && previousUrl !== objectUrl) URL.revokeObjectURL(previousUrl);
    applySourceUI();
    renderOverlay();
  }

  function handleImageFile(file) {
    if (!file) return;
    if (!getAcceptedImageMime(file)) {
      showToast('Unsupported image', 'Choose a PNG, JPG, WEBP, or GIF field image.', 'error', 4200);
      return;
    }
    if (file.size === 0) {
      showToast('Empty image file', 'The selected file contains no image data.', 'error', 4200);
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      showToast('Image too large', `Choose an image smaller than ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`, 'error', 4600);
      return;
    }
    state.uploadToken += 1;
    const token = state.uploadToken;
    let objectUrl = '';
    try {
      objectUrl = URL.createObjectURL(file);
    } catch (error) {
      showToast('Image could not be opened', 'The browser could not read that file. Try another image.', 'error', 4500);
      return;
    }
    const probe = new Image();
    probe.decoding = 'async';
    probe.onload = () => {
      if (token !== state.uploadToken) {
        URL.revokeObjectURL(objectUrl);
        return;
      }
      if (!probe.naturalWidth || !probe.naturalHeight) {
        URL.revokeObjectURL(objectUrl);
        showToast('Image could not be decoded', 'The selected file does not contain a readable image.', 'error', 4500);
        return;
      }
      switchToUploadedImage(objectUrl, file.name, token);
    };
    probe.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      if (token !== state.uploadToken) return;
      showToast('Image could not be decoded', 'The selected file does not contain a readable image.', 'error', 4500);
    };
    probe.src = objectUrl;
  }

  function computeMotionZones(cellCounts) {
    const minCellChanges = 3;
    const visited = new Uint8Array(GRID_COLS * GRID_ROWS);
    const components = [];
    for (let start = 0; start < cellCounts.length; start += 1) {
      if (visited[start] || cellCounts[start] < minCellChanges) continue;
      const stack = [start];
      visited[start] = 1;
      let total = 0;
      let minCol = GRID_COLS;
      let maxCol = -1;
      let minRow = GRID_ROWS;
      let maxRow = -1;
      while (stack.length) {
        const current = stack.pop();
        total += cellCounts[current];
        const row = Math.floor(current / GRID_COLS);
        const col = current % GRID_COLS;
        if (col < minCol) minCol = col;
        if (col > maxCol) maxCol = col;
        if (row < minRow) minRow = row;
        if (row > maxRow) maxRow = row;
        for (let rowOffset = -1; rowOffset <= 1; rowOffset += 1) {
          for (let colOffset = -1; colOffset <= 1; colOffset += 1) {
            if (rowOffset === 0 && colOffset === 0) continue;
            const nextRow = row + rowOffset;
            const nextCol = col + colOffset;
            if (nextRow < 0 || nextRow >= GRID_ROWS || nextCol < 0 || nextCol >= GRID_COLS) continue;
            const nextIndex = (nextRow * GRID_COLS) + nextCol;
            if (visited[nextIndex] || cellCounts[nextIndex] < minCellChanges) continue;
            visited[nextIndex] = 1;
            stack.push(nextIndex);
          }
        }
      }
      components.push({ total, minCol, maxCol, minRow, maxRow });
    }
    return components
      .sort((a, b) => b.total - a.total)
      .slice(0, 8)
      .map((item) => ({
        x: item.minCol / GRID_COLS,
        y: item.minRow / GRID_ROWS,
        w: (item.maxCol - item.minCol + 1) / GRID_COLS,
        h: (item.maxRow - item.minRow + 1) / GRID_ROWS
      }));
  }

  function maybeAutoScan() {
    if (!state.settings.auto || !state.sourceReady || state.sourceType !== 'camera') return;
    if (state.motionScore + 0.0001 < getMotionThreshold()) {
      state.autoTriggerLatched = false;
      return;
    }
    if (state.isAnalyzing || state.autoTriggerLatched) return;
    if (getMissingKeys().length) {
      updateAutoStatus();
      return;
    }
    state.autoTriggerLatched = true;
    void triggerAnalysis('auto');
  }

  function runMotionTick() {
    if (document.hidden) return;
    if (state.sourceType !== 'camera' || !state.sourceReady) {
      if (state.motionScore !== 0 || state.motionZones.length) resetMotionState();
      renderOverlay();
      return;
    }
    const media = getActiveMedia();
    if (!media) {
      renderOverlay();
      return;
    }
    if (!drawMediaContain(motionCtx, motionCanvas, media, MOTION_WIDTH, MOTION_HEIGHT)) {
      renderOverlay();
      return;
    }
    let pixels;
    try {
      pixels = motionCtx.getImageData(0, 0, MOTION_WIDTH, MOTION_HEIGHT).data;
    } catch (error) {
      return;
    }
    const gray = new Uint8Array(MOTION_WIDTH * MOTION_HEIGHT);
    for (let index = 0, offset = 0; index < gray.length; index += 1, offset += 4) {
      gray[index] = ((pixels[offset] * 77) + (pixels[offset + 1] * 150) + (pixels[offset + 2] * 29)) >> 8;
    }
    if (!state.previousMotionFrame) {
      state.previousMotionFrame = gray;
      state.motionScore = 0;
      state.motionZones = [];
      updateMotionUI();
      renderOverlay();
      updateAutoStatus();
      return;
    }
    const previous = state.previousMotionFrame;
    const cellCounts = new Uint16Array(GRID_COLS * GRID_ROWS);
    const pixelThreshold = getPixelThreshold();
    let changed = 0;
    for (let index = 0; index < gray.length; index += 1) {
      if (Math.abs(gray[index] - previous[index]) >= pixelThreshold) {
        changed += 1;
        cellCounts[pixelCellMap[index]] += 1;
      }
    }
    state.previousMotionFrame = gray;
    state.motionScore = Math.round((changed / gray.length) * 100 * 100) / 100;
    state.motionZones = computeMotionZones(cellCounts);
    updateMotionUI();
    renderOverlay();
    updateAutoStatus();
    maybeAutoScan();
  }

  function renderOverlay() {
    const width = dom.overlayCanvas.width;
    const height = dom.overlayCanvas.height;
    overlayCtx.clearRect(0, 0, width, height);
    if (!state.sourceReady) return;
    const media = getActiveMedia();
    if (!media) return;
    const geometry = getMediaGeometry(media, width, height);
    if (!geometry) return;
    const { dx, dy, dw, dh } = geometry;
    overlayCtx.save();
    overlayCtx.lineJoin = 'round';
    overlayCtx.lineCap = 'round';
    overlayCtx.strokeStyle = 'rgba(151, 229, 180, 0.18)';
    overlayCtx.lineWidth = 1;
    overlayCtx.strokeRect(Math.round(dx) + 0.5, Math.round(dy) + 0.5, Math.max(0, Math.round(dw) - 1), Math.max(0, Math.round(dh) - 1));
    const centerX = dx + (dw / 2);
    const centerY = dy + (dh / 2);
    overlayCtx.strokeStyle = 'rgba(170, 235, 194, 0.3)';
    overlayCtx.beginPath();
    overlayCtx.moveTo(centerX - 10, centerY);
    overlayCtx.lineTo(centerX - 3, centerY);
    overlayCtx.moveTo(centerX + 3, centerY);
    overlayCtx.lineTo(centerX + 10, centerY);
    overlayCtx.moveTo(centerX, centerY - 10);
    overlayCtx.lineTo(centerX, centerY - 3);
    overlayCtx.moveTo(centerX, centerY + 3);
    overlayCtx.lineTo(centerX, centerY + 10);
    overlayCtx.stroke();

    const zones = state.motionZones || [];
    if (zones.length) {
      const triggered = state.sourceType === 'camera' && state.motionScore >= getMotionThreshold();
      const strokeColor = triggered ? 'rgba(246, 201, 106, 0.95)' : 'rgba(124, 227, 161, 0.92)';
      const fillColor = triggered ? 'rgba(240, 185, 87, 0.1)' : 'rgba(124, 227, 161, 0.07)';
      const tagBackground = triggered ? 'rgba(44, 29, 8, 0.84)' : 'rgba(6, 27, 17, 0.8)';
      const tagColor = triggered ? '#ffd98c' : '#b9f5cd';
      overlayCtx.font = '600 12px "IBM Plex Mono", "Courier New", monospace';
      overlayCtx.textBaseline = 'middle';
      zones.forEach((zone, index) => {
        const padPixels = 5;
        const x = Math.max(dx + 2, dx + (zone.x * dw) - padPixels);
        const y = Math.max(dy + 2, dy + (zone.y * dh) - padPixels);
        const w = Math.min(dx + dw - 2, dx + ((zone.x + zone.w) * dw) + padPixels) - x;
        const h = Math.min(dy + dh - 2, dy + ((zone.y + zone.h) * dh) + padPixels) - y;
        if (w < 8 || h < 8) return;
        overlayCtx.fillStyle = fillColor;
        overlayCtx.fillRect(x, y, w, h);
        overlayCtx.strokeStyle = strokeColor;
        overlayCtx.lineWidth = 1.5;
        overlayCtx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
        const corner = Math.min(14, w / 3, h / 3);
        overlayCtx.lineWidth = 2.5;
        overlayCtx.beginPath();
        overlayCtx.moveTo(x, y + corner);
        overlayCtx.lineTo(x, y);
        overlayCtx.lineTo(x + corner, y);
        overlayCtx.moveTo(x + w - corner, y);
        overlayCtx.lineTo(x + w, y);
        overlayCtx.lineTo(x + w, y + corner);
        overlayCtx.moveTo(x + w, y + h - corner);
        overlayCtx.lineTo(x + w, y + h);
        overlayCtx.lineTo(x + w - corner, y + h);
        overlayCtx.moveTo(x + corner, y + h);
        overlayCtx.lineTo(x, y + h);
        overlayCtx.lineTo(x, y + h - corner);
        overlayCtx.stroke();
        const label = `MOTION ${pad(index + 1, 2)}`;
        const labelWidth = overlayCtx.measureText(label).width + 12;
        const labelHeight = 19;
        let labelX = x;
        let labelY = y - labelHeight - 3;
        if (labelY < dy + 3) labelY = y + 3;
        if (labelX + labelWidth > dx + dw - 3) labelX = dx + dw - labelWidth - 3;
        overlayCtx.fillStyle = tagBackground;
        overlayCtx.fillRect(labelX, labelY, labelWidth, labelHeight);
        overlayCtx.fillStyle = tagColor;
        overlayCtx.fillText(label, labelX + 6, labelY + (labelHeight / 2) + 0.5);
      });
    }
    overlayCtx.restore();
  }

  function scrollToPortalLog(focusLogId = null) {
    const behavior = prefersReducedMotion() ? 'auto' : 'smooth';
    if (focusLogId) {
      const row = Array.from(dom.logTableBody.children).find((item) => item.dataset.logId === focusLogId);
      if (row) {
        row.tabIndex = -1;
        row.focus({ preventScroll: true });
        row.scrollIntoView({ behavior, block: 'center' });
        return;
      }
    }
    dom.logPanel.scrollIntoView({ behavior, block: 'start' });
  }

  function switchView(view, options = {}) {
    const next = view === 'portal' ? 'portal' : 'camera';
    const changed = state.view !== next;
    state.view = next;
    dom.viewTabs.forEach((tab) => {
      const active = tab.dataset.view === next;
      tab.classList.toggle('is-active', active);
      tab.setAttribute('aria-selected', active ? 'true' : 'false');
      tab.tabIndex = active ? 0 : -1;
    });
    dom.cameraView.hidden = next !== 'camera';
    dom.portalView.hidden = next !== 'portal';
    dom.cameraView.classList.toggle('is-active', next === 'camera');
    dom.portalView.classList.toggle('is-active', next === 'portal');
    if (next === 'portal') {
      refreshLogUI();
      if (options.scrollToLog || options.focusLogId) {
        window.setTimeout(() => scrollToPortalLog(options.focusLogId || null), 70);
      } else if (options.scrollTop && changed) {
        window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
      }
    } else if (options.scrollTop && changed) {
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }

  function handleViewTabKeydown(event) {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const currentIndex = dom.viewTabs.indexOf(event.currentTarget);
    let nextIndex = 0;
    if (event.key === 'End') nextIndex = dom.viewTabs.length - 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + dom.viewTabs.length) % dom.viewTabs.length;
    else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % dom.viewTabs.length;
    const nextTab = dom.viewTabs[nextIndex];
    if (!nextTab) return;
    nextTab.focus();
    switchView(nextTab.dataset.view, { scrollTop: true });
  }

  const syncedIds = new Set();
  const ackedIds = new Set();

  function removeStoredValue(key) {
    try {
      window.localStorage.removeItem(key);
    } catch (error) {
      void error;
    }
  }

  function latestPendingAlert() {
    return state.logs.find((log) => log.alert && !log.acknowledged) || null;
  }

  function findLogById(logId) {
    return state.logs.find((log) => log.id === logId) || null;
  }

  function makeEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  async function syncFetch(path, options = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), SYNC_TIMEOUT_MS);
    let response;
    try {
      const headers = { Accept: 'application/json', ...(options.headers || {}) };
      if (options.body) headers['Content-Type'] = 'application/json';
      response = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers,
        cache: 'no-store',
        credentials: 'omit',
        signal: controller.signal
      });
    } catch (error) {
      if (error && error.name === 'AbortError') {
        throw new Error(`Atlas request timed out after ${Math.round(SYNC_TIMEOUT_MS / 1000)} seconds.`);
      }
      throw new Error('Atlas backend is unreachable. Events stay cached in this browser.');
    } finally {
      window.clearTimeout(timer);
    }

    let payload = null;
    let rawText = '';
    try {
      rawText = await response.text();
    } catch (error) {
      rawText = '';
    }
    if (rawText) {
      try {
        payload = JSON.parse(rawText);
      } catch (error) {
        payload = null;
      }
    }
    if (!response.ok) {
      const detail = payload && typeof payload === 'object'
        ? (payload.error || payload.message || `HTTP ${response.status}`)
        : `HTTP ${response.status}`;
      const failure = new Error(cleanText(String(detail), 'Atlas request failed', 200));
      failure.status = response.status;
      throw failure;
    }
    return payload && typeof payload === 'object' ? payload : {};
  }

  function updateSyncIndicatorUI() {
    const status = state.syncStatus;
    let badgeClass = 'log-sync is-local';
    let badgeText = 'LOCAL CACHE';
    let footerText = 'saved in this browser';
    let description = 'Events are stored only in this browser. Run the local server to sync with MongoDB Atlas.';
    if (status === 'syncing') {
      badgeClass = 'log-sync is-syncing';
      badgeText = 'SYNCING ATLAS';
      footerText = 'syncing with Atlas...';
      description = 'Syncing the surveillance ledger with MongoDB Atlas.';
    } else if (status === 'synced') {
      const stamp = state.lastSyncAt ? formatClockTime(state.lastSyncAt) : '';
      badgeClass = 'log-sync is-synced';
      badgeText = 'ATLAS SYNCED';
      footerText = stamp ? `Atlas + local cache synced at ${stamp}` : 'Atlas + local cache synced';
      description = `Surveillance ledger synced with MongoDB Atlas${stamp ? ` at ${stamp}` : ''}.`;
    } else if (status === 'offline') {
      badgeClass = 'log-sync is-offline';
      badgeText = 'ATLAS OFFLINE';
      footerText = 'local cache only · Atlas unreachable';
      description = state.syncError
        ? `Atlas sync paused: ${state.syncError} Events stay cached locally and retry automatically.`
        : 'Atlas backend is unreachable. Events stay cached locally and retry automatically.';
    }
    if (dom.logSyncBadge) {
      dom.logSyncBadge.className = badgeClass;
      dom.logSyncBadge.title = description;
      dom.logSyncBadge.setAttribute('aria-label', `Archive status: ${badgeText.toLowerCase()}`);
    }
    if (dom.logSyncText) dom.logSyncText.textContent = badgeText;
    if (dom.footerSyncText) dom.footerSyncText.textContent = footerText;
  }

  function setSyncStatus(status) {
    const allowed = ['local', 'syncing', 'synced', 'offline'];
    state.syncStatus = allowed.includes(status) ? status : 'local';
    updateSyncIndicatorUI();
  }

  function clearSyncRetryTimer() {
    if (syncRetryTimer) {
      window.clearTimeout(syncRetryTimer);
      syncRetryTimer = null;
    }
  }

  function scheduleSyncRetry() {
    if (syncRetryTimer) return;
    syncRetryTimer = window.setTimeout(() => {
      syncRetryTimer = null;
      void requestSync('retry');
    }, SYNC_RETRY_MS);
  }

  function mergeServerEvents(payload) {
    const rawEvents = Array.isArray(payload && payload.events) ? payload.events : [];
    const serverEvents = rawEvents.map((raw) => sanitizeStoredLog(raw)).filter(Boolean);
    const serverById = new Map(serverEvents.map((item) => [item.id, item]));
    const localById = new Map(state.logs.map((item) => [item.id, item]));
    syncedIds.clear();
    ackedIds.clear();
    const merged = [];
    for (const serverEvent of serverEvents) {
      syncedIds.add(serverEvent.id);
      if (serverEvent.alert && serverEvent.acknowledged) ackedIds.add(serverEvent.id);
      const local = localById.get(serverEvent.id);
      if (local && local.alert && local.acknowledged) serverEvent.acknowledged = true;
      merged.push(serverEvent);
    }
    for (const local of state.logs) {
      if (!serverById.has(local.id)) merged.push(local);
    }
    state.logs = pruneLogs(merged, Date.now());
    persistLogs();
    refreshLogUI();
  }

  async function pushLog(log) {
    const payload = {
      id: log.id,
      createdAt: log.createdAt,
      engine: log.engine,
      engineMode: log.engineMode,
      model: log.model || '',
      fallback: Boolean(log.fallback),
      engineNote: log.engineNote,
      trigger: log.trigger,
      source: log.source,
      snapshot: isSafeSnapshot(log.snapshot) ? log.snapshot : '',
      motionScore: log.motionScore,
      analysis: log.analysis,
      acknowledged: Boolean(log.acknowledged),
      dispatch: log.dispatch
    };
    const result = await syncFetch('/events', { method: 'POST', body: JSON.stringify(payload) });
    syncedIds.add(log.id);
    if (result && result.event) {
      const saved = sanitizeStoredLog(result.event);
      if (saved && saved.id === log.id && saved.alert && saved.acknowledged) ackedIds.add(saved.id);
    }
    return result;
  }

  async function pushAcknowledge(log) {
    try {
      await syncFetch(`/events/${encodeURIComponent(log.id)}/acknowledge`, { method: 'PATCH' });
      ackedIds.add(log.id);
    } catch (error) {
      if (error && error.status === 404) {
        syncedIds.delete(log.id);
        return;
      }
      throw error;
    }
  }

  async function performSync(mode = 'event') {
    if (!API_BASE) {
      setSyncStatus('local');
      return false;
    }
    setSyncStatus('syncing');
    try {
      const pendingClear = Boolean(readStoredJson(STORAGE.pendingClear));
      if (pendingClear) {
        await syncFetch('/events', { method: 'DELETE' });
        removeStoredValue(STORAGE.pendingClear);
        syncedIds.clear();
        ackedIds.clear();
      }
      const isPull = mode === 'init' || mode === 'pull' || (mode === 'retry' && !state.lastSyncAt);
      if (isPull) {
        const payload = await syncFetch('/events', { method: 'GET' });
        mergeServerEvents(payload);
      }
      const pushQueue = state.logs
        .filter((log) => !syncedIds.has(log.id))
        .slice()
        .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
      for (const log of pushQueue) {
        if (!state.logs.includes(log)) continue;
        await pushLog(log);
      }
      const ackQueue = state.logs.filter((log) => log.alert && log.acknowledged && !ackedIds.has(log.id));
      for (const log of ackQueue) {
        if (!state.logs.includes(log)) continue;
        await pushAcknowledge(log);
      }
      state.lastSyncAt = Date.now();
      state.syncError = '';
      syncOfflineNotified = false;
      clearSyncRetryTimer();
      setSyncStatus('synced');
      if (pendingClear) {
        showToast('Atlas archive cleared', 'All synced surveillance events were removed from the cloud database.', 'success', 3600);
      }
      refreshLogUI();
      return true;
    } catch (error) {
      state.syncError = getErrorMessage(error);
      setSyncStatus('offline');
      scheduleSyncRetry();
      if (!syncOfflineNotified) {
        syncOfflineNotified = true;
        showToast('Atlas sync paused', `${state.syncError} Local cache remains active; retrying automatically.`, 'warning', 6000);
      }
      refreshLogUI();
      return false;
    }
  }

  function requestSync(mode = 'event') {
    if (!API_BASE) {
      setSyncStatus('local');
      return Promise.resolve(false);
    }
    if (syncPromise) {
      syncAgain = true;
      return syncPromise;
    }
    const versionAtStart = logsMutationVersion;
    syncPromise = (async () => {
      let ok = false;
      try {
        ok = await performSync(mode);
      } catch (error) {
        state.syncError = getErrorMessage(error);
        setSyncStatus('offline');
        scheduleSyncRetry();
        ok = false;
      } finally {
        syncPromise = null;
        if (syncAgain || logsMutationVersion !== versionAtStart) {
          syncAgain = false;
          void requestSync('event');
        }
      }
      return ok;
    })();
    return syncPromise;
  }

  function percentTrend(current, previous) {
    if (!previous) return current > 0 ? 'New' : '0%';
    const change = Math.round(((current - previous) / previous) * 100);
    return `${change > 0 ? '+' : ''}${change}%`;
  }

  function getFilteredLogs() {
    if (state.filter === 'fire') return state.logs.filter((log) => log.alert);
    if (state.filter === 'wildlife') return state.logs.filter((log) => log.analysis.animal_detected);
    return state.logs;
  }

  function buildLogRow(log) {
    const analysis = log.analysis;
    const row = document.createElement('tr');
    row.dataset.logId = log.id;
    if (log.alert) row.classList.add('is-alert');

    const snapshotCell = document.createElement('td');
    if (isSafeSnapshot(log.snapshot)) {
      const thumbBtn = document.createElement('button');
      thumbBtn.type = 'button';
      thumbBtn.className = 'thumbnail-button';
      thumbBtn.dataset.action = 'snapshot';
      thumbBtn.setAttribute('aria-label', `Open snapshot from ${formatLogShort(log.createdAt)}`);
      thumbBtn.title = 'Open snapshot preview';
      const img = document.createElement('img');
      img.src = log.snapshot;
      img.alt = `Snapshot: ${analysis.species}${log.alert ? ' emergency event' : ''}`;
      img.loading = 'lazy';
      img.decoding = 'async';
      thumbBtn.appendChild(img);
      snapshotCell.appendChild(thumbBtn);
    } else {
      const emptyThumb = makeEl('span', 'thumbnail-empty');
      emptyThumb.title = 'No snapshot stored for this event';
      emptyThumb.appendChild(createIcon('i-camera'));
      snapshotCell.appendChild(emptyThumb);
    }
    row.appendChild(snapshotCell);

    const timeCell = makeEl('td', 'cell-time');
    const timePrimary = makeEl('span', 'time-primary');
    if (log.alert && !log.acknowledged) {
      const dot = makeEl('span', 'unread-dot');
      dot.setAttribute('aria-label', 'Unacknowledged alert');
      timePrimary.appendChild(dot);
    }
    timePrimary.appendChild(document.createTextNode(formatClockTime(log.createdAt)));
    timePrimary.title = `${formatLogShort(log.createdAt)} · ${formatRelative(log.createdAt)} (local time)`;
    const timeSecondary = makeEl('span', 'time-secondary', `${formatRelative(log.createdAt)} · ${log.trigger === 'auto' ? 'AUTO' : 'MANUAL'}`);
    timeCell.append(timePrimary, timeSecondary);
    row.appendChild(timeCell);

    const engineCell = document.createElement('td');
    const enginePill = makeEl('span', 'engine-pill');
    const providerInfo = PROVIDERS[log.engine];
    const legacyInfo = ENGINES[log.engineMode] || ENGINES[log.engine];
    const pillClass = log.model && providerInfo
      ? providerInfo.pill
      : (legacyInfo && legacyInfo.pill ? legacyInfo.pill : '');
    if (pillClass) enginePill.classList.add(pillClass);
    let engineText;
    if (log.model) {
      const modelShort = getModelShortLabel(log.engine, log.model);
      engineText = log.fallback ? `${modelShort} · fallback` : modelShort;
    } else if (log.fallback && log.engineMode === 'dual' && ENGINES[log.engine]) {
      engineText = `${ENGINES[log.engine].shortLabel} fallback`;
    } else {
      engineText = legacyInfo ? legacyInfo.shortLabel : 'Vision engine';
    }
    enginePill.appendChild(makeEl('span', 'engine-pill-text', engineText));
    enginePill.title = `${getEngineLabel(log)}${log.model ? ` (${log.model})` : ''}${log.fallback ? ' - fallback used' : ''}${log.engineNote ? ` — ${log.engineNote}` : ''}`;
    engineCell.appendChild(enginePill);
    row.appendChild(engineCell);

    const speciesCell = makeEl('td', 'species-cell');
    const speciesName = makeEl('strong', analysis.animal_detected ? '' : 'is-empty', analysis.species);
    speciesName.title = analysis.species;
    const countPill = makeEl('span', `species-count${analysis.animal_detected ? ' has-animal' : ''}`);
    countPill.appendChild(createIcon('i-paw'));
    countPill.appendChild(document.createTextNode(analysis.animal_detected ? `Count ${analysis.count}` : 'No animal'));
    speciesCell.append(speciesName, countPill);
    row.appendChild(speciesCell);

    const behaviorCell = makeEl('td', 'behavior-cell');
    const behaviorPrimary = makeEl('span', 'behavior-primary', analysis.behavior);
    behaviorPrimary.title = analysis.behavior;
    const behaviorSecondary = makeEl('span', 'behavior-secondary');
    behaviorSecondary.appendChild(createIcon('i-compass'));
    const movementText = analysis.animal_detected ? analysis.movement_direction : 'No movement';
    behaviorSecondary.appendChild(document.createTextNode(movementText));
    behaviorSecondary.title = `Movement: ${movementText}`;
    behaviorCell.append(behaviorPrimary, behaviorSecondary);
    row.appendChild(behaviorCell);

    const statusCell = document.createElement('td');
    const statusRow = makeEl('div', 'event-status-row');
    const fireBadge = makeEl('span', 'event-badge');
    if (analysis.fire_or_smoke_detected) {
      if (analysis.fire_severity === 'CRITICAL') {
        fireBadge.classList.add('event-badge--critical');
        fireBadge.textContent = 'FIRE CRITICAL';
      } else {
        fireBadge.classList.add('event-badge--fire');
        fireBadge.textContent = 'FIRE LOW';
      }
    } else {
      fireBadge.classList.add('event-badge--muted');
      fireBadge.textContent = 'NO FIRE';
    }
    const threatBadge = makeEl('span', 'event-badge', `THREAT ${analysis.threat_level}`);
    if (analysis.threat_level === 'EMERGENCY') threatBadge.classList.add('event-badge--critical');
    else if (analysis.threat_level === 'CAUTION') threatBadge.classList.add('event-badge--caution');
    else threatBadge.classList.add('event-badge--normal');
    statusRow.append(fireBadge, threatBadge);
    statusCell.appendChild(statusRow);
    row.appendChild(statusCell);

    const dispatchCell = makeEl('td', 'dispatch-cell');
    dispatchCell.appendChild(makeEl('span', `dispatch-note${log.alert ? ' is-alert' : ''}`, log.dispatch));
    if (log.alert && !log.acknowledged) {
      const actions = makeEl('div', 'dispatch-actions');
      const flag = makeEl('span', 'dispatch-flag');
      flag.appendChild(createIcon('i-alert'));
      flag.appendChild(document.createTextNode('UNACKNOWLEDGED'));
      const ackBtn = makeEl('button', 'text-button', 'Acknowledge alert');
      ackBtn.type = 'button';
      ackBtn.dataset.action = 'acknowledge';
      ackBtn.dataset.logId = log.id;
      ackBtn.setAttribute('aria-label', `Acknowledge emergency alert from ${formatLogShort(log.createdAt)}`);
      actions.append(flag, ackBtn);
      dispatchCell.appendChild(actions);
    }
    row.appendChild(dispatchCell);
    return row;
  }

  function updateAlertBanner(logs, pendingAlerts) {
    const unackCount = pendingAlerts.length;
    dom.alertBadge.hidden = unackCount === 0;
    dom.alertBadge.textContent = unackCount > 99 ? '99+' : String(unackCount);
    dom.alertBellBtn.classList.toggle('has-alerts', unackCount > 0);
    dom.alertBellBtn.title = unackCount
      ? `${unackCount} unacknowledged emergency alert${unackCount === 1 ? '' : 's'}`
      : 'Event ledger';
    dom.alertBellBtn.setAttribute('aria-label', unackCount
      ? `Open emergency alerts, ${unackCount} unacknowledged`
      : 'Open event ledger');

    if (unackCount > 0) {
      dom.unreadSummary.textContent = `${unackCount} unacknowledged emergency alert${unackCount === 1 ? '' : 's'} require${unackCount === 1 ? 's' : ''} review`;
      dom.unreadSummary.classList.add('has-alerts');
    } else {
      dom.unreadSummary.textContent = 'No unacknowledged emergency alerts';
      dom.unreadSummary.classList.remove('has-alerts');
    }

    if (unackCount === 0) {
      dom.emergencyBanner.hidden = true;
      delete dom.acknowledgeAlertBtn.dataset.logId;
      delete dom.reviewIncidentBtn.dataset.logId;
      dom.acknowledgeAlertBtn.disabled = false;
      return;
    }

    const log = pendingAlerts[0];
    const analysis = log.analysis;
    dom.emergencyBanner.hidden = false;
    dom.emergencySeverity.textContent = analysis.fire_or_smoke_detected ? analysis.fire_severity : analysis.threat_level;
    dom.emergencyTitle.textContent = analysis.fire_or_smoke_detected
      ? (analysis.fire_severity === 'CRITICAL' ? 'Critical wildfire signature detected' : 'Smoke or fire signature detected')
      : 'Critical threat level detected';
    const metaParts = [
      formatRelative(log.createdAt),
      getEngineLabel(log),
      analysis.fire_or_smoke_detected ? `Fire ${analysis.fire_severity}` : `Threat ${analysis.threat_level}`
    ];
    if (analysis.animal_detected) metaParts.push(`${analysis.species} ×${analysis.count}`);
    metaParts.push(unackCount === 1 ? '1 alert pending' : `${unackCount} alerts pending`);
    dom.emergencyMeta.textContent = metaParts.join(' · ');
    dom.emergencySummary.textContent = analysis.ranger_summary;
    dom.acknowledgeAlertBtn.dataset.logId = log.id;
    dom.reviewIncidentBtn.dataset.logId = log.id;
    dom.acknowledgeAlertBtn.disabled = false;
  }

  function refreshLogUI() {
    state.logs = pruneLogs(state.logs);
    const logs = state.logs;
    const now = Date.now();
    const dayAgo = now - DAY_MS;
    const twoDaysAgo = now - (2 * DAY_MS);
    const createdAt = (log) => new Date(log.createdAt).getTime();
    const recent = logs.filter((log) => {
      const stamp = createdAt(log);
      return stamp >= dayAgo && stamp <= now + 60000;
    });
    const previous = logs.filter((log) => {
      const stamp = createdAt(log);
      return stamp >= twoDaysAgo && stamp < dayAgo;
    });
    const pendingAlerts = logs.filter((log) => log.alert && !log.acknowledged);
    const fireLogs = logs.filter((log) => log.alert);
    const wildlifeLogs = logs.filter((log) => log.analysis.animal_detected);
    const recentWildlife = recent.filter((log) => log.analysis.animal_detected);
    const previousWildlife = previous.filter((log) => log.analysis.animal_detected);
    const recentFire = recent.filter((log) => log.alert);
    const recentCriticalFire = recentFire.filter((log) => log.analysis.fire_or_smoke_detected
      && (log.analysis.fire_severity === 'CRITICAL' || log.analysis.threat_level === 'EMERGENCY'));
    const animalTotal = recentWildlife.reduce((total, log) => total + log.analysis.count, 0);

    dom.kpiScans.textContent = String(recent.length);
    dom.kpiScansNote.textContent = recent.length > 0
      ? `${logs.length} retained in the 7-day ledger`
      : (logs.length ? 'No scans in the last 24 hours' : 'No vision scans logged');

    dom.kpiWildlife.textContent = String(recentWildlife.length);
    dom.kpiWildlifeNote.textContent = recentWildlife.length > 0
      ? `${animalTotal} individual${animalTotal === 1 ? '' : 's'} across ${recentWildlife.length} scan${recentWildlife.length === 1 ? '' : 's'}`
      : 'No wildlife confirmed';
    dom.kpiWildlifeTrend.textContent = percentTrend(recentWildlife.length, previousWildlife.length);
    dom.kpiWildlifeTrend.title = 'Wildlife sightings compared with the previous 24 hours';

    dom.kpiFire.textContent = String(recentFire.length);
    if (recentCriticalFire.length > 0) {
      dom.kpiFireNote.textContent = `${recentCriticalFire.length} critical fire signature${recentCriticalFire.length === 1 ? '' : 's'}`;
    } else if (recentFire.length > 0) {
      dom.kpiFireNote.textContent = `${recentFire.length} smoke / fire signature${recentFire.length === 1 ? '' : 's'} detected`;
    } else {
      dom.kpiFireNote.textContent = 'No signatures detected';
    }
    dom.kpiFireDot.classList.toggle('is-alert', recentFire.length > 0);
    dom.kpiFireCard.classList.toggle('is-alert', recentCriticalFire.length > 0 || (pendingAlerts.length > 0 && recentFire.length > 0));

    dom.kpiRangers.textContent = String(RANGERS.length);
    dom.kpiRangersNote.textContent = RANGERS.map((ranger) => ranger.name.replace(/^Ranger\s+/i, '')).join(', ');

    dom.filterAllCount.textContent = String(logs.length);
    dom.filterFireCount.textContent = String(fireLogs.length);
    dom.filterWildlifeCount.textContent = String(wildlifeLogs.length);
    dom.filterButtons.forEach((button) => {
      const isActive = button.dataset.filter === state.filter;
      button.classList.toggle('is-active', isActive);
      button.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    dom.logCountLabel.textContent = `${logs.length} retained event${logs.length === 1 ? '' : 's'}`;
    dom.footerLogCount.textContent = String(logs.length);
    updateSyncIndicatorUI();
    updateAlertBanner(logs, pendingAlerts);

    const visible = getFilteredLogs();
    dom.logTableBody.textContent = '';
    if (visible.length > 0) {
      const fragment = document.createDocumentFragment();
      for (const log of visible) fragment.appendChild(buildLogRow(log));
      dom.logTableBody.appendChild(fragment);
    }
    const showEmpty = visible.length === 0;
    dom.eventLogTable.hidden = showEmpty;
    dom.logEmptyState.hidden = !showEmpty;
    if (showEmpty) {
      const heading = dom.logEmptyState.querySelector('h3');
      const copy = dom.logEmptyState.querySelector('p');
      if (heading && copy) {
        if (logs.length === 0) {
          heading.textContent = 'No events in this view';
          copy.textContent = 'Run a scan from the Live Camera Node. New detections will appear here instantly.';
        } else if (state.filter === 'fire') {
          heading.textContent = 'No fire or emergency events';
          copy.textContent = 'No smoke, fire, or critical threat signatures are stored in the current retention window.';
        } else if (state.filter === 'wildlife') {
          heading.textContent = 'No wildlife sightings yet';
          copy.textContent = 'No stored scan has confirmed an animal in the current retention window.';
        } else {
          heading.textContent = 'No events in this view';
          copy.textContent = 'Run a scan from the Live Camera Node. New detections will appear here instantly.';
        }
      }
    }
  }

  function acknowledgeLogById(logId) {
    const log = findLogById(logId);
    if (!log || !log.alert) return false;
    if (log.acknowledged) {
      showToast('Alert already acknowledged', 'This emergency event has already been reviewed.', 'info', 2600);
      return false;
    }
    log.acknowledged = true;
    logsMutationVersion += 1;
    persistLogs();
    refreshLogUI();
    showToast('Emergency alert acknowledged', `Alert from ${formatLogShort(log.createdAt)} marked as reviewed.`, 'success', 3200);
    announce('Emergency alert acknowledged.');
    if (API_BASE) void requestSync('ack');
    return true;
  }

  function handleReviewIncident() {
    const stored = dom.reviewIncidentBtn.dataset.logId ? findLogById(dom.reviewIncidentBtn.dataset.logId) : null;
    const log = stored && stored.alert && !stored.acknowledged ? stored : latestPendingAlert();
    if (!log) return;
    switchView('portal', { scrollToLog: true, focusLogId: log.id });
  }

  function handleAcknowledgeLatest() {
    const stored = dom.acknowledgeAlertBtn.dataset.logId ? findLogById(dom.acknowledgeAlertBtn.dataset.logId) : null;
    const log = stored && stored.alert && !stored.acknowledged ? stored : latestPendingAlert();
    if (!log) return;
    acknowledgeLogById(log.id);
  }

  function handleLogTableClick(event) {
    const target = event.target instanceof Element ? event.target.closest('button[data-action]') : null;
    if (!target) return;
    const action = target.dataset.action;
    if (action === 'snapshot') {
      const row = target.closest('tr[data-log-id]');
      const log = row ? findLogById(row.dataset.logId) : null;
      if (log) openLightbox(log, target);
      return;
    }
    if (action === 'acknowledge') {
      const row = target.closest('tr[data-log-id]');
      const logId = target.dataset.logId || (row ? row.dataset.logId : '');
      if (!logId) return;
      target.disabled = true;
      const acknowledged = acknowledgeLogById(logId);
      if (!acknowledged && target.isConnected) target.disabled = false;
    }
  }

  function openLightbox(log, trigger) {
    if (!log || !isSafeSnapshot(log.snapshot)) return;
    closeLightbox(false);
    const overlay = document.createElement('div');
    overlay.className = 'image-lightbox';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', `Event snapshot from ${formatLogShort(log.createdAt)}`);
    const image = document.createElement('img');
    image.src = log.snapshot;
    image.alt = `Surveillance snapshot at ${formatLogShort(log.createdAt)}: ${log.analysis.species}`;
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'icon-button lightbox-close';
    closeBtn.setAttribute('aria-label', 'Close snapshot preview');
    closeBtn.appendChild(createIcon('i-close'));
    overlay.append(image, closeBtn);
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) closeLightbox();
    });
    closeBtn.addEventListener('click', () => closeLightbox());
    document.body.appendChild(overlay);
    lightboxState = {
      overlay,
      closeBtn,
      lastFocused: trigger && trigger.isConnected ? trigger : document.activeElement
    };
    window.setTimeout(() => {
      if (lightboxState && lightboxState.closeBtn) lightboxState.closeBtn.focus();
    }, 20);
    announce('Snapshot preview opened. Press Escape to close.');
  }

  function closeLightbox(restoreFocus = true) {
    if (!lightboxState) return;
    const { overlay, lastFocused } = lightboxState;
    lightboxState = null;
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    if (restoreFocus && lastFocused && lastFocused.isConnected && typeof lastFocused.focus === 'function') {
      lastFocused.focus();
    }
  }

  function trapLightboxFocus(event) {
    if (!lightboxState || event.key !== 'Tab') return;
    event.preventDefault();
    if (lightboxState.closeBtn) lightboxState.closeBtn.focus();
  }

  function openApiModal() {
    if (state.modalOpen) return;
    state.lastFocusedBeforeModal = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.modalOpen = true;
    dom.geminiKeyInput.value = state.keys.gemini;
    dom.nvidiaKeyInput.value = state.keys.nvidia;
    dom.proxyUrlInput.value = state.keys.proxy;
    dom.apiModal.hidden = false;
    applyKeyIndicatorsUI();
    window.setTimeout(() => {
      if (!state.modalOpen) return;
      let target = dom.geminiKeyInput;
      if (state.keys.gemini) target = state.keys.nvidia ? (state.keys.proxy ? dom.geminiKeyInput : dom.proxyUrlInput) : dom.nvidiaKeyInput;
      target.focus();
      if (target.value) target.select();
    }, 30);
  }

  function closeApiModal() {
    if (!state.modalOpen) return;
    state.modalOpen = false;
    dom.apiModal.hidden = true;
    dom.geminiKeyInput.value = '';
    dom.nvidiaKeyInput.value = '';
    dom.proxyUrlInput.value = '';
    const previous = state.lastFocusedBeforeModal;
    state.lastFocusedBeforeModal = null;
    if (previous && previous.isConnected && typeof previous.focus === 'function') previous.focus();
  }

  function trapModalFocus(event) {
    if (event.key !== 'Tab' || !state.modalOpen) return;
    const dialog = dom.apiModal.querySelector('.modal-dialog');
    if (!dialog) return;
    const focusables = Array.from(dialog.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'))
      .filter((element) => !element.disabled && !element.hidden && element.offsetParent !== null);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !dialog.contains(active)) {
        event.preventDefault();
        last.focus();
      }
    } else if (active === last || !dialog.contains(active)) {
      event.preventDefault();
      first.focus();
    }
  }

  function normalizeApiKeyInput(value, label) {
    const normalized = normalizeKeyValue(value);
    if (normalized && normalized.length < 10) {
      return { error: `${label} looks too short. Paste the full API key or leave the field empty to remove it.` };
    }
    return { value: normalized };
  }

  function isValidProxyValue(value) {
    if (!value) return true;
    const sample = value
      .replace(/\{url\}/g, encodeURIComponent(NVIDIA_CHAT_ENDPOINT))
      .replace(/%s/g, encodeURIComponent(NVIDIA_CHAT_ENDPOINT));
    try {
      const parsed = new URL(sample);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch (error) {
      return false;
    }
  }

  function handleApiFormSubmit(event) {
    if (event) event.preventDefault();
    const geminiResult = normalizeApiKeyInput(dom.geminiKeyInput.value, 'Gemini API key');
    if (geminiResult.error) {
      showToast('Check Gemini key', geminiResult.error, 'error', 4600);
      dom.geminiKeyInput.focus();
      dom.geminiKeyInput.select();
      return;
    }
    const nvidiaResult = normalizeApiKeyInput(dom.nvidiaKeyInput.value, 'NVIDIA API key');
    if (nvidiaResult.error) {
      showToast('Check NVIDIA key', nvidiaResult.error, 'error', 4600);
      dom.nvidiaKeyInput.focus();
      dom.nvidiaKeyInput.select();
      return;
    }
    const proxy = normalizeProxyValue(dom.proxyUrlInput.value);
    if (!isValidProxyValue(proxy)) {
      showToast('Check proxy URL', 'Enter a full http(s) URL or a template containing {url} or %s.', 'error', 4800);
      dom.proxyUrlInput.focus();
      dom.proxyUrlInput.select();
      return;
    }
    const keysChanged = state.keys.gemini !== geminiResult.value || state.keys.nvidia !== nvidiaResult.value;
    state.keys = { gemini: geminiResult.value, nvidia: nvidiaResult.value, proxy };
    const saved = writeStorage(STORAGE.keys, JSON.stringify(state.keys));
    if (keysChanged) resetModelCatalog();
    applyKeyIndicatorsUI();
    closeApiModal();
    const missing = getMissingKeys();
    if (!saved) {
      showToast('Keys kept for this session', 'Local storage is unavailable, so these API keys will be forgotten when the tab closes.', 'warning', 5600);
    } else if (missing.length) {
      showToast('API configuration saved', `Still needed: ${formatList(missing)}.`, 'info', 3800);
    } else {
      showToast('API configuration saved', 'Models load automatically from your keys; auto-fallback is enabled.', 'success', 4200);
    }
    announce('API configuration saved.');
    void refreshModelCatalog();
  }

  function handleClearKeysClick() {
    state.keys = { gemini: '', nvidia: '', proxy: '' };
    const cleared = writeStorage(STORAGE.keys, JSON.stringify(state.keys));
    resetModelCatalog();
    dom.geminiKeyInput.value = '';
    dom.nvidiaKeyInput.value = '';
    dom.proxyUrlInput.value = '';
    applyKeyIndicatorsUI();
    applySettingsUI();
    showToast(
      cleared ? 'Saved keys cleared' : 'Session keys cleared',
      cleared ? 'API keys and the proxy URL were removed from this browser.' : 'Local storage is unavailable; keys were cleared from this session only.',
      'info',
      3400
    );
    dom.geminiKeyInput.focus();
    announce('Saved API keys cleared.');
  }

  function exportLogsReport() {
    if (!state.logs.length) {
      showToast('Nothing to export', 'Run a vision scan to add events to the ledger before exporting.', 'warning', 3600);
      return;
    }
    const stamp = new Date();
    const fileName = `canopy-sentinel-report-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.json`;
    const report = {
      app: 'Canopy Sentinel',
      exportVersion: 1,
      exportedAt: stamp.toISOString(),
      retentionDays: 7,
      maxEvents: MAX_LOGS,
      archive: {
        mode: API_BASE ? 'atlas-sync' : 'local-cache',
        syncStatus: state.syncStatus,
        lastSyncAt: state.lastSyncAt ? new Date(state.lastSyncAt).toISOString() : null
      },
      count: state.logs.length,
      events: state.logs.map((log) => ({
        id: log.id,
        createdAt: log.createdAt,
        engine: log.engine,
        engineMode: log.engineMode,
        model: log.model || '',
        fallback: log.fallback,
        engineNote: log.engineNote,
        trigger: log.trigger,
        source: log.source,
        motionScore: log.motionScore,
        alert: log.alert,
        acknowledged: log.acknowledged,
        dispatch: log.dispatch,
        analysis: log.analysis,
        snapshot: log.snapshot
      }))
    };
    let blob;
    try {
      blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    } catch (error) {
      showToast('Export failed', 'The report could not be prepared in this browser.', 'error', 4200);
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    try {
      link.click();
    } catch (error) {
      void error;
    }
    window.setTimeout(() => {
      if (link.parentNode) link.parentNode.removeChild(link);
      URL.revokeObjectURL(url);
    }, 1500);
    showToast('Report exported', `${state.logs.length} event${state.logs.length === 1 ? '' : 's'} saved to ${fileName}.`, 'success', 3600);
    announce('JSON report exported.');
  }

  function updateClearButtonUI() {
    const label = dom.clearLogsBtn.querySelector('span');
    if (label) label.textContent = clearArmed ? 'Confirm clear' : 'Clear logs';
    dom.clearLogsBtn.classList.toggle('is-armed', clearArmed);
    dom.clearLogsBtn.setAttribute('aria-label', clearArmed
      ? 'Confirm clearing all surveillance events'
      : 'Clear all surveillance events');
    dom.clearLogsBtn.title = clearArmed ? 'Click again within 5 seconds to clear all events' : 'Clear all surveillance events';
  }

  function disarmClearLogs() {
    if (clearArmedTimer) {
      window.clearTimeout(clearArmedTimer);
      clearArmedTimer = null;
    }
    if (!clearArmed) return;
    clearArmed = false;
    updateClearButtonUI();
  }

  function handleClearLogsClick() {
    const hasPendingClear = Boolean(readStoredJson(STORAGE.pendingClear));
    if (!state.logs.length && !(API_BASE && hasPendingClear)) {
      showToast('Event log already empty', 'There are no retained events to clear.', 'info', 3000);
      return;
    }
    if (!clearArmed) {
      clearArmed = true;
      updateClearButtonUI();
      if (clearArmedTimer) window.clearTimeout(clearArmedTimer);
      clearArmedTimer = window.setTimeout(() => {
        clearArmed = false;
        clearArmedTimer = null;
        updateClearButtonUI();
      }, 5000);
      announce('Press clear logs again within five seconds to confirm.');
      return;
    }
    if (clearArmedTimer) {
      window.clearTimeout(clearArmedTimer);
      clearArmedTimer = null;
    }
    clearArmed = false;
    updateClearButtonUI();
    closeLightbox(false);
    state.logs = [];
    logsMutationVersion += 1;
    persistLogs();
    let queued = false;
    if (API_BASE) {
      queued = writeStorage(STORAGE.pendingClear, JSON.stringify({ requestedAt: Date.now() }));
      syncedIds.clear();
      ackedIds.clear();
      if (queued) {
        void requestSync('clear');
      }
    }
    refreshLogUI();
    let message;
    if (!API_BASE) message = 'Local event cache cleared.';
    else if (queued) message = 'Local cache cleared. Atlas archive clear queued.';
    else message = 'Local cache cleared, but the Atlas clear could not be queued because browser storage is unavailable.';
    showToast('Surveillance log cleared', message, !API_BASE || queued ? 'success' : 'warning', 3800);
    announce('Surveillance event log cleared.');
  }

  function handleDocumentKeydown(event) {
    if (event.key === 'Escape') {
      if (lightboxState) {
        event.preventDefault();
        closeLightbox();
        return;
      }
      if (state.modalOpen) {
        event.preventDefault();
        closeApiModal();
        return;
      }
      if (clearArmed) disarmClearLogs();
      return;
    }
    if (event.key === 'Tab') {
      if (lightboxState) {
        trapLightboxFocus(event);
        return;
      }
      if (state.modalOpen) trapModalFocus(event);
    }
  }

  function bindFeedDropZone() {
    const stage = dom.feedStage;
    let dragDepth = 0;
    const hasFiles = (event) => {
      const transfer = event.dataTransfer;
      return Boolean(transfer && Array.from(transfer.types || []).includes('Files'));
    };
    const clearDrag = () => {
      dragDepth = 0;
      stage.classList.remove('is-dragging');
    };
    stage.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      stage.classList.add('is-dragging');
    });
    stage.addEventListener('dragover', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      stage.classList.add('is-dragging');
    });
    stage.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0 || !stage.contains(event.relatedTarget)) clearDrag();
    });
    stage.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      clearDrag();
      const files = event.dataTransfer && event.dataTransfer.files ? Array.from(event.dataTransfer.files) : [];
      if (files.length) handleImageFile(files[0]);
    });
  }

  function bindEvents() {
    dom.viewTabs.forEach((tab) => {
      tab.addEventListener('click', () => switchView(tab.dataset.view, { scrollTop: true }));
      tab.addEventListener('keydown', handleViewTabKeydown);
    });
    dom.alertBellBtn.addEventListener('click', () => {
      const pending = latestPendingAlert();
      switchView('portal', pending ? { scrollToLog: true, focusLogId: pending.id } : { scrollToLog: true });
    });
    dom.settingsBtn.addEventListener('click', openApiModal);
    dom.openKeysInline.addEventListener('click', openApiModal);
    dom.apiModalClose.addEventListener('click', closeApiModal);
    dom.apiModalBackdrop.addEventListener('click', closeApiModal);
    dom.cancelKeysBtn.addEventListener('click', closeApiModal);
    dom.apiForm.addEventListener('submit', handleApiFormSubmit);
    dom.clearKeysBtn.addEventListener('click', handleClearKeysClick);
    dom.cameraBtn.addEventListener('click', () => { void startCamera(); });
    dom.uploadBtn.addEventListener('click', () => dom.imageInput.click());
    dom.imageInput.addEventListener('change', () => {
      const file = dom.imageInput.files && dom.imageInput.files[0];
      dom.imageInput.value = '';
      if (file) handleImageFile(file);
    });
    dom.analyzeBtn.addEventListener('click', handleAnalyzeClick);
    dom.copyJsonBtn.addEventListener('click', () => { void copyJsonToClipboard(); });
    dom.autoToggle.addEventListener('change', () => {
      state.settings.auto = dom.autoToggle.checked;
      if (!state.settings.auto) state.autoTriggerLatched = false;
      persistSettings();
      applySettingsUI();
      announce(state.settings.auto ? 'Auto surveillance armed.' : 'Auto surveillance disabled.');
    });
    dom.sensitivityRange.addEventListener('input', () => {
      state.settings.sensitivity = clampInt(dom.sensitivityRange.value, 0, 100, 65);
      applySettingsUI();
      updateMotionUI();
    });
    dom.sensitivityRange.addEventListener('change', () => {
      persistSettings();
    });
    dom.engineSelect.addEventListener('change', () => {
      const next = normalizeModelSelection(dom.engineSelect.value, '');
      state.settings.model = next;
      persistSettings();
      applySettingsUI();
      applyKeyIndicatorsUI();
      const parsed = parseModelSelection(next);
      if (parsed.provider !== 'auto') {
        const keyField = parsed.provider === 'gemini' ? 'gemini' : 'nvidia';
        if (!state.keys[keyField]) {
          showToast(`${PROVIDERS[parsed.provider].label} key needed`, `Add ${PROVIDERS[parsed.provider].missingLabel} to run ${getModelShortLabel(parsed.provider, parsed.id)}. Auto-fallback uses other available models meanwhile.`, 'warning', 4400);
        }
      }
      announce(`${getSelectionLabel(next)} selected.`);
    });
    dom.refreshModelsBtn.addEventListener('click', () => {
      void refreshModelCatalog({ notify: true });
    });
    dom.filterButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const nextFilter = button.dataset.filter;
        if (!['all', 'fire', 'wildlife'].includes(nextFilter) || state.filter === nextFilter) return;
        state.filter = nextFilter;
        refreshLogUI();
      });
    });
    dom.logTableBody.addEventListener('click', handleLogTableClick);
    dom.exportBtn.addEventListener('click', exportLogsReport);
    dom.clearLogsBtn.addEventListener('click', handleClearLogsClick);
    dom.emptyGoCameraBtn.addEventListener('click', () => {
      switchView('camera', { scrollTop: true });
      window.setTimeout(() => {
        if (state.view === 'camera' && typeof dom.cameraBtn.focus === 'function') {
          dom.cameraBtn.focus({ preventScroll: true });
        }
      }, 80);
    });
    dom.reviewIncidentBtn.addEventListener('click', handleReviewIncident);
    dom.acknowledgeAlertBtn.addEventListener('click', handleAcknowledgeLatest);
    document.addEventListener('keydown', handleDocumentKeydown);
    window.addEventListener('online', () => {
      if (API_BASE) void requestSync('retry');
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      updateClock();
      if (state.view === 'portal') refreshLogUI();
    });
    bindFeedDropZone();
  }

  function runMaintenanceTick() {
    const before = state.logs.length;
    state.logs = pruneLogs(state.logs);
    if (state.logs.length !== before) {
      logsMutationVersion += 1;
      persistLogs();
      refreshLogUI();
    }
  }

  function init() {
    updateClock();
    window.setInterval(updateClock, 1000);
    renderModelSelect();
    bindEvents();
    syncAllControlUI();
    resetTelemetryUI();
    updateClearButtonUI();
    updateSyncIndicatorUI();
    refreshLogUI();
    renderOverlay();
    window.setInterval(runMotionTick, MOTION_INTERVAL_MS);
    window.setInterval(runMaintenanceTick, 60000);
    if (state.keys.gemini || state.keys.nvidia) {
      void refreshModelCatalog();
    }
    if (API_BASE) {
      void requestSync('init');
    }
  }

  init();
})();
