import type {
  DataProvenanceOrigin,
  ExecutionStatus,
  IrrigationExecutionRecord,
  IrrigationOutcomeRecord,
  OutcomeEligibilityStatus,
  VolumeProvenanceSource,
} from '@/lib/db/types';

export const EXECUTION_STATUSES: readonly ExecutionStatus[] = [
  'PENDING',
  'IN_PROGRESS',
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'SKIPPED',
  'CANCELLED',
];

export const TERMINAL_EXECUTION_STATUSES: ReadonlySet<ExecutionStatus> = new Set<ExecutionStatus>([
  'COMPLETED',
  'PARTIALLY_COMPLETED',
  'SKIPPED',
  'CANCELLED',
]);

export const ALLOWED_EXECUTION_TRANSITIONS: Record<ExecutionStatus, readonly ExecutionStatus[]> = {
  PENDING: ['IN_PROGRESS', 'SKIPPED', 'CANCELLED'],
  IN_PROGRESS: ['COMPLETED', 'PARTIALLY_COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  PARTIALLY_COMPLETED: [],
  SKIPPED: [],
  CANCELLED: [],
};

export const DATA_PROVENANCE_ORIGINS: readonly DataProvenanceOrigin[] = [
  'LIVE_INGEST',
  'SENSOR_MEASURED',
  'FARMER_REPORTED',
  'OPERATOR_ENTERED',
  'SIMULATED',
];

export const VOLUME_PROVENANCE_SOURCES: readonly VolumeProvenanceSource[] = [
  'VERIFIED_FLOW_METER',
  'SENSOR_MEASURED',
  'FARMER_REPORTED',
  'OPERATOR_ENTERED',
  'SIMULATED',
  'UNVERIFIED_LEGACY',
];

export interface FlowMeterEvidenceInput {
  fieldId: string;
  executionId: string | null;
  scheduleId: string | null;
  actualIrrigationAt: string;
  actualVolumeLiters: number | null;
  measurementReference: string | null;
  dataOrigin: DataProvenanceOrigin;
  volumeSource: VolumeProvenanceSource | null;
}

export interface FlowMeterEvidenceVerification {
  verified: boolean;
  reason: string;
  measurementReference?: string | null;
  volumeSource?: VolumeProvenanceSource;
}

export type FlowMeterEvidenceVerifier = (
  input: FlowMeterEvidenceInput
) => Promise<FlowMeterEvidenceVerification>;

/**
 * Default fail-closed production verifier:
 * Current telemetry schemas store soil moisture, soil temperature, battery, and pump state only.
 * They do NOT measure irrigation volume, flow rate, or execution/cycle IDs, so no live
 * soil telemetry (MQTT, REST, or batch) can establish irrigation-volume provenance.
 */
export async function failClosedFlowMeterVerifier(
  _input: FlowMeterEvidenceInput
): Promise<FlowMeterEvidenceVerification> {
  return {
    verified: false,
    reason:
      'No verified irrigation flow-meter telemetry integration is connected; soil telemetry packets (MQTT/REST/batch) cannot prove irrigation water volume.',
  };
}

export function parseVolumeProvenance(
  raw: unknown,
  fallback: VolumeProvenanceSource = 'FARMER_REPORTED'
): { valid: boolean; source: VolumeProvenanceSource } {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, source: fallback };
  }
  if (typeof raw === 'string' && (VOLUME_PROVENANCE_SOURCES as readonly string[]).includes(raw)) {
    return { valid: true, source: raw as VolumeProvenanceSource };
  }
  return { valid: false, source: fallback };
}

export const ELIGIBILITY_STATUSES: readonly OutcomeEligibilityStatus[] = [
  'PENDING_VALIDATION',
  'VALIDATED',
  'REJECTED',
  'NOT_ELIGIBLE',
];

export interface ChronologyAndMeasurementInput {
  targetStatus?: ExecutionStatus;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  actualDurationMinutes?: number | null;
  actualVolumeLiters?: number | null;
  observedMoistureBeforePct?: number | null;
  observedMoistureAfterPct?: number | null;
  nowMs?: number;
}

export interface ChronologyAndMeasurementValidation {
  valid: boolean;
  errors: string[];
  normalizedStartTime: string | null;
  normalizedEndTime: string | null;
  actualDurationMinutes: number | null;
  actualVolumeLiters: number | null;
  observedMoistureBeforePct: number | null;
  observedMoistureAfterPct: number | null;
}

