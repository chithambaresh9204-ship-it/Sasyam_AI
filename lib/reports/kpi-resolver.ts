import type { ReportData } from './pdf-generator';

export interface ResolvedKpiMetric {
  value: number | null;
  provenanceLabel: string;
  isSimulated: boolean;
  isEstimate: boolean;
}

export interface ResolvedReportKpis {
  rainSkipAvoided: ResolvedKpiMetric;
  waterDelivered: ResolvedKpiMetric;
  executionVariance: ResolvedKpiMetric;
  awcRetention: ResolvedKpiMetric;
  usingSimulatedIntel: boolean;
  summaryText: string;
}

/**
 * Single source of truth for resolving report KPI values, provenance labels,
 * and AI summary text across both the in-app preview and PDF export.
 */
export function resolveReportKpis(
  data: Partial<ReportData> | null | undefined
): ResolvedReportKpis {
  const sup = data?.presentationSupplement;
  const estimatedRetention = data?.telemetrySummary?.estimatedRetentionIndexPct ?? null;

  const rawRainSkip =
    data?.estimatedRainSkipAvoidedLiters !== undefined
      ? data.estimatedRainSkipAvoidedLiters
      : data?.totalWaterSavedLiters ?? null;
  const rainSkipVal = rawRainSkip ?? sup?.estimatedRainSkipAvoidedLiters ?? null;
  const rainSkipIsSim = rawRainSkip === null && sup?.estimatedRainSkipAvoidedLiters != null;

  const rawDelivered = data?.actualDeliveredLiters ?? null;
  const deliveredVal = rawDelivered ?? sup?.actualDeliveredLiters ?? null;
  const deliveredIsSim = rawDelivered === null && sup?.actualDeliveredLiters != null;

  const rawVariance = data?.plannedVsActualVarianceLiters ?? null;
  const varianceVal = rawVariance ?? sup?.plannedVsActualVarianceLiters ?? null;
  const varianceIsSim = rawVariance === null && sup?.plannedVsActualVarianceLiters != null;

  const rawRetention = data?.retentionIndexPct ?? null;
  const retentionVal = rawRetention ?? estimatedRetention ?? sup?.retentionIndexPct ?? null;
  const retentionIsSim =
    rawRetention === null && estimatedRetention === null && sup?.retentionIndexPct != null;

  const usingSimulatedIntel =
    Boolean(sup) &&
    (data?.telemetrySummary?.liveReadingsCount ?? 0) === 0 &&
    (data?.schedulesSummary?.totalCount ?? 0) === 0;

  return {
    rainSkipAvoided: {
      value: rainSkipVal,
      provenanceLabel:
        rawRainSkip !== null
          ? data?.metricProvenance?.estimatedRainSkipAvoidedLiters?.dataType || 'ESTIMATED'
          : sup
            ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
            : data?.metricProvenance?.estimatedRainSkipAvoidedLiters?.dataType || 'UNAVAILABLE',
      isSimulated: rainSkipIsSim,
      isEstimate: rawRainSkip === null && rainSkipVal !== null,
    },
    waterDelivered: {
      value: deliveredVal,
      provenanceLabel:
        rawDelivered !== null
          ? data?.metricProvenance?.actualDeliveredLiters?.dataType || 'MEASURED'
          : sup
            ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
            : data?.metricProvenance?.actualDeliveredLiters?.dataType || 'UNAVAILABLE',
      isSimulated: deliveredIsSim,
      isEstimate: rawDelivered === null && deliveredVal !== null,
    },
    executionVariance: {
      value: varianceVal,
      provenanceLabel:
        rawVariance !== null
          ? data?.metricProvenance?.plannedVsActualVarianceLiters?.dataType || 'CALCULATED'
          : sup
            ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
            : data?.metricProvenance?.plannedVsActualVarianceLiters?.dataType || 'UNAVAILABLE',
      isSimulated: varianceIsSim,
      isEstimate: rawVariance === null && varianceVal !== null,
    },
    awcRetention: {
      value: retentionVal,
      provenanceLabel:
        rawRetention !== null
          ? data?.metricProvenance?.retentionIndexPct?.dataType || 'CALCULATED'
          : estimatedRetention !== null
            ? 'ESTIMATED · SIMULATED / UNVERIFIED'
            : sup
              ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
              : 'UNAVAILABLE',
      isSimulated: retentionIsSim,
      isEstimate: rawRetention === null && retentionVal !== null,
    },
    usingSimulatedIntel,
    summaryText:
      usingSimulatedIntel && sup?.plainLanguageSummary
        ? sup.plainLanguageSummary
        : data?.plainLanguageSummary || '',
  };
}
