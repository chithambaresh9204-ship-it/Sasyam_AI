import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { buildVolumeChartDataset } from '../components/charts/IrrigationVolumeChart';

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

async function runPhase2dChild() {
  const { NextRequest } = await import('next/server');
  const dbMod: any = await import('../lib/db');
  const initMod: any = await import('../lib/db/init');
  const execListRoute: any = await import('../app/api/irrigation/executions/route');
  const execPatchRoute: any = await import('../app/api/irrigation/executions/[id]/route');
  const schedulesRoute: any = await import('../app/api/irrigation/schedules/route');
  const schedulePatchRoute: any = await import('../app/api/irrigation/schedules/[id]/route');
  const outcomesRoute: any = await import('../app/api/irrigation/outcomes/route');
  const outcomeReviewRoute: any = await import('../app/api/irrigation/outcomes/[id]/review/route');
  const outcomeService: any = await import('../lib/irrigation/outcome-service');
  const valveRoute: any = await import('../app/api/irrigation/valve/route');

  const db = dbMod.db || dbMod.default?.db;
  const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;

  // 1) Pre-create legacy irrigation_outcomes with NOT NULL actual_volume_liters before initDatabase
  await db.exec(`
    CREATE TABLE IF NOT EXISTS irrigation_outcomes (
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
    INSERT INTO irrigation_outcomes (
      id, prediction_id, field_id, farmer_id, actual_irrigation_at, actual_volume_liters,
      source, review_status, notes, reviewed_by, reviewed_at, created_at
    ) VALUES (
      'legacy_out_1', 'pred_legacy', 'fld_legacy', 'f_legacy', '2026-01-01T06:00:00Z', 1200.0,
      'SIMULATED', 'APPROVED', 'Legacy pre-2D row', 'f_legacy', '2026-01-01T08:00:00Z', '2026-01-01T06:05:00Z'
    );
    INSERT INTO irrigation_outcomes (
      id, prediction_id, field_id, farmer_id, actual_irrigation_at, actual_volume_liters,
      source, review_status, notes, reviewed_by, reviewed_at, created_at
    ) VALUES (
      'legacy_out_live_old', 'pred_legacy', 'fld_legacy', 'f_legacy', '2026-01-02T06:00:00Z', 2200.0,
      'LIVE_INGEST', 'APPROVED', 'Legacy live claim without flow meter', 'f_legacy', '2026-01-02T08:00:00Z', '2026-01-02T06:05:00Z'
    );
  `);

  // Verify initial + repeated SQLite migration idempotency
  await initDatabase();
  await initDatabase();

  const migratedLegacy = await db.get(
    "SELECT id, data_origin, volume_source, measurement_reference, eligibility_status, actual_volume_liters FROM irrigation_outcomes WHERE id = 'legacy_out_1'"
  );
  assert(migratedLegacy && migratedLegacy.actual_volume_liters === 1200, 'Legacy outcome row must survive migration');
  assert.strictEqual(
    migratedLegacy.eligibility_status,
    'NOT_ELIGIBLE',
    'Legacy SIMULATED row must migrate as NOT_ELIGIBLE'
  );
  assert.strictEqual(migratedLegacy.volume_source, 'SIMULATED');

  const migratedOldLive = await db.get(
    "SELECT id, data_origin, volume_source, measurement_reference, eligibility_status, actual_volume_liters FROM irrigation_outcomes WHERE id = 'legacy_out_live_old'"
  );
  assert.strictEqual(migratedOldLive.actual_volume_liters, 2200, 'Legacy historical volume preserved');
  assert.notStrictEqual(migratedOldLive.volume_source, 'VERIFIED_FLOW_METER', 'Historical rows must never be labeled VERIFIED_FLOW_METER');
  assert.strictEqual(migratedOldLive.eligibility_status, 'NOT_ELIGIBLE', 'Historical LIVE_INGEST without verified meter ref must be NOT_ELIGIBLE');

  // Seed farmers (including an unrelated farmer for isolation check), sessions, field, sensor, prediction, and schedules
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2d_owner', 'u_2d_owner', '+919800000301', '2d_owner@sasyam.ai', 'hash', '2D Owner')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2d_mgr', 'u_2d_mgr', '+919800000302', '2d_mgr@sasyam.ai', 'hash', '2D Manager')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2d_viewer', 'u_2d_viewer', '+919800000303', '2d_viewer@sasyam.ai', 'hash', '2D Viewer')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2d_other', 'u_2d_other', '+919800000304', '2d_other@sasyam.ai', 'hash', '2D Unrelated')"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2d_owner', 'f_2d_owner', datetime('now', '+7 days'))"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2d_mgr', 'f_2d_mgr', datetime('now', '+7 days'))"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2d_viewer', 'f_2d_viewer', datetime('now', '+7 days'))"
  );
  await db.run(
    "INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2d_other', 'f_2d_other', datetime('now', '+7 days'))"
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, flow_rate_liters_per_min, flow_rate_origin, irrigation_method, irrigation_method_confirmed, max_cycle_duration_min)
     VALUES ('fld_2d_1', '2D Execution Plot', 'f_2d_owner', 16.85, 74.58, 'Sugarcane', 'Mid-season', 'Black Soil', 2.0, 'SNS-2D-001', 38.0, 22.0, 120.0, 'MEASURED', 'drip', 1, 60)`
  );
  await db.run(
    "INSERT INTO field_memberships (id, owner_id, member_name, member_email, member_phone, role, field_ids, status) VALUES ('m_2d_m', 'f_2d_owner', '2D Manager', '2d_mgr@sasyam.ai', '+919800000302', 'MANAGER', '[\"fld_2d_1\"]', 'ACTIVE')"
  );
  await db.run(
    "INSERT INTO field_memberships (id, owner_id, member_name, member_email, member_phone, role, field_ids, status) VALUES ('m_2d_v', 'f_2d_owner', '2D Viewer', '2d_viewer@sasyam.ai', '+919800000303', 'VIEWER', '[\"fld_2d_1\"]', 'ACTIVE')"
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, battery_pct, status, data_source) VALUES ('SNS-2D-001', 'fld_2d_1', 'Sasyam-SimNode-v1', 96.0, 'SIMULATED_ACTIVE', 'SIMULATED')"
  );
  await db.run(
    "INSERT INTO current_reading (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state) VALUES ('SNS-2D-001', 'fld_2d_1', datetime('now'), 24.5, 28.0, 96.0, 'OFF')"
  );
  await db.run(
    "INSERT INTO irrigation_predictions (id, field_id, farmer_id, created_at, sensor_timestamp, sensor_source, input_json, recommendation_json, advisory_version) VALUES ('pred_2d', 'fld_2d_1', 'f_2d_owner', datetime('now'), datetime('now'), 'SIMULATED', '{}', '{}', 'soil-water-rule-v1')"
  );

  // Schedules: recommended, 2-cycle mixed group (cg-2d-1), 2-cycle complete group (cg-2d-done), single skipped, cancel-test
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_rec', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-10T06:00:00Z', 45, 5.0, 5400, 'RECOMMENDED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', NULL, 1, 1)`
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_app', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-10T06:00:00Z', 45, 5.0, 5400, 'SCHEDULED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', 'cg-2d-1', 1, 2)`
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_part', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-10T07:30:00Z', 45, 5.0, 5400, 'SCHEDULED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', 'cg-2d-1', 2, 2)`
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_skip', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-11T06:00:00Z', 30, 3.0, 3600, 'SCHEDULED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', NULL, 1, 1)`
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_cancel', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-12T06:00:00Z', 30, 3.0, 3600, 'SCHEDULED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', NULL, 1, 1)`
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_done_1', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-13T05:00:00Z', 30, 3.0, 3000, 'SCHEDULED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', 'cg-2d-done', 1, 2)`
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, field_id, farmer_id, prediction_id, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, source, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles)
     VALUES ('sched_2d_done_2', 'fld_2d_1', 'f_2d_owner', 'pred_2d', '2026-12-13T06:30:00Z', 30, 3.0, 3000, 'SCHEDULED', 'OPTIMIZER', 'LIVE_INGEST', 'drip', 'cg-2d-done', 2, 2)`
  );

  const reqWithAuth = (url: string, token: string, method = 'GET', body?: unknown) =>
    new NextRequest(url, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

  // --- Phase 5: Delegated Manager & Viewer Schedule Visibility + Unrelated Isolation ---
  const [ownerSchedRes, mgrSchedRes, viewerSchedRes, otherSchedRes, otherFieldSchedRes] = await Promise.all([
    schedulesRoute.GET(reqWithAuth('http://localhost/api/irrigation/schedules', 'tok_2d_owner')),
    schedulesRoute.GET(reqWithAuth('http://localhost/api/irrigation/schedules', 'tok_2d_mgr')),
    schedulesRoute.GET(reqWithAuth('http://localhost/api/irrigation/schedules', 'tok_2d_viewer')),
    schedulesRoute.GET(reqWithAuth('http://localhost/api/irrigation/schedules', 'tok_2d_other')),
    schedulesRoute.GET(reqWithAuth('http://localhost/api/irrigation/schedules?fieldId=fld_2d_1', 'tok_2d_other')),
  ]);
  assert.strictEqual(ownerSchedRes.status, 200);
  assert.strictEqual(mgrSchedRes.status, 200);
  assert.strictEqual(viewerSchedRes.status, 200);
  assert.strictEqual(otherSchedRes.status, 200);
  assert.strictEqual(otherFieldSchedRes.status, 403, 'Unrelated farmer requesting fieldId must receive 403');
  const [ownerSchedJson, mgrSchedJson, viewerSchedJson, otherSchedJson] = await Promise.all([
    ownerSchedRes.json(),
    mgrSchedRes.json(),
    viewerSchedRes.json(),
    otherSchedRes.json(),
  ]);
  assert.strictEqual(ownerSchedJson.data.length, 7);
  assert.strictEqual(mgrSchedJson.data.length, 7, 'Delegated MANAGER must see all 7 owner schedules');
  assert.strictEqual(mgrSchedJson.data[0].userRole, 'MANAGER');
  assert.strictEqual(viewerSchedJson.data.length, 7, 'Delegated VIEWER must see all 7 owner schedules');
  assert.strictEqual(viewerSchedJson.data[0].userRole, 'VIEWER');
  assert.strictEqual(otherSchedJson.data.length, 0, 'Unrelated farmer must see 0 schedules');

  // --- Phase 3: Direct POST COMPLETED / PARTIALLY_COMPLETED blocked ---
  const directCompRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_app',
      executionStatus: 'COMPLETED',
      actualStartTime: '2026-12-01T06:00:00Z',
      actualEndTime: '2026-12-01T06:45:00Z',
    })
  );
  assert.strictEqual(directCompRes.status, 409, 'POST must not create COMPLETED directly');

  const directPartRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_app',
      executionStatus: 'PARTIALLY_COMPLETED',
      actualStartTime: '2026-12-01T06:00:00Z',
      actualEndTime: '2026-12-01T06:20:00Z',
    })
  );
  assert.strictEqual(directPartRes.status, 409, 'POST must not create PARTIALLY_COMPLETED directly');

  const implicitEndRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_app',
      actualStartTime: '2026-12-01T06:00:00Z',
      actualEndTime: '2026-12-01T06:45:00Z',
    })
  );
  assert.strictEqual(implicitEndRes.status, 409, 'POST with actualEndTime must not bypass IN_PROGRESS');

  // Unapproved RECOMMENDED schedule -> 422
  const unapprovedRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_rec',
      executionStatus: 'PENDING',
    })
  );
  assert.strictEqual(unapprovedRes.status, 422);

  // VIEWER role cannot create executions (403)
  const viewerExecRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_viewer', 'POST', {
      scheduleId: 'sched_2d_app',
      executionStatus: 'PENDING',
    })
  );
  assert.strictEqual(viewerExecRes.status, 403);

  // Valid PENDING -> IN_PROGRESS -> COMPLETED preserving NULL actual volume
  const createExecRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_app',
      executionStatus: 'PENDING',
      dataOrigin: 'FARMER_REPORTED',
    })
  );
  assert.strictEqual(createExecRes.status, 201);
  const exec1Id = (await createExecRes.json()).execution.id;

  // Duplicate active execution -> 409
  const dupExecRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_app',
      executionStatus: 'PENDING',
    })
  );
  assert.strictEqual(dupExecRes.status, 409);

  // Direct jump PENDING -> COMPLETED via PATCH -> 409
  const badTransRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'COMPLETED',
      actualStartTime: '2026-12-01T06:00:00Z',
      actualEndTime: '2026-12-01T06:45:00Z',
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(badTransRes.status, 409);

  // Transition PENDING -> IN_PROGRESS
  const startExecRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'IN_PROGRESS',
      actualStartTime: '2026-12-01T06:05:00Z',
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(startExecRes.status, 200);

  // Schedule cancellation blocked while execution is IN_PROGRESS -> 409
  const cancelActiveSched = await schedulePatchRoute.PATCH(
    reqWithAuth('http://localhost/api/irrigation/schedules/sched_2d_app', 'tok_2d_owner', 'PATCH', {
      status: 'CANCELLED',
    }),
    { params: { id: 'sched_2d_app' } }
  );
  assert.strictEqual(cancelActiveSched.status, 409, 'Schedule cannot be cancelled while execution is IN_PROGRESS');

  // Invalid chronology (end <= start) -> 400
  const badChronRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'COMPLETED',
      actualStartTime: '2026-12-01T06:45:00Z',
      actualEndTime: '2026-12-01T06:30:00Z',
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(badChronRes.status, 400);

  // Complete without supplying volume -> actualVolumeLiters MUST stay null
  const completeExecRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'COMPLETED',
      actualStartTime: '2026-12-01T06:05:00Z',
      actualEndTime: '2026-12-01T06:50:00Z',
      actualDurationMinutes: 45,
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(completeExecRes.status, 200);
  const completedJson = await completeExecRes.json();
  assert.strictEqual(completedJson.execution.actualVolumeLiters, null);
  assert.strictEqual(completedJson.execution.comparison.formatted.actualVolumeLabel, 'Not available');

  // --- Phase 2: Terminal Immutability Tests (ALL 4 terminal states) ---
  // 1) COMPLETED: no status change, repeating COMPLETED, or reverting -> ALL 409
  const mutCompletedNoStatus = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      actualVolumeLiters: 9999,
      farmerNotes: 'Tampered',
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(mutCompletedNoStatus.status, 409, 'COMPLETED execution must block measurement overwrite');
  const mutCompletedSameStatus = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'COMPLETED',
      actualVolumeLiters: 9999,
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(mutCompletedSameStatus.status, 409, 'Repeating COMPLETED must not bypass immutability');
  const postCompleteRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${exec1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'IN_PROGRESS',
    }),
    { params: { id: exec1Id } }
  );
  assert.strictEqual(postCompleteRes.status, 409);

  // Verify COMPLETED execution remained unchanged & parent schedule cannot be cancelled
  const preservedExec1 = await db.get(
    'SELECT actual_volume_liters, farmer_notes FROM irrigation_executions WHERE id = ?',
    [exec1Id]
  );
  assert.strictEqual(preservedExec1.actual_volume_liters, null);
  const cancelCompletedSched = await schedulePatchRoute.PATCH(
    reqWithAuth('http://localhost/api/irrigation/schedules/sched_2d_app', 'tok_2d_owner', 'PATCH', {
      status: 'CANCELLED',
    }),
    { params: { id: 'sched_2d_app' } }
  );
  assert.strictEqual(cancelCompletedSched.status, 409, 'Schedule with COMPLETED execution cannot be cancelled');

  // 2) PARTIALLY_COMPLETED immutability
  const mgrStartRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_mgr', 'POST', {
      scheduleId: 'sched_2d_part',
      executionStatus: 'IN_PROGRESS',
      actualStartTime: '2026-12-01T08:00:00Z',
      dataOrigin: 'OPERATOR_ENTERED',
    })
  );
  assert.strictEqual(mgrStartRes.status, 201);
  const partExecId = (await mgrStartRes.json()).execution.id;
  const mgrPartRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${partExecId}`, 'tok_2d_mgr', 'PATCH', {
      executionStatus: 'PARTIALLY_COMPLETED',
      actualStartTime: '2026-12-01T08:00:00Z',
      actualEndTime: '2026-12-01T08:20:00Z',
      actualDurationMinutes: 20,
      actualVolumeLiters: 2400,
      interrupted: true,
      deviationReason: 'Power feeder tripped after 20 minutes',
    }),
    { params: { id: partExecId } }
  );
  assert.strictEqual(mgrPartRes.status, 200);
  const mutPartRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${partExecId}`, 'tok_2d_mgr', 'PATCH', {
      actualVolumeLiters: 5400,
    }),
    { params: { id: partExecId } }
  );
  assert.strictEqual(mutPartRes.status, 409, 'PARTIALLY_COMPLETED execution must be immutable');

  // 3) SKIPPED immutability
  const skipRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_mgr', 'POST', {
      scheduleId: 'sched_2d_skip',
      executionStatus: 'SKIPPED',
      deviationReason: 'Unforecasted morning drizzle wetted surface',
    })
  );
  assert.strictEqual(skipRes.status, 201);
  const skipExecId = (await skipRes.json()).execution.id;
  const mutSkipRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${skipExecId}`, 'tok_2d_mgr', 'PATCH', {
      executionStatus: 'IN_PROGRESS',
    }),
    { params: { id: skipExecId } }
  );
  assert.strictEqual(mutSkipRes.status, 409, 'SKIPPED execution must be immutable');

  // 4) CANCELLED immutability + safe re-execution + schedule cancellation allowed once only CANCELLED exists
  const cancelCreateRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_cancel',
      executionStatus: 'PENDING',
    })
  );
  assert.strictEqual(cancelCreateRes.status, 201);
  const cancelExecId = (await cancelCreateRes.json()).execution.id;
  const markCancelledRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${cancelExecId}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'CANCELLED',
      deviationReason: 'Pump maintenance window',
    }),
    { params: { id: cancelExecId } }
  );
  assert.strictEqual(markCancelledRes.status, 200);
  const mutCancelRes = await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${cancelExecId}`, 'tok_2d_owner', 'PATCH', {
      farmerNotes: 'Should fail on terminal CANCELLED',
    }),
    { params: { id: cancelExecId } }
  );
  assert.strictEqual(mutCancelRes.status, 409, 'CANCELLED execution must be immutable');

  // Re-execution allowed after CANCELLED while historical CANCELLED row remains preserved
  const reExecRes = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_cancel',
      executionStatus: 'IN_PROGRESS',
      actualStartTime: '2026-12-01T10:00:00Z',
    })
  );
  assert.strictEqual(reExecRes.status, 201, 'Re-execution after CANCELLED must succeed');
  const cancelRows = await db.all(
    'SELECT execution_status FROM irrigation_executions WHERE schedule_id = ? ORDER BY created_at ASC',
    ['sched_2d_cancel']
  );
  assert.strictEqual(cancelRows.length, 2, 'Cancelled historical record must be preserved alongside new execution');

  // --- Phase 4: Cycle-Group Aggregation Tests ---
  // Create & complete Cycle 1 of cg-2d-done, leaving Cycle 2 unstarted first
  const done1Start = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_done_1',
      executionStatus: 'IN_PROGRESS',
      actualStartTime: '2026-12-01T05:00:00Z',
    })
  );
  const done1Id = (await done1Start.json()).execution.id;
  await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${done1Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'COMPLETED',
      actualStartTime: '2026-12-01T05:00:00Z',
      actualEndTime: '2026-12-01T05:30:00Z',
      actualDurationMinutes: 30,
      actualVolumeLiters: 2950,
    }),
    { params: { id: done1Id } }
  );

  const partialGroupCheck = await (
    await execListRoute.GET(reqWithAuth('http://localhost/api/irrigation/executions?fieldId=fld_2d_1', 'tok_2d_viewer'))
  ).json();
  const cgMixed = partialGroupCheck.cycleGroups.find((g: any) => g.cycleGroupId === 'cg-2d-1');
  const cgDoneHalf = partialGroupCheck.cycleGroups.find((g: any) => g.cycleGroupId === 'cg-2d-done');
  assert(cgMixed && cgMixed.groupStatus === 'PARTIAL_OR_MIXED' && !cgMixed.allRequiredCyclesCompleted);
  assert(cgDoneHalf && cgDoneHalf.groupStatus === 'PARTIAL_OR_MIXED' && cgDoneHalf.unstartedCount === 1);

  // Now complete Cycle 2 of cg-2d-done -> groupStatus becomes COMPLETED
  const done2Start = await execListRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/executions', 'tok_2d_owner', 'POST', {
      scheduleId: 'sched_2d_done_2',
      executionStatus: 'IN_PROGRESS',
      actualStartTime: '2026-12-01T06:30:00Z',
    })
  );
  const done2Id = (await done2Start.json()).execution.id;
  await execPatchRoute.PATCH(
    reqWithAuth(`http://localhost/api/irrigation/executions/${done2Id}`, 'tok_2d_owner', 'PATCH', {
      executionStatus: 'COMPLETED',
      actualStartTime: '2026-12-01T06:30:00Z',
      actualEndTime: '2026-12-01T07:00:00Z',
      actualDurationMinutes: 30,
      actualVolumeLiters: 3050,
    }),
    { params: { id: done2Id } }
  );
  const fullGroupCheck = await (
    await execListRoute.GET(reqWithAuth('http://localhost/api/irrigation/executions?fieldId=fld_2d_1', 'tok_2d_viewer'))
  ).json();
  const cgDoneFull = fullGroupCheck.cycleGroups.find((g: any) => g.cycleGroupId === 'cg-2d-done');
  assert(
    cgDoneFull &&
      cgDoneFull.groupStatus === 'COMPLETED' &&
      cgDoneFull.allRequiredCyclesCompleted === true &&
      cgDoneFull.completedCount === 2 &&
      cgDoneFull.measuredVolumeTotalLiters === 6000,
    '2-of-2 completed cycle group must report COMPLETED and exact measured total'
  );

  // Safe valve test: OPEN then CLOSE must NEVER fabricate 4.5 mm/hr volume or completed outcomes
  const valveOpenRes = await valveRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/valve', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      action: 'OPEN',
      durationMinutes: 60,
    })
  );
  assert.strictEqual(valveOpenRes.status, 200);
  const valveOpenJson = await valveOpenRes.json();
  const manualSchedRow = await db.get(
    'SELECT water_volume_liters, water_depth_mm, status FROM irrigation_schedules WHERE id = ?',
    [valveOpenJson.scheduleId]
  );
  assert.strictEqual(manualSchedRow.water_volume_liters, 0);

  const valveCloseRes = await valveRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/valve', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      action: 'CLOSE',
    })
  );
  assert.strictEqual(valveCloseRes.status, 200);
  const manualClosedRow = await db.get(
    'SELECT status FROM irrigation_schedules WHERE id = ?',
    [valveOpenJson.scheduleId]
  );
  assert.notStrictEqual(manualClosedRow.status, 'COMPLETED');

  // --- Phase 6: Outcome Capture + Unproven LIVE_INGEST Claim vs Proven LIVE_INGEST + RBAC ---
  const outNullRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      executionId: exec1Id,
      actualIrrigationAt: '2026-12-01T06:50:00Z',
      dataOrigin: 'FARMER_REPORTED',
      observedMoistureBeforePct: 24.5,
      observedMoistureAfterPct: 33.2,
      farmerFeedback: 'Soil wet uniformly without runoff',
    })
  );
  assert.strictEqual(outNullRes.status, 201);
  assert.strictEqual((await outNullRes.json()).outcome.actualVolumeLiters, null);

  // Duplicate active outcome -> 409
  const dupOutRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      executionId: exec1Id,
      actualIrrigationAt: '2026-12-01T06:50:00Z',
      actualVolumeLiters: 5000,
    })
  );
  assert.strictEqual(dupOutRes.status, 409);

  // Spoof check: SIMULATED + LIVE_INGEST rejected 400
  const spoofRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      actualIrrigationAt: '2026-12-01T09:00:00Z',
      actualVolumeLiters: 4000,
      isSimulated: true,
      dataOrigin: 'LIVE_INGEST',
    })
  );
  assert.strictEqual(spoofRes.status, 400);

  // Unproven LIVE_INGEST claim (no matching telemetry_history / ingestion_log) -> retained as downgraded non-ML-eligible!
  const unprovenLiveRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      actualIrrigationAt: '2026-12-01T11:00:00Z',
      actualVolumeLiters: 4800,
      dataOrigin: 'LIVE_INGEST',
    })
  );
  assert.strictEqual(unprovenLiveRes.status, 201);
  const unprovenLiveJson = await unprovenLiveRes.json();
  assert.strictEqual(unprovenLiveJson.unprovenLiveClaim, true);
  assert.strictEqual(unprovenLiveJson.outcome.dataOrigin, 'FARMER_REPORTED');
  assert.strictEqual(unprovenLiveJson.eligibilityStatus, 'NOT_ELIGIBLE');
  assert.strictEqual(unprovenLiveJson.mlTrainingEligible, false);

  // Even after OWNER approves unproven claim, it remains NOT_ELIGIBLE & mlTrainingEligible=false
  const unprovenReviewRes = await outcomeReviewRoute.POST(
    reqWithAuth(
      `http://localhost/api/irrigation/outcomes/${unprovenLiveJson.outcomeId}/review`,
      'tok_2d_owner',
      'POST',
      { reviewStatus: 'APPROVED' }
    ),
    { params: { id: unprovenLiveJson.outcomeId } }
  );
  const unprovenReviewJson = await unprovenReviewRes.json();
  assert.strictEqual(unprovenReviewJson.eligibilityStatus, 'NOT_ELIGIBLE');
  assert.strictEqual(unprovenReviewJson.mlTrainingEligible, false);

  // SIMULATED outcome approved by OWNER stays NOT_ELIGIBLE & mlTrainingEligible=false
  const outSimRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      actualIrrigationAt: '2026-12-01T09:30:00Z',
      actualVolumeLiters: 4500,
      dataOrigin: 'SIMULATED',
    })
  );
  const outSimId = (await outSimRes.json()).outcomeId;
  assert.strictEqual(
    (
      await outcomeReviewRoute.POST(
        reqWithAuth(`http://localhost/api/irrigation/outcomes/${outSimId}/review`, 'tok_2d_mgr', 'POST', {
          reviewStatus: 'APPROVED',
        }),
        { params: { id: outSimId } }
      )
    ).status,
    403,
    'MANAGER cannot review outcomes'
  );
  const simReviewJson = await (
    await outcomeReviewRoute.POST(
      reqWithAuth(`http://localhost/api/irrigation/outcomes/${outSimId}/review`, 'tok_2d_owner', 'POST', {
        reviewStatus: 'APPROVED',
      }),
      { params: { id: outSimId } }
    )
  ).json();
  assert.strictEqual(simReviewJson.eligibilityStatus, 'NOT_ELIGIBLE');
  assert.strictEqual(simReviewJson.mlTrainingEligible, false);

  // OPERATOR_ENTERED approved -> VALIDATED operationally, STILL mlTrainingEligible=false
  const outOpRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_mgr', 'POST', {
      fieldId: 'fld_2d_1',
      executionId: partExecId,
      actualIrrigationAt: '2026-12-01T08:20:00Z',
      actualVolumeLiters: 2400,
      actualDurationMinutes: 20,
      dataOrigin: 'OPERATOR_ENTERED',
    })
  );
  const outOpId = (await outOpRes.json()).outcomeId;
  const opReviewJson = await (
    await outcomeReviewRoute.POST(
      reqWithAuth(`http://localhost/api/irrigation/outcomes/${outOpId}/review`, 'tok_2d_owner', 'POST', {
        reviewStatus: 'APPROVED',
      }),
      { params: { id: outOpId } }
    )
  ).json();
  assert.strictEqual(opReviewJson.eligibilityStatus, 'VALIDATED');
  assert.strictEqual(opReviewJson.mlTrainingEligible, false);

  // FARMER_REPORTED volume approved by owner -> operationally VALIDATED, STILL mlTrainingEligible=false (Test 8)
  const outFarmerVolRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      actualIrrigationAt: '2026-12-01T10:15:00Z',
      actualVolumeLiters: 4100,
      dataOrigin: 'FARMER_REPORTED',
      volumeSource: 'FARMER_REPORTED',
    })
  );
  assert.strictEqual(outFarmerVolRes.status, 201);
  const outFarmerVolId = (await outFarmerVolRes.json()).outcomeId;
  const farmerVolReview = await (
    await outcomeReviewRoute.POST(
      reqWithAuth(`http://localhost/api/irrigation/outcomes/${outFarmerVolId}/review`, 'tok_2d_owner', 'POST', {
        reviewStatus: 'APPROVED',
      }),
      { params: { id: outFarmerVolId } }
    )
  ).json();
  assert.strictEqual(farmerVolReview.eligibilityStatus, 'VALIDATED');
  assert.strictEqual(farmerVolReview.mlTrainingEligible, false, 'FARMER_REPORTED must remain ML ineligible after owner approval');

  // FAIL-CLOSED LIVE_INGEST TESTS (Tests 1-5, 11):
  // Seed accepted MQTT + REST + soil-moisture telemetry + unrelated pump OFF telemetry within ±24h
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, is_interpolated, flagged_anomaly, data_origin)
     VALUES ('SNS-2D-001', 'fld_2d_1', '2026-12-02T05:55:00Z', 31.0, 27.0, 96.0, 'ON', FALSE, FALSE, 'LIVE_INGEST')`
  );
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, is_interpolated, flagged_anomaly, data_origin)
     VALUES ('SNS-2D-001', 'fld_2d_1', '2026-12-02T06:02:00Z', 32.0, 27.0, 96.0, 'OFF', FALSE, FALSE, 'LIVE_INGEST')`
  );
  await db.run(
    `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload)
     VALUES ('2026-12-02T05:55:00Z', 'mqtt', 'SNS-2D-001', 'fld_2d_1', 'ACCEPTED', 'OK', 'Live MQTT soil reading', '{}')`
  );
  await db.run(
    `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload)
     VALUES ('2026-12-02T06:02:00Z', 'rest', 'SNS-2D-001', 'fld_2d_1', 'ACCEPTED', 'OK', 'Live REST soil reading', '{}')`
  );

  // Tests 1, 2, 3, 4, 5, 11: Even with accepted MQTT, REST, and soil telemetry present, claiming LIVE_INGEST or VERIFIED_FLOW_METER via HTTP MUST FAIL CLOSED!
  const soilMqttSpoofRes = await outcomesRoute.POST(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      executionId: done1Id,
      actualIrrigationAt: '2026-12-02T06:00:00Z',
      actualVolumeLiters: 2950,
      actualDurationMinutes: 30,
      dataOrigin: 'LIVE_INGEST',
      volumeSource: 'VERIFIED_FLOW_METER',
      measurementReference: 'client-claimed-mqtt-ref',
    })
  );
  assert.strictEqual(soilMqttSpoofRes.status, 201);
  const soilMqttJson = await soilMqttSpoofRes.json();
  assert.strictEqual(soilMqttJson.unprovenLiveClaim, true, 'MQTT/REST soil telemetry must NOT verify volume provenance');
  assert.strictEqual(soilMqttJson.outcome.dataOrigin, 'FARMER_REPORTED');
  assert.strictEqual(soilMqttJson.outcome.volumeSource, 'FARMER_REPORTED');
  assert.strictEqual(soilMqttJson.outcome.measurementReference, null);
  assert.strictEqual(soilMqttJson.outcome.actualVolumeLiters, 2950, 'Operational volume measurement must still be preserved');
  assert.strictEqual(soilMqttJson.eligibilityStatus, 'NOT_ELIGIBLE');
  assert.strictEqual(soilMqttJson.mlTrainingEligible, false);

  // Even after owner approves that unverified live claim, it stays NOT_ELIGIBLE & mlTrainingEligible=false
  const soilMqttReview = await (
    await outcomeReviewRoute.POST(
      reqWithAuth(`http://localhost/api/irrigation/outcomes/${soilMqttJson.outcomeId}/review`, 'tok_2d_owner', 'POST', {
        reviewStatus: 'APPROVED',
      }),
      { params: { id: soilMqttJson.outcomeId } }
    )
  ).json();
  assert.strictEqual(soilMqttReview.eligibilityStatus, 'NOT_ELIGIBLE');
  assert.strictEqual(soilMqttReview.mlTrainingEligible, false);

  // Test 12: Isolated verified flow-meter fixture -> ONLY when verified measurement evidence & reference exist
  const isolatedVerifiedMeterFixture = async (input: any) => {
    if (
      input.fieldId === 'fld_2d_1' &&
      input.executionId === done2Id &&
      input.actualVolumeLiters === 3050 &&
      input.measurementReference === 'flow-meter-fixture-cg2-seq2'
    ) {
      return {
        verified: true,
        reason: 'Verified by isolated test flow-meter fixture',
        measurementReference: 'flow-meter-fixture-cg2-seq2',
        volumeSource: 'VERIFIED_FLOW_METER' as const,
      };
    }
    return { verified: false, reason: 'No matching fixture evidence' };
  };

  const fixtureMeterRes = await outcomeService.processOutcomePost(
    reqWithAuth('http://localhost/api/irrigation/outcomes', 'tok_2d_owner', 'POST', {
      fieldId: 'fld_2d_1',
      predictionId: 'pred_2d',
      executionId: done2Id,
      actualIrrigationAt: '2026-12-02T07:00:00Z',
      actualVolumeLiters: 3050,
      actualDurationMinutes: 30,
      dataOrigin: 'LIVE_INGEST',
      volumeSource: 'VERIFIED_FLOW_METER',
      measurementReference: 'flow-meter-fixture-cg2-seq2',
    }),
    { flowMeterVerifier: isolatedVerifiedMeterFixture }
  );
  assert.strictEqual(fixtureMeterRes.status, 201);
  const fixtureJson = await fixtureMeterRes.json();
  assert.strictEqual(fixtureJson.unprovenLiveClaim, false);
  assert.strictEqual(fixtureJson.outcome.dataOrigin, 'LIVE_INGEST');
  assert.strictEqual(fixtureJson.outcome.volumeSource, 'VERIFIED_FLOW_METER');
  assert.strictEqual(fixtureJson.outcome.measurementReference, 'flow-meter-fixture-cg2-seq2');
  assert.strictEqual(fixtureJson.mlTrainingEligible, false, 'Must still require owner approval before ML eligible');

  const fixtureReviewJson = await (
    await outcomeReviewRoute.POST(
      reqWithAuth(
        `http://localhost/api/irrigation/outcomes/${fixtureJson.outcomeId}/review`,
        'tok_2d_owner',
        'POST',
        { reviewStatus: 'APPROVED' }
      ),
      { params: { id: fixtureJson.outcomeId } }
    )
  ).json();
  assert.strictEqual(fixtureReviewJson.eligibilityStatus, 'VALIDATED');
  assert.strictEqual(fixtureReviewJson.mlTrainingEligible, true);

  console.log('PHASE2D_DB_AND_API_PASSED');
}

