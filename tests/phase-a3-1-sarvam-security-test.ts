import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NextRequest } from 'next/server';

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

function makeJsonRequest(
  url: string,
  method: 'GET' | 'POST',
  body?: unknown,
  opts: { token?: string; cookie?: string } = {}
): NextRequest {
  const headers: Record<string, string> = {};
  if (method === 'POST') headers['content-type'] = 'application/json';
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.cookie) headers.cookie = `sasyam_session=${opts.cookie}`;
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

function makeFormRequest(url: string, formData: FormData, opts: { token?: string } = {}): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  return new NextRequest(url, {
    method: 'POST',
    headers,
    body: formData as any,
  });
}

async function runChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const translateRoute = await import('../app/api/chat/translate/route');
  const predictorChatRoute = await import('../app/api/predictor/chat/route');
  const ttsRoute = await import('../app/api/voice/tts/route');
  const sttRoute = await import('../app/api/voice/stt/route');
  const sttLogRoute = await import('../app/api/voice/stt/log/route');

  await initDatabase();

  const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  const pastIso = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Seed 3 farmers: Owner 1, Owner 2, Viewer 1
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES
     ('frm_a3_owner1', 'a3_owner1', '+919876500101', 'a3_owner1@example.com', 'hash', 'A3 Owner One'),
     ('frm_a3_owner2', 'a3_owner2', '+919876500102', 'a3_owner2@example.com', 'hash', 'A3 Owner Two'),
     ('frm_a3_viewer', 'a3_viewer', '+919876500103', 'a3_viewer@example.com', 'hash', 'A3 Viewer')`
  );
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at)
     VALUES
     ('tok_a3_owner1', 'frm_a3_owner1', ?),
     ('tok_a3_owner2', 'frm_a3_owner2', ?),
     ('tok_a3_viewer', 'frm_a3_viewer', ?),
     ('tok_a3_expired', 'frm_a3_owner1', ?)`,
    [futureIso, futureIso, futureIso, pastIso]
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES
     ('fld_a3_1', 'Owner1 Field', 'frm_a3_owner1', 11.1, 77.1, 'Sugarcane', 'Vegetative', 'Clay Loam', 3.0, 'SNS-A3-1', 35, 18),
     ('fld_a3_2', 'Owner2 Field', 'frm_a3_owner2', 11.2, 77.2, 'Cotton', 'Flowering', 'Loamy', 2.5, 'SNS-A3-2', 30, 15)`
  );

  // Grant VIEWER membership on fld_a3_1
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_name, member_phone, member_email, role, field_ids, status)
     VALUES ('mem_a3_viewer', 'frm_a3_owner1', 'A3 Viewer', '+919876500103', 'a3_viewer@example.com', 'VIEWER', '["fld_a3_1"]', 'ACTIVE')`
  );

  // Mock external Sarvam API calls so zero real API credits are used
  const secretKey = process.env.SARVAM_API_KEY!;
  const originalFetch = global.fetch;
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

  global.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : input?.url || '';
    if (url.includes('/chat/completions')) {
      const bodyObj = init?.body ? JSON.parse(String(init.body)) : {};
      if (bodyObj.stream) {
        const sse =
          'data: {"choices":[{"delta":{"content":"Irrigate lightly."}}]}\n\n' +
          'data: [DONE]\n\n';
        return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: 'मिट्टी की नमी कम है।' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    if (url.includes('/text-to-speech')) {
      return new Response(JSON.stringify({ audios: ['UklGRg=='] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/speech-to-text')) {
      return new Response(
        JSON.stringify({ transcript: 'Check soil moisture', language_code: 'en-IN', language_probability: 0.96 }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    return new Response('Not mocked', { status: 500 });
  }) as any;

  const sampleContext = {
    inputs: {
      field_id: 'fld_a3_1',
      field_name: 'Owner1 Field',
      crop_type: 'Sugarcane',
      crop_stage: 'Vegetative',
      soil_type: 'Clay Loam',
      area_acres: 3.0,
      soil_moisture_pct: 17.5,
      soil_temp_c: 28,
      air_temp_c: 31,
      humidity_pct: 55,
      forecast_rain_prob_pct: 10,
      forecast_rain_48h_mm: 0,
    },
    outputs: {
      action: 'IRRIGATE_FULL',
      recommended_water_mm: 20,
      recommended_volume_liters: 8000,
      pump_duration_formatted: '45m',
      confidence_score: 0.9,
      reasoning: 'Moisture below threshold',
    },
  };

  try {
    console.log('\n[1/5] Strict authentication & demo-fallback prevention...');
    {
      const unauthTranslate = await translateRoute.POST(
        makeJsonRequest('http://localhost/api/chat/translate', 'POST', { text: 'Hello', targetLang: 'hi' })
      );
      const unauthChatPost = await predictorChatRoute.POST(
        makeJsonRequest('http://localhost/api/predictor/chat', 'POST', {
          user_message: 'Should I irrigate?',
          prediction_context: sampleContext,
        })
      );
      const unauthChatGet = await predictorChatRoute.GET(
        makeJsonRequest('http://localhost/api/predictor/chat', 'GET')
      );
      const unauthTts = await ttsRoute.POST(
        makeJsonRequest('http://localhost/api/voice/tts', 'POST', { text: 'Irrigate now', language: 'en' })
      );
      const fd = new FormData();
      fd.append('audio', new Blob([Buffer.alloc(100, 1)], { type: 'audio/webm' }), 'test.webm');
      const unauthStt = await sttRoute.POST(makeFormRequest('http://localhost/api/voice/stt', fd));
      const unauthSttLog = await sttLogRoute.POST(
        makeJsonRequest('http://localhost/api/voice/stt/log', 'POST', {
          transcript: 'Hello',
          languageCode: 'en-IN',
          audioBytes: 100,
        })
      );

      check(
        unauthTranslate.status === 401 &&
          unauthChatPost.status === 401 &&
          unauthChatGet.status === 401 &&
          unauthTts.status === 401 &&
          unauthStt.status === 401 &&
          unauthSttLog.status === 401,
        '1 & 3. All Sarvam endpoints return 401 when unauthenticated (even with ENABLE_DEMO_ACCOUNT=true)'
      );

      const invalidTok = await translateRoute.POST(
        makeJsonRequest(
          'http://localhost/api/chat/translate',
          'POST',
          { text: 'Hello', targetLang: 'hi' },
          { token: 'nonexistent-token' }
        )
      );
      const expiredTok = await ttsRoute.POST(
        makeJsonRequest(
          'http://localhost/api/voice/tts',
          'POST',
          { text: 'Hello', language: 'en' },
          { token: 'tok_a3_expired' }
        )
      );
      check(invalidTok.status === 401 && expiredTok.status === 401, '2. Invalid and expired session tokens return 401');
    }

    console.log('\n[2/5] Field-level RBAC & VIEWER read-only enforcement...');
    {
      const crossFarmerRes = await predictorChatRoute.POST(
        makeJsonRequest(
          'http://localhost/api/predictor/chat',
          'POST',
          {
            user_message: 'Check field',
            prediction_context: { ...sampleContext, inputs: { ...sampleContext.inputs, field_id: 'fld_a3_2' } },
          },
          { token: 'tok_a3_owner1' }
        )
      );
      check(crossFarmerRes.status === 403, '5. Cross-farmer field access on /api/predictor/chat returns 403');

      const viewerRes = await predictorChatRoute.POST(
        makeJsonRequest(
          'http://localhost/api/predictor/chat',
          'POST',
          {
            user_message: 'register field named HackField 5 acres',
            prediction_context: sampleContext,
          },
          { token: 'tok_a3_viewer' }
        )
      );
      const viewerSse = await viewerRes.text();
      check(
        viewerRes.status === 200 &&
          viewerSse.includes('"canIrrigateNow":false') &&
          viewerSse.includes('"canScheduleOptimal":false') &&
          viewerSse.includes('"canRegisterField":false'),
        '6. VIEWER can read shared field chat but action triggers remain read-only (all false)'
      );
    }

    console.log('\n[3/5] Authorized functionality & identity integrity...');
    {
      const trRes = await translateRoute.POST(
        makeJsonRequest(
          'http://localhost/api/chat/translate',
          'POST',
          { text: 'Soil moisture is low.', targetLang: 'hi' },
          { token: 'tok_a3_owner1' }
        )
      );
      const trJson = await trRes.json();
      check(
        trRes.status === 200 && trJson.success === true && trJson.translatedText === 'मिट्टी की नमी कम है।',
        '4a & 11a. Authorized translation works via mocked Sarvam API'
      );

      const ttsRes = await ttsRoute.POST(
        makeJsonRequest(
          'http://localhost/api/voice/tts',
          'POST',
          { text: 'Irrigate now.', language: 'en' },
          { token: 'tok_a3_owner1' }
        )
      );
      const ttsJson = await ttsRes.json();
      check(
        ttsRes.status === 200 && ttsJson.success === true && ttsJson.audioBase64 === 'UklGRg==',
        '4b & 11b. Authorized TTS works via mocked Sarvam bulbul:v1'
      );

      // Spoofed farmerId in FormData MUST be ignored in favor of authenticated session farmer.id
      const fd = new FormData();
      fd.append('audio', new Blob([Buffer.alloc(120, 2)], { type: 'audio/webm' }), 'voice.webm');
      fd.append('farmerId', 'frm_a3_owner2');
      const sttRes = await sttRoute.POST(
        makeFormRequest('http://localhost/api/voice/stt', fd, { token: 'tok_a3_owner1' })
      );
      const sttJson = await sttRes.json();
      await new Promise((r) => setTimeout(r, 80));
      const loggedRow = await db.get<{ farmer_id: string }>(
        'SELECT farmer_id FROM voice_interactions_log ORDER BY id DESC LIMIT 1'
      );
      check(
        sttRes.status === 200 &&
          sttJson.transcript === 'Check soil moisture' &&
          loggedRow?.farmer_id === 'frm_a3_owner1',
        '4c & 11c. Authorized STT works and logs authenticated farmer.id (ignores spoofed farmerId)'
      );

      const sttLogRes = await sttLogRoute.POST(
        makeJsonRequest(
          'http://localhost/api/voice/stt/log',
          'POST',
          { transcript: 'Realtime check', languageCode: 'en-IN', audioBytes: 256 },
          { token: 'tok_a3_owner1' }
        )
      );
      const rtRow = await db.get<{ farmer_id: string }>(
        "SELECT farmer_id FROM voice_interactions_log WHERE transcript = 'Realtime check' ORDER BY id DESC LIMIT 1"
      );
      check(
        sttLogRes.status === 200 && rtRow?.farmer_id === 'frm_a3_owner1',
        '4d. /api/voice/stt/log records authenticated farmer.id instead of hardcoded farmer_01'
      );
    }

    console.log('\n[4/5] Per-user DB-backed rate limiting (429 + Retry-After + user isolation)...');
    {
      // SARVAM_RATE_LIMIT_TRANSLATE_MAX=2 in child env; Owner 1 already used 1 call above
      const tr2 = await translateRoute.POST(
        makeJsonRequest(
          'http://localhost/api/chat/translate',
          'POST',
          { text: 'Second call', targetLang: 'hi' },
          { token: 'tok_a3_owner1' }
        )
      );
      const tr3 = await translateRoute.POST(
        makeJsonRequest(
          'http://localhost/api/chat/translate',
          'POST',
          { text: 'Third call exceeds limit', targetLang: 'hi' },
          { token: 'tok_a3_owner1' }
        )
      );
      const retryAfter = Number(tr3.headers.get('retry-after'));
      check(
        tr2.status === 200 && tr3.status === 429 && Number.isFinite(retryAfter) && retryAfter >= 1,
        '7 & 8. Exceeding per-user rate limit returns HTTP 429 with valid Retry-After header',
        `tr2=${tr2.status}, tr3=${tr3.status}, retryAfter=${tr3.headers.get('retry-after')}`
      );

      // Owner 2 must still have full allowance
      const owner2Tr = await translateRoute.POST(
        makeJsonRequest(
          'http://localhost/api/chat/translate',
          'POST',
          { text: 'Owner 2 call', targetLang: 'hi' },
          { token: 'tok_a3_owner2' }
        )
      );
      check(
        owner2Tr.status === 200,
        '9. One user exhausting their rate limit does not consume another user allowance'
      );
    }

    console.log('\n[5/5] API key protection in responses & logs...');
    {
      const statusRes = await predictorChatRoute.GET(
        makeJsonRequest('http://localhost/api/predictor/chat', 'GET', undefined, { token: 'tok_a3_owner1' })
      );
      const statusText = await statusRes.text();
      assert(!statusText.includes(secretKey), 'GET status leaked SARVAM_API_KEY');
      assert(!capturedLogs.includes(secretKey), 'Logs leaked SARVAM_API_KEY');
      check(
        statusRes.status === 200 && !statusText.includes(secretKey) && !capturedLogs.includes(secretKey),
        '10. SARVAM_API_KEY never appears in client responses or logs'
      );
    }
  } finally {
    global.fetch = originalFetch;
    console.warn = origWarn;
    console.error = origError;
  }
}

async function main() {
  if (process.env.SASYAM_PHASE_A3_1_CHILD === '1') {
    await runChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a3-1-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A3_1_CHILD: '1',
        NODE_ENV: 'development',
        REQUIRE_AUTH: 'false',
        ENABLE_DEMO_ACCOUNT: 'true',
        SARVAM_API_KEY: 'test-secret-sarvam-key-do-not-leak',
        SARVAM_RATE_LIMIT_TRANSLATE_MAX: '2',
        SARVAM_RATE_LIMIT_CHAT_MAX: '5',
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
