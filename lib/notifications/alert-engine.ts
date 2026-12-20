import crypto from 'crypto';
import { db } from '@/lib/db';
import type {
  AlertRecord,
  AlertSeverity,
  AlertStatus,
  EffectiveAlertConfig,
  FieldAlertConfigRecord,
} from '@/lib/db/types';
import {
  mapAccountAlertConfigRow,
  mapFieldAlertConfigRow,
  OPERATIONAL_ALERT_TIMING_DEFAULTS,
  resolveEffectiveAlertConfig,
} from '@/lib/notifications/validation';
import {
  cancelPendingDeliveriesForAlert,
  enqueueAlertDeliveriesSafely,
} from '@/lib/notifications/delivery-worker';

export const ALERT_RULE_VERSION = '2e2.1';
export const MAX_TELEMETRY_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const MAX_MUTE_DURATION_MINUTES = 30 * 24 * 60; // 30 days

export type AlertType =
  | 'LOW_SOIL_MOISTURE_CRITICAL'
  | 'LOW_SOIL_MOISTURE_WARNING'
  | 'EXCESSIVE_SOIL_MOISTURE'
  | 'SENSOR_OFFLINE'
  | 'IRRIGATION_SCHEDULE_DELAY'
  | 'IRRIGATION_EXECUTION_FAILURE';

export type PersistAction =
  | 'CREATED'
  | 'DEDUPLICATED'
  | 'REACTIVATED'
  | 'ACKNOWLEDGED_MAINTAINED'
  | 'MUTED_SUPPRESSED'
  | 'COOLDOWN_SUPPRESSED';

export interface SkippedEvaluation {
  ruleId: string;
  reasonCode: string;
  detail: string;
  fieldId?: string;
  sensorId?: string | null;
  scheduleId?: string | null;
  executionId?: string | null;
}

export interface AlertCandidate {
  fieldId: string;
  ownerId: string;
  sensorId?: string | null;
  scheduleId?: string | null;
  executionId?: string | null;
  ingestionEventId?: number | null;
  alertType: AlertType;
  severity: AlertSeverity;
  deduplicationKey: string;
  title: string;
  message: string;
  metricName: string;
  metricValue: number | null;
  thresholdValue: number | null;
  ruleId: string;
  metadata: Record<string, unknown>;
}

export interface AlertEvaluationSummary {
  created: AlertRecord[];
  deduplicated: AlertRecord[];
  reactivated: AlertRecord[];
  acknowledgedMaintained: AlertRecord[];
  mutedSuppressed: AlertRecord[];
  cooldownSuppressed: Array<{ deduplicationKey: string; reason: string }>;
  skipped: SkippedEvaluation[];
}

export interface TelemetryAlertInput {
  fieldId: string;
  sensorId?: string | null;
  soilMoisturePct: number | null | undefined;
  timestamp: string;
  status: string;
  dataOrigin: string | null | undefined;
  ingestionEventId?: number | null;
  now?: Date;
}

export interface AlertTransitionResult {
  ok: boolean;
  statusCode: number;
  error?: string;
  alert?: AlertRecord;
  alreadyInState?: boolean;
}

function emptySummary(): AlertEvaluationSummary {
  return {
    created: [],
    deduplicated: [],
    reactivated: [],
    acknowledgedMaintained: [],
    mutedSuppressed: [],
    cooldownSuppressed: [],
    skipped: [],
  };
}

