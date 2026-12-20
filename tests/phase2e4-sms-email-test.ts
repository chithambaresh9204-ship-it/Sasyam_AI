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

function loadEnvVars(): Record<string, string> {
  const loaded: Record<string, string> = {};
  const envPath = path.resolve(process.cwd(), '.env');
  if (!fs.existsSync(envPath)) return loaded;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    loaded[key] = val;
  }
  return loaded;
}

function makeRequest(
  url: string,
  options: { method?: string; token?: string; headers?: Record<string, string>; body?: any; rawBody?: string } = {}
) {
  const { NextRequest } = require('next/server');
  const headers = new Headers(options.headers || {});
  if (options.token) {
    headers.set('cookie', `sasyam_session=${options.token}`);
  }
  let bodyContent: string | undefined = options.rawBody;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    bodyContent = JSON.stringify(options.body);
  }
  return new NextRequest(url, {
    method: options.method || 'GET',
    headers,
    body: bodyContent,
  });
}

function computeTwilioSig(url: string, formParams: Record<string, string>, authToken: string): string {
  let payload = url;
  for (const k of Object.keys(formParams).sort()) {
    payload += `${k}${formParams[k] ?? ''}`;
  }
  return crypto.createHmac('sha1', authToken).update(payload, 'utf8').digest('base64');
}

