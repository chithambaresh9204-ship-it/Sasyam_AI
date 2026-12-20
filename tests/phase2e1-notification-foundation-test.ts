import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import {
  OPERATIONAL_ALERT_TIMING_DEFAULTS,
  validateFieldAlertConfigInput,
  validateNotificationPreferenceInput,
  validatePushSubscriptionInput,
} from '../lib/notifications/validation';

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

function testValidationHelpers() {
  console.log('[1/4] Verifying pure field-config, preference, consent & push validation...');

  // Field alert config: unconfigured preserves NULL thresholds
  const nullConfig = validateFieldAlertConfigInput({ enabled: true });
  check(nullConfig.valid && nullConfig.normalized?.criticalMoistureThresholdPct === null, 'Unspecified critical threshold remains null');
  check(nullConfig.normalized?.warningMoistureThresholdPct === null, 'Unspecified warning threshold remains null');
  check(nullConfig.normalized?.excessiveMoistureThresholdPct === null, 'Unspecified excessive threshold remains null');
  check(
    nullConfig.normalized?.cooldownMinutes === OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes,
    'Operational timing defaults match documented constants'
  );

  // Percentage bounds and contradictory relationships
  check(!validateFieldAlertConfigInput({ criticalMoistureThresholdPct: -1 }).valid, 'Rejects critical moisture < 0');
  check(!validateFieldAlertConfigInput({ excessiveMoistureThresholdPct: 101 }).valid, 'Rejects excessive moisture > 100');
  check(!validateFieldAlertConfigInput({ warningMoistureThresholdPct: true }).valid, 'Rejects boolean percentage');
  check(
    !validateFieldAlertConfigInput({
      criticalMoistureThresholdPct: 24,
      warningMoistureThresholdPct: 24,
    }).valid,
    'Rejects critical == warning'
  );
  check(
    !validateFieldAlertConfigInput({
      criticalMoistureThresholdPct: 26,
      warningMoistureThresholdPct: 22,
    }).valid,
    'Rejects critical > warning'
  );
  check(
    !validateFieldAlertConfigInput({
      warningMoistureThresholdPct: 36,
      excessiveMoistureThresholdPct: 35,
    }).valid,
    'Rejects warning > excessive'
  );
  check(
    validateFieldAlertConfigInput({
      criticalMoistureThresholdPct: 18,
      warningMoistureThresholdPct: 24,
      excessiveMoistureThresholdPct: 39,
    }).valid,
    'Accepts strictly ordered critical < warning < excessive'
  );

  // Notification preferences: consent & opt-out & quiet hours & timezone
  check(
    !validateNotificationPreferenceInput({ smsEnabled: true }).valid,
    'Enabling SMS without explicit smsConsent=true is rejected'
  );
  check(
    !validateNotificationPreferenceInput({ smsConsentAt: '2026-01-01T00:00:00Z' }).valid,
    'Rejects client-supplied consent timestamp override'
  );
  check(
    !validateNotificationPreferenceInput({ smsOptedOutAt: '2026-01-01T00:00:00Z' }).valid,
    'Rejects client-supplied opt-out timestamp override'
  );
  check(
    !validateNotificationPreferenceInput({
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '22:00',
    }).valid,
    'Rejects identical quietHoursStart and quietHoursEnd'
  );
  check(
    !validateNotificationPreferenceInput({
      quietHoursEnabled: true,
      quietHoursStart: '25:99',
      quietHoursEnd: '06:00',
    }).valid,
    'Rejects invalid HH:MM quiet hours format'
  );
  check(
    !validateNotificationPreferenceInput({ timezone: 'Invalid/Zone_XYZ' }).valid,
    'Rejects invalid IANA timezone'
  );
  const validPref = validateNotificationPreferenceInput({
    smsEnabled: true,
    smsConsent: true,
    quietHoursEnabled: true,
    quietHoursStart: '22:00',
    quietHoursEnd: '05:30',
    timezone: 'Asia/Kolkata',
    minimumSeverity: 'WARNING',
  });
  check(validPref.valid && Boolean(validPref.normalized?.smsConsentAt), 'Valid preference stamps smsConsentAt server-side');

  // Push subscription validation
  check(!validatePushSubscriptionInput({ endpoint: 'http://example.com/push', keys: { p256dh: 'a'.repeat(32), auth: 'b'.repeat(16) } }).valid, 'Rejects non-HTTPS remote push endpoint');
  check(!validatePushSubscriptionInput({ endpoint: 'https://push.example/1', keys: { p256dh: 'short', auth: 'short' } }).valid, 'Rejects short/missing VAPID client keys');
  check(validatePushSubscriptionInput({ endpoint: 'https://push.example/sub/1', keys: { p256dh: 'A'.repeat(40), auth: 'B'.repeat(22) } }).valid, 'Accepts valid HTTPS Web Push subscription');
}

