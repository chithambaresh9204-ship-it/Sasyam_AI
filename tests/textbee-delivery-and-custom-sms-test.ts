import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const TEST_DB_FILE = './tmp_textbee_delivery_custom_test.db';
process.env.DB_FILE = TEST_DB_FILE;
process.env.REQUIRE_AUTH = 'true';
delete process.env.DATABASE_URL;
delete process.env.PGHOST;

process.env.TEXTBEE_API_KEY = 'tb_test_secret_key_12345678';
process.env.TEXTBEE_DEVICE_ID = 'dev_textbee_01';
process.env.TEXTBEE_API_URL = 'https://api.textbee.dev/api/v1';
process.env.TEXTBEE_WEBHOOK_SECRET = 'whsec_test_secret_1234567890';
process.env.ADMIN_FARMER_IDS = 'f_admin_1';
process.env.ADMIN_TEST_PHONE = '+919876543210';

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

function signWebhook(rawBody: string, secret: string, tsSec: number): string {
  const hmac = crypto
    .createHmac('sha256', secret)
    .update(`${tsSec}.${rawBody}`, 'utf8')
    .digest('hex');
  return `t=${tsSec},v1=${hmac}`;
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
    getTextBeeBatchStatus,
    mapTextBeeStatusToDeliveryStatus,
  } = await import('../lib/notifications/textbee-sms-service');
  const { handleTextBeeWebhookRequest } = await import('../lib/notifications/textbee-webhook');
  const {
    reconcilePendingTextBeeDeliveries,
  } = await import('../lib/notifications/delivery-worker');
  const { estimateSmsSegments } = await import('../lib/notifications/language');
  const {
    renderNotificationTemplate,
    validateTemplateVariables,
  } = await import('../lib/notifications/template-renderer');
  const { resolveNotificationTemplate } = await import('../lib/notifications/template-resolver');
  const { suppressDestination, liftDestinationSuppression } = await import('../lib/notifications/suppressions');
  const { sendAdminCustomSms } = await import('../lib/notifications/custom-sms');
  const previewRoute = await import('../app/api/notification-templates/preview/route');

  await initDatabase();

  // Clean tables in case SQLite file existed from a prior interrupted run
  await db.run('DELETE FROM notification_webhook_events');
  await db.run('DELETE FROM notification_delivery_attempts');
  await db.run('DELETE FROM notification_deliveries');
  await db.run('DELETE FROM notification_templates');
  await db.run('DELETE FROM notification_channel_preferences');
  await db.run('DELETE FROM notification_suppressions');
  await db.run('DELETE FROM fields');
  await db.run('DELETE FROM farmers');

  // Seed admin farmer, non-admin viewer, and fields
  const nowIso = new Date().toISOString();
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name, preferred_language, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', 'Admin Farmer', 'en', ?, ?)`,
    ['f_admin_1', 'admin1', '+919876543210', 'admin1@example.com', nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name, preferred_language, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'hash', 'Viewer Farmer', 'hi', ?, ?)`,
    ['f_viewer_1', 'viewer1', '+919876543211', 'viewer1@example.com', nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO fields (id, farmer_id, name, crop_type, crop_stage, area_acres, soil_type, latitude, longitude, sensor_id, field_capacity_pct, wilting_point_pct, created_at, updated_at)
     VALUES ('fld_1', 'f_admin_1', 'Plot North', 'Wheat', 'Vegetative', 2.5, 'Loam', 12.9, 77.6, 'SEN-01', 38, 22, ?, ?)`,
    [nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO fields (id, farmer_id, name, crop_type, crop_stage, area_acres, soil_type, latitude, longitude, sensor_id, field_capacity_pct, wilting_point_pct, created_at, updated_at)
     VALUES ('fld_2', 'f_admin_1', 'Plot South', 'Rice', 'Vegetative', 3.0, 'Clay', 12.8, 77.5, 'SEN-02', 40, 24, ?, ?)`,
    [nowIso, nowIso]
  );

  // =========================================================================
  // A. TextBee API tests (1-9)
  // =========================================================================
  console.log('\n[A] TextBee Batch Status API Tests');
  let capturedUrl = '';
  const batchResValid = await getTextBeeBatchStatus({
    smsBatchId: 'batch_001',
    transport: async (url) => {
      capturedUrl = url;
      return {
        statusCode: 200,
        bodyText: JSON.stringify({
          data: {
            batch: {
              _id: 'batch_001',
              device: 'dev_textbee_01',
              status: 'completed',
              recipientCount: 1,
              pendingCount: 0,
              dispatchedCount: 0,
              sentCount: 0,
              deliveredCount: 1,
              failureCount: 0,
              unknownCount: 0,
              completedAt: nowIso,
            },
            messages: [
              {
                _id: 'msg_001',
                status: 'delivered',
                recipient: '+919876543210',
                deliveredAt: nowIso,
              },
            ],
          },
        }),
      };
    },
  });
  check(
    capturedUrl === 'https://api.textbee.dev/api/v1/gateway/devices/dev_textbee_01/sms-batch/batch_001',
    '1. Uses singular /gateway/devices/{deviceId}/sms-batch/{smsBatchId} URL',
    capturedUrl
  );
  check(
    batchResValid.ok &&
      batchResValid.batch?.deliveredCount === 1 &&
      batchResValid.messages.length === 1 &&
      !String(batchResValid.messages[0].recipientMasked).includes('9876543210'),
    '2. Parses data.batch & data.messages and masks recipient phone'
  );

  const batchResInvalid = await getTextBeeBatchStatus({
    smsBatchId: 'batch_bad',
    transport: async () => ({ statusCode: 200, bodyText: '{not-json' }),
  });
  check(!batchResInvalid.ok && Boolean(batchResInvalid.error), '3. Handles invalid JSON response safely');

  const batchResTimeout = await getTextBeeBatchStatus({
    smsBatchId: 'batch_timeout',
    transport: async () => {
      const err: any = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    },
  });
  check(!batchResTimeout.ok && batchResTimeout.error === 'Timeout', '4. Handles request timeout safely');

  check(mapTextBeeStatusToDeliveryStatus('pending') === 'QUEUED', '5a. Maps pending -> QUEUED');
  check(mapTextBeeStatusToDeliveryStatus('dispatched') === 'PROCESSING', '5b. Maps dispatched -> PROCESSING');
  check(mapTextBeeStatusToDeliveryStatus('sent') === 'SENT', '6. Maps sent -> SENT');
  check(mapTextBeeStatusToDeliveryStatus('delivered') === 'DELIVERED', '7. Maps delivered -> DELIVERED');
  check(mapTextBeeStatusToDeliveryStatus('failed') === 'FAILED', '8. Maps failed -> FAILED');
  check(mapTextBeeStatusToDeliveryStatus('unknown') === 'SUBMISSION_UNKNOWN', '9. Maps unknown -> SUBMISSION_UNKNOWN');

  // =========================================================================
  // B. Webhook tests (10-19)
  // =========================================================================
  console.log('\n[B] TextBee Webhook Tests');
  await db.run(
    `INSERT INTO notification_deliveries (
      id, alert_id, field_id, recipient_principal_type, recipient_principal_id,
      recipient_farmer_id, recipient_role, channel, status,
      idempotency_key, provider_message_id, created_at, updated_at
    ) VALUES
      ('del_tb_1', NULL, 'fld_1', 'FARMER', 'f_admin_1', 'f_admin_1', 'OWNER', 'SMS', 'SENT', 'k_tb_1', 'batch_wh_1', ?, ?),
      ('del_sg_1', NULL, 'fld_1', 'FARMER', 'f_admin_1', 'f_admin_1', 'OWNER', 'EMAIL', 'SENT', 'k_sg_1', 'batch_wh_1', ?, ?)`,
    [nowIso, nowIso, nowIso, nowIso]
  );

  const nowSec = Math.floor(Date.now() / 1000);
  const deliveredPayload = JSON.stringify({
    webhookEvent: 'MESSAGE_DELIVERED',
    smsBatchId: 'batch_wh_1',
    smsId: 'msg_wh_1',
    deviceId: 'dev_textbee_01',
    status: 'delivered',
    idempotencyKey: 'wh_ev_1',
    deliveredAt: nowIso,
  });

  const whValid = await handleTextBeeWebhookRequest({
    rawBody: deliveredPayload,
    signatureHeader: signWebhook(deliveredPayload, process.env.TEXTBEE_WEBHOOK_SECRET!, nowSec),
  });
  const del1AfterWh = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', ['del_tb_1']);
  check(
    whValid.statusCode === 200 && del1AfterWh?.status === 'DELIVERED',
    '10. Valid signature updates TextBee delivery to DELIVERED'
  );

  const sgAfterWh = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', ['del_sg_1']);
  check(sgAfterWh?.status === 'SENT', '18. TextBee webhook never modifies SendGrid/other provider deliveries');

  const whInvalidSig = await handleTextBeeWebhookRequest({
    rawBody: deliveredPayload,
    signatureHeader: `t=${nowSec},v1=deadbeef`,
  });
  check(whInvalidSig.statusCode === 401, '11. Invalid signature returns 401');

  const whMissingSig = await handleTextBeeWebhookRequest({
    rawBody: deliveredPayload,
    signatureHeader: null,
  });
  check(whMissingSig.statusCode === 401, '12. Missing signature returns 401');

  const whExpired = await handleTextBeeWebhookRequest({
    rawBody: deliveredPayload,
    signatureHeader: signWebhook(deliveredPayload, process.env.TEXTBEE_WEBHOOK_SECRET!, nowSec - 600),
  });
  check(whExpired.statusCode === 401, '13. Expired timestamp (>300s) returns 401');

  const whDuplicate = await handleTextBeeWebhookRequest({
    rawBody: deliveredPayload,
    signatureHeader: signWebhook(deliveredPayload, process.env.TEXTBEE_WEBHOOK_SECRET!, nowSec),
  });
  check(
    whDuplicate.statusCode === 200 && whDuplicate.body.duplicate === true,
    '14. Duplicate webhook event is deduplicated'
  );

  const outOfOrderPayload = JSON.stringify({
    webhookEvent: 'MESSAGE_SENT',
    smsBatchId: 'batch_wh_1',
    deviceId: 'dev_textbee_01',
    status: 'sent',
    idempotencyKey: 'wh_ev_ooo',
  });
  const whOutOfOrder = await handleTextBeeWebhookRequest({
    rawBody: outOfOrderPayload,
    signatureHeader: signWebhook(outOfOrderPayload, process.env.TEXTBEE_WEBHOOK_SECRET!, nowSec),
  });
  const del1AfterOoo = await db.get<any>('SELECT status FROM notification_deliveries WHERE id = ?', ['del_tb_1']);
  check(
    whOutOfOrder.statusCode === 200 &&
      whOutOfOrder.body.ignored === true &&
      del1AfterOoo?.status === 'DELIVERED',
    '15 & 19. Out-of-order MESSAGE_SENT does not downgrade terminal DELIVERED'
  );

  const wrongDevicePayload = JSON.stringify({
    webhookEvent: 'MESSAGE_SENT',
    smsBatchId: 'batch_wh_1',
    deviceId: 'wrong_device_99',
    idempotencyKey: 'wh_ev_wrong_dev',
  });
  const whWrongDev = await handleTextBeeWebhookRequest({
    rawBody: wrongDevicePayload,
    signatureHeader: signWebhook(wrongDevicePayload, process.env.TEXTBEE_WEBHOOK_SECRET!, nowSec),
  });
  check(whWrongDev.statusCode === 403, '16. Wrong deviceId returns 403');

  const unmatchedPayload = JSON.stringify({
    webhookEvent: 'MESSAGE_SENT',
    smsBatchId: 'batch_does_not_exist',
    deviceId: 'dev_textbee_01',
    idempotencyKey: 'wh_ev_unmatched',
  });
  const whUnmatched = await handleTextBeeWebhookRequest({
    rawBody: unmatchedPayload,
    signatureHeader: signWebhook(unmatchedPayload, process.env.TEXTBEE_WEBHOOK_SECRET!, nowSec),
  });
  check(
    whUnmatched.statusCode === 200 && whUnmatched.body.unmatched === true,
    '17. Unmatched smsBatchId handled safely with 200 unmatched'
  );

  // =========================================================================
  // C. Polling tests (20-25)
  // =========================================================================
  console.log('\n[C] Polling Fallback Tests');
  for (let i = 1; i <= 12; i++) {
    await db.run(
      `INSERT INTO notification_deliveries (
        id, alert_id, field_id, recipient_principal_type, recipient_principal_id,
        recipient_farmer_id, recipient_role, channel, status,
        idempotency_key, provider_message_id, created_at, updated_at
      ) VALUES (?, NULL, 'fld_1', 'FARMER', 'f_admin_1', 'f_admin_1', 'OWNER', 'SMS', 'SENT', ?, ?, ?, ?)`,
      [`del_poll_${i}`, `k_poll_${i}`, `batch_poll_${i}`, nowIso, `2026-01-01T00:00:${String(i).padStart(2, '0')}Z`]
    );
  }

  let pollMethods: string[] = [];
  const pollRes = await reconcilePendingTextBeeDeliveries({
    limit: 20, // should still clamp to max 10
    transport: async (url, init) => {
      pollMethods.push(init.method);
      const batchId = url.split('/').pop()!;
      return {
        statusCode: 200,
        bodyText: JSON.stringify({
          data: {
            batch: { _id: batchId, status: 'completed', recipientCount: 1, deliveredCount: 1 },
            messages: [{ _id: `m_${batchId}`, status: 'delivered', deliveredAt: nowIso }],
          },
        }),
      };
    },
  });
  check(pollRes.checkedCount === 10 && pollRes.updatedCount === 10, '20 & 21. Reconciles pending deliveries capped at 10 per cycle');
  check(pollMethods.every((m) => m === 'GET'), '24. No SMS POST submission during reconciliation');

  // Remaining 2 pending rows (del_poll_11, del_poll_12): test 429 rate limit stops cycle
  const rateLimitRes = await reconcilePendingTextBeeDeliveries({
    limit: 10,
    transport: async () => ({
      statusCode: 429,
      bodyText: JSON.stringify({ message: 'Rate limit exceeded' }),
    }),
  });
  check(
    rateLimitRes.rateLimited === true && rateLimitRes.checkedCount === 1 && rateLimitRes.updatedCount === 0,
    '22 & 23. Terminal deliveries excluded and 429 rate limit halts cycle safely'
  );

  // Concurrent scheduler protection
  let releaseLock!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const firstRun = reconcilePendingTextBeeDeliveries({
    limit: 1,
    transport: async () => {
      await gate;
      return {
        statusCode: 200,
        bodyText: JSON.stringify({
          data: { batch: { status: 'completed', recipientCount: 1, deliveredCount: 1 }, messages: [{ status: 'delivered' }] },
        }),
      };
    },
  });
  const secondRun = await reconcilePendingTextBeeDeliveries({ limit: 1 });
  releaseLock();
  await firstRun;
  check(
    secondRun.skipped === true && secondRun.reason === 'ALREADY_RUNNING',
    '25. Concurrent scheduler execution is skipped safely'
  );

  // =========================================================================
  // D. Custom Template Tests (26-34)
  // =========================================================================
  console.log('\n[D] Custom SMS Template & Multilingual Tests');
  const fiveAlerts = [
    'LOW_SOIL_MOISTURE_CRITICAL',
    'EXCESSIVE_SOIL_MOISTURE',
    'SENSOR_OFFLINE',
    'IRRIGATION_SCHEDULE_DELAY',
    'IRRIGATION_EXECUTION_FAILURE',
  ] as const;
  for (let idx = 0; idx < fiveAlerts.length; idx++) {
    const alertType = fiveAlerts[idx];
    await db.run(
      `INSERT INTO notification_templates (
        id, name, farmer_id, field_id, alert_type, channel, language,
        body_template, enabled, created_at, updated_at
      ) VALUES (?, ?, 'f_admin_1', NULL, ?, 'SMS', 'en', ?, 1, ?, ?)`,
      [
        `tmpl_acct_${idx}`,
        `Acct ${alertType}`,
        alertType,
        'Hi {{farmer_name}}, {{field_name}} ({{crop_name}}) at {{alert_time}}',
        nowIso,
        nowIso,
      ]
    );
  }
  await db.run(
    `INSERT INTO notification_templates (
      id, name, farmer_id, field_id, alert_type, channel, language,
      body_template, enabled, created_at, updated_at
    ) VALUES ('tmpl_fld_override', 'Field Override', 'f_admin_1', 'fld_1', 'LOW_SOIL_MOISTURE_CRITICAL', 'SMS', 'en', 'FIELD OVERRIDE {{field_name}} moisture={{moisture}}%', 1, ?, ?)`,
    [nowIso, nowIso]
  );

  const acctResolved = await resolveNotificationTemplate({
    alert: {
      id: 'a1',
      field_id: 'fld_2',
      owner_id: 'f_admin_1',
      alert_type: 'IRRIGATION_SCHEDULE_DELAY',
      severity: 'WARNING',
      title: 't',
      message: 'm',
      triggered_at: nowIso,
      metadata_json: JSON.stringify({ scheduledTime: '06:00 AM' }),
    },
    channel: 'SMS',
    language: 'en',
  });
  check(acctResolved.sourceScope === 'ACCOUNT', '26 & 27. Account-level SMS template inheritance works');

  const fldResolved = await resolveNotificationTemplate({
    alert: {
      id: 'a2',
      field_id: 'fld_1',
      owner_id: 'f_admin_1',
      alert_type: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      title: 't',
      message: 'm',
      triggered_at: nowIso,
      metric_value: 14,
      threshold_value: 20,
    },
    channel: 'SMS',
    language: 'en',
  });
  check(fldResolved.sourceScope === 'FIELD', '28. Field-level SMS template overrides account-level');

  const langFallback = await resolveNotificationTemplate({
    alert: {
      id: 'a3',
      field_id: 'fld_1',
      owner_id: 'f_admin_1',
      alert_type: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      title: 't',
      message: 'm',
      triggered_at: nowIso,
      metric_value: 14,
      threshold_value: 20,
    },
    channel: 'SMS',
    language: 'kn',
  });
  check(
    langFallback.fallbackUsed === true && langFallback.resolvedLanguage === 'en',
    '29. Missing Kannada template falls back cleanly to English'
  );

  const badVarErrors = validateTemplateVariables('SENSOR_OFFLINE', 'Alert {{moisture}} {{process.env}}');
  check(badVarErrors.length > 0, '30. Unsupported placeholders & expressions are rejected');

  const renderedVars = renderNotificationTemplate(
    {
      id: 't_vars',
      farmerId: 'f_admin_1',
      fieldId: 'fld_1',
      alertType: 'IRRIGATION_EXECUTION_FAILURE',
      channel: 'SMS',
      language: 'hi',
      subjectTemplate: null,
      titleTemplate: null,
      bodyTemplate: 'किसान {{farmer_name}} खेत {{field_name}} फसल {{crop_name}} समय {{alert_time}} स्थिति {{irrigation_status}}',
      enabled: true,
      createdBy: 'f_admin_1',
      updatedBy: 'f_admin_1',
      createdAt: nowIso,
      updatedAt: nowIso,
    },
    {
      farmer_name: 'Ramesh',
      field_name: 'Plot North',
      crop_name: 'Wheat',
      alert_time: '10:00 AM',
      irrigation_status: null, // missing variable -> intentional 'Unavailable', never 'null'
    }
  );
  check(
    renderedVars.body.includes('Ramesh') &&
      renderedVars.body.includes('Unavailable') &&
      !renderedVars.body.includes('null') &&
      !renderedVars.body.includes('undefined'),
    '31 & 32. Dynamic variables render safely and missing variables become Unavailable'
  );

  await db.run(`UPDATE notification_templates SET enabled = 0 WHERE id = 'tmpl_fld_override'`);
  const disabledFallback = await resolveNotificationTemplate({
    alert: {
      id: 'a4',
      field_id: 'fld_1',
      owner_id: 'f_admin_1',
      alert_type: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      title: 't',
      message: 'm',
      triggered_at: nowIso,
      metric_value: 14,
      threshold_value: 20,
    },
    channel: 'SMS',
    language: 'en',
  });
  check(disabledFallback.sourceScope === 'ACCOUNT', '33. Disabled field template falls back to account template');

  const signedAdmin = signJwt({
    sub: 'f_admin_1',
    username: 'admin1',
    name: 'Admin',
    phone: '+919876543210',
    email: 'admin1@example.com',
  });
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at, created_at) VALUES (?, 'f_admin_1', ?, ?)`,
    [signedAdmin.token, signedAdmin.expiresAt, nowIso]
  );
  const adminToken = signedAdmin.token;
  const previewHttp = await previewRoute.POST(
    new NextRequest('http://localhost/api/notification-templates/preview', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: 'Preview SMS',
        scope: 'ACCOUNT',
        alertType: 'IRRIGATION_SCHEDULE_DELAY',
        channel: 'SMS',
        language: 'ta',
        bodyTemplate: 'வயல் {{field_name}} நேரம் {{scheduled_time}}',
      }),
    })
  );
  const previewJson = await previewHttp.json();
  check(
    previewHttp.status === 200 &&
      previewJson.preview?.language === 'ta' &&
      previewJson.preview?.smsSegments?.encoding === 'UCS-2',
    '34. Preview returns rendered body, language, and SMS segment estimate',
    `status=${previewHttp.status} body=${JSON.stringify(previewJson)}`
  );

  // =========================================================================
  // E. Custom SMS Composer Tests (35-46)
  // =========================================================================
  console.log('\n[E] Admin Custom SMS Composer Tests');
  const gsm160 = estimateSmsSegments('A'.repeat(160));
  const gsm161 = estimateSmsSegments('A'.repeat(161));
  const ucs70 = estimateSmsSegments('ந'.repeat(70));
  const ucs71 = estimateSmsSegments('ந'.repeat(71));
  check(gsm160.encoding === 'GSM-7' && gsm160.segmentCount === 1 && gsm160.remainingCapacity === 0, '39. GSM-7 single segment & remaining capacity accurate');
  check(ucs70.encoding === 'UCS-2' && ucs70.segmentCount === 1, '40. UCS-2 encoding accurate');
  check(gsm161.segmentCount === 2 && ucs71.segmentCount === 2, '41. Multipart segment calculation accurate');

  const unauthCustom = await sendAdminCustomSms({
    farmer: { id: 'f_viewer_1', username: 'viewer1' },
    message: 'Test',
    confirmed: true,
  });
  check(unauthCustom.statusCode === 403, '36. Non-admin custom SMS rejected (403)');

  const noConfirmCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: 'Test',
    confirmed: false,
  });
  check(noConfirmCustom.statusCode === 400, '42. Missing explicit confirmation rejected (400)');

  const emptyMsgCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: '   ',
    confirmed: true,
  });
  check(emptyMsgCustom.statusCode === 400, '38. Empty custom SMS rejected (400)');

  const recipLockCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: 'Hello',
    confirmed: true,
    requestedRecipient: '+919999900000',
  });
  check(recipLockCustom.statusCode === 403, '37. Arbitrary recipient override rejected (403)');

  const noConsentCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: 'Hello',
    confirmed: true,
  });
  check(noConsentCustom.statusCode === 403, '43. SMS consent required before sending (403)');

  // Grant SMS consent for admin
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
      quiet_hours_enabled, timezone, sms_consent_at, created_at, updated_at
    ) VALUES ('np_admin', 'f_admin_1', NULL, 'FARMER', 'f_admin_1', 'farmer:f_admin_1:account', 1, 1, 1, 'WARNING', 0, 0, 'Asia/Kolkata', ?, ?, ?)`,
    [nowIso, nowIso, nowIso]
  );

  // Test suppression enforcement
  await suppressDestination({
    channel: 'SMS',
    destination: process.env.ADMIN_TEST_PHONE!,
    reason: 'USER_OPT_OUT',
    sourceProvider: 'sasyam',
  });
  const suppressedCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: 'Hello',
    confirmed: true,
  });
  check(suppressedCustom.statusCode === 403, '44. Suppressed destination rejected (403)');
  await liftDestinationSuppression({
    channel: 'SMS',
    destination: process.env.ADMIN_TEST_PHONE!,
  });
  await db.run(`DELETE FROM notification_suppressions`);

  let sendPostCount = 0;
  const mockSendTransport = async () => {
    sendPostCount += 1;
    return {
      statusCode: 200,
      bodyText: JSON.stringify({
        data: { smsBatchId: 'batch_custom_999', status: 'queued' },
      }),
    };
  };

  const okCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: 'Admin custom alert test',
    confirmed: true,
    idempotencyKey: 'custom_idemp_1',
    transport: mockSendTransport,
  });
  const persistedCustom = await db.get<any>(
    `SELECT provider_message_id, status FROM notification_deliveries WHERE id = ?`,
    [okCustom.body.deliveryId]
  );
  check(
    okCustom.statusCode === 200 &&
      okCustom.body.smsBatchId === 'batch_custom_999' &&
      persistedCustom?.provider_message_id === 'batch_custom_999',
    '35 & 46. Admin custom SMS sends via TextBee and persists smsBatchId',
    `status=${okCustom.statusCode} body=${JSON.stringify(okCustom.body)} persisted=${JSON.stringify(persistedCustom)}`
  );

  const dupCustom = await sendAdminCustomSms({
    farmer: { id: 'f_admin_1', username: 'admin1' },
    message: 'Admin custom alert test',
    confirmed: true,
    idempotencyKey: 'custom_idemp_1',
    transport: mockSendTransport,
  });
  check(
    dupCustom.statusCode === 200 && dupCustom.body.duplicate === true && sendPostCount === 1,
    '45. Duplicate custom SMS submission prevented by idempotencyKey',
    `status=${dupCustom.statusCode} body=${JSON.stringify(dupCustom.body)} sendPostCount=${sendPostCount}`
  );

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
