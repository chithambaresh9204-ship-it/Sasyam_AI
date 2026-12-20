import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const TEST_DB_FILE = './tmp_textbee_sms_test.db';
process.env.DB_FILE = TEST_DB_FILE;
process.env.REQUIRE_AUTH = 'true';
delete process.env.DATABASE_URL;
delete process.env.PGHOST;

// Configure deterministic test TextBee credentials (never real keys)
process.env.TEXTBEE_API_KEY = 'tb_test_secret_key_12345678';
process.env.TEXTBEE_DEVICE_ID = 'dev_textbee_01';
process.env.TEXTBEE_API_URL = 'https://api.textbee.dev/api/v1';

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

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = path.resolve(process.cwd(), `${TEST_DB_FILE}${suffix}`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { signJwt } = await import('../lib/auth/jwt');
  const {
    buildTextBeeSendSmsUrl,
    getTextBeeConfigStatus,
    mapTextBeeStatusToDeliveryStatus,
    sendTextBeeSms,
  } = await import('../lib/notifications/textbee-sms-service');
  const {
    enqueueAlertDeliveries,
    processQueuedDeliveries,
    reconcileTextBeeDeliveryStatus,
  } = await import('../lib/notifications/delivery-worker');
  const adminTestRoute = await import('../app/api/notifications/sms/test/route');

  await initDatabase();

  console.log('\n[1/4] TextBee configuration, endpoint, headers & response handling...');
  const cfg = getTextBeeConfigStatus();
  check(cfg.configured && cfg.hasApiKey && cfg.hasDeviceId, '1a. TextBee config status validates env vars');
  check(
    buildTextBeeSendSmsUrl('https://api.textbee.dev/api/v1') ===
      'https://api.textbee.dev/api/v1/gateway/send-sms',
    '1b. TextBee URL builds /gateway/send-sms'
  );

  let capturedUrl = '';
  let capturedHeaders: Record<string, string> = {};
  let capturedBody: any = null;

  const okRes = await sendTextBeeSms({
    toPhone: '+919876543210',
    body: 'Sasyam AI Test Alert',
    idempotencyKey: 'idem-tb-001',
    transport: async (url, init) => {
      capturedUrl = url;
      capturedHeaders = init.headers;
      capturedBody = init.body ? JSON.parse(init.body) : null;
      return {
        statusCode: 201,
        bodyText: JSON.stringify({ data: { smsBatchId: 'batch_abc_123', status: 'queued' } }),
      };
    },
  });

  check(
    okRes.outcome === 'SENT' &&
      okRes.smsBatchId === 'batch_abc_123' &&
      capturedUrl.endsWith('/gateway/send-sms') &&
      capturedHeaders['x-api-key'] === 'tb_test_secret_key_12345678' &&
      capturedHeaders['Idempotency-Key'] === 'idem-tb-001' &&
      capturedBody?.deviceId === 'dev_textbee_01' &&
      capturedBody?.recipients?.[0] === '+919876543210',
    '1c. Sends x-api-key, deviceId, Idempotency-Key, and stores smsBatchId'
  );

  const retryRes = await sendTextBeeSms({
    toPhone: '+919876543210',
    body: 'Retry test',
    transport: async () => ({ statusCode: 429, bodyText: '{"message":"Rate limited"}' }),
  });
  check(retryRes.outcome === 'RETRYABLE_FAILURE', '1d. 429 maps to RETRYABLE_FAILURE');

  const timeoutRes = await sendTextBeeSms({
    toPhone: '+919876543210',
    body: 'Timeout test',
    transport: async () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      throw err;
    },
  });
  check(timeoutRes.outcome === 'SUBMISSION_UNKNOWN', '1e. Timeout maps to SUBMISSION_UNKNOWN');

  const leakCheckRes = await sendTextBeeSms({
    toPhone: '+919876543210',
    body: 'Secret leak check',
    transport: async () => ({
      statusCode: 401,
      bodyText: JSON.stringify({ message: 'Invalid key tb_test_secret_key_12345678 for +919876543210' }),
    }),
  });
  check(
    leakCheckRes.outcome === 'PERMANENT_FAILURE' &&
      !leakCheckRes.errorMessage.includes('tb_test_secret_key_12345678') &&
      !leakCheckRes.errorMessage.includes('+919876543210'),
    '1f. Error sanitization redacts API key and phone number'
  );

  console.log('\n[2/4] Delivery worker integration for all 5 alert types & idempotent retry...');
  await db.run(
    `INSERT OR REPLACE INTO farmers (id, username, phone, email, password_hash, name, created_at, updated_at)
     VALUES ('f_tb_owner', 'tb_owner', '+919876500001', 'tb_owner@test.local', 'hash', 'Owner TB', datetime('now'), datetime('now'))`
  );
  await db.run(
    `INSERT OR REPLACE INTO farmers (id, username, phone, email, password_hash, name, created_at, updated_at)
     VALUES ('f_tb_viewer', 'tb_viewer', '+919876500002', 'tb_viewer@test.local', 'hash', 'Viewer TB', datetime('now'), datetime('now'))`
  );
  await db.run(
    `INSERT OR REPLACE INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_tb_1', 'TextBee North', 'f_tb_owner', 16.8, 74.5, 'Wheat', 'Mid-season', 'Black Soil', 5, 'SNS-TB-1', 38, 22)`
  );
  await db.run(
    `INSERT OR REPLACE INTO notification_channel_preferences
     (id, farmer_id, field_id, principal_type, principal_id, scope_key, push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled, quiet_hours_enabled, timezone, sms_consent_at, created_at, updated_at)
     VALUES ('npref_tb_1', 'f_tb_owner', NULL, 'FARMER', 'f_tb_owner', 'farmer:f_tb_owner:account', 0, 1, 0, 'WARNING', 0, 0, 'Asia/Kolkata', datetime('now'), datetime('now'), datetime('now'))`
  );

  const nowIso = new Date().toISOString();
  const alertTypes = [
    {
      id: 'alt_tb_1',
      type: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      title: 'Low soil moisture',
      metadata: { moisture: 15, threshold: 22 },
    },
    {
      id: 'alt_tb_2',
      type: 'EXCESSIVE_SOIL_MOISTURE',
      severity: 'WARNING',
      title: 'Excessive soil moisture',
      metadata: { moisture: 45, threshold: 38 },
    },
    {
      id: 'alt_tb_3',
      type: 'SENSOR_OFFLINE',
      severity: 'CRITICAL',
      title: 'Sensor offline',
      metadata: { sensor_name: 'Soil Node 1', sensor_id: 'SNS-TB-1', last_reading_time: nowIso },
    },
    {
      id: 'alt_tb_4',
      type: 'IRRIGATION_SCHEDULE_DELAY',
      severity: 'WARNING',
      title: 'Irrigation schedule delayed',
      metadata: { schedule_time: nowIso },
    },
    {
      id: 'alt_tb_5',
      type: 'IRRIGATION_EXECUTION_FAILURE',
      severity: 'CRITICAL',
      title: 'Irrigation execution interrupted',
      metadata: { execution_status: 'INTERRUPTED' },
    },
  ] as const;

  for (const a of alertTypes) {
    await db.run(
      `INSERT INTO alerts (id, field_id, owner_id, alert_type, severity, title, message, metadata_json, status, deduplication_key, first_occurred_at, last_occurred_at, created_at, updated_at)
       VALUES (?, 'fld_tb_1', 'f_tb_owner', ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?)`,
      [a.id, a.type, a.severity, a.title, `${a.title} detected`, JSON.stringify(a.metadata), `dedup_${a.id}`, nowIso, nowIso, nowIso, nowIso]
    );
    await enqueueAlertDeliveries({
      id: a.id,
      fieldId: 'fld_tb_1',
      severity: a.severity,
      status: 'ACTIVE',
    });
  }

  let workerCalls = 0;
  const workerIdemKeys: string[] = [];
  const workerSummary = await processQueuedDeliveries({
    channel: 'SMS',
    textBeeTransport: async (_url, init) => {
      workerCalls++;
      if (init.headers['Idempotency-Key']) {
        workerIdemKeys.push(init.headers['Idempotency-Key']);
      }
      return {
        statusCode: 201,
        bodyText: JSON.stringify({ data: { smsBatchId: `batch_w_${workerCalls}`, status: 'queued' } }),
      };
    },
  });

  check(
    workerSummary.sentCount === 5 && workerCalls === 5 && workerIdemKeys.length === 5,
    '2a. All 5 SMS alert types dispatched via TextBee with Idempotency-Key',
    JSON.stringify({ sent: workerSummary.sentCount, failed: workerSummary.failedCount, claimed: workerSummary.claimedCount, calls: workerCalls })
  );

  const deliveryRows = await db.all<any>(
    `SELECT alert_id, provider_message_id, status, last_error FROM notification_deliveries WHERE field_id = 'fld_tb_1' AND channel = 'SMS'`
  );
  if (deliveryRows.some((r) => r.status !== 'SENT')) console.log('FAILED ROWS:', deliveryRows.filter((r) => r.status !== 'SENT'));
  check(
    deliveryRows.length === 5 &&
      deliveryRows.every((r) => r.status === 'SENT' && String(r.provider_message_id).startsWith('batch_w_')),
    '2b. notification_deliveries stores smsBatchId in provider_message_id'
  );

  const attemptRows = await db.all<any>(
    `SELECT provider, provider_message_id
     FROM notification_delivery_attempts
     WHERE provider = 'textbee'
       AND delivery_id IN (SELECT id FROM notification_deliveries WHERE field_id = 'fld_tb_1')`
  );
  check(attemptRows.length === 5, '2c. notification_delivery_attempts logs provider=textbee');

  check(
    mapTextBeeStatusToDeliveryStatus('delivered') === 'DELIVERED' &&
      mapTextBeeStatusToDeliveryStatus('sent') === 'SENT' &&
      mapTextBeeStatusToDeliveryStatus('queued') === 'QUEUED' &&
      mapTextBeeStatusToDeliveryStatus('failed') === 'FAILED',
    '2d. TextBee status mapping distinguishes DELIVERED, SENT, QUEUED, and FAILED'
  );

  const firstDelivery = await db.get<any>(
    `SELECT id FROM notification_deliveries WHERE field_id = 'fld_tb_1' AND channel = 'SMS' LIMIT 1`
  );
  const recRes = await reconcileTextBeeDeliveryStatus({
    deliveryId: firstDelivery.id,
    transport: async () => ({
      statusCode: 200,
      bodyText: JSON.stringify({ data: { status: 'delivered' } }),
    }),
  });
  const recRow = await db.get<any>(
    `SELECT status, provider_status, delivered_at FROM notification_deliveries WHERE id = ?`,
    [firstDelivery.id]
  );
  check(
    recRes.updated && recRow?.status === 'DELIVERED' && Boolean(recRow?.delivered_at),
    '2e. reconcileTextBeeDeliveryStatus updates notification_deliveries to DELIVERED'
  );

  // Pre-retry check: if a RETRY_PENDING delivery already has provider_message_id, do not call sendTextBeeSms again
  await db.run(
    `UPDATE notification_deliveries SET status = 'RETRY_PENDING', next_retry_at = NULL WHERE id = ?`,
    [firstDelivery.id]
  );
  let postCalls = 0;
  let getCalls = 0;
  const retryCheckSummary = await processQueuedDeliveries({
    channel: 'SMS',
    textBeeTransport: async (_url, init) => {
      if (init.method === 'GET') {
        getCalls++;
        return { statusCode: 200, bodyText: JSON.stringify({ data: { status: 'delivered' } }) };
      }
      postCalls++;
      return { statusCode: 201, bodyText: JSON.stringify({ data: { smsBatchId: 'dup' } }) };
    },
  });
  check(
    getCalls === 1 && postCalls === 0 && retryCheckSummary.sentCount === 1,
    '2f. Pre-retry batch check prevents duplicate SMS submission when smsBatchId already accepted'
  );

  console.log('\n[3/4] Admin-only test SMS endpoint authorization...');
  delete process.env.ADMIN_FARMER_IDS;
  delete process.env.ADMIN_USERNAMES;
  const ownerToken = signJwt({
    sub: 'f_tb_owner',
    username: 'tb_owner',
    phone: '+919876500001',
    email: 'tb_owner@test.local',
    name: 'Owner TB',
  }).token;
  const viewerToken = signJwt({
    sub: 'f_tb_viewer',
    username: 'tb_viewer',
    phone: '+919876500002',
    email: 'tb_viewer@test.local',
    name: 'Viewer TB',
  }).token;

  const unauthTest = await adminTestRoute.POST(
    new NextRequest('http://localhost/api/notifications/sms/test', { method: 'POST' })
  );
  check(unauthTest.status === 401, '3a. Unauthenticated Admin Test SMS returns 401');

  const noAllowlistOwnerTest = await adminTestRoute.POST(
    new NextRequest('http://localhost/api/notifications/sms/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({}),
    })
  );
  check(
    noAllowlistOwnerTest.status === 403,
    '3b. Ordinary farmer/owner is rejected (403) when ADMIN_FARMER_IDS is not configured'
  );

  process.env.ADMIN_FARMER_IDS = 'f_tb_admin_only';
  const nonAdminTest = await adminTestRoute.POST(
    new NextRequest('http://localhost/api/notifications/sms/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${viewerToken}` },
      body: JSON.stringify({}),
    })
  );
  check(nonAdminTest.status === 403, '3c. VIEWER/non-admin caller returns 403');

  process.env.ADMIN_FARMER_IDS = 'f_tb_owner';
  const recipientOverrideTest = await adminTestRoute.POST(
    new NextRequest('http://localhost/api/notifications/sms/test', {
      method: 'POST',
      headers: { authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({ toPhone: '+919999988888' }),
    })
  );
  check(recipientOverrideTest.status === 403, '3d. Unauthorized recipient phone override returns 403');

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
