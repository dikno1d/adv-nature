(() => {
  'use strict';

  const STORAGE = Object.freeze({
    keys: 'canopySentinel.apiKeys.v1',
    settings: 'canopySentinel.settings.v1',
    logs: 'canopySentinel.logs.v1'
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

  const GEMINI_MODEL = 'gemini-3.8-flash';
  const NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
  const NVIDIA_ENDPOINT = 'https://integrate.api.nvidia.com/v1/chat/completions';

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
      hint: 'Runs both and escalates findings',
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
    cooldownNote: $('cooldownNote'),
    autoToggle: $('autoToggle'),
    autoStatus: $('autoStatus'),
    sensitivityRange: $('sensitivityRange'),
    sensitivityValue: $('sensitivityValue'),
    motionThresholdLabel: $('motionThresholdLabel'),
    cooldownInput: $('cooldownInput'),
    engineSelect: $('engineSelect'),
    engineHint: $('engineHint'),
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
    cooldownUntil: 0,
    isAnalyzing: false,
    modalOpen: false,
    lastFocusedBeforeModal: null,
    audioContext: null,
    alertNodes: [],
    storageQuotaWarned: false,
    storageUnavailableWarned: false,
    lastKpiRefresh: 0,
    hasTelemetry: false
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
      engine: Object.prototype.hasOwnProperty.call(ENGINES, source.engine) ? source.engine : 'gemini',
      sensitivity: clampInt(source.sensitivity, 0, 100, 65),
      cooldown: clampInt(source.cooldown, 0, 600, 30),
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

  function sanitizeStoredLog(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const rawDate = new Date(raw.createdAt);
    const createdAtMs = Number.isNaN(rawDate.getTime()) ? Date.now() : rawDate.getTime();
    const analysis = normalizeAnalysis(raw.analysis);
    const alert = Boolean(analysis.fire_or_smoke_detected || analysis.threat_level === 'EMERGENCY');
    const engine = Object.prototype.hasOwnProperty.call(ENGINES, raw.engine) ? raw.engine : 'gemini';
    const engineMode = Object.prototype.hasOwnProperty.call(ENGINES, raw.engineMode) ? raw.engineMode : engine;
    const safeId = cleanText(raw.id, '', 100).replace(/[^a-zA-Z0-9_-]/g, '');
    const snapshot = typeof raw.snapshot === 'string' && raw.snapshot.startsWith('data:image/') ? raw.snapshot : '';
    return {
      id: safeId || createId('evt', createdAtMs),
      createdAt: new Date(createdAtMs).toISOString(),
      engine,
      engineMode,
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
    const base = ENGINES[log.engine] ? ENGINES[log.engine].label : 'Vision engine';
    if (log.fallback && log.engineMode === 'dual' && log.engine !== 'dual') return `${base} (fallback)`;
    return base;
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
      engine: state.settings.engine,
      sensitivity: state.settings.sensitivity,
      cooldown: state.settings.cooldown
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

  function getMissingKeys(engine = state.settings.engine) {
    const missing = [];
    if ((engine === 'gemini' || engine === 'dual') && !state.keys.gemini) missing.push('Gemini API key');
    if ((engine === 'nvidia' || engine === 'dual') && !state.keys.nvidia) missing.push('NVIDIA API key');
    return missing;
  }

  function formatList(items) {
    if (items.length <= 1) return items[0] || '';
    if (items.length === 2) return `${items[0]} and ${items[1]}`;
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
  }

  function getCooldownRemaining(now = Date.now()) {
    if (!state.cooldownUntil) return 0;
    return Math.max(0, Math.ceil((state.cooldownUntil - now) / 1000));
  }

  function getMotionThreshold() {
    return Math.max(0.15, 1.8 - state.settings.sensitivity * 0.016);
  }

  function getPixelThreshold() {
    return 50 - state.settings.sensitivity * 0.35;
  }

  function updateCooldownUI(now = Date.now()) {
    const remaining = getCooldownRemaining(now);
    let note = 'Cooldown clear · ready';
    let tone = 'is-ready';
    if (state.isAnalyzing) {
      note = 'Analysis running in browser';
      tone = 'is-cooling';
    } else if (!state.sourceReady) {
      note = 'Awaiting visual feed';
      tone = '';
    } else if (remaining > 0) {
      note = `Next API scan in ${remaining}s`;
      tone = 'is-cooling';
    } else if (getMissingKeys().length) {
      note = 'API keys required to scan';
      tone = '';
    } else if (state.settings.auto) {
      note = 'Cooldown clear · auto armed';
    } else {
      note = 'Cooldown clear · ready';
    }
    dom.cooldownNote.textContent = note;
    dom.cooldownNote.className = tone ? `cooldown-note ${tone}` : 'cooldown-note';
    dom.analyzeBtn.disabled = !state.sourceReady || state.isAnalyzing || remaining > 0;
  }

  function updateAutoStatus(now = Date.now()) {
    const auto = state.settings.auto;
    let text = 'Off · motion-gated API scans';
    let tone = '';
    if (auto) {
      if (!state.sourceReady) {
        text = 'Armed · waiting for visual feed';
      } else if (state.isAnalyzing) {
        text = `Motion trigger · analyzing${state.settings.engine === 'dual' ? ' with both engines' : ''}`;
        tone = 'is-live';
      } else {
        const missing = getMissingKeys();
        const remaining = getCooldownRemaining(now);
        const threshold = getMotionThreshold();
        if (missing.length) {
          text = 'Paused · configure API keys';
          tone = 'is-warn';
        } else if (remaining > 0) {
          text = state.motionScore >= threshold
            ? `Motion held · API cooldown ${remaining}s`
            : `Armed · API cooldown ${remaining}s`;
        } else if (state.motionScore >= threshold) {
          text = `Motion ${dom.stageMotion.textContent} · trigger ready`;
          tone = 'is-live';
        } else {
          text = 'Watching · static frames stay local';
        }
      }
    }
    dom.autoStatus.textContent = text;
    dom.autoStatus.className = tone ? `control-hint ${tone}` : 'control-hint';
  }

  function applySettingsUI(now = Date.now()) {
    const auto = state.settings.auto;
    dom.autoToggle.checked = auto;
    dom.sensitivityRange.value = String(state.settings.sensitivity);
    dom.sensitivityValue.textContent = String(state.settings.sensitivity);
    dom.motionThresholdLabel.textContent = `Scan threshold ${getMotionThreshold().toFixed(1)}%`;
    dom.cooldownInput.value = String(state.settings.cooldown);
    dom.engineSelect.value = state.settings.engine;
    dom.engineHint.textContent = ENGINES[state.settings.engine].hint;
    dom.watchModeBadge.hidden = !auto;
    dom.stageAutoChip.hidden = !auto;
    dom.headingWatchState.textContent = auto ? 'AUTO 24/7' : 'MANUAL';
    dom.headingWatchState.classList.toggle('is-active', auto);
    updateCooldownUI(now);
    updateAutoStatus(now);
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
    updateCooldownUI();
    updateAutoStatus();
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
    updateCooldownUI();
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
    updateCooldownUI();
    updateAutoStatus();
  }

/* @@APPEND@@ */
})();
