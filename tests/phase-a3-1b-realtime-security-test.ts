import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { WebSocket, WebSocketServer } = require('ws');

let passed = 0;
let failed = 0;

function check(cond: boolean, name: string, detail = '') {
  if (cond) {
    passed += 1;
    console.log(`  PASS: ${name}`);
  } else {
    failed += 1;
    console.error(`  FAIL: ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function listen(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as any).port));
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

function expectUpgradeRejected(
  url: string,
  headers: Record<string, string>
): Promise<{ statusCode: number; retryAfter: string | undefined }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    let settled = false;
    ws.once('open', () => {
      if (settled) return;
      settled = true;
      ws.close();
      reject(new Error('Expected upgrade rejection, but WebSocket opened'));
    });
    ws.once('unexpected-response', (_req: any, res: any) => {
      if (settled) return;
      settled = true;
      const statusCode = res.statusCode || 0;
      const retryAfter = res.headers['retry-after'] as string | undefined;
      res.resume();
      resolve({ statusCode, retryAfter });
    });
    ws.once('error', (err: any) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function runChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { attachSarvamRealtimeProxy } = require('../lib/voice/realtime-proxy');

  await initDatabase();

  const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const pastIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES
     ('frm_a3b_1', 'a3b_user1', '+919876500201', 'a3b_1@example.com', 'hash', 'A3B User One'),
     ('frm_a3b_2', 'a3b_user2', '+919876500202', 'a3b_2@example.com', 'hash', 'A3B User Two')`
  );

  const tok1 = 'tok_a3b_valid_1_secret';
  const tok2 = 'tok_a3b_valid_2_secret';
  const tokRevoke = 'tok_a3b_revoke_secret';
  const tokExpired = 'tok_a3b_expired_secret';

  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at)
     VALUES
     (?, 'frm_a3b_1', ?),
     (?, 'frm_a3b_2', ?),
     (?, 'frm_a3b_1', ?),
     (?, 'frm_a3b_1', ?)`,
    [tok1, futureIso, tok2, futureIso, tokRevoke, futureIso, tokExpired, pastIso]
  );

  let capturedLogs = '';
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = (...args: any[]) => {
    capturedLogs += args.map(String).join(' ') + '\n';
    origWarn(...args);
  };
  console.error = (...args: any[]) => {
    capturedLogs += args.map(String).join(' ') + '\n';
    origError(...args);
  };

  let providerConnections = 0;
  let upstreamClosedCount = 0;
  let audioForwarded = false;

  const providerServer = http.createServer();
  const providerSockets = new WebSocketServer({ noServer: true });
  providerServer.on('upgrade', (req, socket, head) => {
    providerSockets.handleUpgrade(req, socket, head, (ws: any) => {
      providerSockets.emit('connection', ws, req);
    });
  });
  providerSockets.on('connection', (upstream: any, req: any) => {
    providerConnections += 1;
    assert.equal(req.headers['api-subscription-key'], process.env.SARVAM_API_KEY);
    upstream.on('close', () => {
      upstreamClosedCount += 1;
    });
    upstream.on('message', (raw: any) => {
      const msg = JSON.parse(raw.toString());
      if (msg.event === 'audio_input') {
        audioForwarded = true;
        upstream.send(JSON.stringify({ event: 'transcript.partial', text: 'water', language: 'en-IN' }));
      } else if (msg.event === 'end') {
        upstream.send(JSON.stringify({ event: 'transcript.final', text: 'check water', language: 'en-IN' }));
        upstream.send(JSON.stringify({ event: 'session.end' }));
        upstream.close(1000);
      }
    });
  });

  const providerPort = await listen(providerServer);
  process.env.SARVAM_BASE_URL = `http://127.0.0.1:${providerPort}/v1`;

  const appServer = http.createServer();
  const proxyWss = attachSarvamRealtimeProxy(appServer, {
    allowedOrigins: ['http://localhost:3000'],
  });

  const connectedFarmerIds: string[] = [];
  proxyWss.on('connection', (client: any) => {
    connectedFarmerIds.push(client.farmerId);
  });

  const appPort = await listen(appServer);
  const baseWsUrl = `ws://127.0.0.1:${appPort}/api/voice/realtime`;

  try {
    console.log('\n[1/4] Missing, invalid, expired, and revoked sessions (never contact Sarvam)...');
    {
      const rMissing = await expectUpgradeRejected(baseWsUrl, { Origin: 'http://localhost:3000' });
      const rInvalid = await expectUpgradeRejected(baseWsUrl, {
        Origin: 'http://localhost:3000',
        Cookie: 'sasyam_session=bogus_token_123',
      });
      const rExpired = await expectUpgradeRejected(baseWsUrl, {
        Origin: 'http://localhost:3000',
        Cookie: `sasyam_session=${tokExpired}`,
      });

      await db.run('DELETE FROM sessions WHERE token = ?', [tokRevoke]);
      const rRevoked = await expectUpgradeRejected(baseWsUrl, {
        Origin: 'http://localhost:3000',
        Cookie: `sasyam_session=${tokRevoke}`,
      });

      check(rMissing.statusCode === 401, '1. Missing session rejected with 401', `got=${rMissing.statusCode}`);
      check(rInvalid.statusCode === 401, '2. Invalid session rejected with 401', `got=${rInvalid.statusCode}`);
      check(rExpired.statusCode === 401, '3. Expired session rejected with 401', `got=${rExpired.statusCode}`);
      check(rRevoked.statusCode === 401, '4. Revoked session rejected with 401', `got=${rRevoked.statusCode}`);
      check(
        providerConnections === 0,
        '9. Rejected connections never contact Sarvam upstream',
        `providerConnections=${providerConnections}`
      );
    }

    console.log('\n[2/4] Valid session, identity binding, audio relay, and disconnect cleanup...');
    {
      // Attempt to spoof farmerId via query string and header -> must bind to frm_a3b_1
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`${baseWsUrl}?farmerId=frm_a3b_2`, {
          headers: {
            Origin: 'http://localhost:3000',
            Cookie: `sasyam_session=${tok1}`,
            'x-farmer-id': 'frm_a3b_2',
          },
        });
        const events: string[] = [];
        const timer = setTimeout(() => reject(new Error('Valid WS session timed out')), 5000);
        ws.on('error', reject);
        ws.on('message', (raw: any) => {
          const msg = JSON.parse(raw.toString());
          events.push(msg.event);
          if (msg.event === 'ready') {
            ws.send(JSON.stringify({ event: 'audio_input', audio: 'AQIDBA==' }));
            ws.send(JSON.stringify({ event: 'end' }));
          }
          if (msg.event === 'session.end') {
            clearTimeout(timer);
            check(
              connectedFarmerIds[0] === 'frm_a3b_1',
              '5 & 6. Valid session accepted and fabricated farmerId ignored (bound to frm_a3b_1)',
              `got=${connectedFarmerIds[0]}`
            );
            check(
              audioForwarded && events.includes('transcript.partial') && events.includes('transcript.final'),
              '12. Existing realtime audio relay remains functional'
            );
            resolve();
          }
        });
      });

      // Test client disconnect closes upstream connection
      const beforeClosed = upstreamClosedCount;
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(baseWsUrl, {
          headers: { Origin: 'http://localhost:3000', Authorization: `Bearer ${tok1}` },
        });
        const timer = setTimeout(() => reject(new Error('Disconnect test timed out')), 5000);
        ws.on('error', reject);
        ws.on('message', (raw: any) => {
          const msg = JSON.parse(raw.toString());
          if (msg.event === 'ready') {
            ws.close(1000, 'Done');
          }
        });
        ws.on('close', () => {
          clearTimeout(timer);
          setTimeout(resolve, 60);
        });
      });
      check(
        upstreamClosedCount > beforeClosed,
        '10. Client disconnect closes upstream Sarvam connection',
        `before=${beforeClosed}, after=${upstreamClosedCount}`
      );
    }

    console.log('\n[3/4] Per-user DB-backed rate limiting & user isolation...');
    {
      // SARVAM_RATE_LIMIT_REALTIME_MAX=2; frm_a3b_1 already made 2 connections above
      const rLimited = await expectUpgradeRejected(baseWsUrl, {
        Origin: 'http://localhost:3000',
        Cookie: `sasyam_session=${tok1}`,
      });
      check(
        rLimited.statusCode === 429 && Number(rLimited.retryAfter) >= 1,
        '7. Rate-limit exhaustion rejects additional connections with 429 + Retry-After',
        `status=${rLimited.statusCode}, retryAfter=${rLimited.retryAfter}`
      );

      // User 2 must still be able to connect
      await new Promise<void>((resolve, reject) => {
        const ws2 = new WebSocket(baseWsUrl, {
          headers: { Origin: 'http://localhost:3000', Cookie: `sasyam_session=${tok2}` },
        });
        const timer = setTimeout(() => reject(new Error('User 2 WS timed out')), 5000);
        ws2.on('error', reject);
        ws2.on('message', (raw: any) => {
          const msg = JSON.parse(raw.toString());
          if (msg.event === 'ready') {
            clearTimeout(timer);
            ws2.close(1000);
            resolve();
          }
        });
      });
      check(
        connectedFarmerIds.includes('frm_a3b_2'),
        '8. Rate limits are isolated between authenticated users (User 2 unaffected)'
      );
    }

    console.log('\n[4/4] Secret & session-token hygiene in logs...');
    {
      const apiKey = process.env.SARVAM_API_KEY!;
      const leaked =
        capturedLogs.includes(apiKey) ||
        capturedLogs.includes(tok1) ||
        capturedLogs.includes(tok2) ||
        capturedLogs.includes(tokExpired) ||
        capturedLogs.includes(tokRevoke);
      check(!leaked, '11. Sarvam API key and session tokens never appear in logs');
    }
  } finally {
    console.warn = origWarn;
    console.error = origError;
    await closeServer(appServer);
    await new Promise<void>((resolve) => providerSockets.close(() => resolve()));
    await closeServer(providerServer);
  }
}

async function main() {
  if (process.env.SASYAM_PHASE_A3_1B_CHILD === '1') {
    await runChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a3-1b-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A3_1B_CHILD: '1',
        NODE_ENV: 'development',
        REQUIRE_AUTH: 'false',
        ENABLE_DEMO_ACCOUNT: 'true',
        SARVAM_API_KEY: 'test-secret-sarvam-ws-key-never-leak',
        SARVAM_RATE_LIMIT_REALTIME_MAX: '2',
        SARVAM_RATE_LIMIT_WINDOW_MS: '60000',
        DATABASE_URL: '',
        PGHOST: '',
        PGDATABASE: '',
        DATABASE_FILE: tmpDb,
      },
    }
  );

  process.stdout.write(child.stdout || '');
  process.stderr.write(child.stderr || '');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(child.status ?? 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
