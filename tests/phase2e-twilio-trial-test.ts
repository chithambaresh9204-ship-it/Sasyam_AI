import assert from 'assert';
import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { generateVAPIDKeys } from 'web-push';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string, detail?: string) {
  if (condition) {
    console.log(`  PASS: ${label}`);
    passed++;
  } else {
    console.error(`  FAIL: ${label}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

function makeRequest(url: string, options: { method?: string; token?: string; body?: any } = {}) {
  const { NextRequest } = require('next/server');
  const headers = new Headers();
  if (options.token) {
    headers.set('cookie', `sasyam_session=${options.token}`);
  }
  let rawBody: string | undefined;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    rawBody = JSON.stringify(options.body);
  }
  return new NextRequest(url, {
    method: options.method || 'GET',
    headers,
    body: rawBody,
  });
}

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { sendTwilioSms } = await import('../lib/notifications/twilio-sms-service');
  const { evaluateTelemetryAlerts } = await import('../lib/notifications/alert-engine');
  const { processQueuedDeliveries } = await import('../lib/notifications/delivery-worker');
  const settingsRoute = await import('../app/api/settings/notifications/route');

  await initDatabase();

  // Stub DNS for legitimate test Web Push endpoint inside offline sandbox
  const origLookup = dns.promises.lookup.bind(dns.promises);
  (dns.promises as any).lookup = async (hostname: string, opts?: any) => {
    if (String(hostname).toLowerCase() === 'fcm.googleapis.com') {
      const rec = [{ address: '142.250.72.202', family: 4 }];
      return opts?.all ? rec : rec[0];
    }
    return origLookup(hostname, opts);
  };

  const vapid = generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapid.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapid.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:alerts@sasyam.example.com';

  process.env.TWILIO_ACCOUNT_SID = 'AC99999999999999999999999999999999';
  process.env.TWILIO_AUTH_TOKEN = 'twilio_trial_test_token_0123456789';
  process.env.TWILIO_PHONE_NUMBER = '+15551234567';

  process.env.SENDGRID_API_KEY = 'SG.trial_test_sendgrid_key_placeholder';
  process.env.SENDGRID_FROM_EMAIL = 'alerts@sasyam.example.com';
  process.env.PUBLIC_APP_URL = 'https://alerts.sasyam.example.com';
  process.env.NOTIFICATION_HMAC_SECRET = 'test-hmac-secret-at-least-16-chars';

  console.log('\n[1/4] Direct sendTwilioSms HTTP 422 TWILIO_572002 classification & sanitization...');
  {
    const trial422 = await sendTwilioSms({
      toPhone: '+919876501234',
      body: 'Test alert',
      transport: async () => ({
        statusCode: 422,
        bodyText: JSON.stringify({
          code: 572002,
          message:
            'Trial account AC99999999999999999999999999999999 cannot send from +15551234567 to +919876501234 due to sender/destination restriction.',
        }),
      }),
    });

    check(trial422.outcome === 'PERMANENT_FAILURE', 'HTTP 422 TWILIO_572002 is PERMANENT_FAILURE (no retry)');
    check(trial422.responseStatus === 422, 'Preserves HTTP 422 response status');
    check(trial422.errorCode === 'TWILIO_572002', 'Preserves TWILIO_572002 error code');
    check(trial422.trialRestriction === true, 'Marks trialRestriction=true for TWILIO_572002');
    check(trial422.unsubscribedDestination === false, 'Does not misclassify TWILIO_572002 as carrier STOP');
    check(
      trial422.errorMessage.includes('TWILIO_572002') &&
        trial422.errorMessage.includes('sender/destination restriction') &&
        !trial422.errorMessage.includes('+919876501234') &&
        !trial422.errorMessage.includes('AC99999999999999999999999999999999'),
      'Preserves safe provider detail while redacting phone numbers and Account SID'
    );
    check(
      Boolean(trial422.userMessage) &&
        trial422.userMessage!.includes('trial account cannot send SMS to this destination'),
      'Provides clear user-facing trial explanation'
    );

    const perm400 = await sendTwilioSms({
      toPhone: '+919876501234',
      body: 'Test alert',
      transport: async () => ({
        statusCode: 400,
        bodyText: JSON.stringify({ code: 21211, message: 'Invalid To Phone Number' }),
      }),
    });
    check(perm400.outcome === 'PERMANENT_FAILURE' && perm400.errorCode === 'TWILIO_21211', 'Other 4xx permanent errors never retry');

    const retry429 = await sendTwilioSms({
      toPhone: '+919876501234',
      body: 'Test alert',
      transport: async () => ({
        statusCode: 429,
        bodyText: JSON.stringify({ code: 20429, message: 'Too Many Requests' }),
      }),
    });
    check(retry429.outcome === 'RETRYABLE_FAILURE', 'HTTP 429 remains RETRYABLE_FAILURE');
  }

  console.log('\n[2/4] Unified worker: TWILIO_572002 does NOT retry & keeps Email/Push independent...');
  {
    const nowIso = new Date().toISOString();
    const futureExpiry = new Date(Date.now() + 3600_000).toISOString();

    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      ['frm_trial_1', 'trial_farmer', '+919876509999', 'trial.farmer@example.com', 'hash', 'Trial Farmer']
    );
    await db.run(
      `INSERT INTO sessions (token, farmer_id, expires_at) VALUES (?, ?, ?)`,
      ['tok_trial_1', 'frm_trial_1', futureExpiry]
    );
    await db.run(
      `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
       VALUES (?, ?, ?, 11.0, 77.0, 'Paddy', 'Vegetative', 'Loamy', 2.0, 'SNS-TRIAL-1', 35, 16)`,
      ['fld_trial_1', 'Trial Paddy Block', 'frm_trial_1']
    );
    await db.run(
      `INSERT INTO sensors (id, field_id, model, status, data_source, last_seen)
       VALUES ('SNS-TRIAL-1', 'fld_trial_1', 'ESP32', 'ONLINE', 'HARDWARE', ?)`,
      [nowIso]
    );
    await db.run(
      `INSERT INTO field_alert_configs (
        id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct,
        sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes, updated_by, created_at, updated_at
      ) VALUES (?, ?, 1, 22, 26, 48, 30, 60, 30, 120, 'frm_trial_1', ?, ?)`,
      ['fac_trial_1', 'fld_trial_1', nowIso, nowIso]
    );

    await settingsRoute.PUT(
      makeRequest('http://localhost/api/settings/notifications', {
        method: 'PUT',
        token: 'tok_trial_1',
        body: {
          pushEnabled: true,
          pushConsent: true,
          smsEnabled: true,
          smsConsent: true,
          emailEnabled: true,
          emailConsent: true,
          minimumSeverity: 'WARNING',
          quietHoursEnabled: false,
          timezone: 'Asia/Kolkata',
        },
      })
    );

    await db.run(
      `INSERT INTO push_subscriptions (
        id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active, created_at, updated_at
      ) VALUES (?, 'FARMER', 'frm_trial_1', 'frm_trial_1', 'https://fcm.googleapis.com/fcm/send/trial-sub-1', ?, ?, 1, ?, ?)`,
      [
        'psb_trial_1',
        crypto.randomBytes(65).toString('base64url'),
        crypto.randomBytes(16).toString('base64url'),
        nowIso,
        nowIso,
      ]
    );

    const evalRes = await evaluateTelemetryAlerts({
      fieldId: 'fld_trial_1',
      sensorId: 'SNS-TRIAL-1',
      soilMoisturePct: 14.0,
      timestamp: nowIso,
      status: 'ACCEPTED',
      dataOrigin: 'LIVE_INGEST',
    });
    check(evalRes.created.length === 1, 'Critical moisture alert created');

    let twilioAttempts = 0;
    const workerSummary = await processQueuedDeliveries({
      alertId: evalRes.created[0].id,
      twilioTransport: async () => {
        twilioAttempts += 1;
        return {
          statusCode: 422,
          bodyText: JSON.stringify({
            code: 572002,
            message: 'Trial account cannot send SMS from US number to +919876509999.',
          }),
        };
      },
      sendGridTransport: async () => ({
        statusCode: 202,
        headers: { 'x-message-id': 'sg_trial_indep_1' },
        bodyText: '',
      }),
      pushTransport: async () => ({ statusCode: 201, headers: {}, body: '' }),
    });

    check(workerSummary.sentCount === 2 && workerSummary.failedCount === 1, 'EMAIL and PUSH send independently while SMS fails');
    check(twilioAttempts === 1, 'Twilio called exactly once');

    const smsRow = await db.get<any>(
      `SELECT * FROM notification_deliveries WHERE alert_id = ? AND channel = 'SMS'`,
      [evalRes.created[0].id]
    );
    const emailRow = await db.get<any>(
      `SELECT * FROM notification_deliveries WHERE alert_id = ? AND channel = 'EMAIL'`,
      [evalRes.created[0].id]
    );
    const pushRow = await db.get<any>(
      `SELECT * FROM notification_deliveries WHERE alert_id = ? AND channel = 'PUSH'`,
      [evalRes.created[0].id]
    );

    check(
      smsRow?.status === 'FAILED' &&
        smsRow?.next_retry_at === null &&
        smsRow?.provider_status === 'TWILIO_572002' &&
        String(smsRow?.last_error || '').includes('TWILIO_572002') &&
        String(smsRow?.last_error || '').includes('Trial account cannot send SMS') &&
        !String(smsRow?.last_error || '').includes('+919876509999'),
      'SMS delivery marked FAILED with TWILIO_572002, safe error text, and next_retry_at=NULL'
    );
    check(emailRow?.status === 'SENT', 'EMAIL delivery succeeded independently');
    check(pushRow?.status === 'SENT', 'PUSH delivery succeeded independently');

    const smsAttempt = await db.get<any>(
      `SELECT * FROM notification_delivery_attempts WHERE delivery_id = ?`,
      [smsRow.id]
    );
    check(
      smsAttempt?.result === 'PERMANENT_FAILURE' &&
        smsAttempt?.response_status === 422 &&
        smsAttempt?.error_code === 'TWILIO_572002' &&
        String(smsAttempt?.error_message || '').includes('TWILIO_572002'),
      'Attempt row logs PERMANENT_FAILURE, HTTP 422, TWILIO_572002, and safe message'
    );

    // Re-running worker must NOT retry TWILIO_572002
    const retryRun = await processQueuedDeliveries({
      alertId: evalRes.created[0].id,
      twilioTransport: async () => {
        twilioAttempts += 1;
        return { statusCode: 201, bodyText: JSON.stringify({ sid: 'SM_SHOULD_NOT_HAPPEN' }) };
      },
    });
    check(retryRun.claimedCount === 0 && twilioAttempts === 1, 'TWILIO_572002 is never automatically retried');

    const smsSup = await db.all<any>(`SELECT * FROM notification_suppressions WHERE channel = 'SMS'`);
    check(smsSup.length === 0, 'TWILIO_572002 does not create false unsubscribe suppression');
  }

  console.log('\n[3/4] POST /api/settings/notifications Send Test SMS on TWILIO_572002...');
  {
    const origFetch = globalThis.fetch;
    try {
      (globalThis as any).fetch = async () =>
        new Response(
          JSON.stringify({
            code: 572002,
            message: 'Trial account restriction between US sender and +919876509999.',
          }),
          { status: 422, headers: { 'content-type': 'application/json' } }
        );

      const res = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          token: 'tok_trial_1',
          body: { sendTestSms: true, testFieldId: 'fld_trial_1' },
        })
      );
      const json = await res.json();

      check(res.status === 422, 'Send Test SMS returns HTTP 422 on TWILIO_572002');
      check(json.success === false && json.status === 'FAILED', 'Never simulates success on TWILIO_572002');
      check(json.errorCode === 'TWILIO_572002' && json.trialRestriction === true, 'Exposes TWILIO_572002 & trialRestriction=true to UI');
      check(
        typeof json.message === 'string' &&
          json.message.includes('cannot send SMS to this destination') &&
          json.message.includes('Email and Web Push remain independent') &&
          !json.message.includes('+919876509999'),
        'Returns clear non-PII UI explanation'
      );

      const logRow = await db.get<any>(
        `SELECT * FROM sms_alerts_log WHERE farmer_id = 'frm_trial_1' ORDER BY id DESC LIMIT 1`
      );
      check(
        logRow?.status === 'FAILED' &&
          logRow?.phone === '[REDACTED]' &&
          String(logRow?.message || '').includes('TWILIO_572002'),
        'sms_alerts_log preserves TWILIO_572002 failure with redacted phone'
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  }

  console.log('\n[4/4] UI ChannelPreferencesCard handles trial restriction notice cleanly...');
  {
    const uiCode = fs.readFileSync(
      path.resolve(process.cwd(), 'components/notifications/ChannelPreferencesCard.tsx'),
      'utf8'
    );
    check(uiCode.includes('smsTrialNotice') && uiCode.includes('TWILIO_572002'), 'ChannelPreferencesCard renders persistent trial notice');
  }
}

async function main() {
  if (process.env.SASYAM_TWILIO_TRIAL_CHILD === '1') {
    await runCoreChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-twilio-trial-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_TWILIO_TRIAL_CHILD: '1',
        NODE_ENV: 'development',
        REQUIRE_AUTH: 'true',
        ENABLE_DEMO_ACCOUNT: 'true',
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
