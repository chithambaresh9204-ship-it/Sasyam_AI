export type PresentationDateRange = 'week' | 'month' | 'season';

export interface IllustrativeFieldInput {
  id: string;
  name: string;
  crop_type?: string | null;
  crop_stage?: string | null;
  soil_type?: string | null;
  area_acres?: number | null;
  field_capacity_pct?: number | null;
  wilting_point_pct?: number | null;
}

export interface IllustrativeMoistureTrendPoint {
  date: string;
  avgMoisturePct: number;
  avgTempC: number;
  rainfallMm: number;
  irrigationLiters: number;
  readingCount: number;
  dataOrigin: 'SIMULATED';
}

export interface IllustrativeWeeklyComparisonRow {
  week: string;
  plannedLiters: number;
  actualLiters: number;
  avoidedLiters: number;
  savedLiters?: number | null;
  statusNote: string;
  dataOrigin: 'SIMULATED';
}

export interface IllustrativeReportSupplement {
  isIllustrative: true;
  provenanceLabel: 'SIMULATED / ESTIMATED';
  estimatedRainSkipAvoidedLiters: number;
  actualDeliveredLiters: number;
  plannedLiters: number;
  plannedVsActualVarianceLiters: number;
  retentionIndexPct: number;
  plainLanguageSummary: string;
  telemetrySummary: {
    avgMoisturePct: number;
    avgTempC: number;
    minMoisturePct: number;
    maxMoisturePct: number;
    simulatedReadingsCount: number;
    estimatedRetentionIndexPct: number;
  };
  irrigationSummary: {
    completedCount: number;
    partialCount: number;
    skippedCount: number;
    rainSkipCount: number;
    cancelledCount: number;
    totalPlannedLiters: number;
    totalDeliveredLiters: number;
    totalRainfallMm: number;
  };
  alertsSummary: {
    totalCount: number;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
    activeCount: number;
    resolvedCount: number;
  };
  weeklyComparison: IllustrativeWeeklyComparisonRow[];
  moistureTrend: IllustrativeMoistureTrendPoint[];
}

export interface IllustrativeHistoryBundle {
  isIllustrative: true;
  schedules: Array<{
    id: string;
    field_id: string;
    field_name: string;
    scheduled_time: string;
    created_at: string;
    source: 'AI_OPTIMIZER' | 'AI_COPILOT';
    water_depth_mm: number;
    duration_minutes: number;
    water_volume_liters: number;
    status: 'COMPLETED' | 'PARTIAL' | 'SKIPPED' | 'CANCELLED' | 'SKIPPED_RAIN';
    reason: string;
    data_origin: 'SIMULATED';
    isSimulated: true;
  }>;
  executions: Array<{
    id: string;
    schedule_id: string;
    fieldId: string;
    fieldName: string;
    cycleIndex: number;
    totalCycles: number;
    executionStatus: 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'INTERRUPTED' | 'SKIPPED';
    plannedIrrigationMethod: string;
    actualIrrigationMethod: string;
    actualStartTime: string;
    actualEndTime: string;
    createdAt: string;
    actualVolumeLiters: number;
    actualDurationMinutes: number;
    dataOrigin: 'SIMULATED';
    interrupted: boolean;
    deviationReason: string | null;
    comparison: {
      formatted: {
        plannedDurationLabel: string;
        plannedVolumeLabel: string;
        actualDurationLabel: string;
        actualVolumeLabel: string;
      };
    };
    isSimulated: true;
  }>;
  outcomes: Array<{
    id: string;
    executionId: string;
    fieldId: string;
    fieldName: string;
    actualIrrigationAt: string;
    actualDurationMinutes: number;
    actualVolumeLiters: number;
    sourceType: 'SIMULATED_PRESENTATION';
    dataOrigin: 'SIMULATED';
    reviewStatus: 'SIMULATED_NON_ML';
    mlEligible: false;
    notes: string;
    isSimulated: true;
  }>;
  summary: {
    estimatedWaterDispatchedLiters: number;
    precipitationCreditSavedLiters: number;
    recordedEventsCount: number;
    completedCount: number;
    partialCount: number;
    skippedCount: number;
    cancelledCount: number;
    rainSkipCount: number;
  };
}

