import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import {
  IRRIGATION_METHOD_IDS,
  IRRIGATION_METHODS_REFERENCE,
  getIrrigationMethodReference,
  isValidIrrigationMethodId,
  listIrrigationMethodReferences,
} from '../lib/agronomy/irrigation-methods';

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

function testAgronomicReferenceModule() {
  console.log('[1/4] Verifying TypeScript agronomic irrigation method reference module...');
  const expectedIds = [
    'drip',
    'subsurface_drip',
    'sprinkler',
    'micro_sprinkler',
    'furrow',
    'basin_flood',
  ];
  check(
    JSON.stringify([...IRRIGATION_METHOD_IDS]) === JSON.stringify(expectedIds),
    'All six expected canonical irrigation method IDs exist'
  );
  const allMethods = listIrrigationMethodReferences();
  check(allMethods.length === 6, `listIrrigationMethodReferences returns 6 methods (${allMethods.length})`);

  for (const method of allMethods) {
    check(Boolean(method.displayName && method.description), `${method.id}: has displayName & description`);
    check(
      method.suitableSoilConditions.soilTypeIsNotMeasuredInfiltration === true,
      `${method.id}: flags soilTypeIsNotMeasuredInfiltration=true`
    );
    check(
      method.infiltrationApplicationCharacteristics.requiresSiteInfiltrationMeasurement === true &&
        method.infiltrationApplicationCharacteristics.publishedApplicationRateMmHr === null &&
        method.infiltrationApplicationCharacteristics.status === 'unavailable',
      `${method.id}: represents unknown application rate safely as null/unavailable`
    );
    const eff = method.waterUseEfficiencyReference;
    const hasNum =
      eff.indicativeValuePct !== null || eff.rangeMinPct !== null || eff.rangeMaxPct !== null;
    check(
      hasNum &&
        eff.isPublishedReference === true &&
        eff.isFieldMeasurement === false &&
        Boolean(eff.sourceName && eff.sourceUrl && eff.unit === '%') &&
        eff.assumptions.length > 0 &&
        eff.limitations.length > 0,
      `${method.id}: water efficiency numbers carry provenance, units, assumptions, and limitations`
    );
    check(
      method.windSensitivity.maxRecommendedWindSpeedKmh === null &&
        ['unavailable', 'not_applicable'].includes(method.windSensitivity.status),
      `${method.id}: wind speed threshold is not fabricated when unavailable/not applicable`
    );
    check(method.provenance.length >= 2, `${method.id}: includes published provenance records`);
  }

  check(isValidIrrigationMethodId('drip') && !isValidIrrigationMethodId('unknown_method'), 'Method ID validator works');
  check(getIrrigationMethodReference('SPRINKLER')?.id === 'sprinkler', 'Lookup normalizes case safely');
  check(getIrrigationMethodReference('') === null && getIrrigationMethodReference(null) === null, 'Missing lookup returns null');

  // Cross-check TS against Python module
  const pyOut = execFileSync(
    'python',
    [
      '-c',
      'import json; from ml.irrigation_methods import IRRIGATION_METHOD_IDS, list_irrigation_method_references; print(json.dumps({"ids": list(IRRIGATION_METHOD_IDS), "methods": list_irrigation_method_references()}))',
    ],
    { encoding: 'utf8' }
  );
  const pyData = JSON.parse(pyOut);
  check(
    JSON.stringify(pyData.ids) === JSON.stringify([...IRRIGATION_METHOD_IDS]),
    'Python IRRIGATION_METHOD_IDS matches TypeScript verbatim'
  );
  for (const pyMethod of pyData.methods) {
    const tsMethod = IRRIGATION_METHODS_REFERENCE[pyMethod.id as keyof typeof IRRIGATION_METHODS_REFERENCE];
    check(
      Boolean(tsMethod) &&
        tsMethod.displayName === pyMethod.display_name &&
        tsMethod.waterUseEfficiencyReference.indicativeValuePct ===
          pyMethod.water_use_efficiency_reference.indicative_value_pct &&
        tsMethod.waterUseEfficiencyReference.rangeMinPct ===
          pyMethod.water_use_efficiency_reference.range_min_pct &&
        tsMethod.waterUseEfficiencyReference.rangeMaxPct ===
          pyMethod.water_use_efficiency_reference.range_max_pct,
      `${pyMethod.id}: TS and Python efficiency references match`
    );
  }
}