async function runSqliteChildSuite() {
  const { NextRequest } = await import('next/server');
  const dbMod: any = await import('../lib/db');
  const initMod: any = await import('../lib/db/init');
  const alertConfigRoute: any = await import('../app/api/fields/[id]/alert-config/route');
  const notifSettingsRoute: any = await import('../app/api/settings/notifications/route');
  const resolverMod: any = await import('../lib/notifications/recipient-resolver');

  const db = dbMod.db || dbMod.default?.db;
  const initDatabase = initMod.initDatabase;
  const resolveFieldNotificationRecipients = resolverMod.resolveFieldNotificationRecipients;

  // Seed legacy pre-2E SQLite schema and records to verify safe migration & record preservation
  await db.exec(`
    PRAGMA foreign_keys = ON;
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
      sensor_id VARCHAR(64) NOT NULL UNIQUE,
      field_capacity_pct REAL NOT NULL,
      wilting_point_pct REAL NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE irrigation_outcomes (
      id VARCHAR(64) PRIMARY KEY,
      prediction_id VARCHAR(64),
      field_id VARCHAR(64) NOT NULL,
      farmer_id VARCHAR(64) NOT NULL,
      actual_irrigation_at VARCHAR(64) NOT NULL,
      actual_volume_liters REAL,
      source VARCHAR(32) NOT NULL,
      review_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
      notes TEXT,
      reviewed_by VARCHAR(64),
      reviewed_at VARCHAR(64),
      created_at VARCHAR(64) NOT NULL
    );
    INSERT INTO farmers (id, username, phone, email, password_hash, name)
      VALUES ('f_2e_owner', 'u_2e_owner', '+919800000401', 'owner_2e@sasyam.ai', 'hash', '2E Owner');
    INSERT INTO farmers (id, username, phone, email, password_hash, name)
      VALUES ('f_2e_legacy_false', 'u_2e_legacy_false', '+919800000499', 'legacy_false@sasyam.ai', 'hash', '2E Legacy Explicit False');
    INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
      VALUES ('fld_2e_a', '2E Plot A', 'f_2e_owner', 11.0, 77.0, 'Cotton', 'Development', 'Clay Loam', 4.5, 'SNS-2E-A', 34.0, 19.0);
    INSERT INTO irrigation_outcomes (id, prediction_id, field_id, farmer_id, actual_irrigation_at, actual_volume_liters, source, review_status, notes, created_at)
      VALUES ('out_2e_legacy', 'pred_old', 'fld_2e_a', 'f_2e_owner', '2026-10-01T06:00:00Z', 1500.0, 'FARMER_REPORTED', 'APPROVED', 'Pre-2E outcome', '2026-10-01T06:30:00Z');
    CREATE TABLE notification_channel_preferences (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
      field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
      principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
      principal_id VARCHAR(64),
      scope_key VARCHAR(160) NOT NULL UNIQUE,
      push_enabled INTEGER NOT NULL DEFAULT 0,
      sms_enabled INTEGER NOT NULL DEFAULT 0,
      email_enabled INTEGER NOT NULL DEFAULT 0,
      minimum_severity VARCHAR(16) NOT NULL DEFAULT 'WARNING',
      daily_summary_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_hours_enabled INTEGER NOT NULL DEFAULT 0,
      quiet_hours_start VARCHAR(5),
      quiet_hours_end VARCHAR(5),
      timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
      sms_consent_at VARCHAR(64),
      email_consent_at VARCHAR(64),
      push_consent_at VARCHAR(64),
      sms_opted_out_at VARCHAR(64),
      email_opted_out_at VARCHAR(64),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled, quiet_hours_enabled, timezone
    ) VALUES (
      'npref-legacy-false', 'f_2e_legacy_false', NULL, 'FARMER', 'f_2e_legacy_false', 'farmer:f_2e_legacy_false:account',
      0, 0, 0, 'CRITICAL', 0, 0, 'Asia/Kolkata'
    );
  `);

  // Run initDatabase twice to verify idempotency on existing SQLite DB + nullable override migration
  await initDatabase();
  await initDatabase();

  const prefSchemaCols = await db.all('PRAGMA table_info(notification_channel_preferences)');
  for (const nullableName of ['push_enabled', 'sms_enabled', 'email_enabled', 'minimum_severity', 'daily_summary_enabled', 'quiet_hours_enabled', 'timezone']) {
    const colInfo = prefSchemaCols.find((c: any) => c.name === nullableName);
    assert(colInfo && colInfo.notnull === 0, `Column ${nullableName} must allow NULL for field inheritance`);
  }
  const preservedExplicitFalse = await db.get("SELECT push_enabled, sms_enabled, email_enabled, minimum_severity FROM notification_channel_preferences WHERE id = 'npref-legacy-false'");
  assert(
    preservedExplicitFalse &&
      preservedExplicitFalse.push_enabled === 0 &&
      preservedExplicitFalse.sms_enabled === 0 &&
      preservedExplicitFalse.email_enabled === 0 &&
      preservedExplicitFalse.minimum_severity === 'CRITICAL',
    'Existing explicit FALSE preference records must be preserved verbatim (never turned into NULL)'
  );

  const tables = await db.all(
    "SELECT name FROM sqlite_master WHERE type='table'"
  );
  const tableSet = new Set(tables.map((t: any) => t.name));
  for (const expectedTable of [
    'field_alert_configs',
    'notification_channel_preferences',
    'push_subscriptions',
    'alerts',
    'notification_deliveries',
    'notification_delivery_attempts',
  ]) {
    assert(tableSet.has(expectedTable), `Missing Phase 2E-1 SQLite table: ${expectedTable}`);
  }

  // Verify existing records survived
  const survivedFarmer = await db.get("SELECT id FROM farmers WHERE id = 'f_2e_owner'");
  const survivedField = await db.get("SELECT id, wilting_point_pct FROM fields WHERE id = 'fld_2e_a'");
  const survivedOutcome = await db.get("SELECT id, actual_volume_liters FROM irrigation_outcomes WHERE id = 'out_2e_legacy'");
  assert(survivedFarmer && survivedField && survivedOutcome?.actual_volume_liters === 1500, 'Pre-2E records must survive migration intact');

  // Verify fresh SQLite init in a separate temp file as well (handled outside or verified via table creation check)
  // Seed additional users & field & sessions & team memberships
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e_mgr', 'u_2e_mgr', '+919800000402', 'mgr_2e@sasyam.ai', 'hash', '2E Manager')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e_viewer', 'u_2e_viewer', '+919800000403', 'viewer_2e@sasyam.ai', 'hash', '2E Viewer')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e_other', 'u_2e_other', '+919800000404', 'other_2e@sasyam.ai', 'hash', '2E Unrelated')"
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e_b', '2E Plot B', 'f_2e_owner', 11.1, 77.1, 'Wheat', 'Initial', 'Loamy', 3.0, 'SNS-2E-B', 28.0, 13.0)`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e_other', '2E Other Owner Plot', 'f_2e_other', 12.0, 78.0, 'Paddy', 'Mid-season', 'Clay', 2.0, 'SNS-2E-OTH', 40.0, 24.0)`
  );
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_owner', 'f_2e_owner', datetime('now', '+7 days'))");
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_mgr', 'f_2e_mgr', datetime('now', '+7 days'))");
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_viewer', 'f_2e_viewer', datetime('now', '+7 days'))");
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_other', 'f_2e_other', datetime('now', '+7 days'))");

  // Team memberships: active manager (Plot A only), duplicate self-invite of owner, inactive manager, unlinked manager without email, active viewer
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_mgr_a', 'f_2e_owner', '9800000402', 'MGR_2E@sasyam.ai', '2E Manager', 'MANAGER', '["fld_2e_a"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_dup_owner', 'f_2e_owner', '+919800000401', 'owner_2e@sasyam.ai', 'Owner Dup', 'MANAGER', '*', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_revoked', 'f_2e_owner', '+919800000405', 'revoked@sasyam.ai', 'Revoked Mgr', 'MANAGER', '*', 'REVOKED')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_unlinked_no_email', 'f_2e_owner', '+919800000406', NULL, 'Unlinked Mgr', 'MANAGER', '["fld_2e_a"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_viewer_a', 'f_2e_owner', '+919800000403', 'viewer_2e@sasyam.ai', '2E Viewer', 'VIEWER', '["fld_2e_a"]', 'ACTIVE')`
  );

  // --- Test Field Alert Config API RBAC & Validation ---
  const reqOf = (url: string, method: string, token: string | null, body?: any) =>
    new NextRequest(url, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

  // Unauthenticated -> 401
  const unauthRes = await alertConfigRoute.GET(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'GET', null),
    { params: { id: 'fld_2e_a' } }
  );
  assert.strictEqual(unauthRes.status, 401, 'Unauthenticated GET alert-config must fail 401');

  // Cross-field / unrelated user -> 403; missing field -> 404
  const crossRes = await alertConfigRoute.GET(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'GET', 'tok_other'),
    { params: { id: 'fld_2e_a' } }
  );
  assert.strictEqual(crossRes.status, 403, 'Unrelated user GET alert-config must fail 403');

  const missingFieldRes = await alertConfigRoute.GET(
    reqOf('http://localhost/api/fields/nonexistent/alert-config', 'GET', 'tok_owner'),
    { params: { id: 'nonexistent' } }
  );
  assert.strictEqual(missingFieldRes.status, 404, 'Missing field alert-config must return 404');

  // Unconfigured field GET returns null agronomic thresholds
  const getUnconf = await alertConfigRoute.GET(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'GET', 'tok_viewer'),
    { params: { id: 'fld_2e_a' } }
  );
  const getUnconfJson = await getUnconf.json();
  assert.strictEqual(getUnconf.status, 200, 'VIEWER can GET field alert-config');
  assert.strictEqual(getUnconfJson.configured, false);
  assert.strictEqual(getUnconfJson.config.criticalMoistureThresholdPct, null);
  assert.strictEqual(getUnconfJson.config.warningMoistureThresholdPct, null);
  assert.strictEqual(getUnconfJson.config.excessiveMoistureThresholdPct, null);

  // VIEWER PUT rejected 403
  const viewerPut = await alertConfigRoute.PUT(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'PUT', 'tok_viewer', {
      criticalMoistureThresholdPct: 19,
    }),
    { params: { id: 'fld_2e_a' } }
  );
  assert.strictEqual(viewerPut.status, 403, 'VIEWER PUT alert-config must be rejected 403');

  // Invalid/contradictory PUT rejected 400
  const badPctPut = await alertConfigRoute.PUT(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'PUT', 'tok_owner', {
      criticalMoistureThresholdPct: 105,
    }),
    { params: { id: 'fld_2e_a' } }
  );
  assert.strictEqual(badPctPut.status, 400, 'Invalid percentage > 100 must return 400');

  const contraPut = await alertConfigRoute.PUT(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'PUT', 'tok_owner', {
      criticalMoistureThresholdPct: 26,
      warningMoistureThresholdPct: 22,
    }),
    { params: { id: 'fld_2e_a' } }
  );
  assert.strictEqual(contraPut.status, 400, 'Contradictory critical > warning must return 400');

  // OWNER creates config with critical=19, leaving warning & excessive NULL
  const ownerPut = await alertConfigRoute.PUT(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'PUT', 'tok_owner', {
      criticalMoistureThresholdPct: 19,
      cooldownMinutes: 90,
    }),
    { params: { id: 'fld_2e_a' } }
  );
  const ownerPutJson = await ownerPut.json();
  assert.strictEqual(ownerPut.status, 200, 'OWNER can create field alert-config');
  assert.strictEqual(ownerPutJson.config.criticalMoistureThresholdPct, 19);
  assert.strictEqual(ownerPutJson.config.warningMoistureThresholdPct, null);
  assert.strictEqual(ownerPutJson.config.excessiveMoistureThresholdPct, null);
  assert.strictEqual(ownerPutJson.config.cooldownMinutes, 90);

  // MANAGER updates partial warning=24 -> preserves OWNER's critical=19 & cooldownMinutes=90!
  const mgrPut = await alertConfigRoute.PUT(
    reqOf('http://localhost/api/fields/fld_2e_a/alert-config', 'PUT', 'tok_mgr', {
      warningMoistureThresholdPct: 24,
    }),
    { params: { id: 'fld_2e_a' } }
  );
  const mgrPutJson = await mgrPut.json();
  assert.strictEqual(mgrPut.status, 200, 'Authorized MANAGER can update field alert-config');
  assert.strictEqual(mgrPutJson.config.criticalMoistureThresholdPct, 19, 'Existing critical threshold preserved on partial PUT');
  assert.strictEqual(mgrPutJson.config.warningMoistureThresholdPct, 24);
  assert.strictEqual(mgrPutJson.config.cooldownMinutes, 90, 'Existing cooldown preserved on partial PUT');

  // MANAGER cannot update Plot B (only granted Plot A)
  const mgrPlotBPut = await alertConfigRoute.PUT(
    reqOf('http://localhost/api/fields/fld_2e_b/alert-config', 'PUT', 'tok_mgr', {
      criticalMoistureThresholdPct: 14,
    }),
    { params: { id: 'fld_2e_b' } }
  );
  assert.strictEqual(mgrPlotBPut.status, 403, 'MANAGER without access to Plot B must be denied 403');

  // --- Test Notification Preferences API & Consent Enforcement ---
  // Unauthenticated -> 401
  const prefUnauth = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', null, { emailEnabled: true, emailConsent: true })
  );
  assert.strictEqual(prefUnauth.status, 401);

  // Cross-account update attempt -> 403
  const prefCrossAcct = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_mgr', {
      farmerId: 'f_2e_owner',
      emailEnabled: true,
      emailConsent: true,
    })
  );
  assert.strictEqual(prefCrossAcct.status, 403, 'Cannot update another farmer preferences');

  // Unauthorized field override -> 403
  const prefCrossField = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_mgr', {
      fieldId: 'fld_2e_b',
      emailEnabled: true,
      emailConsent: true,
    })
  );
  assert.strictEqual(prefCrossField.status, 403, 'Cannot set field preference override on inaccessible field');

  // Recipient resolution BEFORE any consent: phone/email exist in farmers, but consent is NOT inferred!
  const beforeConsent = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_a', severity: 'CRITICAL' });
  assert(beforeConsent.fieldFound);
  const ownerBefore = beforeConsent.recipients.find((r: any) => r.farmerId === 'f_2e_owner');
  assert(ownerBefore && ownerBefore.role === 'OWNER');
  assert.deepStrictEqual(ownerBefore.eligibleChannels, [], 'Phone/email on account must NOT infer notification consent');

  // Grant account consent for owner (SMS + Email) & manager (Email only, then field override opt-out test)
  const ownerAccountPut = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      smsEnabled: true,
      smsConsent: true,
      emailEnabled: true,
      emailConsent: true,
      minimumSeverity: 'WARNING',
      quietHoursEnabled: true,
      quietHoursStart: '22:00',
      quietHoursEnd: '05:30',
      timezone: 'Asia/Kolkata',
    })
  );
  const ownerAccountJson = await ownerAccountPut.json();
  assert.strictEqual(ownerAccountPut.status, 200);
  assert(ownerAccountJson.preferences.smsConsentAt && ownerAccountJson.preferences.emailConsentAt);

  // Second account PUT updates same row (duplicate prevention)
  await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      minimumSeverity: 'INFO',
      dailySummaryEnabled: true,
    })
  );
  const ownerAccountRows = await db.all(
    "SELECT id FROM notification_channel_preferences WHERE farmer_id = 'f_2e_owner' AND field_id IS NULL"
  );
  assert.strictEqual(ownerAccountRows.length, 1, 'Account preference update must not create duplicates');

  // Field override for owner on Plot A disabling SMS (explicit opt-out)
  const ownerFieldPut = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      fieldId: 'fld_2e_a',
      smsEnabled: false,
      emailEnabled: true,
      emailConsent: true,
      minimumSeverity: 'WARNING',
    })
  );
  assert.strictEqual(ownerFieldPut.status, 200);

  // Register an active push subscription for Manager + grant Push & Email consent for Manager
  await db.run(
    `INSERT INTO push_subscriptions (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active)
     VALUES ('psub-mgr-1', 'FARMER', 'f_2e_mgr', 'f_2e_mgr', 'https://push.example/mgr-1', 'key_p256dh_secret', 'key_auth_secret', 1)`
  );
  const mgrPrefPut = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_mgr', {
      pushEnabled: true,
      pushConsent: true,
      emailEnabled: true,
      emailConsent: true,
      smsEnabled: false,
      minimumSeverity: 'WARNING',
    })
  );
  assert.strictEqual(mgrPrefPut.status, 200);

  // Legacy GET compatibility + fieldPreferences check
  const getLegacyAndNew = await notifSettingsRoute.GET(
    reqOf('http://localhost/api/settings/notifications?fieldId=fld_2e_a', 'GET', 'tok_owner')
  );
  const getLegacyJson = await getLegacyAndNew.json();
  assert.strictEqual(getLegacyAndNew.status, 200);
  assert(typeof getLegacyJson.data.smsEnabled === 'boolean', 'Legacy smsEnabled preserved');
  assert(getLegacyJson.data.accountPreferences && getLegacyJson.data.fieldPreferences, 'Account + field preferences returned');

  // --- Recipient Resolution Tests ---
  const resA = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_a', severity: 'CRITICAL' });
  assert.strictEqual(resA.recipients.length, 3, `Expected 3 unique OWNER/MANAGER recipients on Plot A, got ${resA.recipients.length}`);
  const ownerRes = resA.recipients.find((r: any) => r.farmerId === 'f_2e_owner');
  const mgrRes = resA.recipients.find((r: any) => r.farmerId === 'f_2e_mgr');
  const unlinkedRes = resA.recipients.find((r: any) => r.membershipId === 'mem_unlinked_no_email');
  assert(ownerRes && ownerRes.role === 'OWNER', 'Owner resolved and NOT downgraded/duplicated by mem_dup_owner');
  assert(!ownerRes.eligibleChannels.includes('SMS') && ownerRes.eligibleChannels.includes('EMAIL'), 'Field override opt-out blocks SMS while keeping EMAIL');
  assert(mgrRes && mgrRes.role === 'MANAGER');
  assert(mgrRes.eligibleChannels.includes('PUSH') && mgrRes.eligibleChannels.includes('EMAIL') && !mgrRes.eligibleChannels.includes('SMS'));
  assert(!('p256dh_key' in mgrRes) && !('auth_key' in mgrRes), 'Push key secrets must never be exposed in resolved recipients');
  assert(unlinkedRes && unlinkedRes.email === null && unlinkedRes.eligibleChannels.length === 0, 'Unlinked manager without email/consent has zero eligible channels');
  assert(resA.excluded.some((e: any) => e.role === 'VIEWER'), 'VIEWER excluded by default');
  assert(resA.excluded.some((e: any) => e.displayName === 'Revoked Mgr'), 'Inactive member excluded');

  // Cross-field isolation: Plot B must NOT include Plot A's manager, and Owner inherits account SMS consent!
  const resB = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_b', severity: 'CRITICAL' });
  assert.strictEqual(resB.recipients.length, 1, 'Plot B must only include owner (Plot A manager isolated)');
  assert(resB.recipients[0].eligibleChannels.includes('SMS') && resB.recipients[0].eligibleChannels.includes('EMAIL'), 'Plot B inherits owner account SMS + EMAIL consent');

  // Severity filtering: Plot A field pref minimumSeverity=WARNING excludes INFO
  const resAInfo = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_a', severity: 'INFO' });
  assert.deepStrictEqual(resAInfo.recipients.find((r: any) => r.farmerId === 'f_2e_owner')?.eligibleChannels, []);

  // --- Phase 2E-1 Audit Correction 1 & 2 Tests: Field-Level Inheritance & Account-Level Opt-Out ---
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e_c', '2E Plot C', 'f_2e_owner', 11.2, 77.2, 'Maize', 'Development', 'Loamy', 4.0, 'SNS-2E-C', 28.0, 13.0)`
  );
  await db.run(
    `INSERT INTO push_subscriptions (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active)
     VALUES ('psub-owner-1', 'FARMER', 'f_2e_owner', 'f_2e_owner', 'https://push.example/owner-1', 'owner_p256dh_key', 'owner_auth_key', 1)`
  );

  // Inheritance 1: Enable Push, SMS, and Email at account level with explicit consent
  const acctEnableAll = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      pushEnabled: true,
      pushConsent: true,
      smsEnabled: true,
      smsConsent: true,
      emailEnabled: true,
      emailConsent: true,
      minimumSeverity: 'WARNING',
      dailySummaryEnabled: false,
    })
  );
  assert.strictEqual(acctEnableAll.status, 200);

  // Inheritance 2-3: Create field preference containing ONLY minimumSeverity -> all 3 channels inherit!
  const putPlotCSeverityOnly = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      fieldId: 'fld_2e_c',
      minimumSeverity: 'INFO',
    })
  );
  const putPlotCSeverityJson = await putPlotCSeverityOnly.json();
  assert.strictEqual(putPlotCSeverityOnly.status, 200);
  assert.strictEqual(putPlotCSeverityJson.preferences.pushEnabled, null, 'Omitted field pushEnabled stored as NULL');
  assert.strictEqual(putPlotCSeverityJson.preferences.smsEnabled, null, 'Omitted field smsEnabled stored as NULL');
  assert.strictEqual(putPlotCSeverityJson.preferences.emailEnabled, null, 'Omitted field emailEnabled stored as NULL');

  const resCInfo = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_c', severity: 'INFO' });
  const ownerCInfo = resCInfo.recipients.find((r: any) => r.farmerId === 'f_2e_owner')!;
  assert.deepStrictEqual(
    ownerCInfo.eligibleChannels.sort(),
    ['EMAIL', 'PUSH', 'SMS'],
    'Field preference with only minimumSeverity must inherit PUSH, SMS, and EMAIL'
  );

  // Inheritance 4-5: Update only quiet hours on Plot C -> channel eligibility remains unchanged
  const putPlotCQuiet = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      fieldId: 'fld_2e_c',
      quietHoursEnabled: true,
      quietHoursStart: '23:00',
      quietHoursEnd: '05:00',
    })
  );
  assert.strictEqual(putPlotCQuiet.status, 200);
  const resCAfterQuiet = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_c', severity: 'INFO' });
  assert.deepStrictEqual(
    resCAfterQuiet.recipients.find((r: any) => r.farmerId === 'f_2e_owner')!.eligibleChannels.sort(),
    ['EMAIL', 'PUSH', 'SMS'],
    'Updating quiet hours must not disable inherited channels'
  );

  // Inheritance 6-8: Explicitly disable SMS on Plot C -> disabled only on Plot C, enabled on Plot B, account opt-out untouched
  const putPlotCSmsOff = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      fieldId: 'fld_2e_c',
      smsEnabled: false,
    })
  );
  assert.strictEqual(putPlotCSmsOff.status, 200);
  const resCAfterSmsOff = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_c', severity: 'INFO' });
  assert.deepStrictEqual(
    resCAfterSmsOff.recipients.find((r: any) => r.farmerId === 'f_2e_owner')!.eligibleChannels.sort(),
    ['EMAIL', 'PUSH'],
    'Disabling SMS on Plot C blocks SMS only on Plot C while keeping PUSH & EMAIL'
  );
  const resBAfterCSmsOff = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_b', severity: 'CRITICAL' });
  assert.deepStrictEqual(
    resBAfterCSmsOff.recipients[0].eligibleChannels.sort(),
    ['EMAIL', 'PUSH', 'SMS'],
    'Disabling SMS on Plot C must not affect Plot B'
  );

  // Inheritance 9: Change account-level preferences -> fields without explicit override inherit changes
  await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      dailySummaryEnabled: true,
      minimumSeverity: 'CRITICAL',
    })
  );
  const resBWarningAfterAcctCrit = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_b', severity: 'WARNING' });
  assert.deepStrictEqual(
    resBWarningAfterAcctCrit.recipients[0].eligibleChannels,
    [],
    'Plot B without minimumSeverity override must inherit account minimumSeverity=CRITICAL'
  );
  assert.strictEqual(resBWarningAfterAcctCrit.recipients[0].dailySummaryEnabled, true);
  const resCInfoAfterAcctDaily = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_c', severity: 'INFO' });
  assert.strictEqual(
    resCInfoAfterAcctDaily.recipients[0].dailySummaryEnabled,
    true,
    'Plot C without dailySummaryEnabled override must inherit account dailySummaryEnabled=true'
  );
  assert.deepStrictEqual(
    resCInfoAfterAcctDaily.recipients[0].eligibleChannels.sort(),
    ['EMAIL', 'PUSH'],
    'Plot C keeps its explicit minimumSeverity=INFO override while inheriting dailySummaryEnabled'
  );

  // Account-level opt-out enforcement (SMS + Email):
  // Step 1-2: Opt out SMS at account level
  const acctSmsOptOut = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      smsEnabled: false,
    })
  );
  assert.strictEqual(acctSmsOptOut.status, 200);
  // Step 3: Attempt field-level SMS re-consent -> rejected 409!
  const fieldSmsReconsent = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      fieldId: 'fld_2e_b',
      smsEnabled: true,
      smsConsent: true,
    })
  );
  assert.strictEqual(fieldSmsReconsent.status, 409, 'Field-level SMS re-consent must be blocked while account SMS opt-out is active');
  // Even if a pre-existing DB row had field sms_enabled=1 & newer sms_consent_at, resolver STILL blocks SMS across EVERY field!
  await db.run(
    `UPDATE notification_channel_preferences
        SET sms_enabled = 1, sms_consent_at = '2099-01-01T00:00:00.000Z', sms_opted_out_at = NULL
      WHERE scope_key = 'farmer:f_2e_owner:field:fld_2e_a'`
  );
  const resAAfterAcctSmsOut = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_a', severity: 'CRITICAL' });
  const resBAfterAcctSmsOut = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_b', severity: 'CRITICAL' });
  assert(!resAAfterAcctSmsOut.recipients.find((r: any) => r.farmerId === 'f_2e_owner')!.eligibleChannels.includes('SMS'), 'Account SMS opt-out must block SMS on Plot A regardless of field consent');
  assert(!resBAfterAcctSmsOut.recipients[0].eligibleChannels.includes('SMS'), 'Account SMS opt-out must block SMS on Plot B');
  // Push remains independent and unaffected by SMS opt-out
  assert(resBAfterAcctSmsOut.recipients[0].eligibleChannels.includes('PUSH'), 'Push remains eligible independently of SMS opt-out');

  // Step 6: Repeat opt-out sequence for Email
  const acctEmailOptOut = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      emailEnabled: false,
    })
  );
  assert.strictEqual(acctEmailOptOut.status, 200);
  const fieldEmailReconsent = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      fieldId: 'fld_2e_b',
      emailEnabled: true,
      emailConsent: true,
    })
  );
  assert.strictEqual(fieldEmailReconsent.status, 409, 'Field-level Email re-consent must be blocked while account Email opt-out is active');
  const resAAfterAcctEmailOut = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_a', severity: 'CRITICAL' });
  const resBAfterAcctEmailOut = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_b', severity: 'CRITICAL' });
  assert(!resAAfterAcctEmailOut.recipients.find((r: any) => r.farmerId === 'f_2e_owner')!.eligibleChannels.includes('EMAIL'), 'Account Email opt-out must block Email on Plot A');
  assert(!resBAfterAcctEmailOut.recipients[0].eligibleChannels.includes('EMAIL'), 'Account Email opt-out must block Email on Plot B');

  // Step 7-8: Explicitly re-consent SMS & Email at account level -> restored ONLY per resulting account & field preferences!
  // Plot C still has explicit sms_enabled = 0, while Plot B inherits account!
  const acctReconsent = await notifSettingsRoute.PUT(
    reqOf('http://localhost/api/settings/notifications', 'PUT', 'tok_owner', {
      smsEnabled: true,
      smsConsent: true,
      emailEnabled: true,
      emailConsent: true,
    })
  );
  assert.strictEqual(acctReconsent.status, 200);
  const resBAfterReconsent = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_b', severity: 'CRITICAL' });
  const resCAfterReconsent = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_c', severity: 'CRITICAL' });
  assert.deepStrictEqual(
    resBAfterReconsent.recipients[0].eligibleChannels.sort(),
    ['EMAIL', 'PUSH', 'SMS'],
    'Plot B (inheriting) restores SMS + EMAIL after explicit account re-consent'
  );
  assert.deepStrictEqual(
    resCAfterReconsent.recipients[0].eligibleChannels.sort(),
    ['EMAIL', 'PUSH'],
    'Plot C keeps its explicit field SMS disable even after account re-consent'
  );

  // Verify Push consent cannot inherit SMS or Email consent
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e_nopush', 'u_2e_nopush', '+919800000409', 'nopush@sasyam.ai', 'hash', 'No Push Consent')"
  );
  await db.run(
    "INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct) VALUES ('fld_2e_nopush', 'No Push Plot', 'f_2e_nopush', 11.3, 77.3, 'Cotton', 'Initial', 'Loamy', 2.0, 'SNS-2E-NP', 28.0, 13.0)"
  );
  await db.run(
    "INSERT INTO push_subscriptions (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active) VALUES ('psub-nopush', 'FARMER', 'f_2e_nopush', 'f_2e_nopush', 'https://push.example/np', 'k1', 'k2', 1)"
  );
  await db.run(
    `INSERT INTO notification_channel_preferences (id, farmer_id, field_id, scope_key, push_enabled, sms_enabled, email_enabled, sms_consent_at, email_consent_at, push_consent_at)
     VALUES ('npref-nopush', 'f_2e_nopush', NULL, 'farmer:f_2e_nopush:account', 1, 1, 1, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', NULL)`
  );
  const resNoPush = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e_nopush', severity: 'CRITICAL' });
  assert.deepStrictEqual(
    resNoPush.recipients[0].eligibleChannels.sort(),
    ['EMAIL', 'SMS'],
    'PUSH must never inherit SMS or Email consent when push_consent_at is NULL'
  );

  // --- Database Constraint & Outbox / Delivery Attempt Foundation Tests ---
  // Foreign key integrity
  let fkFailed = false;
  try {
    await db.run(
      "INSERT INTO field_alert_configs (id, field_id) VALUES ('bad-fac', 'nonexistent_field')"
    );
  } catch {
    fkFailed = true;
  }
  assert(fkFailed, 'field_alert_configs must enforce foreign key on field_id');

  // Unique endpoint on push_subscriptions
  let endpointDupFailed = false;
  try {
    await db.run(
      `INSERT INTO push_subscriptions (id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active)
       VALUES ('psub-dup', 'FARMER', 'f_2e_owner', 'f_2e_owner', 'https://push.example/mgr-1', 'k1', 'k2', 1)`
    );
  } catch {
    endpointDupFailed = true;
  }
  assert(endpointDupFailed, 'push_subscriptions.endpoint must be unique');

  // Partial unique index on notification_channel_preferences
  let dupPrefFailed = false;
  try {
    await db.run(
      `INSERT INTO notification_channel_preferences (id, farmer_id, field_id, scope_key)
       VALUES ('npref-dup', 'f_2e_owner', NULL, 'different_scope_key')`
    );
  } catch {
    dupPrefFailed = true;
  }
  assert(dupPrefFailed, 'Partial unique index must block duplicate account preference row');

  // Alerts dedup + historical preservation after RESOLVED
  await db.run(
    `INSERT INTO alerts (id, field_id, owner_id, alert_type, severity, status, deduplication_key, title, message, first_occurred_at, last_occurred_at)
     VALUES ('alt-1', 'fld_2e_a', 'f_2e_owner', 'MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'fld_2e_a:MOISTURE_CRITICAL', 'Critical moisture', 'Below configured threshold', '2026-12-04T00:00:00Z', '2026-12-04T00:00:00Z')`
  );
  let dupOpenAlertFailed = false;
  try {
    await db.run(
      `INSERT INTO alerts (id, field_id, owner_id, alert_type, severity, status, deduplication_key, title, message, first_occurred_at, last_occurred_at)
       VALUES ('alt-2', 'fld_2e_a', 'f_2e_owner', 'MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'fld_2e_a:MOISTURE_CRITICAL', 'Dup', 'Dup', '2026-12-04T00:05:00Z', '2026-12-04T00:05:00Z')`
    );
  } catch {
    dupOpenAlertFailed = true;
  }
  assert(dupOpenAlertFailed, 'Duplicate open alert with same deduplication_key must be rejected');

  // Resolve alt-1 and insert new historical occurrence alt-3 cleanly
  await db.run("UPDATE alerts SET status = 'RESOLVED', resolved_at = '2026-12-04T01:00:00Z', resolved_by = 'f_2e_owner' WHERE id = 'alt-1'");
  await db.run(
    `INSERT INTO alerts (id, field_id, owner_id, alert_type, severity, status, deduplication_key, title, message, first_occurred_at, last_occurred_at)
     VALUES ('alt-3', 'fld_2e_a', 'f_2e_owner', 'MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'fld_2e_a:MOISTURE_CRITICAL', 'Re-occurred', 'New occurrence after resolution', '2026-12-04T02:00:00Z', '2026-12-04T02:00:00Z')`
  );

  // Delivery outbox idempotency & independent status & multi-attempt history
  await db.run(
    `INSERT INTO notification_deliveries (id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role, channel, status, idempotency_key, attempt_count, sent_at)
     VALUES ('deliv-1', 'alt-1', 'fld_2e_a', 'FARMER', 'f_2e_owner', 'f_2e_owner', 'OWNER', 'EMAIL', 'SENT', 'idem:alt-1:f_2e_owner:EMAIL', 2, '2026-12-04T00:02:00Z')`
  );
  const delivRow = await db.get("SELECT status, delivered_at FROM notification_deliveries WHERE id = 'deliv-1'");
  assert(delivRow.status === 'SENT' && delivRow.delivered_at === null, 'SENT delivery does not imply DELIVERED');

  let dupIdemFailed = false;
  try {
    await db.run(
      `INSERT INTO notification_deliveries (id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role, channel, status, idempotency_key)
       VALUES ('deliv-dup', 'alt-1', 'fld_2e_a', 'FARMER', 'f_2e_owner', 'f_2e_owner', 'OWNER', 'EMAIL', 'QUEUED', 'idem:alt-1:f_2e_owner:EMAIL')`
    );
  } catch {
    dupIdemFailed = true;
  }
  assert(dupIdemFailed, 'Duplicate delivery idempotency_key must be rejected');

  await db.run(
    `INSERT INTO notification_delivery_attempts (id, delivery_id, attempt_number, provider, request_timestamp, response_timestamp, response_status, error_code, error_message, result)
     VALUES ('att-1', 'deliv-1', 1, 'sendgrid', '2026-12-04T00:01:00Z', '2026-12-04T00:01:01Z', 503, 'UPSTREAM_503', 'Service unavailable', 'RETRYABLE_FAILURE')`
  );
  await db.run(
    `INSERT INTO notification_delivery_attempts (id, delivery_id, attempt_number, provider, provider_message_id, request_timestamp, response_timestamp, response_status, result)
     VALUES ('att-2', 'deliv-1', 2, 'sendgrid', 'sg-msg-123', '2026-12-04T00:02:00Z', '2026-12-04T00:02:01Z', 202, 'SENT')`
  );
  let dupAttemptFailed = false;
  try {
    await db.run(
      `INSERT INTO notification_delivery_attempts (id, delivery_id, attempt_number, provider, request_timestamp, result)
       VALUES ('att-dup', 'deliv-1', 2, 'sendgrid', '2026-12-04T00:02:05Z', 'SENT')`
    );
  } catch {
    dupAttemptFailed = true;
  }
  assert(dupAttemptFailed, 'Duplicate attempt_number for same delivery_id must be rejected');

  console.log('SQLITE_2E1_OK');
}