function signSendGridWebhook(
  rawBody: string,
  timestamp: string,
  privateKey: crypto.KeyObject
): string {
  return crypto
    .sign('sha256', Buffer.concat([Buffer.from(timestamp, 'utf8'), Buffer.from(rawBody, 'utf8')]), privateKey)
    .toString('base64');
}

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const {
    buildTwilioStatusCallbackUrl,
    getTwilioConfigStatus,
    sendTwilioSms,
    verifyTwilioWebhookSignature,
  } = await import('../lib/notifications/twilio-sms-service');
  const {
    buildSafeAlertEmail,
    createSignedUnsubscribeToken,
    escapeHtml,
    getSendGridConfigStatus,
    normalizeSendGridMessageId,
    sendSendGridEmail,
    verifySendGridWebhookSignature,
    verifySignedUnsubscribeToken,
  } = await import('../lib/notifications/sendgrid-email-service');
  const {
    cancelPendingDeliveriesForAlert,
    enqueueAlertDeliveries,
    processQueuedDeliveries,
  } = await import('../lib/notifications/delivery-worker');
  const { evaluateQuietHoursSchedule } = await import('../lib/notifications/quiet-hours');
  const {
    computeDestinationHmac,
    getNotificationHmacConfigStatus,
    getNotificationHmacSecret,
    isDestinationSuppressed,
    liftDestinationSuppression,
    maskContactAddress,
    suppressDestination,
  } = await import('../lib/notifications/suppressions');
  const {
    handleSendGridWebhookRequest,
    handleTwilioWebhookRequest,
    processSignedUnsubscribeToken,
  } = await import('../lib/notifications/webhook-handlers');
  const { processQueuedWebPushDeliveries } = await import('../lib/notifications/web-push-service');
  const { resolveFieldNotificationRecipients } = await import('../lib/notifications/recipient-resolver');
  const { evaluateTelemetryAlerts, muteAlert, resolveAlert } = await import('../lib/notifications/alert-engine');
  const { dispatchCriticalSmsAlert } = await import('../lib/notifications/sms');
  const settingsRoute = await import('../app/api/settings/notifications/route');
  const workerRoute = await import('../app/api/notifications/deliveries/process/route');
  const twilioWebhookRoute = await import('../app/api/notifications/webhooks/twilio/route');
  const sendgridWebhookRoute = await import('../app/api/notifications/webhooks/sendgrid/route');
  const unsubscribeRoute = await import('../app/api/notifications/unsubscribe/route');

  // Offline DNS stub strictly for legitimate test push domains
  const originalDnsLookup = dns.promises.lookup.bind(dns.promises);
  (dns.promises as any).lookup = async (hostname: string, opts?: any) => {
    if (String(hostname).toLowerCase() === 'fcm.googleapis.com') {
      const rec = [{ address: '142.250.72.202', family: 4 }];
      return opts?.all ? rec : rec[0];
    }
    return originalDnsLookup(hostname, opts);
  };

  await initDatabase();

  // Seed owner, manager (sharing phone edge case check), second owner sharing same phone (STOP isolation test!), viewer
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_o1', 'u_2e4_o1', '+919900000801', 'o1_2e4@sasyam.ai', 'hash', 'Owner 1')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_o2', 'u_2e4_o2', '+919900000809', 'o2_2e4@sasyam.ai', 'hash', 'Owner 2')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_mgr', 'u_2e4_mgr', '+919900000802', 'mgr_2e4@sasyam.ai', 'hash', 'Manager 2E4')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_view', 'u_2e4_view', '+919900000803', 'view_2e4@sasyam.ai', 'hash', 'Viewer 2E4')"
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e4_1', 'East Block <Cotton> & "Co"', 'f_2e4_o1', 11.1, 77.1, 'Cotton', 'Mid-season', 'Loamy', 3.0, 'SNS-2E4-1', 35.0, 18.0)`
  );
  await db.run(
    `INSERT INTO field_alert_configs (id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct, sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes)
     VALUES ('cfg_2e4_1', 'fld_2e4_1', TRUE, 20, 26, 44, 30, 60, 15, 10)`
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source, last_seen) VALUES ('SNS-2E4-1', 'fld_2e4_1', 'ESP32', 'ONLINE', 'HARDWARE', ?)",
    [new Date().toISOString()]
  );

  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e4_mgr', 'f_2e4_o1', '+919900000802', 'mgr_2e4@sasyam.ai', 'Manager 2E4', 'MANAGER', '["fld_2e4_1"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e4_view', 'f_2e4_o1', '+919900000803', 'view_2e4@sasyam.ai', 'Viewer 2E4', 'VIEWER', '["fld_2e4_1"]', 'ACTIVE')`
  );

  const futureExpiry = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e4_o1', 'f_2e4_o1', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e4_o2', 'f_2e4_o2', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e4_mgr', 'f_2e4_mgr', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e4_view', 'f_2e4_view', ?)", [futureExpiry]);

  // Set HMAC secret & canonical origin
  process.env.NOTIFICATION_HMAC_SECRET = 'test-hmac-secret-2e4-strong-key';
  process.env.PUBLIC_APP_URL = 'https://sasyam.example.com';

  // 1. Fail-Closed Provider Configuration Tests (Missing credentials / sender / invalid configs -> NO simulated success!)
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_PHONE_NUMBER;
  delete process.env.TWILIO_MESSAGING_SERVICE_SID;
  delete process.env.SENDGRID_API_KEY;
  delete process.env.SENDGRID_FROM_EMAIL;
  delete process.env.SENDGRID_WEBHOOK_PUBLIC_KEY;

  assert.strictEqual(getTwilioConfigStatus().configured, false, 'Missing Twilio env fails closed');
  assert.strictEqual(getSendGridConfigStatus().configured, false, 'Missing SendGrid env fails closed');

  const unconfTwilioRes = await sendTwilioSms({ toPhone: '+919900000801', body: 'Hello' });
  assert.strictEqual(unconfTwilioRes.outcome, 'PERMANENT_FAILURE', 'Twilio refuses dispatch when unconfigured');
  assert.strictEqual(unconfTwilioRes.errorCode, 'TWILIO_NOT_CONFIGURED');

  const unconfSgRes = await sendSendGridEmail({
    toEmail: 'o1_2e4@sasyam.ai',
    subject: 'Test',
    textBody: 'Plain',
    htmlBody: '<p>HTML</p>',
  });
  assert.strictEqual(unconfSgRes.outcome, 'PERMANENT_FAILURE', 'SendGrid refuses dispatch when unconfigured');
  assert.strictEqual(unconfSgRes.errorCode, 'SENDGRID_NOT_CONFIGURED');

  // Enable explicit consent for Owner 1 (all 3 channels), Owner 2 (SMS consent for STOP isolation), Manager (Email only), Viewer (all 3, must stay excluded!)
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_o1',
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
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_o2',
      body: { smsEnabled: true, smsConsent: true, minimumSeverity: 'INFO' },
    })
  );
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_mgr',
      body: { emailEnabled: true, emailConsent: true, minimumSeverity: 'WARNING' },
    })
  );
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_view',
      body: { smsEnabled: true, smsConsent: true, emailEnabled: true, emailConsent: true, minimumSeverity: 'INFO' },
    })
  );

  // Legacy POST SMS bypass must be rejected (`400`), while Test SMS without Twilio credentials fails closed (`503`, NOT `SIMULATED`!)
  const legacyBypassRes = await settingsRoute.POST(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'POST',
      token: 'tok_2e4_o1',
      body: { smsEnabled: true, smsPhone: '+919900000801' },
    })
  );
  assert.strictEqual(legacyBypassRes.status, 400, 'Legacy POST SMS bypass rejected cleanly');

  const unconfTestSmsApi = await settingsRoute.POST(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'POST',
      token: 'tok_2e4_o1',
      body: { sendTestSms: true, testFieldId: 'fld_2e4_1' },
    })
  );
  assert.strictEqual(unconfTestSmsApi.status, 503, 'Test SMS API fails closed with 503 when Twilio unconfigured (never simulated success)');

  const legacySmsHelper = await dispatchCriticalSmsAlert({
    farmerId: 'f_2e4_o1',
    fieldId: 'fld_2e4_1',
    fieldName: 'East Block',
    alertType: 'MOISTURE_CRITICAL',
    severity: 'CRITICAL',
    moisturePct: 14,
  });
  assert.strictEqual(legacySmsHelper.sent, false);
  assert.strictEqual(legacySmsHelper.status, 'UNCONFIGURED', 'dispatchCriticalSmsAlert never reports simulated success');

  // 2. Configure Mocked Twilio & SendGrid + VAPID Credentials cleanly
  const vapidKeys = generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:alerts@sasyam.example.com';

  process.env.TWILIO_ACCOUNT_SID = 'AC11111111111111111111111111111111';
  process.env.TWILIO_AUTH_TOKEN = 'twilio_test_auth_token_0123456789';
  process.env.TWILIO_PHONE_NUMBER = '+15551230001';

  const sgKeyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sgPubPem = sgKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  process.env.SENDGRID_API_KEY = 'SG.test_sendgrid_api_key_placeholder';
  process.env.SENDGRID_FROM_EMAIL = 'alerts@sasyam.example.com';
  process.env.SENDGRID_FROM_NAME = 'Sasyam AI Alerts';
  process.env.SENDGRID_WEBHOOK_PUBLIC_KEY = sgPubPem;

  // Test invalid Twilio sender / SendGrid missing sender
  process.env.TWILIO_PHONE_NUMBER = 'not-e164';
  assert.strictEqual(getTwilioConfigStatus().configured, false, 'Invalid sender phone fails Twilio config');
  process.env.TWILIO_MESSAGING_SERVICE_SID = 'MG22222222222222222222222222222222';
  assert.strictEqual(getTwilioConfigStatus().configured, true, 'Messaging Service SID satisfies Twilio sender config');

  // Register push subscription for Owner 1 to verify unified multi-channel worker keeps PUSH intact alongside SMS/EMAIL
  const nowIso = new Date().toISOString();
  await db.run(
    `INSERT INTO push_subscriptions (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active, created_at, updated_at)
     VALUES ('psb_2e4_1', 'FARMER', 'f_2e4_o1', 'f_2e4_o1', 'https://fcm.googleapis.com/fcm/send/2e4-dev-1', 'BP_${'A'.repeat(40)}', 'AUTH_${'B'.repeat(16)}', TRUE, ?, ?)`,
    [nowIso, nowIso]
  );

  // Verify HTML escaping & non-leaky email content
  assert(!escapeHtml('<script>alert(1)</script>').includes('<script>'), 'escapeHtml neutralizes XSS tags');
  const builtEmail = buildSafeAlertEmail({
    alert: {
      id: 'ALT-XSS-1',
      fieldId: 'fld_2e4_1',
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      title: 'Dry <script>',
      message: 'Moisture 15% & pump OFF',
    },
    fieldName: 'East Block <Cotton> & "Co"',
    principalType: 'FARMER',
    principalId: 'f_2e4_o1',
  });
  assert(!builtEmail.htmlBody.includes('<script>'), 'Alert email escapes user-controlled field/title HTML');
  assert(builtEmail.textBody.includes('token=') && !builtEmail.textBody.includes('o1_2e4@sasyam.ai'), 'Email unsubscribe uses signed token, never raw email link');

  // 3. Multi-channel Enqueue -> Strict Channel Routing -> SENT (not DELIVERED!)
  const t0 = new Date('2026-12-04T06:00:00.000Z');
  const alertEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e4_1',
    sensorId: 'SNS-2E4-1',
    soilMoisturePct: 16.0,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(alertEval.created.length, 1);
  const alt1 = alertEval.created[0];

  const queuedRows = await db.all<any>(
    'SELECT * FROM notification_deliveries WHERE alert_id = ? ORDER BY channel, recipient_principal_id',
    [alt1.id]
  );
  // Owner 1 gets PUSH + SMS + EMAIL (3); Manager gets EMAIL (1); Viewer gets 0! Total = 4
  assert.strictEqual(queuedRows.length, 4, 'Independently enqueues PUSH, SMS, EMAIL for authorized principals and excludes VIEWER');
  assert(!queuedRows.some((r: any) => r.recipient_principal_id === 'f_2e4_view'), 'VIEWER receives 0 queued deliveries');

  let pushHits = 0;
  let twilioHits = 0;
  let sendGridHits = 0;
  const twilioSids: string[] = [];
  const sgMsgIds: string[] = [];

  const workerSummary = await processQueuedDeliveries({
    alertId: alt1.id,
    now: t0,
    pushTransport: async () => {
      pushHits += 1;
      return { statusCode: 201 };
    },
    twilioTransport: async (_url, init) => {
      twilioHits += 1;
      assert(init.body.includes('StatusCallback=https%3A%2F%2Fsasyam.example.com%2Fapi%2Fnotifications%2Fwebhooks%2Ftwilio'), 'Twilio sends canonical StatusCallback');
      const sid = `SM_TEST_${twilioHits}`;
      twilioSids.push(sid);
      return { statusCode: 201, bodyText: JSON.stringify({ sid, status: 'queued' }) };
    },
    sendGridTransport: async () => {
      sendGridHits += 1;
      const mid = `sg_msg_${sendGridHits}`;
      sgMsgIds.push(mid);
      return { statusCode: 202, headers: { 'x-message-id': mid }, bodyText: '' };
    },
  });

  assert.strictEqual(pushHits, 1, 'PUSH routed solely to Web Push transport');
  assert.strictEqual(twilioHits, 1, 'SMS routed solely to Twilio transport');
  assert.strictEqual(sendGridHits, 2, 'EMAIL routed solely to SendGrid transport');
  assert.strictEqual(workerSummary.sentCount, 4);

  const postSend = await db.all<any>('SELECT * FROM notification_deliveries WHERE alert_id = ?', [alt1.id]);
  assert(postSend.every((r: any) => r.status === 'SENT' && r.status !== 'DELIVERED'), 'Initial Twilio 201 & SendGrid 202 stay SENT, NEVER DELIVERED');
  const smsRow1 = postSend.find((r: any) => r.channel === 'SMS');
  const emailRowOwner = postSend.find((r: any) => r.channel === 'EMAIL' && r.recipient_farmer_id === 'f_2e4_o1');
  assert.strictEqual(smsRow1.provider_message_id, 'SM_TEST_1');

  // 4. Twilio Webhook Security, Delivery Status, Replay, Out-of-order Non-Regression & STOP/START Isolation
  const canonicalTwilioUrl = 'https://sasyam.example.com/api/notifications/webhooks/twilio';
  const badSigWebhook = await twilioWebhookRoute.POST(
    makeRequest('http://evil-spoofed-host.internal/api/notifications/webhooks/twilio', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': 'invalid-sig',
      },
      rawBody: new URLSearchParams({ MessageSid: 'SM_TEST_1', MessageStatus: 'delivered' }).toString(),
    })
  );
  assert.strictEqual(badSigWebhook.status, 401, 'Twilio webhook rejects forged signature');

  // Even when req Host header differs, signature MUST verify against canonical PUBLIC_APP_URL!
  const deliveredParams = { MessageSid: 'SM_TEST_1', MessageStatus: 'delivered' };
  const validDeliveredSig = computeTwilioSig(canonicalTwilioUrl, deliveredParams, process.env.TWILIO_AUTH_TOKEN!);
  const okDeliveredWebhook = await twilioWebhookRoute.POST(
    makeRequest('http://127.0.0.1:3000/api/notifications/webhooks/twilio', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        host: 'attacker-proxy.example',
        'x-twilio-signature': validDeliveredSig,
      },
      rawBody: new URLSearchParams(deliveredParams).toString(),
    })
  );
  assert.strictEqual(okDeliveredWebhook.status, 200, 'Twilio webhook validates strictly against canonical PUBLIC_APP_URL');
  let refreshedSms = await db.get<any>('SELECT status, delivered_at FROM notification_deliveries WHERE id = ?', [smsRow1.id]);
  assert.strictEqual(refreshedSms.status, 'DELIVERED', 'Verified Twilio StatusCallback transitions SENT -> DELIVERED');
  assert(Boolean(refreshedSms.delivered_at));

  // Duplicate webhook replay deduplicated + out-of-order late 'sent' callback cannot regress DELIVERED!
  const replayTwilio = await twilioWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/twilio', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': validDeliveredSig,
      },
      rawBody: new URLSearchParams(deliveredParams).toString(),
    })
  );
  assert.strictEqual((await replayTwilio.json()).deduplicated, true, 'Duplicate Twilio callback deduplicated cleanly');

  const staleSentParams = { MessageSid: 'SM_TEST_1', MessageStatus: 'sent' };
  const staleSentWebhook = await twilioWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/twilio', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(canonicalTwilioUrl, staleSentParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(staleSentParams).toString(),
    })
  );
  assert.strictEqual(staleSentWebhook.status, 200);
  refreshedSms = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [smsRow1.id]);
  assert.strictEqual(refreshedSms.status, 'DELIVERED', 'Out-of-order sent callback cannot regress DELIVERED');

  // Inbound STOP suppresses destination without overwriting unrelated farmer accounts, and START lifts carrier suppression without bypassing account opt-out!
  const stopParams = { MessageSid: 'SM_INBOUND_STOP_1', From: '+919900000801', Body: 'STOP' };
  const stopWebhook = await twilioWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/twilio', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(canonicalTwilioUrl, stopParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(stopParams).toString(),
    })
  );
  assert.strictEqual(stopWebhook.status, 200);
  assert.strictEqual((await isDestinationSuppressed('SMS', '+919900000801')).suppressed, true, 'Twilio STOP creates HMAC suppression');

  // Verify raw phone number is NOT stored plaintext inside notification_suppressions
  const rawSupCheck = await db.all<any>('SELECT destination_hmac, reason FROM notification_suppressions');
  assert(!JSON.stringify(rawSupCheck).includes('9900000801'), 'Suppression table stores HMAC identifier, never raw phone');
  assert.strictEqual(rawSupCheck[0].destination_hmac, computeDestinationHmac('SMS', '+919900000801'));

  // Account-level sms_opted_out_at MUST remain null (STOP creates destination suppression without mutating account preferences)
  const o1PrefAfterStop = await db.get<any>(
    'SELECT sms_opted_out_at, sms_enabled FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
    ['f_2e4_o1']
  );
  assert.strictEqual(o1PrefAfterStop.sms_opted_out_at, null, 'STOP does not mutate Owner 1 account sms_opted_out_at');
  const o2PrefAfterStop = await db.get<any>(
    'SELECT sms_opted_out_at, sms_enabled FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
    ['f_2e4_o2']
  );
  assert.strictEqual(o2PrefAfterStop.sms_opted_out_at, null, 'STOP does not blindly alter unrelated owner preferences');

  // Even so, Owner 1 SMS delivery is blocked at resolver due to destination suppression
  const resAfterStop = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e4_1', severity: 'CRITICAL' });
  assert(
    !resAfterStop.recipients.find((r) => r.farmerId === 'f_2e4_o1')?.eligibleChannels.includes('SMS'),
    'Suppressed phone excludes SMS eligibility'
  );

  // Now Owner 1 explicitly opts out SMS at account level, THEN Twilio receives START -> START lifts STOP suppression ONLY, must NOT re-enable account SMS opt-out!
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_o1',
      body: { optOutSms: true },
    })
  );
  const startParams = { MessageSid: 'SM_INBOUND_START_1', From: '+919900000801', Body: 'START' };
  await twilioWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/twilio', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(canonicalTwilioUrl, startParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(startParams).toString(),
    })
  );
  assert.strictEqual((await isDestinationSuppressed('SMS', '+919900000801')).suppressed, false, 'Twilio START lifts destination carrier block');
  const resAfterStart = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e4_1', severity: 'CRITICAL' });
  assert(
    !resAfterStart.recipients.find((r) => r.farmerId === 'f_2e4_o1')?.eligibleChannels.includes('SMS'),
    'Twilio START never overrides independent account-level sms_opted_out_at'
  );

  // 5. SendGrid Signed Event Webhook (ECDSA + Timestamp Replay + .filter Suffix + Bounce/Spam/Unsubscribe)
  const nowSec = Math.floor(Date.now() / 1000);
  const sgDeliveryMsgId = String(emailRowOwner.provider_message_id);
  const sgBatch = [
    { event: 'delivered', email: 'o1_2e4@sasyam.ai', sg_event_id: 'sg_ev_deliv_1', sg_message_id: `${sgDeliveryMsgId}.filterdrecv-abc123` },
    { event: 'deferred', email: 'mgr_2e4@sasyam.ai', sg_event_id: 'sg_ev_defer_1', sg_message_id: `${sgMsgIds[1]}.filter02` },
    { event: 'bounce', email: 'mgr_2e4@sasyam.ai', sg_event_id: 'sg_ev_bounce_1', sg_message_id: `${sgMsgIds[1]}.filter03`, type: 'bounce' },
  ];
  const rawSgBody = JSON.stringify(sgBatch);
  const tsStr = String(nowSec);
  const validSgSig = signSendGridWebhook(rawSgBody, tsStr, sgKeyPair.privateKey);

  // Reject stale timestamp (>5m old) & invalid signature
  const staleSg = await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': signSendGridWebhook(rawSgBody, String(nowSec - 600), sgKeyPair.privateKey),
        'x-twilio-email-event-webhook-timestamp': String(nowSec - 600),
      },
      rawBody: rawSgBody,
    })
  );
  assert.strictEqual(staleSg.status, 401, 'Rejects stale SendGrid timestamp (>300s)');

  const forgedSg = await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
        'x-twilio-email-event-webhook-timestamp': tsStr,
      },
      rawBody: rawSgBody,
    })
  );
  assert.strictEqual(forgedSg.status, 401, 'Rejects forged SendGrid ECDSA signature');

  // Valid signed batch ->Owner EMAIL becomes DELIVERED (matched via .filter suffix), Manager EMAIL bounces -> FAILED + suppressed!
  const okSg = await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': validSgSig,
        'x-twilio-email-event-webhook-timestamp': tsStr,
      },
      rawBody: rawSgBody,
    })
  );
  assert.strictEqual(okSg.status, 200);
  const okSgJson = await okSg.json();
  assert.strictEqual(okSgJson.processedCount, 3);

  const ownerEmailAfter = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [emailRowOwner.id]);
  const mgrEmailRow = postSend.find((r: any) => r.channel === 'EMAIL' && r.recipient_farmer_id === 'f_2e4_mgr');
  const mgrEmailAfter = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [mgrEmailRow.id]);
  assert.strictEqual(ownerEmailAfter.status, 'DELIVERED', 'SendGrid delivered event transitions .filter-suffixed EMAIL -> DELIVERED');
  assert.strictEqual(mgrEmailAfter.status, 'FAILED', 'SendGrid bounce transitions EMAIL -> FAILED');
  assert.strictEqual((await isDestinationSuppressed('EMAIL', 'mgr_2e4@sasyam.ai')).suppressed, true, 'Hard bounce suppresses email destination');

  // Duplicate event delivery + out-of-order regression check
  const dupSg = await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': validSgSig,
        'x-twilio-email-event-webhook-timestamp': tsStr,
      },
      rawBody: rawSgBody,
    })
  );
  assert.strictEqual((await dupSg.json()).deduplicatedCount, 3, 'Duplicate SendGrid batch deduplicated by sg_event_id');

  // Signed Single-Use Unsubscribe Token + Replay Rejection
  const unsubToken = createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'f_2e4_o1' })!;
  const getConfirmPage = await unsubscribeRoute.GET(
    makeRequest(`http://localhost/api/notifications/unsubscribe?token=${encodeURIComponent(unsubToken)}`)
  );
  assert.strictEqual(getConfirmPage.status, 200, 'GET unsubscribe validates signed token without mutating preference prematurely');
  const stillEnabledBeforePost = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e4_1', severity: 'CRITICAL' });
  assert(
    stillEnabledBeforePost.recipients.find((r) => r.farmerId === 'f_2e4_o1')?.eligibleChannels.includes('EMAIL'),
    'GET preview alone does not opt out account'
  );

  const execUnsub = await unsubscribeRoute.POST(
    makeRequest('http://localhost/api/notifications/unsubscribe', {
      method: 'POST',
      body: { token: unsubToken },
    })
  );
  assert.strictEqual(execUnsub.status, 200, 'Signed POST unsubscribe succeeds');
  assert.strictEqual((await isDestinationSuppressed('EMAIL', 'o1_2e4@sasyam.ai')).suppressed, true);
  const replayUnsub = await unsubscribeRoute.POST(
    makeRequest('http://localhost/api/notifications/unsubscribe', {
      method: 'POST',
      body: { token: unsubToken },
    })
  );
  assert.strictEqual(replayUnsub.status, 409, 'Single-use unsubscribe token resists replay');

  // 6. Quiet Hours (Daytime, Overnight, IANA Timezone, DST Transitions, Deferred Count=0, Cancellation)
  // Overnight 22:00 - 06:00 in Asia/Kolkata (UTC+5:30):
  // 2026-12-04T18:00:00Z = 23:30 IST (inside overnight quiet window) -> resumes at 2026-12-05 06:00 IST = 2026-12-05T00:30:00.000Z!
  const qNight = evaluateQuietHoursSchedule({
    now: new Date('2026-12-04T18:00:00.000Z'),
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '06:00',
    timezone: 'Asia/Kolkata',
  });
  assert.strictEqual(qNight.inQuietHours, true);
  assert.strictEqual(qNight.resumeAtIso, '2026-12-05T00:30:00.000Z', 'Overnight IST quiet window resolves exact UTC end timestamp');

  // Daytime 14:00 IST = 08:30Z -> NOT in quiet hours
  const qDay = evaluateQuietHoursSchedule({
    now: new Date('2026-12-04T08:30:00.000Z'),
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '06:00',
    timezone: 'Asia/Kolkata',
  });
  assert.strictEqual(qDay.inQuietHours, false);

  // DST Spring-Forward in America/New_York: 2026-03-08 02:00 EST jumps to 03:00 EDT!
  // At 2026-03-08T04:00:00Z = 23:00 EST (Mar 7), overnight 22:00->06:00 ends Mar 8 06:00 EDT (UTC-4 = 10:00:00Z, NOT 11:00:00Z!)
  const qDstSpring = evaluateQuietHoursSchedule({
    now: new Date('2026-03-08T04:00:00.000Z'),
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '06:00',
    timezone: 'America/New_York',
  });
  assert.strictEqual(qDstSpring.inQuietHours, true);
  assert.strictEqual(qDstSpring.resumeAtIso, '2026-03-08T10:00:00.000Z', 'DST spring-forward resolves 06:00 EDT = 10:00Z');

  // Worker quiet-hours integration: deferred delivery stays QUEUED with attempt_count=0 and is cancelled on alert resolve
  // Enable SMS fresh for Owner 2 with quiet hours 22:00-06:00 IST
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_o2',
      body: {
        smsEnabled: true,
        smsConsent: true,
        minimumSeverity: 'WARNING',
        quietHoursEnabled: true,
        quietHoursStart: '22:00',
        quietHoursEnd: '06:00',
        timezone: 'Asia/Kolkata',
      },
    })
  );
  // Lift carrier suppression for +919900000801 from earlier
  const o2FieldId = 'fld_2e4_o2';
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e4_o2', 'Quiet Field', 'f_2e4_o2', 12.0, 78.0, 'Maize', 'Initial', 'Loamy', 2.0, 'SNS-2E4-Q', 30.0, 15.0)`
  );
  await db.run(
    `INSERT INTO sensors (id, field_id, model, status, data_source, last_seen)
     VALUES ('SNS-2E4-Q', 'fld_2e4_o2', 'ESP32', 'ONLINE', 'HARDWARE', ?)`,
    [nowIso]
  );
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-QUIET-1', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'dedup:quiet', 'Quiet Check', 'Low moisture', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );

  const quietTime = new Date('2026-12-04T18:00:00.000Z'); // 23:30 IST
  const qEnq = await enqueueAlertDeliveries(
    { id: 'ALT-QUIET-1', fieldId: o2FieldId, severity: 'CRITICAL', status: 'ACTIVE' },
    { now: quietTime }
  );
  assert.strictEqual(qEnq.deferredQuietHoursCount, 1);
  let quietRow = await db.get<any>('SELECT status, attempt_count, next_retry_at FROM notification_deliveries WHERE id = ?', [qEnq.enqueuedIds[0]]);
  assert.strictEqual(quietRow.status, 'QUEUED');
  assert.strictEqual(Number(quietRow.attempt_count), 0, 'Quiet-hours deferred delivery keeps attempt_count=0');
  assert.strictEqual(quietRow.next_retry_at, '2026-12-05T00:30:00.000Z');

  // Calling worker during quiet hours must NOT claim/dispatch early
  const earlyWorker = await processQueuedDeliveries({
    alertId: 'ALT-QUIET-1',
    now: new Date('2026-12-04T19:00:00.000Z'),
    twilioTransport: async () => {
      throw new Error('Must not invoke Twilio during quiet hours!');
    },
  });
  assert.strictEqual(earlyWorker.claimedCount, 0);

  // Resolving alert during quiet hours cancels pending QUEUED delivery cleanly!
  await resolveAlert('ALT-QUIET-1', 'f_2e4_o2', 'Resolved before morning');
  quietRow = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [qEnq.enqueuedIds[0]]);
  assert.strictEqual(quietRow.status, 'CANCELLED', 'Deferred quiet-hours delivery cancels on alert resolve');

  // 7. Uncertain Provider Submission (SUBMISSION_UNKNOWN) -> No Auto-Retry + Callback Reconciliation
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-UNK-1', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'SENSOR_OFFLINE', 'CRITICAL', 'ACTIVE', 'dedup:unk', 'Sensor Offline', 'Check node', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );
  const unkEnq = await enqueueAlertDeliveries(
    { id: 'ALT-UNK-1', fieldId: o2FieldId, severity: 'CRITICAL', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') } // 07:30 IST (outside quiet hours)
  );
  const unkId = unkEnq.enqueuedIds[0];

  let timeoutTransportCalls = 0;
  const unkPass = await processQueuedDeliveries({
    alertId: 'ALT-UNK-1',
    now: new Date('2026-12-05T02:00:00.000Z'),
    twilioTransport: async () => {
      timeoutTransportCalls += 1;
      const err: any = new Error('Headers timeout after request sent');
      err.name = 'AbortError';
      throw err;
    },
  });
  assert.strictEqual(unkPass.submissionUnknownCount, 1);
  const unkRowAfter = await db.get<any>('SELECT status, attempt_count FROM notification_deliveries WHERE id = ?', [unkId]);
  assert.strictEqual(unkRowAfter.status, 'SUBMISSION_UNKNOWN', 'Post-send timeout records SUBMISSION_UNKNOWN (never SENT or DELIVERED)');

  // Subsequent worker runs MUST NOT auto-resend SUBMISSION_UNKNOWN!
  const unkSecondWorker = await processQueuedDeliveries({
    alertId: 'ALT-UNK-1',
    now: new Date('2026-12-05T03:00:00.000Z'),
    twilioTransport: async () => {
      timeoutTransportCalls += 1;
      return { statusCode: 201, bodyText: JSON.stringify({ sid: 'SM_SHOULD_NOT_RUN' }) };
    },
  });
  assert.strictEqual(timeoutTransportCalls, 1, 'Worker never auto-resends SUBMISSION_UNKNOWN');
  assert.strictEqual(unkSecondWorker.claimedCount, 0);

  // 8. Transient Failure -> Backoff Retries + Permanent Error Fail Fast
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-RETRY-2E4', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'IRRIGATION_SCHEDULE_DELAY', 'WARNING', 'ACTIVE', 'dedup:r2e4', 'Delayed', 'Overdue', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );
  const rEnq = await enqueueAlertDeliveries(
    { id: 'ALT-RETRY-2E4', fieldId: o2FieldId, severity: 'WARNING', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') }
  );
  const rId = rEnq.enqueuedIds[0];

  const transientPass = await processQueuedDeliveries({
    alertId: 'ALT-RETRY-2E4',
    now: new Date('2026-12-05T02:00:00.000Z'),
    twilioTransport: async () => ({ statusCode: 503, bodyText: JSON.stringify({ code: 50000 }) }),
  });
  assert.strictEqual(transientPass.retryScheduledCount, 1);
  const permPass = await processQueuedDeliveries({
    alertId: 'ALT-RETRY-2E4',
    now: new Date('2026-12-05T02:05:00.000Z'),
    twilioTransport: async () => ({ statusCode: 400, bodyText: JSON.stringify({ code: 21211 }) }),
  });
  assert.strictEqual(permPass.failedCount, 1);
  const permRow = await db.get<any>('SELECT status, attempt_count, provider_status FROM notification_deliveries WHERE id = ?', [rId]);
  assert.strictEqual(permRow.status, 'FAILED');
  assert.strictEqual(Number(permRow.attempt_count), 2);
  assert.strictEqual(permRow.provider_status, 'TWILIO_21211');

  // 9. SMS/Email Audit & Response PII Hygiene Check
  const allLogs = await db.all<any>('SELECT * FROM sms_alerts_log');
  assert(!JSON.stringify(allLogs).includes('9900000801'), 'sms_alerts_log masks/redacts phone numbers');
  assert(!JSON.stringify(allLogs).includes(process.env.TWILIO_AUTH_TOKEN!), 'No Twilio auth token in DB logs');

  // Mute & cancel checks across multi-channel alert
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-CANCEL-2E4', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'IRRIGATION_SCHEDULE_DELAY', 'CRITICAL', 'ACTIVE', 'dedup:c2e4', 'Cancel Test', 'Test', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );
  await enqueueAlertDeliveries(
    { id: 'ALT-CANCEL-2E4', fieldId: o2FieldId, severity: 'CRITICAL', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') }
  );
  await muteAlert('ALT-CANCEL-2E4', 'f_2e4_o2', { muteMinutes: 15 }, new Date('2026-12-05T02:00:00.000Z'));
  assert.strictEqual(await cancelPendingDeliveriesForAlert('ALT-CANCEL-2E4'), 0, 'Mute already cancelled all pending multi-channel deliveries');

  // Worker HTTP endpoint test with CRON_SECRET
  process.env.CRON_SECRET = 'cron-secret-2e4-verified';
  const workerApiOk = await workerRoute.POST(
    makeRequest('http://localhost/api/notifications/deliveries/process', {
      method: 'POST',
      headers: { 'x-cron-secret': 'cron-secret-2e4-verified' },
      body: {},
    })
  );
  assert.strictEqual(workerApiOk.status, 200);

  // ============================================================================
  // PHASE 2E-4D: RECONCILIATION, CONCURRENCY & HARDENING REGRESSION TESTS
  // ============================================================================

  // 10. Dedicated Production HMAC Secret Enforcement (No CRON_SECRET Fallback in Prod)
  const prevNodeEnv = process.env.NODE_ENV;
  const prevHmacSecret = process.env.NOTIFICATION_HMAC_SECRET;
  try {
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.NOTIFICATION_HMAC_SECRET;
    process.env.CRON_SECRET = 'cron-secret-should-not-become-hmac-key';
    assert.strictEqual(getNotificationHmacConfigStatus().configured, false, 'Production rejects missing NOTIFICATION_HMAC_SECRET despite CRON_SECRET');
    assert.throws(() => getNotificationHmacSecret(), /NOTIFICATION_HMAC_SECRET/);
    assert.strictEqual(
      createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'f_2e4_o1' }),
      null,
      'Unsubscribe token creation fails closed in prod without NOTIFICATION_HMAC_SECRET'
    );
    assert.strictEqual(
      verifySignedUnsubscribeToken('Zm9v.YmFy').valid,
      false,
      'Unsubscribe token verification fails closed in prod without NOTIFICATION_HMAC_SECRET'
    );

    process.env.NOTIFICATION_HMAC_SECRET = 'too-short';
    assert.strictEqual(getNotificationHmacConfigStatus().configured, false, 'Rejects short NOTIFICATION_HMAC_SECRET');
    assert.throws(() => getNotificationHmacSecret(), /at least 16/);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    process.env.NOTIFICATION_HMAC_SECRET = prevHmacSecret;
  }

  // 11. Conservative Ambiguous Transport Error Classification (Twilio & SendGrid)
  const preConnectTwilio = await sendTwilioSms({
    toPhone: '+919900000809',
    body: 'Pre-connect',
    transport: async () => {
      const err: any = new Error('connect ECONNREFUSED');
      err.code = 'ECONNREFUSED';
      throw err;
    },
  });
  assert.strictEqual(preConnectTwilio.outcome, 'RETRYABLE_FAILURE', 'Twilio ECONNREFUSED stays retryable');

  for (const errSpec of [
    { name: 'Error', code: 'UND_ERR_SOCKET', msg: 'other side closed' },
    { name: 'Error', code: 'ECONNABORTED', msg: 'connection aborted' },
    { name: 'Error', code: 'ECONNRESET', msg: 'socket hang up' },
    { name: 'TimeoutError', code: 'UND_ERR_HEADERS_TIMEOUT', msg: 'headers timeout' },
    { name: 'Error', code: '', msg: 'unrecognized post-write transport fault' },
  ]) {
    const tOut = await sendTwilioSms({
      toPhone: '+919900000809',
      body: 'Ambiguous Twilio',
      transport: async () => {
        const err: any = new Error(errSpec.msg);
        err.name = errSpec.name;
        if (errSpec.code) err.code = errSpec.code;
        throw err;
      },
    });
    assert.strictEqual(
      tOut.outcome,
      'SUBMISSION_UNKNOWN',
      `Twilio ${errSpec.code || errSpec.msg} classified as SUBMISSION_UNKNOWN`
    );

    const sgOut = await sendSendGridEmail({
      toEmail: 'o2_2e4@sasyam.ai',
      subject: 'Ambiguous SG',
      textBody: 'Plain',
      htmlBody: '<p>Plain</p>',
      transport: async () => {
        const err: any = new Error(errSpec.msg);
        err.name = errSpec.name;
        if (errSpec.code) err.code = errSpec.code;
        throw err;
      },
    });
    assert.strictEqual(
      sgOut.outcome,
      'SUBMISSION_UNKNOWN',
      `SendGrid ${errSpec.code || errSpec.msg} classified as SUBMISSION_UNKNOWN`
    );
  }
  const preConnectSg = await sendSendGridEmail({
    toEmail: 'o2_2e4@sasyam.ai',
    subject: 'Pre-connect SG',
    textBody: 'Plain',
    htmlBody: '<p>Plain</p>',
    transport: async () => {
      const err: any = new Error('connect timeout');
      err.code = 'UND_ERR_CONNECT_TIMEOUT';
      throw err;
    },
  });
  assert.strictEqual(preConnectSg.outcome, 'RETRYABLE_FAILURE', 'SendGrid UND_ERR_CONNECT_TIMEOUT stays retryable');

  // 12. SendGrid ID Normalization & SUBMISSION_UNKNOWN Reconciliation Across .filter Suffixes (M1)
  assert.strictEqual(
    normalizeSendGridMessageId('14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0'),
    '14c5d75ce93.dfd.64b469',
    'Strips .filter pipeline suffix while preserving dotted SendGrid base message ID'
  );
  assert.strictEqual(
    normalizeSendGridMessageId('14c5d75ce93.dfd.64b469'),
    '14c5d75ce93.dfd.64b469',
    'Preserves dotted base SendGrid message ID without stripping valid dots'
  );

  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_o2',
      body: { smsEnabled: false, emailEnabled: true, emailConsent: true, quietHoursEnabled: false },
    })
  );
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-SG-RECON-1', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'dedup:sgrecon', 'SG Recon', 'Test', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );
  const sgReconEnq = await enqueueAlertDeliveries(
    { id: 'ALT-SG-RECON-1', fieldId: o2FieldId, severity: 'CRITICAL', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') }
  );
  const sgReconId = sgReconEnq.enqueuedIds[0];

  const sgUnkPass = await processQueuedDeliveries({
    alertId: 'ALT-SG-RECON-1',
    now: new Date('2026-12-05T02:00:00.000Z'),
    sendGridTransport: async () => {
      const err: any = new Error('other side closed');
      err.code = 'UND_ERR_SOCKET';
      throw err;
    },
  });
  assert.strictEqual(sgUnkPass.submissionUnknownCount, 1);

  const sgReconTs = String(Math.floor(Date.now() / 1000));
  const sgProcPayload = JSON.stringify([
    {
      event: 'processed',
      email: 'o2_2e4@sasyam.ai',
      sg_event_id: 'sg_recon_proc_1',
      sg_message_id: 'dot.base.id.123.filter0001.abc',
      sasyam_delivery_id: sgReconId,
    },
  ]);
  const sgProcRes = await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': signSendGridWebhook(sgProcPayload, sgReconTs, sgKeyPair.privateKey),
        'x-twilio-email-event-webhook-timestamp': sgReconTs,
      },
      rawBody: sgProcPayload,
    })
  );
  assert.strictEqual(sgProcRes.status, 200);
  let sgReconRow = await db.get<any>('SELECT status, provider_message_id FROM notification_deliveries WHERE id = ?', [sgReconId]);
  assert.strictEqual(sgReconRow.status, 'SENT');
  assert.strictEqual(sgReconRow.provider_message_id, 'dot.base.id.123', 'Persists normalized base ID without .filter suffix');

  // Subsequent delivered event with DIFFERENT .filter0002 suffix must resolve to same delivery!
  const sgDelivPayload = JSON.stringify([
    {
      event: 'delivered',
      email: 'o2_2e4@sasyam.ai',
      sg_event_id: 'sg_recon_deliv_1',
      sg_message_id: 'dot.base.id.123.filter0002.xyz',
    },
  ]);
  await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': signSendGridWebhook(sgDelivPayload, sgReconTs, sgKeyPair.privateKey),
        'x-twilio-email-event-webhook-timestamp': sgReconTs,
      },
      rawBody: sgDelivPayload,
    })
  );
  sgReconRow = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [sgReconId]);
  assert.strictEqual(sgReconRow.status, 'DELIVERED', 'Different .filter suffix delivered callback reconciles SENT -> DELIVERED');

  // Late bounce with .filter0003 resolves to same delivery and NEVER overwrites terminal DELIVERED
  const sgLateBounce = JSON.stringify([
    {
      event: 'bounce',
      email: 'o2_2e4@sasyam.ai',
      sg_event_id: 'sg_recon_bounce_late',
      sg_message_id: 'dot.base.id.123.filter0003.end',
    },
  ]);
  await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': signSendGridWebhook(sgLateBounce, sgReconTs, sgKeyPair.privateKey),
        'x-twilio-email-event-webhook-timestamp': sgReconTs,
      },
      rawBody: sgLateBounce,
    })
  );
  sgReconRow = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [sgReconId]);
  assert.strictEqual(sgReconRow.status, 'DELIVERED', 'Late bounce never overwrites terminal DELIVERED');
  await db.run('DELETE FROM notification_suppressions WHERE source_event = ?', ['sg_recon_bounce_late']);

  // 13. Isolated SendGrid `deferred` Event Test + Concurrent SendGrid Callbacks (M4)
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-SG-DEFER-1', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'dedup:sgdefer', 'SG Defer', 'Test', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );
  const deferEnq = await enqueueAlertDeliveries(
    { id: 'ALT-SG-DEFER-1', fieldId: o2FieldId, severity: 'WARNING', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') }
  );
  const deferId = deferEnq.enqueuedIds[0];
  let deferSendCalls = 0;
  await processQueuedDeliveries({
    alertId: 'ALT-SG-DEFER-1',
    now: new Date('2026-12-05T02:00:00.000Z'),
    sendGridTransport: async () => {
      deferSendCalls += 1;
      return { statusCode: 202, headers: { 'x-message-id': 'sg_defer_only_1' }, bodyText: '' };
    },
  });
  const deferOnlyPayload = JSON.stringify([
    { event: 'deferred', email: 'o2_2e4@sasyam.ai', sg_event_id: 'sg_defer_ev_1', sg_message_id: 'sg_defer_only_1.filter99' },
  ]);
  await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': signSendGridWebhook(deferOnlyPayload, sgReconTs, sgKeyPair.privateKey),
        'x-twilio-email-event-webhook-timestamp': sgReconTs,
      },
      rawBody: deferOnlyPayload,
    })
  );
  const deferAfterWorker = await processQueuedDeliveries({
    alertId: 'ALT-SG-DEFER-1',
    now: new Date('2026-12-05T02:10:00.000Z'),
    sendGridTransport: async () => {
      deferSendCalls += 1;
      return { statusCode: 202, headers: { 'x-message-id': 'sg_should_not_resend' }, bodyText: '' };
    },
  });
  const deferRow = await db.get<any>('SELECT status, provider_status FROM notification_deliveries WHERE id = ?', [deferId]);
  const deferCount = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM notification_deliveries WHERE alert_id = ?', ['ALT-SG-DEFER-1']);
  assert.strictEqual(deferRow.status, 'SENT', 'Isolated SendGrid deferred keeps SENT status');
  assert.strictEqual(deferRow.provider_status, 'deferred', 'Isolated SendGrid deferred updates provider_status');
  assert.strictEqual(Number(deferCount?.cnt), 1, 'No duplicate delivery created on deferred');
  assert.strictEqual(deferAfterWorker.claimedCount, 0);
  assert.strictEqual(deferSendCalls, 1, 'Worker never resubmits deferred SendGrid message');

  // Concurrent SendGrid delivered vs bounce targeting the same SENT email delivery
  const sgRaceDeliv = JSON.stringify([{ event: 'delivered', email: 'o2_2e4@sasyam.ai', sg_event_id: 'sg_race_deliv_1', sg_message_id: 'sg_defer_only_1.filterA' }]);
  const sgRaceBounce = JSON.stringify([{ event: 'bounce', email: 'o2_2e4@sasyam.ai', sg_event_id: 'sg_race_bounce_1', sg_message_id: 'sg_defer_only_1.filterB' }]);
  const [sgRaceRes1, sgRaceRes2] = await Promise.all([
    handleSendGridWebhookRequest({
      rawBody: sgRaceDeliv,
      signature: signSendGridWebhook(sgRaceDeliv, sgReconTs, sgKeyPair.privateKey),
      timestamp: sgReconTs,
    }),
    handleSendGridWebhookRequest({
      rawBody: sgRaceBounce,
      signature: signSendGridWebhook(sgRaceBounce, sgReconTs, sgKeyPair.privateKey),
      timestamp: sgReconTs,
    }),
  ]);
  assert.strictEqual(sgRaceRes1.statusCode, 200);
  assert.strictEqual(sgRaceRes2.statusCode, 200);
  const sgRaceRow = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [deferId]);
  assert(sgRaceRow.status === 'DELIVERED' || sgRaceRow.status === 'FAILED', 'Concurrent SendGrid callbacks resolve to one terminal status');
  const sgRaceAttempts = await db.all<any>(
    'SELECT attempt_number FROM notification_delivery_attempts WHERE delivery_id = ?',
    [deferId]
  );
  assert.strictEqual(sgRaceAttempts.length, 2, 'Only winning SendGrid terminal callback inserts an attempt row');
  await db.run('DELETE FROM notification_suppressions WHERE source_event = ?', ['sg_race_bounce_1']);

  // 14. Twilio SUBMISSION_UNKNOWN Callback Correlation + Security Guards (M2)
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_o2',
      body: { smsEnabled: true, smsConsent: true, emailEnabled: false },
    })
  );
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-TW-RECON-1', ?, 'f_2e4_o2', 'SNS-2E4-Q', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'dedup:twrecon', 'Tw Recon', 'Test', 1, ?, ?, ?, ?)`,
    [o2FieldId, nowIso, nowIso, nowIso, nowIso]
  );
  const twReconEnq = await enqueueAlertDeliveries(
    { id: 'ALT-TW-RECON-1', fieldId: o2FieldId, severity: 'CRITICAL', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') }
  );
  const twReconId = twReconEnq.enqueuedIds[0];

  let capturedCallbackUrl = '';
  await processQueuedDeliveries({
    alertId: 'ALT-TW-RECON-1',
    now: new Date('2026-12-05T02:00:00.000Z'),
    twilioTransport: async (_url, init) => {
      const form = new URLSearchParams(init.body);
      capturedCallbackUrl = form.get('StatusCallback') || '';
      const err: any = new Error('socket closed');
      err.code = 'UND_ERR_SOCKET';
      throw err;
    },
  });
  const parsedCbUrl = new URL(capturedCallbackUrl);
  assert.strictEqual(parsedCbUrl.searchParams.get('sasyam_cid'), twReconId, 'Twilio StatusCallback carries correlation ID');
  assert(Boolean(parsedCbUrl.searchParams.get('sasyam_sig')), 'Twilio StatusCallback carries signed MAC');

  const reconParams = { MessageSid: 'SM_RECON_TW_1', MessageStatus: 'sent', To: '+919900000809' };
  const badTwSigRes = await twilioWebhookRoute.POST(
    makeRequest(capturedCallbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': 'tampered-twilio-sig',
      },
      rawBody: new URLSearchParams(reconParams).toString(),
    })
  );
  assert.strictEqual(badTwSigRes.status, 401);

  const tamperedCorrUrl = new URL(capturedCallbackUrl);
  tamperedCorrUrl.searchParams.set('sasyam_sig', 'tampered-correlation-mac');
  const tamperedCorrParams = { MessageSid: 'SM_RECON_TW_TAMPER', MessageStatus: 'sent', To: '+919900000809' };
  const tamperedCorrRes = await twilioWebhookRoute.POST(
    makeRequest(tamperedCorrUrl.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(tamperedCorrUrl.toString(), tamperedCorrParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(tamperedCorrParams).toString(),
    })
  );
  assert.strictEqual((await tamperedCorrRes.json()).matched, false, 'Modified correlation token rejected');

  const wrongToParams = { MessageSid: 'SM_RECON_TW_WRONG', MessageStatus: 'sent', To: '+919900000999' };
  const wrongToRes = await twilioWebhookRoute.POST(
    makeRequest(capturedCallbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(capturedCallbackUrl, wrongToParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(wrongToParams).toString(),
    })
  );
  assert.strictEqual((await wrongToRes.json()).matched, false, 'Mismatched recipient To rejected');

  const okReconRes = await twilioWebhookRoute.POST(
    makeRequest(capturedCallbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        host: 'spoofed-host.internal',
        'x-twilio-signature': computeTwilioSig(capturedCallbackUrl, reconParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(reconParams).toString(),
    })
  );
  const okReconJson = await okReconRes.json();
  assert.strictEqual(okReconRes.status, 200);
  assert.strictEqual(okReconJson.statusApplied, 'RECONCILED_SENT');
  const twReconAfter = await db.get<any>('SELECT status, provider_message_id FROM notification_deliveries WHERE id = ?', [twReconId]);
  assert.strictEqual(twReconAfter.status, 'SENT');
  assert.strictEqual(twReconAfter.provider_message_id, 'SM_RECON_TW_1');

  const dupTwRecon = await twilioWebhookRoute.POST(
    makeRequest(capturedCallbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(capturedCallbackUrl, reconParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(reconParams).toString(),
    })
  );
  assert.strictEqual((await dupTwRecon.json()).deduplicated, true);

  // Attempt to attach already-bound SM_RECON_TW_1 to a DIFFERENT delivery (`unkId` from section 7!) -> blocked!
  const otherDeliveryCbUrl = buildTwilioStatusCallbackUrl(unkId, '+919900000809')!;
  const secondCorrParams = { MessageSid: 'SM_RECON_TW_1', MessageStatus: 'delivered', To: '+919900000809' };
  const secondCorrRes = await twilioWebhookRoute.POST(
    makeRequest(otherDeliveryCbUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-twilio-signature': computeTwilioSig(otherDeliveryCbUrl, secondCorrParams, process.env.TWILIO_AUTH_TOKEN!),
      },
      rawBody: new URLSearchParams(secondCorrParams).toString(),
    })
  );
  assert.strictEqual((await secondCorrRes.json()).matched, false, 'Already-bound SID cannot reconcile a different delivery');
  const unkRowStillUnk = await db.get<any>('SELECT status, provider_message_id FROM notification_deliveries WHERE id = ?', [unkId]);
  assert.strictEqual(unkRowStillUnk.status, 'SUBMISSION_UNKNOWN', 'Other SUBMISSION_UNKNOWN row cannot hijack existing SID');
  assert.strictEqual(unkRowStillUnk.provider_message_id, null);

  // 15. Concurrent Destination Suppression & Concurrent Twilio Callbacks on One Delivery (M3 & M4)
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      suppressDestination({
        channel: 'SMS',
        destination: '+919900000777',
        reason: i % 2 === 0 ? 'TWILIO_STOP' : 'TWILIO_21610',
        sourceProvider: 'twilio',
        sourceEvent: `conc_sup_${i}`,
      })
    )
  );
  const concSupRows = await db.all<any>(
    'SELECT * FROM notification_suppressions WHERE channel = ? AND destination_hmac = ?',
    ['SMS', computeDestinationHmac('SMS', '+919900000777')]
  );
  assert.strictEqual(concSupRows.length, 1, 'Concurrent suppressions collapse atomically to a single row');

  const concDelivParams = { MessageSid: 'SM_RECON_TW_1', MessageStatus: 'delivered', To: '+919900000809' };
  const concFailParams = { MessageSid: 'SM_RECON_TW_1', MessageStatus: 'failed', To: '+919900000809', ErrorCode: '30001' };
  const [twRace1, twRace2] = await Promise.all([
    handleTwilioWebhookRequest({
      formParams: concDelivParams,
      providedSignature: computeTwilioSig(canonicalTwilioUrl, concDelivParams, process.env.TWILIO_AUTH_TOKEN!),
    }),
    handleTwilioWebhookRequest({
      formParams: concFailParams,
      providedSignature: computeTwilioSig(canonicalTwilioUrl, concFailParams, process.env.TWILIO_AUTH_TOKEN!),
    }),
  ]);
  assert.strictEqual(twRace1.statusCode, 200);
  assert.strictEqual(twRace2.statusCode, 200);
  const twRaceRow = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', [twReconId]);
  assert(twRaceRow.status === 'DELIVERED' || twRaceRow.status === 'FAILED', 'Concurrent Twilio callbacks reach one terminal state');
  const twRaceAttempts = await db.all<any>(
    'SELECT attempt_number, result FROM notification_delivery_attempts WHERE delivery_id = ? ORDER BY attempt_number',
    [twReconId]
  );
  const twNums = twRaceAttempts.map((a: any) => Number(a.attempt_number));
  assert.strictEqual(new Set(twNums).size, twNums.length, 'No duplicate attempt numbers under concurrent Twilio callbacks');
  assert.strictEqual(twNums.length, 2, 'Only winning Twilio webhook transition records an attempt row');

  // 16. Concurrent Unsubscribe Token Consumption + Rollback Test (L4)
  const raceUnsubToken = createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'f_2e4_o2' })!;
  const unsubRaceResults = await Promise.all([
    unsubscribeRoute.POST(makeRequest('http://localhost/api/notifications/unsubscribe', { method: 'POST', body: { token: raceUnsubToken } })),
    unsubscribeRoute.POST(makeRequest('http://localhost/api/notifications/unsubscribe', { method: 'POST', body: { token: raceUnsubToken } })),
    unsubscribeRoute.POST(makeRequest('http://localhost/api/notifications/unsubscribe', { method: 'POST', body: { token: raceUnsubToken } })),
  ]);
  const unsubStatuses = unsubRaceResults.map((r) => r.status).sort();
  assert.deepStrictEqual(unsubStatuses, [200, 409, 409], 'Concurrent POST unsubscribe allows exactly 1 success and 2 409 conflicts');

  const rollbackToken = createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'f_2e4_mgr' })!;
  let hookFailed = false;
  try {
    await processSignedUnsubscribeToken(rollbackToken, {
      beforeCommitTestHook: async () => {
        throw new Error('Simulated crash before commit');
      },
    });
  } catch {
    hookFailed = true;
  }
  assert.strictEqual(hookFailed, true);
  const mgrPrefAfterRollback = await db.get<any>(
    'SELECT email_opted_out_at FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
    ['f_2e4_mgr']
  );
  assert.strictEqual(mgrPrefAfterRollback.email_opted_out_at, null, 'Rollback leaves email_opted_out_at untouched');
  const retryRollbackRes = await processSignedUnsubscribeToken(rollbackToken);
  assert.strictEqual(retryRollbackRes.statusCode, 200, 'Token remains unconsumed after rollback and succeeds on retry');

  // 17. SendGrid Account-Level Opt-Out Creation When Only Field-Level Consent Exists (L3)
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_fldonly', 'u_2e4_fldonly', '+919900000815', 'fldonly_2e4@sasyam.ai', 'hash', 'Field Only Farmer')"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e4_fldonly', 'f_2e4_fldonly', ?)",
    [futureExpiry]
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e4_only', 'Field Only Block', 'f_2e4_fldonly', 11.5, 77.5, 'Paddy', 'Initial', 'Loamy', 2.0, 'SNS-2E4-FO', 32.0, 16.0)`
  );
  await db.run(
    `INSERT INTO sensors (id, field_id, model, status, data_source, last_seen)
     VALUES ('SNS-2E4-FO', 'fld_2e4_only', 'ESP32', 'ONLINE', 'HARDWARE', ?)`,
    [nowIso]
  );
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_fldonly',
      body: { fieldId: 'fld_2e4_only', smsEnabled: true, smsConsent: true, emailEnabled: true, emailConsent: true, minimumSeverity: 'INFO' },
    })
  );
  assert.strictEqual(
    await db.get('SELECT id FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL', ['f_2e4_fldonly']),
    undefined,
    'Confirmed no account-level row exists prior to SendGrid spamreport'
  );
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-FO-1', 'fld_2e4_only', 'f_2e4_fldonly', 'SNS-2E4-FO', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'dedup:fo1', 'FO Check', 'Msg', 1, ?, ?, ?, ?)`,
    [nowIso, nowIso, nowIso, nowIso]
  );
  await enqueueAlertDeliveries(
    { id: 'ALT-FO-1', fieldId: 'fld_2e4_only', severity: 'CRITICAL', status: 'ACTIVE' },
    { now: new Date('2026-12-05T02:00:00.000Z') }
  );
  await processQueuedDeliveries({
    alertId: 'ALT-FO-1',
    now: new Date('2026-12-05T02:00:00.000Z'),
    twilioTransport: async () => ({ statusCode: 201, bodyText: JSON.stringify({ sid: 'SM_FO_1', status: 'queued' }) }),
    sendGridTransport: async () => ({ statusCode: 202, headers: { 'x-message-id': 'sg_fo_1' }, bodyText: '' }),
  });

  const spamPayload = JSON.stringify([
    { event: 'spamreport', email: 'fldonly_2e4@sasyam.ai', sg_event_id: 'sg_fo_spam_1', sg_message_id: 'sg_fo_1.filter01' },
  ]);
  await sendgridWebhookRoute.POST(
    makeRequest('http://localhost/api/notifications/webhooks/sendgrid', {
      method: 'POST',
      headers: {
        'x-twilio-email-event-webhook-signature': signSendGridWebhook(spamPayload, sgReconTs, sgKeyPair.privateKey),
        'x-twilio-email-event-webhook-timestamp': sgReconTs,
      },
      rawBody: spamPayload,
    })
  );
  const createdAcctOptOut = await db.get<any>(
    'SELECT email_enabled, email_opted_out_at FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
    ['f_2e4_fldonly']
  );
  assert(Boolean(createdAcctOptOut?.email_opted_out_at), 'Missing account row created with email_opted_out_at on SendGrid spamreport');
  assert.strictEqual(Number(createdAcctOptOut.email_enabled), 0);
  const foResolved = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e4_only', severity: 'CRITICAL' });
  const foRecipient = foResolved.recipients.find((r) => r.farmerId === 'f_2e4_fldonly');
  assert(!foRecipient?.eligibleChannels.includes('EMAIL'), 'Account opt-out overrides field-level EMAIL consent');
  assert(foRecipient?.eligibleChannels.includes('SMS'), 'SMS consent remains unaffected by SendGrid spamreport');

  // 18. Quiet-Hours Maturation End-to-End (Deferred QUEUED -> Eventually Sent) & Legacy Push Wrapper
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_qm', 'u_2e4_qm', '+919900000816', 'qm_2e4@sasyam.ai', 'hash', 'Quiet Maturation Farmer')"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e4_qm', 'f_2e4_qm', ?)",
    [futureExpiry]
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e4_qm', 'Quiet Mature Block', 'f_2e4_qm', 11.6, 77.6, 'Cotton', 'Mid-season', 'Loamy', 2.0, 'SNS-2E4-QM', 35.0, 18.0)`
  );
  await db.run(
    `INSERT INTO sensors (id, field_id, model, status, data_source, last_seen)
     VALUES ('SNS-2E4-QM', 'fld_2e4_qm', 'ESP32', 'ONLINE', 'HARDWARE', ?)`,
    [nowIso]
  );
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_qm',
      body: {
        smsEnabled: true,
        smsConsent: true,
        pushEnabled: true,
        pushConsent: true,
        quietHoursEnabled: true,
        quietHoursStart: '22:00',
        quietHoursEnd: '06:00',
        timezone: 'Asia/Kolkata',
      },
    })
  );
  await db.run(
    `INSERT INTO push_subscriptions (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active, created_at, updated_at)
     VALUES ('psb_2e4_qm', 'FARMER', 'f_2e4_qm', 'f_2e4_qm', 'https://fcm.googleapis.com/fcm/send/2e4-qm-1', 'BP_${'C'.repeat(40)}', 'AUTH_${'D'.repeat(16)}', TRUE, ?, ?)`,
    [nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES ('ALT-QM-1', 'fld_2e4_qm', 'f_2e4_qm', 'SNS-2E4-QM', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'dedup:qm1', 'Quiet Mature', 'Low moisture', 1, ?, ?, ?, ?)`,
    [nowIso, nowIso, nowIso, nowIso]
  );
  await enqueueAlertDeliveries(
    { id: 'ALT-QM-1', fieldId: 'fld_2e4_qm', severity: 'CRITICAL', status: 'ACTIVE' },
    { now: new Date('2026-12-04T18:00:00.000Z') }
  );
  const beforeEnd = await processQueuedDeliveries({
    alertId: 'ALT-QM-1',
    now: new Date('2026-12-05T00:29:00.000Z'),
  });
  assert.strictEqual(beforeEnd.claimedCount, 0, 'Not processed 1 minute before next_retry_at');

  const legacyPushBeforeEnd = await processQueuedWebPushDeliveries({
    alertId: 'ALT-QM-1',
    now: new Date('2026-12-05T00:29:00.000Z'),
    transport: async () => ({ statusCode: 201 }),
    dnsResolver: dns.promises.lookup as any,
  });
  assert.strictEqual(legacyPushBeforeEnd.claimedCount, 0, 'Legacy processQueuedWebPushDeliveries skips deferred QUEUED rows before next_retry_at');

  const afterEnd = await processQueuedDeliveries({
    alertId: 'ALT-QM-1',
    now: new Date('2026-12-05T00:31:00.000Z'),
    pushTransport: async () => ({ statusCode: 201 }),
    twilioTransport: async () => ({ statusCode: 201, bodyText: JSON.stringify({ sid: 'SM_QM_1', status: 'queued' }) }),
  });
  assert.strictEqual(afterEnd.sentCount, 2, 'Deferred SMS + PUSH processed once after quiet hours expire');
  const qmRows = await db.all<any>('SELECT channel, status, attempt_count FROM notification_deliveries WHERE alert_id = ?', ['ALT-QM-1']);
  assert(qmRows.every((r: any) => r.status === 'SENT' && Number(r.attempt_count) === 1), 'Matured quiet-hours deliveries finish SENT with attempt_count=1');

  // 19. Authenticated Test-Email Route End-to-End with Mocked SendGrid Fetch
  await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e4_qm',
      body: { emailEnabled: true, emailConsent: true },
    })
  );
  const origFetch = globalThis.fetch;
  let capturedSendGridFetchUrl = '';
  try {
    (globalThis as any).fetch = async (input: any) => {
      capturedSendGridFetchUrl = typeof input === 'string' ? input : String(input?.url || '');
      return new Response('', { status: 202, headers: { 'x-message-id': 'sg_test_route_1' } });
    };
    const testEmailRes = await settingsRoute.POST(
      makeRequest('http://localhost/api/settings/notifications', {
        method: 'POST',
        token: 'tok_2e4_qm',
        body: { sendTestEmail: true, testFieldId: 'fld_2e4_qm' },
      })
    );
    assert.strictEqual(testEmailRes.status, 200, 'Authenticated sendTestEmail succeeds with mocked SendGrid');
    const testEmailJson = await testEmailRes.json();
    assert.strictEqual(testEmailJson.status, 'SENT');
    assert.strictEqual(testEmailJson.providerMessageId, 'sg_test_route_1');
    assert.strictEqual(capturedSendGridFetchUrl, 'https://api.sendgrid.com/v3/mail/send');
  } finally {
    globalThis.fetch = origFetch;
  }

  // 20. Phase 2E-4E: HMAC Secret Migration & Historical Compatibility (NOTIFICATION_HMAC_SECRET_LEGACY)
  const legacyOldSecret = 'old-cron-secret-used-in-phase-2e4b';
  const dedicatedNewSecret = 'new-dedicated-notification-hmac-2e4e';
  const prevPrimary = process.env.NOTIFICATION_HMAC_SECRET;
  const prevLegacy = process.env.NOTIFICATION_HMAC_SECRET_LEGACY;
  const prevNodeEnv2 = process.env.NODE_ENV;
  const prevCron2 = process.env.CRON_SECRET;

  try {
    // Seed a farmer & historical suppression created under the old secret BEFORE rotation
    await db.run(
      "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e4_leg', 'u_2e4_leg', '+919900000830', 'leg_2e4@sasyam.ai', 'hash', 'Legacy HMAC Farmer')"
    );
    const oldSmsHmac = crypto
      .createHmac('sha256', legacyOldSecret)
      .update('sasyam:suppression:v1:SMS:+919900000830', 'utf8')
      .digest('hex');
    const oldEmailHmac = crypto
      .createHmac('sha256', legacyOldSecret)
      .update('sasyam:suppression:v1:EMAIL:leg_2e4@sasyam.ai', 'utf8')
      .digest('hex');
    const historicalTs = '2026-11-28T00:00:00.000Z';
    await db.run(
      `INSERT INTO notification_suppressions (
        id, channel, destination_hmac, reason, source_provider, source_event,
        active, suppressed_at, lifted_at, created_at, updated_at
      ) VALUES ('SUP-HIST-SMS', 'SMS', ?, 'TWILIO_STOP', 'twilio', 'SM_HIST_1', TRUE, ?, NULL, ?, ?)`,
      [oldSmsHmac, historicalTs, historicalTs, historicalTs]
    );
    await db.run(
      `INSERT INTO notification_suppressions (
        id, channel, destination_hmac, reason, source_provider, source_event,
        active, suppressed_at, lifted_at, created_at, updated_at
      ) VALUES ('SUP-HIST-EMAIL', 'EMAIL', ?, 'SENDGRID_BOUNCE', 'sendgrid', 'sg_hist_1', TRUE, ?, NULL, ?, ?)`,
      [oldEmailHmac, historicalTs, historicalTs, historicalTs]
    );

    // Pre-build a valid unexpired AND an expired legacy unsubscribe token signed with legacyOldSecret (simulating Phase 2E-4B 16-char jti)
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const pastExp = Math.floor(Date.now() / 1000) - 60;
    const makeLegacyToken = (claims: Record<string, unknown>) => {
      const enc = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
      const sig = crypto
        .createHmac('sha256', legacyOldSecret)
        .update(`sasyam:unsub:v1:${enc}`, 'utf8')
        .digest('base64url');
      return `${enc}.${sig}`;
    };
    const validLegacyTok = makeLegacyToken({
      subType: 'FARMER',
      subId: 'f_2e4_leg',
      channel: 'EMAIL',
      jti: '11223344-5566-47',
      exp: futureExp,
    });
    const expiredLegacyTok = makeLegacyToken({
      subType: 'FARMER',
      subId: 'f_2e4_leg',
      channel: 'EMAIL',
      jti: 'expired-leg-jti-1',
      exp: pastExp,
    });

    // Requirement 8: Missing production NOTIFICATION_HMAC_SECRET STILL fails closed even when NOTIFICATION_HMAC_SECRET_LEGACY and CRON_SECRET are set!
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    delete process.env.NOTIFICATION_HMAC_SECRET;
    process.env.NOTIFICATION_HMAC_SECRET_LEGACY = legacyOldSecret;
    process.env.CRON_SECRET = legacyOldSecret;
    assert.strictEqual(getNotificationHmacConfigStatus().configured, false, 'Prod fails closed without dedicated NOTIFICATION_HMAC_SECRET even if legacy key is set');
    assert.throws(() => getNotificationHmacSecret(), /NOTIFICATION_HMAC_SECRET/);
    assert.strictEqual(
      createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'f_2e4_leg' }),
      null,
      'Legacy key cannot sign new unsubscribe token without primary secret'
    );
    assert.strictEqual(
      verifySignedUnsubscribeToken(validLegacyTok).valid,
      false,
      'Verification fails closed when primary NOTIFICATION_HMAC_SECRET is missing in production'
    );

    // Now configure dedicated primary secret + verification-only legacy secret
    process.env.NOTIFICATION_HMAC_SECRET = dedicatedNewSecret;
    process.env.NOTIFICATION_HMAC_SECRET_LEGACY = legacyOldSecret;
    assert.strictEqual(getNotificationHmacConfigStatus().configured, true);
    assert.strictEqual(getNotificationHmacConfigStatus().legacyVerificationConfigured, true);

    // Requirement 2 & 3: Historical suppressions match; unrelated destinations do NOT falsely match; historical rows stay intact
    assert.strictEqual((await isDestinationSuppressed('SMS', '+919900000830')).suppressed, true, 'Historical SMS suppression matches via legacy key');
    assert.strictEqual((await isDestinationSuppressed('EMAIL', 'leg_2e4@sasyam.ai')).suppressed, true, 'Historical Email suppression matches via legacy key');
    assert.strictEqual((await isDestinationSuppressed('SMS', '+919900000839')).suppressed, false, 'Unrelated destination does not match historical suppression');
    const histPreserved = await db.get<any>('SELECT active, destination_hmac FROM notification_suppressions WHERE id = ?', ['SUP-HIST-SMS']);
    assert.strictEqual(Number(histPreserved.active), 1);
    assert.strictEqual(histPreserved.destination_hmac, oldSmsHmac);

    // Requirement 1 & 9: New suppression records use ONLY dedicated primary secret, never legacy secret
    await suppressDestination({
      channel: 'SMS',
      destination: '+919900000831',
      reason: 'TWILIO_STOP',
      sourceProvider: 'twilio',
      sourceEvent: 'SM_NEW_SEC_1',
    });
    const newPrimaryHmac = computeDestinationHmac('SMS', '+919900000831');
    const newLegacyHmac = crypto
      .createHmac('sha256', legacyOldSecret)
      .update('sasyam:suppression:v1:SMS:+919900000831', 'utf8')
      .digest('hex');
    assert.notStrictEqual(newPrimaryHmac, newLegacyHmac);
    const storedNewSup = await db.get<any>('SELECT id FROM notification_suppressions WHERE channel = ? AND destination_hmac = ?', ['SMS', newPrimaryHmac]);
    assert(Boolean(storedNewSup), 'New suppression uses primary NOTIFICATION_HMAC_SECRET only');
    assert.strictEqual(
      await db.get('SELECT id FROM notification_suppressions WHERE channel = ? AND destination_hmac = ?', ['SMS', newLegacyHmac]),
      undefined,
      'Legacy key never writes new suppression rows'
    );

    // Verified START cleanly lifts historical legacy suppression too
    assert.strictEqual(await liftDestinationSuppression({ channel: 'SMS', destination: '+919900000830' }), true);
    assert.strictEqual((await isDestinationSuppressed('SMS', '+919900000830')).suppressed, false);

    // Requirement 4 & 9: New unsubscribe tokens use primary secret only (cannot verify if signed with legacy secret when verifying purely against primary)
    const freshPrimaryTok = createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'f_2e4_leg' })!;
    const freshEnc = freshPrimaryTok.split('.')[0];
    const freshExpectedPrimarySig = crypto
      .createHmac('sha256', dedicatedNewSecret)
      .update(`sasyam:unsub:v1:${freshEnc}`, 'utf8')
      .digest('base64url');
    assert.strictEqual(freshPrimaryTok.split('.')[1], freshExpectedPrimarySig, 'New unsubscribe token is signed strictly with dedicated secret');

    // Requirement 5, 6, 7: Unexpired legacy token works once; expired legacy token rejected; replay of legacy token returns 409!
    assert.strictEqual(verifySignedUnsubscribeToken(expiredLegacyTok).valid, false, 'Expired legacy token rejected');
    const expiredRes = await processSignedUnsubscribeToken(expiredLegacyTok);
    assert.strictEqual(expiredRes.statusCode, 401);

    assert.strictEqual(verifySignedUnsubscribeToken(validLegacyTok).valid, true, 'Unexpired valid legacy token verifies cleanly');
    const legacyConsumed = await processSignedUnsubscribeToken(validLegacyTok);
    assert.strictEqual(legacyConsumed.statusCode, 200, 'Unexpired legacy unsubscribe token executes opt-out cleanly');
    const legAcctPref = await db.get<any>(
      'SELECT email_enabled, email_opted_out_at FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
      ['f_2e4_leg']
    );
    assert.strictEqual(Number(legAcctPref?.email_enabled), 0);
    assert(Boolean(legAcctPref?.email_opted_out_at));

    const legacyReplayed = await processSignedUnsubscribeToken(validLegacyTok);
    assert.strictEqual(legacyReplayed.statusCode, 409, 'Replayed legacy unsubscribe token rejected with 409');
  } finally {
    process.env.NOTIFICATION_HMAC_SECRET = prevPrimary;
    if (prevLegacy === undefined) delete process.env.NOTIFICATION_HMAC_SECRET_LEGACY;
    else process.env.NOTIFICATION_HMAC_SECRET_LEGACY = prevLegacy;
    (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv2;
    process.env.CRON_SECRET = prevCron2;
  }

  console.log('SQLITE_2E4_OK');
}

async function runLegacySqlite011Suite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');

  // Pre-011 SQLite schema without SUBMISSION_UNKNOWN constraint or webhook/suppression tables
  await db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE farmers (id VARCHAR(64) PRIMARY KEY, username VARCHAR(64) NOT NULL UNIQUE, phone VARCHAR(32) NOT NULL UNIQUE, email VARCHAR(128) NOT NULL UNIQUE, password_hash TEXT NOT NULL, name VARCHAR(128) NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE fields (id VARCHAR(64) PRIMARY KEY, name VARCHAR(128) NOT NULL, farmer_id VARCHAR(64) NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL, crop_type VARCHAR(64) NOT NULL, crop_stage VARCHAR(64) NOT NULL, soil_type VARCHAR(64) NOT NULL, area_acres REAL NOT NULL, sensor_id VARCHAR(64) NOT NULL UNIQUE, field_capacity_pct REAL NOT NULL, wilting_point_pct REAL NOT NULL, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE field_memberships (id VARCHAR(64) PRIMARY KEY, owner_id VARCHAR(64) NOT NULL, member_phone VARCHAR(32) NOT NULL, member_email VARCHAR(128), member_name VARCHAR(128) NOT NULL, role VARCHAR(32) NOT NULL DEFAULT 'VIEWER', field_ids TEXT NOT NULL DEFAULT '*', status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE alerts (id VARCHAR(64) PRIMARY KEY, field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE, owner_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE, sensor_id VARCHAR(64), schedule_id VARCHAR(64), execution_id VARCHAR(64), ingestion_event_id INTEGER, alert_type VARCHAR(64) NOT NULL, severity VARCHAR(16) NOT NULL, status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE', deduplication_key VARCHAR(192) NOT NULL, title VARCHAR(255) NOT NULL, message TEXT NOT NULL, metric_name VARCHAR(64), metric_value REAL, threshold_value REAL, metadata_json TEXT, occurrence_count INTEGER NOT NULL DEFAULT 1, first_occurred_at VARCHAR(64) NOT NULL, last_occurred_at VARCHAR(64) NOT NULL, acknowledged_at VARCHAR(64), acknowledged_by VARCHAR(64), resolved_at VARCHAR(64), resolved_by VARCHAR(64), muted_until VARCHAR(64), created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE notification_deliveries (
      id VARCHAR(64) PRIMARY KEY, alert_id VARCHAR(64) REFERENCES alerts(id) ON DELETE CASCADE, field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
      recipient_principal_type VARCHAR(32) NOT NULL, recipient_principal_id VARCHAR(64) NOT NULL, recipient_farmer_id VARCHAR(64), recipient_membership_id VARCHAR(64),
      recipient_role VARCHAR(16) NOT NULL, channel VARCHAR(16) NOT NULL, status VARCHAR(24) NOT NULL DEFAULT 'QUEUED', idempotency_key VARCHAR(192) NOT NULL UNIQUE,
      attempt_count INTEGER NOT NULL DEFAULT 0, next_retry_at VARCHAR(64), provider_message_id VARCHAR(192), provider_status VARCHAR(64), last_error TEXT,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, sent_at VARCHAR(64), delivered_at VARCHAR(64), failed_at VARCHAR(64),
      CONSTRAINT chk_notif_deliv_status CHECK (status IN ('QUEUED', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_PENDING', 'FAILED', 'CANCELLED'))
    );
    CREATE TABLE notification_delivery_attempts (
      id VARCHAR(64) PRIMARY KEY, delivery_id VARCHAR(64) NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE, attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
      provider VARCHAR(64) NOT NULL, provider_message_id VARCHAR(192), request_timestamp VARCHAR(64) NOT NULL, response_timestamp VARCHAR(64), response_status INTEGER, error_code VARCHAR(64), error_message TEXT, result VARCHAR(32) NOT NULL, created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_notif_attempt_result CHECK (result IN ('ACCEPTED', 'SENT', 'DELIVERED', 'RETRYABLE_FAILURE', 'PERMANENT_FAILURE', 'CANCELLED')),
      CONSTRAINT uq_notif_delivery_attempt_num UNIQUE (delivery_id, attempt_number)
    );
  `);
  await db.run("INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('leg_f1', 'leg_u1', '+919900000991', 'leg1@sasyam.ai', 'h', 'Leg 1')");
  await db.run("INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct) VALUES ('leg_fld1', 'Leg Field', 'leg_f1', 11, 77, 'Cotton', 'Mid-season', 'Loamy', 1, 'LEG-SNS-1', 30, 15)");
  await db.run("INSERT INTO alerts (id, field_id, owner_id, alert_type, severity, status, deduplication_key, title, message, first_occurred_at, last_occurred_at) VALUES ('leg_alt1', 'leg_fld1', 'leg_f1', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'leg:k', 'T', 'M', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z')");
  await db.run("INSERT INTO notification_deliveries (id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role, channel, status, idempotency_key, attempt_count, sent_at) VALUES ('leg_deliv1', 'leg_alt1', 'leg_fld1', 'FARMER', 'leg_f1', 'leg_f1', 'OWNER', 'PUSH', 'SENT', 'push:leg_alt1:FARMER:leg_f1', 1, '2026-06-01T00:00:00Z')");
  await db.run("INSERT INTO notification_delivery_attempts (id, delivery_id, attempt_number, provider, request_timestamp, result) VALUES ('leg_att1', 'leg_deliv1', 1, 'web-push', '2026-06-01T00:00:00Z', 'SENT')");

  await initDatabase();

  // Verify existing SENT delivery preserved & new SUBMISSION_UNKNOWN succeeds!
  const preserved = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', ['leg_deliv1']);
  assert.strictEqual(preserved.status, 'SENT');
  await db.run("INSERT INTO notification_deliveries (id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role, channel, status, idempotency_key, attempt_count) VALUES ('leg_unk1', 'leg_alt1', 'leg_fld1', 'FARMER', 'leg_f1', 'leg_f1', 'OWNER', 'SMS', 'SUBMISSION_UNKNOWN', 'sms:leg_alt1:FARMER:leg_f1', 1)");
  await db.run("INSERT INTO notification_delivery_attempts (id, delivery_id, attempt_number, provider, request_timestamp, result) VALUES ('leg_att_u1', 'leg_unk1', 1, 'twilio', '2026-06-01T00:00:00Z', 'SUBMISSION_UNKNOWN')");

  console.log('SQLITE_LEGACY_011_OK');
}

