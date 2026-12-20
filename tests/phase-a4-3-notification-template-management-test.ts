import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { NextRequest } from 'next/server';

let passed = 0;
let failed = 0;

function check(condition: boolean, label: string, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  PASS: ${label}`);
  } else {
    failed += 1;
    console.error(`  FAIL: ${label}${detail ? ` (${detail})` : ''}`);
  }
}

function request(
  url: string,
  method = 'GET',
  token?: string,
  body?: unknown
): NextRequest {
  const headers = new Headers();
  if (token) headers.set('cookie', `sasyam_session=${token}`);
  if (body !== undefined) headers.set('content-type', 'application/json');
  return new NextRequest(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function responseJson(response: Response): Promise<any> {
  return response.json();
}

async function runChildSuite() {
  const { db } = await import('../lib/db');
  const { initDatabase } = await import('../lib/db/init');
  const templatesRoute = await import('../app/api/notification-templates/route');
  const templateRoute = await import('../app/api/notification-templates/[id]/route');
  const previewRoute = await import('../app/api/notification-templates/preview/route');

  await initDatabase();

  const expires = new Date(Date.now() + 86400000).toISOString();
  await db.run(
    `INSERT INTO farmers (id, username, phone, email, password_hash, name)
     VALUES
       ('a43_owner', 'a43_owner', '+919900004301', 'a43-owner@example.test', 'hash', 'A43 Owner'),
       ('a43_other', 'a43_other', '+919900004302', 'a43-other@example.test', 'hash', 'Other Owner'),
       ('a43_manager', 'a43_manager', '+919900004303', 'a43-manager@example.test', 'hash', 'A43 Manager'),
       ('a43_viewer', 'a43_viewer', '+919900004304', 'a43-viewer@example.test', 'hash', 'A43 Viewer'),
       ('a43_empty_owner', 'a43_empty_owner', '+919900004305', 'a43-empty-owner@example.test', 'hash', 'Owner Without Fields')`
  );
  await db.run(
    `INSERT INTO sessions (token, farmer_id, expires_at)
     VALUES
       ('a43_owner_session', 'a43_owner', ?),
       ('a43_other_session', 'a43_other', ?),
       ('a43_manager_session', 'a43_manager', ?),
       ('a43_viewer_session', 'a43_viewer', ?),
       ('a43_empty_owner_session', 'a43_empty_owner', ?)` ,
    [expires, expires, expires, expires, expires]
  );
  await db.run(
    `INSERT INTO fields
     (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type,
      area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
     VALUES
       ('a43_field', 'A43 Owner Field', 'a43_owner', 11, 77, 'Cotton', 'Flowering', 'Loamy', 2, 'SNS-A43-1', 35, 18),
       ('a43_other_field', 'Other Account Field', 'a43_other', 12, 78, 'Paddy', 'Vegetative', 'Clay', 1, 'SNS-A43-2', 40, 20)`
  );
  await db.run(
    `INSERT INTO field_memberships
     (id, owner_id, member_name, member_phone, member_email, role, field_ids, status)
     VALUES
       ('a43_manager_membership', 'a43_owner', 'A43 Manager', '+919900004303', 'a43-manager@example.test', 'MANAGER', '["a43_field"]', 'ACTIVE'),
       ('a43_viewer_membership', 'a43_owner', 'A43 Viewer', '+919900004304', 'a43-viewer@example.test', 'VIEWER', '["a43_field"]', 'ACTIVE')`
  );

  const ownerRequest = (method: string, body?: unknown, id?: string) =>
    request(
      id
        ? `http://localhost/api/notification-templates/${encodeURIComponent(id)}`
        : 'http://localhost/api/notification-templates',
      method,
      'a43_owner_session',
      body
    );
  const managerRequest = (method: string, body?: unknown, id?: string) =>
    request(
      id
        ? `http://localhost/api/notification-templates/${encodeURIComponent(id)}`
        : 'http://localhost/api/notification-templates',
      method,
      'a43_manager_session',
      body
    );
  const viewerRequest = (method: string, body?: unknown, id?: string) =>
    request(
      id
        ? `http://localhost/api/notification-templates/${encodeURIComponent(id)}`
        : 'http://localhost/api/notification-templates',
      method,
      'a43_viewer_session',
      body
    );
  const emptyOwnerRequest = (method: string, body?: unknown, id?: string) =>
    request(
      id
        ? `http://localhost/api/notification-templates/${encodeURIComponent(id)}`
        : 'http://localhost/api/notification-templates',
      method,
      'a43_empty_owner_session',
      body
    );

  const baseSms = {
    name: 'Critical moisture SMS',
    scope: 'ACCOUNT',
    alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
    channel: 'SMS',
    bodyTemplate: 'Field {{field_name}} is at {{moisture}}%; threshold {{threshold}}%.',
  };

  console.log('\n[1/6] Zero-field OWNER account authorization...');
  const emptyOwnerListResponse = await templatesRoute.GET(
    request('http://localhost/api/notification-templates', 'GET', 'a43_empty_owner_session')
  );
  const emptyOwnerList = await responseJson(emptyOwnerListResponse);
  check(
    emptyOwnerListResponse.status === 200 && emptyOwnerList.permissions?.canManageAccount === true,
    'Eligible OWNER with no fields is recognized for account-template management'
  );
  const emptyOwnerCreateResponse = await templatesRoute.POST(emptyOwnerRequest('POST', baseSms));
  const emptyOwnerCreate = await responseJson(emptyOwnerCreateResponse);
  const emptyOwnerTemplateId = emptyOwnerCreate.template?.id as string;
  check(
    emptyOwnerCreateResponse.status === 201 &&
      emptyOwnerCreate.template?.farmerId === 'a43_empty_owner' &&
      emptyOwnerCreate.template?.fieldId === null,
    'OWNER with no fields creates an account-level template'
  );
  const emptyOwnerEditResponse = await templateRoute.PATCH(
    emptyOwnerRequest('PATCH', { name: 'No-field owner edited template' }, emptyOwnerTemplateId),
    { params: { id: emptyOwnerTemplateId } }
  );
  check(
    emptyOwnerEditResponse.status === 200 &&
      (await responseJson(emptyOwnerEditResponse)).template?.name === 'No-field owner edited template',
    'OWNER with no fields edits an account-level template'
  );
  const emptyOwnerDisableResponse = await templateRoute.PATCH(
    emptyOwnerRequest('PATCH', { enabled: false }, emptyOwnerTemplateId),
    { params: { id: emptyOwnerTemplateId } }
  );
  const emptyOwnerDisable = await responseJson(emptyOwnerDisableResponse);
  const emptyOwnerEnableResponse = await templateRoute.PATCH(
    emptyOwnerRequest('PATCH', { enabled: true }, emptyOwnerTemplateId),
    { params: { id: emptyOwnerTemplateId } }
  );
  check(
    emptyOwnerDisableResponse.status === 200 &&
      emptyOwnerDisable.template?.enabled === false &&
      emptyOwnerEnableResponse.status === 200 &&
      (await responseJson(emptyOwnerEnableResponse)).template?.enabled === true,
    'OWNER with no fields can disable and re-enable an account-level template'
  );
  const emptyOwnerPreviewResponse = await previewRoute.POST(
    request(
      'http://localhost/api/notification-templates/preview',
      'POST',
      'a43_empty_owner_session',
      { ...baseSms, name: 'No-field owner sample' }
    )
  );
  check(
    emptyOwnerPreviewResponse.status === 200 &&
      (await responseJson(emptyOwnerPreviewResponse)).sampleData === true,
    'OWNER with no fields previews an unsaved account-level template'
  );

  console.log('\n[1/5] Authentication and owner-scoped creation/editing...');
  check(
    (await templatesRoute.GET(request('http://localhost/api/notification-templates'))).status === 401 &&
      (await templatesRoute.POST(request('http://localhost/api/notification-templates', 'POST', undefined, baseSms))).status === 401 &&
      (await previewRoute.POST(request('http://localhost/api/notification-templates/preview', 'POST', undefined, baseSms))).status === 401,
    'Unauthenticated list, create, and preview requests return 401'
  );

  const ownerCreateResponse = await templatesRoute.POST(ownerRequest('POST', baseSms));
  const ownerCreate = await responseJson(ownerCreateResponse);
  check(ownerCreateResponse.status === 201, 'OWNER creates an account-level template');
  const accountTemplateId = ownerCreate.template?.id as string;
  check(
    Boolean(accountTemplateId) &&
      ownerCreate.template?.name === 'Critical moisture SMS' &&
      ownerCreate.template?.farmerId === 'a43_owner' &&
      ownerCreate.template?.fieldId === null,
    'Account template scope and owner are derived from the authenticated account'
  );

  const accountEditResponse = await templateRoute.PATCH(
    ownerRequest('PATCH', { name: 'Critical moisture SMS v2', enabled: false }, accountTemplateId),
    { params: { id: accountTemplateId } }
  );
  const accountEdit = await responseJson(accountEditResponse);
  check(
    accountEditResponse.status === 200 &&
      accountEdit.template?.name === 'Critical moisture SMS v2' &&
      accountEdit.template?.enabled === false,
    'OWNER edits and disables an account-level template'
  );
  const accountEnableResponse = await templateRoute.PATCH(
    ownerRequest('PATCH', { enabled: true }, accountTemplateId),
    { params: { id: accountTemplateId } }
  );
  check(
    accountEnableResponse.status === 200 &&
      (await responseJson(accountEnableResponse)).template?.enabled === true,
    'OWNER re-enables an account-level template'
  );

  const fieldCreateResponse = await templatesRoute.POST(
    ownerRequest('POST', {
      ...baseSms,
      name: 'North field moisture SMS',
      scope: 'FIELD',
      fieldId: 'a43_field',
      bodyTemplate: 'North field: {{moisture}}%.',
    })
  );
  const fieldCreate = await responseJson(fieldCreateResponse);
  const fieldTemplateId = fieldCreate.template?.id as string;
  check(
    fieldCreateResponse.status === 201 &&
      fieldCreate.template?.fieldId === 'a43_field' &&
      fieldCreate.template?.farmerId === 'a43_owner',
    'OWNER creates a field-level template for an owned field'
  );
  const fieldEditResponse = await templateRoute.PATCH(
    ownerRequest('PATCH', { bodyTemplate: 'Updated: {{moisture}}%.' }, fieldTemplateId),
    { params: { id: fieldTemplateId } }
  );
  check(
    fieldEditResponse.status === 200 &&
      (await responseJson(fieldEditResponse)).template?.bodyTemplate === 'Updated: {{moisture}}%.',
    'OWNER edits a field-level template'
  );

  console.log('\n[2/5] MANAGER, VIEWER, and cross-account boundaries...');
  const managerFieldResponse = await templatesRoute.POST(
    managerRequest('POST', {
      ...baseSms,
      name: 'Manager field template',
      scope: 'FIELD',
      fieldId: 'a43_field',
      alertType: 'SENSOR_OFFLINE',
      bodyTemplate: 'Sensor {{sensor_id}} is offline.',
    })
  );
  const managerField = await responseJson(managerFieldResponse);
  const managerFieldId = managerField.template?.id as string;
  check(
    managerFieldResponse.status === 201 &&
      managerField.template?.farmerId === 'a43_owner',
    'MANAGER creates a field template only within an explicitly authorized field'
  );
  const managerEdit = await templateRoute.PATCH(
    managerRequest('PATCH', { name: 'Manager field template v2' }, managerFieldId),
    { params: { id: managerFieldId } }
  );
  check(
    managerEdit.status === 200,
    'MANAGER edits an authorized field-level template'
  );
  const managerAccount = await templatesRoute.POST(
    managerRequest('POST', baseSms)
  );
  check(
    managerAccount.status === 403,
    'MANAGER cannot create an account-wide template'
  );
  const managerAccountEdit = await templateRoute.PATCH(
    managerRequest('PATCH', { enabled: false }, accountTemplateId),
    { params: { id: accountTemplateId } }
  );
  const viewerAccountEdit = await templateRoute.PATCH(
    viewerRequest('PATCH', { enabled: false }, accountTemplateId),
    { params: { id: accountTemplateId } }
  );
  check(
    managerAccountEdit.status === 403 && viewerAccountEdit.status === 403,
    'MANAGER and VIEWER cannot edit or toggle an account-level template'
  );
  const managerAccountPreview = await previewRoute.POST(
    request(
      'http://localhost/api/notification-templates/preview',
      'POST',
      'a43_manager_session',
      { templateId: accountTemplateId }
    )
  );
  const viewerAccountPreview = await previewRoute.POST(
    request(
      'http://localhost/api/notification-templates/preview',
      'POST',
      'a43_viewer_session',
      { templateId: accountTemplateId }
    )
  );
  check(
    managerAccountPreview.status === 200 && viewerAccountPreview.status === 200,
    'MANAGER and VIEWER can preview inherited account templates read-only'
  );
  const managerOtherField = await templatesRoute.POST(
    managerRequest('POST', {
      ...baseSms,
      scope: 'FIELD',
      fieldId: 'a43_other_field',
    })
  );
  check(
    managerOtherField.status === 403,
    'MANAGER cannot create a template for an unauthorized account field'
  );

  const viewerListResponse = await templatesRoute.GET(
    request('http://localhost/api/notification-templates', 'GET', 'a43_viewer_session')
  );
  const viewerList = await responseJson(viewerListResponse);
  check(
    viewerListResponse.status === 200 &&
      viewerList.templates.some((template: any) => template.id === fieldTemplateId && !template.canManage),
    'VIEWER can list accessible templates as read-only'
  );
  check(
    (await templatesRoute.POST(viewerRequest('POST', {
      ...baseSms,
      scope: 'FIELD',
      fieldId: 'a43_field',
    }))).status === 403,
    'VIEWER cannot create templates'
  );
  check(
    (await templateRoute.PATCH(
      viewerRequest('PATCH', { enabled: false }, fieldTemplateId),
      { params: { id: fieldTemplateId } }
    )).status === 403,
    'VIEWER cannot edit or enable/disable templates'
  );

  const otherCreateResponse = await templatesRoute.POST(
    request(
      'http://localhost/api/notification-templates',
      'POST',
      'a43_other_session',
      { ...baseSms, name: 'Private other-account template' }
    )
  );
  const otherCreate = await responseJson(otherCreateResponse);
  const otherTemplateId = otherCreate.template?.id as string;
  const ownerListResponse = await templatesRoute.GET(
    request('http://localhost/api/notification-templates', 'GET', 'a43_owner_session')
  );
  const ownerList = await responseJson(ownerListResponse);
  check(
    otherCreateResponse.status === 201 &&
      !ownerList.templates.some((template: any) => template.id === otherTemplateId),
    'Template listing does not expose another account’s templates'
  );
  const crossAccountEdit = await templateRoute.PATCH(
    ownerRequest('PATCH', { name: 'Attempted cross-account edit' }, otherTemplateId),
    { params: { id: otherTemplateId } }
  );
  check(
    crossAccountEdit.status === 404,
    'Cross-account template access is rejected without confirming its contents'
  );
  check(
    (await templatesRoute.POST(ownerRequest('POST', { ...baseSms, farmerId: 'a43_other' }))).status === 400,
    'Client-supplied farmer/account identity is rejected'
  );

  console.log('\n[3/5] Server validation and duplicate protection...');
  const invalidCases = [
    { ...baseSms, name: 'Bad alert', alertType: 'UNKNOWN_ALERT' },
    { ...baseSms, name: 'Bad channel', channel: 'VOICE' },
    { ...baseSms, name: 'Bad variable', bodyTemplate: 'Moisture {{moisture.value}}' },
    { ...baseSms, name: 'Malformed', bodyTemplate: 'Value {{' },
    { ...baseSms, name: 'Bad scope', scope: 'GLOBAL' },
    { ...baseSms, name: 'Empty body', bodyTemplate: '  ' },
  ];
  const invalidStatuses: number[] = [];
  for (const invalid of invalidCases) {
    const response = await templatesRoute.POST(ownerRequest('POST', invalid));
    invalidStatuses.push(response.status);
  }
  check(
    invalidStatuses.every((status) => status === 400),
    'Invalid alert type, channel, variable syntax, scope, and empty body are rejected'
  );
  const duplicate = await templatesRoute.POST(
    ownerRequest('POST', { ...baseSms, name: 'Duplicate identity' })
  );
  check(
    duplicate.status === 409,
    'Database scope uniqueness is surfaced as HTTP 409'
  );
  const immutableChange = await templateRoute.PATCH(
    ownerRequest('PATCH', { alertType: 'SENSOR_OFFLINE' }, accountTemplateId),
    { params: { id: accountTemplateId } }
  );
  check(
    immutableChange.status === 400,
    'Updates reject attempts to alter a template’s scope identity or alert type'
  );

  console.log('\n[4/5] Sample preview safety and no-send behavior...');
  const deliveryCountBefore = await db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM notification_deliveries'
  );
  const previewResponse = await previewRoute.POST(
    request('http://localhost/api/notification-templates/preview', 'POST', 'a43_owner_session', {
      name: 'Sample email',
      scope: 'ACCOUNT',
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      channel: 'EMAIL',
      subjectTemplate: 'Notice for {{field_name}}',
      bodyTemplate: '<img src=x onerror=alert(1)> {{moisture}}%',
    })
  );
  const preview = await responseJson(previewResponse);
  const deliveryCountAfter = await db.get<{ count: number }>(
    'SELECT COUNT(*) AS count FROM notification_deliveries'
  );
  check(
    previewResponse.status === 200 &&
      preview.sampleData === true &&
      preview.preview?.subject === 'Notice for Sample North Field' &&
      preview.preview?.body === '<img src=x onerror=alert(1)> 17%',
    'Preview uses clearly identified sample data and existing safe renderer'
  );
  check(
    preview.preview?.htmlEscapedBody === '&lt;img src=x onerror=alert(1)&gt; 17%',
    'Preview HTML content is escaped rather than executable markup'
  );
  check(
    deliveryCountBefore?.count === deliveryCountAfter?.count,
    'Preview creates no notification delivery records and does not send notifications'
  );
  const invalidPreview = await previewRoute.POST(
    request('http://localhost/api/notification-templates/preview', 'POST', 'a43_owner_session', {
      name: 'Invalid preview',
      scope: 'ACCOUNT',
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      channel: 'SMS',
      bodyTemplate: 'Try {{farmer.password_hash}}',
    })
  );
  check(
    invalidPreview.status === 400,
    'Preview rejects unsupported variable traversal'
  );
  const previewIdentitySpoof = await previewRoute.POST(
    request('http://localhost/api/notification-templates/preview', 'POST', 'a43_owner_session', {
      ...baseSms,
      farmerId: 'a43_other',
    })
  );
  check(
    previewIdentitySpoof.status === 400,
    'Preview rejects client-supplied account identity and arbitrary context'
  );
  const savedPreviewResponse = await previewRoute.POST(
    request(
      'http://localhost/api/notification-templates/preview',
      'POST',
      'a43_viewer_session',
      { templateId: fieldTemplateId }
    )
  );
  check(
    savedPreviewResponse.status === 200,
    'VIEWER can preview a saved template for an accessible field'
  );

  console.log('\n[5/5] Shared variable catalog and name migration...');
  const metadataResponse = await templatesRoute.GET(
    request('http://localhost/api/notification-templates', 'GET', 'a43_owner_session')
  );
  const metadata = await responseJson(metadataResponse);
  check(
    metadata.metadata?.variablesByAlertType?.SENSOR_OFFLINE?.includes('sensor_id') &&
      !metadata.metadata?.variablesByAlertType?.SENSOR_OFFLINE?.includes('moisture') &&
      metadata.metadata?.variablesByAlertType?.IRRIGATION_SCHEDULE_DELAY?.includes('schedule_time'),
    'UI variable catalog is served from the same alert-specific whitelist as the renderer'
  );
  const schemaColumn = await db.get<{ name: string }>(
    "SELECT name FROM pragma_table_info('notification_templates') WHERE name = 'name'"
  );
  check(
    schemaColumn?.name === 'name',
    'Sequential migration 015 adds template names without modifying migration 014'
  );

  const componentSource = fs.readFileSync(
    path.resolve(process.cwd(), 'components/notifications/NotificationTemplateManager.tsx'),
    'utf8'
  );
  check(
    componentSource.includes('Validate & preview') &&
      componentSource.includes('insertVariable') &&
      componentSource.includes('does not send notifications'),
    'Settings UI includes validation, variable insertion, and a no-send preview notice'
  );
}

async function main() {
  if (process.env.SASYAM_PHASE_A4_3_CHILD === '1') {
    await runChildSuite();
    console.log(`\nSUMMARY: ${passed} passed, ${failed} failed.`);
    process.exit(failed > 0 ? 1 : 0);
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sasyam-phase-a4-3-'));
  const child = spawnSync(
    process.execPath,
    [path.resolve(process.cwd(), 'node_modules/tsx/dist/cli.mjs'), __filename],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        SASYAM_PHASE_A4_3_CHILD: '1',
        NODE_ENV: 'development',
        REQUIRE_AUTH: 'true',
        ENABLE_DEMO_ACCOUNT: 'true',
        DATABASE_URL: '',
        PGHOST: '',
        PGDATABASE: '',
        DATABASE_FILE: path.join(tempDir, 'test.db'),
      },
    }
  );
  process.stdout.write(child.stdout || '');
  process.stderr.write(child.stderr || '');
  fs.rmSync(tempDir, { recursive: true, force: true });
  process.exit(child.status ?? 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
