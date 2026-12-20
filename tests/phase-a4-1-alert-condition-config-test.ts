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

function makeReq(url: string, method: 'GET' | 'PUT', token?: string | null, body?: unknown): NextRequest {
  const headers: Record<string, string> = {};
  if (method === 'PUT') headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function runChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const acctDefaultsRoute = await import('../app/api/settings/alert-defaults/route');
  const fieldConfigRoute = await import('../app/api/fields/[id]/alert-config/route');
  const alertEngine = await import('../lib/notifications/alert-engine');
  const recipientResolver = await import('../lib/notifications/recipient-resolver');

  await initDatabase();

  const futureIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  // Seed Owner 1, Owner 2, Manager (delegated to Owner 1's fld_a4_1), Viewer (delegated to Owner 1's fld_a4_1)
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES
     ('frm_a4_owner1', 'a4_owner1', '+919876511001', 'a4_owner1@example.com', 'hash', 'Owner One'),
     ('frm_a4_owner2', 'a4_owner2', '+919876511002', 'a4_owner2@example.com', 'hash', 'Owner Two'),
     ('frm_a4_mgr',    'a4_mgr',    '+919876511003', 'a4_mgr@example.com',    'hash', 'Manager One'),
     ('frm_a4_view',   'a4_view',   '+919876511004', 'a4_view@example.com',   'hash', 'Viewer One'),
     ('frm_a4_owner_empty', 'a4_owner_empty', '+919876511005', 'a4_owner_empty@example.com', 'hash', 'Owner Empty')`
  );

  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at)
     VALUES
     ('tok_a4_owner1', 'frm_a4_owner1', ?),
     ('tok_a4_owner2', 'frm_a4_owner2', ?),
     ('tok_a4_mgr',    'frm_a4_mgr',    ?),
     ('tok_a4_view',   'frm_a4_view',   ?),
     ('tok_a4_owner_empty', 'frm_a4_owner_empty', ?)`,
    [futureIso, futureIso, futureIso, futureIso, futureIso]
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES
     ('fld_a4_1',  'Owner1 Plot A', 'frm_a4_owner1', 11.1, 77.1, 'Sugarcane', 'Vegetative', 'Clay Loam', 3.0, 'SNS-A4-1', 35, 18),
     ('fld_a4_1b', 'Owner1 Plot B', 'frm_a4_owner1', 11.1, 77.2, 'Cotton',    'Flowering',  'Loamy',     2.0, 'SNS-A4-1B', 30, 15),
     ('fld_a4_2',  'Owner2 Plot',   'frm_a4_owner2', 11.2, 77.3, 'Paddy',     'Vegetative', 'Clay',      4.0, 'SNS-A4-2', 40, 20)`
  );

  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_name, member_phone, member_email, role, field_ids, status)
     VALUES
     ('mem_a4_mgr',  'frm_a4_owner1', 'Manager One', '+919876511003', 'a4_mgr@example.com',  'MANAGER', '["fld_a4_1"]', 'ACTIVE'),
     ('mem_a4_view', 'frm_a4_owner1', 'Viewer One',  '+919876511004', 'a4_view@example.com', 'VIEWER',  '["fld_a4_1"]', 'ACTIVE')`
  );

  // Give Owner 1 email consent so delivery/consent check can run
  await db.run(
    `INSERT INTO notification_channel_preferences (id, farmer_id, field_id, principal_type, principal_id, scope_key, sms_enabled, email_enabled, push_enabled, minimum_severity, email_consent_at, created_at, updated_at)
     VALUES ('pref_a4_o1', 'frm_a4_owner1', NULL, 'FARMER', 'frm_a4_owner1', 'farmer:frm_a4_owner1:account', 0, 1, 0, 'WARNING', ?, ?, ?)`,
    [futureIso, futureIso, futureIso]
  );

  console.log('\n[1/5] Account-level defaults, NULL preservation & cross-account isolation...');
  {
    const unauthAcct = await acctDefaultsRoute.GET(makeReq('http://localhost/api/settings/alert-defaults', 'GET'));
    check(unauthAcct.status === 401, '1a. Unauthenticated GET /api/settings/alert-defaults returns 401 (no demo fallback)');

    const initialGet = await acctDefaultsRoute.GET(
      makeReq('http://localhost/api/settings/alert-defaults', 'GET', 'tok_a4_owner1')
    );
    const initialJson = await initialGet.json();
    check(
      initialGet.status === 200 &&
        initialJson.configured === false &&
        initialJson.defaults.criticalMoistureThresholdPct === null &&
        initialJson.defaults.warningMoistureThresholdPct === null &&
        initialJson.defaults.excessiveMoistureThresholdPct === null,
      '7. Unconfigured account defaults preserve NULL moisture thresholds'
    );

    const putAcct = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner1', {
        warningMoistureThresholdPct: 26,
        criticalMoistureThresholdPct: 18,
        excessiveMoistureThresholdPct: 75,
        lowMoistureConsecutiveReadings: 2,
        sensorOfflineMinutes: 45,
        scheduleGraceMinutes: 20,
        cooldownMinutes: 90,
      })
    );
    const putAcctJson = await putAcct.json();
    check(
      putAcct.status === 200 &&
        putAcctJson.defaults.warningMoistureThresholdPct === 26 &&
        putAcctJson.defaults.criticalMoistureThresholdPct === 18 &&
        putAcctJson.defaults.lowMoistureConsecutiveReadings === 2 &&
        putAcctJson.defaults.sensorOfflineMinutes === 45,
      '1. Account defaults can be created and updated'
    );

    const emptyOwnerPut = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner_empty', {
        sensorOfflineMinutes: 42,
      })
    );
    check(
      emptyOwnerPut.status === 200,
      'Account owner with no fields and no active membership can update account defaults'
    );

    // Owner 2 must NOT see Owner 1 defaults
    const owner2Get = await acctDefaultsRoute.GET(
      makeReq('http://localhost/api/settings/alert-defaults', 'GET', 'tok_a4_owner2')
    );
    const owner2Json = await owner2Get.json();
    check(
      owner2Get.status === 200 &&
        owner2Json.configured === false &&
        owner2Json.defaults.warningMoistureThresholdPct === null &&
        owner2Json.defaults.sensorOfflineMinutes === 30,
      '2. Account defaults are isolated between accounts'
    );

    // Client-supplied farmerId rejected with 403
    const spoofAcct = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner2', {
        farmerId: 'frm_a4_owner1',
        sensorOfflineMinutes: 99,
      })
    );
    check(spoofAcct.status === 403, '11a. Client-supplied farmerId on account defaults returns 403');
  }

  console.log('\n[2/5] Field inheritance, overrides, reset & non-overwrite of overrides...');
  {
    // Plot B has no field_alert_configs row yet -> inherits Owner 1 account defaults
    const plotBGet = await fieldConfigRoute.GET(
      makeReq('http://localhost/api/fields/fld_a4_1b/alert-config', 'GET', 'tok_a4_owner1'),
      { params: { id: 'fld_a4_1b' } }
    );
    const plotBJson = await plotBGet.json();
    check(
      plotBGet.status === 200 &&
        plotBJson.effectiveConfig.warningMoistureThresholdPct === 26 &&
        plotBJson.effectiveConfig.criticalMoistureThresholdPct === 18 &&
        plotBJson.effectiveConfig.sensorOfflineMinutes === 45 &&
        plotBJson.effectiveConfig.sources.warningMoistureThresholdPct === 'ACCOUNT_DEFAULT',
      '4. Missing field overrides inherit account defaults with ACCOUNT_DEFAULT source'
    );

    // Plot A overrides warning=24 and sensorOfflineMinutes=60, while inheriting critical=18
    const plotAPut = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'PUT', 'tok_a4_owner1', {
        warningMoistureThresholdPct: 24,
        sensorOfflineMinutes: 60,
      }),
      { params: { id: 'fld_a4_1' } }
    );
    const plotAJson = await plotAPut.json();
    check(
      plotAPut.status === 200 &&
        plotAJson.effectiveConfig.warningMoistureThresholdPct === 24 &&
        plotAJson.effectiveConfig.criticalMoistureThresholdPct === 18 &&
        plotAJson.effectiveConfig.sensorOfflineMinutes === 60 &&
        plotAJson.effectiveConfig.sources.warningMoistureThresholdPct === 'FIELD_OVERRIDE' &&
        plotAJson.effectiveConfig.sources.criticalMoistureThresholdPct === 'ACCOUNT_DEFAULT',
      '3. Field overrides take precedence while non-overridden settings inherit account defaults'
    );

    // Changing account default warning=28 & sensorOffline=50 must NOT overwrite Plot A's overrides (24 & 60)
    await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner1', {
        warningMoistureThresholdPct: 28,
        sensorOfflineMinutes: 50,
      })
    );
    const plotAAfterAcct = await fieldConfigRoute.GET(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'GET', 'tok_a4_owner1'),
      { params: { id: 'fld_a4_1' } }
    );
    const plotAAfterJson = await plotAAfterAcct.json();
    check(
      plotAAfterJson.effectiveConfig.warningMoistureThresholdPct === 24 &&
        plotAAfterJson.effectiveConfig.sensorOfflineMinutes === 60,
      '6. Changing account defaults does not overwrite explicit field overrides'
    );

    // Resetting warningMoistureThresholdPct on Plot A restores inheritance (28) while keeping sensorOffline=60
    const resetRes = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'PUT', 'tok_a4_owner1', {
        resetFields: ['warningMoistureThresholdPct'],
      }),
      { params: { id: 'fld_a4_1' } }
    );
    const resetJson = await resetRes.json();
    check(
      resetRes.status === 200 &&
        resetJson.effectiveConfig.warningMoistureThresholdPct === 28 &&
        resetJson.effectiveConfig.sources.warningMoistureThresholdPct === 'ACCOUNT_DEFAULT' &&
        resetJson.effectiveConfig.sensorOfflineMinutes === 60 &&
        resetJson.effectiveConfig.sources.sensorOfflineMinutes === 'FIELD_OVERRIDE',
      '5. Resetting an individual field setting restores account-default inheritance'
    );
  }

  console.log('\n[3/5] Validation bounds, relationships & unknown property rejection...');
  {
    const badMin = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner1', {
        criticalMoistureThresholdPct: -5,
      })
    );
    const badMax = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner1', {
        excessiveMoistureThresholdPct: 105,
      })
    );
    const badRel = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'PUT', 'tok_a4_owner1', {
        criticalMoistureThresholdPct: 30,
        warningMoistureThresholdPct: 25,
      }),
      { params: { id: 'fld_a4_1' } }
    );
    const badDur = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner1', {
        sensorOfflineMinutes: 0,
      })
    );
    const badConsec = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_owner1', {
        lowMoistureConsecutiveReadings: 15,
      })
    );
    const unknownProp = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'PUT', 'tok_a4_owner1', {
        arbitrarySql: 'DROP TABLE alerts',
      }),
      { params: { id: 'fld_a4_1' } }
    );

    check(badMin.status === 400 && badMax.status === 400, '8. Invalid moisture thresholds (<0, >100) rejected with 400');
    check(badRel.status === 400, '9. Invalid threshold relationships (critical >= warning) rejected with 400');
    check(
      badDur.status === 400 && badConsec.status === 400 && unknownProp.status === 400,
      '10. Invalid durations, consecutive readings, and unknown properties rejected with 400'
    );
  }

  console.log('\n[4/5] RBAC (OWNER, MANAGER, VIEWER) & cross-account isolation...');
  {
    const mgrAcctPut = await acctDefaultsRoute.PUT(
      makeReq('http://localhost/api/settings/alert-defaults', 'PUT', 'tok_a4_mgr', {
        sensorOfflineMinutes: 15,
      })
    );
    check(mgrAcctPut.status === 403, '11b. Delegated MANAGER cannot modify account-level defaults (403)');

    const mgrFieldPut = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'PUT', 'tok_a4_mgr', {
        scheduleGraceMinutes: 40,
      }),
      { params: { id: 'fld_a4_1' } }
    );
    const mgrUnpermitted = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1b/alert-config', 'PUT', 'tok_a4_mgr', {
        scheduleGraceMinutes: 40,
      }),
      { params: { id: 'fld_a4_1b' } }
    );
    check(
      mgrFieldPut.status === 200 && mgrUnpermitted.status === 403,
      '12. MANAGER can update permitted field (200) and is blocked on unpermitted field (403)'
    );

    const viewerGet = await fieldConfigRoute.GET(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'GET', 'tok_a4_view'),
      { params: { id: 'fld_a4_1' } }
    );
    const viewerPut = await fieldConfigRoute.PUT(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'PUT', 'tok_a4_view', {
        sensorOfflineMinutes: 10,
      }),
      { params: { id: 'fld_a4_1' } }
    );
    check(viewerGet.status === 200 && viewerPut.status === 403, '13. VIEWER can read (200) and is blocked from modifying (403)');

    const crossAcct = await fieldConfigRoute.GET(
      makeReq('http://localhost/api/fields/fld_a4_1/alert-config', 'GET', 'tok_a4_owner2'),
      { params: { id: 'fld_a4_1' } }
    );
    check(crossAcct.status === 403, '14. Cross-account field alert-config access returns 403');
  }

  console.log('\n[5/5] Alert engine inheritance, consecutive readings, simulated exclusion & consent...');
  {
    const now = new Date();
    const t1 = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
    const t2 = new Date(now.getTime() - 2 * 60 * 1000).toISOString();

    // Owner 2 Plot has NO config -> NULL thresholds -> must NOT fire moisture alert
    const unconfEval = await alertEngine.evaluateTelemetryAlerts({
      fieldId: 'fld_a4_2',
      sensorId: 'SNS-A4-2',
      soilMoisturePct: 5,
      timestamp: t2,
      status: 'ACCEPTED',
      dataOrigin: 'LIVE_INGEST',
      now,
    });
    check(
      unconfEval.created.length === 0 &&
        unconfEval.skipped.some((s) => s.reasonCode === 'NO_FIELD_ALERT_CONFIG'),
      '7b. Field with NULL/unconfigured thresholds does not fire moisture alerts'
    );

    // Simulated telemetry on fld_a4_1b (which inherits warning=28, critical=18, consecutive=2) must be rejected
    const simEval = await alertEngine.evaluateTelemetryAlerts({
      fieldId: 'fld_a4_1b',
      sensorId: 'SNS-A4-1B',
      soilMoisturePct: 10,
      timestamp: t2,
      status: 'ACCEPTED',
      dataOrigin: 'SIMULATED',
      now,
    });
    check(
      simEval.created.length === 0 &&
        simEval.skipped.some((s) => s.reasonCode === 'SKIPPED_NON_LIVE_PROVENANCE'),
      '16. Simulated telemetry cannot trigger production alerts'
    );

    // Consecutive=2 on fld_a4_1b: first LIVE_INGEST reading (15%) alone must NOT trigger yet
    const firstLive = await alertEngine.evaluateTelemetryAlerts({
      fieldId: 'fld_a4_1b',
      sensorId: 'SNS-A4-1B',
      soilMoisturePct: 15,
      timestamp: t1,
      status: 'ACCEPTED',
      dataOrigin: 'LIVE_INGEST',
      now,
    });
    check(
      firstLive.created.length === 0 &&
        firstLive.skipped.some((s) => s.reasonCode === 'CONSECUTIVE_READINGS_NOT_MET'),
      '15a. Single reading below threshold does not fire when lowMoistureConsecutiveReadings=2'
    );

    // Persist sensor + first reading in telemetry_history, then evaluate second consecutive LIVE_INGEST reading -> fires!
    await db.run(
      `INSERT INTO sensors (id, field_id, model, status, last_seen)
       VALUES ('SNS-A4-1B', 'fld_a4_1b', 'Sasyam-Node-v2', 'ONLINE', ?)`,
      [t1]
    );
    await db.run(
      `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
       VALUES ('SNS-A4-1B', 'fld_a4_1b', ?, 15, 25, 0, 'LIVE_INGEST')`,
      [t1]
    );
    const secondLive = await alertEngine.evaluateTelemetryAlerts({
      fieldId: 'fld_a4_1b',
      sensorId: 'SNS-A4-1B',
      soilMoisturePct: 14,
      timestamp: t2,
      status: 'ACCEPTED',
      dataOrigin: 'LIVE_INGEST',
      now,
    });
    check(
      secondLive.created.length === 1 &&
        secondLive.created[0].alertType === 'LOW_SOIL_MOISTURE_CRITICAL' &&
        secondLive.created[0].thresholdValue === 18,
      '15b. Second consecutive LIVE_INGEST reading fires inherited CRITICAL alert (threshold=18%)'
    );

    // Verify existing notification recipient resolution & consent remain intact
    const resolved = await recipientResolver.resolveFieldNotificationRecipients({
      fieldId: 'fld_a4_1b',
      severity: 'CRITICAL',
    });
    const ownerRecipient = resolved.recipients.find((r) => r.farmerId === 'frm_a4_owner1');
    check(
      Boolean(ownerRecipient && ownerRecipient.eligibleChannels.includes('EMAIL')),
      '17. Existing notification consent and recipient resolution remain intact'
    );
  }
}

async function main() {
  if (process.env.SASYAM_PHASE_A4_1_CHILD === '1') {
    await runChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a4-1-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A4_1_CHILD: '1',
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
  process.exit(child.status ?? 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
