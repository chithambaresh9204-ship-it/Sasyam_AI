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

async function runApiPersistenceChild() {
  const { NextRequest } = await import('next/server');
  const dbMod: any = await import('../lib/db');
  const initMod: any = await import('../lib/db/init');
  const schedulesRoute: any = await import('../app/api/irrigation/schedules/route');
  const schedulePatchRoute: any = await import('../app/api/irrigation/schedules/[id]/route');

  const db = dbMod.db || dbMod.default?.db;
  const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;

  await initDatabase();

  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2c_owner', 'u_2c_owner', '+919800000201', '2c_owner@sasyam.ai', 'hash', '2C Owner')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2c_viewer', 'u_2c_viewer', '+919800000202', '2c_viewer@sasyam.ai', 'hash', '2C Viewer')"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2c_owner', 'f_2c_owner', datetime('now', '+7 days'))"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2c_viewer', 'f_2c_viewer', datetime('now', '+7 days'))"
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, flow_rate_liters_per_min, flow_rate_origin, irrigation_method, irrigation_method_confirmed, max_cycle_duration_min)
     VALUES ('fld_2c_1', '2C Drip Plot', 'f_2c_owner', 16.85, 74.58, 'Sugarcane', 'Mid-season', 'Black Soil', 2.0, 'SNS-2C-001', 38.0, 22.0, 120.0, 'MEASURED', 'drip', 1, 60)`
  );
  await db.run(
    "INSERT INTO field_memberships (id, owner_id, member_name, member_email, member_phone, role, field_ids, status) VALUES ('m_2c_v', 'f_2c_owner', '2C Viewer', '2c_viewer@sasyam.ai', '+919800000202', 'VIEWER', '[\"fld_2c_1\"]', 'ACTIVE')"
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, battery_pct, status, data_source) VALUES ('SNS-2C-001', 'fld_2c_1', 'Sasyam-SimNode-v1', 95.0, 'SIMULATED_ACTIVE', 'SIMULATED')"
  );
  await db.run(
    "INSERT INTO irrigation_predictions (id, field_id, farmer_id, created_at, sensor_timestamp, sensor_source, input_json, recommendation_json, advisory_version) VALUES ('pred_2c', 'fld_2c_1', 'f_2c_owner', datetime('now'), datetime('now'), 'SIMULATED', '{}', '{}', 'soil-water-rule-v1')"
  );

  const cycleGroupId = 'cg-fld_2c_1-2026-12-05';
  const day = new Date(Date.now() + 36 * 3600 * 1000);
  const c1Start = new Date(day.getTime());
  const c2Start = new Date(c1Start.getTime() + 90 * 60000); // 50m dur + 40m soak = 90m
  const c3Start = new Date(c2Start.getTime() + 90 * 60000);

  const explBase = {
    mode: 'ADAPTIVE_PHASE_2C',
    irrigation_method: 'drip',
    total_cycles: 3,
    max_cycle_duration_min: 60,
    absorption_interval: { minutes: 40, is_estimate: true, basis: 'CONSERVATIVE_REFERENCE_ESTIMATE' },
  };

  for (let i = 1; i <= 3; i++) {
    const start = i === 1 ? c1Start : i === 2 ? c2Start : c3Start;
    await db.run(
      `INSERT INTO irrigation_schedules (
         id, farmer_id, field_id, source, status, scheduled_time, duration_minutes,
         water_depth_mm, water_volume_liters, reason, prediction_id, optimizer_slot_id,
         priority, data_origin, requires_confirmation, configuration_required, flow_rate_snapshot_lpm,
         irrigation_method, cycle_group_id, cycle_index, total_cycles, soak_interval_minutes, explanation_json
       ) VALUES (?, 'f_2c_owner', 'fld_2c_1', 'AI_ON_DEMAND', 'RECOMMENDED', ?, 50, 1.5, 6000, 'Cycle test', 'pred_2c', ?, 'HIGH', 'SIMULATED', 1, 0, 120.0, 'drip', ?, ?, 3, ?, ?)`,
      [
        'sched_2c_' + i,
        start.toISOString(),
        `on-demand:fld_2c_1:SLOT-2026-12-05-0${i}`,
        cycleGroupId,
        i,
        i < 3 ? 40 : null,
        JSON.stringify({ ...explBase, cycle_index: i }),
      ]
    );
  }

  const makeReq = (url: string, method: string, body?: any, token = 'tok_2c_owner') =>
    new NextRequest(url, {
      method,
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + token,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  // 1. GET /api/irrigation/schedules returns ordered cycle rows with method & cycle metadata
  const listRes = await schedulesRoute.GET(
    makeReq('http://localhost/api/irrigation/schedules?fieldId=fld_2c_1', 'GET')
  );
  assert.strictEqual(listRes.status, 200, 'Schedules GET returns 200');
  const listJson = await listRes.json();
  assert.strictEqual(listJson.data.length, 3, 'All 3 cycles returned');
  assert.strictEqual(listJson.data[0].irrigation_method, 'drip', 'Irrigation method persisted');
  assert.strictEqual(listJson.data[0].cycle_group_id, cycleGroupId, 'Cycle group preserved');
  assert.deepStrictEqual(listJson.data.map((r: any) => r.cycle_index), [1, 2, 3], 'Ordered by cycle_index');
  assert.strictEqual(listJson.data[0].soak_interval_minutes, 40, 'Soak interval stored');
  assert.strictEqual(listJson.data[2].soak_interval_minutes, null, 'Final cycle soak null');
  assert.strictEqual(JSON.parse(listJson.data[0].explanation_json).mode, 'ADAPTIVE_PHASE_2C', 'Explanation JSON readable');

  // 2. Manual edit violating sequential cycle + absorption interval triggers 409 Conflict
  const overlapStart = new Date(c1Start.getTime() + 60 * 60000); // Only 10m after c1 ends (< 40m soak)
  const conflictPatch = await schedulePatchRoute.PATCH(
    makeReq('http://localhost/api/irrigation/schedules/sched_2c_2', 'PATCH', {
      scheduledTime: overlapStart.toISOString(),
    }),
    { params: { id: 'sched_2c_2' } }
  );
  assert.strictEqual(conflictPatch.status, 409, 'Out-of-order/soak-violating cycle edit returns 409 Conflict');

  // 3. Farmer confirmation workflow preserves cycle metadata & requires explicit PATCH
  const confirm1 = await schedulePatchRoute.PATCH(
    makeReq('http://localhost/api/irrigation/schedules/sched_2c_1', 'PATCH', { status: 'SCHEDULED' }),
    { params: { id: 'sched_2c_1' } }
  );
  assert.strictEqual(confirm1.status, 200, 'Farmer can confirm Cycle 1');
  const c1Json = await confirm1.json();
  assert.strictEqual(c1Json.status, 'SCHEDULED', 'Status transitioned to SCHEDULED');
  assert.strictEqual(c1Json.cycleGroupId, cycleGroupId, 'Confirmation preserves cycleGroupId');

  // 4. VIEWER RBAC denied on field schedule creation (403) and non-owner PATCH denied (403/404)
  const schedulePostRoute: any = await import('../app/api/irrigation/schedule/route');
  const viewerCreate = await schedulePostRoute.POST(
    makeReq(
      'http://localhost/api/irrigation/schedule',
      'POST',
      { fieldId: 'fld_2c_1', scheduledTime: c1Start.toISOString(), durationMinutes: 30 },
      'tok_2c_viewer'
    )
  );
  assert.strictEqual(viewerCreate.status, 403, 'Viewer blocked by OPERATE RBAC on schedule POST with 403');

  const viewerConfirm = await schedulePatchRoute.PATCH(
    makeReq(
      'http://localhost/api/irrigation/schedules/sched_2c_2',
      'PATCH',
      { status: 'SCHEDULED' },
      'tok_2c_viewer'
    ),
    { params: { id: 'sched_2c_2' } }
  );
  assert([403, 404].includes(viewerConfirm.status), 'Viewer/non-owner blocked from confirming owner schedule');

  console.log('PHASE2C_DB_AND_API_PASSED');
}

function testDbAndApiPersistence() {
  console.log('[1/2] Verifying Phase 2C cycle persistence, ordering, RBAC, and conflict checks...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2c-'));
  const dbPath = path.join(tmpDir, 'phase2c.sqlite');

  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.POSTGRES_URL;
  delete env.PGHOST;
  env.DATABASE_FILE = dbPath;
  env.REQUIRE_AUTH = 'true';

  const res = spawnSync(
    'npx',
    ['tsx', path.resolve(process.cwd(), 'tests/phase2c-schedule-persistence-test.ts'), '--child'],
    {
      cwd: process.cwd(),
      env,
      encoding: 'utf8',
      shell: process.platform === 'win32',
      timeout: 60000,
    }
  );
  const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  check(
    res.status === 0 && out.includes('PHASE2C_DB_AND_API_PASSED'),
    'Phase 2C isolated SQLite DB & Next.js schedule API tests passed',
    out
  );

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup issues
  }
}

function testUiComponentStructure() {
  console.log('[2/2] Verifying IrrigationScheduleOptimizer UI displays Phase 2C plan & controls...');
  const uiSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'components/irrigation/IrrigationScheduleOptimizer.tsx'),
    'utf8'
  );
  check(
    uiSrc.includes('Cycle Sequence &amp; Soil Absorption Intervals') &&
      uiSrc.includes('Scheduling Explanation &amp; Time-Slot Score') &&
      uiSrc.includes('Alternative suitable time slots:') &&
      uiSrc.includes('Missing data &amp; limitations:') &&
      uiSrc.includes('Confirm schedule') &&
      uiSrc.includes('Confirm all'),
    'IrrigationScheduleOptimizer displays cycle sequences, soak intervals, score breakdown, alternatives, missing data, and confirmation buttons'
  );
}

function main() {
  if (process.argv.includes('--child')) {
    runApiPersistenceChild()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
    return;
  }

  testDbAndApiPersistence();
  testUiComponentStructure();

  console.log('\n======================================================');
  console.log(`PHASE 2C TS/API SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log('======================================================');
  assert.strictEqual(failed, 0, `${failed} check(s) failed`);
}

main();