async function runFreshSqliteChild() {
  const dbMod: any = await import('../lib/db');
  const initMod: any = await import('../lib/db/init');
  await initMod.initDatabase();
  const db = dbMod.db || dbMod.default?.db;
  const rows = await db.all(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('field_alert_configs','notification_channel_preferences','push_subscriptions','alerts','notification_deliveries','notification_delivery_attempts')"
  );
  assert.strictEqual(rows.length, 6, 'Fresh SQLite init must create all 6 Phase 2E-1 tables');
  console.log('FRESH_SQLITE_2E1_OK');
}

async function testPostgresSchemas(baseEnv: Record<string, string>) {
  console.log('[4/4] Verifying PostgreSQL fresh init & legacy upgrade with 007_multi_channel_notifications.sql...');
  const envUrl = baseEnv.DATABASE_URL || process.env.DATABASE_URL;
  if (!envUrl) {
    console.log('  SKIP: DATABASE_URL not configured; skipping PostgreSQL verification');
    return;
  }
  const { Pool } = await import('pg');
  const probePool = new Pool({ connectionString: envUrl, connectionTimeoutMillis: 10000 });
  const freshSchema = `test_p2e1_fresh_${Date.now()}`;
  const legacySchema = `test_p2e1_legacy_${Date.now()}`;

  const buildSchemaUrl = (schema: string) => {
    const u = new URL(envUrl);
    u.searchParams.set('options', `-c search_path=${schema}`);
    return u.toString();
  };

  const pgChildScript = `
    import assert from 'assert';
    async function main() {
      const mode = process.env.PG_MODE;
      const dbMod: any = await import('./lib/db');
      const initMod: any = await import('./lib/db/init');
      const db = dbMod.db || dbMod.default?.db;
      const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;
      if (mode === 'legacy_seed') {
        await db.exec(\`
          CREATE TABLE farmers (
            id VARCHAR(64) PRIMARY KEY,
            username VARCHAR(64) NOT NULL UNIQUE,
            phone VARCHAR(32) NOT NULL UNIQUE,
            email VARCHAR(128) NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            name VARCHAR(128) NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE fields (
            id VARCHAR(64) PRIMARY KEY,
            name VARCHAR(128) NOT NULL,
            farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
            latitude REAL NOT NULL,
            longitude REAL NOT NULL,
            crop_type VARCHAR(64) NOT NULL,
            crop_stage VARCHAR(64) NOT NULL,
            soil_type VARCHAR(64) NOT NULL,
            area_acres REAL NOT NULL,
            sensor_id VARCHAR(64) NOT NULL UNIQUE,
            field_capacity_pct REAL NOT NULL,
            wilting_point_pct REAL NOT NULL,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
          );
          CREATE TABLE irrigation_outcomes (
            id VARCHAR(64) PRIMARY KEY,
            prediction_id VARCHAR(64),
            field_id VARCHAR(64) NOT NULL,
            farmer_id VARCHAR(64) NOT NULL,
            actual_irrigation_at VARCHAR(64) NOT NULL,
            actual_volume_liters REAL NOT NULL,
            source VARCHAR(32) NOT NULL,
            review_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
            notes TEXT,
            reviewed_by VARCHAR(64),
            reviewed_at VARCHAR(64),
            created_at VARCHAR(64) NOT NULL
          );
          INSERT INTO farmers (id, username, phone, email, password_hash, name)
            VALUES ('pg_f1', 'pg_u1', '+919811112222', 'pg1@sasyam.ai', 'hash', 'PG Farmer');
          INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
            VALUES ('pg_fld1', 'PG Plot 1', 'pg_f1', 11.0, 77.0, 'Cotton', 'Mid-season', 'Clay Loam', 5.0, 'SNS-PG-1', 34.0, 19.0);
          INSERT INTO irrigation_outcomes (id, prediction_id, field_id, farmer_id, actual_irrigation_at, actual_volume_liters, source, review_status, notes, created_at)
            VALUES ('pg_out1', 'p1', 'pg_fld1', 'pg_f1', '2026-10-01T06:00:00Z', 900.0, 'FARMER_REPORTED', 'APPROVED', 'legacy row', '2026-10-01T07:00:00Z');
          CREATE TABLE notification_channel_preferences (
            id VARCHAR(64) PRIMARY KEY,
            farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
            field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
            principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
            principal_id VARCHAR(64),
            scope_key VARCHAR(160) NOT NULL UNIQUE,
            push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            minimum_severity VARCHAR(16) NOT NULL DEFAULT 'WARNING',
            daily_summary_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
            quiet_hours_start VARCHAR(5),
            quiet_hours_end VARCHAR(5),
            timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
            sms_consent_at VARCHAR(64),
            email_consent_at VARCHAR(64),
            push_consent_at VARCHAR(64),
            sms_opted_out_at VARCHAR(64),
            email_opted_out_at VARCHAR(64),
            created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
          );
          INSERT INTO notification_channel_preferences (
            id, farmer_id, field_id, scope_key, push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled, quiet_hours_enabled, timezone
          ) VALUES (
            'pg_pref_explicit_false', 'pg_f1', NULL, 'farmer:pg_f1:account', FALSE, FALSE, FALSE, 'CRITICAL', FALSE, FALSE, 'Asia/Kolkata'
          );
        \`);
        console.log('PG_SEEDED_OK');
        process.exit(0);
      }
      await initDatabase();
      // Verify idempotency by running 007 and 008 migrations a second time explicitly
      const fs = await import('fs');
      const path = await import('path');
      const m007 = fs.readFileSync(path.resolve(process.cwd(), 'lib/db/migrations/007_multi_channel_notifications.sql'), 'utf8');
      const m008 = fs.readFileSync(path.resolve(process.cwd(), 'lib/db/migrations/008_nullable_field_preference_overrides.sql'), 'utf8');
      await db.exec(m007);
      await db.exec(m008);
      await db.exec(m008);

      const tbls = await db.all(
        "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name IN ('field_alert_configs','notification_channel_preferences','push_subscriptions','alerts','notification_deliveries','notification_delivery_attempts')"
      );
      assert.strictEqual(tbls.length, 6, 'All 6 Phase 2E-1 tables must exist in PostgreSQL');

      const nullableCols = await db.all(
        "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'notification_channel_preferences' AND column_name IN ('push_enabled','sms_enabled','email_enabled','minimum_severity','daily_summary_enabled','quiet_hours_enabled','timezone')"
      );
      assert.strictEqual(nullableCols.length, 7);
      assert(nullableCols.every((c) => c.is_nullable === 'YES'), 'PG notification_channel_preferences override columns must be nullable');

      if (mode === 'legacy_verify') {
        const survived = await db.get("SELECT actual_volume_liters FROM irrigation_outcomes WHERE id = 'pg_out1'");
        assert(survived && Number(survived.actual_volume_liters) === 900, 'PG legacy outcome preserved');
        const survivedFld = await db.get("SELECT id FROM fields WHERE id = 'pg_fld1'");
        assert(survivedFld, 'PG legacy field preserved');
        const survivedPref = await db.get("SELECT push_enabled, sms_enabled, email_enabled, minimum_severity FROM notification_channel_preferences WHERE id = 'pg_pref_explicit_false'");
        assert(
          survivedPref &&
            survivedPref.push_enabled === false &&
            survivedPref.sms_enabled === false &&
            survivedPref.email_enabled === false &&
            survivedPref.minimum_severity === 'CRITICAL',
          'PG migration 008 must preserve explicit FALSE values verbatim'
        );
        await db.run(
          "INSERT INTO notification_channel_preferences (id, farmer_id, field_id, scope_key, minimum_severity) VALUES ('pg_pref_field_null', 'pg_f1', 'pg_fld1', 'farmer:pg_f1:field:pg_fld1', 'INFO')"
        );
      }
      console.log('PG_2E1_OK');
      process.exit(0);
    }
    main().catch((e) => { console.error(e); process.exit(1); });
  `;

  const runPgChild = (schemaUrl: string, mode: string) => {
    const env = { ...process.env, ...baseEnv, DATABASE_URL: schemaUrl, PG_MODE: mode };
    const r = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), '-e', pgChildScript],
      { env, encoding: 'utf8', timeout: 60000 }
    );
    if (r.status !== 0) {
      throw new Error(`PG mode=${mode} failed (${r.status}): ${r.stderr || r.stdout}`);
    }
    return r.stdout || '';
  };

  try {
    await probePool.query(`CREATE SCHEMA "${freshSchema}"`);
    const freshOut = runPgChild(buildSchemaUrl(freshSchema), 'fresh');
    check(freshOut.includes('PG_2E1_OK'), 'PostgreSQL fresh initialization + 007 idempotency passed');

    await probePool.query(`CREATE SCHEMA "${legacySchema}"`);
    runPgChild(buildSchemaUrl(legacySchema), 'legacy_seed');
    const legacyOut = runPgChild(buildSchemaUrl(legacySchema), 'legacy_verify');
    check(legacyOut.includes('PG_2E1_OK'), 'PostgreSQL legacy upgrade + data preservation + 007 idempotency passed');
  } finally {
    await probePool.query(`DROP SCHEMA IF EXISTS "${freshSchema}" CASCADE`).catch(() => {});
    await probePool.query(`DROP SCHEMA IF EXISTS "${legacySchema}" CASCADE`).catch(() => {});
    await probePool.end();
  }
}

