import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sqlite3 from 'sqlite3';
import type { NotificationTemplateRecord } from '../lib/db/types';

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

async function rejects(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch {
    return true;
  }
}

async function runSqliteSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const {
    estimateSmsSegments,
    resolveNotificationLanguage,
    SUPPORTED_TEMPLATE_LANGUAGES,
  } = await import('../lib/notifications/language');
  const {
    renderNotificationTemplate,
    validateNotificationTemplateInput,
  } = await import('../lib/notifications/template-renderer');
  const { resolveNotificationTemplate } = await import('../lib/notifications/template-resolver');
  const { resolveFieldNotificationRecipients } = await import('../lib/notifications/recipient-resolver');
  const { buildSafeAlertEmail } = await import('../lib/notifications/sendgrid-email-service');
  const { enqueueAlertDeliveries, processQueuedDeliveries } = await import('../lib/notifications/delivery-worker');

  // 0. Pre-seed legacy pre-016 notification_templates table in SQLite to verify data-preserving rebuild
  await db.exec(`
    CREATE TABLE farmers (
      id VARCHAR(64) PRIMARY KEY,
      username VARCHAR(64) NOT NULL UNIQUE,
      phone VARCHAR(32) NOT NULL UNIQUE,
      email VARCHAR(128) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name VARCHAR(128) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE fields (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      farmer_id VARCHAR(64) NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      crop_type VARCHAR(64) NOT NULL,
      crop_stage VARCHAR(64) NOT NULL,
      soil_type VARCHAR(64) NOT NULL,
      area_acres REAL NOT NULL,
      sensor_id VARCHAR(64)
    );
    CREATE UNIQUE INDEX idx_fields_id_farmer_unique ON fields(id, farmer_id);
    CREATE TABLE notification_templates (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(96) NOT NULL DEFAULT 'Existing notification template' CHECK (length(trim(name)) BETWEEN 1 AND 96),
      farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
      field_id VARCHAR(64),
      alert_type VARCHAR(64) NOT NULL CHECK (alert_type IN (
        'LOW_SOIL_MOISTURE_CRITICAL', 'LOW_SOIL_MOISTURE_WARNING', 'EXCESSIVE_SOIL_MOISTURE',
        'SENSOR_OFFLINE', 'IRRIGATION_SCHEDULE_DELAY', 'IRRIGATION_EXECUTION_FAILURE'
      )),
      channel VARCHAR(16) NOT NULL CHECK (channel IN ('SMS', 'EMAIL', 'PUSH')),
      language VARCHAR(16) NOT NULL CHECK (language IN ('en')),
      subject_template TEXT,
      title_template TEXT,
      body_template TEXT NOT NULL CHECK (length(trim(body_template)) > 0),
      enabled INTEGER NOT NULL DEFAULT 1,
      created_by VARCHAR(64),
      updated_by VARCHAR(64),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO farmers (id, username, phone, email, password_hash, name)
    VALUES ('frm_44a_legacy', 'legacy44a', '+919876590001', 'legacy44a@example.com', 'h', 'Legacy Owner');
    INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres)
    VALUES ('fld_44a_legacy', 'Legacy Field', 'frm_44a_legacy', 11.0, 77.0, 'Paddy', 'Vegetative', 'Clay', 2.0);
    INSERT INTO notification_templates (id, name, farmer_id, field_id, alert_type, channel, language, body_template, enabled)
    VALUES ('tpl_legacy_en', 'Legacy EN SMS', 'frm_44a_legacy', NULL, 'LOW_SOIL_MOISTURE_CRITICAL', 'SMS', 'en', 'Legacy EN {{moisture}}%', 1);
  `);

  await initDatabase();
  // Run initDatabase a second time to verify SQLite idempotency
  await initDatabase();

  const preservedLegacy = await db.get<any>(
    'SELECT * FROM notification_templates WHERE id = ?',
    ['tpl_legacy_en']
  );
  check(
    preservedLegacy?.name === 'Legacy EN SMS' &&
      preservedLegacy?.body_template === 'Legacy EN {{moisture}}%' &&
      preservedLegacy?.language === 'en',
    '1. Migration 016 SQLite table rebuild is idempotent and preserves existing English template rows'
  );

  // Seed Tamil & Manager test accounts
  const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name, preferred_language)
     VALUES
     ('frm_44a_owner', 'owner44a', '+919876590010', 'owner44a@example.com', 'h', 'Selvam', 'en'),
     ('frm_44a_mgr',   'mgr44a',   '+919876590011', 'mgr44a@example.com',   'h', 'Kavitha', 'ta')`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id)
     VALUES ('fld_44a_1', 'Cauvery <Plot>', 'frm_44a_owner', 11.1, 77.1, 'Paddy', 'Vegetative', 'Clay', 3.0, 'SNS-44A-1')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_name, member_phone, member_email, role, field_ids, status)
     VALUES ('mem_44a_mgr', 'frm_44a_owner', 'Kavitha', '+919876590011', 'mgr44a@example.com', 'MANAGER', '["fld_44a_1"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO account_alert_configs (id, farmer_id, default_notification_language)
     VALUES ('aac_44a', 'frm_44a_owner', 'ta')`
  );

  // Explicit preferences for Owner (explicit 'en' override on channel pref) and Manager (explicit 'ta' on farmer)
  await db.run(
    `INSERT INTO notification_channel_preferences
       (id, farmer_id, field_id, principal_type, principal_id, scope_key, sms_enabled, email_enabled, push_enabled, minimum_severity, sms_consent_at, email_consent_at, push_consent_at, preferred_language, created_at, updated_at)
     VALUES
       ('pref_44a_owner', 'frm_44a_owner', NULL, 'FARMER', 'frm_44a_owner', 'farmer:frm_44a_owner:account', 1, 1, 0, 'WARNING', ?, ?, NULL, 'en', ?, ?),
       ('pref_44a_mgr',   'frm_44a_mgr',   NULL, 'FARMER', 'frm_44a_mgr',   'farmer:frm_44a_mgr:account',   1, 1, 1, 'WARNING', ?, ?, ?,    NULL, ?, ?)`,
    [futureIso, futureIso, futureIso, futureIso, futureIso, futureIso, futureIso, futureIso, futureIso]
  );

  console.log('\n[1/5] Language preference resolution & supported languages...');
  {
    check(
      SUPPORTED_TEMPLATE_LANGUAGES.includes('en') && SUPPORTED_TEMPLATE_LANGUAGES.includes('ta'),
      '2. SUPPORTED_TEMPLATE_LANGUAGES includes en and ta'
    );

    const r1 = resolveNotificationLanguage({
      recipientPreferredLanguage: 'ta',
      accountDefaultLanguage: 'en',
    });
    const r2 = resolveNotificationLanguage({
      recipientPreferredLanguage: null,
      accountDefaultLanguage: 'ta',
    });
    const r3 = resolveNotificationLanguage({
      recipientPreferredLanguage: null,
      accountDefaultLanguage: null,
    });
    check(
      r1.language === 'ta' && r1.source === 'RECIPIENT_PREFERENCE' &&
        r2.language === 'ta' && r2.source === 'ACCOUNT_DEFAULT' &&
        r3.language === 'en' && r3.source === 'SYSTEM_DEFAULT',
      '3. Language priority resolves Recipient Preference -> Account Default -> English'
    );

    const resolved = await resolveFieldNotificationRecipients({
      fieldId: 'fld_44a_1',
      severity: 'CRITICAL',
    });
    const ownerRec = resolved.recipients.find((r) => r.farmerId === 'frm_44a_owner');
    const mgrRec = resolved.recipients.find((r) => r.farmerId === 'frm_44a_mgr');
    check(
      ownerRec?.preferredLanguage === 'en' &&
        ownerRec?.languageSource === 'RECIPIENT_PREFERENCE' &&
        mgrRec?.preferredLanguage === 'ta' &&
        mgrRec?.languageSource === 'RECIPIENT_PREFERENCE',
      '4. Recipient resolver preserves Owner explicit EN over TA account default and Manager explicit TA'
    );
  }

  console.log('\n[2/5] Exact 5-step template resolution & disabled fallback...');
  {
    const alertRow = {
      id: 'al_44a_1',
      field_id: 'fld_44a_1',
      owner_id: 'frm_44a_owner',
      alert_type: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      metric_value: 16,
      threshold_value: 20,
      metadata_json: '{}',
    };

    // Seed all 4 tiers for SMS: ACCOUNT(en), FIELD(en), ACCOUNT(ta), FIELD(ta)
    await db.run(
      `INSERT INTO notification_templates
         (id, name, farmer_id, field_id, alert_type, channel, language, body_template, enabled)
       VALUES
         ('tpl_44a_acct_en', 'Acct EN',  'frm_44a_owner', NULL,        'LOW_SOIL_MOISTURE_CRITICAL', 'SMS', 'en', 'Acct EN {{moisture}}%', 1),
         ('tpl_44a_fld_en',  'Field EN', 'frm_44a_owner', 'fld_44a_1', 'LOW_SOIL_MOISTURE_CRITICAL', 'SMS', 'en', 'Field EN {{moisture}}%', 1),
         ('tpl_44a_acct_ta', 'Acct TA',  'frm_44a_owner', NULL,        'LOW_SOIL_MOISTURE_CRITICAL', 'SMS', 'ta', 'கணக்கு {{moisture}}%', 1),
         ('tpl_44a_fld_ta',  'Field TA', 'frm_44a_owner', 'fld_44a_1', 'LOW_SOIL_MOISTURE_CRITICAL', 'SMS', 'ta', 'வயல் {{moisture}}%', 1)`
    );

    const step1 = await resolveNotificationTemplate({ alert: alertRow, channel: 'SMS', language: 'ta' });
    check(
      step1.template?.id === 'tpl_44a_fld_ta' &&
        step1.sourceScope === 'FIELD' &&
        step1.resolvedLanguage === 'ta' &&
        step1.fallbackUsed === false,
      '5a. Step 1 selects FIELD(ta)'
    );

    // Disable FIELD(ta) -> falls back to ACCOUNT(ta)
    await db.run('UPDATE notification_templates SET enabled = 0 WHERE id = ?', ['tpl_44a_fld_ta']);
    const step2 = await resolveNotificationTemplate({ alert: alertRow, channel: 'SMS', language: 'ta' });
    check(
      step2.template?.id === 'tpl_44a_acct_ta' &&
        step2.sourceScope === 'ACCOUNT' &&
        step2.resolvedLanguage === 'ta' &&
        step2.fallbackUsed === true,
      '5b. Disabled FIELD(ta) falls back to ACCOUNT(ta)'
    );

    // Disable ACCOUNT(ta) -> falls back to FIELD(en) (NOT ACCOUNT(en)!)
    await db.run('UPDATE notification_templates SET enabled = 0 WHERE id = ?', ['tpl_44a_acct_ta']);
    const step3 = await resolveNotificationTemplate({ alert: alertRow, channel: 'SMS', language: 'ta' });
    check(
      step3.template?.id === 'tpl_44a_fld_en' &&
        step3.sourceScope === 'FIELD' &&
        step3.resolvedLanguage === 'en' &&
        step3.fallbackReason === 'FIELD_ENGLISH_FALLBACK',
      '5c. Step 3 selects FIELD(en) before ACCOUNT(en) when TA unavailable'
    );

    // Disable FIELD(en) -> falls back to ACCOUNT(en)
    await db.run('UPDATE notification_templates SET enabled = 0 WHERE id = ?', ['tpl_44a_fld_en']);
    const step4 = await resolveNotificationTemplate({ alert: alertRow, channel: 'SMS', language: 'ta' });
    check(
      step4.template?.id === 'tpl_44a_acct_en' &&
        step4.sourceScope === 'ACCOUNT' &&
        step4.resolvedLanguage === 'en' &&
        step4.fallbackReason === 'ACCOUNT_ENGLISH_FALLBACK',
      '5d. Step 4 selects ACCOUNT(en)'
    );

    // Disable ACCOUNT(en) -> falls back to BUILT_IN(en)
    await db.run('UPDATE notification_templates SET enabled = 0 WHERE id = ?', ['tpl_44a_acct_en']);
    const step5 = await resolveNotificationTemplate({ alert: alertRow, channel: 'SMS', language: 'ta' });
    check(
      step5.template === null &&
        step5.sourceScope === 'BUILT_IN' &&
        step5.resolvedLanguage === 'en',
      '5e. Step 5 falls back to BUILT_IN(en) when all custom templates are disabled'
    );

    // Re-enable FIELD(ta) for delivery test later
    await db.run('UPDATE notification_templates SET enabled = 1 WHERE id = ?', ['tpl_44a_fld_ta']);

    const badLang = await rejects(() =>
      resolveNotificationTemplate({ alert: alertRow, channel: 'SMS', language: 'fr' })
    );
    check(badLang, '6. Unsupported language is rejected cleanly');
  }

  console.log('\n[3/5] SMS segmentation, surrogate pairs & Tamil Unicode rendering...');
  {
    const gsmSingle = estimateSmsSegments('A'.repeat(160));
    const gsmConcat = estimateSmsSegments('A'.repeat(161));
    const ucsSingle = estimateSmsSegments('அ'.repeat(70));
    const ucsConcat = estimateSmsSegments('அ'.repeat(71));
    const surrogate = estimateSmsSegments('🌾'.repeat(35)); // 35 astral chars = 70 UTF-16 units = 1 UCS-2 segment

    check(
      gsmSingle.encoding === 'GSM-7' && gsmSingle.segmentCount === 1 && gsmConcat.segmentCount === 2,
      '7a. GSM-7 segmentation uses 160 single / 153 concatenated limits'
    );
    check(
      ucsSingle.encoding === 'UCS-2' && ucsSingle.segmentCount === 1 && ucsConcat.segmentCount === 2,
      '7b. Tamil Unicode segmentation uses 70 single / 67 concatenated UCS-2 limits'
    );
    check(
      surrogate.encoding === 'UCS-2' &&
        surrogate.characterCount === 35 &&
        surrogate.unitCount === 70 &&
        surrogate.segmentCount === 1,
      '7c. Surrogate pairs are counted accurately without splitting'
    );

    // 150 Tamil chars = 450 UTF-8 bytes (>320 bytes, <=320 chars) -> MUST succeed without silent truncation!
    const tamil150 = 'மண் ஈரப்பதம் குறைவாக உள்ளது. '.repeat(5).trim();
    const smsTpl: NotificationTemplateRecord = {
      id: 'tpl_ta_sms_test',
      farmerId: 'frm_44a_owner',
      fieldId: null,
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      channel: 'SMS',
      language: 'ta',
      subjectTemplate: null,
      titleTemplate: null,
      bodyTemplate: `${tamil150} {{moisture}}%`,
      enabled: true,
      createdBy: null,
      updatedBy: null,
      createdAt: '',
      updatedAt: '',
    };
    const smsRendered = renderNotificationTemplate(smsTpl, { moisture: 15 });
    check(
      smsRendered.body.includes('மண் ஈரப்பதம்') &&
        smsRendered.body.includes('15%') &&
        smsRendered.smsSegments?.encoding === 'UCS-2' &&
        (smsRendered.smsSegments?.segmentCount ?? 0) >= 2,
      '7d. Tamil SMS >320 UTF-8 bytes renders without silent truncation and reports UCS-2 segments'
    );

    const badVar = validateNotificationTemplateInput({
      id: 't1',
      farmerId: 'frm_44a_owner',
      fieldId: null,
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      channel: 'SMS',
      language: 'ta',
      subjectTemplate: null,
      titleTemplate: null,
      bodyTemplate: 'வணக்கம் {{schedule_time}}',
      enabled: true,
      createdBy: null,
      updatedBy: null,
    });
    check(!badVar.valid, '8. Unsupported variable in Tamil template is rejected');
  }

  console.log('\n[4/5] Tamil Email HTML escaping & Web Push Unicode payload...');
  {
    const emailTpl: NotificationTemplateRecord = {
      id: 'tpl_ta_email',
      farmerId: 'frm_44a_owner',
      fieldId: null,
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      channel: 'EMAIL',
      language: 'ta',
      subjectTemplate: 'மண் ஈரப்பதம் எச்சரிக்கை - {{field_name}}',
      titleTemplate: null,
      bodyTemplate: 'வணக்கம் {{farmer_name}}, {{field_name}} ஈரப்பதம் {{moisture}}%.',
      enabled: true,
      createdBy: null,
      updatedBy: null,
      createdAt: '',
      updatedAt: '',
    };
    const renderedEmail = renderNotificationTemplate(emailTpl, {
      farmer_name: 'செல்வம் <script>alert(1)</script>',
      field_name: 'வடக்கு நிலம்',
      moisture: 14,
    });
    const builtEmail = buildSafeAlertEmail({
      alert: {
        id: 'al_44a_1',
        fieldId: 'fld_44a_1',
        alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
        severity: 'CRITICAL',
        title: 'Critical',
        message: 'Low',
      },
      fieldName: 'வடக்கு நிலம்',
      language: 'ta',
      template: { subject: renderedEmail.subject!, body: renderedEmail.body },
    });
    check(
      builtEmail.htmlBody.includes('<html lang="ta">') &&
        builtEmail.htmlBody.includes('Noto Sans Tamil') &&
        builtEmail.htmlBody.includes('&lt;script&gt;alert(1)&lt;/script&gt;') &&
        !builtEmail.htmlBody.includes('<script>alert(1)</script>') &&
        builtEmail.textBody.includes('வடக்கு நிலம்'),
      '9. Tamil Email uses <html lang="ta">, Tamil font stack, HTML escaping, and UTF-8 plain text'
    );

    const pushTpl: NotificationTemplateRecord = {
      id: 'tpl_ta_push',
      farmerId: 'frm_44a_owner',
      fieldId: null,
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      channel: 'PUSH',
      language: 'ta',
      subjectTemplate: null,
      titleTemplate: 'குறைந்த மண் ஈரப்பதம் எச்சரிக்கை - {{field_name}}',
      bodyTemplate: 'ஈரப்பதம் {{moisture}}% ஆக உள்ளது.',
      enabled: true,
      createdBy: null,
      updatedBy: null,
      createdAt: '',
      updatedAt: '',
    };
    const pushRendered = renderNotificationTemplate(pushTpl, {
      field_name: 'நிலம் 1',
      moisture: 15,
    });
    check(
      pushRendered.title === 'குறைந்த மண் ஈரப்பதம் எச்சரிக்கை - நிலம் 1' &&
        pushRendered.body === 'ஈரப்பதம் 15% ஆக உள்ளது.',
      '10. Tamil Web Push title (>100 UTF-8 bytes, <100 chars) and body render cleanly'
    );
  }

  console.log('\n[5/5] Delivery worker end-to-end recipient language propagation (mocked providers)...');
  {
    const nowIso = new Date().toISOString();
    await db.run(
      `INSERT INTO alerts
         (id, field_id, owner_id, alert_type, severity, status, deduplication_key, title, message, metric_name, metric_value, threshold_value, metadata_json, first_occurred_at, last_occurred_at, created_at, updated_at)
       VALUES
         ('al_44a_deliv', 'fld_44a_1', 'frm_44a_owner', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'dedup_44a', 'Critical moisture', 'Low moisture', 'soil_moisture_pct', 15, 20, '{}', ?, ?, ?, ?)`,
      [nowIso, nowIso, nowIso, nowIso]
    );
    await enqueueAlertDeliveries(
      {
        id: 'al_44a_deliv',
        fieldId: 'fld_44a_1',
        severity: 'CRITICAL',
        status: 'ACTIVE',
      },
      { channels: ['SMS'], now: new Date() }
    );

    const origSid = process.env.TWILIO_ACCOUNT_SID;
    const origTok = process.env.TWILIO_AUTH_TOKEN;
    const origFrom = process.env.TWILIO_PHONE_NUMBER;
    const origPub = process.env.PUBLIC_APP_URL;
    const origHmac = process.env.NOTIFICATION_HMAC_SECRET;
    process.env.NOTIFICATION_HMAC_SECRET = 'phase-a4-4a-test-hmac-secret-long-enough';
    process.env.PUBLIC_APP_URL = 'https://sasyam.example.test';
    process.env.TWILIO_ACCOUNT_SID = 'AC11111111111111111111111111111111';
    process.env.TWILIO_AUTH_TOKEN = 'phase-a4-4a-twilio-test-token';
    process.env.TWILIO_PHONE_NUMBER = '+15551230001';

    const capturedBodies: Array<{ to: string; body: string }> = [];
    let delivSummary: unknown = null;
    try {
      delivSummary = await processQueuedDeliveries({
        alertId: 'al_44a_deliv',
        now: new Date(),
        twilioTransport: async (_url: string, init: { body: string }) => {
          const params = new URLSearchParams(init.body);
          capturedBodies.push({
            to: params.get('To') || '',
            body: params.get('Body') || '',
          });
          return {
            statusCode: 201,
            bodyText: JSON.stringify({ sid: `SM_44A_${capturedBodies.length}`, status: 'queued' }),
          };
        },
      });
    } finally {
      if (origSid === undefined) delete process.env.TWILIO_ACCOUNT_SID;
      else process.env.TWILIO_ACCOUNT_SID = origSid;
      if (origTok === undefined) delete process.env.TWILIO_AUTH_TOKEN;
      else process.env.TWILIO_AUTH_TOKEN = origTok;
      if (origFrom === undefined) delete process.env.TWILIO_PHONE_NUMBER;
      else process.env.TWILIO_PHONE_NUMBER = origFrom;
      if (origPub === undefined) delete process.env.PUBLIC_APP_URL;
      else process.env.PUBLIC_APP_URL = origPub;
      if (origHmac === undefined) delete process.env.NOTIFICATION_HMAC_SECRET;
      else process.env.NOTIFICATION_HMAC_SECRET = origHmac;
    }

    const mgrSms = capturedBodies.find((m) => m.to.includes('9876590011'));
    const ownerSms = capturedBodies.find((m) => m.to.includes('9876590010'));
    check(
      Boolean(mgrSms?.body.includes('வயல் 15%')) && Boolean(ownerSms && !ownerSms.body.includes('வயல்')),
      '11. Delivery worker sends Tamil template to Tamil Manager and English to English Owner',
      JSON.stringify({ delivSummary, capturedBodies })
    );
  }
}