export interface IllustrativeAlertItem {
  id: string;
  fieldId: string;
  fieldName: string;
  alertType: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  status: 'ACTIVE' | 'ACKNOWLEDGED' | 'MUTED' | 'RESOLVED';
  title: string;
  message: string;
  dedupeKey: string;
  occurrenceCount: number;
  triggeredAt: string;
  lastSeenAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  mutedUntil: string | null;
  muteReason: string | null;
  metadata: Record<string, any>;
  isSimulated: true;
  dataOrigin: 'SIMULATED';
}

export interface IllustrativeAlertsResult {
  isIllustrative: true;
  alerts: IllustrativeAlertItem[];
  summary: {
    total: number;
    active: number;
    criticalActive: number;
    acknowledged: number;
    muted: number;
    resolved: number;
  };
  weeklyTrend: Array<{
    date: string;
    total: number;
    critical: number;
    warning: number;
    info: number;
  }>;
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function createRng(seedStr: string) {
  let state = hashSeed(seedStr) || 1;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function normalizeDateRange(dateRange?: string): PresentationDateRange {
  if (dateRange === 'week' || dateRange === 'month' || dateRange === 'season') {
    return dateRange;
  }
  return 'season';
}

function isoDateDaysAgo(daysAgo: number, hourUtc = 6): string {
  const now = new Date();
  const d = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo, hourUtc, 30, 0, 0)
  );
  return d.toISOString();
}

function utcDayKeyDaysAgo(daysAgo: number): string {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysAgo));
  return d.toISOString().slice(0, 10);
}

