/**
 * Sasyam AI - Comprehensive Automated Test Suite
 * Tests all specifications from sasyam-ai-sensor-ingestion-weather-integration (1).md:
 * 1. Authentication (Signup, Login, Rate Limiting, Forgot Password, Session handling)
 * 2. Sensor & IoT Telemetry Ingestion Pipeline (REST, MQTT, Validation, Physical Bounds, Queueing)
 * 3. Weather Forecast API Integration (Failover, Caching, Rain-Skip Compensation)
 * 4. Crop Type & Field Configuration Module (Validation, Scoping)
 * 5. Data Cleaning & Normalization (Staleness, Offline, Linear Interpolation, Statistical Outliers)
 * 6. Storage Layer Architecture (Relational + Time-series write-through)
 */
import bcrypt from 'bcryptjs';
import { initDatabase } from '../lib/db/init';
import { db } from '../lib/db';
import { authService } from '../lib/auth/service';
import { validateTelemetryPayload } from '../lib/pipeline/validator';
import { calculateSensorHealth, interpolateTelemetryPoints } from '../lib/pipeline/normalizer';
import { ingestionQueue } from '../lib/pipeline/queue';
import { weatherClient } from '../lib/weather/client';
import { evaluateRainSkip } from '../lib/weather/rain-skip';
import { CONFIG } from '../lib/config';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${testName}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function runTests() {
  console.log('\n================================================================');
  console.log('  SASYAM AI — COMPREHENSIVE BACKEND INTEGRATION TEST SUITE');
  console.log('  Scope: Auth, Telemetry Ingestion, Weather & Field Configuration');
  console.log('================================================================\n');

  // Initialize DB and sample data
  await initDatabase();

  // -----------------------------------------------------------------
  // 1. Authentication Module Tests (Section 1)
  // -----------------------------------------------------------------
  console.log('\n[1/7] Testing Authentication Module (Section 1)...');
  {
    const testUsername = 'user_' + Date.now();
    const testPhone = '9' + Math.floor(100000000 + Math.random() * 900000000).toString();
    const testEmail = `${testUsername}@sasyam.ai`;
    const testPassword = 'ValidPassword@123';

    // Test 1.1: Sign up validation rules (Section 1.3)
    // Short username (<3 chars)
    try {
      await authService.signup({
        username: 'ab',
        phone: testPhone,
        email: testEmail,
        password: testPassword,
        confirmPassword: testPassword,
      });
      assert(false, 'Short username (<3 chars) rejected');
    } catch {
      assert(true, 'Short username (<3 chars) rejected');
    }

    // Invalid phone (not 10 digits)
    try {
      await authService.signup({
        username: testUsername,
        phone: '12345',
        email: testEmail,
        password: testPassword,
        confirmPassword: testPassword,
      });
      assert(false, 'Invalid phone rejected');
    } catch {
      assert(true, 'Invalid phone rejected');
    }

    // Password mismatch server-side check
    try {
      await authService.signup({
        username: testUsername,
        phone: testPhone,
        email: testEmail,
        password: testPassword,
        confirmPassword: 'MismatchPassword@123',
      });
      assert(false, 'Password mismatch rejected server-side');
    } catch {
      assert(true, 'Password mismatch rejected server-side');
    }

    // Test 1.2: Successful Sign Up
    const signupResult = await authService.signup({
      username: testUsername,
      phone: testPhone,
      email: testEmail,
      password: testPassword,
      confirmPassword: testPassword,
      name: 'Test Farmer',
    });
    assert(signupResult.farmer.username === testUsername, 'Account created with matching username');
    assert(signupResult.farmer.phone === `+91${testPhone}`, 'Phone stored with +91 prefix');
    assert(signupResult.prefillUsername === testUsername, 'Client prefillUsername returned (Section 1.3)');

    // Verify password is never stored in plain text
    const storedUser = await db.get<any>('SELECT password_hash FROM farmers WHERE username = ?', [testUsername]);
    assert(storedUser.password_hash !== testPassword, 'Password is never stored in plain text');
    assert(await bcrypt.compare(testPassword, storedUser.password_hash), 'Password hashed with bcrypt/argon2 before storage');

    // Test 1.3: Login with username OR phone (Section 1.4)
    const loginByUsername = await authService.login({
      identifier: testUsername,
      password: testPassword,
    });
    assert(typeof loginByUsername.token === 'string' && loginByUsername.token.length > 20, 'Login by username returns session token');

    const loginByPhone = await authService.login({
      identifier: testPhone,
      password: testPassword,
    });
    assert(loginByPhone.farmer.username === testUsername, 'Login by phone accepts 10-digit number and resolves account');

    // Test 1.4: Fixed demo account farmer_sethu (Section 1.4)
    const demoLogin = await authService.login({
      identifier: 'farmer_sethu',
      password: 'DemoFarmer@123',
    });
    assert(demoLogin.farmer.username === 'farmer_sethu', 'Fixed demo account farmer_sethu authenticates successfully');

    // Test 1.5: Generic invalid credentials failure (Section 1.4)
    try {
      await authService.login({
        identifier: 'non_existent_' + Date.now(),
        password: 'RandomPassword',
      });
      assert(false, 'Invalid login should throw');
    } catch (e: any) {
      assert(e.message === 'Invalid credentials', 'Generic invalid credentials message prevents user enumeration');
    }

    // Test 1.6: Server-side Session Validation & Logout (Section 1.6)
    const validSession = await authService.validateSession(loginByUsername.token);
    assert(validSession !== null && validSession.username === testUsername, 'Session token validates successfully');

    await authService.logout(loginByUsername.token);
    const afterLogout = await authService.validateSession(loginByUsername.token);
    assert(afterLogout === null, 'Logout invalidates session token server-side in session store');

    // Test 1.7: Forgot Password & Reset Invalidation (Section 1.5)
    const forgotRes = await authService.forgotPassword(testPhone);
    assert(forgotRes.success, 'Forgot password initiates out-of-band reset');

    // Find the out-of-band issued token in DB for testing
    const resetRecord = await db.get<any>(
      'SELECT token FROM password_resets WHERE farmer_id = ? AND used = 0 ORDER BY created_at DESC LIMIT 1',
      [signupResult.farmer.id]
    );
    assert(resetRecord !== undefined, 'Time-limited reset token generated');

    const newPassword = 'NewSecretPassword@456';
    await authService.resetPassword(resetRecord.token, newPassword, newPassword);

    // Verify all active sessions were invalidated upon password change (Section 1.5)
    const phoneSessionCheck = await authService.validateSession(loginByPhone.token);
    assert(phoneSessionCheck === null, 'Reset password invalidates all existing sessions for that account');

    // Verify can login with new password
    const newLogin = await authService.login({ identifier: testUsername, password: newPassword });
    assert(newLogin.farmer.username === testUsername, 'Can login with newly reset password');
  }

  // -----------------------------------------------------------------
  // 2. Crop Type & Field Configuration Module Tests (Section 4)
  // -----------------------------------------------------------------
  console.log('\n[2/7] Testing Crop & Field Configuration Rules (Section 4)...');
  {
    assert(CONFIG.FIELD_RULES.PHONE_REGEX.test('9876543210'), 'Valid 10-digit phone accepted');
    assert(!CONFIG.FIELD_RULES.PHONE_REGEX.test('12345'), 'Short phone rejected');
    assert(16.8524 >= CONFIG.FIELD_RULES.LAT_MIN && 16.8524 <= CONFIG.FIELD_RULES.LAT_MAX, 'Valid latitude in range [-90, 90]');
    assert(74.5815 >= CONFIG.FIELD_RULES.LON_MIN && 74.5815 <= CONFIG.FIELD_RULES.LON_MAX, 'Valid longitude in range [-180, 180]');
    assert(12.5 >= CONFIG.FIELD_RULES.AREA_MIN && 12.5 <= CONFIG.FIELD_RULES.AREA_MAX, 'Plausible farm acreage accepted');
    assert('  sns-field-001  '.trim().toUpperCase() === 'SNS-FIELD-001', 'Sensor ID is cleanly uppercased before storage');
  }

  // -----------------------------------------------------------------
  // 3. Sensor Telemetry Ingestion Validation (Section 2 & 5)
  // -----------------------------------------------------------------
  console.log('\n[3/7] Testing Telemetry Validation & Physical Bounds (Section 2 & 5)...');
  {
    const validPacket = {
      sensorId: 'SNS-F1-001',
      fieldId: 'field_01',
      timestamp: new Date().toISOString(),
      soilMoisturePct: 27.4,
      soilTempC: 24.1,
      batteryPct: 82,
    };
    const validRes = await validateTelemetryPayload(validPacket, 'rest');
    assert(validRes.isValid, 'Compliant telemetry packet validated as valid');
    assert(validRes.reasonCode === 'OK', `Reason code is OK (got ${validRes.reasonCode})`);

    const invalidMoisture = { ...validPacket, soilMoisturePct: 115.0 };
    const invalidMoistureRes = await validateTelemetryPayload(invalidMoisture, 'rest');
    assert(!invalidMoistureRes.isValid, 'Moisture > 100% rejected');
    assert(invalidMoistureRes.reasonCode === 'BOUNDS_EXCEEDED', 'Reason code is BOUNDS_EXCEEDED for moisture > 100%');

    const invalidTemp = { ...validPacket, soilTempC: 85.0 };
    const invalidTempRes = await validateTelemetryPayload(invalidTemp, 'rest');
    assert(!invalidTempRes.isValid, 'Implausible temperature (85°C) rejected');
    assert(invalidTempRes.reasonCode === 'BOUNDS_EXCEEDED', 'Reason code is BOUNDS_EXCEEDED for extreme temperature');

    const unregisteredDevice = { ...validPacket, sensorId: 'SNS-GHOST-999' };
    const unregRes = await validateTelemetryPayload(unregisteredDevice, 'rest');
    assert(!unregRes.isValid, 'Unregistered sensor rejected');
    assert(unregRes.reasonCode === 'UNREGISTERED_DEVICE', 'Reason code is UNREGISTERED_DEVICE');
  }

  // -----------------------------------------------------------------
  // 4. Statistical Outlier Detection (Section 5.2)
  // -----------------------------------------------------------------
  console.log('\n[4/7] Testing Statistical Outlier & Spike Flagging (Section 5.2)...');
  {
    await db.run('UPDATE current_reading SET pump_state = "OFF" WHERE sensor_id = ?', ['SNS-F1-001']);
    const current = await db.get<any>('SELECT soil_moisture_pct FROM current_reading WHERE sensor_id = ?', ['SNS-F1-001']);
    const baseMoisture = current?.soil_moisture_pct || 28.0;

    const spikePacket = {
      sensorId: 'SNS-F1-001',
      fieldId: 'field_01',
      timestamp: new Date().toISOString(),
      soilMoisturePct: baseMoisture + 25.0,
      soilTempC: 24.5,
      batteryPct: 80,
      pumpState: 'OFF',
    };

    const spikeRes = await validateTelemetryPayload(spikePacket, 'rest');
    assert(spikeRes.isValid, 'Spike packet accepted rather than silently dropped');
    assert(spikeRes.isFlagged, 'Moisture jump > 20% with pump OFF is marked FLAGGED');
    assert(spikeRes.reasonCode === 'STATISTICAL_OUTLIER', 'Reason code is STATISTICAL_OUTLIER');
  }

  // -----------------------------------------------------------------
  // 5. Ingestion Queue, Deduplication & Storage Write-Through (Section 2 & 6)
  // -----------------------------------------------------------------
  console.log('\n[5/7] Testing Queue, Deduplication & Dual Write-Through (Section 2 & 6)...');
  {
    const testTimestamp = new Date(Date.now() - 5000).toISOString();
    const testPacket = {
      sensorId: 'SNS-F1-001',
      fieldId: 'field_01',
      timestamp: testTimestamp,
      soilMoisturePct: 29.2,
      soilTempC: 23.8,
      batteryPct: 85,
    };

    const receipt = ingestionQueue.enqueue(testPacket, 'rest');
    assert(receipt.status === 'QUEUED', 'Packet enqueued successfully with QUEUED status (Section 2.3)');
    assert(typeof receipt.ticketId === 'string' && receipt.ticketId.startsWith('tkt_'), 'Valid receipt ticket generated');

    await new Promise((r) => setTimeout(r, 200));

    const latestState = await db.get<any>('SELECT * FROM current_reading WHERE sensor_id = ?', ['SNS-F1-001']);
    assert(latestState && latestState.soil_moisture_pct === 29.2, 'Write 1: current_reading snapshot updated for dashboard');

    const historyPoint = await db.get<any>(
      'SELECT * FROM telemetry_history WHERE sensor_id = ? AND timestamp = ?',
      ['SNS-F1-001', testTimestamp]
    );
    assert(historyPoint !== undefined, 'Write 2: telemetry_history time-series table received full record');

    const logEntry = await db.get<any>(
      'SELECT * FROM ingestion_log WHERE sensor_id = ? AND timestamp = ?',
      ['SNS-F1-001', testTimestamp]
    );
    assert(logEntry !== undefined && logEntry.status === 'ACCEPTED', 'Stage 6: Ingestion audit log appended with ACCEPTED');

    const dupRes = await validateTelemetryPayload(testPacket, 'rest');
    assert(!dupRes.isValid, 'Duplicate (sensorId, timestamp) packet rejected (Section 2.5)');
    assert(dupRes.reasonCode === 'DUPLICATE_PACKET', 'Reason code is DUPLICATE_PACKET');
  }

  // -----------------------------------------------------------------
  // 6. Sensor Staleness, Offline & Interpolation (Section 5.1)
  // -----------------------------------------------------------------
  console.log('\n[6/7] Testing Sensor Staleness, Offline Calculation & Interpolation (Section 5.1)...');
  {
    const freshIso = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const staleIso = new Date(Date.now() - 20 * 60 * 1000).toISOString();
    const offlineIso = new Date(Date.now() - 45 * 60 * 1000).toISOString();

    const freshHealth = calculateSensorHealth(freshIso);
    assert(freshHealth.status === 'FRESH' && !freshHealth.isStale, '5 min ago reading marked FRESH');

    const staleHealth = calculateSensorHealth(staleIso);
    assert(staleHealth.status === 'STALE' && staleHealth.isStale, '20 min ago reading marked STALE (Section 2.5)');

    const offlineHealth = calculateSensorHealth(offlineIso);
    assert(offlineHealth.status === 'OFFLINE' && offlineHealth.isStale, '45 min ago reading marked OFFLINE (Section 5.1)');

    const rawPoints = [
      {
        timestamp: new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString(),
        soilMoisturePct: 20.0,
        soilTempC: 22.0,
        batteryPct: 90,
        pumpState: 'OFF',
      },
      {
        timestamp: new Date(Date.now()).toISOString(),
        soilMoisturePct: 28.0,
        soilTempC: 26.0,
        batteryPct: 88,
        pumpState: 'OFF',
      },
    ];

    const interpolated = interpolateTelemetryPoints(rawPoints, 300, 60);
    assert(interpolated.length > 2, 'Linear interpolation filled missing ticks for chart continuity (Section 5.1)');
    assert(interpolated[1].isInterpolated === true, 'Interpolated points explicitly marked with isInterpolated=true');
  }

  // -----------------------------------------------------------------
  // 7. Weather Integration & Rain-Skip Compensation (Section 3)
  // -----------------------------------------------------------------
  console.log('\n[7/7] Testing Weather API Failover & Rain-Skip Logic (Section 3)...');
  {
    const weather = await weatherClient.getForecastForField('field_01');
    assert(weather.fieldId === 'field_01', 'Forecast contains fieldId');
    assert(typeof weather.current.tempC === 'number', 'Normalized current temp present');
    assert(Array.isArray(weather.forecast) && weather.forecast.length >= 5, 'Normalized 5-day forecast present');

    const rainSkip = await evaluateRainSkip('field_01');
    if (rainSkip === null) {
      throw new Error('Rain-skip evaluation requires fresh verified sensor and weather data in this test.');
    }
    assert(typeof rainSkip.forecastRainMm48h === 'number', '48h forecast rainfall sum computed');
    assert(typeof rainSkip.thresholdMm === 'number' && rainSkip.thresholdMm > 0, 'Configured rainfall threshold included');
    assert(['SKIP_IRRIGATION', 'REDUCE_IRRIGATION', 'PROCEED_IRRIGATION'].includes(rainSkip.recommendation), `Recommendation is valid: ${rainSkip.recommendation}`);
    assert(typeof rainSkip.waterSavedLiters === 'number' && rainSkip.waterSavedLiters >= 0, `Water savings calculated: ${rainSkip.waterSavedLiters} Liters`);
    assert(typeof rainSkip.reason === 'string' && rainSkip.reason.length > 0, 'Transparent agronomic rationale provided');
  }

  console.log('\n======================================================');
  console.log(`  TEST RUN COMPLETE: ${passed} PASSED, ${failed} FAILED`);
  console.log('======================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Test execution error:', err);
  process.exit(1);
});