async function main() {
  const mode = process.env.PHASE2E1_CHILD_MODE;
  if (mode === 'sqlite_legacy') {
    await runSqliteChildSuite();
    return;
  }
  if (mode === 'sqlite_fresh') {
    await runFreshSqliteChild();
    return;
  }

  console.log('\n================================================================');
  console.log('  SASYAM AI — PHASE 2E-1 NOTIFICATION FOUNDATION & DB TESTS');
  console.log('================================================================\n');

  testValidationHelpers();

  const fileEnv = loadEnvVars();
  const baseSqliteEnv = { ...process.env, ...fileEnv };
  delete baseSqliteEnv.DATABASE_URL;
  delete baseSqliteEnv.PGHOST;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2e1-'));
  const legacyDbPath = path.join(tmpDir, 'legacy_2e1.sqlite');
  const freshDbPath = path.join(tmpDir, 'fresh_2e1.sqlite');

  try {
    console.log('\n[2/4] Running isolated SQLite fresh initialization test...');
    const freshRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: { ...baseSqliteEnv, PHASE2E1_CHILD_MODE: 'sqlite_fresh', DATABASE_FILE: freshDbPath, REQUIRE_AUTH: 'true' },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      freshRes.status === 0 && (freshRes.stdout || '').includes('FRESH_SQLITE_2E1_OK'),
      'Fresh SQLite initialization created all 6 Phase 2E-1 tables',
      freshRes.stderr || freshRes.stdout
    );

    console.log('\n[3/4] Running isolated SQLite legacy migration, RBAC, consent, recipient resolution & outbox suite...');
    const legacyRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: { ...baseSqliteEnv, PHASE2E1_CHILD_MODE: 'sqlite_legacy', DATABASE_FILE: legacyDbPath, REQUIRE_AUTH: 'true' },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      legacyRes.status === 0 && (legacyRes.stdout || '').includes('SQLITE_2E1_OK'),
      'SQLite legacy migration, API RBAC, consent/opt-out, recipient resolution, and delivery outbox constraints passed',
      legacyRes.stderr || legacyRes.stdout
    );

    await testPostgresSchemas(fileEnv);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n======================================================`);
  console.log(`PHASE 2E-1 SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log(`======================================================`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
