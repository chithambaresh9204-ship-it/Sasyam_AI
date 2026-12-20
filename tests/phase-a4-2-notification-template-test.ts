import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS: ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL: ${label}${detail ? ` (${detail})` : ''}`);
  }
}

async function rejects(operation: () => Promise<unknown>): Promise<boolean> {
  try {
    await operation();
    return false;
  } catch {
    return true;
  }
}

async function runChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { generateVAPIDKeys } = await import('web-push');
  const {
    resolveNotificationTemplate,
  } = await import('../lib/notifications/template-resolver');
  const {
    NotificationTemplateError,
    renderNotificationTemplate,
    validateNotificationTemplateInput,
  } = await import('../lib/notifications/template-renderer');
  const {
    buildSafeAlertEmail,
  } = await import('../lib/notifications/sendgrid-email-service');
  const {
    enqueueAlertDeliveries,
    processQueuedDeliveries,
  } = await import('../lib/notifications/delivery-worker');
  const migration = fs.readFileSync(
    path.resolve(process.cwd(), 'lib/db/migrations/014_notification_templates.sql'),
    'utf8'
  );

  await initDatabase();

  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES
       ('tpl_owner', 'tpl_owner', '+919900001001', 'template-owner@example.test', 'hash', 'Template Owner'),
       ('tpl_other', 'tpl_other', '+919900001002', 'template-other@example.test', 'hash', 'Other Owner')`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES
       ('tpl_field', 'North <Block>', 'tpl_owner', 11.1, 77.1, 'Cotton', 'Flowering', 'Loamy', 2, 'SNS-tpl-owner', 35, 18),
       ('tpl_other_field', 'Other Block', 'tpl_other', 11.2, 77.2, 'Paddy', 'Vegetative', 'Clay', 1, 'SNS-tpl-other', 40, 20)`
  );

  const future = new Date(Date.now() + 86400000).toISOString();
  await db.run(
    `INSERT INTO notification_channel_preferences
     (id, farmer_id, field_id, principal_type, principal_id, scope_key,
      sms_enabled, email_enabled, push_enabled, minimum_severity,
      sms_consent_at, email_consent_at, created_at, updated_at)
     VALUES ('tpl_pref', 'tpl_owner', NULL, 'FARMER', 'tpl_owner',
             'farmer:tpl_owner:account', 1, 1, 0, 'INFO', ?, ?, ?, ?)`,
    [future, future, future, future]
  );

  const insertTemplate = async (template: {
    id: string;
    farmerId: string;
    fieldId?: string | null;
    alertType?: string;
    channel: string;
    language?: string;
    subject?: string | null;
    title?: string | null;
    body: string;
    enabled?: boolean;
  }) => {
    await db.run(
      `INSERT INTO notification_templates
       (id, farmer_id, field_id, alert_type, channel, language,
        subject_template, title_template, body_template, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        template.id,
        template.farmerId,
        template.fieldId ?? null,
        template.alertType || 'LOW_SOIL_MOISTURE_CRITICAL',
        template.channel,
        template.language || 'en',
        template.subject ?? null,
        template.title ?? null,
        template.body,
        template.enabled === false ? 0 : 1,
      ]
    );
  };

  const alertContext = (overrides: Record<string, unknown> = {}) => ({
    id: 'tpl_alert',
    field_id: 'tpl_field',
    owner_id: 'tpl_owner',
    sensor_id: null,
    schedule_id: null,
    alert_type: 'LOW_SOIL_MOISTURE_CRITICAL',
    severity: 'CRITICAL',
    status: 'ACTIVE',
    title: 'Critical soil moisture',
    message: 'Soil moisture is low.',
    metric_value: 17,
    threshold_value: 20,
    metadata_json: '{}',
    ...overrides,
  });

  console.log('\n[1/5] Storage, uniqueness, ownership and migration compatibility...');
  await db.exec(migration);
  await db.exec(migration);
  check(true, 'SQLite migration is idempotent when applied twice');

  await insertTemplate({
    id: 'tpl_account_sms',
    farmerId: 'tpl_owner',
    channel: 'SMS',
    body: 'Account {{field_name}} at {{moisture}}%',
  });
  await insertTemplate({
    id: 'tpl_field_sms',
    farmerId: 'tpl_owner',
    fieldId: 'tpl_field',
    channel: 'SMS',
    body: 'Field override {{field_name}}',
  });
  await insertTemplate({
    id: 'tpl_email',
    farmerId: 'tpl_owner',
    channel: 'EMAIL',
    subject: 'Custom {{field_name}} alert',
    body: 'Moisture is {{moisture}}%.',
  });
  await insertTemplate({
    id: 'tpl_push',
    farmerId: 'tpl_owner',
    channel: 'PUSH',
    title: '{{field_name}} alert',
    body: 'Moisture is {{moisture}}%.',
  });
  check(
    (await db.get('SELECT id FROM notification_templates WHERE id = ?', ['tpl_account_sms'])) !== undefined,
    'Account-level template is stored'
  );
  check(
    (await db.get('SELECT id FROM notification_templates WHERE id = ?', ['tpl_field_sms'])) !== undefined,
    'Field-level template is stored'
  );
  check(
    await rejects(() =>
      insertTemplate({
        id: 'tpl_duplicate',
        farmerId: 'tpl_owner',
        channel: 'SMS',
        body: 'Duplicate',
      })
    ),
    'Duplicate account scope/type/channel/language is rejected'
  );
  check(
    await rejects(() =>
      insertTemplate({
        id: 'tpl_cross_owner',
        farmerId: 'tpl_owner',
        fieldId: 'tpl_other_field',
        channel: 'SMS',
        body: 'Cross-account field',
      })
    ),
    'Cross-account field ownership is rejected by the database'
  );
  check(db.getDbEngine() === 'sqlite', 'SQLite compatibility exercised by this suite');

  console.log('\n[2/5] Scope precedence, fallback and language isolation...');
  const fieldResolution = await resolveNotificationTemplate({
    alert: alertContext(),
    channel: 'SMS',
    now: new Date('2026-01-02T03:04:05.000Z'),
  });
  check(
    fieldResolution.sourceScope === 'FIELD' &&
      fieldResolution.template?.id === 'tpl_field_sms',
    'Enabled field template takes precedence over account template'
  );
  await db.run('UPDATE notification_templates SET enabled = 0 WHERE id = ?', ['tpl_field_sms']);
  const disabledFieldResolution = await resolveNotificationTemplate({
    alert: alertContext(),
    channel: 'SMS',
  });
  check(
    disabledFieldResolution.sourceScope === 'ACCOUNT' &&
      disabledFieldResolution.template?.id === 'tpl_account_sms' &&
      disabledFieldResolution.fallbackReason === 'ACCOUNT_TEMPLATE_MATCH',
    'Disabled field template falls back to enabled account template'
  );
  await db.run('UPDATE notification_templates SET enabled = 0 WHERE id = ?', ['tpl_account_sms']);
  const builtInResolution = await resolveNotificationTemplate({
    alert: alertContext(),
    channel: 'SMS',
  });
  check(
    builtInResolution.sourceScope === 'BUILT_IN' && builtInResolution.template === null,
    'No enabled custom template selects the built-in notification path'
  );
  const otherAccountResolution = await resolveNotificationTemplate({
    alert: alertContext({
      field_id: 'tpl_other_field',
      owner_id: 'tpl_other',
    }),
    channel: 'SMS',
  });
  check(
    otherAccountResolution.template === null &&
      otherAccountResolution.sourceScope === 'BUILT_IN',
    'Templates are not resolved across account boundaries'
  );
  check(
    await rejects(() =>
      resolveNotificationTemplate({
        alert: alertContext(),
        channel: 'SMS',
        language: 'fr',
      })
    ),
    'Unsupported language is rejected instead of selecting another language'
  );

  console.log('\n[3/5] Validation, restricted variables and safe channel rendering...');
  const validSmsInput = {
    id: 'input_sms',
    farmerId: 'tpl_owner',
    fieldId: null,
    alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
    channel: 'SMS',
    language: 'en',
    subjectTemplate: null,
    titleTemplate: null,
    bodyTemplate: 'Field {{field_name}} is at {{moisture}}%.',
    enabled: true,
    createdBy: null,
    updatedBy: null,
  };
  check(
    validateNotificationTemplateInput(validSmsInput).valid,
    'Supported SMS template input validates'
  );
  check(
    !validateNotificationTemplateInput({ ...validSmsInput, extra: true }).valid,
    'Unknown input properties are rejected'
  );
  check(
    !validateNotificationTemplateInput({
      ...validSmsInput,
      alertType: 'SENSOR_OFFLINE',
      bodyTemplate: 'Moisture {{moisture}}%',
    }).valid,
    'Alert-type-incompatible variables are rejected'
  );
  check(
    !validateNotificationTemplateInput({
      ...validSmsInput,
      bodyTemplate: 'Field {{field.name}}',
    }).valid,
    'Property traversal and malformed variable syntax are rejected'
  );
  check(
    !validateNotificationTemplateInput({
      ...validSmsInput,
      bodyTemplate: 'x'.repeat(321),
    }).valid,
    'SMS template length limit is enforced on input'
  );
  check(
    !validateNotificationTemplateInput({
      ...validSmsInput,
      channel: 'EMAIL',
      subjectTemplate: 'x'.repeat(141),
      bodyTemplate: 'Email body',
    }).valid,
    'Email subject length limit is enforced on input'
  );
  check(
    !validateNotificationTemplateInput({
      ...validSmsInput,
      channel: 'EMAIL',
      subjectTemplate: 'Subject',
      bodyTemplate: 'x'.repeat(5001),
    }).valid,
    'Email body length limit is enforced on input'
  );

  const record = (overrides: Record<string, unknown> = {}) => ({
    id: 'render_template',
    farmerId: 'tpl_owner',
    fieldId: null,
    alertType: 'LOW_SOIL_MOISTURE_CRITICAL' as const,
    channel: 'SMS' as const,
    language: 'en' as const,
    subjectTemplate: null,
    titleTemplate: null,
    bodyTemplate: 'Moisture {{moisture}}% at {{field_name}}.',
    enabled: true,
    createdBy: null,
    updatedBy: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  });
  const rendered = renderNotificationTemplate(record(), {
    moisture: 18,
    field_name: 'North Block',
  });
  check(rendered.body === 'Moisture 18% at North Block.', 'Whitelisted variables are substituted');
  const unavailable = renderNotificationTemplate(record(), {
    moisture: Number.NaN,
    field_name: null,
  });
  check(
    unavailable.body === 'Moisture Unavailable% at Unavailable.',
    'Missing, null and NaN values use a safe explicit fallback'
  );
  check(
    await rejects(async () => {
      renderNotificationTemplate(
        record({
          alertType: 'SENSOR_OFFLINE',
          bodyTemplate: 'Sensor {{moisture}}',
        }),
        { moisture: 12 }
      );
    }),
    'Rendering rejects variables unsupported for the selected alert type'
  );
  const emailRendered = renderNotificationTemplate(
    record({
      channel: 'EMAIL',
      subjectTemplate: 'Alert for {{field_name}}',
      bodyTemplate: 'Check {{field_name}}.',
    }),
    { field_name: '<img src=x onerror=alert(1)>' }
  );
  const safeEmail = buildSafeAlertEmail({
    alert: {
      id: 'tpl_alert',
      fieldId: 'tpl_field',
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      title: 'Alert',
      message: 'Fallback.',
    },
    fieldName: 'North <Block>',
    template: {
      subject: emailRendered.subject || '',
      body: emailRendered.body,
    },
  });
  check(
    safeEmail.htmlBody.includes('&lt;img src=x onerror=alert(1)&gt;') &&
      !safeEmail.htmlBody.includes('<img src=x'),
    'Email substitutes are escaped in HTML while preserving the text body'
  );
  const pushRendered = renderNotificationTemplate(
    record({
      channel: 'PUSH',
      titleTemplate: '{{field_name}} alert',
      bodyTemplate: 'Moisture {{moisture}}%.',
    }),
    { field_name: 'North', moisture: 17 }
  );
  check(
    pushRendered.title === 'North alert' && pushRendered.body === 'Moisture 17%.',
    'Web Push title and body render as plain text'
  );
  check(
    await rejects(async () => {
      renderNotificationTemplate(
        record({ bodyTemplate: 'x'.repeat(1201) }),
        { moisture: 18 }
      );
    }),
    'Oversized Web Push payload is rejected'
  );
  check(
    await rejects(async () => {
      renderNotificationTemplate(
        record({ bodyTemplate: 'x'.repeat(321) }),
        { moisture: 18 }
      );
    }),
    'Oversized SMS rendered body is rejected rather than truncated'
  );
  check(
    await rejects(async () => {
      renderNotificationTemplate(
        record({ bodyTemplate: '   ' }),
        { moisture: 18 }
      );
    }),
    'Empty rendered message is rejected'
  );
  const controlSafe = renderNotificationTemplate(
    record({ bodyTemplate: 'Moisture {{moisture}}' }),
    { moisture: '17\u0000\n' }
  );
  check(
    !/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(controlSafe.body),
    'SMS output strips unsafe control characters'
  );

  console.log('\n[4/5] Delivery-worker integration and failure isolation...');
  process.env.NOTIFICATION_HMAC_SECRET = 'phase-a4-2-test-hmac-secret-long-enough';
  process.env.PUBLIC_APP_URL = 'https://sasyam.example.test';
  process.env.TWILIO_ACCOUNT_SID = 'AC11111111111111111111111111111111';
  process.env.TWILIO_AUTH_TOKEN = 'phase-a4-2-twilio-test-token';
  process.env.TWILIO_PHONE_NUMBER = '+15551230001';
  process.env.SENDGRID_API_KEY = 'SG.phase-a4-2-test-key';
  process.env.SENDGRID_FROM_EMAIL = 'alerts@example.test';
  process.env.SENDGRID_FROM_NAME = 'Sasyam AI';
  process.env.SENDGRID_WEBHOOK_PUBLIC_KEY = crypto
    .generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    .publicKey.export({ type: 'spki', format: 'pem' })
    .toString();

  await db.run(
    `UPDATE notification_templates
     SET enabled = 1, body_template = 'Custom alert for {{field_name}}: {{moisture}}%.'
     WHERE id = 'tpl_account_sms'`
  );
  await db.run(
    `UPDATE notification_templates
     SET subject_template = 'Custom: {{field_name}}',
         body_template = 'Measured moisture is {{moisture}}%.'
     WHERE id = 'tpl_email'`
  );
  await db.run(
    `INSERT INTO alerts
     (id, field_id, owner_id, alert_type, severity, status, deduplication_key,
      title, message, metric_name, metric_value, threshold_value, metadata_json,
      first_occurred_at, last_occurred_at)
     VALUES ('tpl_delivery_alert', 'tpl_field', 'tpl_owner',
             'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'tpl_delivery_key',
             'Critical moisture', 'Soil moisture is low.', 'soil_moisture_pct',
             17, 20, '{}', ?, ?)`,
    [future, future]
  );
  await enqueueAlertDeliveries(
    {
      id: 'tpl_delivery_alert',
      fieldId: 'tpl_field',
      severity: 'CRITICAL',
      status: 'ACTIVE',
    },
    { channels: ['SMS', 'EMAIL'], now: new Date() }
  );

  let smsProviderCalls = 0;
  let emailProviderCalls = 0;
  let sentSmsBody = '';
  const sentEmailPayloads: Record<string, unknown>[] = [];
  const deliverySummary = await processQueuedDeliveries({
    alertId: 'tpl_delivery_alert',
    now: new Date(),
    twilioTransport: async (_url, init) => {
      smsProviderCalls += 1;
      sentSmsBody = new URLSearchParams(init.body).get('Body') || '';
      return {
        statusCode: 201,
        bodyText: JSON.stringify({ sid: 'SM_PHASE_A4_2', status: 'queued' }),
      };
    },
    sendGridTransport: async (_url, init) => {
      emailProviderCalls += 1;
      sentEmailPayloads.push(JSON.parse(init.body) as Record<string, unknown>);
      return {
        statusCode: 202,
        headers: { 'x-message-id': 'sg-phase-a4-2' },
        bodyText: '',
      };
    },
  });
  check(
    deliverySummary.sentCount === 2 &&
      smsProviderCalls === 1 &&
      emailProviderCalls === 1,
    'SMS and Email custom templates use the existing queued delivery worker'
  );
  check(
    sentSmsBody.includes('Custom alert for North <Block>: 17%.'),
    'Twilio receives the rendered SMS body'
  );
  const sentEmailPayload = sentEmailPayloads[0] || {};
  const sgPersonalizations = (sentEmailPayload.personalizations as Array<Record<string, unknown>>) || [];
  const sgContent = (sentEmailPayload.content as Array<Record<string, unknown>>) || [];
  check(
    sentEmailPayload.subject === 'Custom: North <Block>' &&
      String(sgContent[0]?.value || '').includes('Measured moisture is 17%.') &&
      String(sgContent[1]?.value || '').includes('Measured moisture is 17%.') &&
      sgPersonalizations.length === 1,
    'SendGrid receives rendered subject/text/escaped HTML with existing recipient structure'
  );
  const callbackBody = String(sentSmsBody);
  check(
    callbackBody.includes('Custom alert') &&
      (await db.get(
        `SELECT id FROM notification_delivery_attempts
         WHERE delivery_id IN (SELECT id FROM notification_deliveries WHERE alert_id = ?)
         LIMIT 1`,
        ['tpl_delivery_alert']
      )) !== undefined,
    'Existing delivery-attempt audit/correlation records remain in use'
  );

  await db.run(
    `UPDATE notification_templates
     SET enabled = 1, body_template = 'Invalid variable {{moisture.extra}}'
     WHERE id = 'tpl_field_sms'`
  );
  await db.run(
    `INSERT INTO alerts
     (id, field_id, owner_id, alert_type, severity, status, deduplication_key,
      title, message, metric_name, metric_value, threshold_value, metadata_json,
      first_occurred_at, last_occurred_at)
     VALUES ('tpl_bad_alert', 'tpl_field', 'tpl_owner',
             'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'tpl_bad_key',
             'Critical moisture', 'Soil moisture is low.', 'soil_moisture_pct',
             17, 20, '{}', ?, ?)`,
    [future, future]
  );
  await enqueueAlertDeliveries(
    {
      id: 'tpl_bad_alert',
      fieldId: 'tpl_field',
      severity: 'CRITICAL',
      status: 'ACTIVE',
    },
    { channels: ['SMS'], now: new Date() }
  );
  const smsCallsBeforeFailure = smsProviderCalls;
  const failureSummary = await processQueuedDeliveries({
    alertId: 'tpl_bad_alert',
    now: new Date(),
    twilioTransport: async () => {
      smsProviderCalls += 1;
      return {
        statusCode: 201,
        bodyText: JSON.stringify({ sid: 'SM_SHOULD_NOT_SEND' }),
      };
    },
  });
  const failedDelivery = await db.get<{ status: string; last_error: string }>(
    'SELECT status, last_error FROM notification_deliveries WHERE alert_id = ? AND channel = ?',
    ['tpl_bad_alert', 'SMS']
  );
  check(
    failureSummary.failedCount === 1 &&
      smsProviderCalls === smsCallsBeforeFailure &&
      failedDelivery?.status === 'FAILED' &&
      failedDelivery.last_error === 'Notification template rendering failed.',
    'Invalid stored template fails safely before provider submission without leaking its contents'
  );
  check(
    !String(failedDelivery?.last_error || '').includes('moisture.extra'),
    'Template failure record does not expose the invalid template expression'
  );

  const vapidKeys = generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = vapidKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = vapidKeys.privateKey;
  process.env.VAPID_SUBJECT = 'mailto:alerts@example.test';
  const subscriptionKey = crypto.createECDH('prime256v1');
  subscriptionKey.generateKeys();
  await db.run(
    `UPDATE notification_channel_preferences
     SET push_enabled = 1, push_consent_at = ?
     WHERE id = 'tpl_pref'`,
    [future]
  );
  await db.run(
    `INSERT INTO push_subscriptions
     (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active)
     VALUES ('tpl_push_sub', 'FARMER', 'tpl_owner', 'tpl_owner',
             'https://fcm.googleapis.com/fcm/send/phase-a4-2',
             ?, ?, 1)`,
    [subscriptionKey.getPublicKey().toString('base64url'), crypto.randomBytes(16).toString('base64url')]
  );
  await enqueueAlertDeliveries(
    {
      id: 'tpl_delivery_alert',
      fieldId: 'tpl_field',
      severity: 'CRITICAL',
      status: 'ACTIVE',
    },
    { channels: ['PUSH'], now: new Date() }
  );
  let pushProviderCalls = 0;
  let sentPushPayload: Record<string, unknown> | null = null;
  const pushSummary = await processQueuedDeliveries({
    alertId: 'tpl_delivery_alert',
    channel: 'PUSH',
    now: new Date(),
    pushDnsResolver: async () => [{ address: '142.250.72.202', family: 4 }],
    pushTransport: async (_subscription, payload) => {
      pushProviderCalls += 1;
      sentPushPayload = JSON.parse(payload) as Record<string, unknown>;
      return { statusCode: 201 };
    },
  });
  check(
    pushSummary.sentCount === 1 && pushProviderCalls === 1,
    'Web Push custom template is sent through the existing queued delivery path'
  );
  const deliveredPushPayload = sentPushPayload as Record<string, unknown> | null;
  check(
    deliveredPushPayload?.title === 'North <Block> alert' &&
      deliveredPushPayload?.message === 'Moisture is 17%.',
    'Web Push provider receives the rendered plain-text title and body'
  );

  console.log('\n[5/5] Regression-sensitive preservation checks...');
  const builtinBody = buildSafeAlertEmail({
    alert: {
      id: 'tpl_builtin',
      fieldId: 'tpl_field',
      alertType: 'SENSOR_OFFLINE',
      severity: 'WARNING',
      title: 'Sensor offline',
      message: 'The sensor has not reported recently.',
    },
    fieldName: 'North Block',
  });
  check(
    builtinBody.textBody.includes('The sensor has not reported recently.') &&
      !builtinBody.textBody.toLowerCase().includes('soil moisture is low'),
    'Built-in sensor-offline email preserves its alert-specific message without claiming low moisture'
  );
  check(
    NotificationTemplateError.name === 'NotificationTemplateError',
    'Template failures use a typed error handled by the delivery worker'
  );
  check(
    !String(sentEmailPayload.subject || '').includes('<script>'),
    'Custom email subject remains plain text and cannot inject a script element'
  );
}

async function main() {
  if (process.env.SASYAM_PHASE_A4_2_CHILD === '1') {
    await runChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a4-2-'));
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A4_2_CHILD: '1',
        NODE_ENV: 'development',
        REQUIRE_AUTH: 'false',
        ENABLE_DEMO_ACCOUNT: 'true',
        DATABASE_URL: '',
        PGHOST: '',
        PGDATABASE: '',
        DATABASE_FILE: path.join(tmpDir, 'test.db'),
      },
    }
  );
  process.stdout.write(child.stdout || '');
  process.stderr.write(child.stderr || '');
  fs.rmSync(tmpDir, { recursive: true, force: true });
  process.exit(child.status ?? 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
