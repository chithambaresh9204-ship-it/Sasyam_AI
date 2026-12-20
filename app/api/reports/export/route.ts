/**
 * GET /api/reports/export
 * Server-side report generator with strict session authentication, field-level RBAC,
 * user- & parameter-scoped caching, real database metrics, date-range filtering,
 * and PDF / Word / CSV / JSON exports.
 */

import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase as ensureDb } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess, type UserRole } from '@/lib/auth/rbac';
import {
  generatePdfReport,
  type ReportData,
  type ReportRecordDetail,
  type ReportRecordDetailSection,
  type ReportWeeklyRow,
} from '@/lib/reports/pdf-generator';
import { generateWordReport } from '@/lib/reports/word-generator';
import { generateCsvReport } from '@/lib/reports/csv-generator';
import { buildIllustrativeReportSupplement } from '@/lib/presentation/illustrative-data';

export const dynamic = 'force-dynamic';

interface CachedReport {
  farmerId: string;
  fieldId: string;
  role: UserRole;
  buffer: Buffer;
  contentType: string;
  filename: string;
  reportData: ReportData;
  expiresAt: number;
}

const reportCache = new Map<string, CachedReport>();

const EXCLUDED_SCHEDULE_ORIGINS = new Set(['DEMO_SCHEDULE', 'SIMULATED', 'DEMO_SIMULATED']);
const EXCLUDED_OUTCOME_ORIGINS = new Set(['SIMULATED', 'DEMO_SIMULATED']);
const MAX_REPORT_DETAIL_ROWS = 100;

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'string' && !(raw instanceof Date)) return null;
  const s = raw instanceof Date ? raw.toISOString() : String(raw).trim();
  if (!s) return null;
  const hasExplicitTz = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(s);
  let normalized = s;
  if (!hasExplicitTz) {
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
      normalized = s.replace(' ', 'T') + 'Z';
    } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) {
      normalized = s + 'Z';
    }
  }
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

function isWithinRange(raw: unknown, startMs: number, endMs: number): boolean {
  const ms = parseTimestampMs(raw);
  return ms !== null && ms >= startMs && ms <= endMs;
}

function buildReportDetailSection(
  title: string,
  rows: any[],
  mapRow: (row: any) => ReportRecordDetail
): ReportRecordDetailSection {
  return {
    title,
    totalCount: rows.length,
    records: rows.slice(-MAX_REPORT_DETAIL_ROWS).map(mapRow),
    truncated: rows.length > MAX_REPORT_DETAIL_ROWS,
  };
}