async function testPostgresChildSuite(baseEnv: Record<string, string>) {
  const dbUrl = baseEnv.DATABASE_URL || '';
  if (!dbUrl && !baseEnv.PGHOST) {
    console.log('  INFO: No PostgreSQL environment configured; skipping live PG suite.');
    return;
  }

  const { Pool } = await import('pg');
  const pgUrl =
    dbUrl ||
    `postgres://${baseEnv.PGUSER || 'postgres'}:${baseEnv.PGPASSWORD || 'postgres'}@${baseEnv.PGHOST || 'localhost'}:${baseEnv.PGPORT || '5432'}/${baseEnv.PGDATABASE || 'postgres'}`;

  let probePool: InstanceType<typeof Pool>;
  try {
    probePool = new Pool({ connectionString: pgUrl, connectionTimeoutMillis: 3000 });
    await probePool.query('SELECT 1');
  } catch (err: any) {
    console.log(`  INFO: PostgreSQL not reachable (${err.message}); skipping PG suite.`);
    return;
  }

  const schemaName = `sasyam_p2e4_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const urlObj = new URL(pgUrl);
  const encSchema = encodeURIComponent(schemaName);
  const sep = urlObj.search ? '&' : '?';
  const schemaUrl = `${pgUrl}${sep}options=-csearch_path%3D${encSchema}`;
  const sgKeyPair = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sgPubPem = sgKeyPair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

  const pgChildScript = `
    import assert from 'assert';
    import crypto from 'crypto';
    import { db } from './lib/db';
    import { initDatabase } from './lib/db/init';
    import { enqueueAlertDeliveries, processQueuedDeliveries } from './lib/notifications/delivery-worker';
    import { handleSendGridWebhookRequest, handleTwilioWebhookRequest, processSignedUnsubscribeToken } from './lib/notifications/webhook-handlers';
    import { isDestinationSuppressed, suppressDestination } from './lib/notifications/suppressions';
    import { createSignedUnsubscribeToken } from './lib/notifications/sendgrid-email-service';

    async function run() {
      await initDatabase();
      const nowIso = new Date().toISOString();
      await db.run("INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('pg_2e4_o', 'pg_2e4_u', '+919911000801', 'pg2e4@sasyam.ai', 'hash', 'PG Owner 2E4')");
      await db.run("INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct) VALUES ('pg_2e4_f', 'PG SMS Field', 'pg_2e4_o', 11.0, 77.0, 'Cotton', 'Mid-season', 'Loamy', 2.0, 'PG-SNS-2E4', 35.0, 18.0)");
      await db.run("INSERT INTO sensors (id, field_id, model, status, data_source, last_seen) VALUES ('PG-SNS-2E4', 'pg_2e4_f', 'ESP32', 'ONLINE', 'HARDWARE', ?)", [nowIso]);
      await db.run(
        \`INSERT INTO notification_channel_preferences (
          id, farmer_id, field_id, principal_type, principal_id, scope_key,
          push_enabled, sms_enabled, email_enabled, sms_consent_at, email_consent_at, minimum_severity, created_at, updated_at
        ) VALUES ('pg_ncp_2e4', 'pg_2e4_o', NULL, 'FARMER', 'pg_2e4_o', 'farmer:pg_2e4_o:account', FALSE, TRUE, TRUE, ?, ?, 'INFO', ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );
      await db.run(
        \`INSERT INTO alerts (
          id, field_id, owner_id, sensor_id, alert_type, severity, status,
          deduplication_key, title, message, occurrence_count,
          first_occurred_at, last_occurred_at, created_at, updated_at
        ) VALUES ('pg_alt_2e4', 'pg_2e4_f', 'pg_2e4_o', 'PG-SNS-2E4', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'pg:2e4:1', 'Dry', 'Low moisture', 1, ?, ?, ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );

      const enq = await enqueueAlertDeliveries({ id: 'pg_alt_2e4', fieldId: 'pg_2e4_f', severity: 'CRITICAL', status: 'ACTIVE' });
      assert.strictEqual(enq.enqueuedIds.length, 2, 'PG enqueues SMS + EMAIL');

      const [p1, p2] = await Promise.all([
        processQueuedDeliveries({
          alertId: 'pg_alt_2e4',
          twilioTransport: async () => ({ statusCode: 201, bodyText: JSON.stringify({ sid: 'SM_PG_1', status: 'queued' }) }),
          sendGridTransport: async () => ({ statusCode: 202, headers: { 'x-message-id': 'SG_PG_1' }, bodyText: '' }),
        }),
        processQueuedDeliveries({
          alertId: 'pg_alt_2e4',
          twilioTransport: async () => ({ statusCode: 201, bodyText: JSON.stringify({ sid: 'SM_PG_1', status: 'queued' }) }),
          sendGridTransport: async () => ({ statusCode: 202, headers: { 'x-message-id': 'SG_PG_1' }, bodyText: '' }),
        }),
      ]);
      assert.strictEqual(p1.sentCount + p2.sentCount, 2, 'PG concurrent SMS + EMAIL sends are deduplicated by CAS');

      // Twilio webhook STOP + DELIVERED in PG
      const canonical = 'https://sasyam.example.com/api/notifications/webhooks/twilio';
      const delivForm = { MessageSid: 'SM_PG_1', MessageStatus: 'delivered' };
      const delivSig = crypto.createHmac('sha1', process.env.TWILIO_AUTH_TOKEN!).update(canonical + 'MessageSidSM_PG_1MessageStatusdelivered', 'utf8').digest('base64');
      const whRes = await handleTwilioWebhookRequest({ formParams: delivForm, providedSignature: delivSig });
      assert.strictEqual(whRes.statusCode, 200);
      const smsRow = await db.get<{ status: string }>(\"SELECT status FROM notification_deliveries WHERE alert_id = 'pg_alt_2e4' AND channel = 'SMS'\");
      assert.strictEqual(smsRow?.status, 'DELIVERED', 'PG Twilio webhook transitions SENT -> DELIVERED');

      // Verify SendGrid bounce in PG creates active suppression (boolean TRUE)
      const sgEv = JSON.stringify([{ event: 'bounce', email: 'pg2e4@sasyam.ai', sg_event_id: 'pg_sg_1', sg_message_id: 'SG_PG_1.filter1' }]);
      const ts = String(Math.floor(Date.now() / 1000));
      const sgSig = crypto.sign('sha256', Buffer.concat([Buffer.from(ts, 'utf8'), Buffer.from(sgEv, 'utf8')]), ${JSON.stringify(
        sgKeyPair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
      )}).toString('base64');
      const sgWh = await handleSendGridWebhookRequest({ rawBody: sgEv, signature: sgSig, timestamp: ts });
      assert.strictEqual(sgWh.statusCode, 200);
      assert.strictEqual((await isDestinationSuppressed('EMAIL', 'pg2e4@sasyam.ai')).suppressed, true, 'PG suppression created cleanly');

      // Verify SUBMISSION_UNKNOWN allowed in PG and 011 & 012 migrations idempotent + concurrent PG races safe
      await db.run(
        \`INSERT INTO notification_deliveries (
          id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role,
          channel, status, idempotency_key, attempt_count
        ) VALUES ('pg_unk_1', 'pg_alt_2e4', 'pg_2e4_f', 'FARMER', 'pg_2e4_o', 'pg_2e4_o', 'OWNER', 'SMS', 'SUBMISSION_UNKNOWN', 'sms:pg_unk:1', 1)\`
      );
      const fsMod = await import('fs');
      const pathMod = await import('path');
      const mig011 = fsMod.readFileSync(pathMod.resolve(process.cwd(), 'lib/db/migrations/011_sms_email_delivery_and_webhooks.sql'), 'utf8');
      await db.exec(mig011);
      const mig012 = fsMod.readFileSync(pathMod.resolve(process.cwd(), 'lib/db/migrations/012_notification_reconciliation_hardening.sql'), 'utf8');
      await db.exec(mig012);

      // Concurrent PG suppressions on the same destination
      await Promise.all([
        suppressDestination({ channel: 'SMS', destination: '+919911000802', reason: 'TWILIO_STOP', sourceProvider: 'twilio', sourceEvent: 'pg_s1' }),
        suppressDestination({ channel: 'SMS', destination: '+919911000802', reason: 'TWILIO_21610', sourceProvider: 'twilio', sourceEvent: 'pg_s2' }),
        suppressDestination({ channel: 'SMS', destination: '+919911000802', reason: 'TWILIO_STOP', sourceProvider: 'twilio', sourceEvent: 'pg_s3' }),
      ]);
      assert.strictEqual((await isDestinationSuppressed('SMS', '+919911000802')).suppressed, true);

      // Concurrent PG unsubscribe consumption
      const pgUnsubTok = createSignedUnsubscribeToken({ principalType: 'FARMER', principalId: 'pg_2e4_o' })!;
      const [u1, u2] = await Promise.all([
        processSignedUnsubscribeToken(pgUnsubTok),
        processSignedUnsubscribeToken(pgUnsubTok),
      ]);
      assert.deepStrictEqual([u1.statusCode, u2.statusCode].sort(), [200, 409], 'PG concurrent unsubscribe commits once');

      // Legacy HMAC compatibility check in PostgreSQL
      const pgLegacySecret = 'pg-legacy-secret-2e4-compat';
      const pgOldEmailHmac = crypto
        .createHmac('sha256', pgLegacySecret)
        .update('sasyam:suppression:v1:EMAIL:pg_legacy@sasyam.ai', 'utf8')
        .digest('hex');
      await db.run(
        \`INSERT INTO notification_suppressions (
          id, channel, destination_hmac, reason, source_provider, source_event,
          active, suppressed_at, lifted_at, created_at, updated_at
        ) VALUES ('SUP-PG-LEG', 'EMAIL', ?, 'SENDGRID_BOUNCE', 'sendgrid', 'sg_pg_leg', TRUE, '2026-11-28T00:00:00Z', NULL, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)\`,
        [pgOldEmailHmac]
      );
      process.env.NOTIFICATION_HMAC_SECRET_LEGACY = pgLegacySecret;
      assert.strictEqual((await isDestinationSuppressed('EMAIL', 'pg_legacy@sasyam.ai')).suppressed, true, 'PG historical suppression matches with legacy verification key');
      assert.strictEqual((await isDestinationSuppressed('EMAIL', 'pg_unrelated@sasyam.ai')).suppressed, false);
      delete process.env.NOTIFICATION_HMAC_SECRET_LEGACY;

      console.log('PG_2E4_OK');
      process.exit(0);
    }
    run().catch((e) => { console.error(e); process.exit(1); });
  `;

  console.log('\n[4/4] Running live PostgreSQL Phase 2E-4 SMS/Email/Webhook suite...');
  try {
    await probePool.query(`CREATE SCHEMA "${schemaName}"`);
    const env = {
      ...process.env,
      ...baseEnv,
      DATABASE_URL: schemaUrl,
      NOTIFICATION_HMAC_SECRET: 'pg-hmac-secret-2e4',
      PUBLIC_APP_URL: 'https://sasyam.example.com',
      TWILIO_ACCOUNT_SID: 'AC11111111111111111111111111111111',
      TWILIO_AUTH_TOKEN: 'twilio_pg_test_secret_token_1234',
      TWILIO_PHONE_NUMBER: '+15551230001',
      SENDGRID_API_KEY: 'SG.pg_test_key',
      SENDGRID_FROM_EMAIL: 'alerts@sasyam.example.com',
      SENDGRID_WEBHOOK_PUBLIC_KEY: sgPubPem,
    };
    const r = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), '-e', pgChildScript],
      { env, encoding: 'utf8', timeout: 60000 }
    );
    check(
      r.status === 0 && (r.stdout || '').includes('PG_2E4_OK'),
      'PostgreSQL SMS/Email enqueue, concurrent worker dispatch, Twilio/SendGrid webhooks, suppressions, SUBMISSION_UNKNOWN, and 011 idempotency passed',
      r.stderr || r.stdout
    );
  } finally {
    await probePool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
    await probePool.end();
  }
}