export interface PlannedVsActualComparison {
  plannedStartTime: string | null;
  plannedDurationMinutes: number | null;
  plannedVolumeLiters: number | null;
  plannedIrrigationMethod: string | null;
  actualStartTime: string | null;
  actualEndTime: string | null;
  actualDurationMinutes: number | null;
  actualVolumeLiters: number | null;
  actualIrrigationMethod: string | null;
  startDelayMinutes: number | null;
  durationVarianceMinutes: number | null;
  volumeVarianceLiters: number | null;
  hasMeasuredVolume: boolean;
  hasMeasuredDuration: boolean;
  formatted: {
    plannedVolumeLabel: string;
    actualVolumeLabel: string;
    plannedDurationLabel: string;
    actualDurationLabel: string;
  };
}

export interface OutcomeEligibilityEvaluation {
  valid: boolean;
  errors: string[];
  eligibilityStatus: OutcomeEligibilityStatus;
  mlTrainingEligible: boolean;
  validationNotes: string;
}

const MAX_DURATION_MINUTES = 10080; // 7 days
const MAX_VOLUME_LITERS = 10_000_000;
const FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

export function canTransitionExecutionStatus(
  fromStatus: ExecutionStatus,
  toStatus: ExecutionStatus
): boolean {
  const allowed = ALLOWED_EXECUTION_TRANSITIONS[fromStatus];
  return Array.isArray(allowed) && allowed.includes(toStatus);
}

export function isValidExecutionStatus(value: unknown): value is ExecutionStatus {
  return typeof value === 'string' && (EXECUTION_STATUSES as readonly string[]).includes(value);
}

export type CycleGroupStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'PARTIAL_OR_MIXED'
  | 'COMPLETED'
  | 'CANCELLED';

export interface CycleGroupExecutionSummary {
  cycleGroupId: string;
  fieldId: string;
  fieldName?: string | null;
  expectedTotalCycles: number;
  recordedExecutionCount: number;
  completedCount: number;
  partiallyCompletedCount: number;
  inProgressCount: number;
  pendingCount: number;
  unstartedCount: number;
  skippedCount: number;
  cancelledCount: number;
  groupStatus: CycleGroupStatus;
  plannedVolumeTotalLiters: number | null;
  measuredVolumeTotalLiters: number | null;
  measuredVolumeCyclesCount: number;
  allRequiredCyclesCompleted: boolean;
}

