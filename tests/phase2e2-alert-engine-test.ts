import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';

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
  options: { method?: string; token?: string; headers?: Record<string, string>; body?: any } = {}
) {
  const { NextRequest } = require('next/server');
  const headers = new Headers(options.headers || {});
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
  const {
    evaluateTelemetryAlerts,
    evaluateSensorOfflineAlerts,
    evaluateScheduleDelayAlerts,
    evaluateExecutionIssueAlerts,
  } = await import('../lib/notifications/alert-engine');
  const { ingestionQueue } = await import('../lib/pipeline/queue');
  const alertsRoute = await import('../app/api/alerts/route');
  const evaluateRoute = await import('../app/api/alerts/evaluate/route');
  const alertDetailRoute = await import('../app/api/alerts/[id]/route');
  const ackRoute = await import('../app/api/alerts/[id]/acknowledge/route');
  const resolveRoute = await import('../app/api/alerts/[id]/resolve/route');
  const muteRoute = await import('../app/api/alerts/[id]/mute/route');
  const sensorsHealthRoute = await import('../app/api/sensors/health/route');
  const execPatchRoute = await import('../app/api/irrigation/executions/[id]/route');
  const fieldsRoute = await import('../app/api/fields/route');
  const fieldDetailRoute = await import('../app/api/fields/[id]/route');
  const deviceTokenRoute = await import('../app/api/fields/[id]/device-token/route');
  const ingestTelemetryRoute = await import('../app/api/ingest/telemetry/route');
  const ingestBatchRoute = await import('../app/api/ingest/batch/route');
  const simulateRoute = await import('../app/api/simulate/route');
  const { validateTelemetryPayload } = await import('../lib/pipeline/validator');

  // Seed legacy plaintext token BEFORE initDatabase() to confirm migration hashes & clears plaintext
  await initDatabase();
  // Create a secondary isolated check for plaintext token migration using pre-init seed isn't needed if we also verify new provisioning stores only hash;
  // Let's also seed a legacy plaintext row and call a direct second migration pass or verify below.

  // Seed owners, manager, viewer, unrelated user, fields, sessions, sensors
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e2_owner', 'u_2e2_owner', '+919900000501', 'owner_2e2@sasyam.ai', 'hash', 'Owner 2E2')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e2_mgr', 'u_2e2_mgr', '+919900000502', 'mgr_2e2@sasyam.ai', 'hash', 'Manager 2E2')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e2_viewer', 'u_2e2_viewer', '+919900000503', 'viewer_2e2@sasyam.ai', 'hash', 'Viewer 2E2')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e2_other', 'u_2e2_other', '+919900000504', 'other_2e2@sasyam.ai', 'hash', 'Other 2E2')"
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, flow_rate_liters_per_min, flow_rate_origin)
     VALUES ('fld_2e2_cfg', 'Configured Field', 'f_2e2_owner', 11.0, 77.0, 'Cotton', 'Mid-season', 'Black Soil', 2.5, 'SNS-2E2-LIVE', 38.0, 22.0, 60, 'MEASURED')`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, flow_rate_liters_per_min, flow_rate_origin)
     VALUES ('fld_2e2_null', 'Unconfigured Thresholds Field', 'f_2e2_owner', 11.1, 77.1, 'Maize', 'Initial', 'Loamy', 2.0, 'SNS-2E2-NULL', 28.0, 13.0, 50, 'MEASURED')`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e2_other', 'Foreign Owner Field', 'f_2e2_other', 12.0, 78.0, 'Paddy', 'Mid-season', 'Clay', 1.5, 'SNS-2E2-OTH', 40.0, 24.0)`
  );

  const futureExpiry = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e2_owner', 'f_2e2_owner', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e2_mgr', 'f_2e2_mgr', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e2_viewer', 'f_2e2_viewer', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e2_other', 'f_2e2_other', ?)", [futureExpiry]);

  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e2_mgr', 'f_2e2_owner', '+919900000502', 'mgr_2e2@sasyam.ai', 'Manager 2E2', 'MANAGER', '["fld_2e2_cfg"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e2_viewer', 'f_2e2_owner', '+919900000503', 'viewer_2e2@sasyam.ai', 'Viewer 2E2', 'VIEWER', '["fld_2e2_cfg"]', 'ACTIVE')`
  );

  // Explicit per-field alert config: critical=18, warning=24, excessive=39, offline=25, grace=20, cooldown=60
  await db.run(
    `INSERT INTO field_alert_configs (
       id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct,
       excessive_moisture_threshold_pct, sensor_offline_minutes, schedule_lead_minutes,
       schedule_grace_minutes, cooldown_minutes
     ) VALUES ('cfg_2e2_1', 'fld_2e2_cfg', ?, 18, 24, 39, 25, 60, 20, 60)`,
    [db.toBool(true)]
  );
  // Second field intentionally has NULL moisture thresholds
  await db.run(
    `INSERT INTO field_alert_configs (
       id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct,
       excessive_moisture_threshold_pct, sensor_offline_minutes, schedule_lead_minutes,
       schedule_grace_minutes, cooldown_minutes
     ) VALUES ('cfg_2e2_null', 'fld_2e2_null', ?, NULL, NULL, NULL, 30, 60, 30, 60)`,
    [db.toBool(true)]
  );

  const { hashDeviceToken } = await import('../lib/pipeline/device-auth');
  const initialLiveDeviceToken = 'tok_live_init_2e2_secret';
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source, device_token_hash, device_token_prefix) VALUES ('SNS-2E2-LIVE', 'fld_2e2_cfg', 'ESP32', 'ONLINE', 'HARDWARE', ?, 'tok_live_init_2e2')",
    [hashDeviceToken(initialLiveDeviceToken)]
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source) VALUES ('SNS-2E2-NULL', 'fld_2e2_null', 'ESP32', 'ONLINE', 'HARDWARE')"
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source) VALUES ('SNS-2E2-SIM', 'fld_2e2_cfg', 'SIMULATOR', 'ONLINE', 'SIMULATED')"
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source) VALUES ('SNS-2E2-OTH', 'fld_2e2_other', 'ESP32', 'ONLINE', 'HARDWARE')"
  );

  const t0 = new Date('2026-11-01T10:00:00.000Z');

  // 1. Null thresholds must NEVER fabricate agronomic defaults or trigger moisture alerts
  const nullEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_null',
    sensorId: 'SNS-2E2-NULL',
    soilMoisturePct: 5,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(nullEval.created.length, 0, 'NULL moisture thresholds must not create alerts');
  assert(
    nullEval.skipped.some((s) => s.reasonCode === 'CRITICAL_THRESHOLD_NULL') &&
      nullEval.skipped.some((s) => s.reasonCode === 'WARNING_THRESHOLD_NULL'),
    'NULL thresholds must log explicit skipped reasons'
  );

  // 2. Telemetry quality & provenance filters
  const flaggedEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 12,
    timestamp: t0.toISOString(),
    status: 'FLAGGED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(flaggedEval.created.length, 0, 'FLAGGED telemetry must never create operational alerts');

  const rejectedEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 12,
    timestamp: t0.toISOString(),
    status: 'REJECTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(rejectedEval.created.length, 0, 'REJECTED telemetry must never create operational alerts');

  const simEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 12,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'DEMO_SIMULATED',
    now: t0,
  });
  assert.strictEqual(simEval.created.length, 0, 'DEMO_SIMULATED telemetry must never create real operational alerts');

  const futureEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 12,
    timestamp: new Date(t0.getTime() + 10 * 60 * 1000).toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(futureEval.created.length, 0, 'Future-skewed timestamp (>5m) must be skipped');

  // 3. Valid moisture threshold alerts: WARNING, CRITICAL, EXCESSIVE + deduplication + lifecycle
  const warnEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 22.5,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(warnEval.created.length, 1, 'Low moisture <= warning (24) creates 1 WARNING alert');
  assert.strictEqual(warnEval.created[0].alertType, 'LOW_SOIL_MOISTURE_WARNING');
  assert.strictEqual(warnEval.created[0].severity, 'WARNING');
  assert.strictEqual(warnEval.created[0].metricValue, 22.5);
  assert.strictEqual(warnEval.created[0].thresholdValue, 24);
  const warnAlertId = warnEval.created[0].id;

  // Duplicate warning occurrence within ACTIVE state increments occurrence_count, no second row
  const t1 = new Date(t0.getTime() + 5 * 60 * 1000);
  const warnDup = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 21.0,
    timestamp: t1.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t1,
  });
  assert.strictEqual(warnDup.created.length, 0);
  assert.strictEqual(warnDup.deduplicated.length, 1);
  assert.strictEqual(warnDup.deduplicated[0].id, warnAlertId);
  assert.strictEqual(warnDup.deduplicated[0].occurrenceCount, 2);

  // Critical drop creates LOW_SOIL_MOISTURE_CRITICAL independently (never masked by WARNING!)
  const t2 = new Date(t0.getTime() + 10 * 60 * 1000);
  const critEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 16.5,
    timestamp: t2.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t2,
  });
  assert.strictEqual(critEval.created.length, 1, 'Critical drop creates LOW_SOIL_MOISTURE_CRITICAL');
  assert.strictEqual(critEval.created[0].severity, 'CRITICAL');
  const critAlertId = critEval.created[0].id;

  // Excessive moisture creates EXCESSIVE_SOIL_MOISTURE
  const excEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 43.0,
    timestamp: t2.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t2,
  });
  assert.strictEqual(excEval.created.length, 1, 'High moisture >= excessive (39) creates EXCESSIVE_SOIL_MOISTURE');
  assert.strictEqual(excEval.created[0].alertType, 'EXCESSIVE_SOIL_MOISTURE');

  // 4. Lifecycle transitions + RBAC + Cooldown
  // Unauthenticated GET -> 401
  const unauthGet = await alertsRoute.GET(makeRequest('http://localhost/api/alerts'));
  assert.strictEqual(unauthGet.status, 401, 'Unauthenticated GET /api/alerts must return 401');

  // Viewer READ succeeds (for fld_2e2_cfg only), WRITE fails (403)
  const viewerListRes = await alertsRoute.GET(
    makeRequest('http://localhost/api/alerts?farmerId=f_2e2_other', { token: 'tok_2e2_viewer' })
  );
  assert.strictEqual(viewerListRes.status, 200);
  const viewerListData = await viewerListRes.json();
  assert(
    viewerListData.alerts.length >= 3 &&
      viewerListData.alerts.every((a: any) => a.fieldId === 'fld_2e2_cfg' && a.canOperate === false),
    'Viewer sees only authorized field alerts with canOperate=false (ignores spoofed farmerId)'
  );

  const viewerAck = await ackRoute.POST(
    makeRequest(`http://localhost/api/alerts/${critAlertId}/acknowledge`, {
      method: 'POST',
      token: 'tok_2e2_viewer',
    }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual(viewerAck.status, 403, 'Viewer cannot acknowledge alerts (403)');

  const viewerResolve = await resolveRoute.POST(
    makeRequest(`http://localhost/api/alerts/${critAlertId}/resolve`, {
      method: 'POST',
      token: 'tok_2e2_viewer',
      body: { resolutionNote: 'try' },
    }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual(viewerResolve.status, 403, 'Viewer cannot resolve alerts (403)');

  const viewerMute = await muteRoute.POST(
    makeRequest(`http://localhost/api/alerts/${critAlertId}/mute`, {
      method: 'POST',
      token: 'tok_2e2_viewer',
      body: { muteMinutes: 60 },
    }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual(viewerMute.status, 403, 'Viewer cannot mute alerts (403)');

  const viewerOtherField = await alertsRoute.GET(
    makeRequest('http://localhost/api/alerts?fieldId=fld_2e2_other', { token: 'tok_2e2_viewer' })
  );
  assert.strictEqual(viewerOtherField.status, 403, 'Unauthorized field filter returns 403');

  // Manager CAN acknowledge on assigned field fld_2e2_cfg
  const mgrAck = await ackRoute.POST(
    makeRequest(`http://localhost/api/alerts/${critAlertId}/acknowledge`, {
      method: 'POST',
      token: 'tok_2e2_mgr',
    }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual(mgrAck.status, 200, 'Manager can acknowledge field alert');
  const mgrAckData = await mgrAck.json();
  assert.strictEqual(mgrAckData.alert.status, 'ACKNOWLEDGED');
  assert.strictEqual(mgrAckData.alert.acknowledgedBy, 'f_2e2_mgr');

  // Repeating critical moisture while ACKNOWLEDGED keeps status ACKNOWLEDGED and increments occurrences
  const t3 = new Date(t0.getTime() + 15 * 60 * 1000);
  const critWhileAck = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 15.0,
    timestamp: t3.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t3,
  });
  assert.strictEqual(critWhileAck.acknowledgedMaintained.length, 1);
  assert.strictEqual(critWhileAck.acknowledgedMaintained[0].status, 'ACKNOWLEDGED');
  assert.strictEqual(critWhileAck.acknowledgedMaintained[0].occurrenceCount, 2);

  // Mute validation + mute suppression + mute expiration reactivation
  const badMute = await muteRoute.POST(
    makeRequest(`http://localhost/api/alerts/${warnAlertId}/mute`, {
      method: 'POST',
      token: 'tok_2e2_owner',
      body: { muteMinutes: 0 },
    }),
    { params: { id: warnAlertId } }
  );
  assert.strictEqual(badMute.status, 400, 'Rejects muteMinutes=0');

  const muteNow = new Date();
  const okMute = await muteRoute.POST(
    makeRequest(`http://localhost/api/alerts/${warnAlertId}/mute`, {
      method: 'POST',
      token: 'tok_2e2_owner',
      body: { mutedUntil: new Date(muteNow.getTime() + 30 * 60 * 1000).toISOString() },
    }),
    { params: { id: warnAlertId } }
  );
  assert.strictEqual(okMute.status, 200, 'Owner can mute alert with valid mutedUntil');
  const okMuteData = await okMute.json();
  assert.strictEqual(okMuteData.alert.status, 'MUTED');

  // Re-evaluate before mute expiry -> remains MUTED
  const duringMute = new Date(muteNow.getTime() + 2 * 60 * 1000);
  const mutedDuringWindow = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 22.0,
    timestamp: duringMute.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: duringMute,
  });
  assert.strictEqual(mutedDuringWindow.mutedSuppressed.length, 1);
  assert.strictEqual(mutedDuringWindow.mutedSuppressed[0].status, 'MUTED');

  // Re-evaluate AFTER mute expiry -> reactivates to ACTIVE
  const afterMute = new Date(muteNow.getTime() + 35 * 60 * 1000);
  const reactivatedEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 21.5,
    timestamp: afterMute.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: afterMute,
  });
  assert.strictEqual(reactivatedEval.reactivated.length, 1);
  assert.strictEqual(reactivatedEval.reactivated[0].status, 'ACTIVE');
  assert.strictEqual(reactivatedEval.reactivated[0].mutedUntil, null);

  // Resolve + cooldown check (60m cooldown configured on fld_2e2_cfg)
  const resolveRes = await resolveRoute.POST(
    makeRequest(`http://localhost/api/alerts/${critAlertId}/resolve`, {
      method: 'POST',
      token: 'tok_2e2_mgr',
      body: { resolutionNote: 'Irrigated emergency cycle' },
    }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual(resolveRes.status, 200);
  const resolvedData = await resolveRes.json();
  assert.strictEqual(resolvedData.alert.status, 'RESOLVED');

  // Cannot acknowledge or mute a resolved alert (409)
  const ackResolved = await ackRoute.POST(
    makeRequest(`http://localhost/api/alerts/${critAlertId}/acknowledge`, {
      method: 'POST',
      token: 'tok_2e2_owner',
    }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual(ackResolved.status, 409, 'Resolved alerts reject acknowledge with 409');

  // Evaluate immediately (now = real now, within 60m of resolved_at just written at real now!)
  const realNow = new Date();
  const inCooldownEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 14.0,
    timestamp: realNow.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: realNow,
  });
  assert.strictEqual(inCooldownEval.cooldownSuppressed.length, 1, 'Re-trigger inside cooldown is suppressed');

  // Evaluate past cooldown -> creates NEW alert row, preserving old resolved row
  const pastCooldown = new Date(realNow.getTime() + 65 * 60 * 1000);
  const postCooldownEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_cfg',
    sensorId: 'SNS-2E2-LIVE',
    soilMoisturePct: 14.0,
    timestamp: new Date(realNow.getTime() + 61 * 60 * 1000).toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: pastCooldown,
  });
  assert.strictEqual(postCooldownEval.created.length, 1, 'Post-cooldown recurrence creates a new ACTIVE alert');
  assert.notStrictEqual(postCooldownEval.created[0].id, critAlertId, 'Historical resolved alert must stay distinct');

  const oldResolvedStillResolved = await alertDetailRoute.GET(
    makeRequest(`http://localhost/api/alerts/${critAlertId}`, { token: 'tok_2e2_owner' }),
    { params: { id: critAlertId } }
  );
  assert.strictEqual((await oldResolvedStillResolved.json()).alert.status, 'RESOLVED');

  // 5. IngestionQueueManager integration (LIVE_INGEST ACCEPTED vs DEMO_SIMULATED)
  const queueNowIso = new Date().toISOString();
  await (ingestionQueue as any).processTask({
    ticketId: 'tkt_2e2_sim',
    source: 'mqtt',
    dataOrigin: 'DEMO_SIMULATED',
    receivedAt: queueNowIso,
    retryCount: 0,
    payload: {
      sensorId: 'SNS-2E2-SIM',
      fieldId: 'fld_2e2_cfg',
      soilMoisturePct: 10.0,
      soilTempC: 25.0,
      batteryPct: 90,
      timestamp: queueNowIso,
    },
  });
  const afterSimCount = await db.get<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM alerts WHERE field_id = 'fld_2e2_cfg' AND sensor_id = 'SNS-2E2-SIM'"
  );
  assert.strictEqual(Number(afterSimCount?.cnt || 0), 0, 'IngestionQueueManager DEMO_SIMULATED must not generate alerts');

  // Trigger LIVE_INGEST EXCESSIVE via ingestionQueue on a fresh field-config or update existing
  await db.run(
    "UPDATE alerts SET status = 'RESOLVED', resolved_at = '2020-01-01T00:00:00.000Z' WHERE field_id = 'fld_2e2_cfg' AND alert_type = 'EXCESSIVE_SOIL_MOISTURE'"
  );
  await (ingestionQueue as any).processTask({
    ticketId: 'tkt_2e2_live',
    source: 'mqtt',
    dataOrigin: 'LIVE_INGEST',
    receivedAt: queueNowIso,
    retryCount: 0,
    payload: {
      sensorId: 'SNS-2E2-LIVE',
      fieldId: 'fld_2e2_cfg',
      deviceToken: initialLiveDeviceToken,
      soilMoisturePct: 45.5,
      soilTempC: 26.0,
      batteryPct: 88,
      timestamp: queueNowIso,
    },
  });
  const liveExcessiveAlert = await db.get<any>(
    "SELECT * FROM alerts WHERE field_id = 'fld_2e2_cfg' AND alert_type = 'EXCESSIVE_SOIL_MOISTURE' AND status = 'ACTIVE'"
  );
  assert(liveExcessiveAlert && Number(liveExcessiveAlert.metric_value) === 45.5, 'LIVE_INGEST queue task must automatically create alert');

  // 6. Sensor Offline Alerts (real vs simulated + GET /api/sensors/health + POST /api/alerts/evaluate)
  const offlineAgoIso = new Date(Date.now() - 40 * 60 * 1000).toISOString();
  await db.run("UPDATE sensors SET last_seen = ?, data_source = 'HARDWARE' WHERE id = 'SNS-2E2-LIVE'", [offlineAgoIso]);
  await db.run(
    "UPDATE current_reading SET timestamp = ?, data_origin = 'LIVE_INGEST' WHERE sensor_id = 'SNS-2E2-LIVE'",
    [offlineAgoIso]
  );
  await db.run("UPDATE sensors SET last_seen = ?, data_source = 'SIMULATED' WHERE id = 'SNS-2E2-SIM'", [offlineAgoIso]);
  await db.run(
    "UPDATE current_reading SET timestamp = ?, data_origin = 'SIMULATED' WHERE sensor_id = 'SNS-2E2-SIM'",
    [offlineAgoIso]
  );

  // Trigger via server-side sweep endpoint (POST /api/alerts/evaluate) WITHOUT opening sensor health UI
  const sweepRes = await evaluateRoute.POST(
    makeRequest('http://localhost/api/alerts/evaluate', {
      method: 'POST',
      token: 'tok_2e2_mgr',
      body: { fieldId: 'fld_2e2_cfg' },
    })
  );
  assert.strictEqual(sweepRes.status, 200);
  const offlineLiveAlert = await db.get<any>(
    "SELECT * FROM alerts WHERE field_id = 'fld_2e2_cfg' AND alert_type = 'SENSOR_OFFLINE' AND sensor_id = 'SNS-2E2-LIVE' AND status = 'ACTIVE'"
  );
  const offlineSimAlert = await db.get<any>(
    "SELECT * FROM alerts WHERE sensor_id = 'SNS-2E2-SIM' AND alert_type = 'SENSOR_OFFLINE'"
  );
  assert(offlineLiveAlert, 'Live offline sensor triggers SENSOR_OFFLINE alert');
  assert(!offlineSimAlert, 'Simulated offline sensor must NEVER trigger SENSOR_OFFLINE alert');

  // Also ensure GET /api/sensors/health triggers dedup cleanly without duplicate rows
  const shRes = await sensorsHealthRoute.GET(makeRequest('http://localhost/api/sensors/health'));
  assert.strictEqual(shRes.status, 200);
  const offlineCount = await db.get<{ cnt: number }>(
    "SELECT COUNT(*) AS cnt FROM alerts WHERE field_id = 'fld_2e2_cfg' AND deduplication_key = 'field:fld_2e2_cfg:SENSOR_OFFLINE:SNS-2E2-LIVE' AND status IN ('ACTIVE','ACKNOWLEDGED','MUTED')"
  );
  assert.strictEqual(Number(offlineCount?.cnt), 1, 'Repeated sensor health checks must deduplicate SENSOR_OFFLINE alert');

  // 7. Schedule Delay Alerts (overdue SCHEDULED vs COMPLETED/CANCELLED/DEMO)
  const pastDueIso = new Date(Date.now() - 45 * 60 * 1000).toISOString();
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_due', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 20000, 'VERIFIED')`,
    [pastDueIso]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_cancelled', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'CANCELLED', ?, 20, 5, 20000, 'VERIFIED')`,
    [pastDueIso]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_demo', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 20000, 'DEMO')`,
    [pastDueIso]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_done', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 20000, 'VERIFIED')`,
    [pastDueIso]
  );
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, planned_volume_liters, recorded_by)
     VALUES ('exec_2e2_done', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_done', 'COMPLETED', 20000, 'f_2e2_owner')`
  );

  const schedEval = await evaluateScheduleDelayAlerts({ fieldId: 'fld_2e2_cfg' });
  assert.strictEqual(schedEval.created.length, 1, 'Only truly overdue unexecuted live SCHEDULED cycle raises delay alert');
  assert.strictEqual(schedEval.created[0].scheduleId, 'sched_2e2_due');
  assert.strictEqual(schedEval.created[0].alertType, 'IRRIGATION_SCHEDULE_DELAY');

  // 8. Execution Issue Alerts (PARTIALLY_COMPLETED / fault vs routine CANCELLED)
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_fail', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 30, 8, 25000, 'VERIFIED')`,
    [new Date().toISOString()]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_rout_cancel', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 30, 8, 25000, 'VERIFIED')`,
    [new Date().toISOString()]
  );

  const execStartIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, actual_start_time, planned_volume_liters, interrupted, recorded_by)
     VALUES ('exec_2e2_partial', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_fail', 'IN_PROGRESS', ?, 25000, ?, 'f_2e2_owner')`,
    [execStartIso, db.toBool(false)]
  );
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, deviation_reason, interrupted, recorded_by)
     VALUES ('exec_2e2_routine_cancel', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_rout_cancel', 'CANCELLED', 'Farmer observed light local rain', ?, 'f_2e2_owner')`,
    [db.toBool(false)]
  );

  // Routine cancel must NOT trigger an alert
  const routineExecEval = await evaluateExecutionIssueAlerts({ executionId: 'exec_2e2_routine_cancel' });
  assert.strictEqual(routineExecEval.created.length, 0, 'Routine farmer CANCELLED must not raise execution failure alert');

  // Transition IN_PROGRESS -> PARTIALLY_COMPLETED with operator-reported interrupted=true (+ spoofed verification fields ignored)
  const execPatchRes = await execPatchRoute.PATCH(
    makeRequest('http://localhost/api/irrigation/executions/exec_2e2_partial', {
      method: 'PATCH',
      token: 'tok_2e2_owner',
      body: {
        executionStatus: 'PARTIALLY_COMPLETED',
        actualEndTime: new Date().toISOString(),
        actualDurationMinutes: 10,
        interrupted: true,
        verifiedFault: true,
        independentlyVerified: true,
        deviationReason: 'Pump pressure fault',
      },
    }),
    { params: { id: 'exec_2e2_partial' } }
  );
  assert.strictEqual(execPatchRes.status, 200, 'PATCH execution to PARTIALLY_COMPLETED succeeds');
  const execPatchJson = await execPatchRes.json();
  assert(
    execPatchJson.evidenceClassification?.evidenceOrigin === 'OPERATOR_REPORTED' &&
      execPatchJson.evidenceClassification?.independentlyVerified === false,
    'API clearly labels operator-reported interruption as not independently verified'
  );

  const execFailAlert = await db.get<any>(
    "SELECT * FROM alerts WHERE execution_id = 'exec_2e2_partial' AND alert_type = 'IRRIGATION_EXECUTION_FAILURE'"
  );
  assert(
    execFailAlert && execFailAlert.severity === 'WARNING',
    'Operator-reported interruption produces WARNING (never client-controlled CRITICAL)'
  );
  const execFailMeta = JSON.parse(execFailAlert.metadata_json || '{}');
  assert(
    execFailMeta.evidenceOrigin === 'OPERATOR_REPORTED' && execFailMeta.independentlyVerified === false,
    'Execution alert metadata records unverified operator-reported provenance'
  );

  // Verify foreign alert isolation (owner/other user cannot access)
  await db.run(
    `INSERT INTO alerts (
       id, field_id, owner_id, alert_type, severity, status, deduplication_key,
       title, message, occurrence_count, first_occurred_at, last_occurred_at
     ) VALUES ('ALT-2E2-FOREIGN', 'fld_2e2_other', 'f_2e2_other', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'field:fld_2e2_other:SENSOR_OFFLINE:SNS-2E2-OTH',
       'Foreign Offline', 'Foreign message', 1, ?, ?)`,
    [queueNowIso, queueNowIso]
  );

  const foreignGet = await alertDetailRoute.GET(
    makeRequest('http://localhost/api/alerts/ALT-2E2-FOREIGN', { token: 'tok_2e2_owner' }),
    { params: { id: 'ALT-2E2-FOREIGN' } }
  );
  assert.strictEqual(foreignGet.status, 403, 'Owner cannot read unrelated farmer alert');

  const ownerListRes = await alertsRoute.GET(
    makeRequest('http://localhost/api/alerts?status=ACTIVE,ACKNOWLEDGED,MUTED,RESOLVED', { token: 'tok_2e2_owner' })
  );
  const ownerListJson = await ownerListRes.json();
  assert(!ownerListJson.alerts.some((a: any) => a.id === 'ALT-2E2-FOREIGN'), 'List alerts excludes foreign owner alerts');
  assert(Array.isArray(ownerListJson.weeklyTrend) && ownerListJson.weeklyTrend.length === 7, 'API returns 7-day trend computed from DB');

  // =======================================================================
  // Phase 2E-2A Hardening Tests
  // =======================================================================

  // A. Legacy NULL-token sensors must FAIL CLOSED on public LIVE_INGEST
  const nullCredPayload = {
    sensorId: 'SNS-2E2-NULL',
    fieldId: 'fld_2e2_null',
    timestamp: new Date().toISOString(),
    soilMoisturePct: 20.0,
    soilTempC: 24.0,
    batteryPct: 90,
  };
  const nullDirectCheck = await validateTelemetryPayload(nullCredPayload, 'rest');
  assert(!nullDirectCheck.isValid && nullDirectCheck.reasonCode === 'AUTH_FAILED', 'Validator fails closed when sensor has NULL credential');

  const nullIngestRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      headers: { 'x-device-token': 'any-random-token' },
      body: nullCredPayload,
    })
  );
  assert.strictEqual(nullIngestRes.status, 401, 'Public POST /api/ingest/telemetry rejects sensor with NULL credential (401)');

  // Verify legacy plaintext device_token migrates idempotently to SHA-256 device_token_hash and clears plaintext
  const legacyToken = 'legacy_plain_secret_987';
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e2_leg', 'Legacy Token Field', 'f_2e2_owner', 11.2, 77.2, 'Wheat', 'Initial', 'Loamy', 1.5, 'SNS-2E2-LEG', 28.0, 13.0)`
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source, device_token) VALUES ('SNS-2E2-LEG', 'fld_2e2_leg', 'Sasyam-Node-v1', 'ONLINE', 'HARDWARE', ?)",
    [legacyToken]
  );
  (global as any).__sasyam_db_initialized__ = false;
  await initDatabase();
  const migratedLeg = await db.get<any>('SELECT device_token, device_token_hash FROM sensors WHERE id = ?', ['SNS-2E2-LEG']);
  assert(
    migratedLeg && migratedLeg.device_token === null && typeof migratedLeg.device_token_hash === 'string' && migratedLeg.device_token_hash.length === 64,
    'Legacy plaintext device_token migrates to SHA-256 hash and clears plaintext'
  );
  const legIngestRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      headers: { 'x-device-token': legacyToken },
      body: { sensorId: 'SNS-2E2-LEG', fieldId: 'fld_2e2_leg', timestamp: new Date().toISOString(), soilMoisturePct: 24, soilTempC: 25, batteryPct: 90 },
    })
  );
  assert.strictEqual(legIngestRes.status, 202, 'Migrated legacy sensor authenticates with its original token');

  // B. Provision field & sensor via POST /api/fields -> generates cryptographic hash, returns token once, never exposes on GET
  const createFieldRes = await fieldsRoute.POST(
    makeRequest('http://localhost/api/fields', {
      method: 'POST',
      token: 'tok_2e2_owner',
      body: {
        name: 'Hardened Field',
        latitude: 11.25,
        longitude: 77.35,
        cropType: 'Cotton',
        cropStage: 'Mid-season',
        soilType: 'Loamy',
        areaAcres: 2.0,
        sensorId: 'SNS-2E2-PROV',
      },
    })
  );
  assert.strictEqual(createFieldRes.status, 201, 'POST /api/fields provisions field and device token');
  const createFieldData = await createFieldRes.json();
  const provFieldId = createFieldData.data.id;
  const provToken = createFieldData.deviceCredentials?.deviceToken;
  assert(typeof provToken === 'string' && provToken.startsWith('sasyam_dev_') && provToken.length >= 30, 'Provisioned token is cryptographically prefixed and returned once');

  const storedSensorRow = await db.get<any>('SELECT device_token, device_token_hash, device_token_prefix FROM sensors WHERE id = ?', ['SNS-2E2-PROV']);
  assert(storedSensorRow && storedSensorRow.device_token === null && typeof storedSensorRow.device_token_hash === 'string' && storedSensorRow.device_token_hash.length === 64, 'DB stores SHA-256 device_token_hash and leaves plaintext device_token NULL');

  const fieldDetailRes = await fieldDetailRoute.GET(
    makeRequest(`http://localhost/api/fields/${provFieldId}`, { token: 'tok_2e2_owner' }),
    { params: { id: provFieldId } }
  );
  const fieldDetailText = JSON.stringify(await fieldDetailRes.json());
  assert(!fieldDetailText.includes(provToken) && !fieldDetailText.includes(storedSensorRow.device_token_hash), 'GET /api/fields/[id] never exposes plaintext token or hash');

  // C. RBAC on POST /api/fields/[id]/device-token: VIEWER & MANAGER -> 403, OWNER -> 201 rotation
  const viewerRotRes = await deviceTokenRoute.POST(
    makeRequest('http://localhost/api/fields/fld_2e2_cfg/device-token', { method: 'POST', token: 'tok_2e2_viewer' }),
    { params: { id: 'fld_2e2_cfg' } }
  );
  assert.strictEqual(viewerRotRes.status, 403, 'VIEWER cannot provision/rotate device token');

  const mgrRotRes = await deviceTokenRoute.POST(
    makeRequest('http://localhost/api/fields/fld_2e2_cfg/device-token', { method: 'POST', token: 'tok_2e2_mgr' }),
    { params: { id: 'fld_2e2_cfg' } }
  );
  assert.strictEqual(mgrRotRes.status, 403, 'MANAGER cannot provision/rotate device token (ADMIN/OWNER only)');

  const ownerProvCfgRes = await deviceTokenRoute.POST(
    makeRequest('http://localhost/api/fields/fld_2e2_cfg/device-token', {
      method: 'POST',
      token: 'tok_2e2_owner',
      body: { activateHardware: true },
    }),
    { params: { id: 'fld_2e2_cfg' } }
  );
  assert.strictEqual(ownerProvCfgRes.status, 201, 'OWNER can provision/rotate device token on fld_2e2_cfg');
  const cfgToken = (await ownerProvCfgRes.json()).deviceToken;

  const metaGetRes = await deviceTokenRoute.GET(
    makeRequest('http://localhost/api/fields/fld_2e2_cfg/device-token', { token: 'tok_2e2_owner' }),
    { params: { id: 'fld_2e2_cfg' } }
  );
  const metaJson = await metaGetRes.json();
  assert(metaGetRes.status === 200 && metaJson.deviceTokenConfigured === true && !('deviceToken' in metaJson), 'GET device-token returns non-secret metadata only');

  // D. Complete telemetry authentication matrix (single + batch + spoofing + simulated)
  const validTs = new Date().toISOString();
  // Missing token
  const missTokRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      body: { sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, timestamp: validTs, soilMoisturePct: 20, soilTempC: 24, batteryPct: 85 },
    })
  );
  assert.strictEqual(missTokRes.status, 401, 'Missing device token rejected (401)');

  // Incorrect token
  const wrongTokRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      headers: { 'x-device-token': 'sasyam_dev_incorrect_token_value' },
      body: { sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, timestamp: validTs, soilMoisturePct: 20, soilTempC: 24, batteryPct: 85 },
    })
  );
  assert.strictEqual(wrongTokRes.status, 401, 'Incorrect device token rejected (401)');

  // Valid token belonging to WRONG sensor (cfgToken used for SNS-2E2-PROV)
  const crossSensorTokRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      headers: { 'x-device-token': cfgToken },
      body: { sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, timestamp: validTs, soilMoisturePct: 20, soilTempC: 24, batteryPct: 85 },
    })
  );
  assert.strictEqual(crossSensorTokRes.status, 401, 'Valid token from wrong sensor rejected (401)');

  // Valid sensor token with mismatched field ID
  const wrongFieldRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      headers: { 'x-device-token': provToken },
      body: { sensorId: 'SNS-2E2-PROV', fieldId: 'fld_2e2_cfg', timestamp: validTs, soilMoisturePct: 20, soilTempC: 24, batteryPct: 85 },
    })
  );
  assert.strictEqual(wrongFieldRes.status, 403, 'Valid sensor token with mismatched fieldId rejected (403 FIELD_MISMATCH)');

  // Valid sensor credential succeeds (202)
  const okIngestRes = await ingestTelemetryRoute.POST(
    makeRequest('http://localhost/api/ingest/telemetry', {
      method: 'POST',
      headers: { 'x-device-token': provToken },
      body: { sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, timestamp: validTs, soilMoisturePct: 20, soilTempC: 24, batteryPct: 85 },
    })
  );
  assert.strictEqual(okIngestRes.status, 202, 'Provisioned sensor with valid token accepted (202)');

  // Batch ingestion without authentication -> 401
  const batchNoAuth = await ingestBatchRoute.POST(
    makeRequest('http://localhost/api/ingest/batch', {
      method: 'POST',
      body: [{ sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, timestamp: new Date(Date.now() - 120000).toISOString(), soilMoisturePct: 21, soilTempC: 24, batteryPct: 84 }],
    })
  );
  assert.strictEqual(batchNoAuth.status, 401, 'Batch ingestion without authentication rejected (401)');

  // Batch with shared header for SNS-2E2-PROV mixed with SNS-2E2-LIVE -> rejected because shared header cannot authenticate unrelated sensor!
  const batchCrossSensor = await ingestBatchRoute.POST(
    makeRequest('http://localhost/api/ingest/batch', {
      method: 'POST',
      headers: { 'x-device-token': provToken },
      body: [
        { sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, timestamp: new Date(Date.now() - 180000).toISOString(), soilMoisturePct: 21, soilTempC: 24, batteryPct: 84 },
        { sensorId: 'SNS-2E2-LIVE', fieldId: 'fld_2e2_cfg', timestamp: new Date(Date.now() - 180000).toISOString(), soilMoisturePct: 21, soilTempC: 24, batteryPct: 84 },
      ],
    })
  );
  assert.strictEqual(batchCrossSensor.status, 401, 'Shared batch header token cannot authenticate unrelated second sensor');

  // Valid authenticated batch (per-item tokens / header token matching items)
  const batchOk = await ingestBatchRoute.POST(
    makeRequest('http://localhost/api/ingest/batch', {
      method: 'POST',
      body: [
        { sensorId: 'SNS-2E2-PROV', fieldId: provFieldId, deviceToken: provToken, timestamp: new Date(Date.now() - 240000).toISOString(), soilMoisturePct: 22, soilTempC: 24, batteryPct: 83 },
        { sensorId: 'SNS-2E2-LIVE', fieldId: 'fld_2e2_cfg', deviceToken: cfgToken, timestamp: new Date(Date.now() - 240000).toISOString(), soilMoisturePct: 28, soilTempC: 24, batteryPct: 83 },
      ],
    })
  );
  assert.strictEqual(batchOk.status, 202, 'Authenticated batch items accepted cleanly (202)');

  // Drain LIVE_INGEST items before configuring thresholds on provFieldId for simulation isolation check
  for (let i = 0; i < 60; i++) {
    const s = ingestionQueue.getStats();
    if (!s.isProcessing && s.queueLength === 0) break;
    await new Promise((r) => setTimeout(r, 25));
  }

  // Caller attempts to spoof LIVE_INGEST via /api/simulate -> stays DEMO_SIMULATED and generates 0 alerts
  await db.run(
    `INSERT INTO field_alert_configs (id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct)
     VALUES ('cfg_2e2_prov', ?, ?, 25, 30)`,
    [provFieldId, db.toBool(true)]
  );
  const spoofSimRes = await simulateRoute.POST(
    makeRequest('http://localhost/api/simulate', {
      method: 'POST',
      token: 'tok_2e2_owner',
      body: { fieldId: provFieldId, mode: 'valid', dataOrigin: 'LIVE_INGEST' },
    })
  );
  assert.strictEqual(spoofSimRes.status, 200);
  const spoofSimJson = await spoofSimRes.json();
  assert.strictEqual(spoofSimJson.receipt?.dataOrigin, 'DEMO_SIMULATED', 'Simulate endpoint refuses caller LIVE_INGEST spoofing and remains DEMO_SIMULATED');

  // Drain simulated task cleanly before checking alert count
  for (let i = 0; i < 60; i++) {
    const s = ingestionQueue.getStats();
    if (!s.isProcessing && s.queueLength === 0) break;
    await new Promise((r) => setTimeout(r, 25));
  }
  const simAlertsProv = await db.get<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM alerts WHERE field_id = ?', [provFieldId]);
  assert.strictEqual(Number(simAlertsProv?.cnt || 0), 0, 'Simulated telemetry generates zero operational alerts');

  // E. Execution classification without keyword heuristics & PARTIALLY_COMPLETED not forcing interrupted=true
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_kw_1', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 10000, 'VERIFIED')`,
    [validTs]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_kw_2', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 10000, 'VERIFIED')`,
    [validTs]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_kw_3', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 10000, 'VERIFIED')`,
    [validTs]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_part_warn', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 10000, 'VERIFIED')`,
    [validTs]
  );

  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, deviation_reason, farmer_notes, interrupted, recorded_by)
     VALUES ('exec_2e2_kw_pump', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_kw_1', 'CANCELLED', 'pump schedule changed', 'turned off pump early due to rain', ?, 'f_2e2_owner')`,
    [db.toBool(false)]
  );
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, deviation_reason, farmer_notes, interrupted, recorded_by)
     VALUES ('exec_2e2_kw_dry', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_kw_2', 'SKIPPED', 'field not dry yet', 'closed valve for weeding', ?, 'f_2e2_owner')`,
    [db.toBool(false)]
  );
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, deviation_reason, farmer_notes, interrupted, recorded_by)
     VALUES ('exec_2e2_kw_trip', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_kw_3', 'CANCELLED', 'Personal schedule', 'family trip', ?, 'f_2e2_owner')`,
    [db.toBool(false)]
  );

  for (const eid of ['exec_2e2_kw_pump', 'exec_2e2_kw_dry', 'exec_2e2_kw_trip']) {
    const r = await evaluateExecutionIssueAlerts({ executionId: eid });
    assert.strictEqual(r.created.length, 0, `Free-text comments on ${eid} must NOT create execution failure alert`);
  }

  // PARTIALLY_COMPLETED without interrupted=true -> stays interrupted=false & creates WARNING review alert (not CRITICAL!)
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, actual_start_time, planned_volume_liters, interrupted, recorded_by)
     VALUES ('exec_2e2_part_warn', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_part_warn', 'IN_PROGRESS', ?, 10000, ?, 'f_2e2_owner')`,
    [execStartIso, db.toBool(false)]
  );
  const partWarnRes = await execPatchRoute.PATCH(
    makeRequest('http://localhost/api/irrigation/executions/exec_2e2_part_warn', {
      method: 'PATCH',
      token: 'tok_2e2_owner',
      body: {
        executionStatus: 'PARTIALLY_COMPLETED',
        actualEndTime: new Date().toISOString(),
        actualDurationMinutes: 10,
      },
    }),
    { params: { id: 'exec_2e2_part_warn' } }
  );
  assert.strictEqual(partWarnRes.status, 200);
  const partWarnBody = await partWarnRes.json();
  assert.strictEqual(partWarnBody.execution.interrupted, false, 'PATCH PARTIALLY_COMPLETED does not force interrupted=true');
  const partWarnAlert = await db.get<any>("SELECT * FROM alerts WHERE execution_id = 'exec_2e2_part_warn'");
  assert(partWarnAlert && partWarnAlert.severity === 'WARNING', 'Uninterrupted PARTIALLY_COMPLETED creates WARNING alert');

  // F. Offline severity: below threshold (0 alerts), above threshold (WARNING), >120m stays WARNING (no undocumented heuristic)
  const baseEvalTime = new Date('2026-12-01T12:00:00.000Z');
  await db.run("UPDATE fields SET sensor_id = 'SNS-2E2-NULL' WHERE id = 'fld_2e2_null'");
  // fld_2e2_null has sensor_offline_minutes = 30
  await db.run("UPDATE sensors SET last_seen = ?, data_source = 'HARDWARE' WHERE id = 'SNS-2E2-NULL'", [
    new Date(baseEvalTime.getTime() - 20 * 60000).toISOString(), // 20m < 30m
  ]);
  const belowOff = await evaluateSensorOfflineAlerts({ fieldId: 'fld_2e2_null', now: baseEvalTime });
  assert.strictEqual(belowOff.created.length, 0, 'Offline duration 20m < 30m threshold triggers 0 alerts');

  await db.run("UPDATE sensors SET last_seen = ?, data_source = 'HARDWARE' WHERE id = 'SNS-2E2-NULL'", [
    new Date(baseEvalTime.getTime() - 180 * 60000).toISOString(), // 180m >= 30m AND > 120m
  ]);
  const highOff = await evaluateSensorOfflineAlerts({ fieldId: 'fld_2e2_null', now: baseEvalTime });
  assert.strictEqual(highOff.created.length, 1);
  assert.strictEqual(highOff.created[0].severity, 'WARNING', '180m offline stays WARNING without undocumented 120m escalation heuristic');

  const repeatOff = await evaluateSensorOfflineAlerts({
    fieldId: 'fld_2e2_null',
    now: new Date(baseEvalTime.getTime() + 60 * 60000),
  });
  assert.strictEqual(repeatOff.deduplicated.length, 1);
  assert.strictEqual(repeatOff.deduplicated[0].severity, 'WARNING');
  assert.strictEqual(repeatOff.deduplicated[0].occurrenceCount, 2);

  // G. Atomic concurrent occurrence_count updates
  const concTime = new Date('2026-12-01T14:00:00.000Z');
  await db.run(
    "UPDATE field_alert_configs SET critical_moisture_threshold_pct = 15 WHERE field_id = 'fld_2e2_null'"
  );
  const seedAlert = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e2_null',
    sensorId: 'SNS-2E2-NULL',
    soilMoisturePct: 10,
    timestamp: concTime.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: concTime,
  });
  assert.strictEqual(seedAlert.created.length, 1);
  const concurrentCalls = 8;
  await Promise.all(
    Array.from({ length: concurrentCalls }, (_, idx) =>
      evaluateTelemetryAlerts({
        fieldId: 'fld_2e2_null',
        sensorId: 'SNS-2E2-NULL',
        soilMoisturePct: 10,
        timestamp: new Date(concTime.getTime() + (idx + 1) * 1000).toISOString(),
        status: 'ACCEPTED',
        dataOrigin: 'LIVE_INGEST',
        now: new Date(concTime.getTime() + (idx + 1) * 1000),
      })
    )
  );
  const concRows = await db.all<any>(
    "SELECT occurrence_count FROM alerts WHERE field_id = 'fld_2e2_null' AND alert_type = 'LOW_SOIL_MOISTURE_CRITICAL' AND status = 'ACTIVE'"
  );
  assert.strictEqual(concRows.length, 1, 'Concurrent evaluation creates zero duplicate open alert rows');
  assert.strictEqual(Number(concRows[0].occurrence_count), 1 + concurrentCalls, `Atomic SQL increment preserves all ${concurrentCalls} concurrent occurrences`);

  // H. CRON_SECRET verification + MANAGER unassigned-field restriction on POST /api/alerts/evaluate
  const savedCron = process.env.CRON_SECRET;
  try {
    delete process.env.CRON_SECRET;
    const unconfMissingRes = await evaluateRoute.POST(
      makeRequest('http://localhost/api/alerts/evaluate', { method: 'POST', body: {} })
    );
    assert.strictEqual(unconfMissingRes.status, 401, 'Missing CRON_SECRET & session fails closed (401)');

    const unconfHdrRes = await evaluateRoute.POST(
      makeRequest('http://localhost/api/alerts/evaluate', {
        method: 'POST',
        headers: { 'x-cron-secret': 'attempt-secret' },
        body: {},
      })
    );
    assert.strictEqual(unconfHdrRes.status, 401, 'Supplied x-cron-secret when CRON_SECRET unset returns 401');

    process.env.CRON_SECRET = 'super_secret_cron_value_2026';
    const noHdrCron = await evaluateRoute.POST(
      makeRequest('http://localhost/api/alerts/evaluate', { method: 'POST', body: {} })
    );
    assert.strictEqual(noHdrCron.status, 401, 'Missing x-cron-secret header returns 401');

    const badLenCron = await evaluateRoute.POST(
      makeRequest('http://localhost/api/alerts/evaluate', {
        method: 'POST',
        headers: { 'x-cron-secret': 'short' },
        body: {},
      })
    );
    assert.strictEqual(badLenCron.status, 401, 'Different-length x-cron-secret returns 401');

    const badSameLenCron = await evaluateRoute.POST(
      makeRequest('http://localhost/api/alerts/evaluate', {
        method: 'POST',
        headers: { 'x-cron-secret': 'super_secret_cron_value_9999' },
        body: {},
      })
    );
    assert.strictEqual(badSameLenCron.status, 401, 'Invalid same-length x-cron-secret returns 401');

    const validCronRes = await evaluateRoute.POST(
      makeRequest('http://localhost/api/alerts/evaluate', {
        method: 'POST',
        headers: { 'x-cron-secret': 'super_secret_cron_value_2026' },
        body: {},
      })
    );
    assert.strictEqual(validCronRes.status, 200, 'Valid x-cron-secret triggers fleet sweep (200)');
  } finally {
    if (savedCron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = savedCron;
  }

  // RBAC: MANAGER cannot evaluate unassigned fld_2e2_null; VIEWER cannot evaluate any field
  const mgrUnassignedEval = await evaluateRoute.POST(
    makeRequest('http://localhost/api/alerts/evaluate', {
      method: 'POST',
      token: 'tok_2e2_mgr',
      body: { fieldId: 'fld_2e2_null' },
    })
  );
  assert.strictEqual(mgrUnassignedEval.status, 403, 'MANAGER cannot evaluate unassigned owner field (403)');

  const viewerEval = await evaluateRoute.POST(
    makeRequest('http://localhost/api/alerts/evaluate', {
      method: 'POST',
      token: 'tok_2e2_viewer',
      body: { fieldId: 'fld_2e2_cfg' },
    })
  );
  assert.strictEqual(viewerEval.status, 403, 'VIEWER cannot trigger evaluation (403)');

  // =======================================================================
  // Phase 2E-2B Hardening Tests: Production Auth & Execution Interruption
  // =======================================================================
  const { getAuthenticatedFarmer } = await import('../lib/auth/farmer');
  const { middleware } = await import('../middleware');
  const execListRoute = await import('../app/api/irrigation/executions/route');
  const { mqttManager } = await import('../lib/mqtt/mqtt-simulator');

  // I. Lifecycle invalid interruption states: PENDING + interrupted=true rejected in API AND ignored in alert engine
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_pend_int', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 10000, 'VERIFIED')`,
    [validTs]
  );
  const pendIntApiRes = await execListRoute.POST(
    makeRequest('http://localhost/api/irrigation/executions', {
      method: 'POST',
      token: 'tok_2e2_owner',
      body: {
        scheduleId: 'sched_2e2_pend_int',
        executionStatus: 'PENDING',
        interrupted: true,
      },
    })
  );
  assert.strictEqual(pendIntApiRes.status, 409, 'POST execution rejects PENDING + interrupted=true (409)');

  // Even if legacy/corrupted DB row exists with PENDING + interrupted=true, alert engine skips it cleanly
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, planned_volume_liters, interrupted, recorded_by)
     VALUES ('exec_2e2_pend_db_int', 'fld_2e2_cfg', 'f_2e2_owner', 'sched_2e2_pend_int', 'PENDING', 10000, ?, 'f_2e2_owner')`,
    [db.toBool(true)]
  );
  const pendDbEval = await evaluateExecutionIssueAlerts({ executionId: 'exec_2e2_pend_db_int' });
  assert.strictEqual(pendDbEval.created.length, 0, 'Unstarted PENDING execution with interrupted=true never creates alert');
  assert(
    pendDbEval.skipped.some((s) => s.reasonCode === 'SKIPPED_UNSTARTED_PENDING_EXECUTION'),
    'Logs SKIPPED_UNSTARTED_PENDING_EXECUTION for interrupted PENDING row'
  );

  // Explicit operator-reported interruption on IN_PROGRESS execution -> at most WARNING (never CRITICAL)
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin)
     VALUES ('sched_2e2_inprog_int', 'f_2e2_owner', 'fld_2e2_cfg', 'MANUAL', 'SCHEDULED', ?, 20, 5, 10000, 'VERIFIED')`,
    [validTs]
  );
  const inProgStartRes = await execListRoute.POST(
    makeRequest('http://localhost/api/irrigation/executions', {
      method: 'POST',
      token: 'tok_2e2_mgr',
      body: {
        scheduleId: 'sched_2e2_inprog_int',
        executionStatus: 'IN_PROGRESS',
        actualStartTime: new Date(Date.now() - 120000).toISOString(),
        interrupted: true,
        deviationReason: 'Operator halted pump',
      },
    })
  );
  assert.strictEqual(inProgStartRes.status, 201, 'Manager can record IN_PROGRESS with operator-reported interruption');
  const inProgExecId = (await inProgStartRes.json()).execution.id;
  const inProgAlert = await db.get<any>('SELECT * FROM alerts WHERE execution_id = ?', [inProgExecId]);
  assert(inProgAlert && inProgAlert.severity === 'WARNING', 'Operator-reported interruption produces WARNING, never CRITICAL');

  // J. MQTT simulator subtopic authentication guard
  const unauthMqttStatus = await mqttManager.handleIncomingMessage(
    'sasyam/fld_2e2_cfg/SNS-2E2-LIVE/status',
    JSON.stringify({ status: 'OFFLINE' }),
    'LIVE_INGEST'
  );
  assert(unauthMqttStatus?.rejected === true, 'MQTT LIVE_INGEST /status packet without device token is rejected');

  // K. Production authentication fail-closed matrix (NODE_ENV === 'production')
  const envMutable = process.env as Record<string, string | undefined>;
  const origNodeEnv = envMutable.NODE_ENV;
  const origReqAuth = envMutable.REQUIRE_AUTH;
  const origEnableDemo = envMutable.ENABLE_DEMO_ACCOUNT;

  // Ensure demo farmer exists in SQLite so we prove fallback refuses to return it in production
  const demoExists = await db.get<{ id: string }>("SELECT id FROM farmers WHERE username = 'farmer_sethu'");
  if (!demoExists) {
    await db.run(
      "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('farmer_sethu', 'farmer_sethu', '+919876543210', 'sethu@sasyam.ai', 'hash', 'Sethu Raman')"
    );
  }

  try {
    // Case 1: production + REQUIRE_AUTH unset
    envMutable.NODE_ENV = 'production';
    delete envMutable.REQUIRE_AUTH;
    delete envMutable.ENABLE_DEMO_ACCOUNT;

    assert.strictEqual(
      await getAuthenticatedFarmer(makeRequest('http://localhost/api/alerts')),
      null,
      'Production + REQUIRE_AUTH unset returns null (no farmer_sethu fallback)'
    );
    assert.strictEqual(
      (await alertsRoute.GET(makeRequest('http://localhost/api/alerts'))).status,
      401,
      'Production + REQUIRE_AUTH unset returns 401 on GET /api/alerts'
    );
    assert.strictEqual(
      (await fieldsRoute.GET(makeRequest('http://localhost/api/fields'))).status,
      401,
      'Production + REQUIRE_AUTH unset returns 401 on GET /api/fields'
    );
    assert.strictEqual(
      (
        await deviceTokenRoute.POST(
          makeRequest('http://localhost/api/fields/fld_2e2_cfg/device-token', { method: 'POST' }),
          { params: { id: 'fld_2e2_cfg' } }
        )
      ).status,
      401,
      'Production + REQUIRE_AUTH unset returns 401 on POST /api/fields/[id]/device-token'
    );
    assert.strictEqual(
      (await execListRoute.GET(makeRequest('http://localhost/api/irrigation/executions'))).status,
      401,
      'Production + REQUIRE_AUTH unset returns 401 on GET /api/irrigation/executions'
    );

    // Case 2: production + REQUIRE_AUTH=false
    envMutable.REQUIRE_AUTH = 'false';
    assert.strictEqual(
      await getAuthenticatedFarmer(makeRequest('http://localhost/api/fields')),
      null,
      'Production + REQUIRE_AUTH=false still fails closed'
    );
    assert.strictEqual(
      (await middleware(makeRequest('http://localhost/api/fields'))).status,
      401,
      'Middleware enforces 401 on /api/fields in production even when REQUIRE_AUTH=false'
    );
    assert.strictEqual(
      (await middleware(makeRequest('http://localhost/api/alerts'))).status,
      401,
      'Middleware enforces 401 on /api/alerts in production'
    );
    assert.strictEqual(
      (await middleware(makeRequest('http://localhost/api/irrigation/executions'))).status,
      401,
      'Middleware enforces 401 on /api/irrigation/executions in production'
    );
    assert.strictEqual(
      (await middleware(makeRequest('http://localhost/api/alerts/evaluate', { method: 'POST' }))).status,
      200,
      'Middleware lets /api/alerts/evaluate pass through to route CRON_SECRET / session check'
    );

    // Case 3: production + REQUIRE_AUTH=false + ENABLE_DEMO_ACCOUNT=true
    envMutable.ENABLE_DEMO_ACCOUNT = 'true';
    assert.strictEqual(
      await getAuthenticatedFarmer(makeRequest('http://localhost/api/alerts')),
      null,
      'Production + ENABLE_DEMO_ACCOUNT=true still disables demo fallback'
    );

    // Case 4: Valid authenticated OWNER / MANAGER / VIEWER sessions still succeed in production
    assert.strictEqual(
      (await alertsRoute.GET(makeRequest('http://localhost/api/alerts', { token: 'tok_2e2_owner' }))).status,
      200,
      'Valid OWNER session works in production'
    );
    assert.strictEqual(
      (await fieldsRoute.GET(makeRequest('http://localhost/api/fields', { token: 'tok_2e2_viewer' }))).status,
      200,
      'Valid VIEWER session works in production'
    );

    // Case 5: Non-production development mode preserves explicit demo fallback when permitted
    envMutable.NODE_ENV = 'development';
    envMutable.REQUIRE_AUTH = 'false';
    envMutable.ENABLE_DEMO_ACCOUNT = 'true';
    const devFallbackFarmer = await getAuthenticatedFarmer(makeRequest('http://localhost/api/fields'));
    assert(
      devFallbackFarmer && devFallbackFarmer.username === 'farmer_sethu',
      'Non-production development mode with REQUIRE_AUTH=false & ENABLE_DEMO_ACCOUNT=true preserves demo fallback'
    );
  } finally {
    envMutable.NODE_ENV = origNodeEnv;
    if (origReqAuth === undefined) delete envMutable.REQUIRE_AUTH;
    else envMutable.REQUIRE_AUTH = origReqAuth;
    if (origEnableDemo === undefined) delete envMutable.ENABLE_DEMO_ACCOUNT;
    else envMutable.ENABLE_DEMO_ACCOUNT = origEnableDemo;
  }

  console.log('SQLITE_2E2_OK');
}