function testSqliteFreshAndMigration() {
  console.log('\n[2/4] Testing fresh SQLite initialization, legacy migration, idempotency, and constraints...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase2a-sqlite-'));
  const freshDb = path.join(tmpDir, 'fresh.db');
  const legacyDb = path.join(tmpDir, 'legacy.db');

  try {
    const script = `
      import assert from 'assert';
      import sqlite3 from 'sqlite3';

      async function main() {
        const mode = process.env.TEST_MODE;
        if (mode === 'legacy_seed') {
          const conn = new sqlite3.Database(process.env.DATABASE_FILE!);
          await new Promise<void>((resolve, reject) => conn.exec(\`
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
              flow_rate_liters_per_min REAL,
              flow_rate_origin VARCHAR(20),
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE irrigation_predictions (
              id VARCHAR(64) PRIMARY KEY,
              field_id VARCHAR(64) NOT NULL,
              farmer_id VARCHAR(64) NOT NULL,
              created_at VARCHAR(64) NOT NULL,
              sensor_timestamp VARCHAR(64) NOT NULL,
              weather_fetched_at VARCHAR(64),
              sensor_source VARCHAR(32) NOT NULL,
              weather_source VARCHAR(32),
              input_json TEXT NOT NULL,
              recommendation_json TEXT NOT NULL,
              advisory_version VARCHAR(64) NOT NULL
            );
            CREATE TABLE irrigation_schedules (
              id VARCHAR(64) PRIMARY KEY,
              farmer_id VARCHAR(64) NOT NULL,
              field_id VARCHAR(64) NOT NULL,
              source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
              status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
              scheduled_time VARCHAR(64),
              duration_minutes INTEGER,
              water_depth_mm REAL NOT NULL,
              water_volume_liters REAL NOT NULL,
              reason TEXT,
              prediction_id VARCHAR(64),
              optimizer_slot_id VARCHAR(160),
              prediction_action VARCHAR(32),
              current_soil_moisture_pct REAL,
              predicted_soil_moisture_pct REAL,
              expected_rainfall_mm REAL,
              priority VARCHAR(16),
              data_origin VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED_LEGACY',
              requires_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
              configuration_required BOOLEAN NOT NULL DEFAULT FALSE,
              flow_rate_snapshot_lpm REAL,
              water_available_liters REAL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO farmers (id, username, phone, email, password_hash, name)
            VALUES ('farmer_legacy', 'legacy_user', '+919800000001', 'legacy@sasyam.ai', 'hash', 'Legacy Farmer');
            INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
            VALUES ('field_legacy_1', 'Legacy Plot', 'farmer_legacy', 16.85, 74.58, 'Cotton', 'Development', 'Black Soil', 5.0, 'SNS-LEG-001', 38.0, 22.0);
            INSERT INTO irrigation_predictions (id, field_id, farmer_id, created_at, sensor_timestamp, sensor_source, input_json, recommendation_json, advisory_version)
            VALUES ('pred_legacy_1', 'field_legacy_1', 'farmer_legacy', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'SIMULATED', '{}', '{}', 'v1');
            INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin)
            VALUES ('sched_legacy_1', 'farmer_legacy', 'field_legacy_1', 'AI_OPTIMIZER', 'RECOMMENDED', '2026-12-05T05:30:00Z', 45, 10.0, 202343, 'pred_legacy_1', 'optimizer:field_legacy_1:SLOT-1', 'SIMULATED');
          \`, (err) => err ? reject(err) : resolve()));
          await new Promise<void>((resolve) => conn.close(() => resolve()));
          process.exit(0);
        }

        const initMod: any = await import('./lib/db/init');
        const dbMod: any = await import('./lib/db');
        const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;
        const db = dbMod.db || dbMod.default?.db;

        // Run initDatabase twice to verify idempotency
        global.__sasyam_db_initialized__ = false;
        await initDatabase();
        global.__sasyam_db_initialized__ = false;
        await initDatabase();

        const fieldCols = await db.all<{ name: string }>('PRAGMA table_info(fields)');
        const schedCols = await db.all<{ name: string }>('PRAGMA table_info(irrigation_schedules)');
        for (const col of ['irrigation_method_recommendation', 'irrigation_method', 'irrigation_method_confirmed', 'irrigation_method_source', 'irrigation_method_updated_at', 'max_cycle_duration_min']) {
          assert(fieldCols.some((c) => c.name === col), 'Missing fields column: ' + col);
        }
        for (const col of ['irrigation_method', 'cycle_group_id', 'cycle_index', 'total_cycles', 'soak_interval_minutes', 'explanation_json']) {
          assert(schedCols.some((c) => c.name === col), 'Missing irrigation_schedules column: ' + col);
        }

        if (mode === 'legacy_migrate') {
          const legacyField = await db.get<any>('SELECT * FROM fields WHERE id = ?', ['field_legacy_1']);
          assert(legacyField && legacyField.name === 'Legacy Plot', 'Legacy field remains readable');
          assert(!legacyField.irrigation_method_confirmed, 'Legacy field is not auto-confirmed');
          assert(legacyField.irrigation_method === null, 'Legacy irrigation_method defaults NULL');
          assert(legacyField.flow_rate_liters_per_min === null, 'Legacy flow rate remains NULL');
          assert(legacyField.max_cycle_duration_min === 60, 'Legacy max_cycle_duration_min defaults to 60');

          const legacySched = await db.get<any>('SELECT * FROM irrigation_schedules WHERE id = ?', ['sched_legacy_1']);
          assert(legacySched && legacySched.cycle_group_id === null && legacySched.explanation_json === null, 'Legacy schedule readable with NULL cycle columns');
        }

        const farmer = await db.get<any>('SELECT id FROM farmers LIMIT 1');
        // Insert field with NULL new columns and NULL flow rate
        await db.run(
          \`INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, irrigation_method_recommendation, irrigation_method, irrigation_method_confirmed, irrigation_method_source, irrigation_method_updated_at)
           VALUES ('field_p2a_null', 'Phase2A Null Test', ?, 16.5, 74.5, 'Wheat', 'Initial', 'Loamy', 4.0, 'SNS-P2A-001', 28.0, 13.0, NULL, NULL, FALSE, NULL, NULL)\`,
          [farmer.id]
        );
        const insertedField = await db.get<any>('SELECT * FROM fields WHERE id = ?', ['field_p2a_null']);
        assert(insertedField.max_cycle_duration_min === 60, 'New field defaults max_cycle_duration_min to 60');
        assert(insertedField.flow_rate_liters_per_min === null, 'Flow rate stays NULL');

        await db.run(
          \`INSERT INTO irrigation_predictions (id, field_id, farmer_id, created_at, sensor_timestamp, sensor_source, input_json, recommendation_json, advisory_version)
           VALUES ('pred_p2a_1', 'field_p2a_null', ?, '2026-12-03T10:00:00Z', '2026-12-03T10:00:00Z', 'SIMULATED', '{}', '{}', 'soil-water-rule-v1')\`,
          [farmer.id]
        );

        // Multi-cycle rows in same cycle_group_id + prediction_id
        for (const idx of [1, 2]) {
          await db.run(
            \`INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles, soak_interval_minutes, explanation_json)
             VALUES (?, ?, 'field_p2a_null', 'AI_OPTIMIZER', 'RECOMMENDED', ?, 60, 12.0, 97124, 'pred_p2a_1', ?, 'SIMULATED', 'drip', 'grp-p2a-1', ?, 2, 45, '{"phase":"2A"}')\`,
            ['sched_cyc_' + idx, farmer.id, '2026-12-04T0' + (4 + idx) + ':30:00Z', 'optimizer:field_p2a_null:SLOT-2026-12-04-01-C' + idx, idx]
          );
        }
        const cycles = await db.all<any>('SELECT * FROM irrigation_schedules WHERE cycle_group_id = ? ORDER BY cycle_index', ['grp-p2a-1']);
        assert(cycles.length === 2 && cycles[0].cycle_index === 1 && cycles[1].cycle_index === 2, 'Multiple cycles stored under one group');

        // Optimizer slot uniqueness check
        let dupBlocked = false;
        try {
          await db.run(
            \`INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin)
             VALUES ('sched_cyc_dup', ?, 'field_p2a_null', 'AI_OPTIMIZER', 'RECOMMENDED', '2026-12-04T07:30:00Z', 30, 6.0, 48562, 'pred_p2a_1', 'optimizer:field_p2a_null:SLOT-2026-12-04-01-C1', 'SIMULATED')\`,
            [farmer.id]
          );
        } catch {
          dupBlocked = true;
        }
        assert(dupBlocked, 'Active optimizer_slot_id uniqueness enforced');

        // NULL schedule metadata accepted
        await db.run(
          \`INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles, soak_interval_minutes, explanation_json)
           VALUES ('sched_null_meta', ?, 'field_p2a_null', 'MANUAL', 'RECOMMENDED', '2026-12-04T09:00:00Z', 30, 5.0, 40468, 'pred_p2a_1', NULL, 'SIMULATED', NULL, NULL, NULL, NULL, NULL, NULL)\`,
          [farmer.id]
        );
        console.log('SQLITE_CHECK_OK');
        process.exit(0);
      }
      main().catch((err) => { console.error(err); process.exit(1); });
    `;

    const runSqliteSubtest = (dbFile: string, mode: string) => {
      const env = { ...process.env, DATABASE_FILE: dbFile, TEST_MODE: mode, DATABASE_URL: '', PGHOST: '', PGUSER: '', PGPASSWORD: '', PGDATABASE: '' };
      const res = spawnSync(process.execPath, [path.resolve('node_modules/tsx/dist/cli.mjs'), '-e', script], {
        env,
        encoding: 'utf8',
      });
      if (res.status !== 0) {
        throw new Error(`SQLite mode=${mode} failed (${res.status}): ${res.stderr || res.stdout}`);
      }
      return res.stdout;
    };

    const freshOut = runSqliteSubtest(freshDb, 'fresh');
    check(freshOut.includes('SQLITE_CHECK_OK'), 'Fresh SQLite initialization + cycle/NULL/uniqueness checks passed');

    runSqliteSubtest(legacyDb, 'legacy_seed');
    const migrateOut = runSqliteSubtest(legacyDb, 'legacy_migrate');
    check(migrateOut.includes('SQLITE_CHECK_OK'), 'Legacy SQLite migration + idempotency + existing row checks passed');
  } catch (err: any) {
    check(false, 'SQLite fresh/legacy migration suite', err?.message || String(err));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testPostgresFreshAndMigration() {
  console.log('\n[3/4] Testing PostgreSQL fresh schema, legacy migration, idempotency, and constraints (isolated schemas)...');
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
  const freshSchema = `test_p2a_fresh_${Date.now()}`;
  const legacySchema = `test_p2a_legacy_${Date.now()}`;

  try {
    await probePool.query('SELECT 1');
  } catch (err: any) {
    console.log(`  SKIP: PostgreSQL unreachable (${err?.message || err}).`);
    await probePool.end();
    return;
  }

  try {
    const baseUrl = new URL(databaseUrl);
    const buildSchemaUrl = (schemaName: string) => {
      const cloned = new URL(baseUrl.toString());
      cloned.searchParams.set('options', `-c search_path=${schemaName}`);
      return cloned.toString();
    };

    const pgRunner = `
      import assert from 'assert';
      import fs from 'fs';
      import path from 'path';
      import { Pool } from 'pg';

      async function main() {
        const mode = process.env.PG_TEST_MODE;
        if (mode === 'legacy_seed') {
          const pool = new Pool({ connectionString: process.env.DATABASE_URL });
          await pool.query(\`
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
              flow_rate_liters_per_min REAL,
              flow_rate_origin VARCHAR(20),
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            CREATE TABLE irrigation_predictions (
              id VARCHAR(64) PRIMARY KEY,
              field_id VARCHAR(64) NOT NULL,
              farmer_id VARCHAR(64) NOT NULL,
              created_at VARCHAR(64) NOT NULL,
              sensor_timestamp VARCHAR(64) NOT NULL,
              weather_fetched_at VARCHAR(64),
              sensor_source VARCHAR(32) NOT NULL,
              weather_source VARCHAR(32),
              input_json TEXT NOT NULL,
              recommendation_json TEXT NOT NULL,
              advisory_version VARCHAR(64) NOT NULL
            );
            CREATE TABLE irrigation_schedules (
              id VARCHAR(64) PRIMARY KEY,
              farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
              field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
              source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
              status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
              scheduled_time VARCHAR(64),
              duration_minutes INTEGER,
              water_depth_mm REAL NOT NULL,
              water_volume_liters REAL NOT NULL,
              reason TEXT,
              prediction_id VARCHAR(64) REFERENCES irrigation_predictions(id) ON DELETE SET NULL,
              optimizer_slot_id VARCHAR(160),
              prediction_action VARCHAR(32),
              current_soil_moisture_pct REAL,
              predicted_soil_moisture_pct REAL,
              expected_rainfall_mm REAL,
              priority VARCHAR(16),
              data_origin VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED_LEGACY',
              requires_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
              configuration_required BOOLEAN NOT NULL DEFAULT FALSE,
              flow_rate_snapshot_lpm REAL,
              water_available_liters REAL,
              created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
              updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            );
            INSERT INTO farmers (id, username, phone, email, password_hash, name)
            VALUES ('farmer_pg_leg', 'pg_leg', '+919800000002', 'pgleg@sasyam.ai', 'hash', 'PG Legacy');
            INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
            VALUES ('field_pg_leg', 'PG Legacy Plot', 'farmer_pg_leg', 16.85, 74.58, 'Sugarcane', 'Mid-season', 'Black Soil', 6.0, 'SNS-PGL-001', 38.0, 22.0);
            INSERT INTO irrigation_predictions (id, field_id, farmer_id, created_at, sensor_timestamp, sensor_source, input_json, recommendation_json, advisory_version)
            VALUES ('pred_pg_leg', 'field_pg_leg', 'farmer_pg_leg', '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z', 'SIMULATED', '{}', '{}', 'v1');
            INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin)
            VALUES ('sched_pg_leg', 'farmer_pg_leg', 'field_pg_leg', 'AI_OPTIMIZER', 'RECOMMENDED', '2026-12-05T05:30:00Z', 40, 8.0, 194249, 'pred_pg_leg', 'optimizer:field_pg_leg:SLOT-1', 'SIMULATED');
          \`);
          await pool.end();
          process.exit(0);
        }

        const initMod: any = await import('./lib/db/init');
        const dbMod: any = await import('./lib/db');
        const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;
        const db = dbMod.db || dbMod.default?.db;

        // Idempotent double initialization
        global.__sasyam_db_initialized__ = false;
        await initDatabase();
        global.__sasyam_db_initialized__ = false;
        await initDatabase();

        // Also re-execute 004 SQL explicitly to prove migration script idempotency
        const migSql = fs.readFileSync(path.resolve('lib/db/migrations/004_irrigation_methods_and_cycles.sql'), 'utf8');
        await db.exec(migSql);
        await db.exec(migSql);

        const fieldCols = await db.all<{ column_name: string }>(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'fields'"
        );
        const schedCols = await db.all<{ column_name: string }>(
          "SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'irrigation_schedules'"
        );
        for (const col of ['irrigation_method_recommendation', 'irrigation_method', 'irrigation_method_confirmed', 'irrigation_method_source', 'irrigation_method_updated_at', 'max_cycle_duration_min']) {
          assert(fieldCols.some((c) => c.column_name === col), 'PG missing fields col: ' + col);
        }
        for (const col of ['irrigation_method', 'cycle_group_id', 'cycle_index', 'total_cycles', 'soak_interval_minutes', 'explanation_json']) {
          assert(schedCols.some((c) => c.column_name === col), 'PG missing schedules col: ' + col);
        }

        if (mode === 'legacy_migrate') {
          const legField = await db.get<any>('SELECT * FROM fields WHERE id = ?', ['field_pg_leg']);
          assert(legField.irrigation_method_confirmed === false, 'PG legacy field not auto-confirmed');
          assert(legField.irrigation_method === null && legField.flow_rate_liters_per_min === null, 'PG legacy NULL columns intact');
          assert(legField.max_cycle_duration_min === 60, 'PG legacy max_cycle_duration_min defaults to 60');
          const legSched = await db.get<any>('SELECT * FROM irrigation_schedules WHERE id = ?', ['sched_pg_leg']);
          assert(legSched.cycle_group_id === null && legSched.explanation_json === null, 'PG legacy schedule intact');
        }

        const farmer = await db.get<any>('SELECT id FROM farmers LIMIT 1');
        await db.run(
          \`INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, irrigation_method_recommendation, irrigation_method, irrigation_method_confirmed, irrigation_method_source, irrigation_method_updated_at)
           VALUES ('field_pg_p2a', 'PG P2A Plot', ?, 16.5, 74.5, 'Tomato', 'Initial', 'Sandy Loam', 3.0, 'SNS-PG-001', 20.0, 9.0, NULL, NULL, FALSE, NULL, NULL)\`,
          [farmer.id]
        );
        const fRow = await db.get<any>('SELECT * FROM fields WHERE id = ?', ['field_pg_p2a']);
        assert(fRow.max_cycle_duration_min === 60 && fRow.flow_rate_liters_per_min === null, 'PG new field defaults cleanly');

        await db.run(
          \`INSERT INTO irrigation_predictions (id, field_id, farmer_id, created_at, sensor_timestamp, sensor_source, input_json, recommendation_json, advisory_version)
           VALUES ('pred_pg_p2a', 'field_pg_p2a', ?, '2026-12-03T10:00:00Z', '2026-12-03T10:00:00Z', 'SIMULATED', '{}', '{}', 'soil-water-rule-v1')\`,
          [farmer.id]
        );

        for (const idx of [1, 2]) {
          await db.run(
            \`INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin, irrigation_method, cycle_group_id, cycle_index, total_cycles, soak_interval_minutes, explanation_json)
             VALUES (?, ?, 'field_pg_p2a', 'AI_OPTIMIZER', 'RECOMMENDED', ?, 60, 12.0, 145687, 'pred_pg_p2a', ?, 'SIMULATED', 'drip', 'pg-grp-1', ?, 2, 45, '{"phase":"2A"}')\`,
            ['sched_pg_c_' + idx, farmer.id, '2026-12-04T0' + (4 + idx) + ':30:00Z', 'optimizer:field_pg_p2a:SLOT-C' + idx, idx]
          );
        }
        const grp = await db.all<any>('SELECT * FROM irrigation_schedules WHERE cycle_group_id = ? ORDER BY cycle_index', ['pg-grp-1']);
        assert(grp.length === 2 && grp[0].cycle_index === 1 && grp[1].cycle_index === 2, 'PG stores multi-cycle group cleanly');

        let dupBlocked = false;
        try {
          await db.run(
            \`INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, prediction_id, optimizer_slot_id, data_origin)
             VALUES ('sched_pg_dup', ?, 'field_pg_p2a', 'AI_OPTIMIZER', 'RECOMMENDED', '2026-12-04T07:30:00Z', 30, 6.0, 72843, 'pred_pg_p2a', 'optimizer:field_pg_p2a:SLOT-C1', 'SIMULATED')\`,
            [farmer.id]
          );
        } catch {
          dupBlocked = true;
        }
        assert(dupBlocked, 'PG active optimizer_slot_id uniqueness enforced');
        console.log('PG_CHECK_OK');
        process.exit(0);
      }
      main().catch((err) => { console.error(err); process.exit(1); });
    `;

    const runPgSubtest = (schemaName: string, mode: string) => {
      const env = { ...process.env, ...envFromFile, DATABASE_URL: buildSchemaUrl(schemaName), PG_TEST_MODE: mode };
      const res = spawnSync(process.execPath, [path.resolve('node_modules/tsx/dist/cli.mjs'), '-e', pgRunner], {
        env,
        encoding: 'utf8',
      });
      if (res.status !== 0) {
        throw new Error(`PG schema=${schemaName} mode=${mode} failed: ${res.stderr || res.stdout}`);
      }
      return res.stdout;
    };

    await probePool.query(`CREATE SCHEMA "${freshSchema}"`);
    const pgFreshOut = runPgSubtest(freshSchema, 'fresh');
    check(pgFreshOut.includes('PG_CHECK_OK'), 'Fresh PostgreSQL initialization + cycles + NULLs + uniqueness passed');

    await probePool.query(`CREATE SCHEMA "${legacySchema}"`);
    runPgSubtest(legacySchema, 'legacy_seed');
    const pgMigrateOut = runPgSubtest(legacySchema, 'legacy_migrate');
    check(pgMigrateOut.includes('PG_CHECK_OK'), 'Legacy PostgreSQL migration + idempotency + existing row checks passed');
  } catch (err: any) {
    check(false, 'PostgreSQL fresh/legacy migration suite', err?.message || String(err));
  } finally {
    await probePool.query(`DROP SCHEMA IF EXISTS "${freshSchema}" CASCADE`).catch(() => {});
    await probePool.query(`DROP SCHEMA IF EXISTS "${legacySchema}" CASCADE`).catch(() => {});
    await probePool.end();
  }
}

async function main() {
  console.log('\n================================================================');
  console.log('  SASYAM AI — PHASE 2A DB & AGRONOMIC FOUNDATION TESTS');
  console.log('================================================================\n');

  testAgronomicReferenceModule();
  testSqliteFreshAndMigration();
  await testPostgresFreshAndMigration();

  console.log(`\n[4/4] SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal error in Phase 2A tests:', err);
  process.exit(1);
});
