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

function makeRequest(url: string, options: { token?: string; bearer?: string } = {}) {
  const { NextRequest } = require('next/server');
  const headers = new Headers();
  if (options.token) {
    headers.set('cookie', `sasyam_session=${options.token}`);
  }
  if (options.bearer) {
    headers.set('authorization', `Bearer ${options.bearer}`);
  }
  return new NextRequest(url, { method: 'GET', headers });
}

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { checkFieldAccess } = await import('../lib/auth/rbac');
  const exportRoute = await import('../app/api/reports/export/route');

  await initDatabase();

  const futureExpiry = new Date(Date.now() + 3600_000).toISOString();
  const pastExpiry = new Date(Date.now() - 3600_000).toISOString();

  // Seed Owners, Manager, Viewer, and Unrelated Farmer
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES ('frm_rep_o1', 'rep_owner_1', '+919811110001', 'owner1@example.com', 'h', 'Owner One')`
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES ('frm_rep_o2', 'rep_owner_2', '+919811110002', 'owner2@example.com', 'h', 'Owner Two')`
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES ('frm_rep_mgr', 'rep_manager', '+919811110003', 'mgr@example.com', 'h', 'Manager User')`
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES ('frm_rep_view', 'rep_viewer', '+919811110004', 'viewer@example.com', 'h', 'Viewer User')`
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_rep_1a', 'Owner1 North Plot', 'frm_rep_o1', 11.1, 77.1, 'Sugarcane', 'Grand Growth', 'Clay Loam', 4.5, 'SNS-REP-1A', 36, 18)`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_rep_1b', 'Owner1 South Plot', 'frm_rep_o1', 11.2, 77.2, 'Paddy', 'Vegetative', 'Loamy', 3.0, 'SNS-REP-1B', 34, 16)`
  );
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_rep_2a', 'Owner2 Private Plot', 'frm_rep_o2', 12.1, 78.1, 'Cotton', 'Flowering', 'Sandy Loam', 5.0, 'SNS-REP-2A', 24, 11)`
  );

  // Manager & Viewer only granted access to fld_rep_1a (NOT fld_rep_1b or fld_rep_2a)
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_rep_mgr', 'frm_rep_o1', '+919811110003', 'mgr@example.com', 'Manager User', 'MANAGER', '["fld_rep_1a"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_rep_view', 'frm_rep_o1', '+919811110004', 'viewer@example.com', 'Viewer User', 'VIEWER', '["fld_rep_1a"]', 'ACTIVE')`
  );

  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_rep_o1', 'frm_rep_o1', ?)`, [futureExpiry]);
  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_rep_o2', 'frm_rep_o2', ?)`, [futureExpiry]);
  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_rep_mgr', 'frm_rep_mgr', ?)`, [futureExpiry]);
  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_rep_view', 'frm_rep_view', ?)`, [futureExpiry]);
  await db.run(`INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_rep_exp', 'frm_rep_o1', ?)`, [pastExpiry]);

  console.log('\n[1/5] Strict authentication (no demo fallback) & parameter validation...');
  {
    const unauthRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&format=pdf')
    );
    check(unauthRes.status === 401, '1. Unauthenticated export returns HTTP 401 (no demo fallback)');

    const badTokRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&format=pdf', {
        token: 'nonexistent-session-token',
      })
    );
    check(badTokRes.status === 401, '2a. Invalid session token returns HTTP 401');

    const expTokRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&format=pdf', {
        token: 'tok_rep_exp',
      })
    );
    check(expTokRes.status === 401, '2b. Expired session token returns HTTP 401');

    const missingFieldRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?format=pdf', { token: 'tok_rep_o1' })
    );
    check(missingFieldRes.status === 400, 'Missing fieldId returns HTTP 400');

    const spoofOwnerRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_2a&farmerId=frm_rep_o2', {
        token: 'tok_rep_o1',
      })
    );
    check(spoofOwnerRes.status === 403, 'Client-supplied farmerId override returns HTTP 403');
  }

  console.log('\n[2/5] Field-level authorization (OWNER / MANAGER / VIEWER / Cross-farmer)...');
  {
    const crossFarmerRes = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_2a&format=json', {
        token: 'tok_rep_o1',
      })
    );
    check(crossFarmerRes.status === 403, '3a. Owner 1 accessing Owner 2 field receives HTTP 403');

    const o1Pdf = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=season&format=pdf', {
        token: 'tok_rep_o1',
      })
    );
    const o1PdfBuf = Buffer.from(await o1Pdf.arrayBuffer());
    check(
      o1Pdf.status === 200 &&
        o1Pdf.headers.get('content-type') === 'application/pdf' &&
        o1PdfBuf.toString('utf8', 0, 5) === '%PDF-',
      '4. Authorized OWNER exports accessible field PDF (200)'
    );

    const mgrAllowed = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=season&format=json', {
        token: 'tok_rep_mgr',
      })
    );
    const mgrJson = await mgrAllowed.json();
    check(
      mgrAllowed.status === 200 && mgrJson.data?.farmerName === 'Manager User',
      '5a. Authorized MANAGER exports permitted field with own identity'
    );

    const mgrDenied = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1b&format=json', {
        token: 'tok_rep_mgr',
      })
    );
    check(mgrDenied.status === 403, '5b. MANAGER cannot export unpermitted field (403)');

    const viewAllowed = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=season&format=json', {
        token: 'tok_rep_view',
      })
    );
    const viewJson = await viewAllowed.json();
    check(
      viewAllowed.status === 200 && viewJson.data?.farmerName === 'Viewer User',
      '6a. VIEWER can export permitted field under VIEW permission'
    );

    const viewDenied = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1b&format=pdf', {
        token: 'tok_rep_view',
      })
    );
    check(viewDenied.status === 403, '6b. VIEWER cannot export unpermitted field (403)');

    const viewOperateCheck = await checkFieldAccess('frm_rep_view', 'fld_rep_1a', 'OPERATE');
    const viewAdminCheck = await checkFieldAccess('frm_rep_view', 'fld_rep_1a', 'ADMIN');
    check(
      !viewOperateCheck.allowed && !viewAdminCheck.allowed,
      '6c. VIEWER remains blocked from OPERATE and ADMIN operations'
    );
  }

  console.log('\n[3/5] Cache isolation across farmers...');
  {
    // Owner 1 cached fld_rep_1a JSON -> Manager / Viewer must NOT receive Owner 1's cached farmerName
    const o1JsonFirst = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=week&format=json', {
        token: 'tok_rep_o1',
      })
    );
    const o1Data1 = await o1JsonFirst.json();
    check(
      o1JsonFirst.headers.get('x-report-cache') === 'MISS' && o1Data1.data?.farmerName === 'Owner One',
      '7a. Owner 1 populates own scoped cache (MISS)'
    );

    const o1JsonHit = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=week&format=json', {
        token: 'tok_rep_o1',
      })
    );
    check(
      o1JsonHit.headers.get('x-report-cache') === 'HIT' &&
        o1JsonHit.headers.get('cache-control') === 'private, no-store',
      '7b. Owner 1 hits own cache with private, no-store header'
    );

    const mgrSameField = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=week&format=json', {
        token: 'tok_rep_mgr',
      })
    );
    const mgrData = await mgrSameField.json();
    check(
      mgrSameField.headers.get('x-report-cache') === 'MISS' && mgrData.data?.farmerName === 'Manager User',
      '7c. Manager gets MISS and own farmerName (zero cache leak from Owner 1)'
    );

    // Owner 2 requesting Owner 1's already-cached field must still get 403
    const o2Blocked = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=week&format=pdf', {
        token: 'tok_rep_o2',
      })
    );
    check(o2Blocked.status === 403, '7d. Cached report cannot be read by unauthorized Owner 2 (403)');
  }

  console.log('\n[4/5] Cache isolation across field IDs...');
  {
    const res1a = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=month&format=json', {
        token: 'tok_rep_o1',
      })
    );
    const d1a = await res1a.json();

    const res1b = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1b&dateRange=month&format=json', {
        token: 'tok_rep_o1',
      })
    );
    const d1b = await res1b.json();

    check(
      res1b.headers.get('x-report-cache') === 'MISS' &&
        d1a.data?.fieldName === 'Owner1 North Plot' &&
        d1b.data?.fieldName === 'Owner1 South Plot' &&
        d1b.data?.cropType === 'Paddy',
      '8. Cache does not mix reports between Owner1 North Plot and Owner1 South Plot'
    );
  }

  console.log('\n[5/5] Cache isolation across date ranges and formats (PDF / Word / JSON)...');
  {
    const weekWord = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=week&format=word', {
        bearer: 'tok_rep_o1',
      })
    );
    const weekWordText = await weekWord.text();

    const monthWord = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=month&format=word', {
        bearer: 'tok_rep_o1',
      })
    );
    const monthWordText = await monthWord.text();

    const monthPdf = await exportRoute.GET(
      makeRequest('http://localhost/api/reports/export?fieldId=fld_rep_1a&dateRange=month&format=pdf', {
        bearer: 'tok_rep_o1',
      })
    );
    const monthPdfBuf = Buffer.from(await monthPdf.arrayBuffer());

    check(
      weekWord.status === 200 &&
        weekWord.headers.get('content-type') === 'application/msword' &&
        weekWordText.includes('Last 7 Days'),
      '9a. Word export returns week dateRange cleanly'
    );
    check(
      monthWord.status === 200 &&
        monthWord.headers.get('x-report-cache') === 'MISS' &&
        monthWordText.includes('Last 30 Days'),
      '9b. Different dateRange misses cache and reflects month label'
    );
    check(
      monthPdf.status === 200 &&
        monthPdf.headers.get('x-report-cache') === 'MISS' &&
        monthPdf.headers.get('content-type') === 'application/pdf' &&
        monthPdfBuf.toString('utf8', 0, 5) === '%PDF-',
      '9c. PDF format misses Word cache and returns binary PDF'
    );
  }
}

async function main() {
  if (process.env.SASYAM_PHASE_A1_CHILD === '1') {
    await runCoreChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a1-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A1_CHILD: '1',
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