function dbBool(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

export function mapAlertRow(row: any): AlertRecord {
  return {
    id: String(row.id),
    fieldId: String(row.field_id),
    ownerId: String(row.owner_id),
    sensorId: row.sensor_id ? String(row.sensor_id) : null,
    scheduleId: row.schedule_id ? String(row.schedule_id) : null,
    executionId: row.execution_id ? String(row.execution_id) : null,
    ingestionEventId:
      row.ingestion_event_id !== null && row.ingestion_event_id !== undefined
        ? Number(row.ingestion_event_id)
        : null,
    alertType: String(row.alert_type),
    severity: row.severity as AlertSeverity,
    status: row.status as AlertStatus,
    deduplicationKey: String(row.deduplication_key),
    title: String(row.title),
    message: String(row.message),
    metricName: row.metric_name ? String(row.metric_name) : null,
    metricValue:
      row.metric_value !== null && row.metric_value !== undefined
        ? Number(row.metric_value)
        : null,
    thresholdValue:
      row.threshold_value !== null && row.threshold_value !== undefined
        ? Number(row.threshold_value)
        : null,
    metadataJson: row.metadata_json ? String(row.metadata_json) : null,
    occurrenceCount: Number(row.occurrence_count || 1),
    firstOccurredAt: String(row.first_occurred_at),
    lastOccurredAt: String(row.last_occurred_at),
    acknowledgedAt: row.acknowledged_at ? String(row.acknowledged_at) : null,
    acknowledgedBy: row.acknowledged_by ? String(row.acknowledged_by) : null,
    resolvedAt: row.resolved_at ? String(row.resolved_at) : null,
    resolvedBy: row.resolved_by ? String(row.resolved_by) : null,
    mutedUntil: row.muted_until ? String(row.muted_until) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function parseFiniteTimestamp(raw: unknown): { iso: string; ms: number } | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const parsed = new Date(raw.trim());
  const ms = parsed.getTime();
  if (!Number.isFinite(ms)) return null;
  return { iso: parsed.toISOString(), ms };
}

function parseMetadata(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function mergeMetadata(
  existingJson: string | null | undefined,
  patch: Record<string, unknown>
): string {
  const base = parseMetadata(existingJson);
  return JSON.stringify({ ...base, ...patch });
}

function isUniqueViolationError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const anyErr = err as { code?: unknown; message?: unknown };
  const code = typeof anyErr.code === 'string' ? anyErr.code : '';
  const message = typeof anyErr.message === 'string' ? anyErr.message : '';
  return (
    code === '23505' ||
    code === 'SQLITE_CONSTRAINT' ||
    code === 'SQLITE_CONSTRAINT_UNIQUE' ||
    message.toLowerCase().includes('unique')
  );
}

async function getFieldContext(fieldId: string): Promise<{
  field: { id: string; farmer_id: string; name: string } | null;
  config: FieldAlertConfigRecord | null;
  effectiveConfig: EffectiveAlertConfig | null;
  hasAnyConfig: boolean;
}> {
  const field = await db.get<{ id: string; farmer_id: string; name: string }>(
    'SELECT id, farmer_id, name FROM fields WHERE id = ?',
    [fieldId]
  );
  if (!field) {
    return { field: null, config: null, effectiveConfig: null, hasAnyConfig: false };
  }
  const [cfgRow, acctRow] = await Promise.all([
    db.get<any>('SELECT * FROM field_alert_configs WHERE field_id = ?', [fieldId]),
    db.get<any>('SELECT * FROM account_alert_configs WHERE farmer_id = ?', [field.farmer_id]),
  ]);
  const fieldConfig = cfgRow ? mapFieldAlertConfigRow(cfgRow) : null;
  const accountDefaults = acctRow ? mapAccountAlertConfigRow(acctRow) : null;
  const effectiveConfig = resolveEffectiveAlertConfig({
    fieldId: field.id,
    fieldConfig,
    accountDefaults,
  });
  return {
    field,
    config: fieldConfig,
    effectiveConfig,
    hasAnyConfig: Boolean(fieldConfig || accountDefaults),
  };
}

async function checkConsecutiveMoistureReadings(params: {
  fieldId: string;
  requiredCount: number;
  currentTimestampIso: string;
  currentMoisturePct: number;
  predicate: (moisturePct: number) => boolean;
}): Promise<boolean> {
  if (params.requiredCount <= 1) {
    return params.predicate(params.currentMoisturePct);
  }

  const rows = await db.all<{ timestamp: string; soil_moisture_pct: number }>(
    `SELECT timestamp, soil_moisture_pct
     FROM telemetry_history
     WHERE field_id = ?
       AND data_origin = 'LIVE_INGEST'
       AND COALESCE(flagged_anomaly, 0) = 0
     ORDER BY timestamp DESC
     LIMIT ?`,
    [params.fieldId, params.requiredCount + 2]
  );

  const combined: Array<{ ms: number; moisture: number }> = [];
  const currentMs = Date.parse(params.currentTimestampIso);
  if (Number.isFinite(currentMs)) {
    combined.push({ ms: currentMs, moisture: params.currentMoisturePct });
  }

  for (const r of rows || []) {
    const ms = Date.parse(String(r.timestamp));
    const m = Number(r.soil_moisture_pct);
    if (!Number.isFinite(ms) || !Number.isFinite(m) || m < 0 || m > 100) continue;
    // Avoid double-counting the current reading if already persisted to telemetry_history
    if (Math.abs(ms - currentMs) < 1000 && Math.abs(m - params.currentMoisturePct) < 0.001) {
      continue;
    }
    combined.push({ ms, moisture: m });
  }

  combined.sort((a, b) => b.ms - a.ms);
  const window = combined.slice(0, params.requiredCount);
  if (window.length < params.requiredCount) {
    return false;
  }
  return window.every((item) => params.predicate(item.moisture));
}

async function handleExistingOpenAlert(
  existingRow: any,
  candidate: AlertCandidate,
  nowIso: string,
  nowMs: number
): Promise<{ action: PersistAction; alert: AlertRecord }> {
  const currentStatus = String(existingRow.status) as AlertStatus;
  const metadataWithObservation = mergeMetadata(existingRow.metadata_json, {
    lastEvaluatedAt: nowIso,
    lastObservedMetricValue: candidate.metricValue,
    lastObservedThresholdValue: candidate.thresholdValue,
    ruleId: candidate.ruleId,
    ruleVersion: ALERT_RULE_VERSION,
  });

  if (currentStatus === 'MUTED') {
    const mutedUntilParsed = parseFiniteTimestamp(existingRow.muted_until);
    if (mutedUntilParsed && mutedUntilParsed.ms > nowMs) {
      await db.run(
        `UPDATE alerts
         SET occurrence_count = occurrence_count + 1,
             last_occurred_at = ?,
             metadata_json = ?,
             updated_at = ?
         WHERE id = ?`,
        [nowIso, metadataWithObservation, nowIso, existingRow.id]
      );
      const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [existingRow.id]);
      return { action: 'MUTED_SUPPRESSED', alert: mapAlertRow(updated) };
    }

    // Mute window has expired while condition remains active: reactivate as ACTIVE
    let priorReactivations = 0;
    try {
      const parsedPrev = existingRow.metadata_json ? JSON.parse(existingRow.metadata_json) : null;
      if (parsedPrev && typeof parsedPrev.reactivationCount === 'number' && Number.isFinite(parsedPrev.reactivationCount)) {
        priorReactivations = Math.max(0, Math.floor(parsedPrev.reactivationCount));
      }
    } catch {
      priorReactivations = 0;
    }
    const nextReactivationCount = priorReactivations + 1;

    const reactivatedMeta = mergeMetadata(metadataWithObservation, {
      muteExpiredAt: nowIso,
      reactivationCount: nextReactivationCount,
      latestCandidateMetadata: candidate.metadata,
    });
    await db.run(
      `UPDATE alerts
       SET status = 'ACTIVE',
           muted_until = NULL,
           severity = ?,
           message = ?,
           metric_value = ?,
           threshold_value = ?,
           occurrence_count = occurrence_count + 1,
           last_occurred_at = ?,
           metadata_json = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        candidate.severity,
        candidate.message,
        candidate.metricValue,
        candidate.thresholdValue,
        nowIso,
        reactivatedMeta,
        nowIso,
        existingRow.id,
      ]
    );
    const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [existingRow.id]);
    const reactivatedAlert = mapAlertRow(updated);
    await enqueueAlertDeliveriesSafely(reactivatedAlert, {
      now: new Date(nowMs),
      reactivationEpoch: nextReactivationCount,
    });
    return { action: 'REACTIVATED', alert: reactivatedAlert };
  }

  if (currentStatus === 'ACKNOWLEDGED') {
    await db.run(
      `UPDATE alerts
       SET occurrence_count = occurrence_count + 1,
           last_occurred_at = ?,
           metadata_json = ?,
           updated_at = ?
       WHERE id = ?`,
      [nowIso, metadataWithObservation, nowIso, existingRow.id]
    );
    const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [existingRow.id]);
    return { action: 'ACKNOWLEDGED_MAINTAINED', alert: mapAlertRow(updated) };
  }

  // ACTIVE alert: atomically increment occurrence count while preserving first_occurred_at
  await db.run(
    `UPDATE alerts
     SET occurrence_count = occurrence_count + 1,
         severity = ?,
         last_occurred_at = ?,
         metadata_json = ?,
         updated_at = ?
     WHERE id = ?`,
    [candidate.severity, nowIso, metadataWithObservation, nowIso, existingRow.id]
  );
  const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [existingRow.id]);
  return { action: 'DEDUPLICATED', alert: mapAlertRow(updated) };
}

export async function persistAlertCandidate(
  candidate: AlertCandidate,
  cooldownMinutes: number,
  now: Date = new Date()
): Promise<{ action: PersistAction; alert?: AlertRecord; cooldownReason?: string }> {
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const existingOpen = await db.get<any>(
    `SELECT * FROM alerts
     WHERE field_id = ? AND deduplication_key = ? AND status IN ('ACTIVE', 'ACKNOWLEDGED', 'MUTED')
     LIMIT 1`,
    [candidate.fieldId, candidate.deduplicationKey]
  );

  if (existingOpen) {
    return handleExistingOpenAlert(existingOpen, candidate, nowIso, nowMs);
  }

  // Respect cooldown window after the most recent RESOLVED alert of the same deduplication key
  if (cooldownMinutes > 0) {
    const lastResolved = await db.get<any>(
      `SELECT id, resolved_at, last_occurred_at FROM alerts
       WHERE field_id = ? AND deduplication_key = ? AND status = 'RESOLVED'
       ORDER BY COALESCE(resolved_at, last_occurred_at) DESC
       LIMIT 1`,
      [candidate.fieldId, candidate.deduplicationKey]
    );
    if (lastResolved) {
      const anchor = parseFiniteTimestamp(lastResolved.resolved_at || lastResolved.last_occurred_at);
      const cooldownMs = cooldownMinutes * 60 * 1000;
      if (anchor && nowMs - anchor.ms < cooldownMs) {
        const remainingMin = Math.ceil((cooldownMs - (nowMs - anchor.ms)) / 60000);
        return {
          action: 'COOLDOWN_SUPPRESSED',
          cooldownReason: `Suppressed during ${cooldownMinutes}m cooldown after resolution (${remainingMin}m remaining).`,
        };
      }
    }
  }

  const alertId = `ALT-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const fullMeta = JSON.stringify({
    ruleId: candidate.ruleId,
    ruleVersion: ALERT_RULE_VERSION,
    evaluatedAt: nowIso,
    ...candidate.metadata,
  });

  try {
    await db.run(
      `INSERT INTO alerts (
        id, field_id, owner_id, sensor_id, schedule_id, execution_id, ingestion_event_id,
        alert_type, severity, status, deduplication_key, title, message,
        metric_name, metric_value, threshold_value, metadata_json,
        occurrence_count, first_occurred_at, last_occurred_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      [
        alertId,
        candidate.fieldId,
        candidate.ownerId,
        candidate.sensorId ?? null,
        candidate.scheduleId ?? null,
        candidate.executionId ?? null,
        candidate.ingestionEventId && candidate.ingestionEventId > 0
          ? candidate.ingestionEventId
          : null,
        candidate.alertType,
        candidate.severity,
        candidate.deduplicationKey,
        candidate.title,
        candidate.message,
        candidate.metricName,
        candidate.metricValue,
        candidate.thresholdValue,
        fullMeta,
        nowIso,
        nowIso,
        nowIso,
        nowIso,
      ]
    );
    const created = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
    const alertRecord = mapAlertRow(created);
    await enqueueAlertDeliveriesSafely(alertRecord, { now });
    return { action: 'CREATED', alert: alertRecord };
  } catch (err) {
    // Handle concurrent open alert insertion racing on idx_alerts_open_dedup_unique
    if (isUniqueViolationError(err)) {
      const concurrentOpen = await db.get<any>(
        `SELECT * FROM alerts
         WHERE field_id = ? AND deduplication_key = ? AND status IN ('ACTIVE', 'ACKNOWLEDGED', 'MUTED')
         LIMIT 1`,
        [candidate.fieldId, candidate.deduplicationKey]
      );
      if (concurrentOpen) {
        return handleExistingOpenAlert(concurrentOpen, candidate, nowIso, nowMs);
      }
    }
    throw err;
  }
}

function recordPersistOutcome(
  summary: AlertEvaluationSummary,
  candidate: AlertCandidate,
  outcome: { action: PersistAction; alert?: AlertRecord; cooldownReason?: string }
): void {
  switch (outcome.action) {
    case 'CREATED':
      if (outcome.alert) summary.created.push(outcome.alert);
      break;
    case 'DEDUPLICATED':
      if (outcome.alert) summary.deduplicated.push(outcome.alert);
      break;
    case 'REACTIVATED':
      if (outcome.alert) summary.reactivated.push(outcome.alert);
      break;
    case 'ACKNOWLEDGED_MAINTAINED':
      if (outcome.alert) summary.acknowledgedMaintained.push(outcome.alert);
      break;
    case 'MUTED_SUPPRESSED':
      if (outcome.alert) summary.mutedSuppressed.push(outcome.alert);
      break;
    case 'COOLDOWN_SUPPRESSED':
      summary.cooldownSuppressed.push({
        deduplicationKey: candidate.deduplicationKey,
        reason: outcome.cooldownReason || 'Suppressed by cooldown window',
      });
      break;
  }
}

/**
 * Evaluates verified LIVE_INGEST soil-moisture telemetry against explicit per-field thresholds.
 * Never fabricates agronomic thresholds when NULL/unconfigured and ignores REJECTED/FLAGGED/SIMULATED data.
 */
export function buildTelemetryAlertCandidates(params: {
  fieldId: string;
  fieldName: string;
  ownerId: string;
  sensorId?: string | null;
  soilMoisturePct: number;
  readingTimestampIso: string;
  dataOrigin: string;
  ingestionEventId?: number | null;
  config: Pick<
    FieldAlertConfigRecord,
    | 'criticalMoistureThresholdPct'
    | 'warningMoistureThresholdPct'
    | 'excessiveMoistureThresholdPct'
  >;
}): { candidates: AlertCandidate[]; skipped: SkippedEvaluation[] } {
  const { config } = params;
  const roundedMoisture = Math.round(params.soilMoisturePct * 100) / 100;
  const candidates: AlertCandidate[] = [];
  const skipped: SkippedEvaluation[] = [];

  if (config.criticalMoistureThresholdPct === null) {
    skipped.push({
      ruleId: 'RULE_MOISTURE_CRITICAL',
      reasonCode: 'CRITICAL_THRESHOLD_NULL',
      detail: `Critical soil moisture threshold is not configured (NULL) for field "${params.fieldName}".`,
      fieldId: params.fieldId,
      sensorId: params.sensorId ?? null,
    });
  }

  if (config.warningMoistureThresholdPct === null) {
    skipped.push({
      ruleId: 'RULE_MOISTURE_WARNING',
      reasonCode: 'WARNING_THRESHOLD_NULL',
      detail: `Warning soil moisture threshold is not configured (NULL) for field "${params.fieldName}".`,
      fieldId: params.fieldId,
      sensorId: params.sensorId ?? null,
    });
  }

  if (
    config.criticalMoistureThresholdPct !== null &&
    roundedMoisture <= config.criticalMoistureThresholdPct
  ) {
    candidates.push({
      fieldId: params.fieldId,
      ownerId: params.ownerId,
      sensorId: params.sensorId ?? null,
      ingestionEventId: params.ingestionEventId ?? null,
      alertType: 'LOW_SOIL_MOISTURE_CRITICAL',
      severity: 'CRITICAL',
      deduplicationKey: `field:${params.fieldId}:LOW_SOIL_MOISTURE_CRITICAL`,
      title: `Critical Low Soil Moisture (${roundedMoisture}%)`,
      message: `${params.fieldName} soil moisture is critically low at ${roundedMoisture}%, at or below the configured critical threshold of ${config.criticalMoistureThresholdPct}%.`,
      metricName: 'soil_moisture_pct',
      metricValue: roundedMoisture,
      thresholdValue: config.criticalMoistureThresholdPct,
      ruleId: 'RULE_MOISTURE_CRITICAL',
      metadata: {
        fieldName: params.fieldName,
        sensorId: params.sensorId ?? null,
        readingTimestamp: params.readingTimestampIso,
        dataOrigin: params.dataOrigin,
        ingestionEventId: params.ingestionEventId ?? null,
        comparison: `${roundedMoisture} <= ${config.criticalMoistureThresholdPct}`,
      },
    });
  } else if (
    config.warningMoistureThresholdPct !== null &&
    roundedMoisture <= config.warningMoistureThresholdPct
  ) {
    candidates.push({
      fieldId: params.fieldId,
      ownerId: params.ownerId,
      sensorId: params.sensorId ?? null,
      ingestionEventId: params.ingestionEventId ?? null,
      alertType: 'LOW_SOIL_MOISTURE_WARNING',
      severity: 'WARNING',
      deduplicationKey: `field:${params.fieldId}:LOW_SOIL_MOISTURE_WARNING`,
      title: `Low Soil Moisture Warning (${roundedMoisture}%)`,
      message: `${params.fieldName} soil moisture dropped to ${roundedMoisture}%, at or below the configured warning threshold of ${config.warningMoistureThresholdPct}%.`,
      metricName: 'soil_moisture_pct',
      metricValue: roundedMoisture,
      thresholdValue: config.warningMoistureThresholdPct,
      ruleId: 'RULE_MOISTURE_WARNING',
      metadata: {
        fieldName: params.fieldName,
        sensorId: params.sensorId ?? null,
        readingTimestamp: params.readingTimestampIso,
        dataOrigin: params.dataOrigin,
        ingestionEventId: params.ingestionEventId ?? null,
        comparison: `${roundedMoisture} <= ${config.warningMoistureThresholdPct}`,
      },
    });
  }

  if (config.excessiveMoistureThresholdPct === null) {
    skipped.push({
      ruleId: 'RULE_MOISTURE_EXCESSIVE',
      reasonCode: 'EXCESSIVE_THRESHOLD_NULL',
      detail: `Excessive soil moisture threshold is not configured (NULL) for field "${params.fieldName}".`,
      fieldId: params.fieldId,
      sensorId: params.sensorId ?? null,
    });
  } else if (roundedMoisture >= config.excessiveMoistureThresholdPct) {
    candidates.push({
      fieldId: params.fieldId,
      ownerId: params.ownerId,
      sensorId: params.sensorId ?? null,
      ingestionEventId: params.ingestionEventId ?? null,
      alertType: 'EXCESSIVE_SOIL_MOISTURE',
      severity: 'WARNING',
      deduplicationKey: `field:${params.fieldId}:EXCESSIVE_SOIL_MOISTURE`,
      title: `Excessive Soil Moisture (${roundedMoisture}%)`,
      message: `${params.fieldName} soil moisture reached ${roundedMoisture}%, at or above the configured excessive moisture threshold of ${config.excessiveMoistureThresholdPct}%.`,
      metricName: 'soil_moisture_pct',
      metricValue: roundedMoisture,
      thresholdValue: config.excessiveMoistureThresholdPct,
      ruleId: 'RULE_MOISTURE_EXCESSIVE',
      metadata: {
        fieldName: params.fieldName,
        sensorId: params.sensorId ?? null,
        readingTimestamp: params.readingTimestampIso,
        dataOrigin: params.dataOrigin,
        ingestionEventId: params.ingestionEventId ?? null,
        comparison: `${roundedMoisture} >= ${config.excessiveMoistureThresholdPct}`,
      },
    });
  }

  return { candidates, skipped };
}

export function buildSensorOfflineAlertCandidate(params: {
  fieldId: string;
  fieldName: string;
  ownerId: string;
  sensorId: string;
  lastSeenIso: string;
  readingDataOrigin: string | null;
  ageMinutes: number;
  offlineMinutes: number;
  thresholdSource: 'field_alert_configs' | 'operational_default';
}): AlertCandidate {
  return {
    fieldId: params.fieldId,
    ownerId: params.ownerId,
    sensorId: params.sensorId,
    alertType: 'SENSOR_OFFLINE',
    severity: 'WARNING',
    deduplicationKey: `field:${params.fieldId}:SENSOR_OFFLINE:${params.sensorId}`,
    title: `Sensor Offline: ${params.sensorId}`,
    message: `Sensor ${params.sensorId} on ${params.fieldName} has not reported for ${params.ageMinutes} minutes (offline threshold: ${params.offlineMinutes} minutes).`,
    metricName: 'minutes_since_last_seen',
    metricValue: params.ageMinutes,
    thresholdValue: params.offlineMinutes,
    ruleId: 'RULE_SENSOR_OFFLINE',
    metadata: {
      fieldName: params.fieldName,
      sensorId: params.sensorId,
      lastSeenIso: params.lastSeenIso,
      readingDataOrigin: params.readingDataOrigin,
      thresholdSource: params.thresholdSource,
    },
  };
}

export function buildScheduleDelayAlertCandidate(params: {
  fieldId: string;
  fieldName: string;
  ownerId: string;
  scheduleId: string;
  scheduledTimeIso: string;
  delayMinutes: number;
  graceMinutes: number;
  graceSource: 'field_alert_configs' | 'operational_default';
}): AlertCandidate {
  return {
    fieldId: params.fieldId,
    ownerId: params.ownerId,
    scheduleId: params.scheduleId,
    alertType: 'IRRIGATION_SCHEDULE_DELAY',
    severity: 'WARNING',
    deduplicationKey: `field:${params.fieldId}:IRRIGATION_SCHEDULE_DELAY:${params.scheduleId}`,
    title: `Irrigation Schedule Delayed (${Math.round(params.delayMinutes)}m overdue)`,
    message: `Scheduled irrigation ${params.scheduleId} for ${params.fieldName} (planned for ${params.scheduledTimeIso}) is delayed by ${params.delayMinutes} minutes beyond the ${params.graceMinutes}-minute grace window.`,
    metricName: 'schedule_delay_minutes',
    metricValue: params.delayMinutes,
    thresholdValue: params.graceMinutes,
    ruleId: 'RULE_SCHEDULE_DELAY',
    metadata: {
      fieldName: params.fieldName,
      scheduleId: params.scheduleId,
      scheduledTime: params.scheduledTimeIso,
      graceMinutes: params.graceMinutes,
      graceSource: params.graceSource,
    },
  };
}

export function buildExecutionIssueAlertCandidate(params: {
  fieldId: string;
  fieldName: string;
  ownerId: string;
  executionId: string;
  scheduleId: string | null;
  executionStatus: string;
  interrupted: boolean;
  plannedVolumeLiters: number | null;
  actualDurationMinutes: number | null;
  deviationReason: string | null;
  farmerNotes: string | null;
}): AlertCandidate {
  const isInterruptedExecution = params.interrupted && params.executionStatus !== 'COMPLETED';
  const detailSnippet = params.deviationReason
    ? ` Operator note: ${params.deviationReason}.`
    : '';
  const message = isInterruptedExecution
    ? `Operator reported an interruption for irrigation execution ${params.executionId} on ${params.fieldName} (${params.executionStatus}). Not independently verified by equipment telemetry; severity kept at WARNING pending review.${detailSnippet}`
    : `Irrigation execution ${params.executionId} on ${params.fieldName} finished as PARTIALLY_COMPLETED (operator-reported lifecycle status; not independently verified by equipment telemetry) and requires review.${detailSnippet}`;

  return {
    fieldId: params.fieldId,
    ownerId: params.ownerId,
    scheduleId: params.scheduleId,
    executionId: params.executionId,
    alertType: 'IRRIGATION_EXECUTION_FAILURE',
    severity: 'WARNING',
    deduplicationKey: `field:${params.fieldId}:IRRIGATION_EXECUTION_FAILURE:${params.executionId}`,
    title: isInterruptedExecution
      ? `Operator-Reported Execution Interruption (${params.executionStatus})`
      : `Partial Irrigation Execution Requires Review`,
    message,
    metricName: 'actual_duration_minutes',
    metricValue: params.actualDurationMinutes,
    thresholdValue: params.plannedVolumeLiters,
    ruleId: 'RULE_EXECUTION_FAILURE',
    metadata: {
      fieldName: params.fieldName,
      executionId: params.executionId,
      scheduleId: params.scheduleId,
      executionStatus: params.executionStatus,
      interrupted: params.interrupted,
      evidenceOrigin: 'OPERATOR_REPORTED',
      independentlyVerified: false,
      deviationReason: params.deviationReason,
      farmerNotes: params.farmerNotes,
    },
  };
}

export async function evaluateTelemetryAlerts(
  input: TelemetryAlertInput
): Promise<AlertEvaluationSummary> {
  const summary = emptySummary();
  const now = input.now ?? new Date();
  const nowMs = now.getTime();

  if (input.status !== 'ACCEPTED') {
    summary.skipped.push({
      ruleId: 'TELEMETRY_PRECHECK',
      reasonCode: 'SKIPPED_NON_ACCEPTED_TELEMETRY',
      detail: `Telemetry status "${input.status}" is excluded from alert generation.`,
      fieldId: input.fieldId,
      sensorId: input.sensorId ?? null,
    });
    return summary;
  }

  if (input.dataOrigin !== 'LIVE_INGEST') {
    summary.skipped.push({
      ruleId: 'TELEMETRY_PRECHECK',
      reasonCode: 'SKIPPED_NON_LIVE_PROVENANCE',
      detail: `Data origin "${String(input.dataOrigin)}" cannot trigger operational alerts.`,
      fieldId: input.fieldId,
      sensorId: input.sensorId ?? null,
    });
    return summary;
  }

  const ts = parseFiniteTimestamp(input.timestamp);
  if (!ts || ts.ms > nowMs + MAX_TELEMETRY_FUTURE_SKEW_MS) {
    summary.skipped.push({
      ruleId: 'TELEMETRY_PRECHECK',
      reasonCode: 'SKIPPED_INVALID_OR_FUTURE_TIMESTAMP',
      detail: `Timestamp "${String(input.timestamp)}" is invalid or exceeds future clock skew.`,
      fieldId: input.fieldId,
      sensorId: input.sensorId ?? null,
    });
    return summary;
  }

  const moisture = input.soilMoisturePct;
  if (typeof moisture !== 'number' || !Number.isFinite(moisture) || moisture < 0 || moisture > 100) {
    summary.skipped.push({
      ruleId: 'TELEMETRY_PRECHECK',
      reasonCode: 'SKIPPED_INVALID_MOISTURE_VALUE',
      detail: `Moisture value "${String(moisture)}" is missing or outside physical bounds [0, 100].`,
      fieldId: input.fieldId,
      sensorId: input.sensorId ?? null,
    });
    return summary;
  }

  const { field, effectiveConfig, hasAnyConfig } = await getFieldContext(input.fieldId);
  if (!field) {
    summary.skipped.push({
      ruleId: 'TELEMETRY_PRECHECK',
      reasonCode: 'FIELD_NOT_FOUND',
      detail: `Field "${input.fieldId}" does not exist.`,
      fieldId: input.fieldId,
    });
    return summary;
  }

  if (!hasAnyConfig || !effectiveConfig) {
    summary.skipped.push({
      ruleId: 'TELEMETRY_MOISTURE_RULES',
      reasonCode: 'NO_FIELD_ALERT_CONFIG',
      detail: `Field "${field.name}" has no alert configuration row; moisture thresholds are unconfigured.`,
      fieldId: field.id,
      sensorId: input.sensorId ?? null,
    });
    return summary;
  }

  if (!effectiveConfig.enabled) {
    summary.skipped.push({
      ruleId: 'TELEMETRY_MOISTURE_RULES',
      reasonCode: 'ALERTS_DISABLED_FOR_FIELD',
      detail: `Alerts are disabled for field "${field.name}".`,
      fieldId: field.id,
      sensorId: input.sensorId ?? null,
    });
    return summary;
  }

  const cooldownMin =
    effectiveConfig.cooldownMinutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes;
  const { candidates, skipped } = buildTelemetryAlertCandidates({
    fieldId: field.id,
    fieldName: field.name,
    ownerId: field.farmer_id,
    sensorId: input.sensorId ?? null,
    soilMoisturePct: moisture,
    readingTimestampIso: ts.iso,
    dataOrigin: input.dataOrigin,
    ingestionEventId: input.ingestionEventId ?? null,
    config: effectiveConfig,
  });
  summary.skipped.push(...skipped);

  for (const candidate of candidates) {
    if (
      (candidate.alertType === 'LOW_SOIL_MOISTURE_CRITICAL' ||
        candidate.alertType === 'LOW_SOIL_MOISTURE_WARNING') &&
      effectiveConfig.lowMoistureConsecutiveReadings > 1 &&
      candidate.thresholdValue !== null
    ) {
      const thresh = candidate.thresholdValue;
      const met = await checkConsecutiveMoistureReadings({
        fieldId: field.id,
        requiredCount: effectiveConfig.lowMoistureConsecutiveReadings,
        currentTimestampIso: ts.iso,
        currentMoisturePct: moisture,
        predicate: (m) => Math.round(m * 100) / 100 <= thresh,
      });
      if (!met) {
        summary.skipped.push({
          ruleId: candidate.ruleId,
          reasonCode: 'CONSECUTIVE_READINGS_NOT_MET',
          detail: `Requires ${effectiveConfig.lowMoistureConsecutiveReadings} consecutive valid LIVE_INGEST readings at or below ${thresh}%.`,
          fieldId: field.id,
          sensorId: input.sensorId ?? null,
        });
        continue;
      }
    }

    if (
      candidate.alertType === 'EXCESSIVE_SOIL_MOISTURE' &&
      effectiveConfig.excessiveMoistureConsecutiveReadings > 1 &&
      candidate.thresholdValue !== null
    ) {
      const thresh = candidate.thresholdValue;
      const met = await checkConsecutiveMoistureReadings({
        fieldId: field.id,
        requiredCount: effectiveConfig.excessiveMoistureConsecutiveReadings,
        currentTimestampIso: ts.iso,
        currentMoisturePct: moisture,
        predicate: (m) => Math.round(m * 100) / 100 >= thresh,
      });
      if (!met) {
        summary.skipped.push({
          ruleId: candidate.ruleId,
          reasonCode: 'CONSECUTIVE_READINGS_NOT_MET',
          detail: `Requires ${effectiveConfig.excessiveMoistureConsecutiveReadings} consecutive valid LIVE_INGEST readings at or above ${thresh}%.`,
          fieldId: field.id,
          sensorId: input.sensorId ?? null,
        });
        continue;
      }
    }

    const outcome = await persistAlertCandidate(candidate, cooldownMin, now);
    recordPersistOutcome(summary, candidate, outcome);
  }

  return summary;
}

/**
 * Evaluates sensor-offline alerts using verified telemetry / sensor last_seen timestamps
 * against field_alert_configs.sensor_offline_minutes (or operational default 30 min).
 * Can be called for one field or across the entire live sensor fleet as a server sweep.
 */
export async function evaluateSensorOfflineAlerts(options: {
  fieldId?: string;
  now?: Date;
} = {}): Promise<AlertEvaluationSummary> {
  const summary = emptySummary();
  const now = options.now ?? new Date();
  const nowMs = now.getTime();

  const whereClause = options.fieldId ? 'WHERE s.field_id = ?' : '';
  const params = options.fieldId ? [options.fieldId] : [];

  const rows = await db.all<any>(
    `SELECT
       s.id AS sensor_id,
       s.field_id,
       s.last_seen,
       s.status AS sensor_status,
       s.data_source AS sensor_data_source,
       f.name AS field_name,
       f.farmer_id AS owner_id,
       cr.timestamp AS reading_timestamp,
       cr.data_origin AS reading_data_origin,
       cr.data_source AS reading_data_source,
       fac.enabled AS config_enabled,
       fac.sensor_offline_minutes AS config_offline_minutes,
       fac.cooldown_minutes AS config_cooldown_minutes
     FROM sensors s
     JOIN fields f ON f.id = s.field_id
     LEFT JOIN current_reading cr ON cr.sensor_id = s.id
     LEFT JOIN field_alert_configs fac ON fac.field_id = s.field_id
     ${whereClause}`,
    params
  );

  const effectiveCache = new Map<string, EffectiveAlertConfig>();
  const getEffective = async (fid: string): Promise<EffectiveAlertConfig> => {
    const cached = effectiveCache.get(fid);
    if (cached) return cached;
    const ctx = await getFieldContext(fid);
    const resolved =
      ctx.effectiveConfig ??
      resolveEffectiveAlertConfig({ fieldId: fid, fieldConfig: null, accountDefaults: null });
    effectiveCache.set(fid, resolved);
    return resolved;
  };

  for (const row of rows) {
    const fieldId = String(row.field_id);
    const sensorId = String(row.sensor_id);
    const eff = await getEffective(fieldId);

    if (!eff.enabled) {
      summary.skipped.push({
        ruleId: 'RULE_SENSOR_OFFLINE',
        reasonCode: 'ALERTS_DISABLED_FOR_FIELD',
        detail: `Alerts are disabled for field "${row.field_name}".`,
        fieldId,
        sensorId,
      });
      continue;
    }

    if (
      row.sensor_data_source === 'SIMULATED' ||
      row.reading_data_source === 'SIMULATED' ||
      row.reading_data_origin === 'SIMULATED' ||
      row.reading_data_origin === 'DEMO_SIMULATED'
    ) {
      summary.skipped.push({
        ruleId: 'RULE_SENSOR_OFFLINE',
        reasonCode: 'SKIPPED_SIMULATED_SENSOR',
        detail: `Sensor "${sensorId}" has simulated data source/origin and is excluded.`,
        fieldId,
        sensorId,
      });
      continue;
    }

    const readingTs = parseFiniteTimestamp(row.reading_timestamp);
    const sensorTs = parseFiniteTimestamp(row.last_seen);
    const lastSeen =
      readingTs && sensorTs
        ? (sensorTs.ms >= readingTs.ms ? sensorTs : readingTs)
        : (readingTs || sensorTs);
    if (!lastSeen) {
      summary.skipped.push({
        ruleId: 'RULE_SENSOR_OFFLINE',
        reasonCode: 'SKIPPED_NO_VERIFIED_TIMESTAMP',
        detail: `Sensor "${sensorId}" has no valid verified last_seen timestamp.`,
        fieldId,
        sensorId,
      });
      continue;
    }

    if (lastSeen.ms > nowMs + MAX_TELEMETRY_FUTURE_SKEW_MS) {
      summary.skipped.push({
        ruleId: 'RULE_SENSOR_OFFLINE',
        reasonCode: 'SKIPPED_FUTURE_TIMESTAMP',
        detail: `Sensor "${sensorId}" timestamp "${lastSeen.iso}" exceeds clock skew.`,
        fieldId,
        sensorId,
      });
      continue;
    }

    const offlineMinutes = eff.sensorOfflineMinutes;

    const ageMinutes = Math.round(((nowMs - lastSeen.ms) / 60000) * 10) / 10;
    if (ageMinutes < offlineMinutes) {
      continue;
    }

    const cooldownMin = eff.cooldownMinutes;

    const candidate = buildSensorOfflineAlertCandidate({
      fieldId,
      fieldName: String(row.field_name),
      ownerId: String(row.owner_id),
      sensorId,
      lastSeenIso: lastSeen.iso,
      readingDataOrigin: row.reading_data_origin || null,
      ageMinutes,
      offlineMinutes,
      thresholdSource:
        row.config_offline_minutes !== null && row.config_offline_minutes !== undefined
          ? 'field_alert_configs'
          : 'operational_default',
    });

    const outcome = await persistAlertCandidate(candidate, cooldownMin, now);
    recordPersistOutcome(summary, candidate, outcome);
  }

  return summary;
}

/**
 * Evaluates overdue scheduled irrigations where scheduled_time + schedule_grace_minutes < now
 * and no execution has started, completed, skipped, or cancelled.
 */
export async function evaluateScheduleDelayAlerts(options: {
  fieldId?: string;
  scheduleId?: string;
  now?: Date;
} = {}): Promise<AlertEvaluationSummary> {
  const summary = emptySummary();
  const now = options.now ?? new Date();
  const nowMs = now.getTime();

  const clauses = ["s.status = 'SCHEDULED'"];
  const params: unknown[] = [];
  if (options.fieldId) {
    clauses.push('s.field_id = ?');
    params.push(options.fieldId);
  }
  if (options.scheduleId) {
    clauses.push('s.id = ?');
    params.push(options.scheduleId);
  }

  const schedules = await db.all<any>(
    `SELECT
       s.id AS schedule_id,
       s.field_id,
       s.scheduled_time,
       s.data_origin,
       s.water_volume_liters,
       f.name AS field_name,
       f.farmer_id AS owner_id,
       fac.enabled AS config_enabled,
       fac.schedule_grace_minutes AS config_grace_minutes,
       fac.cooldown_minutes AS config_cooldown_minutes
     FROM irrigation_schedules s
     JOIN fields f ON f.id = s.field_id
     LEFT JOIN field_alert_configs fac ON fac.field_id = s.field_id
     WHERE ${clauses.join(' AND ')}`,
    params
  );

  const effectiveCache = new Map<string, EffectiveAlertConfig>();
  const getEffective = async (fid: string): Promise<EffectiveAlertConfig> => {
    const cached = effectiveCache.get(fid);
    if (cached) return cached;
    const ctx = await getFieldContext(fid);
    const resolved =
      ctx.effectiveConfig ??
      resolveEffectiveAlertConfig({ fieldId: fid, fieldConfig: null, accountDefaults: null });
    effectiveCache.set(fid, resolved);
    return resolved;
  };

  for (const row of schedules) {
    const fieldId = String(row.field_id);
    const scheduleId = String(row.schedule_id);
    const eff = await getEffective(fieldId);

    if (row.data_origin === 'DEMO' || row.data_origin === 'SIMULATED' || row.data_origin === 'DEMO_SIMULATED') {
      summary.skipped.push({
        ruleId: 'RULE_SCHEDULE_DELAY',
        reasonCode: 'SKIPPED_SIMULATED_SCHEDULE',
        detail: `Schedule "${scheduleId}" has non-live origin "${row.data_origin}".`,
        fieldId,
        scheduleId,
      });
      continue;
    }

    if (!eff.enabled) {
      summary.skipped.push({
        ruleId: 'RULE_SCHEDULE_DELAY',
        reasonCode: 'ALERTS_DISABLED_FOR_FIELD',
        detail: `Alerts are disabled for field "${row.field_name}".`,
        fieldId,
        scheduleId,
      });
      continue;
    }

    const scheduledParsed = parseFiniteTimestamp(row.scheduled_time);
    if (!scheduledParsed) {
      summary.skipped.push({
        ruleId: 'RULE_SCHEDULE_DELAY',
        reasonCode: 'SKIPPED_INVALID_SCHEDULED_TIME',
        detail: `Schedule "${scheduleId}" has missing or invalid scheduled_time.`,
        fieldId,
        scheduleId,
      });
      continue;
    }

    const graceMinutes = eff.scheduleGraceMinutes;

    // Check existing executions for this schedule: only PENDING (unstarted) or absent execution qualifies as delayed
    const existingExecs = await db.all<{ id: string; execution_status: string }>(
      'SELECT id, execution_status FROM irrigation_executions WHERE schedule_id = ?',
      [scheduleId]
    );
    const hasSettledOrStartedExec = existingExecs.some((exec) =>
      ['IN_PROGRESS', 'COMPLETED', 'PARTIALLY_COMPLETED', 'SKIPPED', 'CANCELLED'].includes(
        exec.execution_status
      )
    );
    if (hasSettledOrStartedExec) {
      continue;
    }

    const delayMinutes = Math.round(((nowMs - scheduledParsed.ms) / 60000) * 10) / 10;
    if (scheduledParsed.ms + graceMinutes * 60000 >= nowMs) {
      continue;
    }

    const cooldownMin =
      row.config_cooldown_minutes !== null &&
      row.config_cooldown_minutes !== undefined &&
      Number.isFinite(Number(row.config_cooldown_minutes))
        ? Number(row.config_cooldown_minutes)
        : OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes;

    const candidate = buildScheduleDelayAlertCandidate({
      fieldId,
      fieldName: String(row.field_name),
      ownerId: String(row.owner_id),
      scheduleId,
      scheduledTimeIso: scheduledParsed.iso,
      delayMinutes,
      graceMinutes,
      graceSource:
        row.config_grace_minutes !== null && row.config_grace_minutes !== undefined
          ? 'field_alert_configs'
          : 'operational_default',
    });

    const outcome = await persistAlertCandidate(candidate, cooldownMin, now);
    recordPersistOutcome(summary, candidate, outcome);
  }

  return summary;
}

/**
 * Evaluates irrigation execution issues strictly from trustworthy structured lifecycle states:
 * - explicit interrupted = true (non-COMPLETED execution)
 * - PARTIALLY_COMPLETED status (requires operator review)
 * Never uses free-text keyword heuristics on farmer_notes or deviation_reason.
 */
export async function evaluateExecutionIssueAlerts(options: {
  executionId?: string;
  fieldId?: string;
  now?: Date;
} = {}): Promise<AlertEvaluationSummary> {
  const summary = emptySummary();
  const now = options.now ?? new Date();

  const clauses: string[] = [];
  const params: unknown[] = [];
  if (options.executionId) {
    clauses.push('e.id = ?');
    params.push(options.executionId);
  }
  if (options.fieldId) {
    clauses.push('e.field_id = ?');
    params.push(options.fieldId);
  }
  const whereClause = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

  const rows = await db.all<any>(
    `SELECT
       e.*,
       f.name AS field_name,
       f.farmer_id AS owner_id,
       fac.enabled AS config_enabled,
       fac.cooldown_minutes AS config_cooldown_minutes
     FROM irrigation_executions e
     JOIN fields f ON f.id = e.field_id
     LEFT JOIN field_alert_configs fac ON fac.field_id = e.field_id
     ${whereClause}`,
    params
  );

  const effectiveCache = new Map<string, EffectiveAlertConfig>();
  const getEffective = async (fid: string): Promise<EffectiveAlertConfig> => {
    const cached = effectiveCache.get(fid);
    if (cached) return cached;
    const ctx = await getFieldContext(fid);
    const resolved =
      ctx.effectiveConfig ??
      resolveEffectiveAlertConfig({ fieldId: fid, fieldConfig: null, accountDefaults: null });
    effectiveCache.set(fid, resolved);
    return resolved;
  };

  for (const row of rows) {
    const executionId = String(row.id);
    const fieldId = String(row.field_id);
    const eff = await getEffective(fieldId);

    if (!eff.enabled || !eff.executionInterruptedEnabled) {
      summary.skipped.push({
        ruleId: 'RULE_EXECUTION_FAILURE',
        reasonCode: !eff.enabled ? 'ALERTS_DISABLED_FOR_FIELD' : 'EXECUTION_INTERRUPTED_ALERTS_DISABLED',
        detail: `Execution interruption alerts are disabled for field "${row.field_name}".`,
        fieldId,
        executionId,
      });
      continue;
    }

    const execStatus = String(row.execution_status || '');
    const isInterrupted = dbBool(row.interrupted);

    if (execStatus === 'PENDING') {
      if (isInterrupted) {
        summary.skipped.push({
          ruleId: 'RULE_EXECUTION_FAILURE',
          reasonCode: 'SKIPPED_UNSTARTED_PENDING_EXECUTION',
          detail: `Execution "${executionId}" is unstarted (PENDING); operator interruption flag on an unstarted cycle cannot raise a failure alert.`,
          fieldId,
          executionId,
        });
      }
      continue;
    }

    const isPartial = execStatus === 'PARTIALLY_COMPLETED';
    const isInterruptedExecution = isInterrupted && execStatus !== 'COMPLETED';

    if (!isPartial && !isInterruptedExecution) {
      if (execStatus === 'CANCELLED' || execStatus === 'SKIPPED') {
        summary.skipped.push({
          ruleId: 'RULE_EXECUTION_FAILURE',
          reasonCode: 'SKIPPED_ROUTINE_CANCEL_OR_SKIP',
          detail: `Execution "${executionId}" status "${execStatus}" without interruption is treated as a routine operator decision.`,
          fieldId,
          executionId,
        });
      }
      continue;
    }

    const plannedLiters =
      row.planned_volume_liters !== null && row.planned_volume_liters !== undefined
        ? Number(row.planned_volume_liters)
        : null;
    const actualDuration =
      row.actual_duration_minutes !== null && row.actual_duration_minutes !== undefined
        ? Number(row.actual_duration_minutes)
        : null;

    const cooldownMin =
      row.config_cooldown_minutes !== null &&
      row.config_cooldown_minutes !== undefined &&
      Number.isFinite(Number(row.config_cooldown_minutes))
        ? Number(row.config_cooldown_minutes)
        : OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes;

    const candidate = buildExecutionIssueAlertCandidate({
      fieldId,
      fieldName: String(row.field_name),
      ownerId: String(row.owner_id),
      executionId,
      scheduleId: row.schedule_id ? String(row.schedule_id) : null,
      executionStatus: execStatus,
      interrupted: isInterrupted,
      plannedVolumeLiters: plannedLiters,
      actualDurationMinutes: actualDuration,
      deviationReason: row.deviation_reason ? String(row.deviation_reason) : null,
      farmerNotes: row.farmer_notes ? String(row.farmer_notes) : null,
    });

    const outcome = await persistAlertCandidate(candidate, cooldownMin, now);
    recordPersistOutcome(summary, candidate, outcome);
  }

  return summary;
}

export async function acknowledgeAlert(
  alertId: string,
  actorFarmerId: string,
  now: Date = new Date()
): Promise<AlertTransitionResult> {
  const row = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
  if (!row) {
    return { ok: false, statusCode: 404, error: 'Alert not found' };
  }

  if (row.status === 'RESOLVED') {
    return {
      ok: false,
      statusCode: 409,
      error: 'Resolved alerts are closed historical records and cannot be acknowledged.',
    };
  }

  if (row.status === 'ACKNOWLEDGED') {
    return { ok: true, statusCode: 200, alert: mapAlertRow(row), alreadyInState: true };
  }

  const nowIso = now.toISOString();
  const nextMeta = mergeMetadata(row.metadata_json, {
    lastLifecycleAction: 'ACKNOWLEDGED',
    acknowledgedBy: actorFarmerId,
    acknowledgedAt: nowIso,
  });

  await db.run(
    `UPDATE alerts
     SET status = 'ACKNOWLEDGED',
         acknowledged_at = ?,
         acknowledged_by = ?,
         muted_until = NULL,
         metadata_json = ?,
         updated_at = ?
     WHERE id = ?`,
    [nowIso, actorFarmerId, nextMeta, nowIso, alertId]
  );

  const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
  await cancelPendingDeliveriesForAlert(alertId, 'Alert acknowledged by operator', now).catch(
    () => 0
  );
  return { ok: true, statusCode: 200, alert: mapAlertRow(updated) };
}

export async function resolveAlert(
  alertId: string,
  actorFarmerId: string,
  resolutionNote?: string,
  now: Date = new Date()
): Promise<AlertTransitionResult> {
  const row = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
  if (!row) {
    return { ok: false, statusCode: 404, error: 'Alert not found' };
  }

  if (row.status === 'RESOLVED') {
    return { ok: true, statusCode: 200, alert: mapAlertRow(row), alreadyInState: true };
  }

  const nowIso = now.toISOString();
  const cleanNote =
    typeof resolutionNote === 'string' && resolutionNote.trim()
      ? resolutionNote.trim().slice(0, 500)
      : undefined;

  const nextMeta = mergeMetadata(row.metadata_json, {
    lastLifecycleAction: 'RESOLVED',
    resolvedBy: actorFarmerId,
    resolvedAt: nowIso,
    ...(cleanNote ? { resolutionNote: cleanNote } : {}),
  });

  await db.run(
    `UPDATE alerts
     SET status = 'RESOLVED',
         resolved_at = ?,
         resolved_by = ?,
         muted_until = NULL,
         metadata_json = ?,
         updated_at = ?
     WHERE id = ?`,
    [nowIso, actorFarmerId, nextMeta, nowIso, alertId]
  );

  const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
  await cancelPendingDeliveriesForAlert(alertId, 'Alert resolved by operator', now).catch(
    () => 0
  );
  return { ok: true, statusCode: 200, alert: mapAlertRow(updated) };
}

export async function muteAlert(
  alertId: string,
  actorFarmerId: string,
  muteInput: { muteMinutes?: unknown; mutedUntil?: unknown },
  now: Date = new Date()
): Promise<AlertTransitionResult> {
  const row = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
  if (!row) {
    return { ok: false, statusCode: 404, error: 'Alert not found' };
  }

  if (row.status === 'RESOLVED') {
    return {
      ok: false,
      statusCode: 409,
      error: 'Resolved alerts cannot be muted.',
    };
  }

  const nowMs = now.getTime();
  const nowIso = now.toISOString();
  let targetMs: number;

  if (muteInput.mutedUntil !== undefined && muteInput.mutedUntil !== null && muteInput.mutedUntil !== '') {
    const parsed = parseFiniteTimestamp(muteInput.mutedUntil);
    if (!parsed) {
      return { ok: false, statusCode: 400, error: 'mutedUntil must be a valid ISO timestamp.' };
    }
    targetMs = parsed.ms;
  } else if (muteInput.muteMinutes !== undefined && muteInput.muteMinutes !== null && muteInput.muteMinutes !== '') {
    if (typeof muteInput.muteMinutes === 'boolean') {
      return { ok: false, statusCode: 400, error: 'muteMinutes must be a positive number.' };
    }
    const mins = Number(muteInput.muteMinutes);
    if (!Number.isFinite(mins) || mins < 1 || mins > MAX_MUTE_DURATION_MINUTES) {
      return {
        ok: false,
        statusCode: 400,
        error: `muteMinutes must be between 1 and ${MAX_MUTE_DURATION_MINUTES} minutes.`,
      };
    }
    targetMs = nowMs + Math.round(mins * 60000);
  } else {
    return {
      ok: false,
      statusCode: 400,
      error: 'Provide either muteMinutes or a future mutedUntil timestamp.',
    };
  }

  if (targetMs <= nowMs) {
    return { ok: false, statusCode: 400, error: 'Mute expiration must be in the future.' };
  }

  if (targetMs - nowMs > MAX_MUTE_DURATION_MINUTES * 60000 + 60000) {
    return {
      ok: false,
      statusCode: 400,
      error: `Mute duration cannot exceed ${MAX_MUTE_DURATION_MINUTES} minutes (30 days).`,
    };
  }

  const mutedUntilIso = new Date(targetMs).toISOString();
  const nextMeta = mergeMetadata(row.metadata_json, {
    lastLifecycleAction: 'MUTED',
    mutedBy: actorFarmerId,
    mutedAt: nowIso,
    mutedUntil: mutedUntilIso,
  });

  await db.run(
    `UPDATE alerts
     SET status = 'MUTED',
         muted_until = ?,
         metadata_json = ?,
         updated_at = ?
     WHERE id = ?`,
    [mutedUntilIso, nextMeta, nowIso, alertId]
  );

  const updated = await db.get<any>('SELECT * FROM alerts WHERE id = ?', [alertId]);
  await cancelPendingDeliveriesForAlert(
    alertId,
    `Alert muted until ${mutedUntilIso}`,
    now
  ).catch(() => 0);
  return { ok: true, statusCode: 200, alert: mapAlertRow(updated) };
}

/**
 * Unified sweep helper for background/server-side evaluation of non-telemetry operational rules
 * (sensor offline + delayed schedules + execution issues).
 */
export async function runOperationalAlertSweep(options: {
  fieldId?: string;
  now?: Date;
} = {}): Promise<{
  sensorOffline: AlertEvaluationSummary;
  scheduleDelay: AlertEvaluationSummary;
  executionIssues: AlertEvaluationSummary;
}> {
  const now = options.now ?? new Date();
  const sensorOffline = await evaluateSensorOfflineAlerts({ fieldId: options.fieldId, now });
  const scheduleDelay = await evaluateScheduleDelayAlerts({ fieldId: options.fieldId, now });
  const executionIssues = await evaluateExecutionIssueAlerts({ fieldId: options.fieldId, now });
  return { sensorOffline, scheduleDelay, executionIssues };
}
