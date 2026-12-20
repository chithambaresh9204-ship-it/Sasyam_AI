import { readFileSync } from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

// Load .env before importing db modules
try {
  const envPath = path.resolve(process.cwd(), '.env');
  const lines = readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (match && !process.env[match[1]]) {
      process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
} catch {}

let passed = 0;
let failed = 0;

function assert(condition: boolean, label: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${label}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${label}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function waitForIngestionQueue(queue: { getStats: () => { isProcessing: boolean; queueLength: number } }) {
  for (let i = 0; i < 60; i++) {
    const stats = queue.getStats();
    if (!stats.isProcessing && stats.queueLength === 0) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function runTests() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { ingestionQueue } = await import('../lib/pipeline/queue');
  const { validateTelemetryPayload } = await import('../lib/pipeline/validator');
  const { GET: getBundle } = await import('../app/api/fields/[id]/dashboard-bundle/route');
  const { GET: getFieldDetail } = await import('../app/api/fields/[id]/route');
  const { GET: getSensorsHealth } = await import('../app/api/sensors/health/route');
  const { POST: ingestTelemetry } = await import('../app/api/ingest/telemetry/route');
  const { POST: predictIrrigation } = await import('../app/api/ml/predict/route');
  const { GET: getTelemetrySeries } = await import('../app/api/telemetry/[fieldId]/route');

  await initDatabase();

  console.log('\n================================================================');
  console.log('  SASYAM AI — TELEMETRY, DASHBOARD & FIELD SYNC VERIFICATION');
  console.log(`  DB Engine: ${db.getDbEngine()}`);
  console.log('================================================================\n');

  // [1/4] Test A: Field Selection Synchronization & Isolation
  console.log('[1/4] Verifying Unified Field Selection & Field Isolation...');
  const pageSrc = readFileSync(path.resolve(process.cwd(), 'app', 'page.tsx'), 'utf8');
  assert(!pageSrc.includes('const [mlFieldId'), 'Duplicate mlFieldId state removed from app/page.tsx');
  assert(pageSrc.includes('handleSelectField'), 'Unified handleSelectField synchronizes all modules');

  const plotBetaRes = await getBundle(new NextRequest('http://localhost:3000/api/fields/field_1796041961842_5k75/dashboard-bundle'), {
    params: { id: 'field_1796041961842_5k75' },
  });
  const plotBetaJson = await plotBetaRes.json();
  const plotWheatRes = await getBundle(new NextRequest('http://localhost:3000/api/fields/field_1796043368699_gehp/dashboard-bundle'), {
    params: { id: 'field_1796043368699_gehp' },
  });
  const plotWheatJson = await plotWheatRes.json();

  assert(
    plotBetaJson.success && plotBetaJson.data?.field?.id === 'field_1796041961842_5k75' && plotBetaJson.data?.field?.sensor_id === 'RJD-KJ-321',
    'Plot Beta SugarCane resolves strictly to its own field ID & RJD-KJ-321 sensor'
  );
  assert(
    plotWheatJson.success && plotWheatJson.data?.field?.id === 'field_1796043368699_gehp' && plotWheatJson.data?.field?.sensor_id === 'SNS-AD-876',
    'Plot Wheat resolves strictly to its own field ID & SNS-AD-876 sensor'
  );
  assert(
    plotBetaJson.data?.currentReading !== null &&
    plotBetaJson.data?.telemetryHealth?.syncStatus === 'SIMULATED_ACTIVE' &&
    plotBetaJson.data?.telemetryHealth?.isSimulated === true,
    'Plot Beta SugarCane serves validated SIMULATED telemetry from software simulator',
    `syncStatus=${plotBetaJson.data?.telemetryHealth?.syncStatus}`
  );

  // [2/4] Test B: Sensor Registry Health & Honest Status Check (No PG boolean crash)
  console.log('\n[2/4] Verifying Sensor Health Sweep & RJD-KJ-321 Simulation Status...');
  const healthRes = await getSensorsHealth(new NextRequest('http://localhost:3000/api/sensors/health'));
  const healthJson = await healthRes.json();
  assert(healthRes.status === 200 && healthJson.success, 'GET /api/sensors/health completes without PostgreSQL boolean errors', healthJson.error);
  const rjdSensor = (healthJson.sensors || []).find((s: any) => s.sensorId === 'RJD-KJ-321');
  assert(rjdSensor && rjdSensor.status === 'SIMULATED_ACTIVE', 'RJD-KJ-321 reports SIMULATED_ACTIVE instead of claiming physical hardware ONLINE');

  const betaPredRes = await predictIrrigation(
    new NextRequest('http://localhost:3000/api/ml/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fieldId: 'field_1796041961842_5k75' }),
    })
  );
  const betaPredJson = await betaPredRes.json();
  assert(
    betaPredRes.status === 200 &&
    betaPredJson.success &&
    betaPredJson.advisoryMetadata?.sensorSource === 'SIMULATED' &&
    betaPredJson.advisoryMetadata?.isSimulated === true,
    'ML Advisor accepts fresh SIMULATED telemetry for RJD-KJ-321 cleanly',
    betaPredJson.error
  );

  // [3/4] Test C/D/E: Full Live Ingestion -> Validation -> PostgreSQL -> Dashboard -> ML Advisor
  console.log('\n[3/4] Verifying Full Live Telemetry Pipeline (REST -> Validator -> PG -> Bundle -> FastAPI)...');
  const suffix = Date.now();
  const testFieldId = `field_tel_e2e_${suffix}`;
  const testSensorId = `SNS-TEL-${suffix}`;
  const otherFieldId = `field_tel_other_${suffix}`;
  const otherSensorId = `SNS-OTH-${suffix}`;
  const deviceSecret = `sec_${suffix}`;
  const farmerRow = await db.get<{ id: string }>('SELECT id FROM farmers WHERE username = ?', ['farmer_sethu']);
  const farmerId = farmerRow?.id || 'farmer_01';

  try {
    await db.run(
      `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, created_at, updated_at)
       VALUES (?, 'Telemetry E2E Plot', ?, 16.8524, 74.5815, 'Sugarcane', 'Mid-season', 'Black Soil', 5.0, ?, 38.0, 22.0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [testFieldId, farmerId, testSensorId]
    );
    await db.run(
      `INSERT INTO sensors (id, field_id, model, battery_pct, last_seen, status, device_token, reporting_interval_min, created_at)
       VALUES (?, ?, 'Sasyam-Node-v2', NULL, NULL, 'OFFLINE', ?, 15, CURRENT_TIMESTAMP)`,
      [testSensorId, testFieldId, deviceSecret]
    );
    await db.run(
      `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, created_at, updated_at)
       VALUES (?, 'Telemetry Other Plot', ?, 16.8524, 74.5815, 'Wheat', 'Mid-season', 'Black Soil', 5.0, ?, 38.0, 22.0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [otherFieldId, farmerId, otherSensorId]
    );
    await db.run(
      `INSERT INTO sensors (id, field_id, model, battery_pct, last_seen, status, created_at)
       VALUES (?, ?, 'Sasyam-Node-v2', 100, NULL, 'OFFLINE', CURRENT_TIMESTAMP)`,
      [otherSensorId, otherFieldId]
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
       VALUES (?, ?, ?, ?, 'open_meteo', 0, 'PROVIDER_API', ?)`,
      [
        testFieldId,
        new Date(Date.now() - 60000).toISOString(),
        JSON.stringify({ tempC: 27, humidityPct: 50, windSpeedKmh: 8 }),
        JSON.stringify(forecastDays),
        new Date(Date.now() + 30 * 60000).toISOString(),
      ]
    );

    // 3a. Auth & mismatch & timestamp rejection checks
    const badAuthRes = await validateTelemetryPayload({
      sensorId: testSensorId,
      fieldId: testFieldId,
      timestamp: new Date().toISOString(),
      soilMoisturePct: 26.5,
      soilTempC: 25.1,
      batteryPct: 88,
      deviceToken: 'wrong-token',
    });
    assert(!badAuthRes.isValid && badAuthRes.reasonCode === 'AUTH_FAILED', 'Rejects telemetry when device token fails authentication');

    const mismatchRes = await validateTelemetryPayload({
      sensorId: otherSensorId,
      fieldId: testFieldId,
      timestamp: new Date().toISOString(),
      soilMoisturePct: 26.5,
      soilTempC: 25.1,
      batteryPct: 88,
    });
    assert(!mismatchRes.isValid && mismatchRes.reasonCode === 'FIELD_MISMATCH', 'Rejects sensor telemetry belonging to another field');

    const badTsRes = await validateTelemetryPayload({
      sensorId: testSensorId,
      fieldId: testFieldId,
      timestamp: 'not-a-timestamp',
      soilMoisturePct: 26.5,
      soilTempC: 25.1,
      batteryPct: 88,
      deviceToken: deviceSecret,
    });
    assert(!badTsRes.isValid && badTsRes.reasonCode === 'INVALID_TIMESTAMP', 'Rejects malformed timestamp with INVALID_TIMESTAMP');

    // 3b. Valid IST (+05:30) packet ingested via /api/ingest/telemetry
    const nowUtc = new Date(Date.now() - 30000);
    const istDate = new Date(nowUtc.getTime() + 5.5 * 3600 * 1000);
    const istIso = istDate.toISOString().replace('Z', '+05:30');
    const ingestRes = await ingestTelemetry(
      new NextRequest('http://localhost:3000/api/ingest/telemetry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-device-token': deviceSecret,
        },
        body: JSON.stringify({
          sensorId: testSensorId,
          fieldId: testFieldId,
          timestamp: istIso,
          soilMoisturePct: 26.4,
          soilTempC: 25.2,
          batteryPct: 89,
          pumpState: 'OFF',
        }),
      })
    );
    assert(ingestRes.status === 202, 'POST /api/ingest/telemetry accepted valid IST (+05:30) packet (202)');
    await waitForIngestionQueue(ingestionQueue);

    const logCheck = await db.get<any>(
      'SELECT status, raw_payload FROM ingestion_log WHERE sensor_id = ? AND field_id = ? ORDER BY id DESC LIMIT 1',
      [testSensorId, testFieldId]
    );
    assert(logCheck?.status === 'ACCEPTED', 'Valid telemetry committed as ACCEPTED in PostgreSQL ingestion_log');
    assert(!String(logCheck?.raw_payload || '').includes(deviceSecret), 'Device token redacted from persisted raw_payload');

    // Verify dashboard-bundle and fields/[id] return real live metrics
    const liveBundleRes = await getBundle(
      new NextRequest(`http://localhost:3000/api/fields/${testFieldId}/dashboard-bundle`),
      { params: { id: testFieldId } }
    );
    const liveBundleJson = await liveBundleRes.json();
    assert(
      liveBundleJson.data?.currentReading?.soil_moisture_pct === 26.4 &&
      liveBundleJson.data?.currentReading?.soil_temp_c === 25.2 &&
      liveBundleJson.data?.currentReading?.battery_pct === 89 &&
      liveBundleJson.data?.telemetryHealth?.syncStatus === 'CONNECTED',
      'Dashboard bundle maps Moisture (26.4%), Temp (25.2°C), Battery (89%), and Connected status cleanly'
    );

    // Verify field detail route also maps weather & telemetry cleanly
    const detailRes = await getFieldDetail(
      new NextRequest(`http://localhost:3000/api/fields/${testFieldId}`),
      { params: { id: testFieldId } }
    );
    const detailJson = await detailRes.json();
    assert(
      detailJson.data?.currentReading?.soil_moisture_pct === 26.4 &&
      detailJson.data?.telemetryHealth?.syncStatus === 'CONNECTED' &&
      detailJson.data?.weather?.source === 'open_meteo',
      'GET /api/fields/[id] exposes unified currentReading, telemetryHealth, and verified weather'
    );

    // Verify telemetry series route with interpolation on PostgreSQL
    const seriesRes = await getTelemetrySeries(
      new NextRequest(`http://localhost:3000/api/telemetry/${testFieldId}?hours=24&interpolate=true`),
      { params: { fieldId: testFieldId } }
    );
    const seriesJson = await seriesRes.json();
    assert(
      seriesRes.status === 200 && Array.isArray(seriesJson.data) && seriesJson.data.length === 1 && seriesJson.data[0].soilMoisturePct === 26.4,
      'GET /api/telemetry/[fieldId] maps and returns PostgreSQL telemetry series cleanly'
    );

    // Verify ML Irrigation Advisor consumes fresh verified reading & weather
    const predRes = await predictIrrigation(
      new NextRequest('http://localhost:3000/api/ml/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fieldId: testFieldId }),
      })
    );
    const predJson = await predRes.json();
    assert(
      predRes.status === 200 &&
      predJson.success &&
      predJson.inputMoisturePct === 26.4 &&
      predJson.advisoryMetadata?.sensorSource === 'LIVE_INGEST' &&
      predJson.advisoryMetadata?.weatherStatus === 'verified',
      'ML Irrigation Advisor consumes verified live reading (26.4%) + verified weather',
      predJson.error
    );

    // 3c. Voltage-only telemetry (no batteryPct -> must NOT fabricate %)
    const voltRes = await ingestTelemetry(
      new NextRequest('http://localhost:3000/api/ingest/telemetry', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-device-token': deviceSecret,
        },
        body: JSON.stringify({
          sensorId: testSensorId,
          fieldId: testFieldId,
          timestamp: new Date().toISOString(),
          soilMoisturePct: 27.1,
          soilTempC: 25.0,
          batteryVoltage: 3.88,
          pumpState: 'OFF',
        }),
      })
    );
    assert(voltRes.status === 202, 'Accepts batteryVoltage telemetry without requiring fabricated batteryPct');
    await waitForIngestionQueue(ingestionQueue);

    const voltBundleRes = await getBundle(
      new NextRequest(`http://localhost:3000/api/fields/${testFieldId}/dashboard-bundle`),
      { params: { id: testFieldId } }
    );
    const voltBundleJson = await voltBundleRes.json();
    assert(
      voltBundleJson.data?.currentReading?.battery_pct === null &&
      voltBundleJson.data?.currentReading?.battery_voltage === 3.88,
      'Preserves battery_voltage (3.88V) with battery_pct=null instead of inventing battery %'
    );

    // 3d. Stale telemetry (> 15 min old) verification
    const staleTs = new Date(Date.now() - 25 * 60000).toISOString();
    await db.run(
      'UPDATE current_reading SET timestamp = ?, age_minutes = 25, is_stale = ?, status = ? WHERE sensor_id = ?',
      [staleTs, db.toBool(true), 'STALE', testSensorId]
    );
    await db.run(
      'UPDATE ingestion_log SET timestamp = ? WHERE sensor_id = ? AND field_id = ?',
      [staleTs, testSensorId, testFieldId]
    );
    const staleBundleRes = await getBundle(
      new NextRequest(`http://localhost:3000/api/fields/${testFieldId}/dashboard-bundle`),
      { params: { id: testFieldId } }
    );
    const staleBundleJson = await staleBundleRes.json();
    assert(
      staleBundleJson.data?.currentReading === null &&
      staleBundleJson.data?.telemetryHealth?.syncStatus === 'STALE',
      'Stale LIVE_INGEST reading returns currentReading=null and syncStatus=STALE'
    );
    const stalePredRes = await predictIrrigation(
      new NextRequest('http://localhost:3000/api/ml/predict', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fieldId: testFieldId }),
      })
    );
    const stalePredJson = await stalePredRes.json();
    assert(
      stalePredRes.status === 503 && String(stalePredJson.error || '').toLowerCase().includes('stale'),
      'ML Advisor rejects stale reading with specific stale-age diagnostic message',
      stalePredJson.error
    );
  } finally {
    await db.run('DELETE FROM irrigation_predictions WHERE field_id IN (?, ?)', [testFieldId, otherFieldId]).catch(() => {});
    await db.run('DELETE FROM telemetry_history WHERE field_id IN (?, ?)', [testFieldId, otherFieldId]).catch(() => {});
    await db.run('DELETE FROM ingestion_log WHERE field_id IN (?, ?)', [testFieldId, otherFieldId]).catch(() => {});
    await db.run('DELETE FROM current_reading WHERE field_id IN (?, ?)', [testFieldId, otherFieldId]).catch(() => {});
    await db.run('DELETE FROM weather_cache WHERE field_id IN (?, ?)', [testFieldId, otherFieldId]).catch(() => {});
    await db.run('DELETE FROM sensors WHERE id IN (?, ?)', [testSensorId, otherSensorId]).catch(() => {});
    await db.run('DELETE FROM fields WHERE id IN (?, ?)', [testFieldId, otherFieldId]).catch(() => {});
  }

  console.log('\n[4/4] Verification Summary');
  console.log(`  PASSED: ${passed}, FAILED: ${failed}`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