function testDbAndApiChild() {
  console.log('[1/5] Verifying SQLite legacy rebuild, execution lifecycle, terminal immutability, cycle groups, RBAC, valve safety, and live provenance...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2d-'));
  const tmpDb = path.join(tmpDir, 'phase2d.sqlite');

  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_FILE: tmpDb };
  delete env.DATABASE_URL;
  delete env.POSTGRES_URL;
  delete env.PGHOST;

  const res = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename, '--child'],
    { env, encoding: 'utf8', timeout: 60000 }
  );
  const out = `${res.stdout || ''}\n${res.stderr || ''}`.trim();
  check(
    res.status === 0 && out.includes('PHASE2D_DB_AND_API_PASSED'),
    'Phase 2D isolated SQLite migration, execution lifecycle, RBAC, and outcome API suite passed',
    out
  );

  // Python ML guard & database.py verification on the exact same DB
  console.log('[2/5] Verifying Python ml/training_data_guard.py isolation & ml/database.py schema...');
  const pyScript = `
import sqlite3
import tempfile
from pathlib import Path
import pandas as pd
from ml.training_data_guard import validate_reviewed_training_data
from ml.database import DatabaseConnection, ensure_advisory_schema

conn = sqlite3.connect(r"${tmpDb}")
df_all = pd.read_sql_query("""
    SELECT id AS outcome_id, actual_irrigation_at, data_origin, review_status,
           eligibility_status, actual_volume_liters, volume_source, measurement_reference
      FROM irrigation_outcomes
""", conn)

# 1) Mixed VALIDATED rows (OPERATOR_ENTERED + FARMER_REPORTED + LIVE_INGEST) MUST be blocked by ml/training_data_guard.py
df_validated = df_all[df_all["eligibility_status"] == "VALIDATED"].copy()
assert len(df_validated) == 3, f"Expected 3 VALIDATED rows (OPERATOR_ENTERED + FARMER_REPORTED + verified meter), got {len(df_validated)}"
blocked_non_live = False
try:
    validate_reviewed_training_data(df_validated)
except ValueError:
    blocked_non_live = True
assert blocked_non_live, "VALIDATED non-LIVE_INGEST / non-VERIFIED_FLOW_METER rows must NOT pass validate_reviewed_training_data"

# 2) Test guard rejections for missing actual_volume_liters, missing volume_source, and missing measurement_reference
df_live = df_all[(df_all["eligibility_status"] == "VALIDATED") & (df_all["data_origin"] == "LIVE_INGEST")].copy()
assert len(df_live) == 1
out_df = validate_reviewed_training_data(df_live)
assert len(out_df) == 1

for mut_col, mut_val in [("actual_volume_liters", None), ("volume_source", None), ("volume_source", "SENSOR_MEASURED"), ("measurement_reference", "")]:
    bad_df = df_live.copy()
    bad_df[mut_col] = mut_val
    raised = False
    try:
        validate_reviewed_training_data(bad_df)
    except ValueError:
        raised = True
    assert raised, f"training_data_guard must reject {mut_col}={mut_val!r}"

# 3) Verify ml/database.py ensure_advisory_schema handles legacy SQLite outcomes rebuild safely + idempotently
with tempfile.TemporaryDirectory() as td:
    py_db = Path(td) / "py_legacy.sqlite"
    c2 = sqlite3.connect(str(py_db))
    c2.execute("""CREATE TABLE irrigation_outcomes (
        id VARCHAR(64) PRIMARY KEY, prediction_id VARCHAR(64), field_id VARCHAR(64) NOT NULL,
        farmer_id VARCHAR(64) NOT NULL, actual_irrigation_at VARCHAR(64) NOT NULL,
        actual_volume_liters REAL NOT NULL, source VARCHAR(32) NOT NULL,
        review_status VARCHAR(16) NOT NULL DEFAULT 'PENDING', notes TEXT,
        reviewed_by VARCHAR(64), reviewed_at VARCHAR(64), created_at VARCHAR(64) NOT NULL
    )""")
    c2.execute("INSERT INTO irrigation_outcomes VALUES ('o1','p1','f1','u1','2026-01-01T00:00:00Z',500.0,'SIMULATED','APPROVED',NULL,NULL,NULL,'2026-01-01T00:00:00Z')")
    c2.execute("INSERT INTO irrigation_outcomes VALUES ('o2','p1','f1','u1','2026-01-02T00:00:00Z',750.0,'LIVE_INGEST','APPROVED',NULL,NULL,NULL,'2026-01-02T00:00:00Z')")
    c2.commit()
    c2.close()
    raw_c2 = sqlite3.connect(str(py_db))
    raw_c2.row_factory = sqlite3.Row
    dc = DatabaseConnection(raw_c2, "sqlite")
    try:
        ensure_advisory_schema(dc)
        ensure_advisory_schema(dc)
        cols = dc.cursor().execute("PRAGMA table_info(irrigation_outcomes)").fetchall()
        col_names = {row["name"] for row in cols}
        vol_col = [row for row in cols if row["name"] == "actual_volume_liters"][0]
        assert vol_col["notnull"] == 0, "ml/database.py must drop NOT NULL on actual_volume_liters"
        assert "actual_duration_minutes" in col_names
        assert "measurement_reference" in col_names
        o2 = dc.cursor().execute("SELECT data_origin, volume_source, eligibility_status FROM irrigation_outcomes WHERE id = 'o2'").fetchone()
        assert o2["volume_source"] != "VERIFIED_FLOW_METER", "Legacy row must not become VERIFIED_FLOW_METER"
        assert o2["eligibility_status"] == "NOT_ELIGIBLE", "Legacy unverified LIVE_INGEST must be demoted to NOT_ELIGIBLE"
        tbls = {r["name"] for r in dc.cursor().execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        assert "irrigation_executions" in tbls
    finally:
        dc.close()

conn.close()

# 4) Verify smart_irrigation_api.get_model_benchmark() excludes unverified/farmer/simulated outcomes from eligible_outcome_count
import smart_irrigation_api as sapi
rc = sqlite3.connect(r"${tmpDb}")
rc.row_factory = sqlite3.Row
orig_get_conn = sapi.get_db_connection
sapi.get_db_connection = lambda: rc
try:
    bm = sapi.get_model_benchmark()
    assert bm["status"] == "not_trained"
    assert bm["evaluation_ready"] is False
    assert bm["metrics"] is None
    assert bm["eligible_outcome_count"] == 1, f"Expected eligible_outcome_count=1 (only verified meter), got {bm['eligible_outcome_count']}"
finally:
    sapi.get_db_connection = orig_get_conn

print("PY_GUARD_OK")
`;
  const pyRes = spawnSync('python', ['-c', pyScript], { env, encoding: 'utf8', timeout: 90000 });
  const pyOut = `${pyRes.error ? pyRes.error.message + '\n' : ''}${pyRes.stdout || ''}\n${pyRes.stderr || ''}`.trim();
  check(
    pyRes.status === 0 && pyOut.includes('PY_GUARD_OK'),
    'ml/training_data_guard.py admits ONLY proven APPROVED LIVE_INGEST and ml/database.py matches Phase 2D schema',
    pyOut
  );

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // ignore cleanup issues
  }
}