export function buildIllustrativeReportSupplement(params: {
  fieldId: string;
  fieldName: string;
  cropType?: string | null;
  cropStage?: string | null;
  soilType?: string | null;
  areaAcres?: number | null;
  dateRange?: string;
  dateRangeLabel?: string;
  fieldCapacityPct?: number | null;
  wiltingPointPct?: number | null;
}): IllustrativeReportSupplement {
  const range = normalizeDateRange(params.dateRange);
  const area = Math.max(0.5, Number(params.areaAcres) || 3.5);
  const crop = params.cropType || 'Sugarcane';
  const stage = params.cropStage || 'Vegetative';
  const soil = params.soilType || 'Clay Loam';
  const rng = createRng(`${params.fieldId}:${range}:report`);

  const wp =
    params.wiltingPointPct != null && Number.isFinite(Number(params.wiltingPointPct))
      ? Number(params.wiltingPointPct)
      : 20;
  const fc =
    params.fieldCapacityPct != null &&
    Number.isFinite(Number(params.fieldCapacityPct)) &&
    Number(params.fieldCapacityPct) > wp
      ? Number(params.fieldCapacityPct)
      : 38;

  const trendCount = range === 'week' ? 7 : range === 'month' ? 10 : 12;
  const stepDays = range === 'week' ? 1 : range === 'month' ? 3 : 7;

  const moistureTrend: IllustrativeMoistureTrendPoint[] = [];
  for (let idx = trendCount - 1; idx >= 0; idx--) {
    const daysAgo = idx * stepDays;
    const ratio = 0.56 + rng() * 0.28; // within healthy 56%-84% AWC band
    const moisture = round1(wp + (fc - wp) * ratio);
    const temp = round1(25.2 + rng() * 6.4);
    const hasRain = rng() > 0.62;
    const rainfallMm = hasRain ? round1(3.2 + rng() * 14.5) : 0;
    const irrigationLiters = hasRain ? 0 : Math.round((2100 + rng() * 1600) * (area / 3.5) / 50) * 50;

    moistureTrend.push({
      date: utcDayKeyDaysAgo(daysAgo),
      avgMoisturePct: moisture,
      avgTempC: temp,
      rainfallMm,
      irrigationLiters,
      readingCount: 12 + Math.floor(rng() * 12),
      dataOrigin: 'SIMULATED',
    });
  }

  const avgMoisturePct = round1(
    moistureTrend.reduce((acc, p) => acc + p.avgMoisturePct, 0) / moistureTrend.length
  );
  const avgTempC = round1(
    moistureTrend.reduce((acc, p) => acc + p.avgTempC, 0) / moistureTrend.length
  );
  const minMoisturePct = Math.min(...moistureTrend.map((p) => p.avgMoisturePct));
  const maxMoisturePct = Math.max(...moistureTrend.map((p) => p.avgMoisturePct));
  const retentionIndexPct = Math.max(
    0,
    Math.min(100, Math.round(((avgMoisturePct - wp) / (fc - wp)) * 100))
  );

  const cycleCount = range === 'week' ? 3 : range === 'month' ? 4 : 6;
  const cyclePrefix = range === 'week' ? 'Day Block' : range === 'month' ? 'Week' : 'Fortnight';
  const weeklyComparison: IllustrativeWeeklyComparisonRow[] = [];

  for (let i = 0; i < cycleCount; i++) {
    const planned = Math.round((5200 + rng() * 2400) * (area / 3.5) / 100) * 100;
    const actualFactor = 0.9 + rng() * 0.14;
    const actual = Math.round((planned * actualFactor) / 50) * 50;
    const avoided = rng() > 0.35 ? Math.round((1400 + rng() * 1800) * (area / 3.5) / 50) * 50 : 0;

    weeklyComparison.push({
      week: `${cyclePrefix} ${i + 1}`,
      plannedLiters: planned,
      actualLiters: actual,
      avoidedLiters: avoided,
      statusNote: avoided > 0 ? 'SIMULATED · Rain-Skip Est.' : 'SIMULATED · Scheduled Run',
      dataOrigin: 'SIMULATED',
    });
  }

  const plannedLiters = weeklyComparison.reduce((s, w) => s + w.plannedLiters, 0);
  const actualDeliveredLiters = weeklyComparison.reduce((s, w) => s + w.actualLiters, 0);
  const estimatedRainSkipAvoidedLiters = weeklyComparison.reduce((s, w) => s + w.avoidedLiters, 0);
  const plannedVsActualVarianceLiters = actualDeliveredLiters - plannedLiters;

  const history = buildIllustrativeIrrigationHistory(
    {
      id: params.fieldId,
      name: params.fieldName,
      crop_type: crop,
      crop_stage: stage,
      soil_type: soil,
      area_acres: area,
      field_capacity_pct: fc,
      wilting_point_pct: wp,
    },
    range
  );

  const alertsResult = buildIllustrativeAlerts(
    [
      {
        id: params.fieldId,
        name: params.fieldName,
        crop_type: crop,
        soil_type: soil,
        area_acres: area,
      },
    ],
    params.fieldId,
    'ALL',
    'ALL'
  );

  const totalRainfallMm = round1(moistureTrend.reduce((s, p) => s + p.rainfallMm, 0));

  const plainLanguageSummary =
    `Illustrative presentation estimate for ${params.fieldName} (${crop}, ${stage}, ${soil}, ${area} acres) over ${params.dateRangeLabel || range}: ` +
    `no verified live telemetry or committed DB ledger rows were recorded in this window, so Sasyam AI displays deterministic simulated hydrology baselines (${avgMoisturePct}% avg moisture, ${retentionIndexPct}% AWC retention, ` +
    `${actualDeliveredLiters.toLocaleString()} L estimated applied water, ${estimatedRainSkipAvoidedLiters.toLocaleString()} L estimated rain-skip avoided, ${totalRainfallMm} mm cumulative rainfall). ` +
    `These simulated figures are separated from verified telemetry and excluded from ML training.`;

  return {
    isIllustrative: true,
    provenanceLabel: 'SIMULATED / ESTIMATED',
    estimatedRainSkipAvoidedLiters,
    actualDeliveredLiters,
    plannedLiters,
    plannedVsActualVarianceLiters,
    retentionIndexPct,
    plainLanguageSummary,
    telemetrySummary: {
      avgMoisturePct,
      avgTempC,
      minMoisturePct,
      maxMoisturePct,
      simulatedReadingsCount: moistureTrend.reduce((s, p) => s + p.readingCount, 0),
      estimatedRetentionIndexPct: retentionIndexPct,
    },
    irrigationSummary: {
      completedCount: history.summary.completedCount,
      partialCount: history.summary.partialCount,
      skippedCount: history.summary.skippedCount,
      rainSkipCount: history.summary.rainSkipCount,
      cancelledCount: history.summary.cancelledCount,
      totalPlannedLiters: plannedLiters,
      totalDeliveredLiters: actualDeliveredLiters,
      totalRainfallMm,
    },
    alertsSummary: {
      totalCount: alertsResult.summary.total,
      criticalCount: alertsResult.alerts.filter((a) => a.severity === 'CRITICAL').length,
      warningCount: alertsResult.alerts.filter((a) => a.severity === 'WARNING').length,
      infoCount: alertsResult.alerts.filter((a) => a.severity === 'INFO').length,
      activeCount: alertsResult.summary.active,
      resolvedCount: alertsResult.summary.resolved,
    },
    weeklyComparison,
    moistureTrend,
  };
}