export function summarizeCycleGroupExecutions(
  executions: Array<{
    scheduleId: string;
    fieldId: string;
    fieldName?: string | null;
    cycleGroupId?: string | null;
    cycleIndex?: number | null;
    totalCycles?: number | null;
    executionStatus: ExecutionStatus;
    plannedVolumeLiters?: number | null;
    actualVolumeLiters?: number | null;
  }>,
  scheduleTotalsByGroup?: Map<string, number>
): CycleGroupExecutionSummary[] {
  const byGroup = new Map<string, typeof executions>();

  for (const row of executions) {
    if (!row.cycleGroupId) continue;
    const list = byGroup.get(row.cycleGroupId) ?? [];
    list.push(row);
    byGroup.set(row.cycleGroupId, list);
  }

  const summaries: CycleGroupExecutionSummary[] = [];
  for (const [cycleGroupId, rows] of Array.from(byGroup.entries())) {
    let completedCount = 0;
    let partiallyCompletedCount = 0;
    let inProgressCount = 0;
    let pendingCount = 0;
    let skippedCount = 0;
    let cancelledCount = 0;
    let maxDeclaredTotal = 0;
    let plannedSum = 0;
    let hasPlannedVol = false;
    let measuredSum = 0;
    let measuredVolumeCyclesCount = 0;
    const nonCancelledSchedules = new Set<string>();

    for (const r of rows) {
      if (r.totalCycles && r.totalCycles > maxDeclaredTotal) {
        maxDeclaredTotal = r.totalCycles;
      }
      if (r.executionStatus !== 'CANCELLED') {
        nonCancelledSchedules.add(r.scheduleId);
        if (r.plannedVolumeLiters != null && Number.isFinite(r.plannedVolumeLiters)) {
          plannedSum += Number(r.plannedVolumeLiters);
          hasPlannedVol = true;
        }
      }
      if (r.actualVolumeLiters != null && Number.isFinite(r.actualVolumeLiters) && r.actualVolumeLiters > 0) {
        measuredSum += Number(r.actualVolumeLiters);
        measuredVolumeCyclesCount += 1;
      }

      switch (r.executionStatus) {
        case 'COMPLETED':
          completedCount += 1;
          break;
        case 'PARTIALLY_COMPLETED':
          partiallyCompletedCount += 1;
          break;
        case 'IN_PROGRESS':
          inProgressCount += 1;
          break;
        case 'PENDING':
          pendingCount += 1;
          break;
        case 'SKIPPED':
          skippedCount += 1;
          break;
        case 'CANCELLED':
          cancelledCount += 1;
          break;
      }
    }

    const dbScheduleTotal = scheduleTotalsByGroup?.get(cycleGroupId) ?? 0;
    const expectedTotalCycles = Math.max(maxDeclaredTotal, dbScheduleTotal, nonCancelledSchedules.size, 1);
    const unstartedCount = Math.max(0, expectedTotalCycles - nonCancelledSchedules.size);

    const allRequiredCyclesCompleted =
      expectedTotalCycles > 0 &&
      completedCount >= expectedTotalCycles &&
      inProgressCount === 0 &&
      pendingCount === 0 &&
      unstartedCount === 0 &&
      partiallyCompletedCount === 0 &&
      skippedCount === 0;

    let groupStatus: CycleGroupStatus;
    if (allRequiredCyclesCompleted) {
      groupStatus = 'COMPLETED';
    } else if (inProgressCount > 0) {
      groupStatus = 'IN_PROGRESS';
    } else if (
      partiallyCompletedCount > 0 ||
      skippedCount > 0 ||
      (completedCount > 0 && (pendingCount > 0 || unstartedCount > 0 || cancelledCount > 0))
    ) {
      groupStatus = 'PARTIAL_OR_MIXED';
    } else if (
      cancelledCount > 0 &&
      completedCount === 0 &&
      partiallyCompletedCount === 0 &&
      skippedCount === 0 &&
      pendingCount === 0 &&
      inProgressCount === 0
    ) {
      groupStatus = 'CANCELLED';
    } else {
      groupStatus = 'PENDING';
    }

    summaries.push({
      cycleGroupId,
      fieldId: rows[0].fieldId,
      fieldName: rows[0].fieldName ?? null,
      expectedTotalCycles,
      recordedExecutionCount: rows.length,
      completedCount,
      partiallyCompletedCount,
      inProgressCount,
      pendingCount,
      unstartedCount,
      skippedCount,
      cancelledCount,
      groupStatus,
      plannedVolumeTotalLiters: hasPlannedVol ? Number(plannedSum.toFixed(1)) : null,
      measuredVolumeTotalLiters: measuredVolumeCyclesCount > 0 ? Number(measuredSum.toFixed(1)) : null,
      measuredVolumeCyclesCount,
      allRequiredCyclesCompleted,
    });
  }

  return summaries;
}

export function parseDataProvenance(
  raw: unknown,
  fallback: DataProvenanceOrigin = 'FARMER_REPORTED'
): { valid: boolean; origin: DataProvenanceOrigin } {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, origin: fallback };
  }
  if (typeof raw === 'string' && (DATA_PROVENANCE_ORIGINS as readonly string[]).includes(raw)) {
    return { valid: true, origin: raw as DataProvenanceOrigin };
  }
  return { valid: false, origin: fallback };
}

export function validateScheduleExecutable(
  scheduleStatus: string,
  options?: { isDemo?: boolean }
): { executable: boolean; reason?: string } {
  if (options?.isDemo) {
    return {
      executable: false,
      reason: 'Demo or simulated schedule templates cannot be recorded as real-world irrigation executions.',
    };
  }
  if (scheduleStatus !== 'SCHEDULED') {
    return {
      executable: false,
      reason: `Schedule status '${scheduleStatus}' is not farmer-approved. Only 'SCHEDULED' plans can be executed.`,
    };
  }
  return { executable: true };
}

function parseOptionalIsoTimestamp(
  value: string | null | undefined,
  label: string,
  errors: string[]
): { ms: number | null; iso: string | null } {
  if (value === undefined || value === null || value === '') {
    return { ms: null, iso: null };
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    errors.push(`${label} must be a valid ISO-8601 timestamp.`);
    return { ms: null, iso: null };
  }
  return { ms: parsed, iso: new Date(parsed).toISOString() };
}