async function testPostgresFreshAndLegacyMigration() {
  console.log('[3/5] Verifying PostgreSQL fresh init and legacy irrigation_outcomes (missing actual_duration_minutes) upgrade...');
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'lib/db/migrations/005_execution_and_outcomes.sql'),
    'utf8'
  );
  const sql6 = fs.readFileSync(
    path.resolve(process.cwd(), 'lib/db/migrations/006_volume_provenance.sql'),
    'utf8'
  );
  check(
    sql.includes('pg_advisory_xact_lock') &&
      sql.includes('CREATE TABLE IF NOT EXISTS irrigation_executions') &&
      sql.includes('CREATE TABLE IF NOT EXISTS irrigation_outcomes') &&
      sql.includes('ALTER COLUMN actual_volume_liters DROP NOT NULL') &&
      sql.includes('ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS actual_duration_minutes REAL') &&
      sql.includes('idx_executions_unique_active_schedule') &&
      sql.includes('idx_outcomes_unique_execution') &&
      sql6.includes('measurement_reference') &&
      sql6.includes('VERIFIED_FLOW_METER') &&
      sql6.includes('UNVERIFIED_LEGACY'),
    '005 & 006 PG migrations include actual_duration_minutes, measurement_reference, fail-closed backfill, and partial indexes'
  );

  const envFromFile = loadEnvVars();
  const databaseUrl =
    process.env.DATABASE_URL ||
    envFromFile.DATABASE_URL ||
    (envFromFile.PGHOST
      ? `postgres://${envFromFile.PGUSER || 'postgres'}:${envFromFile.PGPASSWORD || 'postgres'}@${envFromFile.PGHOST}:${envFromFile.PGPORT || '5432'}/${envFromFile.PGDATABASE || 'postgres'}`
      : '');

  if (!databaseUrl) {
    console.log('  SKIP: PostgreSQL connection environment variables unavailable.');
    return;
  }

  const { Pool } = await import('pg');
  const probePool = new Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 3000 });
  try {
    await probePool.query('SELECT 1');
  } catch (err: any) {
    console.log(`  SKIP: PostgreSQL unreachable (${err?.message || err}).`);
    await probePool.end();
    return;
  }

  const freshSchema = `test_p2d_fresh_${Date.now()}`;
  const legacySchema = `test_p2d_legacy_${Date.now()}`;
  try {
    const baseUrl = new URL(databaseUrl);
    const buildSchemaUrl = (schemaName: string) => {
      const cloned = new URL(baseUrl.toString());
      cloned.searchParams.set('options', `-c search_path=${schemaName}`);
      return cloned.toString();
    };

    const pgChildScript = `
      import assert from 'assert';
      import { Pool } from 'pg';

      async function main() {
        const mode = process.env.PG_MODE;
        if (mode === 'legacy_seed') {
          const pool = new Pool({ connectionString: process.env.DATABASE_URL });
          await pool.query(\`
            CREATE TABLE farmers (
              id VARCHAR(64) PRIMARY KEY, username VARCHAR(64) NOT NULL UNIQUE,
              phone VARCHAR(32) NOT NULL UNIQUE, email VARCHAR(128) NOT NULL UNIQUE,
              password_hash TEXT NOT NULL, name VARCHAR(128) NOT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE fields (
              id VARCHAR(64) PRIMARY KEY, name VARCHAR(128) NOT NULL,
              farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
              latitude REAL NOT NULL, longitude REAL NOT NULL,
              crop_type VARCHAR(64) NOT NULL, crop_stage VARCHAR(64) NOT NULL,
              soil_type VARCHAR(64) NOT NULL, area_acres REAL NOT NULL,
              sensor_id VARCHAR(64) NOT NULL UNIQUE,
              field_capacity_pct REAL NOT NULL, wilting_point_pct REAL NOT NULL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE irrigation_predictions (
              id VARCHAR(64) PRIMARY KEY, field_id VARCHAR(64) NOT NULL, farmer_id VARCHAR(64) NOT NULL,
              created_at VARCHAR(64) NOT NULL, sensor_timestamp VARCHAR(64) NOT NULL,
              sensor_source VARCHAR(32) NOT NULL, input_json TEXT NOT NULL,
              recommendation_json TEXT NOT NULL, advisory_version VARCHAR(64) NOT NULL
            );
            CREATE TABLE irrigation_schedules (
              id VARCHAR(64) PRIMARY KEY,
              farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
              field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
              source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
              status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
              scheduled_time VARCHAR(64), duration_minutes INTEGER,
              water_depth_mm REAL NOT NULL, water_volume_liters REAL NOT NULL,
              reason TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            -- Legacy pre-2D irrigation_outcomes WITHOUT actual_duration_minutes, schedule_id, execution_id, etc., and WITH NOT NULL volume
            CREATE TABLE irrigation_outcomes (
              id VARCHAR(64) PRIMARY KEY, prediction_id VARCHAR(64),
              field_id VARCHAR(64) NOT NULL, farmer_id VARCHAR(64) NOT NULL,
              actual_irrigation_at VARCHAR(64) NOT NULL, actual_volume_liters REAL NOT NULL,
              source VARCHAR(32) NOT NULL, review_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
              notes TEXT, reviewed_by VARCHAR(64), reviewed_at VARCHAR(64), created_at VARCHAR(64) NOT NULL
            );
            INSERT INTO irrigation_outcomes (id, prediction_id, field_id, farmer_id, actual_irrigation_at, actual_volume_liters, source, review_status, notes, created_at)
            VALUES ('pg_legacy_1', 'p1', 'f1', 'u1', '2026-01-01T00:00:00Z', 900.0, 'SIMULATED', 'APPROVED', 'Legacy PG row', '2026-01-01T00:00:00Z');
          \`);
          await pool.end();
          process.exit(0);
        }

        const initMod: any = await import('./lib/db/init');
        const dbMod: any = await import('./lib/db');
        const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;
        const db = dbMod.db || dbMod.default?.db;

        // Run twice to confirm repeated migration execution safety
        await initDatabase();
        await initDatabase();

        const cols = await db.all(
          "SELECT column_name, is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'irrigation_outcomes'"
        );
        const colMap = new Map(cols.map((c: any) => [c.column_name, c.is_nullable]));
        assert(colMap.has('actual_duration_minutes'), 'PG irrigation_outcomes must have actual_duration_minutes');
        assert(colMap.has('measurement_reference'), 'PG irrigation_outcomes must have measurement_reference');
        assert.strictEqual(colMap.get('actual_volume_liters'), 'YES', 'PG actual_volume_liters must be nullable');
        assert(colMap.has('schedule_id') && colMap.has('execution_id') && colMap.has('eligibility_status'));

        const execTbl = await db.get(
          "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = 'irrigation_executions'"
        );
        assert(execTbl, 'PG irrigation_executions table must exist');

        if (mode === 'legacy_verify') {
          const preserved = await db.get("SELECT id, actual_volume_liters, volume_source FROM irrigation_outcomes WHERE id = 'pg_legacy_1'");
          assert(preserved && Number(preserved.actual_volume_liters) === 900, 'PG legacy row must survive migration');
          assert.notStrictEqual(preserved.volume_source, 'VERIFIED_FLOW_METER', 'PG legacy row must never become VERIFIED_FLOW_METER');
          await db.run(
            "INSERT INTO irrigation_outcomes (id, field_id, farmer_id, actual_irrigation_at, actual_volume_liters, actual_duration_minutes, source, data_origin, volume_source, review_status, eligibility_status, created_at) VALUES ('pg_null_vol', 'f1', 'u1', '2026-12-01T00:00:00Z', NULL, 35, 'FARMER_REPORTED', 'FARMER_REPORTED', NULL, 'PENDING', 'PENDING_VALIDATION', '2026-12-01T00:00:00Z')"
          );
        }
        console.log('PG_MIGRATION_OK');
      }
      main().catch((e) => { console.error(e); process.exit(1); });
    `;

    const runPgChild = (schemaUrl: string, mode: string) => {
      const env = { ...process.env, DATABASE_URL: schemaUrl, PG_MODE: mode };
      const r = spawnSync(
        process.execPath,
        [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), '-e', pgChildScript],
        { env, encoding: 'utf8', timeout: 60000 }
      );
      if (r.status !== 0) {
        throw new Error(`PG mode=${mode} failed (${r.status}): ${r.stderr || r.stdout}`);
      }
      return `${r.stdout || ''}`;
    };

    await probePool.query(`CREATE SCHEMA "${freshSchema}"`);
    const freshOut = runPgChild(buildSchemaUrl(freshSchema), 'fresh');
    check(freshOut.includes('PG_MIGRATION_OK'), 'Fresh PostgreSQL initialization + idempotency passed');

    await probePool.query(`CREATE SCHEMA "${legacySchema}"`);
    runPgChild(buildSchemaUrl(legacySchema), 'legacy_seed');
    const legacyOut = runPgChild(buildSchemaUrl(legacySchema), 'legacy_verify');
    check(
      legacyOut.includes('PG_MIGRATION_OK'),
      'Legacy PostgreSQL upgrade (missing actual_duration_minutes & NOT NULL volume) + data preservation + idempotency passed'
    );
  } finally {
    await probePool.query(`DROP SCHEMA IF EXISTS "${freshSchema}" CASCADE`).catch(() => {});
    await probePool.query(`DROP SCHEMA IF EXISTS "${legacySchema}" CASCADE`).catch(() => {});
    await probePool.end();
  }
}

