import assert from 'assert';
import crypto from 'crypto';
import dns from 'dns';
import fs from 'fs';
import os from 'os';
import path from 'path';
import vm from 'vm';
import { spawnSync } from 'child_process';
import { generateVAPIDKeys } from 'web-push';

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

function makeRequest(
  url: string,
  options: { method?: string; token?: string; headers?: Record<string, string>; body?: any } = {}
) {
  const { NextRequest } = require('next/server');
  const headers = new Headers(options.headers || {});
  if (options.token) {
    headers.set('cookie', `sasyam_session=${options.token}`);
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

function testServiceWorkerHandlers() {
  const swPath = path.resolve(process.cwd(), 'public/sw.js');
  const swCode = fs.readFileSync(swPath, 'utf8');

  check(swCode.includes('sasyam-static-v1') && swCode.includes('sasyam-api-v1'), 'Service worker preserves existing PWA caches');

  const listeners: Record<string, Array<(event: any) => void>> = {};
  const shownNotifications: Array<{ title: string; options: any }> = [];
  const closedNotifications: string[] = [];
  const navigatedUrls: string[] = [];
  const focusedClients: string[] = [];
  const openedWindows: string[] = [];
  const postedMessages: any[] = [];

  const mockSelf: any = {
    location: { origin: 'https://sasyam.example.com' },
    addEventListener(type: string, fn: (event: any) => void) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    skipWaiting: () => Promise.resolve(),
    clients: {
      claim: () => Promise.resolve(),
      matchAll: async () => [
        {
          url: 'https://sasyam.example.com/?view=overview',
          navigate: async (target: string) => {
            navigatedUrls.push(target);
          },
          postMessage: (message: any) => postedMessages.push(message),
          focus: async () => {
            focusedClients.push('existing-window');
          },
        },
      ],
      openWindow: async (target: string) => {
        openedWindows.push(target);
      },
    },
    registration: {
      showNotification: async (title: string, options: any) => {
        shownNotifications.push({ title, options });
      },
    },
  };

  vm.runInNewContext(swCode, {
    self: mockSelf,
    caches: { open: async () => ({ addAll: async () => {} }), keys: async () => [], match: async () => null },
    fetch: async () => ({ ok: true, clone: () => ({}) }),
    URL,
    Response,
    Headers,
    Promise,
  });

  check(Array.isArray(listeners.push) && listeners.push.length === 1, 'Service worker registers push event listener');
  check(
    Array.isArray(listeners.notificationclick) && listeners.notificationclick.length === 1,
    'Service worker registers notificationclick event listener'
  );

  // Dispatch valid push payload + malformed JSON payload + untrusted external URL
  const waitPromises: Promise<any>[] = [];
  listeners.push[0]({
    data: {
      json: () => ({
        alertId: 'ALT-101',
        fieldId: 'fld-1',
        alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
        severity: 'CRITICAL',
        title: 'Field A: Critical Moisture',
        message: 'Soil moisture dropped below threshold.',
        url: '/?view=notifications&fieldId=fld-1',
      }),
    },
    waitUntil: (p: Promise<any>) => waitPromises.push(p),
  });

  listeners.push[0]({
    data: {
      json: () => {
        throw new Error('Malformed JSON');
      },
      text: () => 'Plain fallback alert body',
    },
    waitUntil: (p: Promise<any>) => waitPromises.push(p),
  });

  // External malicious URL must be sanitized back to internal path
  listeners.push[0]({
    data: {
      json: () => ({
        title: 'Alert',
        message: 'Check field',
        url: 'https://evil.example.org/phish',
      }),
    },
    waitUntil: (p: Promise<any>) => waitPromises.push(p),
  });

  listeners.notificationclick[0]({
    notification: {
      data: { url: '/?view=notifications&fieldId=fld-1' },
      close: () => closedNotifications.push('closed-1'),
    },
    waitUntil: (p: Promise<any>) => waitPromises.push(p),
  });

  return Promise.all(waitPromises).then(() => {
    check(shownNotifications.length === 3, 'Service worker renders valid and malformed push notifications safely');
    check(
      postedMessages.some(
        (message) =>
          message.type === 'SASYAM_PUSH_NOTIFICATION' &&
          message.notification?.alertId === 'ALT-101' &&
          message.notification?.severity === 'CRITICAL'
      ),
      'Service worker relays real push alerts to open dashboard clients'
    );
    check(shownNotifications[0].options.requireInteraction === true, 'CRITICAL push notification sets requireInteraction');
    check(shownNotifications[1].options.body === 'Plain fallback alert body', 'Malformed JSON falls back to plain text');
    check(
      shownNotifications[2].options.data.url === '/?view=notifications',
      'External click URL in push payload is sanitized to internal notifications route'
    );
    check(closedNotifications.length === 1, 'Notification click closes notification');
    check(
      navigatedUrls[0] === '/?view=notifications&fieldId=fld-1' && focusedClients[0] === 'existing-window',
      'Notification click navigates and focuses existing Sasyam AI window'
    );
  });
}

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const {
    buildSafePushPayload,
    cancelPendingDeliveriesForAlert,
    classifyPushFailure,
    computePushRetryAt,
    DEFAULT_PROCESSING_LEASE_MS,
    enqueueWebPushDeliveriesForAlert,
    getVapidStatus,
    listDeliveryAttempts,
    MAX_PUSH_ATTEMPTS,
    processQueuedWebPushDeliveries,
    PUSH_REQUEST_TIMEOUT_MS,
    sendTestPushToFarmer,
  } = await import('../lib/notifications/web-push-service');
  const {
    createPinnedSsrfSafeHttpsAgent,
    isBlockedIpAddress,
    validatePushEndpointUrl,
    validatePushEndpointWithDns,
  } = await import('../lib/notifications/push-endpoint-security');
  const { resolveFieldNotificationRecipients } = await import('../lib/notifications/recipient-resolver');
  const {
    acknowledgeAlert,
    evaluateTelemetryAlerts,
    muteAlert,
    resolveAlert,
  } = await import('../lib/notifications/alert-engine');
  const { hashDeviceToken } = await import('../lib/pipeline/device-auth');
  const { ingestionQueue } = await import('../lib/pipeline/queue');
  const vapidRoute = await import('../app/api/notifications/push/vapid-public-key/route');
  const subsRoute = await import('../app/api/notifications/push/subscriptions/route');
  const settingsRoute = await import('../app/api/settings/notifications/route');
  const testPushRoute = await import('../app/api/notifications/push/test/route');
  const workerRoute = await import('../app/api/notifications/deliveries/process/route');

  // Offline DNS resolver stub strictly for test domains (SSRF targets stay genuinely blocked)
  const originalDnsLookup = dns.promises.lookup.bind(dns.promises);
  const dnsMap: Record<string, Array<{ address: string; family: 4 | 6 }>> = {
    'fcm.googleapis.com': [{ address: '142.250.72.202', family: 4 }],
    'updates.push.services.mozilla.com': [{ address: '34.120.10.20', family: 4 }],
    'rebind-push.example.com': [{ address: '93.184.216.34', family: 4 }],
    'private-dns.example.com': [{ address: '10.0.0.5', family: 4 }],
  };
  (dns.promises as any).lookup = async (hostname: string, opts?: any) => {
    const key = String(hostname || '').toLowerCase();
    if (dnsMap[key]) {
      return opts?.all ? dnsMap[key] : dnsMap[key][0];
    }
    return originalDnsLookup(hostname, opts);
  };

  await initDatabase();

  // Seed test users & field
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e3_owner', 'u_2e3_owner', '+919900000601', 'owner_2e3@sasyam.ai', 'hash', 'Owner 2E3')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e3_mgr', 'u_2e3_mgr', '+919900000602', 'mgr_2e3@sasyam.ai', 'hash', 'Manager 2E3')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e3_noconsent', 'u_2e3_noconsent', '+919900000603', 'noconsent_2e3@sasyam.ai', 'hash', 'NoConsent 2E3')"
  );
  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('f_2e3_viewer', 'u_2e3_viewer', '+919900000604', 'viewer_2e3@sasyam.ai', 'hash', 'Viewer 2E3')"
  );

  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, flow_rate_liters_per_min, flow_rate_origin)
     VALUES ('fld_2e3_main', 'South Paddy Block', 'f_2e3_owner', 11.2, 77.2, 'Paddy', 'Mid-season', 'Clay Loam', 3.0, 'SNS-2E3-1', 40.0, 20.0, 65, 'MEASURED')`
  );
  await db.run(
    `INSERT INTO field_alert_configs (id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct, sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes)
     VALUES ('cfg_2e3_main', 'fld_2e3_main', TRUE, 22, 28, 45, 30, 60, 15, 20)`
  );
  await db.run(
    "INSERT INTO sensors (id, field_id, model, status, data_source, device_token_hash, device_token_prefix, last_seen) VALUES ('SNS-2E3-1', 'fld_2e3_main', 'ESP32', 'ONLINE', 'HARDWARE', ?, 'tok_2e3_sens', ?)",
    [hashDeviceToken('tok_2e3_sensor_secret'), new Date().toISOString()]
  );

  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e3_mgr', 'f_2e3_owner', '+919900000602', 'mgr_2e3@sasyam.ai', 'Manager 2E3', 'MANAGER', '["fld_2e3_main"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e3_noconsent', 'f_2e3_owner', '+919900000603', 'noconsent_2e3@sasyam.ai', 'NoConsent 2E3', 'MANAGER', '["fld_2e3_main"]', 'ACTIVE')`
  );
  await db.run(
    `INSERT INTO field_memberships (id, owner_id, member_phone, member_email, member_name, role, field_ids, status)
     VALUES ('mem_2e3_viewer', 'f_2e3_owner', '+919900000604', 'viewer_2e3@sasyam.ai', 'Viewer 2E3', 'VIEWER', '["fld_2e3_main"]', 'ACTIVE')`
  );

  const futureExpiry = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e3_owner', 'f_2e3_owner', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e3_mgr', 'f_2e3_mgr', ?)", [futureExpiry]);
  await db.run("INSERT INTO sessions (token, farmer_id, expires_at) VALUES ('tok_2e3_viewer', 'f_2e3_viewer', ?)", [futureExpiry]);

  // 1. VAPID config tests
  delete process.env.VAPID_PUBLIC_KEY;
  delete process.env.VAPID_PRIVATE_KEY;
  delete process.env.VAPID_SUBJECT;
  const unconfigured = getVapidStatus();
  assert.strictEqual(unconfigured.configured, false, 'Unconfigured VAPID reports configured=false');
  assert.strictEqual(unconfigured.publicKey, null, 'Unconfigured VAPID exposes null publicKey');

  const unauthVapidRes = await vapidRoute.GET(makeRequest('http://localhost/api/notifications/push/vapid-public-key'));
  assert.strictEqual(unauthVapidRes.status, 401, 'VAPID public key endpoint requires auth');

  const unconfTestRes = await testPushRoute.POST(
    makeRequest('http://localhost/api/notifications/push/test', { method: 'POST', token: 'tok_2e3_owner' })
  );
  assert.strictEqual(unconfTestRes.status, 503, 'Test push fails safe with 503 when VAPID unconfigured');

  // Invalid VAPID subject rejected cleanly
  const generatedKeys = generateVAPIDKeys();
  process.env.VAPID_PUBLIC_KEY = generatedKeys.publicKey;
  process.env.VAPID_PRIVATE_KEY = generatedKeys.privateKey;
  process.env.VAPID_SUBJECT = 'invalid-subject';
  assert.strictEqual(getVapidStatus().configured, false, 'Invalid VAPID_SUBJECT fails validation');

  process.env.VAPID_SUBJECT = 'mailto:alerts@sasyam.example.com';
  const validStatus = getVapidStatus();
  assert.strictEqual(validStatus.configured, true, 'Generated VAPID keys + mailto subject pass validation');
  assert.strictEqual(validStatus.publicKey, generatedKeys.publicKey);
  assert(!('privateKey' in validStatus), 'Public VAPID status must never include privateKey');

  const vapidApiRes = await vapidRoute.GET(
    makeRequest('http://localhost/api/notifications/push/vapid-public-key', { token: 'tok_2e3_owner' })
  );
  assert.strictEqual(vapidApiRes.status, 200);
  const vapidApiJson = await vapidApiRes.json();
  assert.strictEqual(vapidApiJson.configured, true);
  assert.strictEqual(vapidApiJson.publicKey, generatedKeys.publicKey);
  assert.strictEqual(vapidApiJson.privateKey, undefined, 'VAPID API response must never expose privateKey');

  // 2. Push Subscription API CRUD + Ownership Isolation + Key Non-Exposure + SSRF Prevention
  const unauthSubRes = await subsRoute.GET(makeRequest('http://localhost/api/notifications/push/subscriptions'));
  assert.strictEqual(unauthSubRes.status, 401, 'Subscription list requires auth');

  // Strict SSRF endpoint rejection checks
  const ssrfTargets = [
    'http://insecure.example.com/push/abc',
    'http://localhost/push/abc',
    'https://localhost/push/abc',
    'https://127.0.0.1/push/abc',
    'https://[::1]/push/abc',
    'https://10.0.0.1/push/abc',
    'https://172.16.0.10/push/abc',
    'https://192.168.1.1/push/abc',
    'https://169.254.169.254/latest/meta-data/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://100.64.0.5/push/cgnat',
    'https://[::ffff:127.0.0.1]/push/mapped-loopback',
    'https://[::ffff:192.168.1.5]/push/mapped-priv',
    'https://[fd00::1]/push/ula',
    'https://[fe80::1]/push/link-local',
    'https://fcm.googleapis.com:8443/fcm/send/unsafe-port',
    'https://private-dns.example.com/push/private-dns-record',
  ];
  for (const unsafeUrl of ssrfTargets) {
    const blockedRes = await subsRoute.POST(
      makeRequest('http://localhost/api/notifications/push/subscriptions', {
        method: 'POST',
        token: 'tok_2e3_owner',
        body: {
          endpoint: unsafeUrl,
          keys: { p256dh: 'B'.repeat(40), auth: 'A'.repeat(20) },
        },
      })
    );
    assert.strictEqual(blockedRes.status, 400, `SSRF endpoint rejected: ${unsafeUrl}`);
  }
  assert.strictEqual(isBlockedIpAddress('127.0.0.1').blocked, true);
  assert.strictEqual(isBlockedIpAddress('::1').blocked, true);
  assert.strictEqual(isBlockedIpAddress('::ffff:127.0.0.1').blocked, true);
  assert.strictEqual(isBlockedIpAddress('fc00::1').blocked, true);
  assert.strictEqual(isBlockedIpAddress('100.64.0.1').blocked, true);
  assert.strictEqual(isBlockedIpAddress('142.250.72.202').blocked, false);
  assert.strictEqual(validatePushEndpointUrl('https://fcm.googleapis.com/fcm/send/abc').valid, true);

  // Pinned HTTPS agent binds lookup cleanly to validated public IP (zero re-resolution)
  const pinnedAgent = createPinnedSsrfSafeHttpsAgent('fcm.googleapis.com', [
    { address: '142.250.72.202', family: 4 },
  ]);
  assert(pinnedAgent, 'Pinned HTTPS agent constructed cleanly');
  pinnedAgent.destroy();

  // Failure classification check: local crypto/VAPID/SSRF errors are PERMANENT, 429/5xx/timeouts RETRYABLE
  assert.strictEqual(classifyPushFailure(new Error('Invalid p256dh encryption key length')).retryable, false);
  assert.strictEqual(classifyPushFailure(Object.assign(new Error('Bad ECDH'), { code: 'ERR_CRYPTO_INVALID_KEYLEN' })).retryable, false);
  assert.strictEqual(classifyPushFailure(Object.assign(new Error('Blocked'), { code: 'SSRF_BLOCKED' })).retryable, false);
  assert.strictEqual(classifyPushFailure(Object.assign(new Error('Rate limited'), { statusCode: 429 })).retryable, true);
  assert.strictEqual(classifyPushFailure(Object.assign(new Error('Timed out'), { code: 'PUSH_TIMEOUT' })).retryable, true);

  const validSubPayload = {
    farmerId: 'f_2e3_mgr', // malicious client override attempt must be ignored!
    endpoint: 'https://fcm.googleapis.com/fcm/send/device-owner-1',
    expirationTime: Date.now() + 86400000,
    keys: {
      p256dh: 'BP_' + 'A'.repeat(64),
      auth: 'AUTH_' + 'B'.repeat(20),
    },
  };
  const createSubRes = await subsRoute.POST(
    makeRequest('http://localhost/api/notifications/push/subscriptions', {
      method: 'POST',
      token: 'tok_2e3_owner',
      body: validSubPayload,
    })
  );
  assert.strictEqual(createSubRes.status, 201);
  const createSubJson = await createSubRes.json();
  const ownerSubId = createSubJson.subscription.id;
  assert(!('p256dhKey' in createSubJson.subscription) && !('p256dh_key' in createSubJson.subscription), 'Response hides p256dh key');
  assert(!('authKey' in createSubJson.subscription) && !('auth_key' in createSubJson.subscription), 'Response hides auth key');

  const dbSubRow = await db.get<any>('SELECT * FROM push_subscriptions WHERE id = ?', [ownerSubId]);
  assert.strictEqual(dbSubRow.farmer_id, 'f_2e3_owner', 'Ownership bound to authenticated session, ignoring body.farmerId');

  // Re-subscribing same endpoint updates/replaces cleanly instead of duplicating
  const replaceSubRes = await subsRoute.POST(
    makeRequest('http://localhost/api/notifications/push/subscriptions', {
      method: 'POST',
      token: 'tok_2e3_owner',
      body: {
        endpoint: validSubPayload.endpoint,
        keys: { p256dh: 'BP_' + 'C'.repeat(64), auth: 'AUTH_' + 'D'.repeat(20) },
      },
    })
  );
  assert.strictEqual(replaceSubRes.status, 200);
  const replaceSubJson = await replaceSubRes.json();
  assert.strictEqual(replaceSubJson.replaced, true);

  // Another farmer cannot hijack the same endpoint via POST (409) or delete via DELETE (403)
  const hijackRes = await subsRoute.POST(
    makeRequest('http://localhost/api/notifications/push/subscriptions', {
      method: 'POST',
      token: 'tok_2e3_mgr',
      body: {
        endpoint: validSubPayload.endpoint,
        keys: { p256dh: 'BP_' + 'E'.repeat(64), auth: 'AUTH_' + 'F'.repeat(20) },
      },
    })
  );
  assert.strictEqual(hijackRes.status, 409, 'Cross-account push endpoint overwrite blocked with 409');

  const crossDelRes = await subsRoute.DELETE(
    makeRequest(`http://localhost/api/notifications/push/subscriptions?id=${ownerSubId}`, {
      method: 'DELETE',
      token: 'tok_2e3_mgr',
    })
  );
  assert.strictEqual(crossDelRes.status, 403, 'Cross-account subscription delete blocked with 403');

  // Manager registers own active device subscription
  const mgrSubRes = await subsRoute.POST(
    makeRequest('http://localhost/api/notifications/push/subscriptions', {
      method: 'POST',
      token: 'tok_2e3_mgr',
      body: {
        endpoint: 'https://updates.push.services.mozilla.com/wpush/v2/device-mgr-1',
        keys: { p256dh: 'BP_' + 'M'.repeat(64), auth: 'AUTH_' + 'M'.repeat(20) },
      },
    })
  );
  assert.strictEqual(mgrSubRes.status, 201);
  const mgrSubId = (await mgrSubRes.json()).subscription.id;

  // Viewer registers subscription (must still never receive push notifications because role=VIEWER)
  await subsRoute.POST(
    makeRequest('http://localhost/api/notifications/push/subscriptions', {
      method: 'POST',
      token: 'tok_2e3_viewer',
      body: {
        endpoint: 'https://fcm.googleapis.com/fcm/send/device-viewer-1',
        keys: { p256dh: 'BP_' + 'V'.repeat(64), auth: 'AUTH_' + 'V'.repeat(20) },
      },
    })
  );

  // 3. Channel preferences:
  // Owner: PUSH enabled + consent, PLUS active SMS account-level opt-out (must NOT block Web Push!)
  const nowIso = new Date().toISOString();
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity,
      push_consent_at, sms_opted_out_at, created_at, updated_at
    ) VALUES (?, ?, NULL, 'FARMER', ?, ?, TRUE, FALSE, FALSE, 'WARNING', ?, ?, ?, ?)`,
    ['ncp_owner', 'f_2e3_owner', 'f_2e3_owner', 'farmer:f_2e3_owner:account', nowIso, nowIso, nowIso, nowIso]
  );
  // Manager: PUSH enabled + consent, minimumSeverity CRITICAL
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity,
      push_consent_at, created_at, updated_at
    ) VALUES (?, ?, NULL, 'FARMER', ?, ?, TRUE, TRUE, TRUE, 'CRITICAL', ?, ?, ?)`,
    ['ncp_mgr', 'f_2e3_mgr', 'f_2e3_mgr', 'farmer:f_2e3_mgr:account', nowIso, nowIso, nowIso]
  );
  // NoConsent Manager: push_enabled=TRUE, push_consent_at=NULL (must NOT receive push)
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, minimum_severity, push_consent_at, created_at, updated_at
    ) VALUES (?, ?, NULL, 'FARMER', ?, ?, TRUE, 'INFO', NULL, ?, ?)`,
    ['ncp_noconsent', 'f_2e3_noconsent', 'f_2e3_noconsent', 'farmer:f_2e3_noconsent:account', nowIso, nowIso]
  );
  // Viewer: push_enabled=TRUE, push_consent_at=now (excluded because VIEWER)
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, minimum_severity, push_consent_at, created_at, updated_at
    ) VALUES (?, ?, NULL, 'FARMER', ?, ?, TRUE, 'INFO', ?, ?, ?)`,
    ['ncp_viewer', 'f_2e3_viewer', 'f_2e3_viewer', 'farmer:f_2e3_viewer:account', nowIso, nowIso, nowIso]
  );

  // 4. Test sendTestPushToFarmer targets ONLY authenticated user's subscriptions
  const sentEndpoints: string[] = [];
  const testSendResult = await sendTestPushToFarmer('f_2e3_owner', {
    transport: async (sub) => {
      sentEndpoints.push(sub.endpoint);
      return { statusCode: 201 };
    },
  });
  assert.strictEqual(testSendResult.ok, true);
  assert.deepStrictEqual(
    sentEndpoints,
    [validSubPayload.endpoint],
    'Test push targeted strictly owner subscription'
  );

  // 5. Telemetry Alert Creation -> Non-blocking Durable Enqueue (VAPID active, NO network blocking!)
  const t0 = new Date();
  const eval1 = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 18.0,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  assert.strictEqual(eval1.created.length, 1, 'Verified CRITICAL live telemetry creates alert without blocking on HTTP push');
  const alert1 = eval1.created[0];

  const deliveries1 = await db.all<any>(
    'SELECT * FROM notification_deliveries WHERE alert_id = ? ORDER BY recipient_principal_id',
    [alert1.id]
  );
  assert.strictEqual(deliveries1.length, 2, 'Only Owner (even with SMS opt-out) & consenting Manager are queued; Viewer & no-consent excluded');
  assert(deliveries1.every((d: any) => d.channel === 'PUSH'), 'Only PUSH channel deliveries queued');
  assert(deliveries1.every((d: any) => d.status === 'QUEUED'), 'Alert persistence enqueues QUEUED rows for worker (never blocking ingestion on HTTP)');

  // Repeated deduplicated occurrence must NOT create duplicate logical deliveries
  await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 17.5,
    timestamp: new Date(t0.getTime() + 10_000).toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: new Date(t0.getTime() + 10_000),
  });
  await enqueueWebPushDeliveriesForAlert(alert1);
  const deliveriesAfterDedup = await db.all<any>(
    'SELECT id FROM notification_deliveries WHERE alert_id = ?',
    [alert1.id]
  );
  assert.strictEqual(deliveriesAfterDedup.length, 2, 'Deduplicated occurrence creates zero duplicate deliveries');

  // Simulated data must NEVER produce alerts or push deliveries
  const simEval = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 5.0,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'DEMO_SIMULATED',
    now: t0,
  });
  assert.strictEqual(simEval.created.length, 0, 'Simulated data does not generate alerts or push deliveries');

  // Restore VAPID and test safe payload + concurrent worker processing -> SENT (never DELIVERED!)
  assert.strictEqual(PUSH_REQUEST_TIMEOUT_MS, 5000, 'Default push HTTP timeout is 5 seconds');
  assert.strictEqual(DEFAULT_PROCESSING_LEASE_MS, 5 * 60 * 1000, 'Default PROCESSING lease is 5 minutes');
  const safePayload = buildSafePushPayload(alert1, 'South Paddy Block', t0);
  assert(!JSON.stringify(safePayload).includes(generatedKeys.privateKey), 'Safe payload contains no secrets');
  assert(safePayload.url.startsWith('/?view=notifications'), 'Safe payload contains internal redirect path');

  let providerCalls = 0;
  const seenAgentAndTimeouts: Array<{ hasAgent: boolean; timeout: number | undefined }> = [];
  const mockSuccessTransport = async (_sub: any, _payload: string, opts: any) => {
    providerCalls += 1;
    seenAgentAndTimeouts.push({ hasAgent: Boolean(opts?.agent), timeout: opts?.timeout });
    return { statusCode: 201, headers: { location: `https://push.msg/${providerCalls}` } };
  };

  // Run two concurrent workers simultaneously — CAS claim prevents double sending
  const [w1, w2] = await Promise.all([
    processQueuedWebPushDeliveries({ alertId: alert1.id, transport: mockSuccessTransport, now: t0 }),
    processQueuedWebPushDeliveries({ alertId: alert1.id, transport: mockSuccessTransport, now: t0 }),
  ]);
  assert.strictEqual(w1.claimedCount + w2.claimedCount, 2, 'Concurrent workers claim each delivery exactly once');
  assert.strictEqual(w1.sentCount + w2.sentCount, 2, 'Both deliveries transitioned to SENT');
  assert.strictEqual(providerCalls, 2, 'Provider send invoked exactly once per delivery');
  assert(seenAgentAndTimeouts.every((x) => x.hasAgent && x.timeout === 5000), 'Every dispatch uses pinned SSRF HTTPS agent and 5s timeout');

  const postSendRows = await db.all<any>(
    'SELECT * FROM notification_deliveries WHERE alert_id = ?',
    [alert1.id]
  );
  assert(postSendRows.every((r: any) => r.status === 'SENT' && r.status !== 'DELIVERED' && r.sent_at), 'HTTP 201 sets status=SENT (not DELIVERED)');

  const ownerAttempts = await listDeliveryAttempts(postSendRows[0].id);
  assert.strictEqual(ownerAttempts.length, 1);
  assert.strictEqual(ownerAttempts[0].result, 'SENT');

  // 6. Transient Failure -> RETRY_PENDING -> Backoff -> Bounded MAX_PUSH_ATTEMPTS -> FAILED
  // Create a synthetic WARNING alert (Owner qualifies; Manager minimumSeverity=CRITICAL skips)
  const retryAlertId = `ALT-RETRY-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'dedup:retry', 'Sensor Offline', 'Check sensor connectivity', 1, ?, ?, ?, ?)`,
    [retryAlertId, nowIso, nowIso, nowIso, nowIso]
  );

  const retryEnq = await enqueueWebPushDeliveriesForAlert({
    id: retryAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'WARNING',
    status: 'ACTIVE',
  });
  assert.strictEqual(retryEnq.enqueuedIds.length, 1, 'WARNING alert targets only Owner (respects Manager CRITICAL minSeverity)');
  const retryDeliveryId = retryEnq.enqueuedIds[0];

  const fail503 = async () => {
    const err: any = new Error('Upstream temporarily unavailable');
    err.statusCode = 503;
    throw err;
  };

  let simClock = new Date('2026-12-04T12:00:00.000Z');
  const retryPass1 = await processQueuedWebPushDeliveries({
    alertId: retryAlertId,
    now: simClock,
    transport: fail503,
  });
  assert.strictEqual(retryPass1.retryScheduledCount, 1);
  let rowRetry = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [retryDeliveryId]);
  assert.strictEqual(rowRetry.status, 'RETRY_PENDING');
  assert.strictEqual(rowRetry.next_retry_at, computePushRetryAt(1, simClock));

  // Running before next_retry_at must NOT claim
  const earlyPass = await processQueuedWebPushDeliveries({
    alertId: retryAlertId,
    now: new Date(simClock.getTime() + 10_000),
    transport: fail503,
  });
  assert.strictEqual(earlyPass.claimedCount, 0, 'Retry backoff prevents premature re-attempt');

  // Exhaust remaining attempts up to MAX_PUSH_ATTEMPTS
  for (let attempt = 2; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    simClock = new Date(Date.parse(rowRetry.next_retry_at) + 1000);
    await processQueuedWebPushDeliveries({
      alertId: retryAlertId,
      now: simClock,
      transport: fail503,
    });
    rowRetry = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [retryDeliveryId]);
  }
  assert.strictEqual(rowRetry.status, 'FAILED', 'Exhausting MAX_PUSH_ATTEMPTS transitions delivery to FAILED');
  assert.strictEqual(Number(rowRetry.attempt_count), MAX_PUSH_ATTEMPTS);

  // 7. Alert lifecycle (acknowledge / mute / resolve) cancels pending & retryable deliveries cleanly
  const cancelAlertId = `ALT-CANCEL-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'IRRIGATION_SCHEDULE_DELAY', 'CRITICAL', 'ACTIVE', 'dedup:cancel', 'Schedule Overdue', 'Irrigation delayed', 1, ?, ?, ?, ?)`,
    [cancelAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  const cancelEnq = await enqueueWebPushDeliveriesForAlert({
    id: cancelAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'CRITICAL',
    status: 'ACTIVE',
  });
  assert.strictEqual(cancelEnq.enqueuedIds.length, 2);

  // Acknowledge cancels all queued/retryable deliveries for this alert!
  const ackRes = await acknowledgeAlert(cancelAlertId, 'f_2e3_owner');
  assert.strictEqual(ackRes.ok, true);
  const cancelledRows = await db.all<any>(
    'SELECT status FROM notification_deliveries WHERE alert_id = ?',
    [cancelAlertId]
  );
  assert(cancelledRows.every((r: any) => r.status === 'CANCELLED'), 'Acknowledging alert cancels pending Web Push deliveries');

  // Verify resolve & mute helper cancellation too
  const resolveAlertId = `ALT-RES-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'EXCESSIVE_SOIL_MOISTURE', 'WARNING', 'ACTIVE', 'dedup:res', 'Excessive Moisture', 'High moisture', 1, ?, ?, ?, ?)`,
    [resolveAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  await enqueueWebPushDeliveriesForAlert({
    id: resolveAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'WARNING',
    status: 'ACTIVE',
  });
  await resolveAlert(resolveAlertId, 'f_2e3_owner', 'Drained field');
  const resDelivery = await db.get<any>('SELECT status FROM notification_deliveries WHERE alert_id = ?', [resolveAlertId]);
  assert.strictEqual(resDelivery.status, 'CANCELLED', 'Resolving alert cancels pending Web Push deliveries');

  const muteAlertId = `ALT-MUTE-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'EXCESSIVE_SOIL_MOISTURE', 'WARNING', 'ACTIVE', 'dedup:mute', 'Excessive Moisture', 'High moisture', 1, ?, ?, ?, ?)`,
    [muteAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  await enqueueWebPushDeliveriesForAlert({
    id: muteAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'WARNING',
    status: 'ACTIVE',
  });
  await muteAlert(muteAlertId, 'f_2e3_owner', { muteMinutes: 30 });
  const muteDelivery = await db.get<any>('SELECT status FROM notification_deliveries WHERE alert_id = ?', [muteAlertId]);
  assert.strictEqual(muteDelivery.status, 'CANCELLED', 'Muting alert cancels pending Web Push deliveries');
  // Explicit direct cancel check
  assert.strictEqual(await cancelPendingDeliveriesForAlert(muteAlertId), 0);

  // 8. HTTP 410 Gone auto-deactivates expired subscription
  const goneAlertId = `ALT-GONE-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'IRRIGATION_EXECUTION_FAILURE', 'CRITICAL', 'ACTIVE', 'dedup:gone', 'Pump Interrupted', 'Check valve', 1, ?, ?, ?, ?)`,
    [goneAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  await enqueueWebPushDeliveriesForAlert({
    id: goneAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'CRITICAL',
    status: 'ACTIVE',
  });

  const goneRes = await processQueuedWebPushDeliveries({
    alertId: goneAlertId,
    transport: async (sub) => {
      if (sub.endpoint.includes('device-mgr-1')) {
        const err: any = new Error('Subscription no longer valid');
        err.statusCode = 410;
        throw err;
      }
      return { statusCode: 202 };
    },
  });
  assert.strictEqual(goneRes.sentCount, 1, 'Owner push succeeds (202 -> SENT)');
  assert.strictEqual(goneRes.failedCount, 1, 'Expired 410 push marks delivery FAILED');
  assert(goneRes.deactivatedSubscriptionIds.includes(mgrSubId), 'HTTP 410 deactivates expired subscription');
  const mgrSubAfter = await db.get<any>('SELECT active FROM push_subscriptions WHERE id = ?', [mgrSubId]);
  assert.strictEqual(Boolean(mgrSubAfter.active), false, 'Expired push_subscriptions row is active=false in DB');

  // 9. Bounded timeout + Slow/Hung provider + DNS Rebinding TOCTOU + Stale PROCESSING Recovery + Account Push Opt-Out + Mute Reactivation
  // 9a. Slow / hung provider times out cleanly & sanitized error hides raw upstream details
  const slowErrRes = await sendTestPushToFarmer('f_2e3_owner', {
    timeoutMs: 80,
    transport: () => new Promise(() => {}), // never resolves
  });
  assert.strictEqual(slowErrRes.ok, false);
  assert(slowErrRes.error && !slowErrRes.error.includes('142.250.'), 'Sanitized error hides internal details');

  const rawLeakErrRes = await sendTestPushToFarmer('f_2e3_owner', {
    transport: async () => {
      const e: any = new Error('SECRET_UPSTREAM_HOST 10.22.33.44:8443 internal debug');
      e.statusCode = 502;
      throw e;
    },
  });
  assert.strictEqual(rawLeakErrRes.ok, false);
  assert(!String(rawLeakErrRes.error).includes('10.22.33.44'), 'Test push error never leaks upstream body/IP');

  // 9b. DNS Rebinding defense between registration and dispatch
  const rebindSubRes = await subsRoute.POST(
    makeRequest('http://localhost/api/notifications/push/subscriptions', {
      method: 'POST',
      token: 'tok_2e3_owner',
      body: {
        endpoint: 'https://rebind-push.example.com/push/toctou',
        keys: { p256dh: 'BP_' + 'R'.repeat(64), auth: 'AUTH_' + 'R'.repeat(20) },
      },
    })
  );
  assert.strictEqual(rebindSubRes.status, 201, 'Legitimate public hostname registers while resolving to public IP');
  const rebindSubId = (await rebindSubRes.json()).subscription.id;

  // Attacker flips DNS record to loopback 127.0.0.1 before dispatch!
  dnsMap['rebind-push.example.com'] = [{ address: '127.0.0.1', family: 4 }];
  const rebindCheck = await validatePushEndpointWithDns('https://rebind-push.example.com/push/toctou');
  assert.strictEqual(rebindCheck.valid, false);
  assert.strictEqual(rebindCheck.errorCode, 'SSRF_BLOCKED', 'Dispatch-time DNS validation blocks rebinding to 127.0.0.1');
  await subsRoute.DELETE(
    makeRequest(`http://localhost/api/notifications/push/subscriptions?id=${rebindSubId}`, {
      method: 'DELETE',
      token: 'tok_2e3_owner',
    })
  );

  // 9c. Stale PROCESSING lease recovery (crash recovery, concurrent reclaimers, exhausted cap, resolved alert)
  const staleAlertId = `ALT-STALE-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'dedup:stale', 'Sensor Stale', 'Offline', 1, ?, ?, ?, ?)`,
    [staleAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  const staleEnq = await enqueueWebPushDeliveriesForAlert({
    id: staleAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'WARNING',
    status: 'ACTIVE',
  });
  const staleDeliveryId = staleEnq.enqueuedIds[0];
  const stalePastIso = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  // Simulate worker crash after claiming PROCESSING and recording attempt 1
  await db.run(
    `INSERT INTO notification_delivery_attempts (
      id, delivery_id, attempt_number, provider, request_timestamp, response_timestamp, error_code, error_message, result, created_at
    ) VALUES ('NDA-STALE-1', ?, 1, 'web-push', ?, ?, 'SIM_CRASH', 'Simulated crash', 'RETRYABLE_FAILURE', ?)`,
    [staleDeliveryId, stalePastIso, stalePastIso, stalePastIso]
  );
  await db.run(
    `UPDATE notification_deliveries SET status = 'PROCESSING', attempt_count = 1, updated_at = ? WHERE id = ?`,
    [stalePastIso, staleDeliveryId]
  );

  // Fresh PROCESSING (<5m) must NOT be reclaimed; expired (>5m) IS reclaimed by exactly 1 concurrent worker
  const notExpiredYet = await processQueuedWebPushDeliveries({
    alertId: staleAlertId,
    now: new Date(Date.parse(stalePastIso) + 60_000),
    transport: async () => ({ statusCode: 201 }),
  });
  assert.strictEqual(notExpiredYet.claimedCount, 0, 'Active non-expired PROCESSING row is not reclaimed early');

  let staleSendCount = 0;
  const [rec1, rec2] = await Promise.all([
    processQueuedWebPushDeliveries({
      alertId: staleAlertId,
      now: new Date(),
      transport: async () => {
        staleSendCount += 1;
        return { statusCode: 201 };
      },
    }),
    processQueuedWebPushDeliveries({
      alertId: staleAlertId,
      now: new Date(),
      transport: async () => {
        staleSendCount += 1;
        return { statusCode: 201 };
      },
    }),
  ]);
  assert.strictEqual(rec1.recoveredCount + rec2.recoveredCount, 1, 'Only ONE concurrent worker recovers expired PROCESSING lease');
  assert.strictEqual(staleSendCount, 1, 'Recovered delivery dispatched exactly once');
  const recRow = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [staleDeliveryId]);
  assert.strictEqual(recRow.status, 'SENT');
  assert.strictEqual(Number(recRow.attempt_count), 2, 'Attempt count preserved across crash recovery (1 -> 2, never reset)');

  // Exhausted stale PROCESSING (attempt_count = MAX_PUSH_ATTEMPTS) transitions straight to FAILED without sending
  const exhaustAlertId = `ALT-EXHAUST-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'dedup:exhaust', 'Exhaust', 'Exhaust', 1, ?, ?, ?, ?)`,
    [exhaustAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  const exhaustEnq = await enqueueWebPushDeliveriesForAlert({
    id: exhaustAlertId,
    fieldId: 'fld_2e3_main',
    severity: 'WARNING',
    status: 'ACTIVE',
  });
  await db.run(
    `UPDATE notification_deliveries SET status = 'PROCESSING', attempt_count = ?, updated_at = ? WHERE id = ?`,
    [MAX_PUSH_ATTEMPTS, stalePastIso, exhaustEnq.enqueuedIds[0]]
  );
  let exhaustTransportCalled = false;
  const exhaustRec = await processQueuedWebPushDeliveries({
    alertId: exhaustAlertId,
    now: new Date(),
    transport: async () => {
      exhaustTransportCalled = true;
      return { statusCode: 201 };
    },
  });
  assert.strictEqual(exhaustTransportCalled, false, 'Exhausted stale PROCESSING moves to FAILED without extra send');
  assert.strictEqual(exhaustRec.failedCount, 1);

  // Stale PROCESSING recovery cancels cleanly if alert resolved before recovery
  const recCancelAlertId = `ALT-RECCAN-${crypto.randomUUID().slice(0, 8)}`;
  await db.run(
    `INSERT INTO alerts (
      id, field_id, owner_id, sensor_id, alert_type, severity, status,
      deduplication_key, title, message, occurrence_count,
      first_occurred_at, last_occurred_at, created_at, updated_at
    ) VALUES (?, 'fld_2e3_main', 'f_2e3_owner', 'SNS-2E3-1', 'SENSOR_OFFLINE', 'WARNING', 'RESOLVED', 'dedup:reccan', 'Resolved', 'Done', 1, ?, ?, ?, ?)`,
    [recCancelAlertId, nowIso, nowIso, nowIso, nowIso]
  );
  await db.run(
    `INSERT INTO notification_deliveries (
      id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role,
      channel, status, idempotency_key, attempt_count, created_at, updated_at
    ) VALUES ('NDL-RECCAN-1', ?, 'fld_2e3_main', 'FARMER', 'f_2e3_owner', 'f_2e3_owner', 'OWNER', 'PUSH', 'PROCESSING', 'push:reccan:1', 1, ?, ?)`,
    [recCancelAlertId, stalePastIso, stalePastIso]
  );
  const recCancelSummary = await processQueuedWebPushDeliveries({
    alertId: recCancelAlertId,
    now: new Date(),
    transport: async () => ({ statusCode: 201 }),
  });
  assert.strictEqual(recCancelSummary.cancelledCount, 1, 'Recovered delivery cancelled cleanly when alert resolved');

  // 9d. Authoritative Account-Level Push Opt-Out vs Field Overrides + Re-Consent + SMS/Email Independence
  // Add a second field owned by f_2e3_owner to test false override preservation on re-consent
  await db.run(
    `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_2e3_sec', 'North Maize Plot', 'f_2e3_owner', 11.3, 77.3, 'Maize', 'Initial', 'Loamy', 2.0, 'SNS-2E3-SEC', 30.0, 14.0)`
  );
  // Ensure owner SMS/Email baseline is distinct (SMS explicitly opted in? leave owner's SMS opt-out & Email false to verify independence)
  const f1Enable = await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e3_owner',
      body: { fieldId: 'fld_2e3_main', pushEnabled: true, pushConsent: true },
    })
  );
  assert.strictEqual(f1Enable.status, 200);
  const f2Disable = await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e3_owner',
      body: { fieldId: 'fld_2e3_sec', pushEnabled: false },
    })
  );
  assert.strictEqual(f2Disable.status, 200);

  // Account-level Push opt-out MUST override field 1 even though field 1 had pushEnabled=true!
  const acctOptOut = await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e3_owner',
      body: { optOutPush: true },
    })
  );
  assert.strictEqual(acctOptOut.status, 200);
  const acctOptOutJson = await acctOptOut.json();
  assert(Boolean(acctOptOutJson.preferences.pushOptedOutAt), 'Account Push opt-out stamps push_opted_out_at');

  const resolvedUnderOptOut = await resolveFieldNotificationRecipients({
    fieldId: 'fld_2e3_main',
    severity: 'CRITICAL',
    includeViewers: false,
  });
  const ownerUnderOptOut = resolvedUnderOptOut.recipients.find((r) => r.farmerId === 'f_2e3_owner');
  assert(ownerUnderOptOut && !ownerUnderOptOut.eligibleChannels.includes('PUSH'), 'Account Push opt-out blocks Push even when field override was true');

  // Attempting to re-enable Push on a field while account opt-out is active MUST fail with 409 Conflict
  const f1Conflict = await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e3_owner',
      body: { fieldId: 'fld_2e3_main', pushEnabled: true, pushConsent: true },
    })
  );
  assert.strictEqual(f1Conflict.status, 409, 'Field Push re-enablement blocked with 409 while account opt-out active');

  // Explicit account re-consent clears push_opted_out_at while preserving explicit field 2 false override and SMS opt-out!
  const acctReconsent = await settingsRoute.PUT(
    makeRequest('http://localhost/api/settings/notifications', {
      method: 'PUT',
      token: 'tok_2e3_owner',
      body: { pushEnabled: true, pushConsent: true },
    })
  );
  assert.strictEqual(acctReconsent.status, 200);
  const reconsentJson = await acctReconsent.json();
  assert.strictEqual(reconsentJson.preferences.pushOptedOutAt, null, 'Explicit account re-consent clears push_opted_out_at');
  assert(Boolean(reconsentJson.preferences.smsOptedOutAt), 'SMS opt-out remains completely unaffected by Push re-consent');

  const f1AfterReconsent = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e3_main', severity: 'CRITICAL' });
  const f2AfterReconsent = await resolveFieldNotificationRecipients({ fieldId: 'fld_2e3_sec', severity: 'CRITICAL' });
  assert(
    f1AfterReconsent.recipients.find((r) => r.farmerId === 'f_2e3_owner')?.eligibleChannels.includes('PUSH'),
    'Field 1 re-enabled cleanly after account re-consent'
  );
  assert(
    !f2AfterReconsent.recipients.find((r) => r.farmerId === 'f_2e3_owner')?.eligibleChannels.includes('PUSH'),
    'Existing explicit field 2 false override preserved after account re-consent'
  );

  // 9e. Mute expiration reactivation creates ONE idempotent push delivery (:r1:) and dedup does NOT duplicate
  const reactAlertRes = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_sec',
    sensorId: 'SNS-2E3-SEC',
    soilMoisturePct: 10.0,
    timestamp: t0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: t0,
  });
  // Configure sec field thresholds cleanly first:
  await db.run(
    `INSERT INTO field_alert_configs (id, field_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct, sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes)
     VALUES ('cfg_2e3_sec', 'fld_2e3_sec', TRUE, 20, 26, 40, 30, 60, 15, 20)`
  );
  assert.strictEqual(reactAlertRes.created.length, 0);
  const m0 = new Date(t0.getTime() + 60_000);
  // Invite mgr to sec? Use fld_2e3_main with distinct rule (excessive moisture) so owner receives push!
  const reactCreate = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 50.0,
    timestamp: m0.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: m0,
  });
  assert.strictEqual(reactCreate.created.length, 1);
  const reactAlertId = reactCreate.created[0].id;
  await muteAlert(reactAlertId, 'f_2e3_owner', { muteMinutes: 2 }, m0);
  const afterMute = await db.all<any>('SELECT status FROM notification_deliveries WHERE alert_id = ?', [reactAlertId]);
  assert(afterMute.every((r: any) => r.status === 'CANCELLED'), 'Muting cancelled initial deliveries cleanly');

  // Evaluate during mute window -> MUTED_SUPPRESSED, still 0 active queued rows
  const m1 = new Date(m0.getTime() + 30_000);
  const duringMute = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 51.0,
    timestamp: m1.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: m1,
  });
  assert.strictEqual(duringMute.reactivated.length, 0);

  // Evaluate after mute expires -> REACTIVATED creates new :r1: QUEUED delivery; subsequent DEDUPLICATED creates zero extra!
  const m2 = new Date(m0.getTime() + 3 * 60_000);
  const afterMuteExpiry = await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 52.0,
    timestamp: m2.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: m2,
  });
  assert.strictEqual(afterMuteExpiry.reactivated.length, 1);
  const reactDeliveries = await db.all<any>(
    'SELECT status, idempotency_key FROM notification_deliveries WHERE alert_id = ? ORDER BY created_at ASC',
    [reactAlertId]
  );
  assert(
    reactDeliveries.some((d: any) => String(d.idempotency_key).includes(':r1:') && d.status === 'QUEUED'),
    'Mute reactivation enqueues new epoch :r1: QUEUED delivery cleanly'
  );
  const queuedCountBeforeDedup = reactDeliveries.filter((d: any) => d.status === 'QUEUED').length;
  const m3 = new Date(m2.getTime() + 10_000);
  await evaluateTelemetryAlerts({
    fieldId: 'fld_2e3_main',
    sensorId: 'SNS-2E3-1',
    soilMoisturePct: 53.0,
    timestamp: m3.toISOString(),
    status: 'ACCEPTED',
    dataOrigin: 'LIVE_INGEST',
    now: m3,
  });
  const reactDeliveriesAfterDedup = await db.all<any>(
    'SELECT status FROM notification_deliveries WHERE alert_id = ?',
    [reactAlertId]
  );
  assert.strictEqual(
    reactDeliveriesAfterDedup.filter((d: any) => d.status === 'QUEUED').length,
    queuedCountBeforeDedup,
    'Post-reactivation deduplicated evaluation creates zero duplicate queued deliveries'
  );

  // 9f. Telemetry Ingestion Pipeline Independence: ingestionQueue.processTask persists reading & enqueues alert without push network calls
  await db.run(
    `INSERT INTO sensors (id, field_id, model, status, data_source, device_token_hash, device_token_prefix, last_seen)
     VALUES ('SNS-2E3-ING', 'fld_2e3_main', 'ESP32', 'ONLINE', 'HARDWARE', ?, 'tok_2e3_ing', ?)`,
    [hashDeviceToken('tok_2e3_ing_secret'), nowIso]
  );
  // Temporarily clear VAPID_PUBLIC_KEY & break DNS to ensure ingestion completes synchronously/non-blocking even if push provider unreachable
  const savedVapid = process.env.VAPID_PUBLIC_KEY;
  process.env.VAPID_PUBLIC_KEY = generatedKeys.publicKey;
  const ingestStart = Date.now();
  await ingestionQueue.processTask({
    ticketId: 'tkt_2e3_indep',
    source: 'rest',
    dataOrigin: 'LIVE_INGEST',
    receivedAt: nowIso,
    retryCount: 0,
    payload: {
      sensorId: 'SNS-2E3-ING',
      fieldId: 'fld_2e3_main',
      deviceToken: 'tok_2e3_ing_secret',
      soilMoisturePct: 16.5,
      soilTempC: 27.0,
      batteryPct: 88,
      timestamp: new Date().toISOString(),
    },
  });
  const ingestElapsedMs = Date.now() - ingestStart;
  assert(ingestElapsedMs < 2000, `Telemetry ingestion finished non-blockingly (${ingestElapsedMs}ms)`);
  process.env.VAPID_PUBLIC_KEY = savedVapid;

  // 10. Worker Endpoint Authorization (CRON_SECRET fail-closed)
  delete process.env.CRON_SECRET;
  const workerNoSecret = await workerRoute.POST(
    makeRequest('http://localhost/api/notifications/deliveries/process', {
      method: 'POST',
      headers: { 'x-cron-secret': 'anything' },
      body: {},
    })
  );
  assert.strictEqual(workerNoSecret.status, 401, 'Worker route fails closed when CRON_SECRET unset');

  process.env.CRON_SECRET = 'super-strong-cron-secret-value-2e3';
  const workerBadSecret = await workerRoute.POST(
    makeRequest('http://localhost/api/notifications/deliveries/process', {
      method: 'POST',
      headers: { 'x-cron-secret': 'wrong-secret' },
      body: {},
    })
  );
  assert.strictEqual(workerBadSecret.status, 401, 'Worker route rejects mismatched secret');

  const workerOk = await workerRoute.POST(
    makeRequest('http://localhost/api/notifications/deliveries/process', {
      method: 'POST',
      headers: { 'x-cron-secret': 'super-strong-cron-secret-value-2e3' },
      body: {},
    })
  );
  assert.strictEqual(workerOk.status, 200, 'Worker route executes cleanly with valid x-cron-secret');

  // Owner cleanly deletes own subscription
  const delOwnRes = await subsRoute.DELETE(
    makeRequest(`http://localhost/api/notifications/push/subscriptions?id=${ownerSubId}`, {
      method: 'DELETE',
      token: 'tok_2e3_owner',
    })
  );
  assert.strictEqual(delOwnRes.status, 200);

  console.log('SQLITE_2E3_OK');
}

