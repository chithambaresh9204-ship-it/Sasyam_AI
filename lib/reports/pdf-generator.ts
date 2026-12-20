/**
 * Sasyam AI — Pure TypeScript Vector PDF 1.4 Generator
 * Generates valid, self-contained 2-page PDF summary documents with text, vector charts,
 * metadata headers, KPI summary boxes, and styling without external native binaries.
 */

import { resolveReportKpis } from './kpi-resolver';

export type MetricDataType = 'MEASURED' | 'CALCULATED' | 'ESTIMATED' | 'UNAVAILABLE';

export interface MetricProvenanceNote {
  dataType: MetricDataType;
  note: string;
}

export interface ReportWeeklyRow {
  week: string;
  plannedLiters: number | null;
  actualLiters: number | null;
  /** Estimated volume of schedules skipped specifically due to rain (never verified savings) */
  avoidedLiters: number | null;
  /** @deprecated Use avoidedLiters */
  savedLiters?: number | null;
  statusNote?: string;
}

export interface ReportTelemetryDetail {
  timestamp: string;
  sensorId: string;
  dataOrigin: string;
  dataSource: string | null;
  validationStatus: string | null;
  exclusionReason: string;
  soilMoisturePct: number | null;
  soilTempC: number | null;
  batteryPct: number | null;
  pumpState: string | null;
}

export interface ReportRecordDetail {
  timestamp: string;
  recordId: string;
  status: string;
  source: string;
  details: string;
}

export interface ReportRecordDetailSection {
  title: string;
  totalCount: number;
  records: ReportRecordDetail[];
  truncated: boolean;
}

export interface ReportData {
  fieldId?: string;
  fieldName: string;
  farmerName: string;
  cropType: string;
  cropStage: string;
  soilType: string;
  areaAcres: number;
  dateRangeLabel: string;
  periodStartIso: string;
  periodEndIso: string;
  generationDate: string;
  /** Estimated volume from eligible SKIPPED_RAIN schedules only (provenance: ESTIMATED) */
  estimatedRainSkipAvoidedLiters: number | null;
  /** Actual executed/outcome volume minus planned volume (actual - planned) */
  plannedVsActualVarianceLiters: number | null;
  /** @deprecated Ambiguous legacy field; always null or deprecated alias, use estimatedRainSkipAvoidedLiters */
  totalWaterSavedLiters?: number | null;
  electricitySavedKwh: number | null;
  fleetUptimePct: number | null;
  retentionIndexPct: number | null;
  cropHealthScore: number | null;
  actualDeliveredLiters?: number | null;
  plainLanguageSummary: string;
  auditBreakdown: {
    acceptedCount: number;
    flaggedCount: number;
    rejectedCount: number;
  };
  telemetrySummary?: {
    liveReadingsCount: number;
    excludedSimulatedOrUnverifiedCount: number;
    avgMoisturePct: number | null;
    avgTempC: number | null;
    estimatedReadingsCount?: number;
    estimatedAvgMoisturePct?: number | null;
    estimatedAvgTempC?: number | null;
    estimatedRetentionIndexPct?: number | null;
  };
  schedulesSummary?: {
    totalCount: number;
    completedCount: number;
    skippedRainCount: number;
    scheduledCount: number;
    cancelledCount: number;
  };
  executionsSummary?: {
    totalCount: number;
    completedCount: number;
    partialCount: number;
    skippedCount: number;
    measuredRunsCount: number;
  };
  outcomesSummary?: {
    totalCount: number;
    approvedCount: number;
    pendingCount: number;
  };
  alertsSummary?: {
    totalCount: number;
    activeCount: number;
    acknowledgedCount: number;
    resolvedCount: number;
    mutedCount: number;
    criticalCount: number;
  };
  metricProvenance?: {
    estimatedRainSkipAvoidedLiters?: MetricProvenanceNote;
    plannedVsActualVarianceLiters?: MetricProvenanceNote;
    /** @deprecated */
    totalWaterSavedLiters?: MetricProvenanceNote;
    electricitySavedKwh: MetricProvenanceNote;
    fleetUptimePct: MetricProvenanceNote;
    retentionIndexPct: MetricProvenanceNote;
    actualDeliveredLiters: MetricProvenanceNote;
  };
  moistureTrend: Array<{ hour: string; moisturePct: number }>;
  weeklyComparison: ReportWeeklyRow[];
  excludedTelemetryDetails?: ReportTelemetryDetail[];
  excludedTelemetryDetailsTruncated?: boolean;
  fieldProfile?: {
    sensorId: string | null;
    latitude: number | null;
    longitude: number | null;
    fieldCapacityPct: number | null;
    wiltingPointPct: number | null;
    flowRateLitersPerMin: number | null;
    flowRateOrigin: string | null;
    irrigationMethod: string | null;
    irrigationMethodConfirmed: boolean;
    irrigationMethodRecommendation: string | null;
    irrigationMethodSource: string | null;
  };
  recordDetails?: ReportRecordDetailSection[];
  presentationSupplement?: import('@/lib/presentation/illustrative-data').IllustrativeReportSupplement;
}