function testVolumeChartDataSource() {
  console.log('[4/5] Verifying IrrigationVolumeChart uses measured executions/outcomes and never fabricates planned volume...');
  // Case 1: Only planned/scheduled runs exist -> delivered total must be null ("Not available")
  const plannedOnly = buildVolumeChartDataset({
    schedules: [
      { id: 's1', status: 'SCHEDULED', water_depth_mm: 5, water_volume_liters: 5400, scheduled_time: '2026-12-01T06:00:00Z' },
      { id: 's2', status: 'SKIPPED_RAIN', water_depth_mm: 4, water_volume_liters: 3200, scheduled_time: '2026-12-02T06:00:00Z' },
    ],
    executions: [],
    outcomes: [],
  });
  check(
    plannedOnly.totalVolumeDeliveredLiters === null &&
      plannedOnly.totalWaterSavedLiters === 3200 &&
      plannedOnly.runs.length === 1 &&
      plannedOnly.runs[0].kind === 'RAIN_SKIP',
    'Planned schedules never count as Water Dispatched; rain-skip tracked separately'
  );

  // Case 2: Completed execution without measured volume + measured execution + standalone outcome
  const mixedMeasured = buildVolumeChartDataset({
    schedules: [
      { id: 's1', status: 'SCHEDULED', water_depth_mm: 5, water_volume_liters: 5400 },
    ],
    executions: [
      {
        id: 'e1',
        executionStatus: 'COMPLETED',
        actualStartTime: '2026-12-01T06:00:00Z',
        actualEndTime: '2026-12-01T06:45:00Z',
        actualVolumeLiters: null,
        dataOrigin: 'FARMER_REPORTED',
      },
      {
        id: 'e2',
        executionStatus: 'PARTIALLY_COMPLETED',
        actualStartTime: '2026-12-02T06:00:00Z',
        actualEndTime: '2026-12-02T06:20:00Z',
        actualVolumeLiters: 2400,
        dataOrigin: 'OPERATOR_ENTERED',
      },
    ],
    outcomes: [
      {
        id: 'o1',
        executionId: null,
        actualIrrigationAt: '2026-12-03T06:00:00Z',
        actualVolumeLiters: 5100,
        reviewStatus: 'APPROVED',
        dataOrigin: 'SENSOR_MEASURED',
      },
    ],
  });
  check(
    mixedMeasured.totalVolumeDeliveredLiters === 7500 &&
      mixedMeasured.measuredDeliveredRunsCount === 2 &&
      mixedMeasured.runs[0].actualVolumeLiters === null,
    'Volume chart sums only verified measured deliveries (2400 + 5100 = 7500 L) and preserves null on unmeasured run'
  );
}