export function buildIllustrativeIrrigationHistory(
  field: IllustrativeFieldInput,
  dateRange?: string
): IllustrativeHistoryBundle {
  const range = normalizeDateRange(dateRange);
  const area = Math.max(0.5, Number(field.area_acres) || 3.5);
  const crop = field.crop_type || 'Sugarcane';
  const rng = createRng(`${field.id}:${range}:history`);

  const statusPlan: Array<'COMPLETED' | 'PARTIAL' | 'SKIPPED' | 'CANCELLED' | 'SKIPPED_RAIN'> = [
    'COMPLETED',
    'COMPLETED',
    'SKIPPED_RAIN',
    'COMPLETED',
    'PARTIAL',
    'COMPLETED',
    'SKIPPED',
    'COMPLETED',
    'SKIPPED_RAIN',
    'COMPLETED',
    'CANCELLED',
    'COMPLETED',
  ];

  const spanDays = range === 'week' ? 7 : range === 'month' ? 28 : 72;
  const schedules: IllustrativeHistoryBundle['schedules'] = [];
  const executions: IllustrativeHistoryBundle['executions'] = [];
  const outcomes: IllustrativeHistoryBundle['outcomes'] = [];

  for (let i = 0; i < statusPlan.length; i++) {
    const status = statusPlan[i];
    const daysAgo = Math.max(1, Math.round(((i + 1) / statusPlan.length) * spanDays));
    const scheduledStart = isoDateDaysAgo(daysAgo, 5 + (i % 3));
    const durationMinutes = 35 + Math.floor(rng() * 40);
    const baseVolume = Math.round((durationMinutes * 55 * (area / 3.5)) / 50) * 50;
    const waterDepthMm = round1(Math.max(4, (baseVolume / (area * 4046.86)) * 10));
    const schedId = `sim_sched_${hashSeed(field.id)}_${i + 1}`;
    const execId = `sim_exec_${hashSeed(field.id)}_${i + 1}`;

    let triggerReason = `Simulated diurnal ${crop} root-zone schedule (SIMULATED)`;
    if (status === 'SKIPPED_RAIN') {
      triggerReason = 'Simulated precipitation forecast (>6.0 mm) withheld pump run (SIMULATED)';
    } else if (status === 'PARTIAL') {
      triggerReason = 'Simulated early cutoff at 72% target duration (SIMULATED)';
    } else if (status === 'SKIPPED') {
      triggerReason = 'Simulated manual deferral during field maintenance (SIMULATED)';
    } else if (status === 'CANCELLED') {
      triggerReason = 'Simulated operator cancellation prior to valve open (SIMULATED)';
    }

    schedules.push({
      id: schedId,
      field_id: field.id,
      field_name: field.name,
      scheduled_time: scheduledStart,
      created_at: scheduledStart,
      source: i % 3 === 0 ? 'AI_COPILOT' : 'AI_OPTIMIZER',
      water_depth_mm: waterDepthMm,
      duration_minutes: durationMinutes,
      water_volume_liters: baseVolume,
      status,
      reason: triggerReason,
      data_origin: 'SIMULATED',
      isSimulated: true,
    });

    if (status === 'COMPLETED' || status === 'PARTIAL') {
      const actualDur = status === 'COMPLETED' ? durationMinutes : Math.max(15, Math.round(durationMinutes * 0.72));
      const actualVol = status === 'COMPLETED' ? Math.round((baseVolume * (0.95 + rng() * 0.08)) / 25) * 25 : Math.round((baseVolume * 0.72) / 25) * 25;
      const startDate = new Date(scheduledStart);
      const endDate = new Date(startDate.getTime() + actualDur * 60_000);

      executions.push({
        id: execId,
        schedule_id: schedId,
        fieldId: field.id,
        fieldName: field.name,
        cycleIndex: i + 1,
        totalCycles: statusPlan.length,
        executionStatus: status === 'COMPLETED' ? 'COMPLETED' : 'PARTIALLY_COMPLETED',
        plannedIrrigationMethod: 'Drip',
        actualIrrigationMethod: 'Drip',
        actualStartTime: scheduledStart,
        actualEndTime: endDate.toISOString(),
        createdAt: scheduledStart,
        actualDurationMinutes: actualDur,
        actualVolumeLiters: actualVol,
        dataOrigin: 'SIMULATED',
        interrupted: status === 'PARTIAL',
        deviationReason: status === 'PARTIAL' ? 'Simulated pressure drop cutoff' : null,
        comparison: {
          formatted: {
            plannedDurationLabel: `${durationMinutes} min`,
            plannedVolumeLabel: `${baseVolume.toLocaleString()} L`,
            actualDurationLabel: `${actualDur} min`,
            actualVolumeLabel: `${actualVol.toLocaleString()} L`,
          },
        },
        isSimulated: true,
      });

      if (i < 4) {
        outcomes.push({
          id: `sim_out_${hashSeed(field.id)}_${i + 1}`,
          executionId: execId,
          fieldId: field.id,
          fieldName: field.name,
          actualIrrigationAt: endDate.toISOString(),
          actualDurationMinutes: actualDur,
          actualVolumeLiters: actualVol,
          sourceType: 'SIMULATED_PRESENTATION',
          dataOrigin: 'SIMULATED',
          reviewStatus: 'SIMULATED_NON_ML',
          mlEligible: false,
          notes: 'Illustrative presentation example only — not owner-verified and excluded from ML training.',
          isSimulated: true,
        });
      }
    }
  }

  const completedCount = schedules.filter((s) => s.status === 'COMPLETED').length;
  const partialCount = schedules.filter((s) => s.status === 'PARTIAL').length;
  const skippedCount = schedules.filter((s) => s.status === 'SKIPPED').length;
  const cancelledCount = schedules.filter((s) => s.status === 'CANCELLED').length;
  const rainSkipCount = schedules.filter((s) => s.status === 'SKIPPED_RAIN').length;

  const estimatedWaterDispatchedLiters = executions.reduce(
    (sum, ex) => sum + (ex.actualVolumeLiters ?? 0),
    0
  );
  const precipitationCreditSavedLiters = schedules
    .filter((s) => s.status === 'SKIPPED_RAIN')
    .reduce((sum, s) => sum + s.water_volume_liters, 0);

  return {
    isIllustrative: true,
    schedules,
    executions,
    outcomes,
    summary: {
      estimatedWaterDispatchedLiters,
      precipitationCreditSavedLiters,
      recordedEventsCount: schedules.length,
      completedCount,
      partialCount,
      skippedCount,
      cancelledCount,
      rainSkipCount,
    },
  };
}

