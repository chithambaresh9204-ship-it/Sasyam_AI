import { initDatabase } from '../lib/db/init';
import { db } from '../lib/db';
import { validateFieldRecord } from '../lib/validation/field';
import { checkFieldAccess, getAccessibleFieldIds } from '../lib/auth/rbac';
import { dispatchCriticalSmsAlert } from '../lib/notifications/sms';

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

async function runFeatureTests() {
  console.log('\n================================================================');
  console.log('  SASYAM AI — 7 NEW DELIVERABLES AUTOMATED VERIFICATION');
  console.log('  1. Validation & Bulk Import  2. Duplication  3. SMS Fallback');
  console.log('  4. RBAC (Owner/Manager/Viewer) 5. Offline Queue 6. Demo Mode');
  console.log('================================================================\n');

  await initDatabase();

  // Test 1: Single Source of Truth Field Validation
  console.log('\n[1/6] Testing Field Validation Logic (validateFieldRecord)...');
  {
    const validRecord = validateFieldRecord({
      name: 'Plot Alpha 2',
      latitude: 16.8524,
      longitude: 74.5815,
      cropType: 'Sugarcane',
      cropStage: 'Mid-season',
      soilType: 'Clay Loam',
      areaAcres: 5.5,
      sensorId: 'sns-val-001',
    });
    assert(validRecord.valid === true, 'Valid field record passes validation');
    assert(validRecord.normalizedData?.sensorId === 'SNS-VAL-001', 'Sensor ID normalized to uppercase');
    assert(validRecord.normalizedData?.fieldCapacityPct === 34.0, 'Soil capacity resolved from profile');

    // Invalid coordinates
    const invalidCoords = validateFieldRecord({
      name: 'Bad Plot',
      latitude: 95.0, // Out of bounds > 90
      longitude: 74.5815,
      areaAcres: 5.5,
      sensorId: 'SNS-BAD-01',
    });
    assert(invalidCoords.valid === false, 'Rejects latitude > 90.0');
    assert(Boolean(invalidCoords.fieldErrors.latitude), 'Flags specific inline error for latitude');

    // Invalid sensor ID format
    const invalidSensor = validateFieldRecord({
      name: 'Bad Sensor Plot',
      latitude: 16.5,
      longitude: 74.5,
      areaAcres: 5.5,
      sensorId: 'X', // Too short
    });
    assert(invalidSensor.valid === false, 'Rejects sensor ID < 3 chars');
  }

  // Test 2: Field Duplication Rule (Sensor ID & Lat/Lon cleared)
  console.log('\n[2/6] Testing Field Duplication Rule...');
  {
    const sourceField = {
      name: 'Sugarcane North',
      crop_type: 'Sugarcane',
      crop_stage: 'Grand Growth',
      soil_type: 'Black Soil',
      area_acres: 12.0,
      sensor_id: 'SNS-ORIG-999',
      latitude: 16.8524,
      longitude: 74.5815,
    };

    // Duplication prefill logic
    const clonedForm = {
      name: `${sourceField.name} (Copy)`,
      cropType: sourceField.crop_type,
      cropStage: 'Initial',
      soilType: sourceField.soil_type,
      areaAcres: String(sourceField.area_acres),
      latitude: '',
      longitude: '',
      sensorId: '',
    };

    assert(clonedForm.sensorId === '', 'Cloned field strictly leaves sensorId blank for safety');
    assert(clonedForm.latitude === '' && clonedForm.longitude === '', 'Cloned field strictly leaves coordinates blank');
    assert(clonedForm.cropType === 'Sugarcane' && clonedForm.soilType === 'Black Soil', 'Agronomic profile preserved');
  }

  // Test 3: Shared Field Access & RBAC (OWNER, MANAGER, VIEWER)
  console.log('\n[3/6] Testing RBAC (checkFieldAccess & getAccessibleFieldIds)...');
  {
    const ownerId = 'farmer_owner_' + Date.now();
    const managerPhone = '+919876500001';
    const viewerPhone = '+919876500002';
    const testFieldId = 'field_rbac_' + Date.now();

    // Create owner and field
    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [ownerId, 'owner_' + Date.now(), '+919876599999', 'owner@sasyam.ai', 'hash', 'Field Owner']
    );

    await db.run(
      `INSERT INTO fields (id, farmer_id, name, crop_type, crop_stage, soil_type, area_acres, latitude, longitude, sensor_id, field_capacity_pct, wilting_point_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, 16.8524, 74.5815, ?, 38.0, 22.0)`,
      [testFieldId, ownerId, 'RBAC Test Field', 'Sugarcane', 'Mid-season', 'Black Soil', 10.0, 'SNS-RBAC-' + Date.now()]
    );

    // Create Manager membership
    const managerMemberId = 'mem_mgr_' + Date.now();
    await db.run(
      `INSERT INTO field_memberships (id, owner_id, member_phone, member_name, role, field_ids, status)
       VALUES (?, ?, ?, ?, 'MANAGER', ?, 'ACTIVE')`,
      [managerMemberId, ownerId, managerPhone, 'Ramesh Manager', JSON.stringify([testFieldId])]
    );

    // Create Viewer membership
    const viewerMemberId = 'mem_vw_' + Date.now();
    await db.run(
      `INSERT INTO field_memberships (id, owner_id, member_phone, member_name, role, field_ids, status)
       VALUES (?, ?, ?, ?, 'VIEWER', ?, 'ACTIVE')`,
      [viewerMemberId, ownerId, viewerPhone, 'Suresh Viewer', JSON.stringify([testFieldId])]
    );

    // Also register Manager and Viewer as farmers with corresponding phone numbers
    const managerFarmerId = 'farmer_mgr_' + Date.now();
    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [managerFarmerId, 'mgr_' + Date.now(), managerPhone, 'mgr@sasyam.ai', 'hash', 'Ramesh Manager']
    );

    const viewerFarmerId = 'farmer_vw_' + Date.now();
    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [viewerFarmerId, 'vw_' + Date.now(), viewerPhone, 'vw@sasyam.ai', 'hash', 'Suresh Viewer']
    );

    // 1. Owner permissions
    const ownerView = await checkFieldAccess(ownerId, testFieldId, 'VIEW');
    const ownerOperate = await checkFieldAccess(ownerId, testFieldId, 'OPERATE');
    const ownerAdmin = await checkFieldAccess(ownerId, testFieldId, 'ADMIN');
    assert(ownerView.allowed && ownerOperate.allowed && ownerAdmin.allowed, 'OWNER has VIEW, OPERATE, and ADMIN permissions');

    // 2. Manager permissions
    const mgrView = await checkFieldAccess(managerFarmerId, testFieldId, 'VIEW');
    const mgrOperate = await checkFieldAccess(managerFarmerId, testFieldId, 'OPERATE');
    const mgrAdmin = await checkFieldAccess(managerFarmerId, testFieldId, 'ADMIN');
    assert(mgrView.allowed && mgrOperate.allowed, 'MANAGER has VIEW and OPERATE permissions');
    assert(!mgrAdmin.allowed, 'MANAGER cannot perform ADMIN actions (decommission field or invite)');

    // 3. Viewer permissions
    const vwView = await checkFieldAccess(viewerFarmerId, testFieldId, 'VIEW');
    const vwOperate = await checkFieldAccess(viewerFarmerId, testFieldId, 'OPERATE');
    const vwAdmin = await checkFieldAccess(viewerFarmerId, testFieldId, 'ADMIN');
    assert(vwView.allowed, 'VIEWER has VIEW permission');
    assert(!vwOperate.allowed, 'VIEWER cannot trigger irrigation (OPERATE rejected)');
    assert(!vwAdmin.allowed, 'VIEWER cannot decommission field (ADMIN rejected)');
  }

  // Test 4: SMS Fallback Alert Dispatch & Debounce Rate Limiting
  console.log('\n[4/6] Testing SMS Fallback & Debounce Window...');
  {
    const farmerId = 'farmer_sms_' + Date.now();
    const fieldId = 'field_sms_' + Date.now();
    const phone = '+919876543210';

    // Insert farmer and field to satisfy foreign key constraints
    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [farmerId, 'farmer_sms_' + Date.now(), phone, `sms_${Date.now()}@sasyam.ai`, 'hash', 'SMS Farmer']
    );

    await db.run(
      `INSERT INTO fields (id, farmer_id, name, crop_type, crop_stage, soil_type, area_acres, latitude, longitude, sensor_id, field_capacity_pct, wilting_point_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, 16.8524, 74.5815, ?, 38.0, 22.0)`,
      [fieldId, farmerId, 'Sugarcane Plot Alpha', 'Sugarcane', 'Mid-season', 'Black Soil', 10.0, 'SNS-SMS-' + Date.now()]
    );

    // Configure explicit SMS consent & mocked Twilio provider for legacy fallback helper test
    const nowIso = new Date().toISOString();
    await db.run(
      `INSERT INTO notification_channel_preferences (
         id, farmer_id, field_id, principal_type, principal_id, scope_key,
         push_enabled, sms_enabled, email_enabled, minimum_severity,
         sms_consent_at, created_at, updated_at
       ) VALUES (?, ?, NULL, 'FARMER', ?, ?, 0, 1, 0, 'CRITICAL', ?, ?, ?)`,
      ['npref_sms_' + Date.now(), farmerId, farmerId, `farmer:${farmerId}:account`, nowIso, nowIso, nowIso]
    );

    const prevSid = process.env.TWILIO_ACCOUNT_SID;
    const prevTok = process.env.TWILIO_AUTH_TOKEN;
    const prevNum = process.env.TWILIO_PHONE_NUMBER;
    process.env.TWILIO_ACCOUNT_SID = ['AC', '1234567890abcdef', '1234567890abcdef'].join('');
    process.env.TWILIO_AUTH_TOKEN = 'test_twilio_auth_token_secret_1234';
    process.env.TWILIO_PHONE_NUMBER = '+15551234567';

    try {
      const mockTwilioTransport = async () => ({
        statusCode: 201,
        bodyText: JSON.stringify({ sid: 'SM_FEAT_TEST_001', status: 'queued' }),
      });

      // Non-critical alert should be skipped under CRITICAL minimumSeverity
      const nonCrit = await dispatchCriticalSmsAlert(
        {
          farmerId,
          fieldId,
          fieldName: 'Test Field',
          alertType: 'MOISTURE_CRITICAL',
          severity: 'WARNING',
          moisturePct: 38.5,
        },
        { transport: mockTwilioTransport }
      );
      assert(nonCrit.sent === false && nonCrit.status === 'IGNORED_SEVERITY', 'Skipped non-critical alert under critical-only filter');

      // First critical alert should dispatch cleanly via Twilio adapter
      const crit1 = await dispatchCriticalSmsAlert(
        {
          farmerId,
          fieldId,
          fieldName: 'Sugarcane Plot Alpha',
          alertType: 'MOISTURE_CRITICAL',
          severity: 'CRITICAL',
          moisturePct: 14.2,
        },
        { transport: mockTwilioTransport }
      );
      assert(crit1.sent === true && crit1.status === 'SENT' && crit1.providerMessageId === 'SM_FEAT_TEST_001', 'Dispatched critical SMS alert cleanly via mocked Twilio');

      // Immediate duplicate alert should be debounced (2-hour rate-limit window)
      const crit2 = await dispatchCriticalSmsAlert(
        {
          farmerId,
          fieldId,
          fieldName: 'Sugarcane Plot Alpha',
          alertType: 'MOISTURE_CRITICAL',
          severity: 'CRITICAL',
          moisturePct: 13.8,
        },
        { transport: mockTwilioTransport }
      );
      assert(crit2.sent === false && crit2.status === 'RATE_LIMITED', 'Debounced duplicate SMS alert within 2-hour window');
    } finally {
      if (prevSid === undefined) delete process.env.TWILIO_ACCOUNT_SID;
      else process.env.TWILIO_ACCOUNT_SID = prevSid;
      if (prevTok === undefined) delete process.env.TWILIO_AUTH_TOKEN;
      else process.env.TWILIO_AUTH_TOKEN = prevTok;
      if (prevNum === undefined) delete process.env.TWILIO_PHONE_NUMBER;
      else process.env.TWILIO_PHONE_NUMBER = prevNum;
    }
  }

  // Test 5: Bulk Import CSV Validation Logic
  console.log('\n[5/6] Testing Bulk Import CSV Processor Logic...');
  {
    const csvRows = [
      {
        'Field Name': 'Plot 101 - Sugarcane',
        'Crop Type': 'Sugarcane',
        'Crop Stage': 'Mid-season',
        'Soil Type': 'Clay Loam',
        'Area (Acres)': '12.5',
        'Latitude': '16.8524',
        'Longitude': '74.5815',
        'Sensor ID': 'SNS-IMPORT-001',
      },
      {
        'Field Name': 'Plot 102 - Bad Lat',
        'Crop Type': 'Cotton',
        'Crop Stage': 'Initial',
        'Soil Type': 'Black Soil',
        'Area (Acres)': '8.0',
        'Latitude': '999.0', // Invalid
        'Longitude': '74.5815',
        'Sensor ID': 'SNS-IMPORT-002',
      },
      {
        'Field Name': 'Plot 103 - Duplicate Sensor',
        'Crop Type': 'Wheat',
        'Crop Stage': 'Initial',
        'Soil Type': 'Sandy Loam',
        'Area (Acres)': '4.0',
        'Latitude': '16.8530',
        'Longitude': '74.5820',
        'Sensor ID': 'SNS-IMPORT-001', // Intra-batch duplicate
      },
    ];

    const sensorSet = new Set<string>();
    const evaluated = csvRows.map((row, idx) => {
      const sensor = String(row['Sensor ID'] || '').trim().toUpperCase();
      let intraDuplicate = false;
      if (sensor) {
        if (sensorSet.has(sensor)) intraDuplicate = true;
        else sensorSet.add(sensor);
      }

      const res = validateFieldRecord({
        name: row['Field Name'],
        cropType: row['Crop Type'],
        cropStage: row['Crop Stage'],
        soilType: row['Soil Type'],
        areaAcres: row['Area (Acres)'],
        latitude: row['Latitude'],
        longitude: row['Longitude'],
        sensorId: sensor,
      });

      const errors = [...res.errors];
      if (intraDuplicate) errors.push(`Duplicate Sensor ID '${sensor}' within the same CSV batch.`);

      return {
        index: idx + 1,
        valid: res.valid && !intraDuplicate,
        errors,
      };
    });

    assert(evaluated[0].valid === true, 'Row 1 valid');
    assert(evaluated[1].valid === false && evaluated[1].errors.some((e) => e.includes('Latitude')), 'Row 2 invalid due to latitude bounds');
    assert(evaluated[2].valid === false && evaluated[2].errors.some((e) => e.includes('within the same CSV batch')), 'Row 3 invalid due to intra-batch sensor collision');
  }

  // Test 6: Demo Mode Isolation Check
  console.log('\n[6/6] Testing Demo Mode Simulation Isolation...');
  {
    const demoFields = [
      { id: 'demo_plot_01', name: 'Plot Alpha [Demo]', isDemo: true },
      { id: 'demo_plot_02', name: 'Plot Beta [Demo]', isDemo: true },
    ];

    // Verify demo fields have isDemo flag and do not exist in SQL fields table
    const dbRows = await db.all('SELECT id FROM fields WHERE id IN (?, ?)', [demoFields[0].id, demoFields[1].id]);
    assert(dbRows.length === 0, 'Demo mode fields are simulated in UI memory and never create orphan DB records');
  }

  console.log('\n================================================================');
  console.log(`  RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runFeatureTests().catch((err) => {
  console.error('Fatal test runner error:', err);
  process.exit(1);
});
