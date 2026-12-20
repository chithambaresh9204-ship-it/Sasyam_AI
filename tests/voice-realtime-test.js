const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { WebSocket, WebSocketServer } = require('ws');
const { attachSarvamRealtimeProxy } = require('../lib/voice/realtime-proxy');
const { closeRealtimeAuthConnections } = require('../lib/voice/realtime-auth');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function run() {
  const originalApiKey = process.env.SARVAM_API_KEY;
  const originalBaseUrl = process.env.SARVAM_BASE_URL;
  const originalDbFile = process.env.DATABASE_FILE;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-voice-rt-'));
  const tmpDbFile = path.join(tmpDir, 'voice-test.db');
  const db = new sqlite3.Database(tmpDbFile);
  await new Promise((resolve, reject) => {
    const expires = new Date(Date.now() + 3600_000).toISOString();
    db.exec(
      `CREATE TABLE farmers (id TEXT PRIMARY KEY, username TEXT, phone TEXT, email TEXT, password_hash TEXT, name TEXT);
       CREATE TABLE sessions (token TEXT PRIMARY KEY, farmer_id TEXT, expires_at TEXT);
       INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('frm_rt_1', 'rt1', '+919000000001', 'rt1@example.com', 'h', 'RT User');
       INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_rt_valid', 'frm_rt_1', '${expires}');`,
      (err) => (err ? reject(err) : resolve())
    );
  });
  await new Promise((resolve) => db.close(resolve));
  process.env.DATABASE_FILE = tmpDbFile;

  const providerServer = http.createServer();
  const providerSockets = new WebSocketServer({ noServer: true });
  let audioReceived = false;

  providerServer.on('upgrade', (request, socket, head) => {
    providerSockets.handleUpgrade(request, socket, head, (client) => {
      providerSockets.emit('connection', client, request);
    });
  });

  providerSockets.on('connection', (upstream, request) => {
    const url = new URL(request.url, 'http://localhost');
    assert.equal(request.headers['api-subscription-key'], 'test-sarvam-key');
    assert.equal(url.pathname, '/speech-to-text-realtime/ws');
    assert.equal(url.searchParams.get('language_code'), 'auto');
    assert.equal(url.searchParams.get('stream_type'), 'fast');
    assert.equal(url.searchParams.get('model'), 'saaras:v4');
    assert.equal(url.searchParams.get('mode'), 'transcribe');
    assert.equal(url.searchParams.get('encoding'), 'linear16');
    assert.equal(url.searchParams.get('sample_rate'), '16000');
    upstream.on('message', (raw) => {
      const message = JSON.parse(raw.toString());
      if (message.event === 'audio_input') {
        audioReceived = true;
        upstream.send(JSON.stringify({ event: 'transcript.partial', text: 'ನೀರು', language: 'kn-IN' }));
      }
      if (message.event === 'end') {
        upstream.send(JSON.stringify({
          event: 'transcript.final',
          text: 'ನನ್ನ ಹೊಲಕ್ಕೆ ನೀರು ಬೇಕು',
          language: 'kn-IN',
          language_confidence: 0.98,
        }));
        upstream.send(JSON.stringify({ event: 'session.end' }));
        upstream.close(1000);
      }
    });
  });

  let applicationServer;
  try {
    const providerPort = await listen(providerServer);
    process.env.SARVAM_API_KEY = 'test-sarvam-key';
    process.env.SARVAM_BASE_URL = `http://127.0.0.1:${providerPort}/v1`;
    applicationServer = http.createServer();
    attachSarvamRealtimeProxy(applicationServer, { allowedOrigins: ['http://localhost:3000'] });
    const applicationPort = await listen(applicationServer);

    await new Promise((resolve, reject) => {
      const client = new WebSocket(`ws://127.0.0.1:${applicationPort}/api/voice/realtime`, {
        headers: { Origin: 'http://localhost:3000', Cookie: 'sasyam_session=tok_rt_valid' },
      });
      const events = [];
      const timeout = setTimeout(() => reject(new Error('Realtime proxy test timed out.')), 5000);
      client.on('error', reject);
      client.on('message', (raw) => {
        const message = JSON.parse(raw.toString());
        events.push(message.event);
        if (message.event === 'ready') {
          client.send(JSON.stringify({ event: 'audio_input', audio: 'AQIDBA==' }));
          client.send(JSON.stringify({ event: 'end' }));
        }
        if (message.event === 'session.end') {
          clearTimeout(timeout);
          assert.equal(audioReceived, true, 'Forwards audio frames to Sarvam');
          assert(events.includes('transcript.partial'), 'Relays live partial transcripts');
          assert(events.includes('transcript.final'), 'Relays final transcripts');
          resolve();
        }
      });
    });

    console.log('PASS: Realtime proxy auto-detects language and relays live transcripts.');
  } finally {
    if (applicationServer) await closeServer(applicationServer);
    await new Promise((resolve) => providerSockets.close(resolve));
    await closeServer(providerServer);
    if (originalApiKey === undefined) delete process.env.SARVAM_API_KEY;
    else process.env.SARVAM_API_KEY = originalApiKey;
    if (originalBaseUrl === undefined) delete process.env.SARVAM_BASE_URL;
    else process.env.SARVAM_BASE_URL = originalBaseUrl;
    if (originalDbFile === undefined) delete process.env.DATABASE_FILE;
    else process.env.DATABASE_FILE = originalDbFile;
    await closeRealtimeAuthConnections();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
