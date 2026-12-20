/**
 * Sasyam AI — Role-Based Access Control (RBAC) & Shared Field Authorization
 * Roles:
 * - OWNER: Full administrative and operational control over fields
 * - MANAGER: Can monitor fields and trigger/schedule irrigation; cannot delete fields or invite users
 * - VIEWER: Read-only access to dashboard, charts, reports; action buttons are not rendered
 */

import { db } from '@/lib/db';

export type UserRole = 'OWNER' | 'MANAGER' | 'VIEWER';
export type AccessLevel = 'VIEW' | 'OPERATE' | 'ADMIN';

export interface FieldPermissionCheck {
  allowed: boolean;
  role: UserRole | null;
  error?: string;
}

export function doesMembershipCoverField(fieldIdsRaw: unknown, targetFieldId: string): boolean {
  if (typeof fieldIdsRaw !== 'string') return false;
  const trimmed = fieldIdsRaw.trim();
  if (!trimmed) return false;
  if (trimmed === '*') return true;
  try {
    const ids: unknown = JSON.parse(trimmed);
    if (Array.isArray(ids)) {
      return ids.map((item) => String(item).trim()).includes(targetFieldId);
    }
  } catch {
    // Fall back to comma-separated list
  }
  return trimmed
    .split(',')
    .map((s) => s.trim())
    .includes(targetFieldId);
}

function getPhoneVariants(rawPhone: string | null | undefined): string[] {
  if (!rawPhone) return [];
  const trimmed = rawPhone.trim();
  const digits = trimmed.replace(/\D/g, '');
  const variants = new Set<string>([trimmed]);
  if (digits.length === 10) {
    variants.add(digits);
    variants.add(`+91${digits}`);
  } else if (digits.length === 12 && digits.startsWith('91')) {
    variants.add(digits.slice(2));
    variants.add(`+${digits}`);
  }
  return Array.from(variants);
}

/**
 * Validates if the authenticated farmer has sufficient role permissions for a specific field.
 */
export async function checkFieldAccess(
  farmerId: string,
  fieldId: string,
  requiredLevel: AccessLevel
): Promise<FieldPermissionCheck> {
  // 1. Direct Field Ownership Check (OWNER role)
  const ownedField = await db.get<{ id: string; farmer_id: string }>(
    'SELECT id, farmer_id FROM fields WHERE id = ?',
    [fieldId]
  );

  if (!ownedField) {
    return { allowed: false, role: null, error: 'Field not found' };
  }

  if (ownedField.farmer_id === farmerId) {
    return { allowed: true, role: 'OWNER' };
  }

  // 2. Delegated Membership Check
  const farmer = await db.get<{ phone: string; email: string }>(
    'SELECT phone, email FROM farmers WHERE id = ?',
    [farmerId]
  );

  if (!farmer) {
    return { allowed: false, role: null, error: 'User not found' };
  }

  const phoneVariants = getPhoneVariants(farmer.phone);
  const phonePlaceholders = phoneVariants.map(() => '?').join(', ');
  const memberships = await db.all<any>(
    `SELECT * FROM field_memberships 
     WHERE owner_id = ? 
       AND (
         ${phoneVariants.length > 0 ? `member_phone IN (${phonePlaceholders})` : '1=0'}
         OR (member_email IS NOT NULL AND LOWER(member_email) = LOWER(?))
       )
       AND status = 'ACTIVE'`,
    [ownedField.farmer_id, ...phoneVariants, farmer.email]
  );

  if (!memberships || memberships.length === 0) {
    return {
      allowed: false,
      role: null,
      error: 'You do not have permission to access this field',
    };
  }

  // Check if field is included in granted field IDs
  const activeMembership = memberships.find((m) => doesMembershipCoverField(m.field_ids, fieldId));

  if (!activeMembership) {
    return {
      allowed: false,
      role: null,
      error: 'Access has not been granted for this specific plot',
    };
  }

  const role: UserRole = activeMembership.role === 'MANAGER' ? 'MANAGER' : 'VIEWER';

  // Role Capability Matrix:
  // - ADMIN: OWNER only
  // - OPERATE: OWNER, MANAGER
  // - VIEW: OWNER, MANAGER, VIEWER
  if (requiredLevel === 'ADMIN') {
    return {
      allowed: false,
      role,
      error: 'Administrator permissions required. Only field owners can perform this action.',
    };
  }

  if (requiredLevel === 'OPERATE' && role === 'VIEWER') {
    return {
      allowed: false,
      role,
      error: 'Read-only access: Viewers cannot trigger irrigation valves or modify schedules.',
    };
  }

  return { allowed: true, role };
}

/**
 * Returns all field IDs accessible to this farmer (owned + shared memberships)
 */
export async function getAccessibleFieldIds(farmerId: string): Promise<{ fieldIds: string[]; roleMap: Record<string, UserRole> }> {
  const roleMap: Record<string, UserRole> = {};

  // Owned fields
  const ownedFields = await db.all<{ id: string }>('SELECT id FROM fields WHERE farmer_id = ?', [farmerId]);
  for (const f of ownedFields) {
    roleMap[f.id] = 'OWNER';
  }

  // Shared memberships
  const farmer = await db.get<{ phone: string; email: string }>('SELECT phone, email FROM farmers WHERE id = ?', [farmerId]);
  if (farmer) {
    const phoneVariants = getPhoneVariants(farmer.phone);
    const phonePlaceholders = phoneVariants.map(() => '?').join(', ');
    const memberships = await db.all<any>(
      `SELECT * FROM field_memberships 
       WHERE (
         ${phoneVariants.length > 0 ? `member_phone IN (${phonePlaceholders})` : '1=0'}
         OR (member_email IS NOT NULL AND LOWER(member_email) = LOWER(?))
       )
         AND status = 'ACTIVE'`,
      [...phoneVariants, farmer.email]
    );

    for (const m of memberships) {
      const assignedRole: UserRole = m.role === 'MANAGER' ? 'MANAGER' : 'VIEWER';
      if (m.field_ids === '*') {
        const ownerFields = await db.all<{ id: string }>('SELECT id FROM fields WHERE farmer_id = ?', [m.owner_id]);
        for (const ofield of ownerFields) {
          if (!roleMap[ofield.id]) roleMap[ofield.id] = assignedRole;
        }
      } else {
        try {
          const ids = JSON.parse(m.field_ids);
          if (Array.isArray(ids)) {
            for (const id of ids) {
              if (!roleMap[id]) roleMap[id] = assignedRole;
            }
          }
        } catch {
          for (const id of m.field_ids.split(',')) {
            const cleanId = id.trim();
            if (cleanId && !roleMap[cleanId]) roleMap[cleanId] = assignedRole;
          }
        }
      }
    }
  }

  return { fieldIds: Object.keys(roleMap), roleMap };
}
