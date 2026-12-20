import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import { escapeHtml } from '@/lib/notifications/sendgrid-email-service';
import {
  accountTemplateOwner,
  canViewNotificationTemplate,
} from '@/lib/notifications/template-management';
import {
  NotificationTemplateError,
  getAvailableNotificationTemplateVariables,
  renderNotificationTemplate,
  validateNotificationTemplateInput,
} from '@/lib/notifications/template-renderer';
import type {
  NotificationChannel,
  NotificationTemplateAlertType,
  NotificationTemplateRecord,
} from '@/lib/db/types';

export const dynamic = 'force-dynamic';

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };
const DRAFT_KEYS = new Set([
  'name',
  'scope',
  'fieldId',
  'alertType',
  'channel',
  'language',
  'subjectTemplate',
  'titleTemplate',
  'bodyTemplate',
]);

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function validateName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim();
  return name && name.length <= 96 && !/[\u0000-\u001F\u007F]/.test(name)
    ? name
    : null;
}

function mapTemplate(row: any): NotificationTemplateRecord {
  return {
    id: String(row.id),
    farmerId: String(row.farmer_id),
    fieldId: row.field_id === null || row.field_id === undefined ? null : String(row.field_id),
    alertType: String(row.alert_type) as NotificationTemplateAlertType,
    channel: String(row.channel) as NotificationChannel,
    language: String(row.language) as 'en',
    subjectTemplate:
      row.subject_template === null || row.subject_template === undefined
        ? null
        : String(row.subject_template),
    titleTemplate:
      row.title_template === null || row.title_template === undefined
        ? null
        : String(row.title_template),
    bodyTemplate: String(row.body_template),
    enabled: row.enabled === true || row.enabled === 1 || row.enabled === '1' || row.enabled === 't',
    createdBy: row.created_by ? String(row.created_by) : null,
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function buildSampleVariables(alertType: string): Record<string, unknown> {
  const nowIso = new Date().toISOString();
  const values: Record<string, unknown> = {
    field_name: 'Sample North Field',
    field_id: 'sample-field-01',
    alert_type: alertType,
    current_time: nowIso,
    alert_time: nowIso,
    farmer_name: 'Sample Farmer',
    crop_name: 'Cotton',
    moisture: 17,
    threshold: 20,
    sensor_name: 'Sasyam Soil Sensor',
    sensor_id: 'SAMPLE-SENSOR-01',
    last_reading_time: '2026-01-15T10:00:00.000Z',
    schedule_time: '2026-01-15T12:00:00.000Z',
    scheduled_time: '2026-01-15T12:00:00.000Z',
    execution_status: 'FAILED',
    irrigation_status: 'FAILED',
  };
  return Object.fromEntries(
    getAvailableNotificationTemplateVariables(alertType)
      .filter((name) => Object.prototype.hasOwnProperty.call(values, name))
      .map((name) => [name, values[name]])
  );
}

export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required.' },
        { status: 401, headers: PRIVATE_HEADERS }
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request body.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }
    if (!isObject(body)) {
      return NextResponse.json(
        { success: false, error: 'Preview request must be a JSON object.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }

    let template: NotificationTemplateRecord;
    let name = '';
    if (typeof body.templateId === 'string') {
      if (Object.keys(body).some((key) => key !== 'templateId')) {
        return NextResponse.json(
          { success: false, error: 'Saved-template preview accepts only templateId.' },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      const row = await db.get<any>(
        'SELECT * FROM notification_templates WHERE id = ?',
        [body.templateId]
      );
      if (!row) {
        return NextResponse.json(
          { success: false, error: 'Notification template not found.' },
          { status: 404, headers: PRIVATE_HEADERS }
        );
      }
      template = mapTemplate(row);
      if (!(await canViewNotificationTemplate(farmer.id, template))) {
        return NextResponse.json(
          { success: false, error: 'Notification template not found.' },
          { status: 404, headers: PRIVATE_HEADERS }
        );
      }
      name = String(row.name || 'Existing notification template');
    } else {
      const unknownKeys = Object.keys(body).filter((key) => !DRAFT_KEYS.has(key));
      if (unknownKeys.length > 0) {
        return NextResponse.json(
          { success: false, error: `Unsupported preview properties: ${unknownKeys.join(', ')}.` },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      name = validateName(body.name) || '';
      if (!name) {
        return NextResponse.json(
          { success: false, error: 'Template name must contain 1 to 96 safe characters.' },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      if (body.scope !== 'ACCOUNT' && body.scope !== 'FIELD') {
        return NextResponse.json(
          { success: false, error: 'scope must be ACCOUNT or FIELD.' },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }

      let farmerId = farmer.id;
      let fieldId: string | null = null;
      if (body.scope === 'FIELD') {
        if (typeof body.fieldId !== 'string' || !body.fieldId.trim()) {
          return NextResponse.json(
            { success: false, error: 'fieldId is required for FIELD previews.' },
            { status: 400, headers: PRIVATE_HEADERS }
          );
        }
        fieldId = body.fieldId.trim();
        const access = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
        if (!access.allowed) {
          return NextResponse.json(
            { success: false, error: access.error || 'Forbidden.' },
            {
              status: access.error === 'Field not found' ? 404 : 403,
              headers: PRIVATE_HEADERS,
            }
          );
        }
        const field = await db.get<{ farmer_id: string }>(
          'SELECT farmer_id FROM fields WHERE id = ?',
          [fieldId]
        );
        if (!field) {
          return NextResponse.json(
            { success: false, error: 'Field not found.' },
            { status: 404, headers: PRIVATE_HEADERS }
          );
        }
        farmerId = field.farmer_id;
      } else if (!(await accountTemplateOwner(farmer.id))) {
        return NextResponse.json(
          { success: false, error: 'Account-level template preview requires OWNER access.' },
          { status: 403, headers: PRIVATE_HEADERS }
        );
      }

      const validation = validateNotificationTemplateInput({
        id: 'preview-template',
        farmerId,
        fieldId,
        alertType: body.alertType,
        channel: body.channel,
        language: body.language ?? 'en',
        subjectTemplate: body.subjectTemplate ?? null,
        titleTemplate: body.titleTemplate ?? null,
        bodyTemplate: body.bodyTemplate,
        enabled: true,
        createdBy: farmer.id,
        updatedBy: farmer.id,
      });
      if (!validation.valid || !validation.normalized) {
        return NextResponse.json(
          { success: false, errors: validation.errors },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      const validatedAt = new Date().toISOString();
      template = {
        ...validation.normalized,
        createdAt: validatedAt,
        updatedAt: validatedAt,
      };
    }

    try {
      const sampleData = buildSampleVariables(template.alertType);
      const rendered = renderNotificationTemplate(template, sampleData);
      return NextResponse.json(
        {
          success: true,
          sampleData: true,
          templateName: name,
          preview: {
            subject: rendered.subject ?? null,
            title: rendered.title ?? null,
            body: rendered.body,
            language: template.language,
            smsSegments: rendered.smsSegments ?? null,
            htmlEscapedBody:
              template.channel === 'EMAIL' ? escapeHtml(rendered.body) : null,
          },
        },
        { headers: PRIVATE_HEADERS }
      );
    } catch (error) {
      if (error instanceof NotificationTemplateError) {
        return NextResponse.json(
          { success: false, error: 'Template preview validation failed.' },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      throw error;
    }
  } catch (error) {
    console.error('[/api/notification-templates/preview POST Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Unable to preview this notification template.' },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }
}
