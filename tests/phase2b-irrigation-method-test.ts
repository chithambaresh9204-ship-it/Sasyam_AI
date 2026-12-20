import assert from 'assert';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { IRRIGATION_METHOD_IDS } from '../lib/agronomy/irrigation-methods';
import { recommendIrrigationMethod } from '../lib/agronomy/irrigation-method-recommender';
import { normalizeCropStage, validateFieldRecord } from '../lib/validation/field';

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

function testCropStageNormalization() {
  console.log('[1/4] Verifying crop stage normalization and field validation rules...');

  check(normalizeCropStage('Initial').storageStage === 'Initial', 'Canonical stage Initial preserved');
  check(normalizeCropStage('Development').storageStage === 'Development', 'Canonical stage Development preserved');
  check(normalizeCropStage('Mid-season').storageStage === 'Mid-season', 'Canonical stage Mid-season preserved');
  check(normalizeCropStage('Late-season').storageStage === 'Late-season', 'Canonical stage Late-season preserved');

  const veg = normalizeCropStage('Vegetative');
  check(veg.storageStage === 'Development' && veg.resolution === 'alias_normalized', 'Vegetative maps cleanly to Development');

  const flw = normalizeCropStage('Flowering');
  check(flw.storageStage === 'Mid-season' && flw.resolution === 'alias_normalized', 'Flowering maps cleanly to Mid-season');

  const grand = normalizeCropStage('Grand Growth');
  check(grand.storageStage === 'Mid-season' && grand.resolution === 'alias_normalized', 'Grand Growth maps cleanly to Mid-season');

  const missing = normalizeCropStage('');
  check(
    missing.faoStage === null && missing.resolution === 'missing' && Boolean(missing.warning),
    'Empty stage resolves with resolution=missing and faoStage=null + uncertainty warning'
  );

  const unknown = normalizeCropStage('Tillering Custom Stage');
  check(
    unknown.storageStage === 'Unknown' && unknown.resolution === 'unknown' && Boolean(unknown.warning),
    'Unknown non-empty stage resolves to Unknown with explicit warning (never coerced to Initial)'
  );

  // Copilot defaults & never auto-confirming
  const copilotValidation = validateFieldRecord({
    name: 'Copilot Field',
    latitude: 16.85,
    longitude: 74.58,
    cropType: 'Cotton',
    cropStage: 'Vegetative',
    soilType: 'Black Clay',
    areaAcres: 4.5,
    sensorId: 'SNS-COP-101',
    irrigationMethod: 'drip',
    irrigationMethodConfirmed: false,
  });

  check(copilotValidation.valid === true, 'Copilot payload with Vegetative & Black Clay validates cleanly');
  check(
    copilotValidation.normalizedData?.cropStage === 'Development',
    'Copilot Vegetative stage stored as Development'
  );
  check(
    copilotValidation.normalizedData?.soilType === 'Black Soil',
    'Copilot Black Clay soil alias resolved to Black Soil'
  );
  check(
    copilotValidation.normalizedData?.irrigationMethod === null &&
      copilotValidation.normalizedData?.irrigationMethodConfirmed === false,
    'Unconfirmed irrigationMethod is never auto-confirmed during validation'
  );
}