/**
 * Escapes characters for PDF literal strings (ASCII / PDFDocEncoding)
 */
function escapePdfText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function asciiSafe(text: unknown): string {
  return String(text ?? '')
    .replace(/\u00B7/g, '-')
    .replace(/[^\x20-\x7E]/g, '?');
}

function addPdfText(
  stream: string[],
  x: number,
  y: number,
  size: number,
  text: unknown,
  bold = false,
  color = '0.12 0.16 0.13'
): void {
  stream.push('BT');
  stream.push(`/${bold ? 'F1' : 'F2'} ${size} Tf`);
  stream.push(`${color} rg`);
  stream.push(`${x} ${y} Td`);
  stream.push(`(${escapePdfText(asciiSafe(text))}) Tj`);
  stream.push('ET');
}

function wrapText(text: string, maxChars: number): string[] {
  const words = asciiSafe(text).split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if ((current + ' ' + word).trim().length > maxChars) {
      if (current.trim()) lines.push(current.trim());
      current = word;
    } else {
      current = (current + ' ' + word).trim();
    }
  }
  if (current.trim()) lines.push(current.trim());
  return lines;
}

/**
 * Generates binary PDF Buffer implementing strict PDF-1.4 specification (2-page executive summary).
 * Mirrors the in-app ReportPreviewCard summary view without row-level telemetry/audit dumps.
 */
