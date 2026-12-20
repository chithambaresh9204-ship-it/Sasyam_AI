import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import {
  canManageNotificationTemplate,
  canViewNotificationTemplate,
  mapNotificationTemplateRow,
} from '@/lib/notifications/template-management';
import { validateNotificationTemplateInput } from '@/lib/notifications/template-renderer';

export const dynamic = 'force-dynamic';

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };
const UPDATE_KEYS = new Set([
  'name',
  'subjectTemplate',
  'titleTemplate',
  'bodyTemplate',
  'enabled',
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
  if (!name || name.length > 96 || /[\u0000-\u001F\u007F]/.test(name)) {
    return null;
  }
  return name;
}

function isUniqueViolation(error: unknown): boolean {
  const value = error as { code?: string; message?: string };
  const message = String(value?.message || '').toLowerCase();
  return (
    value?.code === '23505' ||
    value?.code === 'SQLITE_CONSTRAINT' ||
    value?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    message.includes('unique constraint') ||
    message.includes('duplicate key')
  );
}

type RouteContext = { params: { id: string } };

export async function PATCH(req: NextRequest, { params }: RouteContext) {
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
        { success: false, error: 'Template update must be a JSON object.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }
    const unknownKeys = Object.keys(body).filter((key) => !UPDATE_KEYS.has(key));
    if (unknownKeys.length > 0) {
      return NextResponse.json(
        { success: false, error: `Unsupported template properties: ${unknownKeys.join(', ')}.` },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }
    if (Object.keys(body).length === 0) {
      return NextResponse.json(
        { success: false, error: 'At least one template property must be updated.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }

    const existing = await db.get<any>(
      'SELECT * FROM notification_templates WHERE id = ?',
      [params.id]
    );
    if (!existing) {
      return NextResponse.json(
        { success: false, error: 'Notification template not found.' },
        { status: 404, headers: PRIVATE_HEADERS }
      );
    }
    const templateScope = {
      farmerId: String(existing.farmer_id),
      fieldId:
        existing.field_id === null || existing.field_id === undefined
          ? null
          : String(existing.field_id),
    };
    if (!(await canViewNotificationTemplate(farmer.id, templateScope))) {
      return NextResponse.json(
        { success: false, error: 'Notification template not found.' },
        { status: 404, headers: PRIVATE_HEADERS }
      );
    }
    if (!(await canManageNotificationTemplate(farmer.id, templateScope))) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: You cannot manage this notification template.' },
        { status: 403, headers: PRIVATE_HEADERS }
      );
    }

    const name = body.name === undefined ? String(existing.name) : validateName(body.name);
    if (!name) {
      return NextResponse.json(
        { success: false, error: 'Template name must contain 1 to 96 safe characters.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      return NextResponse.json(
        { success: false, error: 'enabled must be a boolean.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }

    const validation = validateNotificationTemplateInput({
      id: String(existing.id),
      farmerId: templateScope.farmerId,
      fieldId: templateScope.fieldId,
      alertType: String(existing.alert_type),
      channel: String(existing.channel),
      language: String(existing.language),
      subjectTemplate:
        body.subjectTemplate === undefined
          ? existing.subject_template
          : body.subjectTemplate,
      titleTemplate:
        body.titleTemplate === undefined
          ? existing.title_template
          : body.titleTemplate,
      bodyTemplate:
        body.bodyTemplate === undefined
          ? existing.body_template
          : body.bodyTemplate,
      enabled: body.enabled === undefined
        ? existing.enabled === true || existing.enabled === 1 || existing.enabled === '1' || existing.enabled === 't'
        : body.enabled,
      createdBy: existing.created_by ? String(existing.created_by) : null,
      updatedBy: farmer.id,
    });
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json(
        { success: false, errors: validation.errors },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }

    const updated = validation.normalized;
    const now = new Date().toISOString();
    try {
      await db.run(
        `UPDATE notification_templates
         SET name = ?,
             subject_template = ?,
             title_template = ?,
             body_template = ?,
             enabled = ?,
             updated_by = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          name,
          updated.subjectTemplate,
          updated.titleTemplate,
          updated.bodyTemplate,
          db.toBool(updated.enabled),
          farmer.id,
          now,
          params.id,
        ]
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        return NextResponse.json(
          { success: false, error: 'A template already exists for this scope, alert type, channel, and language.' },
          { status: 409, headers: PRIVATE_HEADERS }
        );
      }
      throw error;
    }
    const template = await db.get<any>(
      'SELECT * FROM notification_templates WHERE id = ?',
      [params.id]
    );
    return NextResponse.json(
      {
        success: true,
        template: template ? mapNotificationTemplateRow(template) : null,
      },
      { headers: PRIVATE_HEADERS }
    );
  } catch (error) {
    console.error('[/api/notification-templates/[id] PATCH Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to update notification template.' },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }
}
