/**
 * Sasyam AI — Automated E2E Verification for:
 * 1. Shared Pump Runtime Calculation & Formatting
 * 2. Pump Flow Rate Configuration & Guard against Predicted Water Volume (356124)
 * 3. Automatic On-Demand Schedule Optimization (without manual water input)
 * 4. Missing Flow Rate Pending Configuration Handling & Post-Config Recalculation
 * 5. Duplicate Pending Schedule Prevention
 */

import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

// Hydrate .env before importing db so tests exercise the configured PostgreSQL DB when available
const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

let passed = 0;
let failed = 0;

function assert(condition: boolean, name: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${name}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${name}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function runTests() {
  const { initDatabase } = await import('../lib/db/init');
  const { db } = await import('../lib/db');
  const { calculatePumpRuntimeMinutes, formatPumpRuntime } = await import('../lib/ml/predictor');
  const { PATCH: patchField } = await import('../app/api/fields/[id]/route');
  const { POST: optimizeSchedule } = await import('../app/api/irrigation/optimize/route');
  const { POST: predictIrrigation } = await import('../app/api/ml/predict/route');

  console.log('\n================================================================');
  console.log('  SASYAM AI — PUMP FLOW & SCHEDULE OPTIMIZER VERIFICATION');
  console.log(`  DB Engine: ${db.getDbEngine()}`);
  console.log('================================================================\n');

  await initDatabase();

  // 1. Shared Runtime Helper Checks
  console.log('[1/4] Testing Shared Pump Runtime Calculation...');
  {
    assert(calculatePumpRuntimeMinutes(356124, null) === null, 'Returns null when flow rate is unconfigured');
    assert(calculatePumpRuntimeMinutes(356124, 0) === null, 'Returns null when flow rate is zero');
    const mins = calculatePumpRuntimeMinutes(36000, 600);
    assert(mins === 60, `36000 L / 600 L/min = 60 min (got ${mins})`);
    assert(formatPumpRuntime(mins) === '1h 0m', 'Formats 60 minutes cleanly as 1h 0m');
    assert(formatPumpRuntime(119.9) === '2h 0m', 'Rounds 119.9 minutes to 2h 0m without 1h 60m overflow');
    assert(formatPumpRuntime(null) === 'Not configured', 'Unconfigured runtime formats as Not configured');
  }

  // 2. Verify Plot Wheat (field_1796043368699_gehp) corrupted flow rate was cleaned
  console.log('\n[2/4] Verifying Corrupted Flow Rate Cleanup & Field Validation...');
  {
    const plotWheat = await db.get<{ id: string; flow_rate_liters_per_min: number | null; flow_rate_origin: string | null }>(
      'SELECT id, flow_rate_liters_per_min, flow_rate_origin FROM fields WHERE id = ?',
      ['field_1796043368699_gehp']
    );
    if (plotWheat) {
      assert(
        plotWheat.flow_rate_liters_per_min === null && plotWheat.flow_rate_origin === null,
        'Plot Wheat has clean NULL flow rate after removing 356124'
      );
    }
  }

  // 3. Create isolated test field with fresh sensor + verified weather to test full E2E workflow
  const testFieldId = `field_e2e_test_${Date.now()}`;
  const testSensorId = `SNS-E2E-${Date.now().toString().slice(-5)}`;
  const nowIso = new Date().toISOString();
  const expiresIso = new Date(Date.now() + 3600 * 1000).toISOString();

  const demoFarmer = await db.get<{ id: string }>('SELECT id FROM farmers WHERE username = ?', ['farmer_sethu']);
  const farmerId = demoFarmer?.id || 'farmer_01';

  try {
    await db.run(
      `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, created_at, updated_at)
       VALUES (?, 'E2E Test Wheat', ?, 16.8524, 74.5815, 'Wheat', 'Mid-season', 'Black Soil', 2.0, ?, 38.0, 22.0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [testFieldId, farmerId, testSensorId]
    );
    await db.run(
      `INSERT INTO sensors (id, field_id, model, battery_pct, last_seen, status, created_at)
       VALUES (?, ?, 'Sasyam-Node-v2', 95.0, ?, 'ONLINE', CURRENT_TIMESTAMP)`,
      [testSensorId, testFieldId, nowIso]
    );
    await db.run(
      `INSERT INTO current_reading (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, age_minutes, is_stale, status, data_origin, updated_at)
       VALUES (?, ?, ?, 24.0, 26.0, 95.0, 'OFF', 1.0, FALSE, 'FRESH', 'LIVE_INGEST', CURRENT_TIMESTAMP)`,
      [testSensorId, testFieldId, nowIso]
    );
    await db.run(
      `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload)
       VALUES (?, 'rest', ?, ?, 'ACCEPTED', 'VALID_TELEMETRY', 'E2E valid telemetry', '{}')`,
      [nowIso, testSensorId, testFieldId]
    );

    const forecastDays = Array.from({ length: 7 }, (_, i) => ({
      date: new Date(Date.now() + i * 86400000).toISOString().slice(0, 10),
      tempC: 27,
      minTempC: 20,
      maxTempC: 33,
      rainMm: 0,
      rainProbabilityPct: 0,
      et0MmDay: 4.5,
      conditions: 'Clear',
    }));
    await db.run(
      `INSERT INTO weather_cache (field_id, fetched_at, current_json, forecast_json, source, is_stale, data_origin, expires_at)
       VALUES (?, ?, ?, ?, 'open_meteo', 0, 'PROVIDER_API', ?)
       ON CONFLICT (field_id) DO UPDATE SET
         fetched_at = excluded.fetched_at,
         current_json = excluded.current_json,
         forecast_json = excluded.forecast_json,
         source = excluded.source,
         is_stale = 0,
         data_origin = 'PROVIDER_API',
         expires_at = excluded.expires_at`,
      [
        testFieldId,
        nowIso,
        JSON.stringify({ tempC: 27, humidityPct: 50, windSpeedKmh: 8 }),
        JSON.stringify(forecastDays),
        expiresIso,
      ]
    );

    // Run prediction via FastAPI -> Next.js route
    console.log('\n[3/4] Testing Prediction -> Missing Flow Schedule -> Flow Save -> Recalculation...');
    const predReq = new NextRequest('http://localhost:3000/api/ml/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fieldId: testFieldId }),
    });
    const predRes = await predictIrrigation(predReq);
    const predJson = await predRes.json();

    if (predRes.status === 503) {
      console.log('  ℹ️ FastAPI unavailable during standalone run; skipping live FastAPI assertions.');
    } else {
      assert(predRes.status === 200 && predJson.success, 'ML prediction succeeded', predJson.error);
      const predictionId = predJson.advisoryMetadata?.predictionId;
      const predictedVol = predJson.recommendedVolumeLiters;
      assert(Boolean(predictionId) && predictedVol > 0, `Saved prediction ${predictionId} returned ${predictedVol} L`);
      assert(predJson.recommendedPumpDurationMin === null, 'Pump runtime is null (Not configured) before flow config');

      // Test rejecting predicted volume entered as pump flow rate
      const badFlowReq = new NextRequest(`http://localhost:3000/api/fields/${testFieldId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowRateLitersPerMinute: predictedVol }),
      });
      const badFlowRes = await patchField(badFlowReq, { params: { id: testFieldId } });
      assert(badFlowRes.status === 400, `Rejects predicted volume (${predictedVol}) submitted as flow rate`);

      // Test on-demand schedule creation WITHOUT flow rate and WITHOUT manual water input
      const missingFlowOptReq = new NextRequest('http://localhost:3000/api/irrigation/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldId: testFieldId,
          predictionId,
          horizonHours: 48,
          onDemand: true,
        }),
      });
      const missingFlowOptRes = await optimizeSchedule(missingFlowOptReq);
      const missingFlowOptJson = await missingFlowOptRes.json();
      assert(missingFlowOptRes.status === 200 && missingFlowOptJson.success, 'On-demand scheduling succeeds without manual water input when flow rate is missing', missingFlowOptJson.error);
      assert(missingFlowOptJson.waterAvailableLiters === null, 'Did not invent or substitute waterAvailableLiters');
      assert(
        missingFlowOptJson.optimized_plan?.water_budget_liters === null &&
        missingFlowOptJson.optimized_plan?.water_budget_status === 'UNCONFIGURED',
        'Optimizer reported water_budget_liters=null / UNCONFIGURED instead of substituting predicted volume'
      );

      // Verify persistent Pending Configuration row in DB
      const pendingRows1 = await db.all<any>(
        `SELECT id, status, configuration_required, duration_minutes, scheduled_time, water_volume_liters, water_available_liters
         FROM irrigation_schedules WHERE field_id = ? AND status = 'RECOMMENDED'`,
        [testFieldId]
      );
      assert(pendingRows1.length >= 1, 'Persisted pending schedule row in irrigation_schedules');
      assert(Boolean(pendingRows1[0]?.configuration_required), 'Pending row marks configuration_required = true');
      assert(pendingRows1[0]?.duration_minutes === null && pendingRows1[0]?.scheduled_time === null, 'Duration & time remain pending until flow rate configured');

      // Test saving measured flow rate (500 L/min)
      const saveFlowReq = new NextRequest(`http://localhost:3000/api/fields/${testFieldId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowRateLitersPerMinute: 500 }),
      });
      const saveFlowRes = await patchField(saveFlowReq, { params: { id: testFieldId } });
      assert(saveFlowRes.status === 200, 'Saved valid measured flow rate (500 L/min)');

      // Recalculate pending schedule now that flow rate is configured
      const recalcReq = new NextRequest('http://localhost:3000/api/irrigation/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldId: testFieldId,
          predictionId,
          horizonHours: 48,
          onDemand: true,
        }),
      });
      const recalcRes = await optimizeSchedule(recalcReq);
      const recalcJson = await recalcRes.json();
      assert(recalcRes.status === 200 && recalcJson.success, 'Recalculated schedule after configuring flow rate', recalcJson.error);
      assert(
        recalcJson.updatedCount === pendingRows1.length && recalcJson.insertedCount === 0,
        `Updated all ${pendingRows1.length} existing Pending schedule row(s) in-place (updated=${recalcJson.updatedCount}, inserted=${recalcJson.insertedCount})`
      );

      // Repeat click duplicate prevention check
      const repeatReq = new NextRequest('http://localhost:3000/api/irrigation/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldId: testFieldId,
          predictionId,
          horizonHours: 48,
          onDemand: true,
        }),
      });
      const repeatRes = await optimizeSchedule(repeatReq);
      const repeatJson = await repeatRes.json();
      assert(repeatRes.status === 200 && repeatJson.insertedCount === 0, 'Repeated Schedule Irrigation click inserts 0 duplicates');

      const finalRows = await db.all<any>(
        `SELECT id, status, configuration_required, duration_minutes, scheduled_time, flow_rate_snapshot_lpm
         FROM irrigation_schedules WHERE field_id = ? AND status = 'RECOMMENDED'`,
        [testFieldId]
      );
      assert(
        finalRows.length === pendingRows1.length,
        `Zero duplicate Pending schedules created (before=${pendingRows1.length}, after=${finalRows.length})`
      );
      assert(
        finalRows.every((row) => !row.configuration_required),
        'All Pending schedules cleared configuration_required flag'
      );
      assert(
        finalRows.every((row) => Number(row.duration_minutes) > 0 && Boolean(row.scheduled_time)),
        'Duration and time slots finalized cleanly for every Pending schedule'
      );
      assert(
        finalRows.every((row) => Number(row.flow_rate_snapshot_lpm) === 500),
        'Snapshots record actual 500 L/min measured flow'
      );
    }
  } finally {
    // Cleanup temporary E2E records cleanly
    await db.run('DELETE FROM irrigation_schedules WHERE field_id = ?', [testFieldId]).catch(() => {});
    await db.run('DELETE FROM irrigation_predictions WHERE field_id = ?', [testFieldId]).catch(() => {});
    await db.run('DELETE FROM weather_cache WHERE field_id = ?', [testFieldId]).catch(() => {});
    await db.run('DELETE FROM ingestion_log WHERE field_id = ?', [testFieldId]).catch(() => {});
    await db.run('DELETE FROM current_reading WHERE field_id = ?', [testFieldId]).catch(() => {});
    await db.run('DELETE FROM sensors WHERE id = ?', [testSensorId]).catch(() => {});
    await db.run('DELETE FROM fields WHERE id = ?', [testFieldId]).catch(() => {});
  }

  console.log('\n[4/4] Verification Summary');
  console.log(`  PASSED: ${passed}, FAILED: ${failed}`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