export function generatePdfReport(data: ReportData): Buffer {
  if (!data || !data.fieldName) {
    throw new Error('PDF Generation failed: Report data object or fieldName is missing');
  }

  const resolvedKpis = resolveReportKpis(data);
  const sup = data.presentationSupplement;

  // Guardrail: never silently render "Unavailable" when presentationSupplement has a computed estimate
  if (sup) {
    if (sup.estimatedRainSkipAvoidedLiters != null && resolvedKpis.rainSkipAvoided.value == null) {
      throw new Error('PDF Generation invariant failed: Rain-Skip Avoided resolved to null despite supplement.');
    }
    if (sup.actualDeliveredLiters != null && resolvedKpis.waterDelivered.value == null) {
      throw new Error('PDF Generation invariant failed: Water Delivered resolved to null despite supplement.');
    }
    if (sup.plannedVsActualVarianceLiters != null && resolvedKpis.executionVariance.value == null) {
      throw new Error('PDF Generation invariant failed: Execution Variance resolved to null despite supplement.');
    }
    if (sup.retentionIndexPct != null && resolvedKpis.awcRetention.value == null) {
      throw new Error('PDF Generation invariant failed: AWC Retention resolved to null despite supplement.');
    }
  }

  const totalPageCount = 2;

  // =========================================================================
  // PAGE 1: Header, Field & Sensor Profile, 4 KPI Cards, AI Agronomic Summary
  // =========================================================================
  const p1: string[] = [];

  // Background warm cream (#FAF8F5)
  p1.push('q', '0.98 0.97 0.95 rg', '0 0 595.28 841.89 re f', 'Q');

  // Header Bar (Deep Ink)
  p1.push('q', '0.12 0.16 0.13 rg', '36 765 523.28 45 re f', 'Q');
  addPdfText(p1, 48, 785, 15.5, 'SASYAM AI - PRECISION AGRONOMIC REPORT', true, '1 1 1');
  addPdfText(p1, 48, 772, 8.5, 'Root-Zone Hydrology Telemetry Audit & Irrigation Performance', false, '0.66 0.73 0.63');

  // Report Metadata Card
  p1.push('q', '1 1 1 rg', '0.85 0.84 0.82 RG', '0.8 w', '36 686 523.28 67 re b', 'Q');
  addPdfText(
    p1,
    48,
    734,
    10,
    `Field: ${data.fieldName}  |  Crop: ${data.cropType} (${data.cropStage})  |  Area: ${data.areaAcres} Acres`,
    true
  );
  addPdfText(
    p1,
    48,
    716,
    8.5,
    `Farmer: ${data.farmerName}  |  Hydraulic Profile: ${data.soilType}`,
    false,
    '0.35 0.38 0.35'
  );
  addPdfText(
    p1,
    48,
    698,
    8,
    `Period: ${data.dateRangeLabel}  |  Generated: ${data.generationDate}`,
    false,
    '0.45 0.48 0.45'
  );

  // Field & Sensor Profile Card
  const profile = data.fieldProfile;
  p1.push('q', '1 1 1 rg', '0.85 0.84 0.82 RG', '0.8 w', '36 592 523.28 82 re b', 'Q');
  addPdfText(p1, 48, 657, 9, 'Field & Sensor Profile (Configured Field Metadata)', true);
  addPdfText(
    p1,
    48,
    641,
    7.5,
    `Sensor ID: ${profile?.sensorId || 'Not configured'}    |    Coordinates: ${
      profile?.latitude != null && profile?.longitude != null
        ? `${profile.latitude}, ${profile.longitude}`
        : 'Not configured'
    }`,
    false,
    '0.3 0.33 0.3'
  );
  addPdfText(
    p1,
    48,
    625,
    7.5,
    `Field Capacity / Wilting Point: ${profile?.fieldCapacityPct ?? 'N/A'}% / ${profile?.wiltingPointPct ?? 'N/A'}%    |    Flow Rate: ${
      profile?.flowRateLitersPerMin != null
        ? `${profile.flowRateLitersPerMin} L/min (${profile.flowRateOrigin || 'source N/A'})`
        : 'Not configured'
    }`,
    false,
    '0.3 0.33 0.3'
  );
  addPdfText(
    p1,
    48,
    609,
    7.5,
    `Irrigation Method: ${profile?.irrigationMethod || 'Not configured'} (${
      profile?.irrigationMethodConfirmed ? 'confirmed' : 'unconfirmed'
    })    |    Recommended: ${profile?.irrigationMethodRecommendation || 'N/A'} (${
      profile?.irrigationMethodSource || 'source N/A'
    })`,
    false,
    '0.3 0.33 0.3'
  );

  // 4 Executive KPI Stat Cards (using unified resolveReportKpis)
  addPdfText(p1, 36, 568, 9.5, 'Executive Agronomic Performance Summary:', true);
  const kpiCards = [
    {
      label: 'RAIN-SKIP AVOIDED (EST)',
      val:
        resolvedKpis.rainSkipAvoided.value !== null
          ? `${resolvedKpis.rainSkipAvoided.value.toLocaleString()} L`
          : 'Unavailable',
      sub: resolvedKpis.rainSkipAvoided.provenanceLabel,
      isSim: resolvedKpis.rainSkipAvoided.isSimulated,
    },
    {
      label: 'WATER DELIVERED',
      val:
        resolvedKpis.waterDelivered.value !== null
          ? `${resolvedKpis.waterDelivered.value.toLocaleString()} L`
          : 'Unavailable',
      sub: resolvedKpis.waterDelivered.provenanceLabel,
      isSim: resolvedKpis.waterDelivered.isSimulated,
    },
    {
      label: 'EXECUTION VARIANCE',
      val:
        resolvedKpis.executionVariance.value !== null
          ? `${resolvedKpis.executionVariance.value > 0 ? '+' : ''}${resolvedKpis.executionVariance.value.toLocaleString()} L`
          : 'Unavailable',
      sub: resolvedKpis.executionVariance.provenanceLabel,
      isSim: resolvedKpis.executionVariance.isSimulated,
    },
    {
      label: resolvedKpis.awcRetention.isEstimate ? 'AWC RETENTION (EST)' : 'AWC RETENTION',
      val:
        resolvedKpis.awcRetention.value !== null
          ? `${resolvedKpis.awcRetention.value}%`
          : 'Unavailable',
      sub: resolvedKpis.awcRetention.provenanceLabel,
      isSim: resolvedKpis.awcRetention.isSimulated,
    },
  ];

  kpiCards.forEach((kpi, idx) => {
    const boxX = 36 + idx * 133;
    const boxW = 125;
    const boxY = 492;
    const boxH = 64;

    p1.push('q', '1 1 1 rg', '0.85 0.84 0.82 RG', '0.8 w', `${boxX} ${boxY} ${boxW} ${boxH} re b`);
    p1.push('0.29 0.39 0.31 rg', `${boxX} ${boxY + boxH - 2.5} ${boxW} 2.5 re f`, 'Q');

    addPdfText(p1, boxX + 7, boxY + 46, 6.2, kpi.label, false, '0.45 0.48 0.45');
    addPdfText(p1, boxX + 7, boxY + 26, 12, kpi.val, true, '0.12 0.16 0.13');
    addPdfText(
      p1,
      boxX + 7,
      boxY + 10,
      5.2,
      kpi.sub.slice(0, 34),
      kpi.isSim,
      kpi.isSim ? '0.62 0.35 0.05' : '0.3 0.5 0.3'
    );
  });

  // AI Agronomic Intelligence & Water Conservation Summary
  const summaryBoxY = 335;
  const summaryBoxH = 135;
  p1.push('q', '0.92 0.95 0.91 rg', '0.66 0.73 0.63 RG', '1 w', `36 ${summaryBoxY} 523.28 ${summaryBoxH} re b`, 'Q');
  addPdfText(
    p1,
    48,
    summaryBoxY + summaryBoxH - 18,
    9.5,
    'AI Agronomic Intelligence & Water Conservation Summary:',
    true,
    '0.2 0.3 0.2'
  );
  if (resolvedKpis.usingSimulatedIntel) {
    addPdfText(p1, 415, summaryBoxY + summaryBoxH - 18, 7, '[SIMULATED / ESTIMATED]', true, '0.62 0.35 0.05');
  }

  const summaryLines = wrapText(resolvedKpis.summaryText, 96);
  summaryLines.slice(0, 9).forEach((lineStr, lineIdx) => {
    addPdfText(p1, 48, summaryBoxY + summaryBoxH - 36 - lineIdx * 11, 8, lineStr, false, '0.15 0.2 0.15');
  });

  // Page 1 Footer
  p1.push('q', '0.85 0.84 0.82 RG', '0.5 w', '36 45 523.28 0.5 re f', 'Q');
  addPdfText(
    p1,
    36,
    34,
    6.5,
    'Sasyam AI Agronomic Platform. Grounded in Capacitance Telemetry & Meteorological Models.',
    false,
    '0.5 0.5 0.5'
  );
  addPdfText(p1, 515, 34, 6.5, `Page 1 of ${totalPageCount}`, false, '0.5 0.5 0.5');

  // =========================================================================
  // PAGE 2: Ingestion Audit Counts, Weekly Water Dispatch Chart & Ledger, Trend
  // =========================================================================
  const p2: string[] = [];

  p2.push('q', '0.98 0.97 0.95 rg', '0 0 595.28 841.89 re f', 'Q');
  p2.push('q', '0.12 0.16 0.13 rg', '36 765 523.28 45 re f', 'Q');
  addPdfText(p2, 48, 785, 14, 'TELEMETRY AUDIT & WATER DISPATCH SUMMARY', true, '1 1 1');
  addPdfText(
    p2,
    48,
    772,
    8,
    `${data.fieldName}  |  ${data.dateRangeLabel}  |  Counts & Period Summary`,
    false,
    '0.66 0.73 0.63'
  );

  // Telemetry Trustworthiness & Ingestion Quality Audit (Counts Only)
  const auditY = 692;
  addPdfText(p2, 36, auditY + 46, 9.5, 'Telemetry Trustworthiness & Ingestion Quality Audit (Packet Counts):', true);

  const auditCards = [
    { label: 'ACCEPTED (NOMINAL)', count: data.auditBreakdown?.acceptedCount ?? 0, sub: 'Passed physics & rate gates' },
    { label: 'FLAGGED (ADVISORY)', count: data.auditBreakdown?.flaggedCount ?? 0, sub: 'High delta/jump checked' },
    { label: 'REJECTED (ANOMALIES)', count: data.auditBreakdown?.rejectedCount ?? 0, sub: 'Out of physical bounds' },
  ];

  auditCards.forEach((aud, aIdx) => {
    const audX = 36 + aIdx * 178;
    const audW = 168;
    p2.push('q', '1 1 1 rg', '0.85 0.84 0.82 RG', '0.8 w', `${audX} ${auditY} ${audW} 40 re b`, 'Q');
    addPdfText(p2, audX + 8, auditY + 27, 6.5, aud.label, false, '0.45 0.48 0.45');
    addPdfText(p2, audX + 8, auditY + 12, 11, `${aud.count.toLocaleString()} packets`, true);
  });

  // Weekly Water Dispatch Audit Bar Chart
  const chartBoxY = 532;
  addPdfText(p2, 36, chartBoxY + 132, 10, 'Weekly Water Dispatch Audit (Planned vs. Actual & Est. Rain-Skip)', true);

  const verifiedWeeks = (data.weeklyComparison || []).slice(0, 6);
  const usingSimulatedWeeks =
    verifiedWeeks.length === 0 && Boolean(sup?.weeklyComparison?.length);
  const visibleWeeks = usingSimulatedWeeks
    ? (sup?.weeklyComparison || []).slice(0, 6)
    : verifiedWeeks;

  if (usingSimulatedWeeks) {
    addPdfText(p2, 430, chartBoxY + 132, 7, '[SIMULATED / ESTIMATED]', true, '0.62 0.35 0.05');
  }

  p2.push('q', '1 1 1 rg', '0.85 0.84 0.82 RG', '0.8 w', `36 ${chartBoxY} 523.28 122 re b`, 'Q');

  // Chart Legend
  p2.push('q', '0.12 0.16 0.13 rg', `360 ${chartBoxY + 108} 9 6 re f`);
  p2.push('0.29 0.39 0.31 rg', `440 ${chartBoxY + 108} 9 6 re f`, 'Q');
  addPdfText(p2, 372, chartBoxY + 108, 7, 'Planned Volume', false, '0.2 0.2 0.2');
  addPdfText(p2, 452, chartBoxY + 108, 7, 'Actual Dispatched', false, '0.2 0.2 0.2');

  const chartYBase = chartBoxY + 22;
  const maxLiters = Math.max(
    1,
    ...visibleWeeks.flatMap((w) => [w.plannedLiters ?? 0, w.actualLiters ?? 0])
  );
  const barChartHeight = 70;

  if (visibleWeeks.length === 0) {
    addPdfText(
      p2,
      130,
      chartBoxY + 54,
      8.5,
      'No schedule or execution volume records in the selected reporting period.',
      false,
      '0.45 0.48 0.45'
    );
  } else {
    visibleWeeks.forEach((item, idx) => {
      const groupX = 56 + idx * 80;
      if (item.plannedLiters !== null) {
        const plannedHeight = (item.plannedLiters / maxLiters) * barChartHeight;
        p2.push('q', '0.12 0.16 0.13 rg', `${groupX} ${chartYBase} 18 ${plannedHeight} re f`, 'Q');
      } else {
        addPdfText(p2, groupX + 2, chartYBase + 4, 5.5, 'N/A', false, '0.55 0.55 0.55');
      }
      if (item.actualLiters !== null) {
        const actualHeight = (item.actualLiters / maxLiters) * barChartHeight;
        p2.push('q', '0.29 0.39 0.31 rg', `${groupX + 21} ${chartYBase} 18 ${actualHeight} re f`, 'Q');
      } else {
        addPdfText(p2, groupX + 23, chartYBase + 4, 5.5, 'N/A', false, '0.55 0.55 0.55');
      }
      addPdfText(p2, groupX + 2, chartYBase - 12, 6.5, item.week, false, '0.4 0.4 0.4');
    });
  }

  // Detailed Cycle Performance Ledger Table
  const tableY = 502;
  addPdfText(p2, 36, tableY, 9.5, 'Detailed Cycle Performance Ledger:', true);
  p2.push('q', '0.92 0.92 0.9 rg', `36 ${tableY - 22} 523.28 18 re f`, 'Q');

  const tableHeaders: Array<[number, string]> = [
    [44, 'CYCLE PERIOD'],
    [140, 'PLANNED (L)'],
    [230, 'APPLIED (L)'],
    [320, 'RAIN-SKIP EST (L)'],
    [420, 'STATUS & AUDIT NOTE'],
  ];
  for (const [hx, hLabel] of tableHeaders) {
    addPdfText(p2, hx, tableY - 16, 7, hLabel, true, '0.15 0.2 0.15');
  }

  if (visibleWeeks.length === 0) {
    addPdfText(p2, 44, tableY - 40, 8, 'No irrigation cycles recorded in this period.', false, '0.45 0.48 0.45');
  } else {
    visibleWeeks.forEach((row, rIdx) => {
      const rowY = tableY - 40 - rIdx * 20;
      p2.push('q', '0.9 0.89 0.88 RG', '0.5 w', `36 ${rowY - 4} 523.28 0.5 re f`, 'Q');

      const plannedText = row.plannedLiters !== null ? row.plannedLiters.toLocaleString() : 'Unavailable';
      const actualText = row.actualLiters !== null ? row.actualLiters.toLocaleString() : 'Unavailable';
      const rowAvoided = row.avoidedLiters !== undefined ? row.avoidedLiters : (row.savedLiters ?? null);
      const savedText = rowAvoided !== null ? `${rowAvoided.toLocaleString()} L` : 'Unavailable';
      const noteText = row.statusNote || ((rowAvoided ?? 0) > 0 ? 'Rain-Skip Est.' : 'Recorded Period');

      addPdfText(p2, 44, rowY, 7, row.week, false, '0.2 0.2 0.2');
      addPdfText(p2, 140, rowY, 7, plannedText, false, '0.2 0.2 0.2');
      addPdfText(p2, 230, rowY, 7, actualText, false, '0.2 0.2 0.2');
      addPdfText(p2, 320, rowY, 7, savedText, true, '0.29 0.39 0.31');
      addPdfText(p2, 420, rowY, 6.5, noteText.slice(0, 32), false, '0.3 0.3 0.3');
    });
  }

  // Verified Soil Moisture Trend Summary Line
  const trendY = 250;
  addPdfText(p2, 36, trendY + 18, 9, 'Soil Moisture Trend Summary:', true);
  const trendPoints = (data.moistureTrend || []).slice(-8);
  const simTrend = sup?.moistureTrend || [];
  const trendLine =
    trendPoints.length > 0
      ? trendPoints.map((pt) => `${pt.hour}: ${pt.moisturePct}%`).join('  |  ')
      : simTrend.length > 0
        ? `[SIMULATED] ${simTrend.slice(-5).map((pt) => `${pt.date}: ${pt.avgMoisturePct}%`).join(' | ')}`
        : 'Unavailable (no verified LIVE_INGEST moisture readings in period).';
  addPdfText(p2, 36, trendY + 2, 7.5, trendLine.slice(0, 115), false, '0.3 0.35 0.3');

  // Note on row-level logs
  addPdfText(
    p2,
    36,
    trendY - 24,
    7,
    'Note: Per-reading telemetry and individual ingestion audit rows are available in the on-screen Live Ingestion Audit Log.',
    false,
    '0.45 0.48 0.45'
  );

  // Page 2 Footer
  p2.push('q', '0.85 0.84 0.82 RG', '0.5 w', '36 45 523.28 0.5 re f', 'Q');
  addPdfText(
    p2,
    36,
    34,
    6.5,
    'Sasyam AI Agronomic Platform. Grounded in Capacitance Telemetry & Meteorological Models.',
    false,
    '0.5 0.5 0.5'
  );
  addPdfText(p2, 515, 34, 6.5, `Page 2 of ${totalPageCount}`, false, '0.5 0.5 0.5');

  const p1Content = p1.join('\n');
  const p2Content = p2.join('\n');
  const p1Length = Buffer.byteLength(p1Content, 'ascii');
  const p2Length = Buffer.byteLength(p2Content, 'ascii');

  const objects = [
    `<< /Type /Catalog /Pages 2 0 R >>`,
    `<< /Type /Pages /Kids [3 0 R 7 0 R] /Count 2 >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
    `<< /Length ${p1Length} >>\nstream\n${p1Content}\nendstream`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>`,
    `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>`,
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Contents 8 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
    `<< /Length ${p2Length} >>\nstream\n${p2Content}\nendstream`,
  ];

  let pdfData = `%PDF-1.4\n%âãÏÓ\n`;
  const offsets: number[] = [0];

  objects.forEach((obj, idx) => {
    offsets.push(Buffer.byteLength(pdfData, 'ascii'));
    pdfData += `${idx + 1} 0 obj\n${obj}\nendobj\n`;
  });

  const xrefStart = Buffer.byteLength(pdfData, 'ascii');
  pdfData += `xref\n0 ${objects.length + 1}\n`;
  pdfData += `0000000000 65535 f \n`;

  for (let i = 1; i <= objects.length; i++) {
    const offsetStr = String(offsets[i]).padStart(10, '0');
    pdfData += `${offsetStr} 00000 n \n`;
  }

  pdfData += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n`;
  pdfData += `startxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(pdfData, 'ascii');
}