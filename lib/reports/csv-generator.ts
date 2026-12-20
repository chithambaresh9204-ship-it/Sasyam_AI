import type { ReportData } from '@/lib/reports/pdf-generator';

/**
 * RFC 4180 CSV cell escaping for commas, quotes, CR, and LF,
 * plus spreadsheet formula-injection protection on text cells.
 * Numeric values (including negative numbers) are preserved as unprefixed numbers.
 */
export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  let str = String(value);
  if (/^[\s\x00-\x1F]*[=+\-@]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatCsvRow(cells: unknown[]): string {
  return cells.map(escapeCsvCell).join(',');
}

/**
 * Generates an RFC 4180 CSV buffer from verified, database-backed ReportData.
 * Missing/unsupported metrics are explicitly recorded as "Unavailable" rather than 0.
 */
export function generateCsvReport(data: ReportData): Buffer {
  const rows: string[] = [];
  const tel = data.telemetrySummary;

  rows.push(formatCsvRow(['SECTION', 'KEY_OR_PERIOD', 'VALUE', 'UNIT_OR_CONTEXT', 'DATA_TYPE', 'NOTES']));

  // 1. Field & Period Metadata
  rows.push(formatCsvRow(['METADATA', 'Field ID', data.fieldId || '', '', 'MEASURED', '']));
  rows.push(formatCsvRow(['METADATA', 'Field Name', data.fieldName, '', 'MEASURED', '']));
  rows.push(formatCsvRow(['METADATA', 'Crop Type', data.cropType, '', 'MEASURED', '']));
  rows.push(formatCsvRow(['METADATA', 'Crop Stage', data.cropStage, '', 'MEASURED', '']));
  rows.push(formatCsvRow(['METADATA', 'Soil Type', data.soilType, '', 'MEASURED', '']));
  rows.push(formatCsvRow(['METADATA', 'Area', data.areaAcres, 'Acres', 'MEASURED', '']));
  rows.push(formatCsvRow(['METADATA', 'Operator', data.farmerName, '', 'MEASURED', 'Authenticated farmer account']));
  rows.push(formatCsvRow(['METADATA', 'Reporting Period', data.dateRangeLabel, '', 'CALCULATED', '']));
  rows.push(formatCsvRow(['METADATA', 'Period Start (UTC)', data.periodStartIso, 'ISO-8601', 'CALCULATED', '']));
  rows.push(formatCsvRow(['METADATA', 'Period End (UTC)', data.periodEndIso, 'ISO-8601', 'CALCULATED', '']));
  rows.push(formatCsvRow(['METADATA', 'Generated At', data.generationDate, '', 'CALCULATED', '']));
  const profile = data.fieldProfile;
  if (profile) {
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Sensor ID', profile.sensorId ?? 'Not recorded', '', 'CONFIGURED', '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Latitude', profile.latitude ?? 'Not recorded', 'degrees', 'CONFIGURED', '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Longitude', profile.longitude ?? 'Not recorded', 'degrees', 'CONFIGURED', '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Field Capacity', profile.fieldCapacityPct ?? 'Not recorded', '%', 'CONFIGURED', '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Wilting Point', profile.wiltingPointPct ?? 'Not recorded', '%', 'CONFIGURED', '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Flow Rate', profile.flowRateLitersPerMin ?? 'Not recorded', 'L/min', 'CONFIGURED', profile.flowRateOrigin ?? '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Irrigation Method', profile.irrigationMethod ?? 'Not recorded', '', profile.irrigationMethodConfirmed ? 'CONFIRMED' : 'UNCONFIRMED', profile.irrigationMethodSource ?? '']));
    rows.push(formatCsvRow(['FIELD_PROFILE', 'Method Recommendation', profile.irrigationMethodRecommendation ?? 'Not recorded', '', 'CONFIGURED', '']));
  }

  // 2. Core Metrics & Provenance
  const prov = data.metricProvenance;
  const avoidedVal =
    data.estimatedRainSkipAvoidedLiters !== undefined
      ? data.estimatedRainSkipAvoidedLiters
      : data.totalWaterSavedLiters ?? null;
  const varianceVal =
    data.plannedVsActualVarianceLiters !== undefined ? data.plannedVsActualVarianceLiters : null;
  rows.push(
    formatCsvRow([
      'METRIC',
      'Estimated Rain-Skip Avoided Volume',
      avoidedVal !== null ? avoidedVal : 'Unavailable',
      'Liters',
      prov?.estimatedRainSkipAvoidedLiters?.dataType || (avoidedVal !== null ? 'ESTIMATED' : 'UNAVAILABLE'),
      prov?.estimatedRainSkipAvoidedLiters?.note || '',
    ])
  );
  rows.push(
    formatCsvRow([
      'METRIC',
      'Water Delivered (Measured)',
      data.actualDeliveredLiters !== undefined && data.actualDeliveredLiters !== null
        ? data.actualDeliveredLiters
        : 'Unavailable',
      'Liters',
      prov?.actualDeliveredLiters?.dataType || 'UNAVAILABLE',
      prov?.actualDeliveredLiters?.note || '',
    ])
  );
  rows.push(
    formatCsvRow([
      'METRIC',
      'Planned vs Actual Execution Variance',
      varianceVal !== null ? varianceVal : 'Unavailable',
      'Liters',
      prov?.plannedVsActualVarianceLiters?.dataType || (varianceVal !== null ? 'CALCULATED' : 'UNAVAILABLE'),
      prov?.plannedVsActualVarianceLiters?.note || 'Actual executed volume minus planned volume (negative = under-delivered)',
    ])
  );
  rows.push(
    formatCsvRow([
      'METRIC',
      'Electricity Saved',
      data.electricitySavedKwh !== null ? data.electricitySavedKwh : 'Unavailable',
      'kWh',
      prov?.electricitySavedKwh?.dataType || 'UNAVAILABLE',
      prov?.electricitySavedKwh?.note || '',
    ])
  );
  rows.push(
    formatCsvRow([
      'METRIC',
      'Sensor Fleet Uptime',
      data.fleetUptimePct !== null ? data.fleetUptimePct : 'Unavailable',
      '%',
      prov?.fleetUptimePct?.dataType || 'UNAVAILABLE',
      prov?.fleetUptimePct?.note || '',
    ])
  );
  rows.push(
    formatCsvRow([
      'METRIC',
      'AWC Retention Index',
      data.retentionIndexPct !== null
        ? data.retentionIndexPct
        : tel?.estimatedRetentionIndexPct !== null && tel?.estimatedRetentionIndexPct !== undefined
          ? tel.estimatedRetentionIndexPct
          : 'Unavailable',
      '%',
      data.retentionIndexPct !== null
        ? prov?.retentionIndexPct?.dataType || 'CALCULATED'
        : tel?.estimatedRetentionIndexPct !== null && tel?.estimatedRetentionIndexPct !== undefined
          ? 'ESTIMATED'
          : 'UNAVAILABLE',
      data.retentionIndexPct !== null
        ? prov?.retentionIndexPct?.note || ''
        : tel?.estimatedRetentionIndexPct !== null && tel?.estimatedRetentionIndexPct !== undefined
          ? `Estimated from ${tel.estimatedReadingsCount ?? 0} non-flagged simulated/unverified readings; excluded from verified metrics.`
          : prov?.retentionIndexPct?.note || '',
    ])
  );

  // 3. Telemetry & Ingestion Audit
  rows.push(
    formatCsvRow([
      'TELEMETRY',
      'Verified Live Readings (LIVE_INGEST)',
      tel?.liveReadingsCount ?? 0,
      'readings',
      'MEASURED',
      `Excluded simulated/unverified: ${tel?.excludedSimulatedOrUnverifiedCount ?? 0}`,
    ])
  );
  rows.push(
    formatCsvRow([
      'TELEMETRY',
      'Average Soil Moisture (LIVE_INGEST)',
      tel?.avgMoisturePct !== null && tel?.avgMoisturePct !== undefined ? tel.avgMoisturePct : 'Unavailable',
      '%',
      tel?.avgMoisturePct !== null && tel?.avgMoisturePct !== undefined ? 'CALCULATED' : 'UNAVAILABLE',
      '',
    ])
  );
  rows.push(
    formatCsvRow([
      'TELEMETRY_ESTIMATE',
      'Average Soil Moisture (Simulated/Unverified)',
      tel?.estimatedAvgMoisturePct ?? 'Unavailable',
      '%',
      tel?.estimatedAvgMoisturePct !== null && tel?.estimatedAvgMoisturePct !== undefined
        ? 'ESTIMATED'
        : 'UNAVAILABLE',
      `Eligible readings=${tel?.estimatedReadingsCount ?? 0}; excluded from verified metrics`,
    ])
  );
  rows.push(
    formatCsvRow([
      'TELEMETRY_ESTIMATE',
      'Average Soil Temperature (Simulated/Unverified)',
      tel?.estimatedAvgTempC ?? 'Unavailable',
      'C',
      tel?.estimatedAvgTempC !== null && tel?.estimatedAvgTempC !== undefined
        ? 'ESTIMATED'
        : 'UNAVAILABLE',
      `Eligible readings=${tel?.estimatedReadingsCount ?? 0}; excluded from verified metrics`,
    ])
  );
  rows.push(
    formatCsvRow([
      'TELEMETRY',
      'Average Soil Temperature (LIVE_INGEST)',
      tel?.avgTempC !== null && tel?.avgTempC !== undefined ? tel.avgTempC : 'Unavailable',
      'C',
      tel?.avgTempC !== null && tel?.avgTempC !== undefined ? 'CALCULATED' : 'UNAVAILABLE',
      '',
    ])
  );
  rows.push(formatCsvRow(['INGESTION_AUDIT', 'Accepted Packets', data.auditBreakdown.acceptedCount, 'packets', 'MEASURED', '']));
  rows.push(formatCsvRow(['INGESTION_AUDIT', 'Flagged Packets', data.auditBreakdown.flaggedCount, 'packets', 'MEASURED', '']));
  rows.push(formatCsvRow(['INGESTION_AUDIT', 'Rejected Packets', data.auditBreakdown.rejectedCount, 'packets', 'MEASURED', '']));

  // 4. Schedules, Executions, Outcomes, and Alerts
  const sch = data.schedulesSummary;
  const exe = data.executionsSummary;
  const out = data.outcomesSummary;
  const al = data.alertsSummary;
  rows.push(
    formatCsvRow([
      'SCHEDULES',
      'Total Schedules',
      sch?.totalCount ?? 0,
      'schedules',
      'MEASURED',
      `Completed=${sch?.completedCount ?? 0}; SkippedRain=${sch?.skippedRainCount ?? 0}; Scheduled=${sch?.scheduledCount ?? 0}; Cancelled=${sch?.cancelledCount ?? 0}`,
    ])
  );
  rows.push(
    formatCsvRow([
      'EXECUTIONS',
      'Total Executions',
      exe?.totalCount ?? 0,
      'executions',
      'MEASURED',
      `Completed=${exe?.completedCount ?? 0}; Partial=${exe?.partialCount ?? 0}; Skipped=${exe?.skippedCount ?? 0}; MeasuredVolRuns=${exe?.measuredRunsCount ?? 0}`,
    ])
  );
  rows.push(
    formatCsvRow([
      'OUTCOMES',
      'Recorded Outcomes (Non-Rejected)',
      out?.totalCount ?? 0,
      'outcomes',
      'MEASURED',
      `Approved=${out?.approvedCount ?? 0}; Pending=${out?.pendingCount ?? 0}`,
    ])
  );
  rows.push(
    formatCsvRow([
      'ALERTS',
      'Total Alerts',
      al?.totalCount ?? 0,
      'alerts',
      'MEASURED',
      `Critical=${al?.criticalCount ?? 0}; Active=${al?.activeCount ?? 0}; Acknowledged=${al?.acknowledgedCount ?? 0}; Resolved=${al?.resolvedCount ?? 0}; Muted=${al?.mutedCount ?? 0}`,
    ])
  );

  // 5. Weekly Comparison Breakdown
  if (data.weeklyComparison.length === 0) {
    rows.push(
      formatCsvRow([
        'WEEKLY_AUDIT',
        'No records',
        'Unavailable',
        'Liters',
        'UNAVAILABLE',
        'No schedules, executions, or outcomes in selected reporting period',
      ])
    );
  } else {
    for (const w of data.weeklyComparison) {
      const rowAvoided = w.avoidedLiters !== undefined ? w.avoidedLiters : (w.savedLiters ?? null);
      rows.push(
        formatCsvRow([
          'WEEKLY_AUDIT',
          w.week,
          `planned=${w.plannedLiters ?? 'Unavailable'}; actual=${w.actualLiters ?? 'Unavailable'}; rainSkipAvoided=${rowAvoided ?? 'Unavailable'}`,
          'Liters',
          'CALCULATED',
          w.statusNote || '',
        ])
      );
    }
  }

  // 6. Live Moisture Trend
  if (data.moistureTrend.length === 0) {
    rows.push(
      formatCsvRow([
        'MOISTURE_TREND',
        'No LIVE_INGEST readings',
        'Unavailable',
        '%',
        'UNAVAILABLE',
        'No verified LIVE_INGEST telemetry in selected reporting period',
      ])
    );
  } else {
    for (const pt of data.moistureTrend) {
      rows.push(
        formatCsvRow([
          'MOISTURE_TREND',
          pt.hour,
          pt.moisturePct,
          '%',
          'MEASURED',
          'Verified LIVE_INGEST average',
        ])
      );
    }
  }

  // 7. Excluded telemetry detail, kept separate from verified metrics
  rows.push(
    formatCsvRow([
      'EXCLUDED_TELEMETRY',
      'Included detail rows',
      data.excludedTelemetryDetails?.length ?? 0,
      'readings',
      'UNVERIFIED',
      `Total excluded in period: ${tel?.excludedSimulatedOrUnverifiedCount ?? 0}; details are not used in verified metrics`,
    ])
  );
  for (const reading of data.excludedTelemetryDetails || []) {
    rows.push(
      formatCsvRow([
        'EXCLUDED_TELEMETRY',
        reading.timestamp,
        reading.soilMoisturePct ?? 'Unavailable',
        'Soil moisture (%)',
        'UNVERIFIED',
        `Sensor=${reading.sensorId}; origin=${reading.dataOrigin}; source=${reading.dataSource || 'Unavailable'}; reason=${reading.exclusionReason}; soilTempC=${reading.soilTempC ?? 'Unavailable'}; batteryPct=${reading.batteryPct ?? 'Unavailable'}; pump=${reading.pumpState || 'Unavailable'}; validation=${reading.validationStatus || 'Unavailable'}`,
      ])
    );
  }

  // 8. Record-level details, with excluded/demo records kept in separate sections
  for (const section of data.recordDetails || []) {
    rows.push(
      formatCsvRow([
        'RECORD_DETAIL_SECTION',
        section.title,
        section.records.length,
        'records shown',
        section.truncated ? 'TRUNCATED' : 'COMPLETE',
        `Total records=${section.totalCount}`,
      ])
    );
    if (section.records.length === 0) {
      rows.push(
        formatCsvRow([
          'RECORD_DETAIL',
          section.title,
          'No records',
          '',
          'UNAVAILABLE',
          'No records were recorded in this section during the selected period',
        ])
      );
    }
    for (const record of section.records) {
      rows.push(
        formatCsvRow([
          'RECORD_DETAIL',
          section.title,
          record.timestamp,
          record.status,
          record.source,
          `ID=${record.recordId}; ${record.details}`,
        ])
      );
    }
  }

  if (data.presentationSupplement) {
    const sup = data.presentationSupplement;
    rows.push(
      formatCsvRow([
        'ILLUSTRATIVE_SUPPLEMENT',
        'Rain-Skip Avoided (Simulated Estimate)',
        sup.estimatedRainSkipAvoidedLiters,
        'Liters',
        'SIMULATED',
        'Deterministic presentation estimate when verified DB records are absent; excluded from verified metrics and ML training',
      ])
    );
    rows.push(
      formatCsvRow([
        'ILLUSTRATIVE_SUPPLEMENT',
        'Water Delivered (Simulated Estimate)',
        sup.actualDeliveredLiters,
        'Liters',
        'SIMULATED',
        'Deterministic presentation estimate',
      ])
    );
    rows.push(
      formatCsvRow([
        'ILLUSTRATIVE_SUPPLEMENT',
        'Execution Variance (Simulated Estimate)',
        sup.plannedVsActualVarianceLiters,
        'Liters',
        'SIMULATED',
        'Simulated actual - planned variance',
      ])
    );
    rows.push(
      formatCsvRow([
        'ILLUSTRATIVE_SUPPLEMENT',
        'AWC Retention Index (Simulated Estimate)',
        sup.retentionIndexPct,
        '%',
        'SIMULATED',
        'Simulated root-zone AWC retention baseline',
      ])
    );
    for (const pt of sup.moistureTrend) {
      rows.push(
        formatCsvRow([
          'ILLUSTRATIVE_TREND',
          pt.date,
          pt.avgMoisturePct,
          '%',
          'SIMULATED',
          `Temp=${pt.avgTempC} C; Rainfall=${pt.rainfallMm} mm; Irrigation=${pt.irrigationLiters} L`,
        ])
      );
    }
  }

  return Buffer.from(rows.join('\r\n') + '\r\n', 'utf-8');
}