function testDeterministicRecommender() {
  console.log('[2/4] Verifying deterministic irrigation method recommendation engine...');

  const highValueSandy = recommendIrrigationMethod({
    cropType: 'Tomato',
    cropStage: 'Mid-season',
    soilType: 'Sandy',
    areaAcres: 2.5,
    latitude: 16.85,
    longitude: 74.58,
  });

  check(
    highValueSandy.evaluatedMethods.length === IRRIGATION_METHOD_IDS.length,
    'Evaluates all 6 canonical irrigation methods'
  );
  check(
    highValueSandy.recommendedMethodId === 'drip' || highValueSandy.recommendedMethodId === 'micro_sprinkler',
    `Tomato on Sandy soil selects high-efficiency localized method (got ${highValueSandy.recommendedMethodId})`
  );
  check(highValueSandy.isRuleBased === true, 'Marks output explicitly as rule-based');
  check(highValueSandy.reasons.length >= 2, 'Includes multi-factor reasons');
  check(highValueSandy.limitations.length >= 1, 'Includes explicit limitations/caveats');
  check(
    !/confidence\s*[:=]\s*\d+%/i.test(JSON.stringify(highValueSandy)),
    'Contains no fabricated confidence percentage'
  );
  check(
    highValueSandy.alternatives.length > 0 &&
      !highValueSandy.alternatives.some((alt) => alt.methodId === highValueSandy.recommendedMethodId),
    'Provides distinct alternative methods excluding top pick'
  );

  const paddyClay = recommendIrrigationMethod({
    cropType: 'Paddy',
    cropStage: 'Mid-season',
    soilType: 'Clay',
    areaAcres: 6.0,
    latitude: 16.85,
    longitude: 74.58,
  });
  check(paddyClay.recommendedMethodId === 'basin_flood', 'Paddy on Clay soil recommends basin_flood');

  const wheatCloseMargin = recommendIrrigationMethod({
    cropType: 'Wheat',
    cropStage: 'UnknownCustomStage',
    soilType: 'Loamy',
    areaAcres: 4.0,
    latitude: null,
    longitude: null,
  });

  check(
    wheatCloseMargin.missingInformationWarnings.some((w) => w.toLowerCase().includes('coordinates')),
    'Flags missing coordinates cleanly without crashing'
  );
  check(
    wheatCloseMargin.missingInformationWarnings.some((w) => w.toLowerCase().includes('stage')),
    'Flags missing/unknown crop stage without silent Initial coercion'
  );
  check(
    wheatCloseMargin.normalizedInputs.cropStageResolution === 'unknown' &&
      wheatCloseMargin.normalizedInputs.cropStageResolved === null,
    'Preserves Unknown stage classification in recommender result'
  );
  check(
    typeof wheatCloseMargin.uncertaintyNote === 'string' && wheatCloseMargin.uncertaintyNote.length > 15,
    'Emits transparent uncertainty note when uncertainty inputs or close ties exist'
  );
}

function testApiWorkflowsInIsolatedDb() {
  console.log('[3/4] Running isolated API route integration tests (auth, RBAC, CRUD, CSV, Copilot)...');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2b-'));
  const dbPath = path.join(tmpDir, 'phase2b_api.sqlite');

  const env = { ...process.env };
  delete env.DATABASE_URL;
  delete env.POSTGRES_URL;
  delete env.PGHOST;
  env.DATABASE_FILE = dbPath;
  env.REQUIRE_AUTH = 'true';

  const result = spawnSync('npx', ['tsx', path.resolve(process.cwd(), 'tests/phase2b-irrigation-method-test.ts'), '--api-child'], {
    cwd: process.cwd(),
    env,
    encoding: 'utf8',
    shell: process.platform === 'win32',
    timeout: 60000,
  });

  const combined = `${result.stdout || ''}\n${result.stderr || ''}`.trim();
  check(
    result.status === 0 && combined.includes('ALL_ISOLATED_API_CHECKS_PASSED'),
    'Isolated Next.js API route integration suite passed (auth, RBAC, CRUD, conflicts, CSV, Copilot)',
    combined
  );

  try {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  } catch {
    // best-effort temp cleanup
  }
}

