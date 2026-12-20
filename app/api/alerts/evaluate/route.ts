import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { verifyCronSecretConstantTime } from '@/lib/auth/cron';
import { checkFieldAccess, getAccessibleFieldIds } from '@/lib/auth/rbac';
import { runOperationalAlertSweep } from '@/lib/notifications/alert-engine';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';

export const dynamic = 'force-dynamic';

/**
 * POST /api/alerts/evaluate
 * Runs operational alert rules (sensor offline, overdue irrigation schedules, execution issues)
 * without requiring the Sensor Health page to be opened in the browser.
 * Accessible via authenticated OPERATE farmer (for their fields) or verified internal CRON secret.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureAlertsDb();
    let body: { fieldId?: string } = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const requestedFieldId =
      typeof body.fieldId === 'string' && body.fieldId.trim() ? body.fieldId.trim() : undefined;

    const configuredSecret = process.env.CRON_SECRET?.trim();
    const providedSecretHeader = req.headers.get('x-cron-secret');
    const hasCronHeader = providedSecretHeader !== null;
    const providedSecret = providedSecretHeader?.trim();
    const isInternalCron = verifyCronSecretConstantTime(configuredSecret, providedSecret);

    if (hasCronHeader && !isInternalCron) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Invalid or unconfigured cron secret' },
        { status: 401 }
      );
    }

    if (isInternalCron) {
      const result = await runOperationalAlertSweep({ fieldId: requestedFieldId });
      return NextResponse.json({
        success: true,
        scope: requestedFieldId || 'ALL_FIELDS',
        createdCount:
          result.sensorOffline.created.length +
          result.scheduleDelay.created.length +
          result.executionIssues.created.length,
        deduplicatedCount:
          result.sensorOffline.deduplicated.length +
          result.scheduleDelay.deduplicated.length +
          result.executionIssues.deduplicated.length,
        result,
      });
    }

    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    let targetFieldIds: string[] = [];
    if (requestedFieldId) {
      const perm = await checkFieldAccess(farmer.id, requestedFieldId, 'OPERATE');
      if (!perm.allowed) {
        return NextResponse.json(
          { success: false, error: perm.error || 'Forbidden' },
          { status: perm.error === 'Field not found' ? 404 : 403 }
        );
      }
      targetFieldIds = [requestedFieldId];
    } else {
      const { roleMap } = await getAccessibleFieldIds(farmer.id);
      targetFieldIds = Object.entries(roleMap)
        .filter(([, role]) => role === 'OWNER' || role === 'MANAGER')
        .map(([fid]) => fid);

      if (targetFieldIds.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Forbidden: No fields with OPERATE access available to evaluate.' },
          { status: 403 }
        );
      }
    }

    let createdCount = 0;
    let deduplicatedCount = 0;
    let reactivatedCount = 0;
    const perField: Record<string, Awaited<ReturnType<typeof runOperationalAlertSweep>>> = {};

    for (const fid of targetFieldIds) {
      const sweep = await runOperationalAlertSweep({ fieldId: fid });
      perField[fid] = sweep;
      createdCount +=
        sweep.sensorOffline.created.length +
        sweep.scheduleDelay.created.length +
        sweep.executionIssues.created.length;
      deduplicatedCount +=
        sweep.sensorOffline.deduplicated.length +
        sweep.scheduleDelay.deduplicated.length +
        sweep.executionIssues.deduplicated.length;
      reactivatedCount +=
        sweep.sensorOffline.reactivated.length +
        sweep.scheduleDelay.reactivated.length +
        sweep.executionIssues.reactivated.length;
    }

    return NextResponse.json({
      success: true,
      evaluatedFields: targetFieldIds,
      createdCount,
      deduplicatedCount,
      reactivatedCount,
      perField,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[API /api/alerts/evaluate POST Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
