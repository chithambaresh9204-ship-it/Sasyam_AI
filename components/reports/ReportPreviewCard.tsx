'use client';

import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { resolveReportKpis } from '@/lib/reports/kpi-resolver';

interface ReportPreviewCardProps {
  fieldId: string;
  fieldName: string;
  farmerName: string;
  cropType: string;
  cropStage: string;
  soilType: string;
  areaAcres: number;
}

export default function ReportPreviewCard({
  fieldId,
  fieldName,
  farmerName,
  cropType,
  cropStage,
  soilType,
  areaAcres,
}: ReportPreviewCardProps) {
  const [dateRange, setDateRange] = useState<string>('season');
  const [reportData, setReportData] = useState<any>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [downloadingFormat, setDownloadingFormat] = useState<'pdf' | 'word' | 'csv' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Fetch verified report data for preview
  useEffect(() => {
    let isMounted = true;
    const fetchReport = async () => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(`/api/reports/export?fieldId=${encodeURIComponent(fieldId)}&dateRange=${encodeURIComponent(dateRange)}&format=json`);
        const json = await res.json();
        if (!res.ok || !json.success || !json.data) {
          if (isMounted) {
            setReportData(null);
            setLoadError(json.error || `Unable to load report (${res.status})`);
          }
          return;
        }
        if (isMounted) {
          setReportData(json.data);
        }
      } catch (e: any) {
        if (isMounted) {
          setReportData(null);
          setLoadError(e?.message || 'Could not fetch report data.');
        }
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    fetchReport();
    return () => {
      isMounted = false;
    };
  }, [fieldId, dateRange]);

  const handleDownload = async (format: 'pdf' | 'word' | 'csv') => {
    setDownloadingFormat(format);
    try {
      const url = `/api/reports/export?fieldId=${encodeURIComponent(fieldId)}&dateRange=${encodeURIComponent(dateRange)}&format=${format}`;
      const ext = format === 'word' ? 'doc' : format;
      const link = document.createElement('a');
      link.href = url;
      link.download = `Sasyam_Report_${(fieldName || 'field').replace(/[^a-zA-Z0-9_-]/g, '_')}_${dateRange}.${ext}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      console.error('Download failed:', err);
    } finally {
      setTimeout(() => setDownloadingFormat(null), 1000);
    }
  };

  const data = reportData;
  const sup = data?.presentationSupplement;
  const resolvedKpis = resolveReportKpis(data);
  const estimatedRetention = data?.telemetrySummary?.estimatedRetentionIndexPct ?? null;
  const displayedRetention = resolvedKpis.awcRetention.value;
  const displayedRainSkip = resolvedKpis.rainSkipAvoided.value;
  const displayedDelivered = resolvedKpis.waterDelivered.value;
  const displayedVariance = resolvedKpis.executionVariance.value;
  const hasVerifiedWeekly = Array.isArray(data?.weeklyComparison) && data.weeklyComparison.length > 0;
  const displayedWeekly = hasVerifiedWeekly
    ? data.weeklyComparison
    : sup?.weeklyComparison || [];
  const hasVerifiedTrend = Array.isArray(data?.moistureTrend) && data.moistureTrend.length > 0;
  const usingSimulatedIntel = resolvedKpis.usingSimulatedIntel;

  return (
    <div className="space-y-4">
      {/* Action Toolbar with Period Filter and Download Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-panel border border-line bg-surface shadow-xs">
        <div className="flex items-center gap-3">
          <span className="text-xs uppercase font-mono tracking-wider text-muted">
            Report Period:
          </span>
          <select
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value)}
            className="h-8 rounded-pill border border-line bg-bg px-3 text-xs font-medium text-ink focus:outline-none focus:border-sage cursor-pointer"
          >
            <option value="season">Full Season (90 Days)</option>
            <option value="month">Last 30 Days</option>
            <option value="week">Last 7 Days</option>
          </select>
        </div>

        {/* Download Pill Buttons */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={downloadingFormat === 'pdf'}
            onClick={() => handleDownload('pdf')}
            className="px-4 py-1.5 rounded-pill text-xs font-semibold bg-ink text-on-dark hover:opacity-90 transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50"
            title="Export official PDF document"
          >
            <span>{downloadingFormat === 'pdf' ? '...' : '📄'}</span>
            <span>Export PDF</span>
          </button>

          <button
            type="button"
            disabled={downloadingFormat === 'word' || !data}
            onClick={() => handleDownload('word')}
            className="px-4 py-1.5 rounded-pill text-xs font-semibold bg-bg hover:bg-surface border border-line hover:border-sage text-ink transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50"
            title="Export editable Word (.doc) document"
          >
            <span>{downloadingFormat === 'word' ? '...' : '📝'}</span>
            <span>Export Word</span>
          </button>

          <button
            type="button"
            disabled={downloadingFormat === 'csv' || !data}
            onClick={() => handleDownload('csv')}
            className="px-4 py-1.5 rounded-pill text-xs font-semibold bg-bg hover:bg-surface border border-line hover:border-sage text-ink transition-all flex items-center gap-1.5 shadow-xs disabled:opacity-50"
            title="Export RFC 4180 CSV spreadsheet"
          >
            <span>{downloadingFormat === 'csv' ? '...' : '📊'}</span>
            <span>Export CSV</span>
          </button>

          <button
            type="button"
            onClick={() => window.print()}
            className="w-8 h-8 rounded-pill border border-line hover:border-sage bg-bg text-muted hover:text-ink flex items-center justify-center transition-colors text-xs"
            title="Print Document"
          >
            🖨️
          </button>
        </div>
      </div>

      {/* Live Authenticated Preview of Document */}
      {isLoading && (
        <div className="border border-line rounded-panel bg-white p-6 text-xs text-muted">
          Loading verified report data…
        </div>
      )}

      {!isLoading && loadError && (
        <div className="border border-amber-300 rounded-panel bg-amber-50 p-5 text-xs text-amber-900">
          {loadError}
        </div>
      )}

      {!isLoading && !loadError && data && (
      <div className="border border-line rounded-panel bg-white p-6 sm:p-8 space-y-6 shadow-sm font-sans text-ink">
        {/* Document Header Bar */}
        <div className="p-4 rounded-[8px] bg-ink text-on-dark flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-lg font-bold tracking-tight">
              SASYAM AI &mdash; PRECISION AGRONOMIC REPORT
            </h3>
            <p className="text-[10px] font-mono uppercase text-sage tracking-wider mt-0.5">
              Automated Diurnal Irrigation &bull; Root-Zone Hydrology Telemetry Audit
            </p>
          </div>
          <span className="text-[10px] font-mono px-2 py-0.5 rounded-pill bg-white/10 text-white border border-white/20">
            OFFICIAL TELEMETRY LEDGER
          </span>
        </div>

        {/* Metadata Details Grid */}
        <div className="p-4 rounded-panel border border-stone-200 bg-stone-50/60 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
          <div>
            <span className="text-[10px] uppercase font-mono text-muted block">Field Target</span>
            <span className="font-bold text-ink">{data.fieldName}</span>
            <span className="text-muted block text-[11px]">{data.cropType} ({data.cropStage}) &bull; {data.areaAcres} Acres</span>
          </div>
          <div>
            <span className="text-[10px] uppercase font-mono text-muted block">Farmer / Operator</span>
            <span className="font-bold text-ink">{data.farmerName}</span>
            <span className="text-muted block text-[11px]">Hydraulic Profile: {data.soilType}</span>
          </div>
          <div>
            <span className="text-[10px] uppercase font-mono text-muted block">Audit Scope</span>
            <span className="font-bold text-ink">{data.dateRangeLabel}</span>
            <span className="text-muted block text-[11px]">Generated: {data.generationDate}</span>
          </div>
        </div>

        <div className="p-4 rounded-panel border border-stone-200 bg-white space-y-3">
          <div>
            <h4 className="font-display font-semibold text-ink">Field &amp; Sensor Profile</h4>
            <p className="text-[10px] text-muted">Configured values for this field; these are not period measurements.</p>
          </div>
          <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
            <div><span className="block text-[10px] uppercase text-muted">Sensor</span>{data.fieldProfile?.sensorId || 'Not configured'}</div>
            <div><span className="block text-[10px] uppercase text-muted">Coordinates</span>
              {data.fieldProfile?.latitude != null && data.fieldProfile?.longitude != null
                ? `${data.fieldProfile.latitude}, ${data.fieldProfile.longitude}`
                : 'Not configured'}
            </div>
            <div><span className="block text-[10px] uppercase text-muted">Field Capacity</span>
              {data.fieldProfile?.fieldCapacityPct != null ? `${data.fieldProfile.fieldCapacityPct}%` : 'Not configured'}
            </div>
            <div><span className="block text-[10px] uppercase text-muted">Wilting Point</span>
              {data.fieldProfile?.wiltingPointPct != null ? `${data.fieldProfile.wiltingPointPct}%` : 'Not configured'}
            </div>
            <div><span className="block text-[10px] uppercase text-muted">Flow Rate</span>
              {data.fieldProfile?.flowRateLitersPerMin != null
                ? `${data.fieldProfile.flowRateLitersPerMin} L/min${data.fieldProfile.flowRateOrigin ? ` (${data.fieldProfile.flowRateOrigin})` : ''}`
                : 'Not configured'}
            </div>
            <div><span className="block text-[10px] uppercase text-muted">Irrigation Method</span>
              {data.fieldProfile?.irrigationMethod || 'Not configured'}
              {data.fieldProfile?.irrigationMethodConfirmed ? ' · Confirmed' : ' · Unconfirmed'}
            </div>
            <div><span className="block text-[10px] uppercase text-muted">Method Recommendation</span>
              {data.fieldProfile?.irrigationMethodRecommendation || 'Not configured'}
            </div>
            <div><span className="block text-[10px] uppercase text-muted">Method Source</span>
              {data.fieldProfile?.irrigationMethodSource || 'Not configured'}
            </div>
          </div>
        </div>

        {/* 4 KPI Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
          <div className="p-3.5 rounded-panel border border-stone-200 bg-white border-t-2 border-t-sage space-y-1">
            <span className="text-[10px] uppercase font-mono text-muted block font-semibold">
              Rain-Skip Avoided (Est.)
            </span>
            <span className="font-display text-xl font-bold text-ink block">
              {displayedRainSkip !== null && displayedRainSkip !== undefined
                ? `${Number(displayedRainSkip).toLocaleString()} L`
                : 'Unavailable'}
            </span>
            <span className={`text-[10px] font-medium block ${data.estimatedRainSkipAvoidedLiters !== null ? 'text-sage' : 'text-amber-800'}`}>
              {data.estimatedRainSkipAvoidedLiters !== null
                ? data.metricProvenance?.estimatedRainSkipAvoidedLiters?.dataType || 'ESTIMATED'
                : sup
                  ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
                  : 'No rain-skipped schedules in this period'}
            </span>
          </div>

          <div className="p-3.5 rounded-panel border border-stone-200 bg-white border-t-2 border-t-sage space-y-1">
            <span className="text-[10px] uppercase font-mono text-muted block font-semibold">
              Water Delivered
            </span>
            <span className="font-display text-xl font-bold text-ink block">
              {displayedDelivered !== null && displayedDelivered !== undefined
                ? `${Number(displayedDelivered).toLocaleString()} L`
                : 'Unavailable'}
            </span>
            <span className={`text-[10px] font-medium block ${data.actualDeliveredLiters !== null ? 'text-sage' : 'text-amber-800'}`}>
              {data.actualDeliveredLiters !== null
                ? data.metricProvenance?.actualDeliveredLiters?.dataType || 'MEASURED'
                : sup
                  ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
                  : 'No measured irrigation runs in this period'}
            </span>
          </div>

          <div className="p-3.5 rounded-panel border border-stone-200 bg-white border-t-2 border-t-ink space-y-1">
            <span className="text-[10px] uppercase font-mono text-muted block font-semibold">
              Execution Variance
            </span>
            <span className="font-display text-xl font-bold text-ink block">
              {displayedVariance !== null && displayedVariance !== undefined
                ? `${Number(displayedVariance) > 0 ? '+' : ''}${Number(displayedVariance).toLocaleString()} L`
                : 'Unavailable'}
            </span>
            <span className={`text-[10px] block ${data.plannedVsActualVarianceLiters !== null ? 'text-muted' : 'text-amber-800 font-medium'}`}>
              {data.plannedVsActualVarianceLiters !== null
                ? data.metricProvenance?.plannedVsActualVarianceLiters?.dataType || 'CALCULATED'
                : sup
                  ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
                  : 'No planned/actual execution records'}
            </span>
          </div>

          <div className="p-3.5 rounded-panel border border-stone-200 bg-white border-t-2 border-t-ink space-y-1">
            <span className="text-[10px] uppercase font-mono text-muted block font-semibold">
              {data.retentionIndexPct === null && displayedRetention !== null
                ? 'AWC Retention Index (Estimate)'
                : 'AWC Retention Index'}
            </span>
            <span className="font-display text-xl font-bold text-ink block">
              {displayedRetention !== null && displayedRetention !== undefined
                ? `${displayedRetention}%`
                : 'Unavailable'}
            </span>
            <span className={`text-[10px] block ${data.retentionIndexPct !== null ? 'text-muted' : 'text-amber-800 font-medium'}`}>
              {data.retentionIndexPct !== null
                ? data.metricProvenance?.retentionIndexPct?.dataType || 'CALCULATED'
                : estimatedRetention !== null
                  ? 'ESTIMATED · SIMULATED / UNVERIFIED'
                  : sup
                    ? 'SIMULATED · ILLUSTRATIVE ESTIMATE'
                    : 'UNAVAILABLE'}
            </span>
          </div>
        </div>

        {/* AI Agronomic Intelligence Summary Box */}
        <div className="p-4 rounded-panel border border-sage/40 bg-sage/5 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-xs">🤖</span>
              <h4 className="font-semibold text-xs text-ink uppercase tracking-wide">
                AI Agronomic Intelligence &amp; Seasonal Summary
              </h4>
            </div>
            {usingSimulatedIntel && (
              <span className="px-2 py-0.5 rounded-pill text-[9px] font-mono font-semibold bg-amber-100 text-amber-900 border border-amber-300">
                SIMULATED / ESTIMATED
              </span>
            )}
          </div>
          <p className="text-xs text-stone-700 leading-relaxed font-sans">
            {usingSimulatedIntel ? sup.plainLanguageSummary : data.plainLanguageSummary}
          </p>
        </div>

        {/* Ingestion Audit Status Breakdown (Accepted / Flagged / Rejected) */}
        <div className="p-4 rounded-panel border border-stone-200 bg-stone-50/60 space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[10px] uppercase font-mono text-muted tracking-wider block">
                Ingestion Audit Trustworthiness Breakdown
              </span>
              <h4 className="font-display text-xs font-bold text-ink">
                Telemetry Verification &amp; Sensor Integrity Ledger
              </h4>
            </div>
            <span className="text-[10px] font-mono px-2 py-0.5 rounded-pill bg-white text-ink border border-line">
              Taxonomy: 3-Way Audit
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {/* Accepted: Plain text / light card */}
            <div className="p-3 rounded-[8px] bg-white border border-stone-200">
              <span className="text-[10px] uppercase font-mono text-muted block">
                Accepted Packets
              </span>
              <div className="font-display text-lg font-bold text-ink mt-0.5">
                {(data.auditBreakdown?.acceptedCount ?? 0).toLocaleString()}
              </div>
              <p className="text-[10px] text-muted mt-1 leading-snug">
                Normal bounds; passed CRC &amp; range check; written to primary telemetry store.
              </p>
            </div>

            {/* Flagged: Sage outline pill */}
            <div className="p-3 rounded-[8px] bg-white border border-sage/40">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-mono text-muted block">
                  Flagged Packets
                </span>
                <span className="px-1.5 py-0.2 rounded-pill text-[9px] font-mono font-medium border border-sage text-sage">
                  Investigate
                </span>
              </div>
              <div className="font-display text-lg font-bold text-sage mt-0.5">
                {(data.auditBreakdown?.flaggedCount ?? 0).toLocaleString()}
              </div>
              <p className="text-[10px] text-stone-600 mt-1 leading-snug">
                Transient spikes / delta anomalies &gt;5%/hr; smoothed via Kalman filter.
              </p>
            </div>

            {/* Rejected: Ink filled pill */}
            <div className="p-3 rounded-[8px] bg-white border border-stone-300">
              <div className="flex items-center justify-between">
                <span className="text-[10px] uppercase font-mono text-muted block">
                  Rejected Packets
                </span>
                <span className="px-1.5 py-0.2 rounded-pill text-[9px] font-mono font-semibold bg-ink text-on-dark">
                  Rejected
                </span>
              </div>
              <div className="font-display text-lg font-bold text-ink mt-0.5">
                {(data.auditBreakdown?.rejectedCount ?? 0).toLocaleString()}
              </div>
              <p className="text-[10px] text-stone-600 mt-1 leading-snug">
                Out-of-bounds (&gt;100% or &lt;0%), parity errors, or unauthorized node ID.
              </p>
            </div>
          </div>
        </div>

        {/* Weekly Water Conservation Bar Chart (Static Vector / CSS) */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <h4 className="font-display font-semibold text-ink">
                Weekly Water Dispatch Audit (Planned vs. Actual &amp; Est. Rain-Skip)
              </h4>
              {!hasVerifiedWeekly && displayedWeekly.length > 0 && (
                <span className="px-2 py-0.5 rounded-pill text-[9px] font-mono font-semibold bg-amber-100 text-amber-900 border border-amber-300">
                  SIMULATED PRESENTATION DATA
                </span>
              )}
            </div>
            <div className="flex items-center gap-3 text-[10px] font-mono text-muted">
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-ink inline-block" /> Planned Volume
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2.5 h-2.5 rounded-xs bg-sage inline-block" /> Actual Dispatched
              </span>
            </div>
          </div>

          {displayedWeekly.length === 0 ? (
            <div className="p-6 border border-stone-200 rounded-panel bg-stone-50/50 text-center text-xs text-muted">
              No schedule or execution volume records in the selected reporting period.
            </div>
          ) : (
          <div className="p-4 border border-stone-200 rounded-panel bg-stone-50/50">
            <div className="h-36 flex items-end gap-6 sm:gap-10 px-4 pb-2 border-b border-stone-200">
              {(() => {
                const maxVol = Math.max(
                  1,
                  ...displayedWeekly.flatMap((row: any) => [
                    row.plannedLiters ?? 0,
                    row.actualLiters ?? 0,
                  ])
                );
                return displayedWeekly.map((w: any, idx: number) => {
                  const plannedH = w.plannedLiters !== null ? Math.round((w.plannedLiters / maxVol) * 100) : null;
                  const actualH = w.actualLiters !== null ? Math.round((w.actualLiters / maxVol) * 100) : null;

                  return (
                    <div key={idx} className="flex-1 flex flex-col items-center justify-end h-full">
                      <div className="w-full flex items-end justify-center gap-1.5 h-full">
                        {plannedH !== null ? (
                          <div
                            style={{ height: `${plannedH}%` }}
                            className="w-4 sm:w-6 bg-ink rounded-t-[4px]"
                            title={`Planned: ${w.plannedLiters.toLocaleString()} L`}
                          />
                        ) : (
                          <span
                            className="w-4 sm:w-6 text-[9px] font-mono text-muted text-center pb-1"
                            title="Planned: Unavailable"
                          >
                            N/A
                          </span>
                        )}
                        {actualH !== null ? (
                          <div
                            style={{ height: `${actualH}%` }}
                            className="w-4 sm:w-6 bg-sage rounded-t-[4px]"
                            title={`Actual: ${w.actualLiters.toLocaleString()} L`}
                          />
                        ) : (
                          <span
                            className="w-4 sm:w-6 text-[9px] font-mono text-muted text-center pb-1"
                            title="Actual: Unavailable"
                          >
                            N/A
                          </span>
                        )}
                      </div>
                    </div>
                  );
                });
              })()}
            </div>
            <div className="flex items-center gap-6 sm:gap-10 px-4 pt-2 text-[10px] font-mono text-muted text-center">
              {displayedWeekly.map((w: any, idx: number) => (
                <div key={idx} className="flex-1 truncate">
                  {w.week}
                </div>
              ))}
            </div>
          </div>
          )}
        </div>

        {/* Detailed Audit Table */}
        <div className="border border-stone-200 rounded-panel overflow-x-auto text-xs">
          <table className="w-full text-left">
            <thead className="bg-stone-100/70 border-b border-stone-200 text-stone-600 font-mono text-[10px] uppercase">
              <tr>
                <th className="p-2.5">Cycle Period</th>
                <th className="p-2.5">Planned (L)</th>
                <th className="p-2.5">Applied (L)</th>
                <th className="p-2.5">Rain-Skip Est. (L)</th>
                <th className="p-2.5">Audit Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-stone-200 font-sans">
              {displayedWeekly.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-4 text-center text-muted">
                    No irrigation cycles recorded in this reporting period.
                  </td>
                </tr>
              ) : (
                displayedWeekly.map((row: any, idx: number) => {
                  const rowAvoided = row.avoidedLiters !== undefined ? row.avoidedLiters : (row.savedLiters ?? null);
                  return (
                  <tr key={idx} className="hover:bg-stone-50/50">
                    <td className="p-2.5 font-medium">{row.week}</td>
                    <td className="p-2.5 font-mono text-muted">
                      {row.plannedLiters !== null ? `${row.plannedLiters.toLocaleString()} L` : 'Unavailable'}
                    </td>
                    <td className="p-2.5 font-mono font-medium">
                      {row.actualLiters !== null ? `${row.actualLiters.toLocaleString()} L` : 'Unavailable'}
                    </td>
                    <td className="p-2.5 font-mono text-sage font-bold">
                      {rowAvoided !== null ? `${rowAvoided.toLocaleString()} L` : 'Unavailable'}
                    </td>
                    <td className="p-2.5">
                      <span className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-sage/15 text-sage border border-sage/30">
                        {row.statusNote || ((rowAvoided ?? 0) > 0 ? 'Rain-Skip Est.' : 'Recorded Period')}
                      </span>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Soil Moisture, Temperature, Rainfall & Irrigation Trend */}
        <div className="p-4 rounded-panel border border-stone-200 bg-stone-50/50 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-display font-semibold text-ink">
              {hasVerifiedTrend
                ? 'Verified LIVE_INGEST Soil Moisture Trend'
                : 'Soil Moisture, Temperature & Rainfall Trend (Simulated Baseline)'}
            </h4>
            <span className="text-[10px] font-mono text-muted">
              {hasVerifiedTrend
                ? `${data.moistureTrend.length} verified bucket(s)`
                : sup?.moistureTrend?.length
                  ? `SIMULATED · ${sup.moistureTrend.length} window(s)`
                  : 'UNAVAILABLE'}
            </span>
          </div>
          {hasVerifiedTrend ? (
            <div className="flex flex-wrap gap-2">
              {data.moistureTrend.slice(-12).map((pt: { hour: string; moisturePct: number }, idx: number) => (
                <div
                  key={idx}
                  className="px-2.5 py-1 rounded-[6px] bg-white border border-stone-200 font-mono text-[11px]"
                >
                  <span className="text-muted">{pt.hour}: </span>
                  <span className="font-semibold text-ink">{pt.moisturePct}%</span>
                </div>
              ))}
            </div>
          ) : sup?.moistureTrend?.length ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                  <span className="text-[10px] font-mono uppercase text-muted block">Avg Moisture (Sim)</span>
                  <span className="font-display text-base font-semibold text-ink">{sup.telemetrySummary.avgMoisturePct}%</span>
                </div>
                <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                  <span className="text-[10px] font-mono uppercase text-muted block">Avg Soil Temp (Sim)</span>
                  <span className="font-display text-base font-semibold text-ink">{sup.telemetrySummary.avgTempC} °C</span>
                </div>
                <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                  <span className="text-[10px] font-mono uppercase text-muted block">Rainfall (Sim)</span>
                  <span className="font-display text-base font-semibold text-ink">{sup.irrigationSummary.totalRainfallMm} mm</span>
                </div>
                <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                  <span className="text-[10px] font-mono uppercase text-muted block">Alerts Summary (Sim)</span>
                  <span className="font-display text-base font-semibold text-ink">{sup.alertsSummary.totalCount} ({sup.alertsSummary.criticalCount} crit)</span>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {sup.moistureTrend.map((pt: any, idx: number) => (
                  <div
                    key={idx}
                    className="px-2.5 py-1.5 rounded-[6px] bg-white border border-amber-200 font-mono text-[11px]"
                  >
                    <span className="text-muted">{pt.date}: </span>
                    <span className="font-semibold text-ink">{pt.avgMoisturePct}%</span>
                    <span className="text-muted"> · {pt.avgTempC}°C</span>
                    {pt.rainfallMm > 0 ? <span className="text-sage"> · 🌧️ {pt.rainfallMm}mm</span> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-muted text-xs">
              Unavailable (no valid LIVE_INGEST moisture readings in the selected period).
            </p>
          )}
        </div>

        <div className="p-4 rounded-panel border border-amber-300 bg-amber-50/50 space-y-3 text-xs">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h4 className="font-display font-semibold text-ink">
                Simulated / Unverified Telemetry Details
              </h4>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">
                These observations are shown for transparency and are excluded from verified metrics and irrigation recommendations.
              </p>
            </div>
            <span className="rounded-pill border border-amber-300 bg-white px-2.5 py-1 text-[10px] font-mono font-semibold text-amber-900">
              {data.telemetrySummary?.excludedSimulatedOrUnverifiedCount ?? 0} excluded reading(s)
            </span>
          </div>

          {(data.telemetrySummary?.estimatedAvgMoisturePct !== null &&
            data.telemetrySummary?.estimatedAvgMoisturePct !== undefined) ||
          (data.telemetrySummary?.estimatedAvgTempC !== null &&
            data.telemetrySummary?.estimatedAvgTempC !== undefined) ||
          (estimatedRetention !== null && estimatedRetention !== undefined) ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <div className="rounded-lg border border-amber-200 bg-white p-3">
                <p className="text-[10px] font-mono uppercase text-muted">Estimated Avg. Moisture</p>
                <p className="mt-1 font-display text-lg font-semibold text-ink">
                  {data.telemetrySummary?.estimatedAvgMoisturePct ?? 'Unavailable'}
                  {data.telemetrySummary?.estimatedAvgMoisturePct != null ? '%' : ''}
                </p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-white p-3">
                <p className="text-[10px] font-mono uppercase text-muted">Estimated Avg. Soil Temp</p>
                <p className="mt-1 font-display text-lg font-semibold text-ink">
                  {data.telemetrySummary?.estimatedAvgTempC ?? 'Unavailable'}
                  {data.telemetrySummary?.estimatedAvgTempC != null ? ' °C' : ''}
                </p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-white p-3">
                <p className="text-[10px] font-mono uppercase text-muted">Estimated AWC Retention</p>
                <p className="mt-1 font-display text-lg font-semibold text-ink">
                  {estimatedRetention ?? 'Unavailable'}
                  {estimatedRetention !== null && estimatedRetention !== undefined ? '%' : ''}
                </p>
              </div>
              <p className="text-[10px] text-amber-900 sm:col-span-3">
                Estimates use {data.telemetrySummary?.estimatedReadingsCount ?? 0} non-flagged simulated/unverified reading(s) and field moisture thresholds; they are not verified measurements.
              </p>
            </div>
          ) : null}

          {!data.excludedTelemetryDetails?.length ? (
            <p className="rounded-lg border border-amber-200 bg-white p-3 text-muted">
              No simulated, unverified, or flagged telemetry readings were recorded in this period.
            </p>
          ) : (
            <>
              {data.excludedTelemetryDetailsTruncated && (
                <p className="text-[11px] text-amber-900">
                  Showing the most recent {data.excludedTelemetryDetails.length} readings.
                </p>
              )}
              <div className="overflow-x-auto rounded-lg border border-amber-200 bg-white">
                <table className="w-full min-w-[760px] text-left">
                  <thead className="border-b border-amber-200 bg-amber-50 text-[10px] font-mono uppercase text-muted">
                    <tr>
                      <th className="p-2.5">Timestamp</th>
                      <th className="p-2.5">Sensor / Source</th>
                      <th className="p-2.5">Reason</th>
                      <th className="p-2.5">Moisture</th>
                      <th className="p-2.5">Soil Temp</th>
                      <th className="p-2.5">Battery</th>
                      <th className="p-2.5">Pump</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-stone-100">
                    {data.excludedTelemetryDetails.map((reading: any, index: number) => (
                      <tr key={`${reading.sensorId}-${reading.timestamp}-${index}`}>
                        <td className="whitespace-nowrap p-2.5 font-mono text-[10px] text-muted">
                          {reading.timestamp || 'Unknown'}
                        </td>
                        <td className="p-2.5">
                          <span className="block font-medium text-ink">{reading.sensorId}</span>
                          <span className="text-[10px] text-muted">
                            {reading.dataSource || reading.dataOrigin}
                            {reading.validationStatus ? ` · ${reading.validationStatus}` : ''}
                          </span>
                        </td>
                        <td className="p-2.5 text-amber-900">{reading.exclusionReason}</td>
                        <td className="p-2.5 font-mono">
                          {reading.soilMoisturePct !== null ? `${reading.soilMoisturePct}%` : '—'}
                        </td>
                        <td className="p-2.5 font-mono">
                          {reading.soilTempC !== null ? `${reading.soilTempC} °C` : '—'}
                        </td>
                        <td className="p-2.5 font-mono">
                          {reading.batteryPct !== null ? `${reading.batteryPct}%` : '—'}
                        </td>
                        <td className="p-2.5">{reading.pumpState || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>

        <div className="space-y-4">
          <div>
            <h4 className="font-display font-semibold text-ink">Detailed Field Records</h4>
            <p className="text-[10px] text-muted">
              Record-level details for the selected field and period. Demo or unverified records remain separated from verified metrics.
              Up to 100 recent records are shown per section.
            </p>
          </div>
          {(data.recordDetails || []).map((section: any) => (
            <section key={section.title} className="overflow-hidden rounded-panel border border-stone-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2">
                <h5 className="text-xs font-semibold text-ink">{section.title}</h5>
                <span className="text-[10px] font-mono text-muted">
                  {section.records.length} shown / {section.totalCount} total
                </span>
              </div>
              {section.truncated && (
                <p className="px-3 py-2 text-[10px] text-amber-900">Showing the most recent 100 records in this section.</p>
              )}
              {section.records.length === 0 ? (
                <p className="p-3 text-xs text-muted">No records were recorded in this section during the selected period.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[850px] text-left">
                    <thead className="border-b border-stone-200 text-[10px] font-mono uppercase text-muted">
                      <tr>
                        <th className="p-2">Timestamp</th>
                        <th className="p-2">Record ID</th>
                        <th className="p-2">Status</th>
                        <th className="p-2">Source / Severity</th>
                        <th className="p-2">Details</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-100">
                      {section.records.map((record: any, index: number) => (
                        <tr key={`${section.title}-${record.recordId}-${index}`}>
                          <td className="whitespace-nowrap p-2 font-mono text-[10px] text-muted">{record.timestamp || 'Not recorded'}</td>
                          <td className="p-2 font-mono text-[10px]">{record.recordId || 'Not recorded'}</td>
                          <td className="p-2 text-xs">{record.status || 'Not recorded'}</td>
                          <td className="p-2 text-xs">{record.source || 'Not recorded'}</td>
                          <td className="min-w-[320px] p-2 text-xs leading-relaxed">{record.details || 'No additional details recorded'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ))}
        </div>
      </div>
      )}
    </div>
  );
}
