import fs from 'fs';
import path from 'path';
import { NextRequest } from 'next/server';

const TEST_DB_FILE = './tmp_farm_schedule_test.db';
process.env.DB_FILE = TEST_DB_FILE;
process.env.REQUIRE_AUTH = 'true';
delete process.env.DATABASE_URL;
delete process.env.PGHOST;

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

function makeReq(
  url: string,
  opts: { method?: string; token?: string; body?: unknown } = {}
): NextRequest {
  const headers: Record<string, string> = {};
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  return new NextRequest(url, {
    method: opts.method || 'GET',
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
}

async function main() {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = path.resolve(process.cwd(), `${TEST_DB_FILE}${suffix}`);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const { signJwt } = await import('../lib/auth/jwt');
  const {
    computeFreeTimeGaps,
    getTimePeriodIllustration,
    resolveTaskScheduleTimes,
  } = await import('../lib/schedule/farm-tasks');
  const tasksRoute = await import('../app/api/farm-tasks/route');
  const taskByIdRoute = await import('../app/api/farm-tasks/[id]/route');

  await initDatabase();

  // Seed two isolated farmers and fields
  await db.run(
    `INSERT OR REPLACE INTO farmers (id, username, phone, email, password_hash, name, created_at, updated_at)
     VALUES ('f_sched_a', 'sched_a', '+919000000101', 'a@sched.test', 'hash', 'Farmer A', datetime('now'), datetime('now'))`
  );
  await db.run(
    `INSERT OR REPLACE INTO farmers (id, username, phone, email, password_hash, name, created_at, updated_at)
     VALUES ('f_sched_b', 'sched_b', '+919000000102', 'b@sched.test', 'hash', 'Farmer B', datetime('now'), datetime('now'))`
  );
  await db.run(
    `INSERT OR REPLACE INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_sched_a', 'North Plot', 'f_sched_a', 16.8, 74.5, 'Wheat', 'Vegetative', 'Black Soil', 5, 'SNS-SA-1', 38, 22)`
  );
  await db.run(
    `INSERT OR REPLACE INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES ('fld_sched_b', 'South Plot', 'f_sched_b', 16.9, 74.6, 'Cotton', 'Flowering', 'Red Soil', 4, 'SNS-SB-1', 34, 18)`
  );

  const tokenA = signJwt({
    sub: 'f_sched_a',
    username: 'sched_a',
    phone: '+919000000101',
    email: 'a@sched.test',
    name: 'Farmer A',
  }).token;
  const tokenB = signJwt({
    sub: 'f_sched_b',
    username: 'sched_b',
    phone: '+919000000102',
    email: 'b@sched.test',
    name: 'Farmer B',
  }).token;

  console.log('\n[1/4] Pure time calculation, validation & illustration selection...');
  const tEnd = resolveTaskScheduleTimes({ startTime: '06:00', endTime: '07:45' });
  check(tEnd.ok && tEnd.value.durationMinutes === 105 && !tEnd.value.spansOvernight, '1a. Duration auto-calculated from start + end time');

  const tDur = resolveTaskScheduleTimes({ startTime: '17:30', durationMinutes: 90 });
  check(tDur.ok && tDur.value.endTime === '19:00' && !tDur.value.spansOvernight, '1b. End time auto-calculated from start + duration');

  const tOvernight = resolveTaskScheduleTimes({ startTime: '22:30', endTime: '01:30', allowOvernight: true });
  check(tOvernight.ok && tOvernight.value.durationMinutes === 180 && tOvernight.value.spansOvernight, '1c. Overnight task duration calculated across midnight');

  const tBadEnd = resolveTaskScheduleTimes({ startTime: '10:00', endTime: '09:00', allowOvernight: false });
  check(!tBadEnd.ok, '1d. End time before start time rejected when overnight is disabled');

  const tBadDur = resolveTaskScheduleTimes({ startTime: '10:00', durationMinutes: 0 });
  check(!tBadDur.ok, '1e. Non-positive duration rejected');

  check(getTimePeriodIllustration('05:30') === 'sunrise', '2a. 05:30 selects sunrise illustration');
  check(getTimePeriodIllustration('08:00') === 'morning', '2b. 08:00 selects morning illustration');
  check(getTimePeriodIllustration('11:00') === 'daytime', '2c. 11:00 selects daytime illustration');
  check(getTimePeriodIllustration('15:30') === 'afternoon', '2d. 15:30 selects afternoon illustration');
  check(getTimePeriodIllustration('17:30') === 'sunset', '2e. 17:30 selects sunset illustration');
  check(getTimePeriodIllustration('21:00') === 'night' && getTimePeriodIllustration('02:00') === 'night', '2f. 21:00 & 02:00 select night illustration');

  console.log('\n[2/4] Auth, empty schedule, CRUD & chronological order...');
  const unauthRes = await tasksRoute.GET(makeReq('http://localhost/api/farm-tasks?date=2026-12-13'));
  check(unauthRes.status === 401, '3a. Unauthenticated GET /api/farm-tasks returns 401');

  const emptyRes = await tasksRoute.GET(
    makeReq('http://localhost/api/farm-tasks?date=2026-12-13', { token: tokenA })
  );
  const emptyJson = await emptyRes.json();
  check(emptyRes.status === 200 && emptyJson.tasks.length === 0 && emptyJson.summary.totalCount === 0, '3b. Empty schedule returns 0 tasks cleanly');

  // Create two tasks out of chronological order
  const createLate = await tasksRoute.POST(
    makeReq('http://localhost/api/farm-tasks', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Evening weeding',
        fieldId: 'fld_sched_a',
        taskDate: '2026-12-13',
        startTime: '17:00',
        durationMinutes: 60,
        category: 'WEEDING',
      },
    })
  );
  const lateJson = await createLate.json();
  check(createLate.status === 201 && lateJson.task.endTime === '18:00', '4a. Create task with start + duration');

  const createEarly = await tasksRoute.POST(
    makeReq('http://localhost/api/farm-tasks', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Morning field inspection',
        fieldId: 'fld_sched_a',
        taskDate: '2026-12-13',
        startTime: '06:00',
        endTime: '07:30',
        category: 'FIELD_INSPECTION',
      },
    })
  );
  const earlyJson = await createEarly.json();
  check(createEarly.status === 201 && earlyJson.task.durationMinutes === 90, '4b. Create task with start + end time');

  const listRes = await tasksRoute.GET(
    makeReq('http://localhost/api/farm-tasks?date=2026-12-13', { token: tokenA })
  );
  const listJson = await listRes.json();
  check(
    listJson.tasks.length === 2 &&
      listJson.tasks[0].id === earlyJson.task.id &&
      listJson.tasks[1].id === lateJson.task.id,
    '4c. Multiple tasks returned in chronological order'
  );
  const gaps = computeFreeTimeGaps(listJson.tasks);
  check(gaps.length === 1 && gaps[0].durationMinutes === 570, '4d. Free-time gap calculated between tasks');

  console.log('\n[3/4] Overlap detection, edit, complete & delete...');
  const overlapRes = await tasksRoute.POST(
    makeReq('http://localhost/api/farm-tasks', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Conflicting spraying',
        fieldId: 'fld_sched_a',
        taskDate: '2026-12-13',
        startTime: '07:00',
        endTime: '08:00',
        category: 'SPRAYING',
      },
    })
  );
  const overlapJson = await overlapRes.json();
  check(overlapRes.status === 409 && overlapJson.conflicts.length === 1, '5a. Overlapping task rejected with 409 and conflict details');

  const editRes = await taskByIdRoute.PATCH(
    makeReq(`http://localhost/api/farm-tasks/${earlyJson.task.id}`, {
      method: 'PATCH',
      token: tokenA,
      body: { title: 'Updated morning inspection', status: 'COMPLETED' },
    }),
    { params: { id: earlyJson.task.id } }
  );
  const editJson = await editRes.json();
  check(
    editRes.status === 200 &&
      editJson.task.title === 'Updated morning inspection' &&
      editJson.task.status === 'COMPLETED',
    '5b. Edit and complete task succeeds'
  );

  console.log('\n[4/4] Farmer ownership & cross-account isolation...');
  const crossFieldRes = await tasksRoute.POST(
    makeReq('http://localhost/api/farm-tasks', {
      method: 'POST',
      token: tokenA,
      body: {
        title: 'Unauthorized field task',
        fieldId: 'fld_sched_b',
        taskDate: '2026-12-13',
        startTime: '10:00',
        endTime: '11:00',
        category: 'SOWING',
      },
    })
  );
  check(crossFieldRes.status === 403, '6a. Farmer A cannot schedule task on Farmer B field (403)');

  const crossPatchRes = await taskByIdRoute.PATCH(
    makeReq(`http://localhost/api/farm-tasks/${earlyJson.task.id}`, {
      method: 'PATCH',
      token: tokenB,
      body: { title: 'Hijacked' },
    }),
    { params: { id: earlyJson.task.id } }
  );
  check(crossPatchRes.status === 403, '6b. Farmer B cannot edit Farmer A task (403)');

  const crossDeleteRes = await taskByIdRoute.DELETE(
    makeReq(`http://localhost/api/farm-tasks/${earlyJson.task.id}`, {
      method: 'DELETE',
      token: tokenB,
    }),
    { params: { id: earlyJson.task.id } }
  );
  check(crossDeleteRes.status === 403, '6c. Farmer B cannot delete Farmer A task (403)');

  const delRes = await taskByIdRoute.DELETE(
    makeReq(`http://localhost/api/farm-tasks/${earlyJson.task.id}`, {
      method: 'DELETE',
      token: tokenA,
    }),
    { params: { id: earlyJson.task.id } }
  );
  check(delRes.status === 200, '6d. Owner deletes task successfully');

  // Verify sidebar has no API Docs / Swagger entry, restores light theme, and includes ML + AI + Reports + Today's Schedule
  const pageSrc = fs.readFileSync(path.resolve(process.cwd(), 'app/page.tsx'), 'utf8');
  check(!pageSrc.includes('api_docs_label') && !pageSrc.includes('API Docs (Swagger UI)'), '7a. Swagger/API Docs removed from farmer sidebar');
  check(
    pageSrc.includes('bg-surface/50') && pageSrc.includes('LANGUAGE / भाषा / ಭಾಷೆ'),
    '7b. Original light sidebar and bottom language switcher restored'
  );
  const requiredNavIds = [
    'dashboard',
    'today-schedule',
    'fields',
    'crop-info',
    'soil',
    'sensors',
    'history',
    'weather',
    'alerts',
    'reports',
    'schedule',
    'ml-prediction',
    'ai-chat',
    'settings',
    'language',
    'logout',
  ];
  check(
    requiredNavIds.every((id) => pageSrc.includes(`id: '${id}'`)),
    '7c. All required navigation items (including ml-prediction, ai-chat, reports, today-schedule) are present'
  );

  console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