function parseOptionalPositiveNumber(
  value: unknown,
  label: string,
  max: number,
  errors: string[]
): number | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > max) {
    errors.push(`${label} must be a finite number greater than 0 and at most ${max}.`);
    return null;
  }
  return num;
}

function parseOptionalMoisturePct(
  value: unknown,
  label: string,
  errors: string[]
): number | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    errors.push(`${label} must be between 0 and 100 percent.`);
    return null;
  }
  return Number(num.toFixed(2));
}

export function validateChronologyAndMeasurements(
  input: ChronologyAndMeasurementInput
): ChronologyAndMeasurementValidation {
  const errors: string[] = [];
  const nowMs = input.nowMs ?? Date.now();

  const startParsed = parseOptionalIsoTimestamp(input.actualStartTime, 'actualStartTime', errors);
  const endParsed = parseOptionalIsoTimestamp(input.actualEndTime, 'actualEndTime', errors);

  if (startParsed.ms !== null && endParsed.ms !== null && endParsed.ms <= startParsed.ms) {
    errors.push('actualEndTime must be strictly after actualStartTime.');
  }

  if (endParsed.ms !== null && endParsed.ms > nowMs + FUTURE_CLOCK_SKEW_MS) {
    errors.push('actualEndTime cannot be significantly in the future.');
  }

  if (
    (input.targetStatus === 'COMPLETED' || input.targetStatus === 'PARTIALLY_COMPLETED') &&
    (startParsed.iso === null || endParsed.iso === null)
  ) {
    errors.push(
      `Both actualStartTime and actualEndTime are required when marking an execution as ${input.targetStatus}.`
    );
  }

  const actualDurationMinutes = parseOptionalPositiveNumber(
    input.actualDurationMinutes,
    'actualDurationMinutes',
    MAX_DURATION_MINUTES,
    errors
  );
  const actualVolumeLiters = parseOptionalPositiveNumber(
    input.actualVolumeLiters,
    'actualVolumeLiters',
    MAX_VOLUME_LITERS,
    errors
  );
  const observedMoistureBeforePct = parseOptionalMoisturePct(
    input.observedMoistureBeforePct,
    'observedMoistureBeforePct',
    errors
  );
  const observedMoistureAfterPct = parseOptionalMoisturePct(
    input.observedMoistureAfterPct,
    'observedMoistureAfterPct',
    errors
  );

  return {
    valid: errors.length === 0,
    errors,
    normalizedStartTime: startParsed.iso,
    normalizedEndTime: endParsed.iso,
    actualDurationMinutes: actualDurationMinutes !== null ? Math.round(actualDurationMinutes) : null,
    actualVolumeLiters: actualVolumeLiters !== null ? Number(actualVolumeLiters.toFixed(2)) : null,
    observedMoistureBeforePct,
    observedMoistureAfterPct,
  };
}

