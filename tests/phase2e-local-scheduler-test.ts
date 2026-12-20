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

async function runCoreChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const evaluateRoute = await import('../app/api/alerts/evaluate/route');
  const processRoute = await import('../app/api/notifications/deliveries/process/route');
  const {
    isLocalNotificationSchedulerEnabled,
    parseLocalSchedulerConfig,
    resolveLocalSchedulerBaseUrl,
    startLocalNotificationSchedulerIfEnabled,
    stopLocalNotificationScheduler,
    getLocalNotificationSchedulerSnapshot,
  } = await import('../lib/notifications/local-dev-scheduler');
  const instrumentation = await import('../instrumentation');

  await initDatabase();
  const { NextRequest } = require('next/server');

  console.log('\n[1/6] Environment gating & fail-closed config checks...');
  {
    check(
      isLocalNotificationSchedulerEnabled({
        NODE_ENV: 'production',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
      } as NodeJS.ProcessEnv) === false,
      'Disabled when NODE_ENV=production even with flag=true'
    );
    check(
      isLocalNotificationSchedulerEnabled({
        NODE_ENV: 'test',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
      } as NodeJS.ProcessEnv) === false,
      'Disabled when NODE_ENV=test even with flag=true'
    );
    check(
      isLocalNotificationSchedulerEnabled({
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'false',
      } as NodeJS.ProcessEnv) === false,
      'Disabled when flag=false in development'
    );
    check(
      isLocalNotificationSchedulerEnabled({
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
      } as NodeJS.ProcessEnv) === true,
      'Enabled strictly when NODE_ENV=development and flag=true'
    );

    const noSecret = startLocalNotificationSchedulerIfEnabled({
      env: {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: '   ',
      } as NodeJS.ProcessEnv,
      allowShutdownSignals: false,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
    });
    check(noSecret.started === false, 'Fails closed when CRON_SECRET is missing');

    const badHost = resolveLocalSchedulerBaseUrl({
      NODE_ENV: 'development',
      LOCAL_NOTIFICATION_SCHEDULER_BASE_URL: 'https://external.attacker.example',
    } as NodeJS.ProcessEnv);
    check(badHost.ok === false, 'Rejects non-loopback LOCAL_NOTIFICATION_SCHEDULER_BASE_URL');

    const okHost = resolveLocalSchedulerBaseUrl({
      NODE_ENV: 'development',
      LOCAL_NOTIFICATION_SCHEDULER_BASE_URL: 'http://localhost:3042/ignored-path',
    } as NodeJS.ProcessEnv);
    check(okHost.ok === true && okHost.baseUrl === 'http://localhost:3042', 'Allows loopback URL');

    const logs: string[] = [];
    const clampedCfg = parseLocalSchedulerConfig(
      {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: 'super-secret-cron-value-xyz',
        LOCAL_NOTIFICATION_EVALUATE_INTERVAL_MS: '100',
        LOCAL_NOTIFICATION_DELIVERY_INTERVAL_MS: 'not-a-number',
      } as NodeJS.ProcessEnv,
      {
        logger: {
          info: (m) => logs.push(m),
          warn: (m) => logs.push(m),
          error: (m) => logs.push(m),
        },
      }
    );
    check(clampedCfg.evaluateIntervalMs === 5000, 'Clamps below-min interval to 5000ms');
    check(clampedCfg.deliveryIntervalMs === 15000, 'Falls back invalid interval to default 15000ms');
    check(
      logs.every((l) => !l.includes('super-secret-cron-value-xyz')),
      'Config warnings never expose CRON_SECRET'
    );
  }

  console.log('\n[2/6] instrumentation.ts runtime gate...');
  {
    const prevRuntime = process.env.NEXT_RUNTIME;
    const prevEnv = process.env.NODE_ENV;
    const prevFlag = process.env.ENABLE_LOCAL_NOTIFICATION_SCHEDULER;

    process.env.NEXT_RUNTIME = 'edge';
    (process.env as Record<string, string | undefined>).NODE_ENV = 'development';
    process.env.ENABLE_LOCAL_NOTIFICATION_SCHEDULER = 'true';
    await instrumentation.register();
    check(getLocalNotificationSchedulerSnapshot() === null, 'instrumentation.register skips Edge runtime');

    process.env.NEXT_RUNTIME = 'nodejs';
    (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
    process.env.ENABLE_LOCAL_NOTIFICATION_SCHEDULER = 'true';
    await instrumentation.register();
    check(getLocalNotificationSchedulerSnapshot() === null, 'instrumentation.register skips production runtime');

    process.env.NEXT_RUNTIME = prevRuntime;
    (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
    process.env.ENABLE_LOCAL_NOTIFICATION_SCHEDULER = prevFlag;
  }

  console.log('\n[3/6] Sequential evaluation -> delivery execution with real route handlers...');
  {
    const callLog: Array<{ url: string; method: string; cronHeader: string | null }> = [];
    const logLines: string[] = [];
    const testSecret = 'local-scheduler-test-cron-secret-987654';
    const prevCron = process.env.CRON_SECRET;
    process.env.CRON_SECRET = testSecret;

    const handle = startLocalNotificationSchedulerIfEnabled({
      env: {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: testSecret,
        LOCAL_NOTIFICATION_INITIAL_DELAY_MS: '60000',
        LOCAL_NOTIFICATION_EVALUATE_INTERVAL_MS: '60000',
        LOCAL_NOTIFICATION_DELIVERY_INTERVAL_MS: '15000',
      } as NodeJS.ProcessEnv,
      allowShutdownSignals: false,
      logger: {
        info: (m) => logLines.push(m),
        warn: (m) => logLines.push(m),
        error: (m) => logLines.push(m),
      },
      fetchImpl: async (url, init) => {
        const headers = new Headers(init.headers);
        callLog.push({
          url,
          method: init.method || 'GET',
          cronHeader: headers.get('x-cron-secret'),
        });
        const req = new NextRequest(url, {
          method: init.method || 'POST',
          headers,
          body: typeof init.body === 'string' ? init.body : '{}',
        });
        if (url.endsWith('/api/alerts/evaluate')) {
          return evaluateRoute.POST(req);
        }
        return processRoute.POST(req);
      },
    });

    check(handle.started === true && handle.alreadyRunning === false, 'Scheduler starts cleanly in development');

    const cycle = await handle.triggerNow('EVALUATE_AND_DELIVER');
    check(cycle.skipped === false && cycle.kind === 'EVALUATE_AND_DELIVER', 'Executes EVALUATE_AND_DELIVER cycle');
    check(callLog.length === 2, 'Calls both evaluate and deliveries/process endpoints');
    check(
      callLog[0]?.url === 'http://127.0.0.1:3000/api/alerts/evaluate' &&
        callLog[1]?.url === 'http://127.0.0.1:3000/api/notifications/deliveries/process',
      'Evaluates alerts BEFORE processing deliveries'
    );
    check(
      callLog[0]?.cronHeader === testSecret && callLog[1]?.cronHeader === testSecret,
      'Sends x-cron-secret header to both endpoints'
    );
    check(cycle.evaluate?.ok === true && cycle.evaluate?.statusCode === 200, 'Evaluate route accepts scheduler secret (200)');
    check(
      cycle.deliveries?.statusCode === 503 || cycle.deliveries?.statusCode === 200,
      'Delivery route runs after evaluate (503 unconfigured or 200 ok)'
    );
    check(
      logLines.every((l) => !l.includes(testSecret)),
      'Execution logs never expose CRON_SECRET'
    );

    // Hot-reload duplicate prevention check
    const secondHandle = startLocalNotificationSchedulerIfEnabled({
      env: {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: testSecret,
      } as NodeJS.ProcessEnv,
      allowShutdownSignals: false,
    });
    check(
      secondHandle.started === true && secondHandle.alreadyRunning === true,
      'Prevents duplicate schedulers across Next.js hot reload'
    );

    await handle.stop();
    check(getLocalNotificationSchedulerSnapshot() === null, 'Clean stop clears global singleton');
    process.env.CRON_SECRET = prevCron;
  }

  console.log('\n[4/6] Non-overlapping execution guard...');
  {
    let releaseFirstCall: (() => void) | null = null;
    let invokeCount = 0;
    const testSecret = 'overlap-guard-secret-123456';

    const handle = startLocalNotificationSchedulerIfEnabled({
      env: {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: testSecret,
        LOCAL_NOTIFICATION_INITIAL_DELAY_MS: '60000',
      } as NodeJS.ProcessEnv,
      allowShutdownSignals: false,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      fetchImpl: async () => {
        invokeCount += 1;
        if (invokeCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstCall = resolve;
          });
        }
        return new Response(JSON.stringify({ success: true, createdCount: 0, deduplicatedCount: 0 }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });

    const firstRunPromise = handle.triggerNow('EVALUATE_AND_DELIVER');
    // Allow microtask to enter fetchImpl
    await new Promise((r) => setTimeout(r, 10));
    const overlapping = await handle.triggerNow('EVALUATE_AND_DELIVER');
    check(
      overlapping.skipped === true && overlapping.reason === 'ALREADY_RUNNING',
      'Rejects overlapping execution while cycle is in flight'
    );
    check(invokeCount === 1, 'Overlapping attempt did not invoke HTTP endpoint');

    if (releaseFirstCall) (releaseFirstCall as () => void)();
    const firstResult = await firstRunPromise;
    check(firstResult.skipped === false && invokeCount === 2, 'First cycle completes cleanly');

    await handle.stop();
  }

  console.log('\n[5/6] Interval-driven execution & clean abort on shutdown...');
  {
    const observedUrls: string[] = [];
    let abortSeen: boolean = false;
    let releaseStuckFetch: (() => void) | null = null;
    const testSecret = 'interval-shutdown-secret-12345';

    const handle = startLocalNotificationSchedulerIfEnabled({
      env: {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: testSecret,
        LOCAL_NOTIFICATION_INITIAL_DELAY_MS: '10',
        LOCAL_NOTIFICATION_EVALUATE_INTERVAL_MS: '80',
        LOCAL_NOTIFICATION_DELIVERY_INTERVAL_MS: '35',
      } as NodeJS.ProcessEnv,
      enforceMinIntervals: false,
      allowShutdownSignals: false,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      fetchImpl: async (url) => {
        observedUrls.push(url);
        return new Response(
          JSON.stringify(
            url.endsWith('/evaluate')
              ? { success: true, createdCount: 0, deduplicatedCount: 0 }
              : {
                  success: true,
                  summary: {
                    claimedCount: 0,
                    sentCount: 0,
                    deferredQuietHoursCount: 0,
                    retryScheduledCount: 0,
                    submissionUnknownCount: 0,
                    failedCount: 0,
                    cancelledCount: 0,
                    recoveredCount: 0,
                  },
                }
          ),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      },
    });

    await new Promise((r) => setTimeout(r, 120));
    await handle.stop();

    check(
      observedUrls.some((u) => u.endsWith('/api/alerts/evaluate')) &&
        observedUrls.some((u) => u.endsWith('/api/notifications/deliveries/process')),
      'Timer loop triggers both evaluate and delivery intervals automatically'
    );

    const abortHandle = startLocalNotificationSchedulerIfEnabled({
      env: {
        NODE_ENV: 'development',
        ENABLE_LOCAL_NOTIFICATION_SCHEDULER: 'true',
        CRON_SECRET: testSecret,
        LOCAL_NOTIFICATION_INITIAL_DELAY_MS: '60000',
      } as NodeJS.ProcessEnv,
      allowShutdownSignals: false,
      logger: { info: () => {}, warn: () => {}, error: () => {} },
      fetchImpl: async (_url, init) => {
        return await new Promise<Response>((resolve) => {
          releaseStuckFetch = () =>
            resolve(new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }));
          init.signal?.addEventListener('abort', () => {
            abortSeen = true;
            resolve(new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } }));
          });
        });
      },
    });

    const inflight = abortHandle.triggerNow('EVALUATE_AND_DELIVER');
    await new Promise((r) => setTimeout(r, 10));
    await abortHandle.stop();
    await inflight;
    if (releaseStuckFetch) (releaseStuckFetch as () => void)();
    check(Boolean(abortSeen), 'Shutdown aborts in-flight fetch requests cleanly');
  }

  console.log('\n[6/6] Client bundle isolation check...');
  {
    const clientHits: string[] = [];
    const scanDir = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) scanDir(full);
        else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          if (text.includes('local-dev-scheduler') || text.includes('CRON_SECRET')) {
            clientHits.push(full);
          }
        }
      }
    };
    scanDir(path.resolve(process.cwd(), 'components'));
    check(clientHits.length === 0, 'Zero client components reference local-dev-scheduler or CRON_SECRET');
  }
}

async function main() {
  if (process.env.SASYAM_SCHEDULER_CHILD === '1') {
    await runCoreChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-local-sched-'));
  const tmpDb = path.join(tmpDir, 'test.db');
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_SCHEDULER_CHILD: '1',
        DATABASE_URL: '',
        PGHOST: '',
        PGDATABASE: '',
        DATABASE_FILE: tmpDb,
        REQUIRE_AUTH: 'true',
        ENABLE_DEMO_ACCOUNT: 'true',
        SENDGRID_API_KEY: '',
        SENDGRID_FROM_EMAIL: '',
        TWILIO_ACCOUNT_SID: '',
        TWILIO_AUTH_TOKEN: '',
        TWILIO_PHONE_NUMBER: '',
        TWILIO_MESSAGING_SERVICE_SID: '',
        VAPID_PUBLIC_KEY: '',
        VAPID_PRIVATE_KEY: '',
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
