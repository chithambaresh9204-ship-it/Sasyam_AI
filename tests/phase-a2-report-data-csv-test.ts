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

function makeRequest(url: string, options: { token?: string } = {}) {
  const { NextRequest } = require('next/server');
  const headers = new Headers();
  if (options.token) {
    headers.set('cookie', `sasyam_session=${options.token}`);
  }
  return new NextRequest(url, { method: 'GET', headers });
}

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { escapeCsvCell } = await import('../lib/reports/csv-generator');
  const exportRoute = await import('../app/api/reports/export/route');

  await initDatabase();

  const nowMs = Date.now();
  const isoAgo = (days: number, hours = 0) =>
    new Date(nowMs - days * 86400_000 - hours * 3600_000).toISOString();
  const futureExpiry = new Date(nowMs + 3600_000).toISOString();

  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES ('frm_a2_1', 'a2_owner', '+919822220001', 'a2_1@example.com', 'h', 'A2 Owner')`
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES ('frm_a2_2', 'a2_other', '+919822220002', 'a2_2@example.com', 'h', 'A2 Other')`
  );
  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_a2_1', 'frm_a2_1', ?)`, [futureExpiry]);
  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_a2_2', 'frm_a2_2', ?)`, [futureExpiry]);

  // Field 1: Rich data across 3 days ago, 20 days ago, 55 days ago + special CSV chars in name!
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_a2_rich', 'Plot "Alpha", North', 'frm_a2_1', 11.1, 77.1, 'Sugarcane', 'Grand Growth', 'Clay Loam', 4.0, 'SNS-A2-1', 35, 18)`
  );
  await db.run(
    `INSERT INTO sensors (id, field_id, model, status, data_source, last_seen)
     VALUES ('SNS-A2-1', 'fld_a2_rich', 'ESP32', 'ONLINE', 'HARDWARE', ?)`,
    [isoAgo(1)]
  );

  // Field 2: Completely empty period (no telemetry, no schedules, no executions)
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_a2_empty', 'Empty Plot', 'frm_a2_1', 11.2, 77.2, 'Cotton', 'Vegetative', 'Loamy', 2.0, 'SNS-A2-2', 30, 15)`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_a2_simonly', 'Simulated Plot', 'frm_a2_1', 11.3, 77.3, 'Paddy', 'Vegetative', 'Clay Loam', 2.5, 'SNS-A2-3', 35, 18)`
  );

  // Schedules:
  // - 2 days ago: SKIPPED_RAIN 12000 L
  // - 20 days ago: SKIPPED_RAIN 15000 L
  // - 55 days ago: COMPLETED 20000 L
  // - 2 days ago DEMO_SCHEDULE (must be excluded!)
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin, created_at)
     VALUES ('sch_a2_2d', 'frm_a2_1', 'fld_a2_rich', 'AI_OPTIMIZER', 'SKIPPED_RAIN', ?, 30, 10, 12000, 'REAL_RECOMMENDATION', ?)`,
    [isoAgo(2), isoAgo(2)]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin, created_at)
     VALUES ('sch_a2_20d', 'frm_a2_1', 'fld_a2_rich', 'AI_OPTIMIZER', 'SKIPPED_RAIN', ?, 40, 12, 15000, 'REAL_RECOMMENDATION', ?)`,
    [isoAgo(20), isoAgo(20)]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin, created_at)
     VALUES ('sch_a2_55d', 'frm_a2_1', 'fld_a2_rich', 'MANUAL', 'COMPLETED', ?, 45, 14, 20000, 'REAL_RECOMMENDATION', ?)`,
    [isoAgo(55), isoAgo(55)]
  );
  await db.run(
    `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, data_origin, created_at)
     VALUES ('sch_a2_demo', 'frm_a2_1', 'fld_a2_rich', 'DEMO', 'SKIPPED_RAIN', ?, 30, 10, 999999, 'DEMO_SCHEDULE', ?)`,
    [isoAgo(2), isoAgo(2)]
  );

  // Execution 3 days ago: planned 10000 L, actual 8000 L -> 8000 L delivered, 2000 L saved
  await db.run(
    `INSERT INTO irrigation_executions (id, field_id, farmer_id, schedule_id, planned_start_time, planned_duration_minutes, planned_volume_liters, actual_start_time, actual_end_time, actual_duration_minutes, actual_volume_liters, execution_status, data_origin, created_at)
     VALUES ('exe_a2_3d', 'fld_a2_rich', 'frm_a2_1', 'sch_a2_2d', ?, 30, 10000, ?, ?, 24, 8000, 'COMPLETED', 'FARMER_REPORTED', ?)`,
    [isoAgo(3), isoAgo(3), isoAgo(3), isoAgo(3)]
  );

  // Telemetry:
  // - 2 LIVE_INGEST readings within last 7d: 24% (in [18, 35]) and 14% (below 18) -> 50% retention!
  // - 1 SIMULATED reading within last 7d: 25% -> MUST be excluded from LIVE_INGEST!
  // - 1 LIVE_INGEST reading 20d ago: 26% (in [18, 35]) -> only in month/season!
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
     VALUES ('SNS-A2-1', 'fld_a2_rich', ?, 24.0, 28.0, 0, 'LIVE_INGEST')`,
    [isoAgo(1)]
  );
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
     VALUES ('SNS-A2-1', 'fld_a2_rich', ?, 14.0, 30.0, 0, 'LIVE_INGEST')`,
    [isoAgo(2)]
  );
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
     VALUES ('SNS-A2-1', 'fld_a2_rich', ?, 25.0, 27.0, 0, 'SIMULATED')`,
    [isoAgo(1)]
  );
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
     VALUES ('SNS-A2-1', 'fld_a2_rich', ?, 26.0, 26.0, 0, 'LIVE_INGEST')`,
    [isoAgo(20)]
  );
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
     VALUES ('SNS-A2-1', 'fld_a2_rich', ?, 19.0, 29.0, 1, 'LIVE_INGEST')`,
    [isoAgo(20)]
  );
  await db.run(
    `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
     VALUES ('SNS-A2-3', 'fld_a2_simonly', ?, 25.0, 27.0, 0, 'SIMULATED')`,
    [isoAgo(1)]
  );

  // Ingestion log: 2 ACCEPTED in last 7d, 1 FLAGGED 20d ago
  await db.run(
    `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, raw_payload)
     VALUES (?, 'rest', 'SNS-A2-1', 'fld_a2_rich', 'ACCEPTED', 'OK', '{}')`,
    [isoAgo(1)]
  );
  await db.run(
    `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, raw_payload)
     VALUES (?, 'rest', 'SNS-A2-1', 'fld_a2_rich', 'ACCEPTED', 'OK', '{}')`,
    [isoAgo(2)]
  );
  await db.run(
    `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, raw_payload)
     VALUES (?, 'rest', 'SNS-A2-1', 'fld_a2_rich', 'FLAGGED', 'SPIKE', '{}')`,
    [isoAgo(20)]
  );

  // Alert 2 days ago
  await db.run(
    `INSERT INTO alerts (id, field_id, owner_id, sensor_id, alert_type, severity, status, deduplication_key, title, message, first_occurred_at, last_occurred_at, created_at)
     VALUES ('alt_a2_1', 'fld_a2_rich', 'frm_a2_1', 'SNS-A2-1', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'k_a2_1', 'Dry', 'Low moisture', ?, ?, ?)`,
    [isoAgo(2), isoAgo(2), isoAgo(2)]
  );

  console.log('\n[1/5] Real DB metrics, simulated telemetry exclusion & unavailable fields...');
  {
    const weekRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=week&format=json', {
        token: 'tok_a2_1',
      })
    );
    const weekJson = await weekRes.json();
    const d = weekJson.data;

    check(weekRes.status === 200 && weekJson.success === true, '1. Populated week report returns 200');
    check(
      d.estimatedRainSkipAvoidedLiters === 12000 && d.metricProvenance?.estimatedRainSkipAvoidedLiters?.dataType === 'ESTIMATED',
      '1a. Estimated rain-skip avoided = 12000 L (ESTIMATED, excludes skipped execution delta & demo 999999)',
      `got=${d.estimatedRainSkipAvoidedLiters}`
    );
    check(
      d.plannedVsActualVarianceLiters === -2000 && d.totalWaterSavedLiters === null,
      '1a2. Planned-vs-actual variance = -2000 L (actual - planned) and deprecated totalWaterSavedLiters is null',
      `variance=${d.plannedVsActualVarianceLiters}, legacy=${d.totalWaterSavedLiters}`
    );
    check(d.actualDeliveredLiters === 8000, '1b. Delivered water = 8000 L', `got=${d.actualDeliveredLiters}`);
    check(d.electricitySavedKwh === null && d.fleetUptimePct === null, '2. Unsupported electricity & uptime metrics are null (Unavailable)');
    check(d.retentionIndexPct === 50, '3a. Retention index = 50% (1 of 2 LIVE_INGEST readings in [18,35]; SIMULATED excluded)', `got=${d.retentionIndexPct}`);
    check(
      d.telemetrySummary.liveReadingsCount === 2 && d.telemetrySummary.excludedSimulatedOrUnverifiedCount === 1,
      '3b. Telemetry summary counts 2 LIVE_INGEST and 1 excluded SIMULATED'
    );
    check(
      d.excludedTelemetryDetails.length === 1 &&
        d.excludedTelemetryDetails[0].dataOrigin === 'SIMULATED' &&
        d.excludedTelemetryDetails[0].soilMoisturePct === 25 &&
        d.excludedTelemetryDetails[0].soilTempC === 27 &&
          d.excludedTelemetryDetails[0].exclusionReason === 'Origin: SIMULATED' &&
          d.telemetrySummary.estimatedAvgMoisturePct === 25 &&
          d.telemetrySummary.estimatedAvgTempC === 27 &&
          d.telemetrySummary.estimatedRetentionIndexPct === 100,
      '3c. Excluded simulated reading details are available without changing verified telemetry metrics'
    );
    check(
      d.auditBreakdown.acceptedCount === 2 && d.auditBreakdown.flaggedCount === 0 && d.auditBreakdown.rejectedCount === 0,
      '4a. Week audit counts exclude 20d-old FLAGGED record'
    );
    check(d.alertsSummary.totalCount === 1 && d.alertsSummary.criticalCount === 1, '1c. Alerts summary reflects real DB alert');
    const detailSection = (title: string) => d.recordDetails.find((section: any) => section.title === title);
    check(
      d.fieldProfile.sensorId === 'SNS-A2-1' &&
        d.fieldProfile.latitude === 11.1 &&
        d.fieldProfile.fieldCapacityPct === 35 &&
        d.fieldProfile.wiltingPointPct === 18,
      '1d. Field profile includes configured sensor, coordinates, and moisture thresholds'
    );
    check(
      detailSection('Verified Live Telemetry')?.totalCount === 2 &&
        detailSection('Verified Live Telemetry')?.records[0].details.includes('Moisture (%)'),
      '1e. Report exposes period-filtered verified telemetry records with measurement details'
    );
    check(
      detailSection('Irrigation Schedules')?.totalCount === 1 &&
        detailSection('Irrigation Schedules')?.records[0].details.includes('Planned volume (L): 12000') &&
        detailSection('Excluded Demo / Simulated Schedules')?.totalCount === 1,
      '1f. Real schedules include full record details while demo schedules remain separately labeled'
    );
    check(
      detailSection('Alerts')?.records[0].details.includes('Low moisture') &&
        detailSection('Ingestion Audit Records')?.records[0].details.includes('Reason code: OK'),
      '1g. Alert messages and ingestion reason codes are included in record details'
    );
  }

  console.log('\n[2/5] Date-range boundary filtering (week vs month vs season)...');
  {
    const monthRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=month&format=json', {
        token: 'tok_a2_1',
      })
    );
    const monthData = (await monthRes.json()).data;

    const seasonRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=season&format=json', {
        token: 'tok_a2_1',
      })
    );
    const seasonData = (await seasonRes.json()).data;

    check(
      monthData.estimatedRainSkipAvoidedLiters === 27000 && monthData.auditBreakdown.flaggedCount === 1,
      '4b. Month includes 20d rain-skip (+15000=27000) and 20d FLAGGED packet',
      `got=${monthData.estimatedRainSkipAvoidedLiters}`
    );
    check(
      monthData.schedulesSummary.completedCount === 0 && seasonData.schedulesSummary.completedCount === 1,
      '4c. 55d COMPLETED schedule excluded from month and included in season'
    );
    check(
      monthData.excludedTelemetryDetails.length === 2 &&
        monthData.excludedTelemetryDetails.some((reading: any) => reading.exclusionReason === 'Flagged anomaly'),
      '4d. Flagged live telemetry is listed separately with its exclusion reason'
    );
  }

  console.log('\n[2b/5] Simulated-only estimate handling...');
  {
    const simRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_simonly&dateRange=week&format=json', {
        token: 'tok_a2_1',
      })
    );
    const simulatedData = (await simRes.json()).data;
    check(
      simRes.status === 200 &&
        simulatedData.retentionIndexPct === null &&
        simulatedData.telemetrySummary.estimatedRetentionIndexPct === 100 &&
        simulatedData.telemetrySummary.estimatedAvgMoisturePct === 25,
      '4e. Simulated-only data produces a labeled estimate while verified retention remains unavailable'
    );
  }

  console.log('\n[3/5] Empty reporting period handling...');
  {
    const emptyRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_empty&dateRange=week&format=json', {
        token: 'tok_a2_1',
      })
    );
    const ed = (await emptyRes.json()).data;
    check(
      emptyRes.status === 200 &&
        ed.totalWaterSavedLiters === null &&
        ed.actualDeliveredLiters === null &&
        ed.electricitySavedKwh === null &&
        ed.fleetUptimePct === null &&
        ed.retentionIndexPct === null &&
        ed.weeklyComparison.length === 0 &&
        ed.moistureTrend.length === 0 &&
        ed.auditBreakdown.acceptedCount === 0,
      '5. Empty period returns null (Unavailable) metrics and 0 counts without fabricated defaults'
    );
  }

  console.log('\n[4/5] CSV formatting, escaping & cross-farmer isolation...');
  {
    check(
      escapeCsvCell('a,b') === '"a,b"' &&
        escapeCsvCell('a"b') === '"a""b"' &&
        escapeCsvCell('a\nb') === '"a\nb"',
      '6a. RFC 4180 CSV escaping handles commas, quotes, and newlines'
    );

    const csvRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=week&format=csv', {
        token: 'tok_a2_1',
      })
    );
    const csvText = await csvRes.text();
    check(
      csvRes.status === 200 &&
        Boolean(csvRes.headers.get('content-type')?.includes('text/csv')) &&
        Boolean(csvRes.headers.get('content-disposition')?.includes('.csv')),
      '6b. CSV export sets text/csv and .csv attachment headers'
    );
    check(
      csvText.includes('EXCLUDED_TELEMETRY') &&
        csvText.includes('Sensor=SNS-A2-1') &&
        csvText.includes('soilTempC=27'),
      '6b2. CSV includes separately labeled excluded telemetry details'
    );
    const simCsvRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_simonly&dateRange=week&format=csv', {
        token: 'tok_a2_1',
      })
    );
    const simCsvText = await simCsvRes.text();
    check(
      simCsvRes.status === 200 &&
        simCsvText.includes('METRIC,AWC Retention Index,100,%,ESTIMATED') &&
        simCsvText.includes('Average Soil Moisture (Simulated/Unverified),25,%,ESTIMATED'),
      '6b3. CSV includes estimated values with simulated/unverified provenance'
    );
    check(
      csvText.includes('"Plot ""Alpha"", North"') &&
        csvText.includes('Estimated Rain-Skip Avoided Volume,12000,Liters,ESTIMATED') &&
        csvText.includes('Planned vs Actual Execution Variance,-2000,Liters,CALCULATED') &&
        csvText.includes('Electricity Saved,Unavailable,kWh,UNAVAILABLE'),
      '6c. CSV escapes field name, reports real metrics (including negative variance), and marks unsupported metrics Unavailable'
    );
    check(
      csvText.includes('FIELD_PROFILE,Sensor ID,SNS-A2-1') &&
        csvText.includes('RECORD_DETAIL_SECTION,Verified Live Telemetry') &&
        csvText.includes('RECORD_DETAIL_SECTION,Excluded Demo / Simulated Schedules'),
      '6d. CSV includes configured field profile and separate record-level sections'
    );

    const unauthCsv = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=week&format=csv')
    );
    const crossCsv = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=week&format=csv', {
        token: 'tok_a2_2',
      })
    );
    check(unauthCsv.status === 401 && crossCsv.status === 403, '7. CSV rejects unauthenticated (401) and cross-farmer (403)');
  }

  console.log('\n[5/5] PDF & Word regression on populated and empty reports...');
  {
    const pdfEmpty = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_empty&dateRange=week&format=pdf', {
        token: 'tok_a2_1',
      })
    );
    const pdfText = Buffer.from(await pdfEmpty.arrayBuffer()).toString('ascii');
    check(
      pdfEmpty.status === 200 &&
        pdfText.startsWith('%PDF-') &&
        pdfText.includes('/Count 2') &&
        pdfText.includes('SIMULATED - ILLUSTRATIVE ESTIMATE'),
      '8a. PDF matches preview on empty period with labeled SIMULATED estimates and 2-page layout'
    );

    const wordEmpty = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_empty&dateRange=week&format=word', {
        token: 'tok_a2_1',
      })
    );
    const wordText = await wordEmpty.text();
    check(
      wordEmpty.status === 200 &&
        wordText.includes('Unavailable') &&
        !wordText.includes('318,690') &&
        !wordText.includes('1,284'),
      '8b. Word report renders Unavailable cleanly with zero hardcoded 1,284 or 318,690 values'
    );

    const wordRich = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=week&format=word', {
        token: 'tok_a2_1',
      })
    );
    const wordRichText = await wordRich.text();
    check(
      wordRich.status === 200 &&
        wordRichText.includes('Simulated / Unverified Telemetry Details') &&
        wordRichText.includes('Origin: SIMULATED') &&
        wordRichText.includes('Field Capacity / Wilting Point') &&
        wordRichText.includes('Irrigation Schedules (1 shown / 1 total)') &&
        wordRichText.includes('Verified Live Telemetry (2 shown / 2 total)'),
      '8c. Word report contains field profile, excluded telemetry, and record-level sections'
    );

    const simWord = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_simonly&dateRange=week&format=word', {
        token: 'tok_a2_1',
      })
    );
    const simWordText = await simWord.text();
    check(
      simWord.status === 200 &&
        simWordText.includes('AWC Retention Index (Estimate)') &&
        simWordText.includes('ESTIMATED (SIMULATED / UNVERIFIED)') &&
        simWordText.includes('100%'),
      '8d. Word displays an estimated retention value and clearly labels its simulated source'
    );

    const pdfRich = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_rich&dateRange=week&format=pdf', {
        token: 'tok_a2_1',
      })
    );
    const pdfRichText = Buffer.from(await pdfRich.arrayBuffer()).toString('ascii');
    check(
      pdfRich.status === 200 &&
        pdfRichText.includes('/Count 2') &&
        pdfRichText.includes('SNS-A2-1') &&
        !pdfRichText.includes('EXCLUDED TELEMETRY DETAILS') &&
        !pdfRichText.includes('DETAILED RECORDS -'),
      '8e. PDF is a 2-page summary with field profile and audit counts, excluding row-level dumps'
    );

    const simPdf = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2_simonly&dateRange=week&format=pdf', {
        token: 'tok_a2_1',
      })
    );
    const simPdfText = Buffer.from(await simPdf.arrayBuffer()).toString('ascii');
    check(
      simPdf.status === 200 &&
        simPdfText.includes('AWC RETENTION \\(EST\\)') &&
        simPdfText.includes('ESTIMATED - SIMULATED / UNVERIFIED') &&
        simPdfText.includes('100%'),
      '8f. PDF shows the estimated retention KPI and simulated provenance'
    );
  }

  console.log('\n[6/6] Phase A2B Audit Regression Suite (provenance, deduplication, thresholds, timestamps, CSV injection)...');
  {
    const now = Date.now();
    const isoDaysAgo = (d: number) => new Date(now - d * 24 * 60 * 60 * 1000).toISOString();

    // Seed field with invalid thresholds (wilting >= field_capacity) and malicious formula name
    await db.run(
      `INSERT INTO fields (id, farmer_id, name, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, wilting_point_pct, field_capacity_pct, created_at)
       VALUES ('fld_a2b_edge', 'frm_a2_1', '=CMD("calc")', 11.3, 77.3, 'Paddy', 'Vegetative', 'Clay', 3.0, 'SNS-A2B-1', 40, 30, ?)`,
      [isoDaysAgo(40)]
    );

    // 1 & 2. Rain-skipped schedule + linked skipped execution
    await db.run(
      `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, data_origin, created_at)
       VALUES ('sch_a2b_rain', 'frm_a2_1', 'fld_a2b_edge', 'AI_OPTIMIZER', ?, 40, 10, 5000, 'SKIPPED_RAIN', 'REAL_RECOMMENDATION', ?)`,
      [isoDaysAgo(2), isoDaysAgo(2)]
    );
    await db.run(
      `INSERT INTO irrigation_executions (id, schedule_id, field_id, farmer_id, planned_start_time, planned_duration_minutes, planned_volume_liters, actual_volume_liters, execution_status, data_origin, created_at)
       VALUES ('exe_a2b_rain_skip', 'sch_a2b_rain', 'fld_a2b_edge', 'frm_a2_1', ?, 40, 5000, 0, 'SKIPPED', 'FARMER_REPORTED', ?)`,
      [isoDaysAgo(2), isoDaysAgo(2)]
    );

    // 4. SIMULATED and DEMO_SIMULATED executions must be excluded
    await db.run(
      `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, status, data_origin, created_at)
       VALUES
       ('sch_a2b_sim', 'frm_a2_1', 'fld_a2b_edge', 'MANUAL', ?, 30, 8, 4000, 'COMPLETED', 'DEMO_SCHEDULE', ?),
       ('sch_a2b_demo', 'frm_a2_1', 'fld_a2b_edge', 'MANUAL', ?, 30, 8, 4000, 'COMPLETED', 'DEMO_SCHEDULE', ?),
       ('sch_a2b_old', 'frm_a2_1', 'fld_a2b_edge', 'MANUAL', ?, 30, 6, 3000, 'COMPLETED', 'REAL_RECOMMENDATION', ?)`,
      [isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(20), isoDaysAgo(20)]
    );
    await db.run(
      `INSERT INTO irrigation_executions (id, schedule_id, field_id, farmer_id, planned_start_time, planned_duration_minutes, actual_end_time, planned_volume_liters, actual_volume_liters, execution_status, data_origin, created_at)
       VALUES
       ('exe_a2b_sim', 'sch_a2b_sim', 'fld_a2b_edge', 'frm_a2_1', ?, 30, ?, 4000, 9000, 'COMPLETED', 'SIMULATED', ?),
       ('exe_a2b_demo', 'sch_a2b_demo', 'fld_a2b_edge', 'frm_a2_1', ?, 30, ?, 4000, 9000, 'COMPLETED', 'DEMO_SIMULATED', ?)`,
      [isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(2), isoDaysAgo(2)]
    );

    // 5 & 6. Out-of-period execution (20d ago) with in-period APPROVED outcome (3000 L), plus REJECTED standalone (9999 L excluded)
    await db.run(
      `INSERT INTO irrigation_executions (id, schedule_id, field_id, farmer_id, planned_start_time, planned_duration_minutes, actual_end_time, planned_volume_liters, actual_volume_liters, execution_status, data_origin, created_at)
       VALUES ('exe_a2b_old', 'sch_a2b_old', 'fld_a2b_edge', 'frm_a2_1', ?, 30, ?, 3000, 3000, 'COMPLETED', 'FARMER_REPORTED', ?)`,
      [isoDaysAgo(20), isoDaysAgo(20), isoDaysAgo(20)]
    );
    await db.run(
      `INSERT INTO irrigation_outcomes (id, execution_id, field_id, farmer_id, source, actual_irrigation_at, actual_volume_liters, review_status, data_origin, created_at)
       VALUES
       ('out_a2b_rejected', NULL, 'fld_a2b_edge', 'frm_a2_1', 'MANUAL', ?, 9999, 'REJECTED', 'FARMER_REPORTED', ?),
       ('out_a2b_approved', 'exe_a2b_old', 'fld_a2b_edge', 'frm_a2_1', 'MANUAL', ?, 3000, 'APPROVED', 'FARMER_REPORTED', ?)`,
      [isoDaysAgo(1), isoDaysAgo(1), isoDaysAgo(2), isoDaysAgo(2)]
    );

    // 7. Standalone outcome without parent execution
    await db.run(
      `INSERT INTO irrigation_outcomes (id, execution_id, field_id, farmer_id, source, actual_irrigation_at, actual_volume_liters, review_status, data_origin, created_at)
       VALUES ('out_a2b_standalone', NULL, 'fld_a2b_edge', 'frm_a2_1', 'MANUAL', ?, 1500, 'APPROVED', 'FARMER_REPORTED', ?)`,
      [isoDaysAgo(1), isoDaysAgo(1)]
    );

    // 9, 10, 11. Moisture readings: out-of-range (150, -5), timezone-less ISO (within week), offset timestamp
    const twoDaysAgoNaiveIso = new Date(now - 2 * 24 * 60 * 60 * 1000).toISOString().replace('Z', '');
    // Create an offset timestamp equivalent to 1 day ago in +05:30
    const oneDayAgoMs = now - 24 * 60 * 60 * 1000;
    const istDate = new Date(oneDayAgoMs + 5.5 * 60 * 60 * 1000);
    const istOffsetTs = istDate.toISOString().replace('Z', '+05:30');

    await db.run(
      `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, flagged_anomaly, data_origin)
       VALUES
       ('SNS-A2B-1', 'fld_a2b_edge', ?, 28.0, 24.0, 0, 'LIVE_INGEST'),
       ('SNS-A2B-1', 'fld_a2b_edge', ?, 32.0, 25.0, 0, 'LIVE_INGEST'),
       ('SNS-A2B-1', 'fld_a2b_edge', ?, 150.0, 25.0, 0, 'LIVE_INGEST'),
       ('SNS-A2B-1', 'fld_a2b_edge', ?, -5.0, 25.0, 0, 'LIVE_INGEST')`,
      [twoDaysAgoNaiveIso, istOffsetTs, isoDaysAgo(1), isoDaysAgo(1)]
    );

    const edgeRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2b_edge&dateRange=week&format=json', {
        token: 'tok_a2_1',
      })
    );
    const ed = (await edgeRes.json()).data;

    check(
      ed.estimatedRainSkipAvoidedLiters === 5000 && ed.metricProvenance.estimatedRainSkipAvoidedLiters.dataType === 'ESTIMATED',
      '9a. Rain-skipped schedule + linked skipped execution counted once (5000 L, ESTIMATED)',
      `got=${ed.estimatedRainSkipAvoidedLiters}`
    );
    check(
      ed.plannedVsActualVarianceLiters === -5000,
      '9b. Planned-vs-actual variance calculated separately (-5000 L, simulated excluded)',
      `got=${ed.plannedVsActualVarianceLiters}`
    );
    check(
      ed.actualDeliveredLiters === 4500,
      '9c. Cross-boundary APPROVED outcome (3000) + standalone (1500) = 4500 L; SIMULATED/PENDING excluded',
      `got=${ed.actualDeliveredLiters}`
    );
    check(
      ed.retentionIndexPct === null && ed.telemetrySummary.avgMoisturePct === 30,
      '9d. Invalid thresholds (40>=30) -> retention null; out-of-range (150, -5) excluded; naive ISO & +05:30 parsed as UTC avg=30%',
      `ret=${ed.retentionIndexPct}, avg=${ed.telemetrySummary.avgMoisturePct}`
    );
    const edgeDetailSection = (title: string) => ed.recordDetails.find((section: any) => section.title === title);
    check(
      edgeDetailSection('Excluded Demo / Simulated Executions')?.totalCount === 2 &&
        edgeDetailSection('Excluded / Rejected Outcomes')?.totalCount === 1 &&
        edgeDetailSection('Excluded / Rejected Outcomes')?.records[0].recordId === 'out_a2b_rejected',
      '9e. Detailed ledger keeps simulated executions and rejected outcomes visible but separate'
    );

    const weeklyAvoidedSum = ed.weeklyComparison.reduce(
      (acc: number, row: any) => acc + (row.avoidedLiters ?? 0),
      0
    );
    check(
      weeklyAvoidedSum === ed.estimatedRainSkipAvoidedLiters,
      '9e. Weekly avoidedLiters total reconciles with estimatedRainSkipAvoidedLiters',
      `weekly=${weeklyAvoidedSum}, kpi=${ed.estimatedRainSkipAvoidedLiters}`
    );

    // 12. CSV formula injection protection + negative numeric preservation
    check(
      escapeCsvCell('=CMD()') === "'=CMD()" &&
        escapeCsvCell('+SUM(A1)') === "'+SUM(A1)" &&
        escapeCsvCell('-1+1') === "'-1+1" &&
        escapeCsvCell('@SUM(1,2)') === `"'@SUM(1,2)"` &&
        escapeCsvCell('  =1+1') === "'  =1+1" &&
        escapeCsvCell('\t=1+1') === "'\t=1+1" &&
        escapeCsvCell(-2000) === '-2000',
      '9f. CSV injection protection prefixes formula text cells while preserving negative numbers'
    );

    const edgeCsvRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_a2b_edge&dateRange=week&format=csv', {
        token: 'tok_a2_1',
      })
    );
    const edgeCsv = await edgeCsvRes.text();
    check(
      edgeCsv.includes(`"'=CMD(""calc"")"`) && edgeCsv.includes('Planned vs Actual Execution Variance,-5000,Liters,CALCULATED'),
      '9g. CSV export escapes malicious field name formula while preserving numeric -5000 variance'
    );
  }
}

async function main() {
  if (process.env.SASYAM_PHASE_A2_CHILD === '1') {
    await runCoreChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a2-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A2_CHILD: '1',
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