export function buildPlannedVsActualComparison(row: {
  plannedStartTime?: string | null;
  plannedDurationMinutes?: number | null;
  plannedVolumeLiters?: number | null;
  plannedIrrigationMethod?: string | null;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  actualDurationMinutes?: number | null;
  actualVolumeLiters?: number | null;
  actualIrrigationMethod?: string | null;
}): PlannedVsActualComparison {
  const plannedStartTime = row.plannedStartTime ?? null;
  const plannedDurationMinutes =
    row.plannedDurationMinutes !== undefined && row.plannedDurationMinutes !== null
      ? Number(row.plannedDurationMinutes)
      : null;
  const plannedVolumeLiters =
    row.plannedVolumeLiters !== undefined && row.plannedVolumeLiters !== null
      ? Number(row.plannedVolumeLiters)
      : null;
  const actualStartTime = row.actualStartTime ?? null;
  const actualEndTime = row.actualEndTime ?? null;
  const actualDurationMinutes =
    row.actualDurationMinutes !== undefined && row.actualDurationMinutes !== null
      ? Number(row.actualDurationMinutes)
      : null;
  const actualVolumeLiters =
    row.actualVolumeLiters !== undefined && row.actualVolumeLiters !== null
      ? Number(row.actualVolumeLiters)
      : null;

  let startDelayMinutes: number | null = null;
  if (plannedStartTime && actualStartTime) {
    const pMs = Date.parse(plannedStartTime);
    const aMs = Date.parse(actualStartTime);
    if (!Number.isNaN(pMs) && !Number.isNaN(aMs)) {
      startDelayMinutes = Math.round((aMs - pMs) / 60000);
    }
  }

  const durationVarianceMinutes =
    actualDurationMinutes !== null && plannedDurationMinutes !== null
      ? Number((actualDurationMinutes - plannedDurationMinutes).toFixed(1))
      : null;

  const volumeVarianceLiters =
    actualVolumeLiters !== null && plannedVolumeLiters !== null
      ? Number((actualVolumeLiters - plannedVolumeLiters).toFixed(1))
      : null;

  return {
    plannedStartTime,
    plannedDurationMinutes,
    plannedVolumeLiters,
    plannedIrrigationMethod: row.plannedIrrigationMethod ?? null,
    actualStartTime,
    actualEndTime,
    actualDurationMinutes,
    actualVolumeLiters,
    actualIrrigationMethod: row.actualIrrigationMethod ?? null,
    startDelayMinutes,
    durationVarianceMinutes,
    volumeVarianceLiters,
    hasMeasuredVolume: actualVolumeLiters !== null,
    hasMeasuredDuration: actualDurationMinutes !== null,
    formatted: {
      plannedVolumeLabel:
        plannedVolumeLiters !== null ? `${Math.round(plannedVolumeLiters)} L` : 'Not available',
      actualVolumeLabel:
        actualVolumeLiters !== null ? `${Math.round(actualVolumeLiters)} L` : 'Not available',
      plannedDurationLabel:
        plannedDurationMinutes !== null ? `${Math.round(plannedDurationMinutes)} min` : 'Not available',
      actualDurationLabel:
        actualDurationMinutes !== null ? `${Math.round(actualDurationMinutes)} min` : 'Not available',
    },
  };
}

