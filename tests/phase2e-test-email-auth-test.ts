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

function makeRequest(
  url: string,
  options: { method?: string; token?: string; bearer?: string; body?: any } = {}
) {
  const { NextRequest } = require('next/server');
  const headers = new Headers();
  if (options.token) {
    headers.set('cookie', `sasyam_session=${options.token}`);
  }
  if (options.bearer) {
    headers.set('authorization', `Bearer ${options.bearer}`);
  }
  let rawBody: string | undefined;
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    rawBody = JSON.stringify(options.body);
  }
  return new NextRequest(url, {
    method: options.method || 'GET',
    headers,
    body: rawBody,
  });
}

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { getAuthenticatedFarmer, getStrictlyAuthenticatedFarmer } = await import('../lib/auth/farmer');
  const { suppressDestination, isDestinationSuppressed } = await import('../lib/notifications/suppressions');
  const settingsRoute = await import('../app/api/settings/notifications/route');

  await initDatabase();

  const futureExpiry = new Date(Date.now() + 3600_000).toISOString();
  const pastExpiry = new Date(Date.now() - 3600_000).toISOString();
  const nowIso = new Date().toISOString();

  // Ensure demo farmer (farmer_sethu / farmer_01) exists as seeded, and add consented non-demo farmers.
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
    ['frm_test_valid', 'valid_user', '+919800000101', 'valid.inbox@example.com', 'hash', 'Valid User']
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
    ['frm_test_bad_email', 'bad_email_user', '+919800000102', 'not-an-email', 'hash', 'Bad Email User']
  );
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email`,
    ['frm_test_suppressed', 'suppressed_user', '+919800000103', 'bounced.user@example.com', 'hash', 'Bounced User']
  );

  // Give demo farmer (farmer_sethu) email consent so demo fallback WOULD have sent if not blocked!
  const demoRow = await db.get<{ id: string }>('SELECT id FROM farmers WHERE username = ?', ['farmer_sethu']);
  assert.ok(demoRow?.id, 'Demo farmer_sethu exists');
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
      quiet_hours_enabled, timezone, email_consent_at, created_at, updated_at
    ) VALUES (?, ?, NULL, 'FARMER', ?, ?, 0, 0, 1, 'WARNING', 0, 0, 'Asia/Kolkata', ?, ?, ?)
    ON CONFLICT (scope_key) DO UPDATE SET email_enabled = 1, email_consent_at = EXCLUDED.email_consent_at`,
    ['npref_demo_test', demoRow!.id, demoRow!.id, `farmer:${demoRow!.id}:account`, nowIso, nowIso, nowIso]
  );

  // Valid user, bad-email user, and suppressed user all explicitly consented to Email
  for (const fid of ['frm_test_valid', 'frm_test_bad_email', 'frm_test_suppressed']) {
    await db.run(
      `INSERT INTO notification_channel_preferences (
        id, farmer_id, field_id, principal_type, principal_id, scope_key,
        push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
        quiet_hours_enabled, timezone, email_consent_at, created_at, updated_at
      ) VALUES (?, ?, NULL, 'FARMER', ?, ?, 0, 0, 1, 'WARNING', 0, 0, 'Asia/Kolkata', ?, ?, ?)
      ON CONFLICT (scope_key) DO UPDATE SET email_enabled = 1, email_consent_at = EXCLUDED.email_consent_at`,
      [`npref_${fid}`, fid, fid, `farmer:${fid}:account`, nowIso, nowIso, nowIso]
    );
  }

  // Sessions
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at) VALUES (?, ?, ?)`,
    ['tok_valid_inbox', 'frm_test_valid', futureExpiry]
  );
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at) VALUES (?, ?, ?)`,
    ['tok_expired_inbox', 'frm_test_valid', pastExpiry]
  );
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at) VALUES (?, ?, ?)`,
    ['tok_bad_email', 'frm_test_bad_email', futureExpiry]
  );
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at) VALUES (?, ?, ?)`,
    ['tok_suppressed', 'frm_test_suppressed', futureExpiry]
  );

  // Record existing SENDGRID_BOUNCE suppression on frm_test_suppressed
  await suppressDestination({
    channel: 'EMAIL',
    destination: 'bounced.user@example.com',
    reason: 'SENDGRID_BOUNCE',
    sourceProvider: 'sendgrid',
    sourceEvent: 'test_bounce_event',
  });

  // Ensure SendGrid config env is valid for mocked transport calls
  process.env.SENDGRID_API_KEY = 'SG.test_mock_key_value_for_tests_only';
  process.env.SENDGRID_FROM_EMAIL = 'alerts@sasyam.example.com';

  let sendGridFetchCalls = 0;
  let lastPayloadJson: any = null;
  const origFetch = globalThis.fetch;

  try {
    (globalThis as any).fetch = async (input: any, init: any) => {
      sendGridFetchCalls += 1;
      lastPayloadJson = init?.body ? JSON.parse(String(init.body)) : null;
      return new Response('', {
        status: 202,
        headers: { 'x-message-id': `sg_msg_${sendGridFetchCalls}` },
      });
    };

    console.log('\n[1/5] Demo fallback prevention & strict 401 on unauthenticated/expired requests...');
    {
      // Confirm demo fallback IS still enabled for legacy non-strict helper when REQUIRE_AUTH=false
      const unauthReq = makeRequest('http://localhost/api/settings/notifications', {
        method: 'POST',
        body: { sendTestEmail: true },
      });
      const fallbackFarmer = await getAuthenticatedFarmer(unauthReq);
      check(
        fallbackFarmer?.username === 'farmer_sethu',
        'Demo fallback still resolves farmer_sethu in non-strict helper'
      );

      const strictFarmer = await getStrictlyAuthenticatedFarmer(unauthReq);
      check(strictFarmer === null, 'getStrictlyAuthenticatedFarmer returns null when unauthenticated');

      const unauthRes = await settingsRoute.POST(unauthReq);
      const unauthJson = await unauthRes.json();
      check(unauthRes.status === 401, 'Unauthenticated sendTestEmail returns HTTP 401');
      check(unauthJson.success === false, 'Unauthenticated sendTestEmail sets success=false');
      check(sendGridFetchCalls === 0, 'Unauthenticated sendTestEmail never calls SendGrid');

      // Expired session token must also return 401 and never fall back to farmer_01
      const expiredRes = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          token: 'tok_expired_inbox',
          body: { sendTestEmail: true },
        })
      );
      check(expiredRes.status === 401, 'Expired session sendTestEmail returns HTTP 401 without demo fallback');
      check(sendGridFetchCalls === 0, 'Expired session never triggers SendGrid');

      // GET reveals authContext.isDemoFallback=true when unauthenticated, explicitSession=true when authenticated
      const getDemoRes = await settingsRoute.GET(
        makeRequest('http://localhost/api/settings/notifications', { method: 'GET' })
      );
      const getDemoJson = await getDemoRes.json();
      check(
        getDemoJson.data?.authContext?.explicitSession === false &&
          getDemoJson.data?.authContext?.isDemoFallback === true,
        'GET marks unauthenticated demo fallback explicitly in authContext'
      );
    }

    console.log('\n[2/5] Reject client recipient / farmerId overrides...');
    {
      const overrideEmailRes = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          token: 'tok_valid_inbox',
          body: { sendTestEmail: true, toEmail: 'attacker@example.com' },
        })
      );
      check(overrideEmailRes.status === 403, 'Client toEmail override rejected with 403');

      const overrideFarmerRes = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          token: 'tok_valid_inbox',
          body: { sendTestEmail: true, farmerId: demoRow!.id },
        })
      );
      check(overrideFarmerRes.status === 403, 'Client farmerId override rejected with 403');
      check(sendGridFetchCalls === 0, 'Rejected overrides never invoke SendGrid');
    }

    console.log('\n[3/5] Authenticated farmer delivery & masked UI recipient...');
    {
      const getAuthRes = await settingsRoute.GET(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'GET',
          token: 'tok_valid_inbox',
        })
      );
      const getAuthJson = await getAuthRes.json();
      check(
        getAuthJson.data?.authContext?.explicitSession === true &&
          getAuthJson.data?.authContext?.isDemoFallback === false &&
          getAuthJson.data?.contactSummary?.maskedEmail === 'v***@example.com',
        'Authenticated GET reports explicitSession=true and masked recipient email'
      );

      const okRes = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          bearer: 'tok_valid_inbox',
          body: { sendTestEmail: true },
        })
      );
      const okJson = await okRes.json();
      check(okRes.status === 200 && okJson.success === true, 'Authenticated farmer sendTestEmail succeeds (200)');
      check(sendGridFetchCalls === 1, 'Calls SendGrid exactly once');
      check(
        lastPayloadJson?.personalizations?.[0]?.to?.[0]?.email === 'valid.inbox@example.com',
        'Sends strictly to authenticated farmer email (not @sasyam.ai demo account)'
      );
      check(
        okJson.maskedRecipient === 'v***@example.com' &&
          !JSON.stringify(okJson).includes('valid.inbox@example.com'),
        'Response exposes only masked recipient email, never raw email address'
      );

      const deliveryRows = await db.all<any>(`SELECT id FROM notification_deliveries`);
      check(deliveryRows.length === 0, 'Test email remains separate from real notification_deliveries');
    }

    console.log('\n[4/5] Invalid account email handling...');
    {
      const badRes = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          token: 'tok_bad_email',
          body: { sendTestEmail: true },
        })
      );
      check(badRes.status === 400, 'Invalid account email returns HTTP 400');
      check(sendGridFetchCalls === 1, 'Invalid email does not call SendGrid');
    }

    console.log('\n[5/5] Existing SENDGRID_BOUNCE suppression preserved & never bypassed...');
    {
      const supRes = await settingsRoute.POST(
        makeRequest('http://localhost/api/settings/notifications', {
          method: 'POST',
          token: 'tok_suppressed',
          body: { sendTestEmail: true },
        })
      );
      const supJson = await supRes.json();
      check(
        supRes.status === 400 && String(supJson.error || '').toLowerCase().includes('suppressed'),
        'Suppressed recipient rejected with HTTP 400'
      );
      check(sendGridFetchCalls === 1, 'Suppressed recipient never calls SendGrid');

      const stillSuppressed = await isDestinationSuppressed('EMAIL', 'bounced.user@example.com');
      check(
        stillSuppressed.suppressed === true && stillSuppressed.reason === 'SENDGRID_BOUNCE',
        'Existing SENDGRID_BOUNCE suppression remains active and unaltered'
      );
    }
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function main() {
  if (process.env.SASYAM_TEST_EMAIL_AUTH_CHILD === '1') {
    await runCoreChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-test-email-auth-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_TEST_EMAIL_AUTH_CHILD: '1',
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
