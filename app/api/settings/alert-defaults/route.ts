import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { isAccountOwnerEligible } from '@/lib/auth/account-authorization';
import {
  mapAccountAlertConfigRow,
  OPERATIONAL_ALERT_TIMING_DEFAULTS,
  validateAccountAlertConfigInput,
} from '@/lib/notifications/validation';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * GET /api/settings/alert-defaults
 * Returns persistent account-level alert condition defaults for the authenticated OWNER.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const { searchParams } = new URL(req.url);
    if (searchParams.get('farmerId') || searchParams.get('ownerId') || searchParams.get('accountId')) {
      return NextResponse.json(
        { success: false, error: 'Client-supplied account identifiers are not permitted.' },
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const row = await db.get<any>(
      'SELECT * FROM account_alert_configs WHERE farmer_id = ?',
      [farmer.id]
    );

    if (!row) {
      return NextResponse.json(
        {
          success: true,
          configured: false,
          defaults: {
            id: null,
            farmerId: farmer.id,
            enabled: OPERATIONAL_ALERT_TIMING_DEFAULTS.enabled,
            criticalMoistureThresholdPct: null,
            warningMoistureThresholdPct: null,
            excessiveMoistureThresholdPct: null,
            lowMoistureConsecutiveReadings:
              OPERATIONAL_ALERT_TIMING_DEFAULTS.lowMoistureConsecutiveReadings,
            excessiveMoistureConsecutiveReadings:
              OPERATIONAL_ALERT_TIMING_DEFAULTS.excessiveMoistureConsecutiveReadings,
            sensorOfflineMinutes: OPERATIONAL_ALERT_TIMING_DEFAULTS.sensorOfflineMinutes,
            scheduleLeadMinutes: OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleLeadMinutes,
            scheduleGraceMinutes: OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleGraceMinutes,
            cooldownMinutes: OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes,
            executionInterruptedEnabled:
              OPERATIONAL_ALERT_TIMING_DEFAULTS.executionInterruptedEnabled,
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
        defaults: mapAccountAlertConfigRow(row),
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: unknown) {
    console.error('[/api/settings/alert-defaults GET Error]:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load account alert defaults.' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/settings/alert-defaults
 * Creates or updates persistent account-level alert condition defaults. OWNER only.
 */
export async function PUT(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const ownerEligible = await isAccountOwnerEligible(farmer.id, farmer.phone, farmer.email);
    if (!ownerEligible) {
      return NextResponse.json(
        {
          success: false,
          error: 'Forbidden: Only account OWNER accounts can modify account-level alert defaults.',
        },
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    if (
      body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      ('farmerId' in body || 'ownerId' in body || 'accountId' in body)
    ) {
      return NextResponse.json(
        { success: false, error: 'Client-supplied account identifiers are not permitted.' },
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const existingRow = await db.get<any>(
      'SELECT * FROM account_alert_configs WHERE farmer_id = ?',
      [farmer.id]
    );
    const existing = existingRow ? mapAccountAlertConfigRow(existingRow) : null;

    const validation = validateAccountAlertConfigInput(body, existing);
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json(
        { success: false, error: validation.errors.join(' ') },
        { status: 400 }
      );
    }

    const n = validation.normalized;
    const nowIso = new Date().toISOString();

    if (existing) {
      await db.run(
        `UPDATE account_alert_configs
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
                updated_at = ?,
                updated_by = ?
          WHERE farmer_id = ?`,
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
          db.toBool(n.executionInterruptedEnabled),
          nowIso,
          farmer.id,
          farmer.id,
        ]
      );
    } else {
      const id = `aac-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      await db.run(
        `INSERT INTO account_alert_configs (
          id, farmer_id, enabled,
          critical_moisture_threshold_pct, warning_moisture_threshold_pct, excessive_moisture_threshold_pct,
          low_moisture_consecutive_readings, excessive_moisture_consecutive_readings,
          sensor_offline_minutes, schedule_lead_minutes, schedule_grace_minutes, cooldown_minutes,
          execution_interrupted_enabled, created_at, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          farmer.id,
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
          db.toBool(n.executionInterruptedEnabled),
          nowIso,
          nowIso,
          farmer.id,
        ]
      );
    }

    const updated = await db.get<any>(
      'SELECT * FROM account_alert_configs WHERE farmer_id = ?',
      [farmer.id]
    );

    return NextResponse.json(
      {
        success: true,
        configured: true,
        defaults: updated ? mapAccountAlertConfigRow(updated) : null,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: unknown) {
    console.error('[/api/settings/alert-defaults PUT Error]:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to update account alert defaults.' },
      { status: 500 }
    );
  }
}