export function buildIllustrativeAlerts(
  fields: IllustrativeFieldInput[],
  fieldFilter: string = 'ALL',
  severityFilter: string = 'ALL',
  statusFilter: string = 'OPEN'
): IllustrativeAlertsResult {
  const targetFields =
    fields.length > 0
      ? fieldFilter === 'ALL'
        ? fields.slice(0, 3)
        : fields.filter((f) => f.id === fieldFilter)
      : [{ id: 'illustrative_field_01', name: 'Primary Field', crop_type: 'Sugarcane' }];

  const allGenerated: IllustrativeAlertItem[] = [];

  for (const field of targetFields) {
    const fHash = hashSeed(field.id);
    const crop = field.crop_type || 'Crop';
    const templates: Array<{
      alertType: string;
      severity: 'CRITICAL' | 'WARNING' | 'INFO';
      status: 'ACTIVE' | 'ACKNOWLEDGED' | 'MUTED' | 'RESOLVED';
      title: string;
      message: string;
      daysAgo: number;
      ruleId: string;
    }> = [
      {
        alertType: 'LOW_MOISTURE',
        severity: 'CRITICAL',
        status: 'ACTIVE',
        title: `Critical Low Soil Moisture (${field.name})`,
        message: `[SIMULATED] Root-zone moisture fell below configured threshold for ${crop}. Inspect irrigation readiness.`,
        daysAgo: 0,
        ruleId: 'RULE_LOW_MOISTURE_CRIT',
      },
      {
        alertType: 'EXECUTION_INTERRUPTED',
        severity: 'CRITICAL',
        status: 'ACTIVE',
        title: `Irrigation Execution Interrupted (${field.name})`,
        message: `[SIMULATED] Valve cycle paused before planned target volume completion. Check line pressure.`,
        daysAgo: 1,
        ruleId: 'RULE_EXECUTION_INTERRUPTED',
      },
      {
        alertType: 'SENSOR_OFFLINE',
        severity: 'WARNING',
        status: 'ACKNOWLEDGED',
        title: `Sensor Telemetry Delayed (${field.name})`,
        message: `[SIMULATED] No telemetry packet received within the configured 30-minute heartbeat window.`,
        daysAgo: 2,
        ruleId: 'RULE_SENSOR_OFFLINE',
      },
      {
        alertType: 'SCHEDULE_DELAYED',
        severity: 'WARNING',
        status: 'MUTED',
        title: `Scheduled Irrigation Window Delayed (${field.name})`,
        message: `[SIMULATED] Approved irrigation schedule exceeded the configured start delay tolerance.`,
        daysAgo: 3,
        ruleId: 'RULE_SCHEDULE_DELAYED',
      },
      {
        alertType: 'EXCESSIVE_MOISTURE',
        severity: 'WARNING',
        status: 'ACTIVE',
        title: `Excessive Soil Moisture Warning (${field.name})`,
        message: `[SIMULATED] Root-zone moisture exceeded upper comfort threshold; pump automation paused.`,
        daysAgo: 4,
        ruleId: 'RULE_EXCESSIVE_MOISTURE',
      },
      {
        alertType: 'LOW_MOISTURE',
        severity: 'INFO',
        status: 'RESOLVED',
        title: `Early Moisture Drift Notice (${field.name})`,
        message: `[SIMULATED] Moisture approached refill trigger and recovered after scheduled irrigation.`,
        daysAgo: 5,
        ruleId: 'RULE_LOW_MOISTURE_WARN',
      },
      {
        alertType: 'SCHEDULE_DELAYED',
        severity: 'INFO',
        status: 'RESOLVED',
        title: `Rain-Hold Schedule Advisory (${field.name})`,
        message: `[SIMULATED] Diurnal cycle deferred due to rainfall forecast; resolved after field check.`,
        daysAgo: 6,
        ruleId: 'RULE_RAIN_HOLD_INFO',
      },
    ];

    templates.forEach((tpl, idx) => {
      const triggeredAt = isoDateDaysAgo(tpl.daysAgo, 7 + idx);
      allGenerated.push({
        id: `sim_alert_${fHash}_${idx + 1}`,
        fieldId: field.id,
        fieldName: field.name,
        alertType: tpl.alertType,
        severity: tpl.severity,
        status: tpl.status,
        title: tpl.title,
        message: tpl.message,
        dedupeKey: `sim:${field.id}:${tpl.ruleId}`,
        occurrenceCount: 1 + ((fHash + idx) % 3),
        triggeredAt,
        lastSeenAt: triggeredAt,
        acknowledgedAt: tpl.status === 'ACKNOWLEDGED' ? triggeredAt : null,
        resolvedAt: tpl.status === 'RESOLVED' ? triggeredAt : null,
        mutedUntil: tpl.status === 'MUTED' ? isoDateDaysAgo(-1, 12) : null,
        muteReason: tpl.status === 'MUTED' ? 'Simulated maintenance mute window' : null,
        metadata: {
          simulated: true,
          ruleId: tpl.ruleId,
        },
        isSimulated: true,
        dataOrigin: 'SIMULATED',
      });
    });
  }

  const scopedByFieldAndSeverity = allGenerated.filter((item) => {
    if (fieldFilter !== 'ALL' && item.fieldId !== fieldFilter) return false;
    if (severityFilter !== 'ALL' && item.severity !== severityFilter) return false;
    return true;
  });

  const summary = {
    total: scopedByFieldAndSeverity.length,
    active: scopedByFieldAndSeverity.filter((a) => a.status === 'ACTIVE').length,
    criticalActive: scopedByFieldAndSeverity.filter(
      (a) => a.status === 'ACTIVE' && a.severity === 'CRITICAL'
    ).length,
    acknowledged: scopedByFieldAndSeverity.filter((a) => a.status === 'ACKNOWLEDGED').length,
    muted: scopedByFieldAndSeverity.filter((a) => a.status === 'MUTED').length,
    resolved: scopedByFieldAndSeverity.filter((a) => a.status === 'RESOLVED').length,
  };

  const alerts = scopedByFieldAndSeverity.filter((a) => {
    if (statusFilter === 'OPEN') {
      return a.status === 'ACTIVE' || a.status === 'ACKNOWLEDGED' || a.status === 'MUTED';
    }
    if (statusFilter === 'ALL') return true;
    return a.status === statusFilter;
  });

  const weeklyTrend = Array.from({ length: 7 }, (_, offset) => {
    const daysAgo = 6 - offset;
    const date = utcDayKeyDaysAgo(daysAgo);
    const matchingDay = scopedByFieldAndSeverity.filter(
      (a) => a.triggeredAt.slice(0, 10) === date
    );
    return {
      date,
      total: matchingDay.length,
      critical: matchingDay.filter((a) => a.severity === 'CRITICAL').length,
      warning: matchingDay.filter((a) => a.severity === 'WARNING').length,
      info: matchingDay.filter((a) => a.severity === 'INFO').length,
    };
  });

  return {
    isIllustrative: true,
    alerts,
    summary,
    weeklyTrend,
  };
}
