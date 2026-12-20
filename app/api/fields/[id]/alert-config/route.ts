import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  mapAccountAlertConfigRow,
  mapFieldAlertConfigRow,
  OPERATIONAL_ALERT_TIMING_DEFAULTS,
  resolveEffectiveAlertConfig,
  validateFieldAlertConfigInput,
} from '@/lib/notifications/validation';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

type RouteContext = { params: { id: string } };

/**
 * GET /api/fields/[id]/alert-config
 * Returns per-field alert overrides, account defaults, and effective inherited configuration.
 */
export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const perm = await checkFieldAccess(farmer.id, params.id, 'VIEW');
    if (!perm.allowed) {
      const status = perm.error === 'Field not found' ? 404 : 403;
      return NextResponse.json(
        { success: false, error: perm.error || 'Forbidden' },
        { status, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const field = await db.get<{
      id: string;
      farmer_id: string;
      name: string;
      field_capacity_pct: number;
      wilting_point_pct: number;
    }>(
      'SELECT id, farmer_id, name, field_capacity_pct, wilting_point_pct FROM fields WHERE id = ?',
      [params.id]
    );
    if (!field) {
      return NextResponse.json({ success: false, error: 'Field not found' }, { status: 404 });
    }

    const [fieldRow, acctRow] = await Promise.all([
      db.get<any>('SELECT * FROM field_alert_configs WHERE field_id = ?', [params.id]),
      db.get<any>('SELECT * FROM account_alert_configs WHERE farmer_id = ?', [field.farmer_id]),
    ]);

    const fieldConfig = fieldRow ? mapFieldAlertConfigRow(fieldRow) : null;
    const accountDefaults = acctRow ? mapAccountAlertConfigRow(acctRow) : null;
    const effectiveConfig = resolveEffectiveAlertConfig({
      fieldId: field.id,
      fieldConfig,
      accountDefaults,
    });

    const referencePoints = {
      wiltingPointPct: Number(field.wilting_point_pct),
      fieldCapacityPct: Number(field.field_capacity_pct),
    };

    if (!fieldConfig) {
      return NextResponse.json(
        {
          success: true,
          configured: false,
          role: perm.role,
          referencePoints,
          accountDefaults,
          effectiveConfig,
          config: {
            id: null,
            fieldId: field.id,
            enabled: effectiveConfig.enabled,
            criticalMoistureThresholdPct: effectiveConfig.criticalMoistureThresholdPct,
            warningMoistureThresholdPct: effectiveConfig.warningMoistureThresholdPct,
            excessiveMoistureThresholdPct: effectiveConfig.excessiveMoistureThresholdPct,
            lowMoistureConsecutiveReadings: effectiveConfig.lowMoistureConsecutiveReadings,
            excessiveMoistureConsecutiveReadings: effectiveConfig.excessiveMoistureConsecutiveReadings,
            sensorOfflineMinutes: effectiveConfig.sensorOfflineMinutes,
            scheduleLeadMinutes: effectiveConfig.scheduleLeadMinutes,
            scheduleGraceMinutes: effectiveConfig.scheduleGraceMinutes,
            cooldownMinutes: effectiveConfig.cooldownMinutes,
            executionInterruptedEnabled: effectiveConfig.executionInterruptedEnabled,
            overriddenFields: [],
            createdAt: null,
            updatedAt: null,
            updatedBy: null,
          },
        },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    return NextResponse.json(
      {
        success: true,
        configured: true,
        role: perm.role,
        referencePoints,
        accountDefaults,
        effectiveConfig,
        config: {
          ...fieldConfig,
          // Keep effective inherited fields visible on config for backward-compatible consumers
          lowMoistureConsecutiveReadings: effectiveConfig.lowMoistureConsecutiveReadings,
          excessiveMoistureConsecutiveReadings: effectiveConfig.excessiveMoistureConsecutiveReadings,
          executionInterruptedEnabled: effectiveConfig.executionInterruptedEnabled,
        },
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[/api/fields/[id]/alert-config GET Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/**
 * PUT /api/fields/[id]/alert-config
 * Creates, updates, or resets per-field alert overrides. Requires OWNER or MANAGER (OPERATE).
 */
export async function PUT(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const perm = await checkFieldAccess(farmer.id, params.id, 'OPERATE');
    if (!perm.allowed) {
      const status = perm.error === 'Field not found' ? 404 : 403;
      return NextResponse.json(
        { success: false, error: perm.error || 'Forbidden' },
        { status, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const field = await db.get<{
      id: string;
      farmer_id: string;
      field_capacity_pct: number;
      wilting_point_pct: number;
    }>(
      'SELECT id, farmer_id, field_capacity_pct, wilting_point_pct FROM fields WHERE id = ?',
      [params.id]
    );
    if (!field) {
      return NextResponse.json({ success: false, error: 'Field not found' }, { status: 404 });
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const [existingRow, acctRow] = await Promise.all([
      db.get<any>('SELECT * FROM field_alert_configs WHERE field_id = ?', [params.id]),
      db.get<any>('SELECT * FROM account_alert_configs WHERE farmer_id = ?', [field.farmer_id]),
    ]);
    const existingConfig = existingRow ? mapFieldAlertConfigRow(existingRow) : null;
    const accountDefaults = acctRow ? mapAccountAlertConfigRow(acctRow) : null;

    const validation = validateFieldAlertConfigInput(body, existingConfig);
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json(
        { success: false, error: validation.errors.join(' ') },
        { status: 400 }
      );
    }

    const n = validation.normalized;
    // Validate resulting effective threshold ordering when mixing field overrides and inherited account defaults
    const candidateRecord = {
      id: existingConfig?.id || 'pending',
      fieldId: params.id,
      enabled: n.enabled,
      criticalMoistureThresholdPct: n.criticalMoistureThresholdPct,
      warningMoistureThresholdPct: n.warningMoistureThresholdPct,
      excessiveMoistureThresholdPct: n.excessiveMoistureThresholdPct,
      lowMoistureConsecutiveReadings: n.lowMoistureConsecutiveReadings,
      excessiveMoistureConsecutiveReadings: n.excessiveMoistureConsecutiveReadings,
      sensorOfflineMinutes: n.sensorOfflineMinutes,
      scheduleLeadMinutes: n.scheduleLeadMinutes,
      scheduleGraceMinutes: n.scheduleGraceMinutes,
      cooldownMinutes: n.cooldownMinutes,
      executionInterruptedEnabled: n.executionInterruptedEnabled,
      overriddenFields: n.overriddenFields,
      createdAt: existingConfig?.createdAt || '',
      updatedAt: '',
    };
    const effectivePreview = resolveEffectiveAlertConfig({
      fieldId: params.id,
      fieldConfig: candidateRecord,
      accountDefaults,
    });
    if (
      effectivePreview.criticalMoistureThresholdPct !== null &&
      effectivePreview.warningMoistureThresholdPct !== null &&
      effectivePreview.criticalMoistureThresholdPct >= effectivePreview.warningMoistureThresholdPct
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Effective criticalMoistureThresholdPct must be strictly lower than effective warningMoistureThresholdPct.',
        },
        { status: 400 }
      );
    }
    if (
      effectivePreview.warningMoistureThresholdPct !== null &&
      effectivePreview.excessiveMoistureThresholdPct !== null &&
      effectivePreview.warningMoistureThresholdPct >= effectivePreview.excessiveMoistureThresholdPct
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Effective warningMoistureThresholdPct must be strictly lower than effective excessiveMoistureThresholdPct.',
        },
        { status: 400 }
      );
    }
    if (
      effectivePreview.criticalMoistureThresholdPct !== null &&
      effectivePreview.excessiveMoistureThresholdPct !== null &&
      effectivePreview.criticalMoistureThresholdPct >= effectivePreview.excessiveMoistureThresholdPct
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Effective criticalMoistureThresholdPct must be strictly lower than effective excessiveMoistureThresholdPct.',
        },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();
    const overriddenFieldsJson = JSON.stringify(n.overriddenFields);

    if (existingConfig) {
      await db.run(
        `UPDATE field_alert_configs
            SET enabled = ?,
                critical_moisture_threshold_pct = ?,
                warning_moisture_threshold_pct = ?,
                excessive_moisture_threshold_pct = ?,
                low_moisture_consecutive_readings = ?,
                excessive_moisture_consecutive_readings = ?,
                sensor_offline_minutes = ?,
                schedule_lead_minutes = ?,
                schedule_grace_minutes = ?,
                cooldown_minutes = ?,
                execution_interrupted_enabled = ?,
                overridden_fields_json = ?,
                updated_at = ?,
                updated_by = ?
          WHERE field_id = ?`,
        [
          db.toBool(n.enabled),
          n.criticalMoistureThresholdPct,
          n.warningMoistureThresholdPct,
          n.excessiveMoistureThresholdPct,
          n.lowMoistureConsecutiveReadings,
          n.excessiveMoistureConsecutiveReadings,
          n.sensorOfflineMinutes,
          n.scheduleLeadMinutes,
          n.scheduleGraceMinutes,
          n.cooldownMinutes,
          n.executionInterruptedEnabled === null ? null : db.toBool(n.executionInterruptedEnabled),
          overriddenFieldsJson,
          nowIso,
          farmer.id,
          params.id,
        ]
      );
    } else {
      const id = `fac-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      await db.run(
        `INSERT INTO field_alert_configs (
          id, field_id, enabled,
          critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct,
          low_moisture_consecutive_readings, excessive_moisture_consecutive_readings,
          sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes,
          execution_interrupted_enabled, overridden_fields_json,
          created_at, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          params.id,
          db.toBool(n.enabled),
          n.criticalMoistureThresholdPct,
          n.warningMoistureThresholdPct,
          n.excessiveMoistureThresholdPct,
          n.lowMoistureConsecutiveReadings,
          n.excessiveMoistureConsecutiveReadings,
          n.sensorOfflineMinutes,
          n.scheduleLeadMinutes,
          n.scheduleGraceMinutes,
          n.cooldownMinutes,
          n.executionInterruptedEnabled === null ? null : db.toBool(n.executionInterruptedEnabled),
          overriddenFieldsJson,
          nowIso,
          nowIso,
          farmer.id,
        ]
      );
    }

    const updated = await db.get<any>(
      'SELECT * FROM field_alert_configs WHERE field_id = ?',
      [params.id]
    );
    const mappedUpdated = updated ? mapFieldAlertConfigRow(updated) : null;
    const effectiveConfig = resolveEffectiveAlertConfig({
      fieldId: field.id,
      fieldConfig: mappedUpdated,
      accountDefaults,
    });

    return NextResponse.json(
      {
        success: true,
        configured: true,
        role: perm.role,
        referencePoints: {
          wiltingPointPct: Number(field.wilting_point_pct),
          fieldCapacityPct: Number(field.field_capacity_pct),
        },
        accountDefaults,
        effectiveConfig,
        config: mappedUpdated,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[/api/fields/[id]/alert-config PUT Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
