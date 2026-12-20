import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess, getAccessibleFieldIds, type UserRole } from '@/lib/auth/rbac';
import { runOperationalAlertSweep } from '@/lib/notifications/alert-engine';
import {
  ensureAlertsDb,
  serializeAlertWithContext,
} from '@/lib/notifications/alert-api-helper';
import { isValidAlertSeverity } from '@/lib/notifications/validation';

export const dynamic = 'force-dynamic';

const VALID_ALERT_STATUSES = new Set(['ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'MUTED']);

/**
 * GET /api/alerts
 * Lists persistent alerts scoped strictly to fields accessible to the authenticated farmer.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureAlertsDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const fieldIdParam = searchParams.get('fieldId')?.trim() || '';
    const statusParam = searchParams.get('status')?.trim().toUpperCase() || '';
    const severityParam = searchParams.get('severity')?.trim().toUpperCase() || '';
    const alertTypeParam = searchParams.get('alertType')?.trim().toUpperCase() || '';
    const evaluateParam = searchParams.get('evaluate') === 'true';
    const rawLimit = Number(searchParams.get('limit') || '100');
    const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 200) : 100;

    if (severityParam && severityParam !== 'ALL' && !isValidAlertSeverity(severityParam)) {
      return NextResponse.json(
        { success: false, error: 'severity must be INFO, WARNING, CRITICAL, or ALL.' },
        { status: 400 }
      );
    }

    const requestedStatuses = statusParam && statusParam !== 'ALL'
      ? statusParam.split(',').map((s) => s.trim()).filter(Boolean)
      : [];
    for (const s of requestedStatuses) {
      if (!VALID_ALERT_STATUSES.has(s)) {
        return NextResponse.json(
          { success: false, error: `Invalid alert status filter "${s}".` },
          { status: 400 }
        );
      }
    }

    let allowedFieldIds: string[] = [];
    let roleMap: Record<string, UserRole> = {};

    if (fieldIdParam) {
      const perm = await checkFieldAccess(farmer.id, fieldIdParam, 'VIEW');
      if (!perm.allowed || !perm.role) {
        return NextResponse.json(
          { success: false, error: perm.error || 'Forbidden' },
          { status: perm.error === 'Field not found' ? 404 : 403 }
        );
      }
      allowedFieldIds = [fieldIdParam];
      roleMap[fieldIdParam] = perm.role;
    } else {
      const access = await getAccessibleFieldIds(farmer.id);
      allowedFieldIds = access.fieldIds;
      roleMap = access.roleMap;
    }

    if (allowedFieldIds.length === 0) {
      return NextResponse.json({
        success: true,
        alerts: [],
        summary: {
          total: 0,
          active: 0,
          acknowledged: 0,
          muted: 0,
          resolved: 0,
          criticalActive: 0,
        },
        weeklyTrend: [],
      });
    }

    if (evaluateParam) {
      for (const fid of allowedFieldIds) {
        try {
          await runOperationalAlertSweep({ fieldId: fid });
        } catch (sweepErr) {
          console.error(`[AlertEngine] Non-fatal GET sweep error for field ${fid}:`, sweepErr);
        }
      }
    }

    const fieldPlaceholders = allowedFieldIds.map(() => '?').join(', ');
    const whereClauses: string[] = [`a.field_id IN (${fieldPlaceholders})`];
    const queryParams: unknown[] = [...allowedFieldIds];

    if (requestedStatuses.length > 0) {
      const statusPlaceholders = requestedStatuses.map(() => '?').join(', ');
      whereClauses.push(`a.status IN (${statusPlaceholders})`);
      queryParams.push(...requestedStatuses);
    }

    if (severityParam && severityParam !== 'ALL') {
      whereClauses.push('a.severity = ?');
      queryParams.push(severityParam);
    }

    if (alertTypeParam && alertTypeParam !== 'ALL') {
      whereClauses.push('a.alert_type = ?');
      queryParams.push(alertTypeParam);
    }

    const rows = await db.all<any>(
      `SELECT a.*, f.name AS field_name
       FROM alerts a
       JOIN fields f ON f.id = a.field_id
       WHERE ${whereClauses.join(' AND ')}
       ORDER BY
         CASE WHEN a.status = 'ACTIVE' THEN 0 WHEN a.status = 'ACKNOWLEDGED' THEN 1 WHEN a.status = 'MUTED' THEN 2 ELSE 3 END ASC,
         CASE WHEN a.severity = 'CRITICAL' THEN 0 WHEN a.severity = 'WARNING' THEN 1 ELSE 2 END ASC,
         a.last_occurred_at DESC
       LIMIT ?`,
      [...queryParams, limit]
    );

    // Fetch un-status-filtered summary counts & 7-day trend across the authorized field scope
    const scopeRows = await db.all<{
      status: string;
      severity: string;
      first_occurred_at: string;
    }>(
      `SELECT status, severity, first_occurred_at
       FROM alerts
       WHERE field_id IN (${fieldPlaceholders})`,
      allowedFieldIds
    );

    const summary = {
      total: scopeRows.length,
      active: 0,
      acknowledged: 0,
      muted: 0,
      resolved: 0,
      criticalActive: 0,
    };

    const today = new Date();
    const dayBuckets: Array<{ day: string; date: string; count: number }> = [];
    const dayCountMap = new Map<string, number>();
    for (let i = 6; i >= 0; i -= 1) {
      const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
      const isoDate = d.toISOString().slice(0, 10);
      const dayLabel = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
      dayBuckets.push({ day: dayLabel, date: isoDate, count: 0 });
      dayCountMap.set(isoDate, 0);
    }

    for (const r of scopeRows) {
      if (r.status === 'ACTIVE') summary.active += 1;
      else if (r.status === 'ACKNOWLEDGED') summary.acknowledged += 1;
      else if (r.status === 'MUTED') summary.muted += 1;
      else if (r.status === 'RESOLVED') summary.resolved += 1;

      if (r.status === 'ACTIVE' && r.severity === 'CRITICAL') {
        summary.criticalActive += 1;
      }

      const dayKey = typeof r.first_occurred_at === 'string' ? r.first_occurred_at.slice(0, 10) : '';
      if (dayCountMap.has(dayKey)) {
        dayCountMap.set(dayKey, (dayCountMap.get(dayKey) || 0) + 1);
      }
    }

    for (const bucket of dayBuckets) {
      bucket.count = dayCountMap.get(bucket.date) || 0;
    }

    const alerts = rows.map((row) =>
      serializeAlertWithContext(row, roleMap[String(row.field_id)] || 'VIEWER', row.field_name)
    );

    return NextResponse.json({
      success: true,
      alerts,
      summary,
      weeklyTrend: dayBuckets,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[API /api/alerts GET Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
