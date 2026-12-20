import { db } from '@/lib/db';
import type {
  NotificationChannel,
  NotificationTemplateAlertType,
  NotificationTemplateLanguage,
  NotificationTemplateRecord,
} from '@/lib/db/types';
import { checkFieldAccess, getAccessibleFieldIds } from '@/lib/auth/rbac';
import { isAccountOwnerEligible } from '@/lib/auth/account-authorization';
import { getAvailableNotificationTemplateVariables, SUPPORTED_NOTIFICATION_ALERT_TYPES } from './template-renderer';
import { SUPPORTED_TEMPLATE_LANGUAGES, TEMPLATE_LANGUAGE_LABELS } from './language';

export interface ManagedNotificationTemplate extends NotificationTemplateRecord {
  name: string;
  scope: 'ACCOUNT' | 'FIELD';
  canManage: boolean;
}

export interface AccessibleTemplateField {
  id: string;
  name: string;
  role: 'OWNER' | 'MANAGER' | 'VIEWER';
  canManage: boolean;
}

export function mapNotificationTemplateRow(
  row: any
): NotificationTemplateRecord & { name: string } {
  return {
    id: String(row.id),
    name: String(row.name || 'Existing notification template'),
    farmerId: String(row.farmer_id),
    fieldId: row.field_id === null || row.field_id === undefined ? null : String(row.field_id),
    alertType: String(row.alert_type) as NotificationTemplateAlertType,
    channel: String(row.channel) as NotificationChannel,
    language: String(row.language) as NotificationTemplateLanguage,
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

export async function accountTemplateOwner(farmerId: string): Promise<boolean> {
  const farmer = await db.get<{ phone: string; email: string }>(
    'SELECT phone, email FROM farmers WHERE id = ?',
    [farmerId]
  );
  return farmer
    ? isAccountOwnerEligible(farmerId, farmer.phone, farmer.email)
    : false;
}

export async function getAccessibleTemplateFields(
  farmerId: string,
  requestedFieldId?: string | null
): Promise<AccessibleTemplateField[]> {
  const access = await getAccessibleFieldIds(farmerId);
  const candidates = requestedFieldId
    ? [requestedFieldId]
    : access.fieldIds;
  const fieldRows = await Promise.all(
    candidates.map(async (fieldId) => {
      const permission = await checkFieldAccess(farmerId, fieldId, 'VIEW');
      if (!permission.allowed || !permission.role) return null;
      const field = await db.get<{ id: string; name: string }>(
        'SELECT id, name FROM fields WHERE id = ?',
        [fieldId]
      );
      if (!field) return null;
      return {
        id: field.id,
        name: field.name,
        role: permission.role,
        canManage: permission.role === 'OWNER' || permission.role === 'MANAGER',
      } satisfies AccessibleTemplateField;
    })
  );
  return fieldRows.filter((field): field is AccessibleTemplateField => Boolean(field));
}

export async function listManagedNotificationTemplates(
  farmerId: string,
  requestedFieldId?: string | null
): Promise<{
  templates: ManagedNotificationTemplate[];
  fields: AccessibleTemplateField[];
  canManageAccount: boolean;
}> {
  const fields = await getAccessibleTemplateFields(farmerId, requestedFieldId);
  if (requestedFieldId && fields.length === 0) {
    return { templates: [], fields: [], canManageAccount: false };
  }
  const canManageAccount = await accountTemplateOwner(farmerId);
  const ownerIds = Array.from(
    new Set([
      ...(canManageAccount ? [farmerId] : []),
      ...(
        fields.length > 0
          ? await db.all<{ farmer_id: string }>(
              `SELECT DISTINCT farmer_id FROM fields WHERE id IN (${fields.map(() => '?').join(', ')})`,
              fields.map((field) => field.id)
            )
          : []
      ).map((row) => row.farmer_id),
    ])
  );
  if (ownerIds.length === 0) {
    return { templates: [], fields, canManageAccount };
  }

  const predicates: string[] = [];
  const params: unknown[] = [];
  predicates.push(
    `(template.field_id IS NULL AND template.farmer_id IN (${ownerIds.map(() => '?').join(', ')}))`
  );
  params.push(...ownerIds);
  if (fields.length > 0) {
    predicates.push(
      `(template.field_id IN (${fields.map(() => '?').join(', ')}) AND template.farmer_id IN (${ownerIds
        .map(() => '?')
        .join(', ')}))`
    );
    params.push(...fields.map((field) => field.id), ...ownerIds);
  }

  const rows = await db.all<any>(
    `SELECT template.*
     FROM notification_templates template
     WHERE ${predicates.join(' OR ')}
     ORDER BY template.updated_at DESC, template.id`,
    params
  );
  const fieldRoleMap = new Map(fields.map((field) => [field.id, field.role]));
  const templates = rows.map((row) => {
    const template = mapNotificationTemplateRow(row);
    const scope: 'FIELD' | 'ACCOUNT' = template.fieldId ? 'FIELD' : 'ACCOUNT';
    const role = template.fieldId ? fieldRoleMap.get(template.fieldId) : null;
    return {
      ...template,
      scope,
      canManage: scope === 'FIELD'
        ? role === 'OWNER' || role === 'MANAGER'
        : template.farmerId === farmerId && canManageAccount,
    };
  });
  return { templates, fields, canManageAccount };
}

export async function canViewNotificationTemplate(
  farmerId: string,
  template: Pick<NotificationTemplateRecord, 'farmerId' | 'fieldId'>
): Promise<boolean> {
  if (template.fieldId) {
    const permission = await checkFieldAccess(farmerId, template.fieldId, 'VIEW');
    if (!permission.allowed) return false;
    const field = await db.get<{ farmer_id: string }>(
      'SELECT farmer_id FROM fields WHERE id = ?',
      [template.fieldId]
    );
    return field?.farmer_id === template.farmerId;
  }

  if (template.farmerId === farmerId && (await accountTemplateOwner(farmerId))) {
    return true;
  }
  const access = await getAccessibleFieldIds(farmerId);
  if (access.fieldIds.length === 0) return false;
  const field = await db.get<{ id: string }>(
    `SELECT id FROM fields
     WHERE farmer_id = ? AND id IN (${access.fieldIds.map(() => '?').join(', ')})
     LIMIT 1`,
    [template.farmerId, ...access.fieldIds]
  );
  return Boolean(field);
}

export async function canManageNotificationTemplate(
  farmerId: string,
  template: Pick<NotificationTemplateRecord, 'farmerId' | 'fieldId'>
): Promise<boolean> {
  if (!template.fieldId) {
    return template.farmerId === farmerId && (await accountTemplateOwner(farmerId));
  }
  const permission = await checkFieldAccess(farmerId, template.fieldId, 'OPERATE');
  if (!permission.allowed) return false;
  const field = await db.get<{ farmer_id: string }>(
    'SELECT farmer_id FROM fields WHERE id = ?',
    [template.fieldId]
  );
  return field?.farmer_id === template.farmerId;
}

export function getNotificationTemplateMetadata() {
  return {
    alertTypes: [...SUPPORTED_NOTIFICATION_ALERT_TYPES],
    channels: ['SMS', 'EMAIL', 'PUSH'] as const,
    language: 'en' as const,
    languages: [...SUPPORTED_TEMPLATE_LANGUAGES],
    languageLabels: { ...TEMPLATE_LANGUAGE_LABELS },
    variablesByAlertType: Object.fromEntries(
      SUPPORTED_NOTIFICATION_ALERT_TYPES.map((alertType) => [
        alertType,
        getAvailableNotificationTemplateVariables(alertType),
      ])
    ),
  };
}
