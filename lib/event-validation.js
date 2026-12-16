'use strict';

const crypto = require('node:crypto');

const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SNAPSHOT_CHARS = 3000000;
const ENGINE_VALUES = new Set(['gemini', 'nvidia', 'dual']);
const SNAPSHOT_PATTERN = /^data:image\/(?:jpeg|png|webp);base64,/;

function clampNumber(value, min, max, fallback) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function clampInt(value, min, max, fallback) {
  return Math.round(clampNumber(value, min, max, fallback));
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
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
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
  const analysis = {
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
  analysis.ranger_summary = cleanText(source.ranger_summary, buildDefaultSummary(analysis), 520);
  return analysis;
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

function isSafeSnapshot(value) {
  if (typeof value !== 'string' || value.length > MAX_SNAPSHOT_CHARS) return false;
  const match = SNAPSHOT_PATTERN.exec(value);
  if (!match) return false;
  const body = value.slice(match[0].length);
  return body.length > 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(body);
}

function createId(now = Date.now()) {
  return `evt_${now}_${crypto.randomBytes(4).toString('hex')}`;
}

function normalizeEventPayload(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const rawId = cleanText(raw.id, '', 100).replace(/[^a-zA-Z0-9_-]/g, '');
  const id = rawId.length >= 6 ? rawId : createId(now);
  const parsedDate = new Date(raw.createdAt).getTime();
  const baseDate = Number.isFinite(parsedDate) ? parsedDate : now;
  const createdAtMs = Math.min(now + 60000, Math.max(now - RETENTION_MS, baseDate));
  const analysis = normalizeAnalysis(raw.analysis);
  const alert = Boolean(analysis.fire_or_smoke_detected || analysis.threat_level === 'EMERGENCY');
  const engine = ENGINE_VALUES.has(raw.engine) ? raw.engine : 'gemini';
  const engineMode = ENGINE_VALUES.has(raw.engineMode) ? raw.engineMode : engine;

  return {
    _id: id,
    createdAt: new Date(createdAtMs),
    expiresAt: new Date(createdAtMs + RETENTION_MS),
    engine,
    engineMode,
    model: cleanText(raw.model, '', 120),
    fallback: Boolean(raw.fallback),
    engineNote: cleanText(raw.engineNote, '', 280),
    trigger: raw.trigger === 'auto' ? 'auto' : 'manual',
    source: raw.source === 'camera' ? 'camera' : 'image',
    snapshot: isSafeSnapshot(raw.snapshot) ? raw.snapshot : '',
    motionScore: Math.round(clampNumber(raw.motionScore, 0, 100, 0) * 10) / 10,
    analysis,
    alert,
    acknowledged: alert ? raw.acknowledged === true : true,
    dispatch: cleanText(raw.dispatch, '', 320) || buildDispatchNote(analysis),
    updatedAt: new Date(now)
  };
}

function serializeEvent(doc) {
  if (!doc) return null;
  const createdAt = doc.createdAt instanceof Date ? doc.createdAt : new Date(doc.createdAt);
  return {
    id: doc._id,
    createdAt: Number.isNaN(createdAt.getTime()) ? new Date(0).toISOString() : createdAt.toISOString(),
    engine: doc.engine,
    engineMode: doc.engineMode,
    model: doc.model || '',
    fallback: Boolean(doc.fallback),
    engineNote: doc.engineNote || '',
    trigger: doc.trigger,
    source: doc.source,
    snapshot: doc.snapshot || '',
    motionScore: Number(doc.motionScore) || 0,
    analysis: doc.analysis,
    alert: Boolean(doc.alert),
    acknowledged: Boolean(doc.acknowledged),
    dispatch: doc.dispatch || ''
  };
}

module.exports = {
  RETENTION_MS,
  MAX_SNAPSHOT_CHARS,
  clampNumber,
  clampInt,
  cleanText,
  normalizeAnalysis,
  normalizeEventPayload,
  serializeEvent,
  isSafeSnapshot
};