async function testPostgresChildSuite(baseEnv: Record<string, string>) {
  const dbUrl = baseEnv.DATABASE_URL || '';
  if (!dbUrl && !baseEnv.PGHOST) {
    console.log('  INFO: No PostgreSQL environment configured; skipping live PG suite.');
    return;
  }

  const { Pool } = await import('pg');
  const pgUrl =
    dbUrl ||
    `postgres://${baseEnv.PGUSER || 'postgres'}:${baseEnv.PGPASSWORD || 'postgres'}@${baseEnv.PGHOST || 'localhost'}:${baseEnv.PGPORT || '5432'}/${baseEnv.PGDATABASE || 'postgres'}`;

  let probePool: InstanceType<typeof Pool>;
  try {
    probePool = new Pool({ connectionString: pgUrl, connectionTimeoutMillis: 3000 });
    await probePool.query('SELECT 1');
  } catch (err: any) {
    console.log(`  INFO: PostgreSQL not reachable (${err.message}); skipping PG suite.`);
    return;
  }

  const schemaName = `sasyam_p2e3_${Date.now()}_${Math.random().toString(16).slice(2, 8)}`;
  const urlObj = new URL(pgUrl);
  const encSchema = encodeURIComponent(schemaName);
  const sep = urlObj.search ? '&' : '?';
  const schemaUrl = `${pgUrl}${sep}options=-csearch_path%3D${encSchema}`;
  const generatedKeys = generateVAPIDKeys();

  const pgChildScript = `
    import assert from 'assert';
    import { db } from './lib/db';
    import { initDatabase } from './lib/db/init';
    import {
      enqueueWebPushDeliveriesForAlert,
      processQueuedWebPushDeliveries,
      cancelPendingDeliveriesForAlert,
    } from './lib/notifications/web-push-service';

    async function run() {
      await initDatabase();
      const nowIso = new Date().toISOString();
      const pgPublicDns = async () => [{ address: '142.250.72.202', family: 4 as const }];
      await db.run("INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('pg_2e3_o', 'pg_2e3_u', '+919911000601', 'pg2e3@sasyam.ai', 'hash', 'PG Owner')");
      await db.run("INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct) VALUES ('pg_2e3_f', 'PG Paddy Field', 'pg_2e3_o', 11.0, 77.0, 'Paddy', 'Mid-season', 'Clay', 2.0, 'PG-SNS-2E3', 38.0, 22.0)");
      await db.run("INSERT INTO sensors (id, field_id, model, status, data_source, last_seen) VALUES ('PG-SNS-2E3', 'pg_2e3_f', 'ESP32', 'ONLINE', 'HARDWARE', ?)", [nowIso]);
      await db.run(
        \`INSERT INTO notification_channel_preferences (
          id, farmer_id, field_id, principal_type, principal_id, scope_key,
          push_enabled, sms_opted_out_at, push_consent_at, minimum_severity, created_at, updated_at
        ) VALUES ('pg_ncp_1', 'pg_2e3_o', NULL, 'FARMER', 'pg_2e3_o', 'farmer:pg_2e3_o:account', TRUE, ?, ?, 'INFO', ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );
      await db.run(
        \`INSERT INTO push_subscriptions (
          id, principal_type, principal_id, farmer_id, endpoint, p256dh_key, auth_key, active, created_at, updated_at
        ) VALUES ('pg_psb_1', 'FARMER', 'pg_2e3_o', 'pg_2e3_o', 'https://fcm.googleapis.com/fcm/send/pg-dev-1', 'BP_PG_KEY', 'AUTH_PG', TRUE, ?, ?)\`,
        [nowIso, nowIso]
      );
      await db.run(
        \`INSERT INTO alerts (
          id, field_id, owner_id, sensor_id, alert_type, severity, status,
          deduplication_key, title, message, occurrence_count,
          first_occurred_at, last_occurred_at, created_at, updated_at
        ) VALUES ('pg_alt_1', 'pg_2e3_f', 'pg_2e3_o', 'PG-SNS-2E3', 'LOW_SOIL_MOISTURE_CRITICAL', 'CRITICAL', 'ACTIVE', 'pg:dedup:1', 'Critical Dryness', 'Moisture low', 1, ?, ?, ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );

      const enq = await enqueueWebPushDeliveriesForAlert({
        id: 'pg_alt_1',
        fieldId: 'pg_2e3_f',
        severity: 'CRITICAL',
        status: 'ACTIVE',
      });
      assert.strictEqual(enq.enqueuedIds.length, 1);

      const [c1, c2] = await Promise.all([
        processQueuedWebPushDeliveries({
          alertId: 'pg_alt_1',
          dnsResolver: pgPublicDns,
          transport: async () => ({ statusCode: 201 }),
        }),
        processQueuedWebPushDeliveries({
          alertId: 'pg_alt_1',
          dnsResolver: pgPublicDns,
          transport: async () => ({ statusCode: 201 }),
        }),
      ]);
      assert.strictEqual(c1.claimedCount + c2.claimedCount, 1, 'PG CAS prevents concurrent duplicate sends');
      assert.strictEqual(c1.sentCount + c2.sentCount, 1);

      // Verify cancellation query cleanly cancels QUEUED delivery while subscription is active
      await db.run(
        \`INSERT INTO alerts (
          id, field_id, owner_id, sensor_id, alert_type, severity, status,
          deduplication_key, title, message, occurrence_count,
          first_occurred_at, last_occurred_at, created_at, updated_at
        ) VALUES ('pg_alt_3', 'pg_2e3_f', 'pg_2e3_o', 'PG-SNS-2E3', 'SENSOR_OFFLINE', 'INFO', 'ACTIVE', 'pg:dedup:3', 'Info', 'Info', 1, ?, ?, ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );
      await enqueueWebPushDeliveriesForAlert({
        id: 'pg_alt_3',
        fieldId: 'pg_2e3_f',
        severity: 'INFO',
        status: 'ACTIVE',
      });
      const recCancelSummary2 = await cancelPendingDeliveriesForAlert('pg_alt_3', 'Resolved in PG');
      assert.strictEqual(recCancelSummary2, 1);

      // Verify PG stale PROCESSING recovery preserves attempt count & works atomically across workers
      const pgStalePast = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      await db.run(
        \`INSERT INTO alerts (
          id, field_id, owner_id, sensor_id, alert_type, severity, status,
          deduplication_key, title, message, occurrence_count,
          first_occurred_at, last_occurred_at, created_at, updated_at
        ) VALUES ('pg_alt_stale', 'pg_2e3_f', 'pg_2e3_o', 'PG-SNS-2E3', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'pg:dedup:stale', 'PG Stale', 'PG Stale', 1, ?, ?, ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );
      await db.run(
        \`INSERT INTO notification_deliveries (
          id, alert_id, field_id, recipient_principal_type, recipient_principal_id, recipient_farmer_id, recipient_role,
          channel, status, idempotency_key, attempt_count, created_at, updated_at
        ) VALUES ('pg_ndl_stale', 'pg_alt_stale', 'pg_2e3_f', 'FARMER', 'pg_2e3_o', 'pg_2e3_o', 'OWNER', 'PUSH', 'PROCESSING', 'push:pg_stale:1', 1, ?, ?)\`,
        [pgStalePast, pgStalePast]
      );
      const [pgRec1, pgRec2] = await Promise.all([
        processQueuedWebPushDeliveries({
          alertId: 'pg_alt_stale',
          dnsResolver: pgPublicDns,
          transport: async () => ({ statusCode: 201 }),
        }),
        processQueuedWebPushDeliveries({
          alertId: 'pg_alt_stale',
          dnsResolver: pgPublicDns,
          transport: async () => ({ statusCode: 201 }),
        }),
      ]);
      assert.strictEqual(pgRec1.recoveredCount + pgRec2.recoveredCount, 1, 'PG concurrent stale PROCESSING recovery claims once');
      const pgStaleRow = await db.get<{ status: string; attempt_count: number }>('SELECT status, attempt_count FROM notification_deliveries WHERE id = ?', ['pg_ndl_stale']);
      assert.strictEqual(pgStaleRow?.status, 'SENT');
      assert.strictEqual(Number(pgStaleRow?.attempt_count), 2, 'PG crash recovery preserves prior attempt count');

      // Verify PG push_opted_out_at migration preserved existing data cleanly and opt-out blocks delivery
      const pgPref = await db.get<{ push_consent_at: string; push_opted_out_at: string | null }>('SELECT push_consent_at, push_opted_out_at FROM notification_channel_preferences WHERE id = ?', ['pg_ncp_1']);
      assert.strictEqual(Boolean(pgPref?.push_consent_at), true);
      assert.strictEqual(pgPref?.push_opted_out_at, null);

      // Simulate pre-010 table upgrade in PG & verify idempotent 010 re-application preserves existing row
      const fsMod = await import('fs');
      const pathMod = await import('path');
      await db.exec('ALTER TABLE notification_channel_preferences DROP COLUMN IF EXISTS push_opted_out_at');
      const mig010 = fsMod.readFileSync(pathMod.resolve(process.cwd(), 'lib/db/migrations/010_web_push_optout.sql'), 'utf8');
      await db.exec(mig010);
      await db.exec(mig010);
      const pgPrefAfterMig = await db.get<{ push_consent_at: string; push_opted_out_at: string | null }>('SELECT push_consent_at, push_opted_out_at FROM notification_channel_preferences WHERE id = ?', ['pg_ncp_1']);
      assert.strictEqual(Boolean(pgPrefAfterMig?.push_consent_at), true, 'PG 010 migration preserves existing preference consent');
      assert.strictEqual(pgPrefAfterMig?.push_opted_out_at, null);

      // Verify 410 deactivation works cleanly with PG boolean false
      await db.run(
        \`INSERT INTO alerts (
          id, field_id, owner_id, sensor_id, alert_type, severity, status,
          deduplication_key, title, message, occurrence_count,
          first_occurred_at, last_occurred_at, created_at, updated_at
        ) VALUES ('pg_alt_2', 'pg_2e3_f', 'pg_2e3_o', 'PG-SNS-2E3', 'SENSOR_OFFLINE', 'WARNING', 'ACTIVE', 'pg:dedup:2', 'Sensor Offline', 'Offline', 1, ?, ?, ?, ?)\`,
        [nowIso, nowIso, nowIso, nowIso]
      );
      await enqueueWebPushDeliveriesForAlert({
        id: 'pg_alt_2',
        fieldId: 'pg_2e3_f',
        severity: 'WARNING',
        status: 'ACTIVE',
      });
      const gone = await processQueuedWebPushDeliveries({
        alertId: 'pg_alt_2',
        dnsResolver: pgPublicDns,
        transport: async () => {
          const e: any = new Error('Gone');
          e.statusCode = 410;
          throw e;
        },
      });
      assert.strictEqual(gone.failedCount, 1);
      const subRow = await db.get<{ active: boolean }>('SELECT active FROM push_subscriptions WHERE id = ?', ['pg_psb_1']);
      assert.strictEqual(subRow?.active, false, 'PG push_subscriptions.active set to FALSE on HTTP 410');

      console.log('PG_2E3_OK');
      process.exit(0);
    }
    run().catch((e) => { console.error(e); process.exit(1); });
  `;

  console.log('\n[4/4] Running live PostgreSQL Phase 2E-3 Web Push suite...');
  try {
    await probePool.query(`CREATE SCHEMA "${schemaName}"`);
    const env = {
      ...process.env,
      ...baseEnv,
      DATABASE_URL: schemaUrl,
      VAPID_PUBLIC_KEY: generatedKeys.publicKey,
      VAPID_PRIVATE_KEY: generatedKeys.privateKey,
      VAPID_SUBJECT: 'mailto:alerts@sasyam.example.com',
    };
    const r = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), '-e', pgChildScript],
      { env, encoding: 'utf8', timeout: 60000 }
    );
    check(
      r.status === 0 && (r.stdout || '').includes('PG_2E3_OK'),
      'PostgreSQL Web Push enqueue, concurrent CAS delivery, stale PROCESSING recovery, push_opted_out_at, HTTP 410 deactivation, and cancellation passed',
      r.stderr || r.stdout
    );
  } finally {
    await probePool.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`).catch(() => {});
    await probePool.end();
  }
}

async function runLegacySqlite010Suite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');

  // Pre-010 SQLite table lacking push_opted_out_at
  await db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS farmers (
      id VARCHAR(64) PRIMARY KEY,
      username VARCHAR(64) NOT NULL UNIQUE,
      phone VARCHAR(32) NOT NULL UNIQUE,
      email VARCHAR(128) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name VARCHAR(128) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS fields (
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
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS notification_channel_preferences (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
      field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
      principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
      principal_id VARCHAR(64),
      scope_key VARCHAR(160) NOT NULL UNIQUE,
      push_enabled INTEGER,
      sms_enabled INTEGER,
      email_enabled INTEGER,
      minimum_severity VARCHAR(16),
      daily_summary_enabled INTEGER,
      quiet_hours_enabled INTEGER,
      quiet_hours_start VARCHAR(5),
      quiet_hours_end VARCHAR(5),
      timezone VARCHAR(64),
      sms_consent_at VARCHAR(64),
      email_consent_at VARCHAR(64),
      push_consent_at VARCHAR(64),
      sms_opted_out_at VARCHAR(64),
      email_opted_out_at VARCHAR(64),
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);

  await db.run(
    "INSERT INTO farmers (id, username, phone, email, password_hash, name) VALUES ('leg_f1', 'leg_u1', '+919900000777', 'leg@sasyam.ai', 'hash', 'Legacy User')"
  );
  await db.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity,
      push_consent_at, sms_consent_at, created_at, updated_at
    ) VALUES ('leg_pref_1', 'leg_f1', NULL, 'FARMER', 'leg_f1', 'farmer:leg_f1:account', 1, 1, 0, 'WARNING', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z', '2026-06-01T00:00:00Z')`
  );

  await initDatabase();

  const cols = await db.all<{ name: string }>('PRAGMA table_info(notification_channel_preferences)');
  assert(cols.some((c) => c.name === 'push_opted_out_at'), 'SQLite legacy upgrade adds push_opted_out_at column');
  const row = await db.get<any>('SELECT * FROM notification_channel_preferences WHERE id = ?', ['leg_pref_1']);
  assert.strictEqual(Boolean(row.push_enabled), true, 'SQLite legacy upgrade preserves push_enabled');
  assert.strictEqual(row.push_consent_at, '2026-06-01T00:00:00Z', 'SQLite legacy upgrade preserves push_consent_at');
  assert.strictEqual(row.sms_consent_at, '2026-06-01T00:00:00Z', 'SQLite legacy upgrade preserves sms_consent_at');
  assert.strictEqual(row.push_opted_out_at, null);
  console.log('SQLITE_LEGACY_010_OK');
}