function reportDetailText(entries: Array<[string, unknown]>): string {
  return entries
    .map(([label, value]) => `${label}: ${value === null || value === undefined || value === '' ? 'Not recorded' : String(value)}`)
    .join('; ');
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function getDateBounds(dateRange: 'week' | 'month' | 'season', nowMs: number) {
  const days = dateRange === 'week' ? 7 : dateRange === 'month' ? 30 : 90;
  const endDate = new Date(nowMs);
  const startDate = new Date(nowMs - days * 24 * 60 * 60 * 1000);
  const startIso = startDate.toISOString();
  const endIso = endDate.toISOString();
  const startDay = startIso.slice(0, 10);
  const endDay = endIso.slice(0, 10);
  const dateRangeLabel =
    dateRange === 'week'
      ? `Last 7 Days (${startDay} to ${endDay} UTC)`
      : dateRange === 'month'
        ? `Last 30 Days (${startDay} to ${endDay} UTC)`
        : `Last 90 Days (${startDay} to ${endDay} UTC)`;

  return {
    startMs: startDate.getTime(),
    endMs: endDate.getTime(),
    startIso,
    endIso,
    dateRangeLabel,
  };
}

function getIsoWeekKey(ms: number): string {
  const d = new Date(ms);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const dayNum = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export async function GET(req: NextRequest) {
  try {
    await ensureDb();

    // 1. Strict session/bearer authentication (no demo-account fallback)
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid authenticated session required to export reports.' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const { searchParams } = new URL(req.url);

    // Reject client-supplied identity overrides
    const clientFarmerId =
      searchParams.get('farmerId') || searchParams.get('ownerId') || searchParams.get('userId');
    if (clientFarmerId && clientFarmerId.trim() !== farmer.id) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Client-supplied user or owner identifiers are not permitted.' },
        { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const fieldId = searchParams.get('fieldId')?.trim() || '';
    if (!fieldId) {
      return NextResponse.json(
        { success: false, error: 'fieldId query parameter is required.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const rawDateRange = (searchParams.get('dateRange') || 'season').trim().toLowerCase();
    const dateRange: 'week' | 'month' | 'season' =
      rawDateRange === 'week' || rawDateRange === 'month' || rawDateRange === 'season'
        ? rawDateRange
        : 'season';

    const rawFormat = (searchParams.get('format') || 'pdf').trim().toLowerCase();
    const canonicalFormat: 'pdf' | 'word' | 'csv' | 'json' =
      rawFormat === 'word' || rawFormat === 'doc' || rawFormat === 'docx'
        ? 'word'
        : rawFormat === 'csv'
          ? 'csv'
          : rawFormat === 'json'
            ? 'json'
            : 'pdf';

    // 2. Enforce field-level VIEW authorization before cache lookup or data access
    const access = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
    if (!access.allowed || !access.role) {
      const status = access.error === 'Field not found' ? 404 : 403;
      return NextResponse.json(
        { success: false, error: access.error || 'Forbidden: You do not have permission to export this field report.' },
        { status, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const cacheKey = `${farmer.id}:${access.role}:${fieldId}:${dateRange}:${canonicalFormat}`;
    const now = Date.now();

    // 3. Check user- and field-scoped in-memory cache
    const cached = reportCache.get(cacheKey);
    if (
      cached &&
      cached.expiresAt > now &&
      cached.farmerId === farmer.id &&
      cached.fieldId === fieldId &&
      cached.role === access.role
    ) {
      if (canonicalFormat === 'json') {
        return NextResponse.json(
          { success: true, data: cached.reportData, cached: true },
          { headers: { 'Cache-Control': 'private, no-store', 'X-Report-Cache': 'HIT' } }
        );
      }

      return new Response(cached.buffer as any, {
        headers: {
          'Content-Type': cached.contentType,
          'Content-Disposition': `attachment; filename="${cached.filename}"`,
          'Cache-Control': 'private, no-store',
          'X-Report-Cache': 'HIT',
        },
      });
    }
    if (cached && cached.expiresAt <= now) {
      reportCache.delete(cacheKey);
    }

    // 4. Fetch verified field & authenticated farmer context
    const farmerName = farmer.name || farmer.username || 'Farmer';
    const fieldRow: any = await db.get('SELECT * FROM fields WHERE id = ? LIMIT 1', [fieldId]);
    if (!fieldRow) {
      return NextResponse.json(
        { success: false, error: 'Field not found' },
        { status: 404, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const fieldName = String(fieldRow.name);
    const cropType = String(fieldRow.crop_type || 'Unknown');
    const cropStage = String(fieldRow.crop_stage || 'Unknown');
    const soilType = String(fieldRow.soil_type || 'Unknown');
    const areaAcres = Number(fieldRow.area_acres) || 0;
    const wiltingPct =
      fieldRow.wilting_point_pct !== null && fieldRow.wilting_point_pct !== undefined
        ? Number(fieldRow.wilting_point_pct)
        : null;
    const fcPct =
      fieldRow.field_capacity_pct !== null && fieldRow.field_capacity_pct !== undefined
        ? Number(fieldRow.field_capacity_pct)
        : null;

    const { startMs, endMs, startIso, endIso, dateRangeLabel } = getDateBounds(dateRange, now);

    // 5. Query and strictly date-filter all report datasets
    const [rawSchedules, rawExecutions, rawOutcomes, rawTelemetry, rawIngestion, rawAlerts] =
      await Promise.all([
        db.all<any>(
          `SELECT * FROM irrigation_schedules
           WHERE field_id = ?
           ORDER BY COALESCE(scheduled_time, CAST(created_at AS TEXT)) ASC`,
          [fieldId]
        ),
        db.all<any>(
          `SELECT * FROM irrigation_executions
           WHERE field_id = ?
           ORDER BY COALESCE(actual_end_time, actual_start_time, planned_start_time, CAST(created_at AS TEXT)) ASC`,
          [fieldId]
        ),
        db.all<any>(
          `SELECT * FROM irrigation_outcomes WHERE field_id = ? ORDER BY actual_irrigation_at ASC`,
          [fieldId]
        ),
        db.all<any>(
          `SELECT timestamp, sensor_id, soil_moisture_pct, soil_temp_c, battery_pct, pump_state,
                  flagged_anomaly, data_origin, data_source, validation_status
           FROM telemetry_history
           WHERE field_id = ?
           ORDER BY timestamp ASC`,
          [fieldId]
        ),
        db.all<any>(
          `SELECT id, timestamp, status, source, sensor_id, reason_code, reason_detail
           FROM ingestion_log WHERE field_id = ? ORDER BY timestamp ASC`,
          [fieldId]
        ),
        db.all<any>(
          `SELECT id, alert_type, severity, status, created_at, title, message, sensor_id,
                  metric_name, metric_value, threshold_value, occurrence_count, last_occurred_at
           FROM alerts WHERE field_id = ? ORDER BY created_at ASC`,
          [fieldId]
        ),
      ]);

    const periodSchedules = (rawSchedules || []).filter((s) =>
      isWithinRange(s.scheduled_time || s.created_at, startMs, endMs)
    );
    const schedules = periodSchedules.filter(
      (s) => !EXCLUDED_SCHEDULE_ORIGINS.has(String(s.data_origin || '').toUpperCase())
    );
    const excludedSchedules = periodSchedules.filter((s) =>
      EXCLUDED_SCHEDULE_ORIGINS.has(String(s.data_origin || '').toUpperCase())
    );

    const simExecIds = new Set<string>();
    for (const e of rawExecutions || []) {
      if (EXCLUDED_OUTCOME_ORIGINS.has(String(e.data_origin || '').toUpperCase())) {
        simExecIds.add(String(e.id));
      }
    }

    const periodExecutions = (rawExecutions || []).filter((e) =>
      isWithinRange(
        e.actual_end_time || e.actual_start_time || e.planned_start_time || e.created_at,
        startMs,
        endMs
      )
    );
    const executions = periodExecutions.filter(
      (e) => !EXCLUDED_OUTCOME_ORIGINS.has(String(e.data_origin || '').toUpperCase())
    );
    const excludedExecutions = periodExecutions.filter((e) =>
      EXCLUDED_OUTCOME_ORIGINS.has(String(e.data_origin || '').toUpperCase())
    );

    const periodOutcomes = (rawOutcomes || []).filter((o) =>
      isWithinRange(o.actual_irrigation_at, startMs, endMs)
    );
    const isEligibleOutcome = (o: any) =>
      String(o.review_status || '').toUpperCase() !== 'REJECTED' &&
      !EXCLUDED_OUTCOME_ORIGINS.has(String(o.data_origin || '').toUpperCase()) &&
      !(o.execution_id && simExecIds.has(String(o.execution_id)));
    const outcomes = periodOutcomes.filter(isEligibleOutcome);
    const excludedOutcomes = periodOutcomes.filter((o) => !isEligibleOutcome(o));

    const periodTelemetry = (rawTelemetry || []).filter((t) => isWithinRange(t.timestamp, startMs, endMs));
    const liveTelemetry = periodTelemetry.filter(
      (t) =>
        String(t.data_origin || '').toUpperCase() === 'LIVE_INGEST' &&
        Number(t.flagged_anomaly || 0) === 0
    );
    const excludedTelemetry = periodTelemetry.filter(
      (t) =>
        String(t.data_origin || '').toUpperCase() !== 'LIVE_INGEST' ||
        Number(t.flagged_anomaly || 0) !== 0
    );
    const excludedTelemetryCount = excludedTelemetry.length;
    const excludedTelemetryDetails = excludedTelemetry
      .slice(-MAX_REPORT_DETAIL_ROWS)
      .map((row) => {
        const dataOrigin = String(row.data_origin || 'UNKNOWN').toUpperCase();
        const flagged = Number(row.flagged_anomaly || 0) !== 0;
        return {
          timestamp: String(row.timestamp || ''),
          sensorId: String(row.sensor_id || 'Unknown'),
          dataOrigin,
          dataSource: row.data_source ? String(row.data_source) : null,
          validationStatus: row.validation_status ? String(row.validation_status) : null,
          exclusionReason: flagged ? 'Flagged anomaly' : `Origin: ${dataOrigin}`,
          soilMoisturePct:
            row.soil_moisture_pct !== null && row.soil_moisture_pct !== undefined
              ? Number(row.soil_moisture_pct)
              : null,
          soilTempC:
            row.soil_temp_c !== null && row.soil_temp_c !== undefined
              ? Number(row.soil_temp_c)
              : null,
          batteryPct:
            row.battery_pct !== null && row.battery_pct !== undefined
              ? Number(row.battery_pct)
              : null,
          pumpState: row.pump_state ? String(row.pump_state) : null,
        };
      });

    const periodIngestion = (rawIngestion || []).filter((r) => isWithinRange(r.timestamp, startMs, endMs));
    let acceptedCount = 0;
    let flaggedCount = 0;
    let rejectedCount = 0;
    for (const row of periodIngestion) {
      const st = String(row.status || '').toUpperCase();
      if (st === 'ACCEPTED') acceptedCount += 1;
      else if (st === 'FLAGGED') flaggedCount += 1;
      else if (st === 'REJECTED') rejectedCount += 1;
    }

    const periodAlerts = (rawAlerts || []).filter((a) => isWithinRange(a.created_at, startMs, endMs));
    const recordDetails: ReportRecordDetailSection[] = [
      buildReportDetailSection('Verified Live Telemetry', liveTelemetry, (row) => ({
        timestamp: String(row.timestamp || ''),
        recordId: String(row.sensor_id || 'Unknown sensor'),
        status: String(row.validation_status || 'Verified'),
        source: String(row.data_source || row.data_origin || 'LIVE_INGEST'),
        details: reportDetailText([
          ['Moisture (%)', row.soil_moisture_pct],
          ['Soil temperature (C)', row.soil_temp_c],
          ['Battery (%)', row.battery_pct],
          ['Pump state', row.pump_state],
        ]),
      })),
      buildReportDetailSection('Irrigation Schedules', schedules, (row) => ({
        timestamp: String(row.scheduled_time || row.created_at || ''),
        recordId: String(row.id || ''),
        status: String(row.status || 'Unknown'),
        source: String(row.source || row.data_origin || 'Unknown'),
        details: reportDetailText([
          ['Method', row.irrigation_method],
          ['Duration (min)', row.duration_minutes],
          ['Planned volume (L)', row.water_volume_liters],
          ['Water depth (mm)', row.water_depth_mm],
          ['Data origin', row.data_origin],
          ['Reason', row.reason],
        ]),
      })),
      buildReportDetailSection('Excluded Demo / Simulated Schedules', excludedSchedules, (row) => ({
        timestamp: String(row.scheduled_time || row.created_at || ''),
        recordId: String(row.id || ''),
        status: String(row.status || 'Unknown'),
        source: String(row.source || row.data_origin || 'Unknown'),
        details: reportDetailText([
          ['Method', row.irrigation_method],
          ['Duration (min)', row.duration_minutes],
          ['Planned volume (L)', row.water_volume_liters],
          ['Data origin', row.data_origin],
          ['Reason', row.reason],
        ]),
      })),
      buildReportDetailSection('Irrigation Executions', executions, (row) => ({
        timestamp: String(row.actual_end_time || row.actual_start_time || row.planned_start_time || row.created_at || ''),
        recordId: String(row.id || ''),
        status: String(row.execution_status || 'Unknown'),
        source: String(row.data_origin || 'Unknown'),
        details: reportDetailText([
          ['Schedule ID', row.schedule_id],
          ['Planned time', row.planned_start_time],
          ['Actual start', row.actual_start_time],
          ['Actual end', row.actual_end_time],
          ['Planned volume (L)', row.planned_volume_liters],
          ['Actual volume (L)', row.actual_volume_liters],
          ['Actual duration (min)', row.actual_duration_minutes],
          ['Method', row.actual_irrigation_method || row.planned_irrigation_method],
          ['Interrupted', row.interrupted],
          ['Deviation reason', row.deviation_reason],
          ['Farmer notes', row.farmer_notes],
        ]),
      })),
      buildReportDetailSection('Excluded Demo / Simulated Executions', excludedExecutions, (row) => ({
        timestamp: String(row.actual_end_time || row.actual_start_time || row.planned_start_time || row.created_at || ''),
        recordId: String(row.id || ''),
        status: String(row.execution_status || 'Unknown'),
        source: String(row.data_origin || 'Unknown'),
        details: reportDetailText([
          ['Schedule ID', row.schedule_id],
          ['Planned volume (L)', row.planned_volume_liters],
          ['Actual volume (L)', row.actual_volume_liters],
          ['Data origin', row.data_origin],
        ]),
      })),
      buildReportDetailSection('Irrigation Outcomes', outcomes, (row) => ({
        timestamp: String(row.actual_irrigation_at || ''),
        recordId: String(row.id || ''),
        status: String(row.review_status || 'Unknown'),
        source: String(row.source || row.data_origin || 'Unknown'),
        details: reportDetailText([
          ['Schedule ID', row.schedule_id],
          ['Execution ID', row.execution_id],
          ['Eligibility', row.eligibility_status],
          ['Method', row.irrigation_method],
          ['Volume (L)', row.actual_volume_liters],
          ['Duration (min)', row.actual_duration_minutes],
          ['Moisture before (%)', row.observed_moisture_before_pct],
          ['Moisture after (%)', row.observed_moisture_after_pct],
          ['Validation notes', row.validation_notes],
          ['Farmer feedback', row.farmer_feedback],
          ['Notes', row.notes],
        ]),
      })),
      buildReportDetailSection('Excluded / Rejected Outcomes', excludedOutcomes, (row) => ({
        timestamp: String(row.actual_irrigation_at || ''),
        recordId: String(row.id || ''),
        status: String(row.review_status || 'Unknown'),
        source: String(row.source || row.data_origin || 'Unknown'),
        details: reportDetailText([
          ['Schedule ID', row.schedule_id],
          ['Execution ID', row.execution_id],
          ['Eligibility', row.eligibility_status],
          ['Volume (L)', row.actual_volume_liters],
          ['Exclusion', String(row.review_status || '').toUpperCase() === 'REJECTED' ? 'Rejected during review' : 'Simulated or linked to excluded execution'],
          ['Validation notes', row.validation_notes],
        ]),
      })),
      buildReportDetailSection('Alerts', periodAlerts, (row) => ({
        timestamp: String(row.created_at || row.first_occurred_at || ''),
        recordId: String(row.id || ''),
        status: String(row.status || 'Unknown'),
        source: String(row.severity || 'Unknown'),
        details: reportDetailText([
          ['Type', row.alert_type],
          ['Title', row.title],
          ['Message', row.message],
          ['Sensor', row.sensor_id],
          ['Metric', row.metric_name],
          ['Metric value', row.metric_value],
          ['Threshold', row.threshold_value],
          ['Occurrences', row.occurrence_count],
          ['Last occurred', row.last_occurred_at],
        ]),
      })),
      buildReportDetailSection('Ingestion Audit Records', periodIngestion, (row) => ({
        timestamp: String(row.timestamp || ''),
        recordId: String(row.id || ''),
        status: String(row.status || 'Unknown'),
        source: String(row.source || 'Unknown'),
        details: reportDetailText([
          ['Sensor', row.sensor_id],
          ['Reason code', row.reason_code],
          ['Reason detail', row.reason_detail],
        ]),
      })),
    ];

    // 6. Compute honest, provenance-grounded metrics (null when unsupported/missing)
    let rainSkipAvoidedSum = 0;
    let hasRainSkipAvoided = false;
    for (const s of schedules) {
      if (String(s.status || '').toUpperCase() === 'SKIPPED_RAIN') {
        const vol = Number(s.water_volume_liters);
        if (Number.isFinite(vol) && vol > 0) {
          rainSkipAvoidedSum += vol;
          hasRainSkipAvoided = true;
        }
      }
    }

    // Deterministic outcome selection per execution_id:
    // APPROVED > PENDING/other > latest actual_irrigation_at > latest created_at > id
    const outcomeRank = (o: any): number =>
      String(o.review_status || '').toUpperCase() === 'APPROVED' ? 2 : 1;
    const isBetterOutcome = (candidate: any, current: any): boolean => {
      const rankDiff = outcomeRank(candidate) - outcomeRank(current);
      if (rankDiff !== 0) return rankDiff > 0;
      const candMs = parseTimestampMs(candidate.actual_irrigation_at) ?? parseTimestampMs(candidate.created_at) ?? 0;
      const currMs = parseTimestampMs(current.actual_irrigation_at) ?? parseTimestampMs(current.created_at) ?? 0;
      if (candMs !== currMs) return candMs > currMs;
      return String(candidate.id || '') > String(current.id || '');
    };

    const bestOutcomeByExec = new Map<string, any>();
    const standaloneOutcomes: any[] = [];
    for (const o of outcomes) {
      if (o.execution_id) {
        const key = String(o.execution_id);
        const existing = bestOutcomeByExec.get(key);
        if (!existing || isBetterOutcome(o, existing)) {
          bestOutcomeByExec.set(key, o);
        }
      } else {
        standaloneOutcomes.push(o);
      }
    }

    let varianceSum = 0;
    let hasVarianceComparison = false;
    let measuredDeliveredLitersSum = 0;
    let measuredRunsCount = 0;
    const coveredExecIds = new Set<string>();

    for (const ex of executions) {
      const st = String(ex.execution_status || '').toUpperCase();
      if (!['COMPLETED', 'PARTIALLY_COMPLETED', 'SKIPPED'].includes(st)) continue;
      coveredExecIds.add(String(ex.id));

      const linkedOut = bestOutcomeByExec.get(String(ex.id));
      const execVol =
        ex.actual_volume_liters !== null &&
        ex.actual_volume_liters !== undefined &&
        Number.isFinite(Number(ex.actual_volume_liters)) &&
        Number(ex.actual_volume_liters) > 0
          ? Number(ex.actual_volume_liters)
          : null;
      const outVol =
        linkedOut?.actual_volume_liters !== null &&
        linkedOut?.actual_volume_liters !== undefined &&
        Number.isFinite(Number(linkedOut.actual_volume_liters)) &&
        Number(linkedOut.actual_volume_liters) > 0
          ? Number(linkedOut.actual_volume_liters)
          : null;
      const actualVol = st === 'SKIPPED' ? 0 : execVol ?? outVol;

      if (st !== 'SKIPPED' && actualVol !== null) {
        measuredDeliveredLitersSum += actualVol;
        measuredRunsCount += 1;
      }

      const plannedVol =
        ex.planned_volume_liters !== null &&
        ex.planned_volume_liters !== undefined &&
        Number.isFinite(Number(ex.planned_volume_liters)) &&
        Number(ex.planned_volume_liters) > 0
          ? Number(ex.planned_volume_liters)
          : null;

      if (plannedVol !== null && actualVol !== null) {
        hasVarianceComparison = true;
        varianceSum += actualVol - plannedVol;
      }
    }

    // Deduplicated linked outcomes whose parent execution fell outside [startMs, endMs]
    const crossBoundaryOutcomes: any[] = [];
    for (const [execId, o] of Array.from(bestOutcomeByExec.entries())) {
      if (coveredExecIds.has(execId)) continue;
      crossBoundaryOutcomes.push(o);
    }

    for (const o of [...crossBoundaryOutcomes, ...standaloneOutcomes]) {
      const vol = Number(o.actual_volume_liters);
      if (Number.isFinite(vol) && vol > 0) {
        measuredDeliveredLitersSum += vol;
        measuredRunsCount += 1;
      }
    }

    const estimatedRainSkipAvoidedLiters = hasRainSkipAvoided
      ? Math.round(rainSkipAvoidedSum * 10) / 10
      : null;
    const plannedVsActualVarianceLiters = hasVarianceComparison
      ? Math.round(varianceSum * 10) / 10
      : null;
    const actualDeliveredLiters =
      measuredRunsCount > 0 ? Math.round(measuredDeliveredLitersSum * 10) / 10 : null;

    // Electricity & historical uptime are not metered/logged in schema -> explicitly Unavailable (null)
    const electricitySavedKwh: number | null = null;
    const fleetUptimePct: number | null = null;
    const cropHealthScore: number | null = null;

    const hasValidThresholds =
      wiltingPct !== null &&
      fcPct !== null &&
      Number.isFinite(wiltingPct) &&
      Number.isFinite(fcPct) &&
      wiltingPct >= 0 &&
      wiltingPct < fcPct &&
      fcPct <= 100;

    const validMoistureReadings = liveTelemetry.filter((t) => {
      if (t.soil_moisture_pct === null || t.soil_moisture_pct === undefined || t.soil_moisture_pct === '') {
        return false;
      }
      const m = Number(t.soil_moisture_pct);
      return Number.isFinite(m) && m >= 0 && m <= 100;
    });

    const validTempReadings = liveTelemetry.filter((t) => {
      if (t.soil_temp_c === null || t.soil_temp_c === undefined || t.soil_temp_c === '') {
        return false;
      }
      return Number.isFinite(Number(t.soil_temp_c));
    });

    const estimateTelemetry = excludedTelemetry.filter(
      (t) =>
        String(t.data_origin || '').toUpperCase() !== 'LIVE_INGEST' &&
        Number(t.flagged_anomaly || 0) === 0
    );
    const validEstimatedMoistureReadings = estimateTelemetry.filter((t) => {
      if (t.soil_moisture_pct === null || t.soil_moisture_pct === undefined || t.soil_moisture_pct === '') {
        return false;
      }
      const moisture = Number(t.soil_moisture_pct);
      return Number.isFinite(moisture) && moisture >= 0 && moisture <= 100;
    });
    const validEstimatedTempReadings = estimateTelemetry.filter(
      (t) =>
        t.soil_temp_c !== null &&
        t.soil_temp_c !== undefined &&
        t.soil_temp_c !== '' &&
        Number.isFinite(Number(t.soil_temp_c))
    );
    const estimatedAvgMoisturePct =
      validEstimatedMoistureReadings.length > 0
        ? Math.round(
            (validEstimatedMoistureReadings.reduce((sum, t) => sum + Number(t.soil_moisture_pct), 0) /
              validEstimatedMoistureReadings.length) *
              10
          ) / 10
        : null;
    const estimatedAvgTempC =
      validEstimatedTempReadings.length > 0
        ? Math.round(
            (validEstimatedTempReadings.reduce((sum, t) => sum + Number(t.soil_temp_c), 0) /
              validEstimatedTempReadings.length) *
              10
          ) / 10
        : null;
    const estimatedRetentionIndexPct =
      hasValidThresholds && validEstimatedMoistureReadings.length > 0
        ? Math.round(
            (validEstimatedMoistureReadings.filter((t) => {
              const moisture = Number(t.soil_moisture_pct);
              return moisture >= wiltingPct! && moisture <= fcPct!;
            }).length /
              validEstimatedMoistureReadings.length) *
              1000
          ) / 10
        : null;

    let retentionIndexPct: number | null = null;
    let avgMoisturePct: number | null = null;
    let avgTempC: number | null = null;
    if (validMoistureReadings.length > 0) {
      let moistureSum = 0;
      let inBandCount = 0;
      for (const t of validMoistureReadings) {
        const m = Number(t.soil_moisture_pct);
        moistureSum += m;
        if (hasValidThresholds && m >= wiltingPct! && m <= fcPct!) {
          inBandCount += 1;
        }
      }
      avgMoisturePct = Math.round((moistureSum / validMoistureReadings.length) * 10) / 10;
      if (hasValidThresholds) {
        retentionIndexPct = Math.round((inBandCount / validMoistureReadings.length) * 1000) / 10;
      }
    }
    if (validTempReadings.length > 0) {
      const tempSum = validTempReadings.reduce((acc, t) => acc + Number(t.soil_temp_c), 0);
      avgTempC = Math.round((tempSum / validTempReadings.length) * 10) / 10;
    }

    // Live moisture trend grouped chronologically by UTC date/hour
    const moistureBuckets = new Map<string, { sum: number; count: number }>();
    for (const t of validMoistureReadings) {
      const ms = parseTimestampMs(t.timestamp);
      if (ms === null) continue;
      const iso = new Date(ms).toISOString();
      const bucketKey = dateRange === 'week' ? iso.slice(0, 13) + ':00Z' : iso.slice(0, 10);
      const cur = moistureBuckets.get(bucketKey) || { sum: 0, count: 0 };
      cur.sum += Number(t.soil_moisture_pct);
      cur.count += 1;
      moistureBuckets.set(bucketKey, cur);
    }
    const moistureTrend = Array.from(moistureBuckets.entries()).map(([hour, agg]) => ({
      hour,
      moisturePct: Math.round((agg.sum / agg.count) * 10) / 10,
    }));

    // Weekly comparison built exclusively from real schedules, executions, and outcomes
    const weekMap = new Map<
      string,
      { planned: number; hasPlanned: boolean; actual: number; hasActual: boolean; saved: number; hasSaved: boolean }
    >();
    const ensureWeek = (wk: string) => {
      if (!weekMap.has(wk)) {
        weekMap.set(wk, {
          planned: 0,
          hasPlanned: false,
          actual: 0,
          hasActual: false,
          saved: 0,
          hasSaved: false,
        });
      }
      return weekMap.get(wk)!;
    };

    for (const s of schedules) {
      const ms = parseTimestampMs(s.scheduled_time || s.created_at);
      if (ms === null) continue;
      const entry = ensureWeek(getIsoWeekKey(ms));
      const vol = Number(s.water_volume_liters);
      if (Number.isFinite(vol) && vol > 0) {
        if (String(s.status || '').toUpperCase() === 'SKIPPED_RAIN') {
          entry.saved += vol;
          entry.hasSaved = true;
        } else {
          entry.planned += vol;
          entry.hasPlanned = true;
        }
      }
    }

    for (const ex of executions) {
      const st = String(ex.execution_status || '').toUpperCase();
      if (!['COMPLETED', 'PARTIALLY_COMPLETED', 'SKIPPED'].includes(st)) continue;
      const ms = parseTimestampMs(ex.actual_end_time || ex.actual_start_time || ex.planned_start_time || ex.created_at);
      if (ms === null) continue;
      const entry = ensureWeek(getIsoWeekKey(ms));
      const linkedOut = bestOutcomeByExec.get(String(ex.id));
      const actualVol =
        st === 'SKIPPED'
          ? 0
          : Number(ex.actual_volume_liters) > 0
            ? Number(ex.actual_volume_liters)
            : Number(linkedOut?.actual_volume_liters) > 0
              ? Number(linkedOut.actual_volume_liters)
              : null;
      if (actualVol !== null && Number.isFinite(actualVol)) {
        entry.actual += actualVol;
        entry.hasActual = true;
      }
    }

    for (const o of [...crossBoundaryOutcomes, ...standaloneOutcomes]) {
      const ms = parseTimestampMs(o.actual_irrigation_at);
      if (ms === null) continue;
      const vol = Number(o.actual_volume_liters);
      if (Number.isFinite(vol) && vol > 0) {
        const entry = ensureWeek(getIsoWeekKey(ms));
        entry.actual += vol;
        entry.hasActual = true;
      }
    }

    const weeklyComparison: ReportWeeklyRow[] = Array.from(weekMap.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([week, w]) => {
        const avoided = w.hasSaved ? Math.round(w.saved * 10) / 10 : null;
        return {
          week,
          plannedLiters: w.hasPlanned ? Math.round(w.planned * 10) / 10 : null,
          actualLiters: w.hasActual ? Math.round(w.actual * 10) / 10 : null,
          avoidedLiters: avoided,
          savedLiters: avoided,
          statusNote: w.hasSaved
            ? 'Rain-Skip Est.'
            : w.hasActual
              ? 'Measured Delivery'
              : 'Planned Only',
        };
      });

    const schedulesSummary = {
      totalCount: schedules.length,
      completedCount: schedules.filter((s) => String(s.status).toUpperCase() === 'COMPLETED').length,
      skippedRainCount: schedules.filter((s) => String(s.status).toUpperCase() === 'SKIPPED_RAIN').length,
      scheduledCount: schedules.filter((s) => String(s.status).toUpperCase() === 'SCHEDULED').length,
      cancelledCount: schedules.filter((s) => String(s.status).toUpperCase() === 'CANCELLED').length,
    };

    const executionsSummary = {
      totalCount: executions.length,
      completedCount: executions.filter((e) => String(e.execution_status).toUpperCase() === 'COMPLETED').length,
      partialCount: executions.filter((e) => String(e.execution_status).toUpperCase() === 'PARTIALLY_COMPLETED').length,
      skippedCount: executions.filter((e) => String(e.execution_status).toUpperCase() === 'SKIPPED').length,
      measuredRunsCount,
    };

    const outcomesSummary = {
      totalCount: outcomes.length,
      approvedCount: outcomes.filter((o) => String(o.review_status).toUpperCase() === 'APPROVED').length,
      pendingCount: outcomes.filter((o) => String(o.review_status).toUpperCase() === 'PENDING').length,
    };

    const alertsSummary = {
      totalCount: periodAlerts.length,
      activeCount: periodAlerts.filter((a) => String(a.status).toUpperCase() === 'ACTIVE').length,
      acknowledgedCount: periodAlerts.filter((a) => String(a.status).toUpperCase() === 'ACKNOWLEDGED').length,
      resolvedCount: periodAlerts.filter((a) => String(a.status).toUpperCase() === 'RESOLVED').length,
      mutedCount: periodAlerts.filter((a) => String(a.status).toUpperCase() === 'MUTED').length,
      criticalCount: periodAlerts.filter((a) => String(a.severity).toUpperCase() === 'CRITICAL').length,
    };

    const plainLanguageSummary = [
      `Reporting period ${dateRangeLabel} for ${fieldName} (${cropType}, ${areaAcres} Acres).`,
      `Verified LIVE_INGEST telemetry readings: ${liveTelemetry.length}` +
        (excludedTelemetryCount > 0 ? ` (${excludedTelemetryCount} excluded from verified metrics)` : '') +
        (avgMoisturePct !== null ? `; average soil moisture ${avgMoisturePct}%` : '') +
        '.',
      estimatedAvgMoisturePct !== null || estimatedAvgTempC !== null
        ? `Estimated telemetry from ${estimateTelemetry.length} simulated/unverified reading(s): average soil moisture ${estimatedAvgMoisturePct !== null ? `${estimatedAvgMoisturePct}%` : 'Unavailable'}, average soil temperature ${estimatedAvgTempC !== null ? `${estimatedAvgTempC} C` : 'Unavailable'}${estimatedRetentionIndexPct !== null ? `, AWC retention ${estimatedRetentionIndexPct}%` : ''}. These estimates are excluded from verified metrics.`
        : '',
      `Schedules: ${schedulesSummary.totalCount} (Rain-Skip: ${schedulesSummary.skippedRainCount}), ` +
        `Executions: ${executionsSummary.totalCount} (Measured water runs: ${measuredRunsCount}), ` +
        `Alerts: ${alertsSummary.totalCount} (${alertsSummary.criticalCount} critical).`,
      estimatedRainSkipAvoidedLiters !== null
        ? `Estimated rain-skip avoided volume from SKIPPED_RAIN schedules: ${estimatedRainSkipAvoidedLiters.toLocaleString()} L (not verified water savings).`
        : 'Estimated rain-skip avoided volume: Unavailable (no SKIPPED_RAIN schedules with positive volume in this period).',
      plannedVsActualVarianceLiters !== null
        ? `Planned vs. actual execution variance (actual - planned): ${plannedVsActualVarianceLiters > 0 ? '+' : ''}${plannedVsActualVarianceLiters.toLocaleString()} L.`
        : 'Planned vs. actual execution variance: Unavailable.',
    ].join(' ');

    const reportData: ReportData = {
      fieldId,
      fieldName,
      farmerName,
      cropType,
      cropStage,
      soilType,
      areaAcres,
      dateRangeLabel,
      periodStartIso: startIso,
      periodEndIso: endIso,
      generationDate: new Date(now).toISOString(),
      estimatedRainSkipAvoidedLiters,
      plannedVsActualVarianceLiters,
      totalWaterSavedLiters: null,
      electricitySavedKwh,
      fleetUptimePct,
      retentionIndexPct,
      cropHealthScore,
      actualDeliveredLiters,
      plainLanguageSummary,
      auditBreakdown: {
        acceptedCount,
        flaggedCount,
        rejectedCount,
      },
      telemetrySummary: {
        liveReadingsCount: liveTelemetry.length,
        excludedSimulatedOrUnverifiedCount: excludedTelemetryCount,
        avgMoisturePct,
        avgTempC,
        estimatedReadingsCount: estimateTelemetry.length,
        estimatedAvgMoisturePct,
        estimatedAvgTempC,
        estimatedRetentionIndexPct,
      },
      schedulesSummary,
      executionsSummary,
      outcomesSummary,
      alertsSummary,
      metricProvenance: {
        estimatedRainSkipAvoidedLiters: {
          dataType: estimatedRainSkipAvoidedLiters !== null ? 'ESTIMATED' : 'UNAVAILABLE',
          note:
            estimatedRainSkipAvoidedLiters !== null
              ? 'Estimated scheduled water volume from eligible SKIPPED_RAIN schedules (excludes execution deltas; not verified water savings).'
              : 'No eligible SKIPPED_RAIN schedules with positive volume recorded in this period.',
        },
        plannedVsActualVarianceLiters: {
          dataType: plannedVsActualVarianceLiters !== null ? 'CALCULATED' : 'UNAVAILABLE',
          note:
            plannedVsActualVarianceLiters !== null
              ? 'Calculated as sum(actual - planned) across non-simulated executions with both planned and actual volumes.'
              : 'No executions with both planned and actual volumes recorded in this period.',
        },
        actualDeliveredLiters: {
          dataType: actualDeliveredLiters !== null ? 'MEASURED' : 'UNAVAILABLE',
          note:
            actualDeliveredLiters !== null
              ? `Sum of ${measuredRunsCount} verified non-simulated execution/outcome volume measurement(s).`
              : 'No measured actual_volume_liters recorded in executions or outcomes for this period.',
        },
        electricitySavedKwh: {
          dataType: 'UNAVAILABLE',
          note: 'Pump power/kWh metering is not recorded in the database.',
        },
        fleetUptimePct: {
          dataType: 'UNAVAILABLE',
          note: 'Historical sensor uptime/heartbeat state transitions are not logged in the database.',
        },
        retentionIndexPct: {
          dataType: retentionIndexPct !== null ? 'CALCULATED' : 'UNAVAILABLE',
          note:
            retentionIndexPct !== null
              ? `Percentage of ${validMoistureReadings.length} valid LIVE_INGEST readings within [${wiltingPct}%, ${fcPct}%] AWC band.`
              : 'Requires valid LIVE_INGEST readings in [0, 100]% and valid field thresholds (0 <= wilting_point_pct < field_capacity_pct <= 100).',
        },
      },
      moistureTrend,
      weeklyComparison,
      excludedTelemetryDetails,
      excludedTelemetryDetailsTruncated: excludedTelemetryCount > MAX_REPORT_DETAIL_ROWS,
      fieldProfile: {
        sensorId: fieldRow.sensor_id ? String(fieldRow.sensor_id) : null,
        latitude: nullableNumber(fieldRow.latitude),
        longitude: nullableNumber(fieldRow.longitude),
        fieldCapacityPct: fcPct,
        wiltingPointPct: wiltingPct,
        flowRateLitersPerMin: nullableNumber(fieldRow.flow_rate_liters_per_min),
        flowRateOrigin: fieldRow.flow_rate_origin ? String(fieldRow.flow_rate_origin) : null,
        irrigationMethod: fieldRow.irrigation_method ? String(fieldRow.irrigation_method) : null,
        irrigationMethodConfirmed:
          String(fieldRow.irrigation_method_confirmed).toLowerCase() === 'true' ||
          String(fieldRow.irrigation_method_confirmed) === '1',
        irrigationMethodRecommendation: fieldRow.irrigation_method_recommendation
          ? String(fieldRow.irrigation_method_recommendation)
          : null,
        irrigationMethodSource: fieldRow.irrigation_method_source
          ? String(fieldRow.irrigation_method_source)
          : null,
      },
      recordDetails,
      presentationSupplement: buildIllustrativeReportSupplement({
        fieldId,
        fieldName,
        cropType,
        cropStage,
        soilType,
        areaAcres,
        dateRange,
        dateRangeLabel,
        fieldCapacityPct: fcPct,
        wiltingPointPct: wiltingPct,
      }),
    };

    const cleanFieldName = fieldName.replace(/[^a-zA-Z0-9_-]/g, '_');

    if (canonicalFormat === 'json') {
      reportCache.set(cacheKey, {
        farmerId: farmer.id,
        fieldId,
        role: access.role,
        buffer: Buffer.alloc(0),
        contentType: 'application/json',
        filename: `Sasyam_Report_${cleanFieldName}_${dateRange}.json`,
        reportData,
        expiresAt: now + 20 * 60 * 1000,
      });
      return NextResponse.json(
        { success: true, data: reportData, cached: false },
        { headers: { 'Cache-Control': 'private, no-store', 'X-Report-Cache': 'MISS' } }
      );
    }

    let buffer: Buffer;
    let contentType: string;
    let filename: string;

    if (canonicalFormat === 'csv') {
      buffer = generateCsvReport(reportData);
      contentType = 'text/csv; charset=utf-8';
      filename = `Sasyam_Report_${cleanFieldName}_${dateRange}.csv`;
    } else if (canonicalFormat === 'word') {
      buffer = generateWordReport(reportData);
      contentType = 'application/msword';
      filename = `Sasyam_Report_${cleanFieldName}_${dateRange}.doc`;
    } else {
      buffer = generatePdfReport(reportData);
      contentType = 'application/pdf';
      filename = `Sasyam_Report_${cleanFieldName}_${dateRange}.pdf`;
    }

    // 7. Save to scoped in-memory cache for 20 minutes
    reportCache.set(cacheKey, {
      farmerId: farmer.id,
      fieldId,
      role: access.role,
      buffer,
      contentType,
      filename,
      reportData,
      expiresAt: now + 20 * 60 * 1000,
    });

    return new Response(buffer as any, {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'private, no-store',
        'X-Report-Cache': 'MISS',
      },
    });
  } catch (err: any) {
    console.error('[/api/reports/export Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Report export failed' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