export function evaluateOutcomeEligibility(input: {
  outcomeId?: string | null;
  actualIrrigationAt: string;
  actualVolumeLiters?: number | null;
  actualDurationMinutes?: number | null;
  dataOrigin: DataProvenanceOrigin;
  volumeSource?: VolumeProvenanceSource | null;
  measurementReference?: string | null;
  reviewStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  observedMoistureBeforePct?: number | null;
  observedMoistureAfterPct?: number | null;
  executionStatus?: ExecutionStatus | null;
}): OutcomeEligibilityEvaluation {
  const errors: string[] = [];
  const parsedTs = Date.parse(input.actualIrrigationAt);
  if (!input.actualIrrigationAt || Number.isNaN(parsedTs)) {
    errors.push('actualIrrigationAt must be a valid ISO-8601 timestamp.');
  }

  if (input.actualVolumeLiters !== undefined && input.actualVolumeLiters !== null) {
    if (!Number.isFinite(input.actualVolumeLiters) || input.actualVolumeLiters <= 0 || input.actualVolumeLiters > MAX_VOLUME_LITERS) {
      errors.push('actualVolumeLiters must be greater than 0 when provided.');
    }
  }

  if (input.actualDurationMinutes !== undefined && input.actualDurationMinutes !== null) {
    if (!Number.isFinite(input.actualDurationMinutes) || input.actualDurationMinutes <= 0 || input.actualDurationMinutes > MAX_DURATION_MINUTES) {
      errors.push('actualDurationMinutes must be greater than 0 when provided.');
    }
  }

  if (
    input.observedMoistureBeforePct !== undefined &&
    input.observedMoistureBeforePct !== null &&
    (!Number.isFinite(input.observedMoistureBeforePct) ||
      input.observedMoistureBeforePct < 0 ||
      input.observedMoistureBeforePct > 100)
  ) {
    errors.push('observedMoistureBeforePct must be between 0 and 100.');
  }

  if (
    input.observedMoistureAfterPct !== undefined &&
    input.observedMoistureAfterPct !== null &&
    (!Number.isFinite(input.observedMoistureAfterPct) ||
      input.observedMoistureAfterPct < 0 ||
      input.observedMoistureAfterPct > 100)
  ) {
    errors.push('observedMoistureAfterPct must be between 0 and 100.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
      eligibilityStatus: 'REJECTED',
      mlTrainingEligible: false,
      validationNotes: errors.join(' '),
    };
  }

  // Rule 1: Simulated data is strictly excluded from training and validation promotion.
  if (input.dataOrigin === 'SIMULATED') {
    return {
      valid: true,
      errors: [],
      eligibilityStatus: 'NOT_ELIGIBLE',
      mlTrainingEligible: false,
      validationNotes:
        'Simulated telemetry/outcome record is isolated from validated training datasets.',
    };
  }

  if (input.reviewStatus === 'REJECTED') {
    return {
      valid: true,
      errors: [],
      eligibilityStatus: 'REJECTED',
      mlTrainingEligible: false,
      validationNotes: 'Outcome was rejected during field owner review.',
    };
  }

  if (input.reviewStatus === 'PENDING') {
    return {
      valid: true,
      errors: [],
      eligibilityStatus: 'PENDING_VALIDATION',
      mlTrainingEligible: false,
      validationNotes: 'Awaiting field owner review before operational validation.',
    };
  }

  // reviewStatus === 'APPROVED'
  if (input.executionStatus === 'SKIPPED' || input.executionStatus === 'CANCELLED') {
    return {
      valid: true,
      errors: [],
      eligibilityStatus: 'NOT_ELIGIBLE',
      mlTrainingEligible: false,
      validationNotes: `Linked execution is '${input.executionStatus}'; non-irrigated events are not eligible as positive irrigation volume data.`,
    };
  }

  if (input.actualVolumeLiters === undefined || input.actualVolumeLiters === null || input.actualVolumeLiters <= 0) {
    return {
      valid: true,
      errors: [],
      eligibilityStatus: 'NOT_ELIGIBLE',
      mlTrainingEligible: false,
      validationNotes:
        'Approved operationally, but actualWaterVolume was not measured (NULL); excluded from quantitative validation and ML training.',
    };
  }

  // Operational validation passed; check ml/training_data_guard.py provenance requirements strictly.
  const hasVerifiedFlowMeterRef =
    input.volumeSource === 'VERIFIED_FLOW_METER' &&
    typeof input.measurementReference === 'string' &&
    input.measurementReference.trim().length > 0;

  const mlTrainingEligible = Boolean(
    input.outcomeId &&
      !Number.isNaN(parsedTs) &&
      input.dataOrigin === 'LIVE_INGEST' &&
      input.reviewStatus === 'APPROVED' &&
      input.actualVolumeLiters > 0 &&
      hasVerifiedFlowMeterRef
  );

  const validationNotes = mlTrainingEligible
    ? 'Validated LIVE_INGEST owner-approved flow-meter outcome meeting ml/training_data_guard.py criteria.'
    : `Validated operational observation (${input.dataOrigin}; volumeSource=${input.volumeSource ?? 'NONE'}); mlTrainingEligible=false because ML training requires LIVE_INGEST + VERIFIED_FLOW_METER + verified measurementReference.`;

  return {
    valid: true,
    errors: [],
    eligibilityStatus: 'VALIDATED',
    mlTrainingEligible,
    validationNotes,
  };
}

export interface RawExecutionRow {
  id: string;
  field_id: string;
  farmer_id: string;
  schedule_id: string;
  prediction_id?: string | null;
  cycle_group_id?: string | null;
  cycle_index?: number | null;
  planned_start_time?: string | null;
  planned_duration_minutes?: number | null;
  planned_volume_liters?: number | null;
  planned_irrigation_method?: string | null;
  actual_start_time?: string | null;
  actual_end_time?: string | null;
  actual_duration_minutes?: number | null;
  actual_volume_liters?: number | null;
  actual_irrigation_method?: string | null;
  execution_status: ExecutionStatus;
  data_origin: DataProvenanceOrigin;
  volume_source?: VolumeProvenanceSource | null;
  duration_source?: DataProvenanceOrigin | null;
  measurement_reference?: string | null;
  interrupted: number | boolean;
  deviation_reason?: string | null;
  farmer_notes?: string | null;
  recorded_by?: string | null;
  created_at: string;
  updated_at: string;
}

