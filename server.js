'use strict';

const path = require('node:path');
const express = require('express');
const { MongoClient } = require('mongodb');
const { normalizeEventPayload, serializeEvent } = require('./lib/event-validation');
const { createVisionService, isValidFrameImage, normalizeFrameMimeType } = require('./lib/vision-service');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '0.0.0.0';
const MONGODB_URI = (process.env.MONGODB_URI || '').trim();
const MONGODB_DB = (process.env.MONGODB_DB || 'canopy_sentinel').trim();
const MAX_EVENTS = 100;
const API_CACHE_CONTROL = 'no-store';

const allowedOrigins = new Set(
  (process.env.CLIENT_ORIGIN || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean)
);

let mongoClient = null;
if (MONGODB_URI) {
  mongoClient = new MongoClient(MONGODB_URI, {
    serverSelectionTimeoutMS: 8000,
    connectTimeoutMS: 10000,
    maxPoolSize: 10
  });
}
let database = null;
let connectingPromise = null;
let lastConnectAttempt = 0;
let lastDbError = MONGODB_URI ? '' : 'MONGODB_URI is not configured.';
let httpServer = null;

async function getDb() {
  if (database) return database;
  if (!mongoClient) return null;
  if (connectingPromise) return connectingPromise;
  const now = Date.now();
  if (lastConnectAttempt && now - lastConnectAttempt < 5000) return null;
  lastConnectAttempt = now;
  connectingPromise = (async () => {
    try {
      await mongoClient.connect();
      const candidate = mongoClient.db(MONGODB_DB);
      await candidate.command({ ping: 1 });
      database = candidate;
      lastDbError = '';
      console.log(`[atlas] connected to database "${MONGODB_DB}"`);
      return database;
    } catch (error) {
      lastDbError = error && error.message ? error.message : 'MongoDB connection failed.';
      console.error(`[atlas] connection failed: ${lastDbError}`);
      return null;
    } finally {
      connectingPromise = null;
    }
  })();
  return connectingPromise;
}

async function requireDb(res) {
  const db = await getDb();
  if (!db) {
    res.status(503).json({ error: 'Atlas database is unavailable.', code: 'DB_UNAVAILABLE' });
    return null;
  }
  return db;
}

function isConnectivityError(error) {
  if (!error) return false;
  return [
    'MongoNetworkError',
    'MongoNetworkTimeoutError',
    'MongoServerSelectionError',
    'MongoTopologyClosedError',
    'MongoPoolClearedError',
    'MongoNotConnectedError'
  ].includes(error.name);
}

const visionService = createVisionService({ getDb });

async function trimEvents(events) {
  const overflow = await events
    .find({}, { projection: { _id: 1 } })
    .sort({ createdAt: -1 })
    .skip(MAX_EVENTS)
    .toArray();
  if (overflow.length) {
    await events.deleteMany({ _id: { $in: overflow.map((item) => item._id) } });
  }
}

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
  next();
});

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    if (allowedOrigins.has('*')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
    } else if (allowedOrigins.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
  }
  if (req.method === 'OPTIONS') {
    res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,DELETE,OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '600');
    return res.sendStatus(204);
  }
  return next();
});

app.use(express.json({ limit: '5mb' }));

app.get('/api/health', async (req, res) => {
  const db = await getDb();
  if (!db) {
    return res.status(503).json({ ok: false, database: false, error: 'Atlas database is unavailable.' });
  }
  return res.json({ ok: true, database: true, db: MONGODB_DB, time: new Date().toISOString() });
});

app.get('/api/vision/status', async (req, res) => {
  try {
    const status = await visionService.getStatus();
    res.setHeader('Cache-Control', API_CACHE_CONTROL);
    return res.json(status);
  } catch (error) {
    console.error(`[vision] status failed: ${error && error.message ? error.message : error}`);
    return res.status(503).json({ ok: false, ai: 'Rangox AI', ready: false, error: 'Rangox AI is not available right now.' });
  }
});

app.post('/api/vision/analyze', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  if (!isValidFrameImage(imageBase64)) {
    return res.status(400).json({ error: 'A valid frame image is required.', code: 'INVALID_IMAGE' });
  }
  try {
    const result = await visionService.analyzeFrame({
      imageBase64,
      mimeType: normalizeFrameMimeType(body.mimeType)
    });
    res.setHeader('Cache-Control', API_CACHE_CONTROL);
    return res.json(result);
  } catch (error) {
    const status = Number(error && error.status) || 502;
    const message = error && error.publicMessage ? error.publicMessage : 'Rangox AI could not analyze this frame. Please try again.';
    const code = error && error.code ? error.code : 'VISION_FAILED';
    console.error(`[vision] analyze failed (${code}): ${error && error.message ? error.message : error}`);
    return res.status(status).json({ error: message, code });
  }
});