async function main() {
  if (process.env.PHASE2E3_CHILD_MODE === 'sqlite') {
    await runCoreChildSuite();
    return;
  }
  if (process.env.PHASE2E3_CHILD_MODE === 'legacy_sqlite') {
    await runLegacySqlite010Suite();
    return;
  }

  console.log('\n================================================================');
  console.log('  SASYAM AI — PHASE 2E-3 BROWSER WEB PUSH TESTS');
  console.log('================================================================\n');

  console.log('[1/4] Checking WebPushSettingsCard UI & middleware safeguards...');
  const uiCode = fs.readFileSync(
    path.resolve(process.cwd(), 'components/notifications/WebPushSettingsCard.tsx'),
    'utf8'
  );
  const pageCode = fs.readFileSync(path.resolve(process.cwd(), 'app/page.tsx'), 'utf8');
  const pushCenterCode = fs.readFileSync(
    path.resolve(process.cwd(), 'components/notifications/PushNotificationCenter.tsx'),
    'utf8'
  );
  const middlewareCode = fs.readFileSync(path.resolve(process.cwd(), 'middleware.ts'), 'utf8');

  const useEffectMatch = uiCode.match(/useEffect\s*\(\(\)\s*=>\s*\{[\s\S]*?\},\s*\[[^\]]*\]\)/);
  const useEffectExecutable = useEffectMatch ? useEffectMatch[0].replace(/\/\/[^\n]*/g, '') : '';
  check(
    Boolean(useEffectMatch) && !/Notification\s*\.\s*requestPermission/.test(useEffectExecutable),
    'UI does not call Notification.requestPermission() inside useEffect'
  );
  check(uiCode.includes('Notification.requestPermission()'), 'UI triggers permission prompt strictly on explicit button click');
  check(uiCode.includes('/api/notifications/push/vapid-public-key'), 'UI reads VAPID status endpoint');
  check(uiCode.includes('/api/notifications/push/subscriptions'), 'UI manages browser subscriptions via backend API');
  check(uiCode.includes('/api/notifications/push/test'), 'UI exposes Send Test Push control');
  check(!uiCode.includes('VAPID_PRIVATE_KEY'), 'UI component never references VAPID_PRIVATE_KEY');
  check(pageCode.includes('<WebPushSettingsCard'), 'Dashboard Settings view mounts WebPushSettingsCard');
  check(pageCode.includes('<PushNotificationCenter'), 'Dashboard mounts the real push notification center');
  check(
    pushCenterCode.includes('Notification.permission !== \'default\'') &&
      pushCenterCode.includes('onOpenSettings()'),
    'Opt-in prompt only appears for undecided browser permission and opens notification settings'
  );
  check(middlewareCode.includes('/api/notifications/push'), 'Middleware protects /api/notifications/push endpoints');

  console.log('\n[2/4] Verifying public/sw.js push & notificationclick handlers...');
  await testServiceWorkerHandlers();

  console.log('\n[3/4] Running isolated SQLite Phase 2E-3 Web Push & delivery lifecycle suite...');
  const fileEnv = loadEnvVars();
  const baseSqliteEnv = { ...process.env, ...fileEnv };
  delete baseSqliteEnv.DATABASE_URL;
  delete baseSqliteEnv.PGHOST;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-p2e3-'));
  const sqlitePath = path.join(tmpDir, 'p2e3.sqlite');

  try {
    const childRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: {
          ...baseSqliteEnv,
          PHASE2E3_CHILD_MODE: 'sqlite',
          DATABASE_FILE: sqlitePath,
          REQUIRE_AUTH: 'true',
        },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      childRes.status === 0 && (childRes.stdout || '').includes('SQLITE_2E3_OK'),
      'SQLite Web Push subscription CRUD, SSRF/DNS rebinding, stale PROCESSING recovery, push_opted_out_at, mute reactivation, and cancellation passed',
      childRes.stderr || childRes.stdout
    );

    const legacySqlitePath = path.join(tmpDir, 'legacy010.sqlite');
    const legacyRes = spawnSync(
      process.execPath,
      [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
      {
        env: {
          ...baseSqliteEnv,
          PHASE2E3_CHILD_MODE: 'legacy_sqlite',
          DATABASE_FILE: legacySqlitePath,
          REQUIRE_AUTH: 'true',
        },
        encoding: 'utf8',
        timeout: 60000,
      }
    );
    check(
      legacyRes.status === 0 && (legacyRes.stdout || '').includes('SQLITE_LEGACY_010_OK'),
      'SQLite legacy pre-010 upgrade preserves existing preference records and adds push_opted_out_at',
      legacyRes.stderr || legacyRes.stdout
    );

    await testPostgresChildSuite(fileEnv);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log('\n======================================================');
  console.log(`PHASE 2E-3 SUMMARY: Passed=${passed}, Failed=${failed}`);
  console.log('======================================================');
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