export function mapExecutionRow(row: RawExecutionRow): IrrigationExecutionRecord & {
  comparison: PlannedVsActualComparison;
} {
  const mapped: IrrigationExecutionRecord = {
    id: row.id,
    fieldId: row.field_id,
    farmerId: row.farmer_id,
    scheduleId: row.schedule_id,
    predictionId: row.prediction_id ?? null,
    cycleGroupId: row.cycle_group_id ?? null,
    cycleIndex: row.cycle_index ?? null,
    plannedStartTime: row.planned_start_time ?? null,
    plannedDurationMinutes: row.planned_duration_minutes ?? null,
    plannedVolumeLiters: row.planned_volume_liters ?? null,
    plannedIrrigationMethod: row.planned_irrigation_method ?? null,
    actualStartTime: row.actual_start_time ?? null,
    actualEndTime: row.actual_end_time ?? null,
    actualDurationMinutes: row.actual_duration_minutes ?? null,
    actualVolumeLiters: row.actual_volume_liters ?? null,
    actualIrrigationMethod: row.actual_irrigation_method ?? null,
    executionStatus: row.execution_status,
    dataOrigin: row.data_origin,
    volumeSource: row.volume_source ?? null,
    durationSource: row.duration_source ?? null,
    measurementReference: row.measurement_reference ?? null,
    interrupted: Boolean(row.interrupted),
    deviationReason: row.deviation_reason ?? null,
    farmerNotes: row.farmer_notes ?? null,
    recordedBy: row.recorded_by ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  return {
    ...mapped,
    comparison: buildPlannedVsActualComparison(mapped),
  };
}

export interface RawOutcomeRow {
  id: string;
  prediction_id?: string | null;
  schedule_id?: string | null;
  execution_id?: string | null;
  field_id: string;
  farmer_id: string;
  irrigation_method?: string | null;
  actual_irrigation_at: string;
  actual_volume_liters?: number | null;
  actual_duration_minutes?: number | null;
  source: string;
  data_origin: DataProvenanceOrigin;
  volume_source?: VolumeProvenanceSource | null;
  duration_source?: DataProvenanceOrigin | null;
  measurement_reference?: string | null;
  review_status: 'PENDING' | 'APPROVED' | 'REJECTED';
  eligibility_status: OutcomeEligibilityStatus;
  validation_notes?: string | null;
  observed_moisture_before_pct?: number | null;
  observed_moisture_after_pct?: number | null;
  farmer_feedback?: string | null;
  notes?: string | null;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
  updated_at?: string | null;
}

export function mapOutcomeRow(row: RawOutcomeRow): IrrigationOutcomeRecord & {
  mlTrainingEligible: boolean;
} {
  const evalResult = evaluateOutcomeEligibility({
    outcomeId: row.id,
    actualIrrigationAt: row.actual_irrigation_at,
    actualVolumeLiters: row.actual_volume_liters ?? null,
    actualDurationMinutes: row.actual_duration_minutes ?? null,
    dataOrigin: row.data_origin || 'FARMER_REPORTED',
    volumeSource: row.volume_source ?? null,
    measurementReference: row.measurement_reference ?? null,
    reviewStatus: row.review_status,
    observedMoistureBeforePct: row.observed_moisture_before_pct ?? null,
    observedMoistureAfterPct: row.observed_moisture_after_pct ?? null,
  });

  const isUnverifiedLive = String(row.source || '').toUpperCase() === 'UNVERIFIED_LIVE_CLAIM';

  return {
    id: row.id,
    predictionId: row.prediction_id ?? null,
    scheduleId: row.schedule_id ?? null,
    executionId: row.execution_id ?? null,
    fieldId: row.field_id,
    farmerId: row.farmer_id,
    irrigationMethod: row.irrigation_method ?? null,
    actualIrrigationAt: row.actual_irrigation_at,
    actualVolumeLiters: row.actual_volume_liters ?? null,
    actualDurationMinutes: row.actual_duration_minutes ?? null,
    source: row.source,
    dataOrigin: row.data_origin,
    volumeSource: row.volume_source ?? null,
    durationSource: row.duration_source ?? null,
    measurementReference: row.measurement_reference ?? null,
    reviewStatus: row.review_status,
    eligibilityStatus: row.eligibility_status,
    validationNotes: row.validation_notes ?? evalResult.validationNotes,
    observedMoistureBeforePct: row.observed_moisture_before_pct ?? null,
    observedMoistureAfterPct: row.observed_moisture_after_pct ?? null,
    farmerFeedback: row.farmer_feedback ?? null,
    notes: row.notes ?? null,
    reviewedBy: row.reviewed_by ?? null,
    reviewedAt: row.reviewed_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? null,
    mlTrainingEligible:
      !isUnverifiedLive &&
      row.eligibility_status === 'VALIDATED' &&
      evalResult.mlTrainingEligible,
  };
}
