import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess, UserRole } from '@/lib/auth/rbac';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * GET /api/irrigation/schedules
 * Returns scheduled and past irrigation cycles for the authenticated farmer's fields.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const fieldId = searchParams.get('fieldId');
    const status = searchParams.get('status');
    const date = searchParams.get('date');
    const priority = searchParams.get('priority')?.toUpperCase();

    const parsedDate = date ? new Date(`${date}T00:00:00.000Z`) : null;
    if (
      date &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !parsedDate ||
        !Number.isFinite(parsedDate.getTime()) ||
        parsedDate.toISOString().slice(0, 10) !== date)
    ) {
      return NextResponse.json(
        { success: false, error: 'date must use YYYY-MM-DD format.' },
        { status: 400 }
      );
    }
    if (priority && !['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(priority)) {
      return NextResponse.json(
        { success: false, error: 'priority must be CRITICAL, HIGH, MEDIUM, or LOW.' },
        { status: 400 }
      );
    }

    if (fieldId) {
      const access = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
      if (!access.allowed) {
        const code = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json({ success: false, error: access.error }, { status: code });
      }
    }

    let query = `
      SELECT 
        s.*,
        f.name as field_name,
        f.crop_type,
        f.area_acres,
        f.irrigation_method as field_irrigation_method,
        f.irrigation_method_confirmed as field_irrigation_method_confirmed,
        f.irrigation_method_recommendation as field_irrigation_method_recommendation,
        f.max_cycle_duration_min as field_max_cycle_duration_min
      FROM irrigation_schedules s
      JOIN fields f ON s.field_id = f.id
      WHERE 1 = 1
    `;
    const params: any[] = [];

    if (fieldId) {
      query += ' AND s.field_id = ?';
      params.push(fieldId);
    }

    if (status) {
      query += ' AND s.status = ?';
      params.push(status.toUpperCase());
    }

    if (date) {
      query += ' AND substr(s.scheduled_time, 1, 10) = ?';
      params.push(date);
    }

    if (priority) {
      query += ' AND s.priority = ?';
      params.push(priority);
    }

    query += ' ORDER BY s.scheduled_time ASC, COALESCE(s.cycle_index, 1) ASC LIMIT 500';

    const rawSchedules = await db.all<any>(query, params);
    const accessCache = new Map<string, { allowed: boolean; role: UserRole | null }>();
    const schedules: any[] = [];

    for (const row of rawSchedules) {
      let cached = accessCache.get(row.field_id);
      if (cached === undefined) {
        const perm = await checkFieldAccess(farmer.id, row.field_id, 'VIEW');
        cached = { allowed: perm.allowed, role: perm.role };
        accessCache.set(row.field_id, cached);
      }
      if (cached.allowed) {
        schedules.push({
          ...row,
          userRole: cached.role,
        });
      }
    }

    return NextResponse.json({
      success: true,
      data: schedules,
    });
  } catch (err: any) {
    console.error('[/api/irrigation/schedules GET Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