async function testPostgresChildSuite(baseEnv: Record<string, string>) {
  const dbUrl = baseEnv.DATABASE_URL || process.env.DATABASE_URL;
  if (!dbUrl && !baseEnv.PGHOST && !process.env.PGHOST) {
    console.log('  INFO: PostgreSQL env vars absent; skipping live PostgreSQL child verification.');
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

  const schemaName = `sasyam_p2e2_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const urlObj = new URL(pgUrl);
  const encSchema = encodeURIComponent(schemaName);
  const sep = urlObj.search ? '&' : '?';
  const schemaUrl = `${pgUrl}${sep}options=-csearch_path%3D${encSchema}`;

  const pgChildScript = `
    import assert from 'assert';
    import { db } from './lib/db';
    import { initDatabase } from './lib/db/init';
    import {
      evaluateTelemetryAlerts,
      evaluateSensorOfflineAlerts,
      evaluateScheduleDelayAlerts,
      evaluateExecutionIssueAlerts,
      acknowledgeAlert,
      muteAlert,
      resolveAlert,
    } from './lib/notifications/alert-engine';

    async function run() {
      await initDatabase();
      await db.run("INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('pg_2e2_o', 'pg_2e2_u', '+919911000501', 'pg2e2@sasyam.ai', 'hash', 'PG Owner')");
      await db.run("INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct) VALUES ('pg_2e2_f', 'PG Field', 'pg_2e2_o', 11.0, 77.0, 'Cotton', 'Mid-season', 'Loamy', 2.0, 'PG-SNS-1', 28.0, 13.0)");
      await db.run("INSERT INTO field_alert_configs (id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct, sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes) VALUES ('pg_cfg_1', 'pg_2e2_f', TRUE, 16, 22, 36, 25, 60, 15, 30)");
      await db.run("INSERT INTO sensors (id, field_id, model, status, data_source, last_seen) VALUES ('PG-SNS-1', 'pg_2e2_f', 'ESP32', 'ONLINE', 'HARDWARE', ?)", [new Date(Date.now() - 180 * 60000).toISOString()]);

      const tNow = new Date();
      const tel1 = await evaluateTelemetryAlerts({
        fieldId: 'pg_2e2_f',
        sensorId: 'PG-SNS-1',
        soilMoisturePct: 14.5,
        timestamp: tNow.toISOString(),
        status: 'ACCEPTED',
        dataOrigin: 'LIVE_INGEST',
        now: tNow,
      });
      assert.strictEqual(tel1.created.length, 1);

      await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          evaluateTelemetryAlerts({
            fieldId: 'pg_2e2_f',
            sensorId: 'PG-SNS-1',
            soilMoisturePct: 14.0,
            timestamp: tNow.toISOString(),
            status: 'ACCEPTED',
            dataOrigin: 'LIVE_INGEST',
            now: new Date(tNow.getTime() + (idx + 1) * 1000),
          })
        )
      );
      const pgOcc = await db.get<{ occurrence_count: number }>(
        'SELECT occurrence_count FROM alerts WHERE id = ?',
        [tel1.created[0].id]
      );
      assert.strictEqual(Number(pgOcc?.occurrence_count), 6, 'PG atomic concurrent increment preserves all 6 occurrences');

      const off = await evaluateSensorOfflineAlerts({ fieldId: 'pg_2e2_f', now: tNow });
      assert.strictEqual(off.created.length, 1);
      assert.strictEqual(off.created[0].severity, 'WARNING', 'PG >120m offline remains WARNING (no hardcoded escalation)');

      const pastIso = new Date(Date.now() - 30 * 60000).toISOString();
      await db.run("INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin) VALUES ('pg_s1', 'pg_2e2_o', 'pg_2e2_f', 'MANUAL', 'SCHEDULED', ?, 15, 5, 10000, 'VERIFIED')", [pastIso]);
      const del = await evaluateScheduleDelayAlerts({ fieldId: 'pg_2e2_f', now: tNow });
      assert.strictEqual(del.created.length, 1);

      await db.run("INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, execution_status, interrupted, deviation_reason) VALUES ('pg_ex1', 'pg_2e2_f', 'pg_2e2_o', 'pg_s1', 'PARTIALLY_COMPLETED', TRUE, 'Valve fault')");
      const exe = await evaluateExecutionIssueAlerts({ executionId: 'pg_ex1', now: tNow });
      assert.strictEqual(exe.created.length, 1);
      assert.strictEqual(exe.created[0].severity, 'WARNING', 'PG operator-reported interruption stays WARNING');

      const ack = await acknowledgeAlert(tel1.created[0].id, 'pg_2e2_o', tNow);
      assert(ack.ok && ack.alert?.status === 'ACKNOWLEDGED');
      const mut = await muteAlert(off.created[0].id, 'pg_2e2_o', { muteMinutes: 45 }, tNow);
      assert(mut.ok && mut.alert?.status === 'MUTED');
      const res = await resolveAlert(tel1.created[0].id, 'pg_2e2_o', 'Fixed in PG', tNow);
      assert(res.ok && res.alert?.status === 'RESOLVED');

      console.log('PG_2E2_OK');
      process.exit(0);
    }
    run().catch((e) => { console.error(e); process.exit(1); });
  `;

  console.log('\n[3/3] Running live PostgreSQL Phase 2E-2 suite...');
  try {
    await probePool.query(`CREATE SCHEMA "${schemaName}"`);
    const env = { ...process.env, ...baseEnv, DATABASE_URL: schemaUrl };
    const r = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), '-e', pgChildScript],
      { env, encoding: 'utf8', timeout: 60000 }
    );
    check(
      r.status === 0 && (r.stdout || '').includes('PG_2E2_OK'),
      'PostgreSQL alert engine rules, deduplication, and lifecycle transitions passed',
      r.stderr || r.stdout
    );
  } finally {
    await probePool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
    await probePool.end();
  }
}

async function main() {
  if (process.env.PHASE2E2_CHILD_MODE === 'sqlite') {
    await runCoreChildSuite();
    return;
  }

  console.log('\n================================================================');
  console.log('  SASYAM AI — PHASE 2E-2 RULE-BASED ALERT ENGINE & API TESTS');
  console.log('================================================================\n');

  // 1. Static check: AlertsManager uses backend APIs and has no mock data / localStorage
  console.log('[1/3] Checking AlertsManager UI implementation...');
  const alertsMgrSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/alerts/AlertsManager.tsx'),
    'utf8'
  );
  check(!alertsMgrSource.includes('sample-alt-'), 'AlertsManager contains no hardcoded sample alerts');
  check(!alertsMgrSource.includes('sasyam_alert_resolutions'), 'AlertsManager does not store resolutions in localStorage');
  check(!alertsMgrSource.includes('sasyam_alert_mutes'), 'AlertsManager does not store mutes in localStorage');
  check(alertsMgrSource.includes('/api/alerts'), 'AlertsManager fetches persistent alerts from /api/alerts');

  // 2. Isolated SQLite full test suite
  console.log('\n[2/3] Running isolated SQLite alert engine, lifecycle, dedup, cooldown, RBAC & hooks suite...');
  const fileEnv = loadEnvVars();
  const baseSqliteEnv = { ...process.env, ...fileEnv };
  delete baseSqliteEnv.DATABASE_URL;
  delete baseSqliteEnv.PGHOST;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2e2-'));
  const sqlitePath = path.join(tmpDir, 'p2e2.sqlite');

  try {
    const childRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: { ...baseSqliteEnv, PHASE2E2_CHILD_MODE: 'sqlite', DATABASE_FILE: sqlitePath, REQUIRE_AUTH: 'true' },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      childRes.status === 0 && (childRes.stdout || '').includes('SQLITE_2E2_OK'),
      'SQLite Phase 2E-2 rules, provenance, dedup, cooldown, hooks, and RBAC passed',
      childRes.stderr || childRes.stdout
    );

    await testPostgresChildSuite(fileEnv);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\n======================================================`);
  console.log(`PHASE 2E-2 SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log(`======================================================`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
