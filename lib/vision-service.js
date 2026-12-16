'use strict';

const { cleanText, normalizeAnalysis } = require('./event-validation');

const AI_BRAND = 'Rangox AI';
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const NVIDIA_API_BASE = 'https://integrate.api.nvidia.com/v1';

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

const GEMINI_DEFAULT_MODELS = Object.freeze([
  'gemini-3.8-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
]);

const NVIDIA_DEFAULT_MODELS = Object.freeze([
  'nvidia/nemotron-3.5-super-vl-120b-a12b',
  'meta/llama-3.2-11b-vision-instruct',
  'meta/llama-3.2-90b-vision-instruct',
  'microsoft/phi-3.5-vision-instruct',
  'nvidia/llama-3.1-nemotron-nano-vl-8b-v1'
]);

const GEMINI_SKIP_PATTERN = /(?:embedding|embed|aqa|imagen|veo|tts|audio|live|(?:^|-)image(?:$|-))/i;
const NVIDIA_VISION_PATTERN = /(?:^|[/_-])(?:vl\d*|vision|multimodal|omni|llava|pixtral|internvl|paligemma|fuyu|kosmos|deplot|florence|cogvlm|vit|mllama|neva|vila)(?:$|[/_-])|(?:maverick|scout)|phi-?3\.5|phi-?4|gemma-?3|mistral-small-3|qwen.*(?:vl|omni)/i;
const MAX_IMAGE_CHARS = 4500000;

function createVisionError(message, status, code, publicMessage) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.publicMessage = publicMessage || message;
  return error;
}