async function runPostgresMigrationCheck(): Promise<boolean> {
  const pgUrl = process.env.DATABASE_URL || (process.env.PGHOST ? 'configured' : '');
  if (!pgUrl) {
    console.log('\n[PG] Skipping live PostgreSQL migration 016 check (no DATABASE_URL / PGHOST configured).');
    return true;
  }

  const childCode = `
    import { db } from './lib/db';
    import { initDatabase } from './lib/db/init';
    async function run() {
      await initDatabase();
      await initDatabase();
      const row = await db.get<any>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'farmers' AND column_name = 'preferred_language'"
      );
      if (!row) throw new Error('Missing farmers.preferred_language in PostgreSQL');
      console.log('  PASS: PostgreSQL migration 016 applied and idempotent');
    }
    run().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
  `;
  const tmpScript = path.join(os.tmpdir(), `sasyam-pg-44a-${Date.now()}.ts`);
  fs.writeFileSync(tmpScript, childCode, 'utf8');
  const res = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), tmpScript],
    { cwd: process.cwd(), encoding: 'utf8', env: { ...process.env } }
  );
  fs.rmSync(tmpScript, { force: true });
  process.stdout.write(res.stdout || '');
  process.stderr.write(res.stderr || '');
  return (res.status ?? 1) === 0;
}

async function main() {
  if (process.env.SASYAM_PHASE_A4_4A_CHILD === '1') {
    await runSqliteSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a4-4a-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A4_4A_CHILD: '1',
        NODE_ENV: 'development',
        REQUIRE_AUTH: 'false',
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
  if ((child.status ?? 1) !== 0) process.exit(child.status ?? 1);

  const pgOk = await runPostgresMigrationCheck();
  process.exit(pgOk ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