app.get('/api/events', async (req, res) => {
  const db = await requireDb(res);
  if (!db) return undefined;
  const requested = Number.parseInt(req.query.limit, 10);
  const limit = Number.isFinite(requested) ? Math.min(Math.max(requested, 1), MAX_EVENTS) : MAX_EVENTS;
  const docs = await db
    .collection('events')
    .find({}, { projection: { expiresAt: 0 } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .toArray();
  res.setHeader('Cache-Control', API_CACHE_CONTROL);
  return res.json({
    events: docs.map(serializeEvent),
    count: docs.length,
    syncedAt: new Date().toISOString()
  });
});

app.post('/api/events', async (req, res) => {
  const db = await requireDb(res);
  if (!db) return undefined;
  const doc = normalizeEventPayload(req.body, Date.now());
  if (!doc) {
    return res.status(400).json({ error: 'Invalid event payload.', code: 'INVALID_EVENT' });
  }
  const events = db.collection('events');
  const existing = await events.findOne({ _id: doc._id });
  if (existing) {
    return res.status(200).json({ event: serializeEvent(existing), created: false });
  }
  try {
    await events.insertOne(doc);
  } catch (error) {
    if (error && error.code === 11000) {
      const duplicate = await events.findOne({ _id: doc._id });
      if (duplicate) return res.status(200).json({ event: serializeEvent(duplicate), created: false });
    }
    throw error;
  }
  await trimEvents(events);
  return res.status(201).json({ event: serializeEvent(doc), created: true });
});

app.patch('/api/events/:id/acknowledge', async (req, res) => {
  const db = await requireDb(res);
  if (!db) return undefined;
  const id = String(req.params.id || '');
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(id)) {
    return res.status(400).json({ error: 'Invalid event id.', code: 'INVALID_ID' });
  }
  const events = db.collection('events');
  const updatedResult = await events.findOneAndUpdate(
    { _id: id, alert: true },
    { $set: { acknowledged: true, updatedAt: new Date() } },
    { returnDocument: 'after' }
  );
  const updated = updatedResult && updatedResult.value ? updatedResult.value : updatedResult;
  if (!updated) {
    const existing = await events.findOne({ _id: id });
    if (!existing) return res.status(404).json({ error: 'Event not found.', code: 'NOT_FOUND' });
    return res.status(400).json({ error: 'Event is not an emergency alert.', code: 'NOT_ALERT' });
  }
  return res.json({ event: serializeEvent(updated) });
});

app.delete('/api/events/:id', async (req, res) => {
  const db = await requireDb(res);
  if (!db) return undefined;
  const id = String(req.params.id || '');
  if (!/^[a-zA-Z0-9_-]{6,100}$/.test(id)) {
    return res.status(400).json({ error: 'Invalid event id.', code: 'INVALID_ID' });
  }
  const result = await db.collection('events').deleteOne({ _id: id });
  return res.json({ ok: true, id, deleted: result.deletedCount > 0 });
});

app.delete('/api/events', async (req, res) => {
  const db = await requireDb(res);
  if (!db) return undefined;
  const result = await db.collection('events').deleteMany({});
  return res.json({ ok: true, deletedCount: result.deletedCount });
});

app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.', code: 'NOT_FOUND' });
});

function sendAsset(fileName, contentType) {
  return (req, res, next) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.type(contentType);
    res.sendFile(path.join(ROOT, fileName), (error) => {
      if (error) next(error);
    });
  };
}

app.get(['/', '/index.html'], sendAsset('index.html', 'html'));
app.get('/style.css', sendAsset('style.css', 'css'));
app.get('/app.js', sendAsset('app.js', 'js'));

app.use((req, res) => {
  res.status(404).type('text/plain').send('Not found');
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error && error.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Payload is too large.', code: 'PAYLOAD_TOO_LARGE' });
  }
  if (error && error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Request body must be valid JSON.', code: 'INVALID_JSON' });
  }
  if (isConnectivityError(error)) {
    database = null;
    lastConnectAttempt = 0;
    lastDbError = error.message || 'MongoDB connection lost.';
    console.error(`[atlas] connection lost: ${lastDbError}`);
    if (req.path.startsWith('/api/')) {
      return res.status(503).json({ error: 'Atlas database is unavailable.', code: 'DB_UNAVAILABLE' });
    }
  }
  console.error(`[server] ${req.method} ${req.originalUrl}: ${error && error.message ? error.message : error}`);
  if (req.path.startsWith('/api/')) {
    return res.status(500).json({ error: 'Unexpected server error.', code: 'INTERNAL_ERROR' });
  }
  return res.status(500).type('text/plain').send('Unexpected server error.');
});

function start() {
  if (httpServer) return Promise.resolve(httpServer);
  return new Promise((resolve, reject) => {
    const server = app.listen(PORT, HOST, () => {
      const shownHost = HOST === '0.0.0.0' || HOST === '::' ? 'localhost' : HOST;
      console.log(`Canopy Sentinel running at http://${shownHost}:${PORT}`);
      httpServer = server;
      resolve(server);
    });
    server.on('error', reject);
    void getDb().then((db) => {
      if (!db) {
        console.warn(`[atlas] unavailable: ${lastDbError || 'not connected'}. API requests return 503 until Atlas reconnects.`);
      }
    });
  });
}

async function stop() {
  if (httpServer) {
    await new Promise((resolve) => httpServer.close(() => resolve()));
    httpServer = null;
  }
  if (mongoClient) {
    await mongoClient.close().catch(() => {});
    database = null;
  }
}

if (require.main === module) {
  let shuttingDown = false;
  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} received, shutting down.`);
    const force = setTimeout(() => process.exit(1), 8000);
    force.unref();
    stop().finally(() => process.exit(0));
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  start().catch((error) => {
    console.error(`[server] failed to start: ${error && error.message ? error.message : error}`);
    process.exit(1);
  });
}

module.exports = { app, start, stop, getDb };
