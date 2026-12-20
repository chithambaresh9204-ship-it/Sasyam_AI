import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  accountTemplateOwner,
  getNotificationTemplateMetadata,
  listManagedNotificationTemplates,
  mapNotificationTemplateRow,
} from '@/lib/notifications/template-management';
import { validateNotificationTemplateInput } from '@/lib/notifications/template-renderer';

export const dynamic = 'force-dynamic';

const PRIVATE_HEADERS = { 'Cache-Control': 'private, no-store' };
const CREATE_KEYS = new Set([
  'name',
  'scope',
  'fieldId',
  'alertType',
  'channel',
  'language',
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
  if (
    !name ||
    name.length > 96 ||
    /[\u0000-\u001F\u007F]/.test(name)
  ) {
    return null;
  }
  return name;
}

async function getTemplateById(id: string) {
  return db.get<any>('SELECT * FROM notification_templates WHERE id = ?', [id]);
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

export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required.' },
        { status: 401, headers: PRIVATE_HEADERS }
      );
    }

    const fieldId = new URL(req.url).searchParams.get('fieldId')?.trim() || null;
    if (fieldId) {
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
    }

    const listing = await listManagedNotificationTemplates(farmer.id, fieldId);
    return NextResponse.json(
      {
        success: true,
        templates: listing.templates,
        fields: listing.fields,
        permissions: { canManageAccount: listing.canManageAccount },
        metadata: getNotificationTemplateMetadata(),
      },
      { headers: PRIVATE_HEADERS }
    );
  } catch (error) {
    console.error('[/api/notification-templates GET Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to load notification templates.' },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }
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
        { success: false, error: 'Template must be a JSON object.' },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }
    const unknownKeys = Object.keys(body).filter((key) => !CREATE_KEYS.has(key));
    if (unknownKeys.length > 0) {
      return NextResponse.json(
        { success: false, error: `Unsupported template properties: ${unknownKeys.join(', ')}.` },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }

    const name = validateName(body.name);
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
    if (body.scope === 'ACCOUNT') {
      if (body.fieldId !== undefined && body.fieldId !== null && body.fieldId !== '') {
        return NextResponse.json(
          { success: false, error: 'Account templates cannot be associated with a field.' },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      if (!(await accountTemplateOwner(farmer.id))) {
        return NextResponse.json(
          { success: false, error: 'Only an account OWNER can manage account templates.' },
          { status: 403, headers: PRIVATE_HEADERS }
        );
      }
    } else {
      if (typeof body.fieldId !== 'string' || !body.fieldId.trim()) {
        return NextResponse.json(
          { success: false, error: 'fieldId is required for FIELD templates.' },
          { status: 400, headers: PRIVATE_HEADERS }
        );
      }
      fieldId = body.fieldId.trim();
      const access = await checkFieldAccess(farmer.id, fieldId, 'OPERATE');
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
    }

    const id = `ntpl-${crypto.randomUUID()}`;
    const validation = validateNotificationTemplateInput({
      id,
      farmerId,
      fieldId,
      alertType: body.alertType,
      channel: body.channel,
      language: body.language ?? 'en',
      subjectTemplate: body.subjectTemplate ?? null,
      titleTemplate: body.titleTemplate ?? null,
      bodyTemplate: body.bodyTemplate,
      enabled: body.enabled === undefined ? true : body.enabled,
      createdBy: farmer.id,
      updatedBy: farmer.id,
    });
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json(
        { success: false, errors: validation.errors },
        { status: 400, headers: PRIVATE_HEADERS }
      );
    }

    const template = validation.normalized;
    const now = new Date().toISOString();
    try {
      await db.transaction(async (transaction) => {
        await transaction.run(
          `INSERT INTO notification_templates
           (id, name, farmer_id, field_id, alert_type, channel, language,
            subject_template, title_template, body_template, enabled,
            created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            template.id,
            name,
            template.farmerId,
            template.fieldId,
            template.alertType,
            template.channel,
            template.language,
            template.subjectTemplate,
            template.titleTemplate,
            template.bodyTemplate,
            db.toBool(template.enabled),
            farmer.id,
            farmer.id,
            now,
            now,
          ]
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return NextResponse.json(
          { success: false, error: 'A template already exists for this scope, alert type, channel, and language.' },
          { status: 409, headers: PRIVATE_HEADERS }
        );
      }
      throw error;
    }

    const created = await getTemplateById(id);
    return NextResponse.json(
      {
        success: true,
        template: created ? mapNotificationTemplateRow(created) : null,
      },
      { status: 201, headers: PRIVATE_HEADERS }
    );
  } catch (error) {
    console.error('[/api/notification-templates POST Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Failed to create notification template.' },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }
}
