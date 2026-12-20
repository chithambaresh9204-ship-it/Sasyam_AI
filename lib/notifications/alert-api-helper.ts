import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess, type AccessLevel, type UserRole } from '@/lib/auth/rbac';
import { mapAlertRow } from '@/lib/notifications/alert-engine';
import type { AlertRecord } from '@/lib/db/types';

let dbInitialized = false;
export async function ensureAlertsDb(): Promise<void> {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

export function formatAlertResponse(
  mapped: AlertRecord,
  userRole: UserRole,
  fieldName?: string
): AlertRecord & {
  fieldName: string;
  userRole: UserRole;
  canOperate: boolean;
  metadata: Record<string, unknown>;
} {
  let metadata: Record<string, unknown> = {};
  if (mapped.metadataJson) {
    try {
      const parsed = JSON.parse(mapped.metadataJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        metadata = parsed as Record<string, unknown>;
      }
    } catch {
      metadata = {};
    }
  }
  return {
    ...mapped,
    fieldName: fieldName || String(metadata.fieldName || mapped.fieldId),
    userRole,
    canOperate: userRole === 'OWNER' || userRole === 'MANAGER',
    metadata,
  };
}

export function serializeAlertWithContext(
  row: any,
  userRole: UserRole,
  fieldName?: string
): AlertRecord & {
  fieldName: string;
  userRole: UserRole;
  canOperate: boolean;
  metadata: Record<string, unknown>;
} {
  return formatAlertResponse(
    mapAlertRow(row),
    userRole,
    fieldName || (row.field_name ? String(row.field_name) : undefined)
  );
}

export async function authorizeAlertAccess(
  req: NextRequest,
  alertId: string,
  requiredLevel: AccessLevel
): Promise<
  | {
      ok: true;
      farmer: { id: string };
      role: UserRole;
      row: any;
    }
  | {
      ok: false;
      response: NextResponse;
    }
> {
  await ensureAlertsDb();
  const farmer = await getAuthenticatedFarmer(req);
  if (!farmer) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      ),
    };
  }

  const row = await db.get<any>(
    `SELECT a.*, f.name AS field_name
     FROM alerts a
     JOIN fields f ON f.id = a.field_id
     WHERE a.id = ?`,
    [alertId]
  );

  if (!row) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: 'Alert not found' },
        { status: 404 }
      ),
    };
  }

  const perm = await checkFieldAccess(farmer.id, String(row.field_id), requiredLevel);
  if (!perm.allowed || !perm.role) {
    return {
      ok: false,
      response: NextResponse.json(
        { success: false, error: perm.error || 'Forbidden' },
        { status: perm.error === 'Field not found' ? 404 : 403 }
      ),
    };
  }

  return { ok: true, farmer: { id: farmer.id }, role: perm.role, row };
}