function cleanKey(value) {
  return typeof value === 'string'
    ? value.trim().replace(/^bearer\s+/i, '').replace(/^['"`]+|['"`]+$/g, '').replace(/\s+/g, '')
    : '';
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
  throw new Error('The vision model returned invalid JSON.');
}

function isValidFrameImage(value) {
  if (typeof value !== 'string') return false;
  if (value.length < 16 || value.length > MAX_IMAGE_CHARS) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(value);
}

function normalizeFrameMimeType(value) {
  const type = String(value || '').trim().toLowerCase();
  if (['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(type)) {
    return type === 'image/jpg' ? 'image/jpeg' : type;
  }
  return 'image/jpeg';
}

function createVisionService(options = {}) {
  const getDb = options.getDb;
  const env = options.env || process.env;
  const fetchFn = options.fetchImpl || ((url, init) => globalThis.fetch(url, init));
  const nowFn = typeof options.now === 'function' ? options.now : Date.now;

  const keysTtlMs = Number(env.AI_KEYS_CACHE_MS) || 30000;
  const catalogTtlMs = Number(env.AI_CATALOG_TTL_MS) || 10 * 60 * 1000;
  const modelListTimeoutMs = Number(env.AI_MODEL_LIST_TIMEOUT_MS) || 8000;
  const requestTimeoutMs = Number(env.AI_REQUEST_TIMEOUT_MS) || 20000;
  const totalBudgetMs = Number(env.AI_TOTAL_BUDGET_MS) || 55000;
  const hedgeDelayMs = Number(env.AI_HEDGE_DELAY_MS) || 7000;
  const rateLimitCooldownMs = Number(env.AI_RATE_LIMIT_COOLDOWN_MS) || 60 * 1000;
  const unavailableCooldownMs = Number(env.AI_UNAVAILABLE_COOLDOWN_MS) || 10 * 60 * 1000;
  const errorCooldownMs = Number(env.AI_ERROR_COOLDOWN_MS) || 15 * 1000;
  const maxAttempts = Math.max(1, Number(env.AI_MAX_ATTEMPTS) || 256);
  const configDbName = env.AI_CONFIG_DB || 'biopulse';
  const configCollectionName = env.AI_CONFIG_COLLECTION || 'aiconfigs';
  const configDocKey = env.AI_CONFIG_KEY || 'default';

  let keysCache = { at: 0, value: null };
  let keysPromise = null;
  let catalog = {
    at: 0,
    gemini: GEMINI_DEFAULT_MODELS.slice(),
    nvidia: NVIDIA_DEFAULT_MODELS.slice()
  };
  let catalogPromise = null;
  const modelCooldowns = new Map();

  function cleanDetail(payload, rawText) {
    if (payload && typeof payload === 'object') {
      const direct = payload.error;
      if (direct && typeof direct === 'object' && direct.message) return String(direct.message);
      if (typeof direct === 'string') return direct;
      if (payload.detail && typeof payload.detail === 'object' && payload.detail.message) return String(payload.detail.message);
      if (typeof payload.detail === 'string') return payload.detail;
      if (typeof payload.message === 'string') return payload.message;
    }
    return String(rawText || '').replace(/\s+/g, ' ').slice(0, 200);
  }

  async function fetchJson(url, init, providerLabel, timeoutMs, externalSignal) {
    const controller = new AbortController();
    let abortReason = '';
    const timer = setTimeout(() => {
      abortReason = 'timeout';
      controller.abort();
    }, Math.max(1000, timeoutMs));
    const onExternalAbort = () => {
      if (!abortReason) abortReason = 'canceled';
      controller.abort();
    };
    if (externalSignal) {
      if (externalSignal.aborted) onExternalAbort();
      else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      let response;
      try {
        response = await fetchFn(url, { ...init, signal: controller.signal, cache: 'no-store' });
      } catch (error) {
        const aborted = Boolean(error && error.name === 'AbortError');
        const canceled = aborted && abortReason === 'canceled';
        const failure = new Error(`${providerLabel} ${canceled ? 'request canceled' : (aborted ? 'request timed out' : 'network request failed')}`);
        failure.isNetwork = true;
        failure.isTimeout = aborted && !canceled;
        failure.isCanceled = canceled;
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
        const failure = new Error(`${providerLabel} HTTP ${response.status}: ${cleanText(cleanDetail(payload, rawText), 'Request failed', 220)}`);
        failure.status = response.status;
        throw failure;
      }
      if (!payload || typeof payload !== 'object') {
        throw new Error(`${providerLabel} returned an invalid JSON response.`);
      }
      return payload;
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }

  async function loadConfigDoc(db) {
    const candidates = [];
    const ownCollection = env.AI_CONFIG_COLLECTION_OWN || 'aiconfigs';
    if (db && typeof db.collection === 'function') {
      candidates.push({ dbName: db.databaseName, collection: db.collection(ownCollection) });
    }
    if (db && db.client && typeof db.client.db === 'function') {
      const sharedName = configDbName || 'biopulse';
      if (!db.databaseName || sharedName !== db.databaseName) {
        candidates.push({ dbName: sharedName, collection: db.client.db(sharedName).collection(configCollectionName) });
      }
    }
    for (const candidate of candidates) {
      try {
        let doc = await candidate.collection.findOne({ key: configDocKey });
        if (!doc || (!cleanKey(doc.geminiKey) && !cleanKey(doc.nvidiaKey))) {
          const fallbackDoc = await candidate.collection.findOne({
            $or: [
              { geminiKey: { $type: 'string', $ne: '' } },
              { nvidiaKey: { $type: 'string', $ne: '' } }
            ]
          });
          if (fallbackDoc) doc = fallbackDoc;
        }
        if (doc && (cleanKey(doc.geminiKey) || cleanKey(doc.nvidiaKey))) return doc;
      } catch (error) {
        if (!error || error.code !== 26) {
          console.error(`[vision] AI config lookup failed in ${candidate.dbName}: ${error && error.message ? error.message : error}`);
        }
      }
    }
    return null;
  }

  async function loadKeys() {
    const now = nowFn();
    if (keysCache.value && now - keysCache.at < keysTtlMs) return keysCache.value;
    if (keysPromise) return keysPromise;
    keysPromise = (async () => {
      let geminiKey = '';
      let nvidiaKey = '';
      try {
        const db = typeof getDb === 'function' ? await getDb() : null;
        if (db) {
          const doc = await loadConfigDoc(db);
          if (doc) {
            geminiKey = cleanKey(doc.geminiKey);
            nvidiaKey = cleanKey(doc.nvidiaKey);
          }
        }
      } catch (error) {
        console.error(`[vision] Atlas AI config lookup failed: ${error && error.message ? error.message : error}`);
      }
      if (!geminiKey) geminiKey = cleanKey(env.GEMINI_API_KEY || env.GOOGLE_API_KEY);
      if (!nvidiaKey) nvidiaKey = cleanKey(env.NVIDIA_API_KEY);
      const value = { geminiKey, nvidiaKey };
      keysCache = { at: nowFn(), value };
      return value;
    })().finally(() => {
      keysPromise = null;
    });
    return keysPromise;
  }

  function orderModelIds(discovered, defaults) {
    const available = [];
    const availableSet = new Set();
    for (const raw of discovered) {
      const id = cleanText(raw, '', 160);
      if (!id || availableSet.has(id)) continue;
      availableSet.add(id);
      available.push(id);
    }
    const ordered = [];
    const seen = new Set();
    const add = (raw) => {
      const id = cleanText(raw, '', 160);
      if (!id || seen.has(id)) return;
      seen.add(id);
      ordered.push(id);
    };
    for (const id of defaults) {
      if (availableSet.has(id)) add(id);
    }
    for (const id of available) add(id);
    for (const id of defaults) add(id);
    return ordered;
  }

  async function fetchGeminiModelIds(key) {
    const ids = [];
    const seen = new Set();
    let pageToken = '';
    for (let page = 0; page < 20; page += 1) {
      const tokenQuery = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
      const url = `${GEMINI_API_BASE}/models?key=${encodeURIComponent(key)}&pageSize=1000${tokenQuery}`;
      const payload = await fetchJson(url, {
        method: 'GET',
        headers: { Accept: 'application/json' }
      }, 'Gemini', modelListTimeoutMs);
      const rawModels = Array.isArray(payload.models) ? payload.models : [];
      for (const model of rawModels) {
        if (!model || typeof model.name !== 'string') continue;
        const methods = Array.isArray(model.supportedGenerationMethods) ? model.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) continue;
        const id = model.name.replace(/^models\//, '').trim();
        if (!id || GEMINI_SKIP_PATTERN.test(id) || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }
      const nextToken = typeof payload.nextPageToken === 'string' ? payload.nextPageToken.trim() : '';
      if (!nextToken || nextToken === pageToken) break;
      pageToken = nextToken;
    }
    return ids;
  }

  async function fetchNvidiaModelIds(key) {
    const payload = await fetchJson(`${NVIDIA_API_BASE}/models`, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${key}`
      }
    }, 'NVIDIA', modelListTimeoutMs);
    const rawModels = Array.isArray(payload.data) ? payload.data : (Array.isArray(payload.models) ? payload.models : []);
    const ids = [];
    const seen = new Set();
    for (const model of rawModels) {
      const id = typeof model === 'string' ? model.trim() : (model && typeof model.id === 'string' ? model.id.trim() : '');
      if (!id || !NVIDIA_VISION_PATTERN.test(id) || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids.sort((a, b) => a.localeCompare(b));
  }

  function logCatalogError(providerLabel, error) {
    console.error(`[vision] ${providerLabel} model discovery failed: ${error && error.message ? error.message : error}`);
  }

  async function getCatalog(keys, options = {}) {
    const force = Boolean(options && options.force);
    if (!force && catalog.at && nowFn() - catalog.at < catalogTtlMs) return catalog;
    if (catalogPromise) return catalogPromise;
    catalogPromise = (async () => {
      const [geminiExtras, nvidiaExtras] = await Promise.all([
        keys.geminiKey
          ? fetchGeminiModelIds(keys.geminiKey).catch((error) => { logCatalogError('Gemini', error); return []; })
          : Promise.resolve([]),
        keys.nvidiaKey
          ? fetchNvidiaModelIds(keys.nvidiaKey).catch((error) => { logCatalogError('NVIDIA', error); return []; })
          : Promise.resolve([])
      ]);
      catalog = {
        at: nowFn(),
        gemini: orderModelIds(geminiExtras, GEMINI_DEFAULT_MODELS),
        nvidia: orderModelIds(nvidiaExtras, NVIDIA_DEFAULT_MODELS)
      };
      return catalog;
    })().finally(() => {
      catalogPromise = null;
    });
    return catalogPromise;
  }

  function promoteModel(modelCatalog, provider, id) {
    const list = modelCatalog && Array.isArray(modelCatalog[provider]) ? modelCatalog[provider] : null;
    if (!list) return;
    const index = list.indexOf(id);
    if (index > 0) {
      list.splice(index, 1);
      list.unshift(id);
    }
  }

  function removeUnavailableModel(modelCatalog, provider, id) {
    const list = modelCatalog && Array.isArray(modelCatalog[provider]) ? modelCatalog[provider] : null;
    if (!list || list.length <= 1) return;
    const index = list.indexOf(id);
    if (index !== -1) list.splice(index, 1);
  }

  function buildCandidates(modelCatalog, keys) {
    const lists = [];
    if (keys.geminiKey) {
      lists.push(modelCatalog.gemini.map((id) => ({ provider: 'gemini', id })));
    }
    if (keys.nvidiaKey) {
      lists.push(modelCatalog.nvidia.map((id) => ({ provider: 'nvidia', id })));
    }
    const candidates = [];
    const seen = new Set();
    for (let index = 0; ; index += 1) {
      let added = false;
      for (const list of lists) {
        if (index < list.length) {
          const candidate = list[index];
          const key = `${candidate.provider}::${candidate.id}`;
          if (!seen.has(key)) {
            seen.add(key);
            candidates.push(candidate);
          }
          added = true;
        }
      }
      if (!added) break;
    }
    return candidates;
  }

  function cooldownKey(provider, id) {
    return `${provider}::${id}`;
  }

  function getModelCooldown(provider, id, now) {
    const key = cooldownKey(provider, id);
    const record = modelCooldowns.get(key);
    if (!record) return null;
    if (record.until <= now) {
      modelCooldowns.delete(key);
      return null;
    }
    return record;
  }

  function coolDownModel(provider, id, failure, now) {
    const status = failure.status;
    const message = failure.message || '';
    const imageRejected = [400, 413, 415, 422].includes(status)
      && /image|media|vision|multimodal|decode|unsupported/i.test(message);
    if (failure.isCanceled || status === 401 || status === 403 || imageRejected) return;
    if (failure.isNetwork && !failure.isTimeout) return;
    let duration = errorCooldownMs;
    if (status === 429) duration = rateLimitCooldownMs;
    else if ([400, 404, 410, 413, 415, 422].includes(status)) duration = unavailableCooldownMs;
    if (!(duration > 0)) return;
    modelCooldowns.set(cooldownKey(provider, id), {
      until: now + duration,
      status,
      isNetwork: Boolean(failure.isNetwork),
      isTimeout: Boolean(failure.isTimeout),
      message
    });
  }

  async function requestGeminiModel(key, modelId, imageBase64, mimeType, timeoutMs, signal) {
    const id = cleanText(modelId, GEMINI_DEFAULT_MODELS[0], 120);
    const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(id)}:generateContent?key=${encodeURIComponent(key)}`;
    const body = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: [{
        role: 'user',
        parts: [
          { text: IMAGE_PROMPT },
          { inlineData: { mimeType, data: imageBase64 } }
        ]
      }],
      generationConfig: {
        temperature: 0.2,
        topP: 0.9,
        maxOutputTokens: 700,
        responseMimeType: 'application/json'
      }
    };
    const payload = await fetchJson(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }, 'Gemini', timeoutMs, signal);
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

  async function requestNvidiaModel(key, modelId, imageBase64, mimeType, timeoutMs, signal) {
    const id = cleanText(modelId, NVIDIA_DEFAULT_MODELS[0], 120);
    const body = {
      model: id,
      messages: [
        { role: 'system', content: SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: IMAGE_PROMPT },
            { type: 'image_url', image_url: { url: `data:${mimeType};base64,${imageBase64}` } }
          ]
        }
      ],
      temperature: 0.1,
      top_p: 0.9,
      max_tokens: 700,
      stream: false
    };
    const payload = await fetchJson(`${NVIDIA_API_BASE}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`
      },
      body: JSON.stringify(body)
    }, 'NVIDIA', timeoutMs, signal);
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
    let content = choice && choice.message ? choice.message.content : '';
    if (Array.isArray(content)) {
      content = content.map((item) => (typeof item === 'string' ? item : (item && typeof item.text === 'string' ? item.text : ''))).join('\n');
    }
    if ((!content || !String(content).trim()) && choice && choice.message && typeof choice.message.reasoning_content === 'string') {
      content = choice.message.reasoning_content;
    }
    if (typeof content !== 'string' || !content.trim()) {
      const finish = choice && choice.finish_reason ? ` (${choice.finish_reason})` : '';
      throw new Error(`NVIDIA model returned no analysis text${finish}.`);
    }
    return normalizeAnalysis(parseModelJson(content));
  }

  async function getStatus() {
    const keys = await loadKeys();
    return {
      ok: true,
      ai: AI_BRAND,
      ready: Boolean(keys.geminiKey || keys.nvidiaKey)
    };
  }

  function classifyAnalysisFailure(failures) {
    if (!failures.length) {
      return createVisionError('No vision model attempts were made.', 502, 'VISION_FAILED', 'Rangox AI could not analyze this frame. Please try again.');
    }
    const statuses = failures.map((failure) => failure.status).filter((status) => Number.isFinite(status) && status > 0);
    const allAuth = failures.every((failure) => failure.status === 401 || failure.status === 403);
    if (allAuth) {
      return createVisionError('All vision providers rejected the configured credentials.', 503, 'VISION_AUTH', 'Rangox AI credentials need to be updated before scans can run.');
    }
    const allTimeout = failures.every((failure) => failure.isNetwork || failure.status === 408 || failure.status === 504);
    if (allTimeout) {
      return createVisionError('All vision model attempts timed out.', 504, 'VISION_TIMEOUT', 'Rangox AI timed out while analyzing this frame. Please try again.');
    }
    const imageRejected = failures.some((failure) => (failure.status === 400 || failure.status === 413 || failure.status === 415 || failure.status === 422)
      && /image|media|vision|multimodal|decode|unsupported/i.test(failure.message));
    if (imageRejected) {
      return createVisionError('The vision providers rejected the frame image.', 422, 'IMAGE_REJECTED', 'Rangox AI could not read that image. Try a different JPG, PNG, or WEBP frame.');
    }
    const allUnavailable = failures.every((failure) => failure.status === 404 || failure.status === 410);
    if (allUnavailable) {
      return createVisionError('All discovered vision models are unavailable.', 503, 'VISION_UNAVAILABLE', 'Rangox AI free models are temporarily unavailable. Please try again shortly.');
    }
    const hasQuota = statuses.includes(429);
    if (hasQuota) {
      return createVisionError('All vision model attempts were rate limited.', 503, 'VISION_BUSY', 'Rangox AI free models are busy right now. Wait a minute and try again.');
    }
    return createVisionError('All vision models failed.', 502, 'VISION_FAILED', 'Rangox AI could not analyze this frame. Please try again.');
  }

  async function analyzeFrame(options = {}) {
    const imageBase64 = typeof options.imageBase64 === 'string' ? options.imageBase64.trim() : '';
    if (!isValidFrameImage(imageBase64)) {
      throw createVisionError('Invalid frame image.', 400, 'INVALID_IMAGE', 'A valid frame image is required.');
    }
    const mimeType = normalizeFrameMimeType(options.mimeType);
    const keys = await loadKeys();
    if (!keys.geminiKey && !keys.nvidiaKey) {
      throw createVisionError('No AI credentials available in Atlas.', 503, 'VISION_UNAVAILABLE', 'Rangox AI is not connected yet. Try again shortly.');
    }
    const deadline = nowFn() + totalBudgetMs;
    const modelCatalog = await getCatalog(keys);
    const allCandidates = buildCandidates(modelCatalog, keys);
    if (!allCandidates.length) {
      throw createVisionError('No vision model candidates available.', 503, 'VISION_UNAVAILABLE', 'Rangox AI is not connected yet. Try again shortly.');
    }
    const now = nowFn();
    const cooling = [];
    const candidates = [];
    for (const candidate of allCandidates) {
      const record = getModelCooldown(candidate.provider, candidate.id, now);
      if (record) cooling.push({ candidate, record });
      else candidates.push(candidate);
    }
    if (!candidates.length) {
      const cooldownFailures = cooling.map(({ candidate, record }) => ({
        provider: candidate.provider,
        model: candidate.id,
        status: record.status,
        isNetwork: record.isNetwork,
        isTimeout: record.isTimeout,
        message: `${record.message} (cooling down)`
      }));
      const waitSeconds = Math.max(1, Math.ceil(Math.min(...cooling.map(({ record }) => record.until - now)) / 1000));
      console.error(`[vision] analysis skipped: all ${cooling.length} vision model(s) cooling down for about ${waitSeconds}s`);
      throw classifyAnalysisFailure(cooldownFailures);
    }

    const skippedProviders = new Set();
    const failures = [];
    const active = new Set();
    const primary = candidates[0];
    let nextIndex = 0;
    let attempts = 0;
    let hedgeTimer = null;
    let hedgeResolve = null;
    let hedgePromise = null;

    function nextCandidate() {
      while (nextIndex < candidates.length) {
        const candidate = candidates[nextIndex];
        nextIndex += 1;
        if (skippedProviders.has(candidate.provider)) continue;
        return candidate;
      }
      return null;
    }

    function clearHedge() {
      if (hedgeTimer) clearTimeout(hedgeTimer);
      hedgeTimer = null;
      hedgeResolve = null;
      hedgePromise = null;
    }

    function scheduleHedge() {
      if (active.size !== 1 || attempts >= maxAttempts) {
        clearHedge();
        return;
      }
      if (hedgeTimer) return;
      const remaining = deadline - nowFn();
      if (remaining < 1200) {
        clearHedge();
        return;
      }
      const delay = Math.min(hedgeDelayMs, remaining - 1200);
      hedgePromise = new Promise((resolve) => {
        hedgeResolve = resolve;
        hedgeTimer = setTimeout(() => {
          hedgeTimer = null;
          hedgePromise = null;
          const finish = hedgeResolve;
          hedgeResolve = null;
          if (finish) finish({ hedge: true });
        }, delay);
      });
    }

    function launchOne() {
      if (attempts >= maxAttempts) return false;
      const remaining = deadline - nowFn();
      if (remaining < 1200) return false;
      const candidate = nextCandidate();
      if (!candidate) return false;
      attempts += 1;
      const controller = new AbortController();
      const timeoutMs = Math.min(requestTimeoutMs, remaining);
      const entry = { candidate, controller };
      entry.promise = (async () => {
        try {
          const analysis = candidate.provider === 'gemini'
            ? await requestGeminiModel(keys.geminiKey, candidate.id, imageBase64, mimeType, timeoutMs, controller.signal)
            : await requestNvidiaModel(keys.nvidiaKey, candidate.id, imageBase64, mimeType, timeoutMs, controller.signal);
          return { ok: true, candidate, analysis };
        } catch (error) {
          return { ok: false, candidate, error };
        }
      })().then((outcome) => {
        active.delete(entry);
        return outcome;
      });
      active.add(entry);
      return true;
    }

    launchOne();
    scheduleHedge();
    while (active.size > 0) {
      const racers = Array.from(active, (entry) => entry.promise);
      if (hedgePromise) racers.push(hedgePromise);
      const outcome = await Promise.race(racers);
      if (outcome && outcome.hedge) {
        launchOne();
        scheduleHedge();
        continue;
      }
      if (outcome.ok) {
        clearHedge();
        for (const entry of active) entry.controller.abort();
        promoteModel(modelCatalog, outcome.candidate.provider, outcome.candidate.id);
        modelCooldowns.delete(cooldownKey(outcome.candidate.provider, outcome.candidate.id));
        const isFallback = outcome.candidate.provider !== primary.provider || outcome.candidate.id !== primary.id;
        return {
          analysis: outcome.analysis,
          engineUsed: outcome.candidate.provider,
          modelUsed: outcome.candidate.id,
          fallback: isFallback,
          attempts
        };
      }
      const { candidate, error } = outcome;
      if (error && error.isCanceled) {
        if (!active.size) {
          const launched = launchOne();
          if (launched) scheduleHedge();
          else clearHedge();
        }
        continue;
      }
      const status = Number(error && error.status) || 0;
      const message = error && error.message ? error.message : 'failed';
      const failure = {
        provider: candidate.provider,
        model: candidate.id,
        status,
        isNetwork: Boolean(error && error.isNetwork),
        isTimeout: Boolean(error && error.isTimeout),
        message
      };
      failures.push(failure);
      coolDownModel(candidate.provider, candidate.id, failure, nowFn());
      if (status === 404 || status === 410) {
        removeUnavailableModel(modelCatalog, candidate.provider, candidate.id);
      }
      if (status === 401 || status === 403 || (failure.isNetwork && !failure.isTimeout)) {
        skippedProviders.add(candidate.provider);
        for (const entry of active) {
          if (entry.candidate.provider === candidate.provider) entry.controller.abort();
        }
      }
      if (!active.size) clearHedge();
      if (!launchOne()) clearHedge();
      else scheduleHedge();
    }
    clearHedge();
    const cooldownReasons = cooling.slice(-2).map(({ candidate, record }) => `${candidate.provider}/${candidate.id}: ${record.message} (cooling)`);
    const reasons = failures.slice(-6).map((failure) => `${failure.provider}/${failure.model}: ${failure.message}`).concat(cooldownReasons).join(' | ');
    console.error(`[vision] analysis failed after ${attempts} attempt(s)${cooling.length ? ` with ${cooling.length} cooling` : ''}: ${reasons || 'no attempt details'}`);
    throw classifyAnalysisFailure(failures);
  }

  return {
    brand: AI_BRAND,
    getStatus,
    analyzeFrame,
    warmCatalog: async () => {
      const keys = await loadKeys();
      if (keys.geminiKey || keys.nvidiaKey) await getCatalog(keys);
    }
  };
}

module.exports = {
  AI_BRAND,
  GEMINI_DEFAULT_MODELS,
  NVIDIA_DEFAULT_MODELS,
  createVisionService,
  isValidFrameImage,
  normalizeFrameMimeType
};