function testUiIntegration() {
  console.log('[5/5] Verifying Phase 2D execution, cycle-group rollup, owner review gating, and chart UI integration...');
  const optSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'components/irrigation/IrrigationScheduleOptimizer.tsx'),
    'utf8'
  );
  const pageSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'app/page.tsx'),
    'utf8'
  );
  const chartSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'components/charts/IrrigationVolumeChart.tsx'),
    'utf8'
  );

  check(
    optSrc.includes('/api/irrigation/executions') &&
      optSrc.includes('Cycle-Group Execution Summary') &&
      optSrc.includes("selectedSchedule.userRole !== 'VIEWER'") &&
      optSrc.includes('Not available'),
    'IrrigationScheduleOptimizer enforces VIEWER read-only protection and renders cycle-group summary'
  );
  check(
    pageSrc.includes('canReviewAsOwner') &&
      pageSrc.includes('Owner review required') &&
      pageSrc.includes('executions={executions}') &&
      pageSrc.includes('outcomes={outcomes}') &&
      pageSrc.includes('cycleGroups.length > 0'),
    'Dashboard History gates Approve/Reject to field OWNER, passes actual executions/outcomes to chart, and renders cycleGroups'
  );
  check(
    chartSrc.includes('Not available') && chartSrc.includes('Water Dispatched (Actual)'),
    'IrrigationVolumeChart displays actual measured deliveries and Not available fallback'
  );
}

async function main() {
  if (process.argv.includes('--child')) {
    await runPhase2dChild();
    process.exit(0);
  }

  testDbAndApiChild();
  await testPostgresFreshAndLegacyMigration();
  testVolumeChartDataSource();
  testUiIntegration();

  console.log('\n======================================================');
  console.log(`PHASE 2D REVERIFICATION SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log('======================================================');
  assert.strictEqual(failed, 0, `${failed} check(s) failed`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