async function main() {
  if (process.env.PHASE2E4_CHILD_MODE === 'sqlite') {
    await runCoreChildSuite();
    return;
  }
  if (process.env.PHASE2E4_CHILD_MODE === 'legacy_sqlite') {
    await runLegacySqlite011Suite();
    return;
  }

  console.log('\n================================================================');
  console.log('  SASYAM AI — PHASE 2E-4 TWILIO SMS & SENDGRID EMAIL TESTS');
  console.log('================================================================\n');

  console.log('[1/4] Checking ChannelPreferencesCard UI & legacy SMS cleanup...');
  const cardCode = fs.readFileSync(
    path.resolve(process.cwd(), 'components/notifications/ChannelPreferencesCard.tsx'),
    'utf8'
  );
  const pageCode = fs.readFileSync(path.resolve(process.cwd(), 'app/page.tsx'), 'utf8');
  const legacySmsCode = fs.readFileSync(path.resolve(process.cwd(), 'lib/notifications/sms.ts'), 'utf8');

  check(cardCode.includes('/api/settings/notifications'), 'ChannelPreferencesCard uses /api/settings/notifications');
  check(!cardCode.includes('TWILIO_AUTH_TOKEN') && !cardCode.includes('SENDGRID_API_KEY'), 'UI never references provider secrets');
  check(pageCode.includes('<ChannelPreferencesCard') && !pageCode.includes('saveNotifySettings'), 'Dashboard Settings replaced legacy SMS bypass with ChannelPreferencesCard');
  check(!legacySmsCode.includes("'SIMULATED'"), 'lib/notifications/sms.ts contains zero SIMULATED fallback');

  console.log('\n[2/4] Running isolated SQLite Phase 2E-4 suite...');
  const fileEnv = loadEnvVars();
  const baseSqliteEnv = { ...process.env, ...fileEnv };
  delete baseSqliteEnv.DATABASE_URL;
  delete baseSqliteEnv.PGHOST;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2e4-'));
  try {
    const childRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: {
          ...baseSqliteEnv,
          PHASE2E4_CHILD_MODE: 'sqlite',
          DATABASE_FILE: path.join(tmpDir, 'p2e4.sqlite'),
          REQUIRE_AUTH: 'true',
        },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      childRes.status === 0 && (childRes.stdout || '').includes('SQLITE_2E4_OK'),
      'SQLite fail-closed config, SMS/Email dispatch, quiet hours, DST, webhooks, STOP/START, unsubscribe replay, SUBMISSION_UNKNOWN, and PII checks passed',
      childRes.stderr || childRes.stdout
    );

    console.log('\n[3/4] Running SQLite pre-011 legacy migration check...');
    const legRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: {
          ...baseSqliteEnv,
          PHASE2E4_CHILD_MODE: 'legacy_sqlite',
          DATABASE_FILE: path.join(tmpDir, 'legacy011.sqlite'),
          REQUIRE_AUTH: 'true',
        },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      legRes.status === 0 && (legRes.stdout || '').includes('SQLITE_LEGACY_011_OK'),
      'SQLite pre-011 schema rebuild preserves existing deliveries and enables SUBMISSION_UNKNOWN',
      legRes.stderr || legRes.stdout
    );

    await testPostgresChildSuite(fileEnv);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('\n======================================================');
  console.log(`PHASE 2E-4 SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log('======================================================');
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