async function runApiChildSuite() {
  const { NextRequest } = await import('next/server');
  const dbMod: any = await import('../lib/db');
  const initMod: any = await import('../lib/db/init');
  const recRoute: any = await import('../app/api/fields/recommend-method/route');
  const fieldsRoute: any = await import('../app/api/fields/route');
  const fieldDetailRoute: any = await import('../app/api/fields/[id]/route');
  const bulkRoute: any = await import('../app/api/fields/bulk-import/route');

  const db = dbMod.db || dbMod.default?.db;
  const initDatabase = initMod.initDatabase || initMod.default?.initDatabase;

  await initDatabase();

  // Seed OWNER, MANAGER, VIEWER, OUTSIDER and auth sessions
  const farmers = [
    ['f_owner', 'owner_user', '+919800000101', 'owner@sasyam.ai', 'Owner Farmer'],
    ['f_manager', 'manager_user', '+919800000102', 'manager@sasyam.ai', 'Manager User'],
    ['f_viewer', 'viewer_user', '+919800000103', 'viewer@sasyam.ai', 'Viewer User'],
    ['f_outsider', 'outsider_user', '+919800000104', 'outsider@sasyam.ai', 'Outsider User'],
  ];
  for (const [id, user, phone, email, name] of farmers) {
    await db.run(
      "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES (?, ?, ?, ?, 'hash', ?)",
      [id, user, phone, email, name]
    );
    await db.run(
      "INSERT INTO sessions (token, farmer_id, expires_at) VALUES (?, ?, datetime('now', '+7 days'))",
      ['tok_' + id, id]
    );
  }

  const makeReq = (url: string, method: string, body?: any, token?: string) => {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (token) headers['authorization'] = 'Bearer ' + token;
    return new NextRequest(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  };

  const beforeRecCount = await db.get('SELECT COUNT(*) as c FROM fields');

  // 1. POST /api/fields/recommend-method auth + validation + side-effect free
  const unauthRecRes = await recRoute.POST(
    makeReq('http://localhost/api/fields/recommend-method', 'POST', {
      cropType: 'Sugarcane',
      cropStage: 'Mid-season',
      soilType: 'Loamy',
      areaAcres: 5,
    })
  );
  assert.strictEqual(unauthRecRes.status, 401, 'Recommend endpoint rejects unauthenticated call when REQUIRE_AUTH=true');

  const badRecRes = await recRoute.POST(
    makeReq(
      'http://localhost/api/fields/recommend-method',
      'POST',
      { cropType: 'BananaNotSupported', soilType: 'Loamy', areaAcres: 5 },
      'tok_f_owner'
    )
  );
  assert.strictEqual(badRecRes.status, 400, 'Recommend endpoint rejects invalid cropType with 400');

  const validRecRes = await recRoute.POST(
    makeReq(
      'http://localhost/api/fields/recommend-method',
      'POST',
      { cropType: 'Sugarcane', cropStage: 'Grand Growth', soilType: 'Sandy Loam', areaAcres: 8.5, latitude: 16.85, longitude: 74.58 },
      'tok_f_owner'
    )
  );
  assert.strictEqual(validRecRes.status, 200, 'Recommend endpoint returns 200 for valid request');
  const recJson = await validRecRes.json();
  assert.strictEqual(recJson.data.evaluatedMethods.length, 6, 'Recommend endpoint returns all 6 evaluated methods');

  const afterRecCount = await db.get('SELECT COUNT(*) as c FROM fields');
  assert.strictEqual(Number(afterRecCount.c), Number(beforeRecCount.c), 'Recommend endpoint creates zero DB side effects');

  // 2. POST /api/fields: deferred confirmation vs confirmed AI vs confirmed alternative
  const deferredRes = await fieldsRoute.POST(
    makeReq(
      'http://localhost/api/fields',
      'POST',
      {
        name: 'Plot Deferred',
        sensorId: 'SNS-P2B-001',
        cropType: 'Sugarcane',
        cropStage: 'Mid-season',
        soilType: 'Sandy Loam',
        areaAcres: 8.5,
        latitude: 16.85,
        longitude: 74.58,
        irrigationMethodRecommendation: recJson.data.recommendedMethodId,
        irrigationMethod: recJson.data.recommendedMethodId,
        irrigationMethodConfirmed: false,
      },
      'tok_f_owner'
    )
  );
  assert.strictEqual(deferredRes.status, 201, 'Deferred confirmation field creation returns 201');
  const deferredJson = await deferredRes.json();
  assert.strictEqual(deferredJson.data.irrigation_method_recommendation, recJson.data.recommendedMethodId, 'Recommendation saved');
  assert.strictEqual(deferredJson.data.irrigation_method, null, 'Unconfirmed method stays NULL');
  assert.strictEqual(Boolean(deferredJson.data.irrigation_method_confirmed), false, 'Confirmation remains false');

  const altRes = await fieldsRoute.POST(
    makeReq(
      'http://localhost/api/fields',
      'POST',
      {
        name: 'Plot Alternative',
        sensorId: 'SNS-P2B-002',
        cropType: 'Sugarcane',
        cropStage: 'Mid-season',
        soilType: 'Sandy Loam',
        areaAcres: 5.0,
        latitude: 16.85,
        longitude: 74.58,
        irrigationMethodRecommendation: 'drip',
        irrigationMethod: 'sprinkler',
        irrigationMethodConfirmed: true,
      },
      'tok_f_owner'
    )
  );
  assert.strictEqual(altRes.status, 201, 'Alternative method creation returns 201');
  const altJson = await altRes.json();
  const altFieldId = altJson.data.id;
  assert.strictEqual(altJson.data.irrigation_method_recommendation, 'drip', 'Original AI recommendation preserved');
  assert.strictEqual(altJson.data.irrigation_method, 'sprinkler', 'Farmer alternative saved');
  assert.strictEqual(Boolean(altJson.data.irrigation_method_confirmed), true, 'Confirmed flag true');
  assert.strictEqual(altJson.data.irrigation_method_source, 'FARMER_SELECTED', 'Provenance reflects FARMER_SELECTED');

  // Delegate MANAGER and VIEWER to altFieldId
  await db.run(
    "INSERT INTO field_memberships (id, owner_id, member_name, member_email, member_phone, role, field_ids, status) VALUES ('m1', 'f_owner', 'Manager User', 'manager@sasyam.ai', '+919800000102', 'MANAGER', ?, 'ACTIVE')",
    [JSON.stringify([altFieldId])]
  );
  await db.run(
    "INSERT INTO field_memberships (id, owner_id, member_name, member_email, member_phone, role, field_ids, status) VALUES ('m2', 'f_owner', 'Viewer User', 'viewer@sasyam.ai', '+919800000103', 'VIEWER', ?, 'ACTIVE')",
    [JSON.stringify([altFieldId])]
  );

  // 3. RBAC enforcement on PATCH
  const viewerPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      { irrigationMethod: 'drip', irrigationMethodConfirmed: true },
      'tok_f_viewer'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(viewerPatch.status, 403, 'VIEWER blocked from editing field/method with 403');

  const outsiderPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      { irrigationMethod: 'drip', irrigationMethodConfirmed: true },
      'tok_f_outsider'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(outsiderPatch.status, 403, 'Non-member blocked with 403');

  const managerFlowPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      { flowRateLitersPerMinute: 450 },
      'tok_f_manager'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(managerFlowPatch.status, 403, 'MANAGER still restricted from flow rate (ADMIN-only)');

  // 4. Editing crop/soil preserves confirmed method & flags recommendationOutdated
  const cropEditRes = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      { cropType: 'Paddy', soilType: 'Clay' },
      'tok_f_owner'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(cropEditRes.status, 200, 'Crop/soil edit succeeds');
  const cropEditJson = await cropEditRes.json();
  assert.strictEqual(cropEditJson.data.irrigation_method, 'sprinkler', 'Confirmed method stays unchanged when crop/soil change');
  assert.strictEqual(Boolean(cropEditJson.data.irrigation_method_confirmed), true, 'Confirmation stays intact on crop/soil edit');
  assert.strictEqual(cropEditJson.recommendationOutdated, true, 'Reports recommendationOutdated=true');

  // 5. Updating recommendation ONLY does not overwrite confirmed method
  const recOnlyPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      {
        irrigationMethodRecommendation: 'basin_flood',
        expectedMethodUpdatedAt: cropEditJson.data.irrigation_method_updated_at,
      },
      'tok_f_manager'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(recOnlyPatch.status, 200, 'MANAGER can save updated recommendation');
  const recOnlyJson = await recOnlyPatch.json();
  assert.strictEqual(recOnlyJson.data.irrigation_method_recommendation, 'basin_flood', 'Updated recommendation persisted');
  assert.strictEqual(recOnlyJson.data.irrigation_method, 'sprinkler', 'Previous confirmed method still preserved');

  // 6. Stale timestamp / outdated context triggers 409 Conflict
  const staleTimestampPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      {
        irrigationMethod: 'basin_flood',
        irrigationMethodConfirmed: true,
        expectedMethodUpdatedAt: cropEditJson.data.irrigation_method_updated_at,
      },
      'tok_f_owner'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(staleTimestampPatch.status, 409, 'Stale expectedMethodUpdatedAt returns 409 Conflict');

  const staleContextPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      {
        irrigationMethod: 'basin_flood',
        irrigationMethodConfirmed: true,
        expectedMethodUpdatedAt: recOnlyJson.data.irrigation_method_updated_at,
        recommendationContext: { cropType: 'Sugarcane', cropStage: 'Mid-season', soilType: 'Sandy Loam', areaAcres: 5.0 },
      },
      'tok_f_owner'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(staleContextPatch.status, 409, 'Outdated recommendationContext returns 409 Conflict');

  // 7. Confirming AI recommendation sets AI_RECOMMENDED provenance cleanly
  const confirmAiPatch = await fieldDetailRoute.PATCH(
    makeReq(
      'http://localhost/api/fields/' + altFieldId,
      'PATCH',
      {
        irrigationMethod: 'basin_flood',
        irrigationMethodConfirmed: true,
        expectedMethodUpdatedAt: recOnlyJson.data.irrigation_method_updated_at,
        recommendationContext: { cropType: 'Paddy', cropStage: 'Mid-season', soilType: 'Clay', areaAcres: 5.0 },
      },
      'tok_f_owner'
    ),
    { params: { id: altFieldId } }
  );
  assert.strictEqual(confirmAiPatch.status, 200, 'Confirming matching AI recommendation succeeds');
  const confirmAiJson = await confirmAiPatch.json();
  assert.strictEqual(confirmAiJson.data.irrigation_method_source, 'AI_RECOMMENDED', 'Sets AI_RECOMMENDED when matching');

  // 8. Backward compatibility: CSV Bulk Import & Copilot intake & Legacy NULL row
  const templateCsv = fs.readFileSync(path.resolve(process.cwd(), 'public/templates/sasyam_fields_template.csv'), 'utf8');
  const csvLines = templateCsv.trim().split(/\r?\n/);
  const csvHeaders = csvLines[0].split(',');
  const parsedRows = csvLines.slice(1).map((line, idx) => {
    const vals = line.split(',');
    const obj: Record<string, string> = {};
    csvHeaders.forEach((h, i) => {
      obj[h] = vals[i];
    });
    obj.sensor_id = 'SNS-BLK-10' + (idx + 1);
    return obj;
  });

  const bulkRes = await bulkRoute.POST(
    makeReq(
      'http://localhost/api/fields/bulk-import',
      'POST',
      { rows: parsedRows, mode: 'commit' },
      'tok_f_owner'
    )
  );
  assert.strictEqual(bulkRes.status, 200, 'CSV template bulk-import commits cleanly');
  const bulkField = await db.get("SELECT * FROM fields WHERE sensor_id = 'SNS-BLK-101'");
  assert(bulkField, 'CSV imported row exists');
  assert.strictEqual(bulkField.crop_stage, 'Mid-season', 'CSV Grand Growth alias stored as Mid-season');
  assert.strictEqual(bulkField.irrigation_method, null, 'CSV field defaults irrigation_method to NULL');
  assert.strictEqual(Boolean(bulkField.irrigation_method_confirmed), false, 'CSV field defaults confirmed to FALSE');

  // Copilot payload
  const copilotRes = await fieldsRoute.POST(
    makeReq(
      'http://localhost/api/fields',
      'POST',
      {
        name: 'Copilot Maize Plot',
        latitude: 16.86,
        longitude: 74.59,
        cropType: 'Maize',
        cropStage: 'Vegetative',
        soilType: 'Black Clay',
        areaAcres: 3.0,
        sensorId: 'SNS-COP-202',
      },
      'tok_f_owner'
    )
  );
  assert.strictEqual(copilotRes.status, 201, 'Copilot registration succeeds');
  const copilotJson = await copilotRes.json();
  assert.strictEqual(copilotJson.data.crop_stage, 'Development', 'Copilot stage normalized cleanly');
  assert.strictEqual(copilotJson.data.soil_type, 'Black Soil', 'Copilot Black Clay normalized cleanly');
  assert.strictEqual(Boolean(copilotJson.data.irrigation_method_confirmed), false, 'Copilot registration leaves method unconfirmed');

  // Legacy NULL row readable
  await db.run(
    "INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct) VALUES ('field_legacy_p2b', 'Legacy Null Method', 'f_owner', 16.85, 74.58, 'Cotton', 'Development', 'Black Soil', 4.0, 'SNS-LEG-P2B', 42, 24)"
  );
  const legacyGet = await fieldDetailRoute.GET(
    makeReq('http://localhost/api/fields/field_legacy_p2b', 'GET', undefined, 'tok_f_owner'),
    { params: { id: 'field_legacy_p2b' } }
  );
  assert.strictEqual(legacyGet.status, 200, 'Legacy field row with NULL irrigation method loads cleanly via GET');

  console.log('ALL_ISOLATED_API_CHECKS_PASSED');
}

function testUiComponentStructure() {
  console.log('[4/4] Verifying Registration & Edit UI states and safeguards...');
  const panelSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'components/fields/IrrigationMethodPanel.tsx'),
    'utf8'
  );
  const pageSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/page.tsx'), 'utf8');

  check(
    panelSrc.includes("state === 'loading'") &&
      panelSrc.includes("state === 'error'") &&
      panelSrc.includes("state === 'ready'") &&
      panelSrc.includes('Retry') &&
      panelSrc.includes('Confirmation Required') &&
      panelSrc.includes('Alternative Selected') &&
      panelSrc.includes('never mark a method confirmed automatically'),
    'IrrigationMethodPanel renders loading, error/Retry, ready, alternative-selected, and confirmation-required states'
  );
  check(
    pageSrc.includes('Edit Field &amp; Method') &&
      pageSrc.includes('Save Field Details Only') &&
      pageSrc.includes('Confirm Irrigation Method') &&
      pageSrc.includes('handleFetchRegRecommendation') &&
      pageSrc.includes('handleFetchEditRecommendation'),
    'Dashboard wires Registration and Field Edit modals to recommend-method and PATCH handlers cleanly'
  );
}

function main() {
  if (process.argv.includes('--api-child')) {
    runApiChildSuite()
      .then(() => process.exit(0))
      .catch((err) => {
        console.error(err);
        process.exit(1);
      });
    return;
  }

  testCropStageNormalization();
  testDeterministicRecommender();
  testApiWorkflowsInIsolatedDb();
  testUiComponentStructure();

  console.log('\n======================================================');
  console.log(`PHASE 2B SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log('======================================================');
  assert.strictEqual(failed, 0, `${failed} verification check(s) failed`);
}

main();
