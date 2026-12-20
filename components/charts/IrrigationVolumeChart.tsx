'use client';

import React, { useState } from 'react';
import { motion } from 'framer-motion';

export interface IrrigationHistoryRecord {
  id: string;
  field_name?: string;
  water_depth_mm: number;
  water_volume_liters?: number;
  source?: string;
  status: string;
  scheduled_time?: string;
  created_at?: string;
  reason?: string;
}

export interface ExecutionChartInput {
  id: string;
  fieldName?: string | null;
  executionStatus: string;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  createdAt?: string;
  actualVolumeLiters?: number | null;
  actualDurationMinutes?: number | null;
  dataOrigin?: string;
  deviationReason?: string | null;
  farmerNotes?: string | null;
  linkedOutcome?: {
    id: string;
    actualVolumeLiters?: number | null;
    reviewStatus?: string | null;
  } | null;
}

export interface OutcomeChartInput {
  id: string;
  fieldName?: string | null;
  executionId?: string | null;
  actualIrrigationAt: string;
  actualVolumeLiters?: number | null;
  actualDurationMinutes?: number | null;
  dataOrigin?: string;
  reviewStatus?: string;
  farmerFeedback?: string | null;
  notes?: string | null;
}

export interface ChartRunPoint {
  id: string;
  kind: 'EXECUTION' | 'OUTCOME' | 'RAIN_SKIP';
  fieldName?: string | null;
  timestamp: string;
  actualVolumeLiters: number | null;
  savedVolumeLiters: number | null;
  status: string;
  provenance: string;
  note: string;
}

export interface VolumeChartSummary {
  runs: ChartRunPoint[];
  measuredDeliveredRunsCount: number;
  totalVolumeDeliveredLiters: number | null;
  totalWaterSavedLiters: number | null;
  maxBarVolumeLiters: number;
}

export function buildVolumeChartDataset(params: {
  schedules?: IrrigationHistoryRecord[];
  executions?: ExecutionChartInput[];
  outcomes?: OutcomeChartInput[];
}): VolumeChartSummary {
  const schedules = params.schedules || [];
  const executions = params.executions || [];
  const outcomes = params.outcomes || [];

  const points: ChartRunPoint[] = [];
  const coveredExecIds = new Set<string>();

  for (const exec of executions) {
    if (!['COMPLETED', 'PARTIALLY_COMPLETED', 'SKIPPED'].includes(exec.executionStatus)) {
      continue;
    }
    coveredExecIds.add(exec.id);
    const outcomeVol =
      exec.linkedOutcome?.actualVolumeLiters != null &&
      Number.isFinite(Number(exec.linkedOutcome.actualVolumeLiters)) &&
      Number(exec.linkedOutcome.actualVolumeLiters) > 0
        ? Number(exec.linkedOutcome.actualVolumeLiters)
        : null;
    const execVol =
      exec.actualVolumeLiters != null &&
      Number.isFinite(Number(exec.actualVolumeLiters)) &&
      Number(exec.actualVolumeLiters) > 0
        ? Number(exec.actualVolumeLiters)
        : null;
    const measuredVol = exec.executionStatus === 'SKIPPED' ? null : execVol ?? outcomeVol;

    points.push({
      id: exec.id,
      kind: 'EXECUTION',
      fieldName: exec.fieldName ?? null,
      timestamp: exec.actualEndTime || exec.actualStartTime || exec.createdAt || new Date().toISOString(),
      actualVolumeLiters: measuredVol,
      savedVolumeLiters: null,
      status: exec.executionStatus,
      provenance: exec.dataOrigin || 'FARMER_REPORTED',
      note:
        exec.deviationReason ||
        exec.farmerNotes ||
        (measuredVol == null
          ? 'Executed without metered actual volume'
          : 'Measured actual delivery'),
    });
  }

  for (const out of outcomes) {
    if (out.reviewStatus === 'REJECTED') continue;
    if (out.executionId && coveredExecIds.has(out.executionId)) continue;
    const vol =
      out.actualVolumeLiters != null &&
      Number.isFinite(Number(out.actualVolumeLiters)) &&
      Number(out.actualVolumeLiters) > 0
        ? Number(out.actualVolumeLiters)
        : null;
    points.push({
      id: out.id,
      kind: 'OUTCOME',
      fieldName: out.fieldName ?? null,
      timestamp: out.actualIrrigationAt,
      actualVolumeLiters: vol,
      savedVolumeLiters: null,
      status: `OUTCOME_${out.reviewStatus || 'PENDING'}`,
      provenance: out.dataOrigin || 'FARMER_REPORTED',
      note: out.farmerFeedback || out.notes || 'Recorded outcome',
    });
  }

  for (const sched of schedules) {
    if (sched.status === 'SKIPPED_RAIN') {
      const saved =
        sched.water_volume_liters != null &&
        Number.isFinite(Number(sched.water_volume_liters)) &&
        Number(sched.water_volume_liters) > 0
          ? Number(sched.water_volume_liters)
          : null;
      points.push({
        id: sched.id,
        kind: 'RAIN_SKIP',
        fieldName: sched.field_name ?? null,
        timestamp: sched.scheduled_time || sched.created_at || new Date().toISOString(),
        actualVolumeLiters: null,
        savedVolumeLiters: saved,
        status: 'SKIPPED_RAIN',
        provenance: sched.source || 'AI_OPTIMIZER',
        note: sched.reason || 'Skipped due to projected rainfall',
      });
    }
  }

  points.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
  const runs = points.slice(-12);

  const measuredDelivered = runs.filter(
    (r) => r.kind !== 'RAIN_SKIP' && r.actualVolumeLiters != null && r.actualVolumeLiters > 0
  );
  const totalVolumeDeliveredLiters =
    measuredDelivered.length > 0
      ? Math.round(
          measuredDelivered.reduce((acc, r) => acc + Number(r.actualVolumeLiters || 0), 0)
        )
      : null;

  const rainSavedRuns = runs.filter(
    (r) => r.kind === 'RAIN_SKIP' && r.savedVolumeLiters != null && r.savedVolumeLiters > 0
  );
  const totalWaterSavedLiters =
    rainSavedRuns.length > 0
      ? Math.round(rainSavedRuns.reduce((acc, r) => acc + Number(r.savedVolumeLiters || 0), 0))
      : null;

  const maxBarVolumeLiters = Math.max(
    ...runs.map((r) => Number(r.actualVolumeLiters ?? r.savedVolumeLiters ?? 0)),
    1
  );

  return {
    runs,
    measuredDeliveredRunsCount: measuredDelivered.length,
    totalVolumeDeliveredLiters,
    totalWaterSavedLiters,
    maxBarVolumeLiters,
  };
}

interface IrrigationVolumeChartProps {
  schedules?: IrrigationHistoryRecord[];
  executions?: ExecutionChartInput[];
  outcomes?: OutcomeChartInput[];
}

export default function IrrigationVolumeChart({
  schedules = [],
  executions = [],
  outcomes = [],
}: IrrigationVolumeChartProps) {
  const [hoveredRecord, setHoveredRecord] = useState<ChartRunPoint | null>(null);

  const summary = buildVolumeChartDataset({ schedules, executions, outcomes });
  const { runs, totalVolumeDeliveredLiters, totalWaterSavedLiters, maxBarVolumeLiters } = summary;
  const hasRuns = runs.length > 0;

  return (
    <div className="p-5 border border-line rounded-panel bg-surface/50 space-y-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <span className="text-[10px] uppercase font-mono tracking-wider text-muted block mb-0.5">
            ACTUAL EXECUTION &amp; OUTCOME LEDGER
          </span>
          <h3 className="font-display text-base font-bold text-ink">
            Measured Water Dispatched &amp; Rain-Skip Savings
          </h3>
        </div>

        <div className="flex items-center gap-4 text-xs font-mono">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-ink" />
            <span className="text-muted">Measured Execution / Outcome</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs border border-line bg-bg" />
            <span className="text-muted">Unmeasured Run</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs border border-sage bg-sage/15" />
            <span className="text-muted">Rain-Skip (Saved)</span>
          </div>
        </div>
      </div>

      {/* Metrics Summary Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 pt-2 pb-1 border-y border-line text-xs font-mono">
        <div>
          <span className="text-muted text-[10px] uppercase block">Water Dispatched (Actual)</span>
          <span className="font-display text-base font-bold text-ink">
            {totalVolumeDeliveredLiters !== null
              ? `${totalVolumeDeliveredLiters.toLocaleString()} L`
              : 'Not available'}
          </span>
        </div>
        <div>
          <span className="text-muted text-[10px] uppercase block">Precipitation Credit Saved</span>
          <span className="font-display text-base font-bold text-sage">
            {totalWaterSavedLiters !== null ? `${totalWaterSavedLiters.toLocaleString()} L` : '—'}
          </span>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <span className="text-muted text-[10px] uppercase block">Recorded Events</span>
          <span className="font-display text-base font-bold text-ink">
            {hasRuns ? `${runs.length} Events` : '—'}
          </span>
        </div>
      </div>

      {/* Bar Chart Visualization */}
      <div className="pt-2">
        <div className="h-44 flex items-end gap-2 sm:gap-4 px-2 pb-2 border-b border-line">
          {hasRuns ? (
            runs.map((r, idx) => {
              const isRainSkip = r.kind === 'RAIN_SKIP';
              const displayVol = isRainSkip ? r.savedVolumeLiters : r.actualVolumeLiters;
              const hasVol = displayVol !== null && displayVol > 0;
              const heightPct = hasVol
                ? Math.max(Math.round((Number(displayVol) / maxBarVolumeLiters) * 100), 12)
                : 8;

              return (
                <div
                  key={r.id || idx}
                  onMouseEnter={() => setHoveredRecord(r)}
                  onMouseLeave={() => setHoveredRecord(null)}
                  className="flex-1 flex flex-col items-center h-full justify-end group cursor-pointer relative"
                >
                  <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-10 z-20 pointer-events-none whitespace-nowrap bg-ink text-on-dark text-[10px] font-mono px-2 py-1 rounded-pill shadow-md">
                    {hasVol
                      ? `${Math.round(Number(displayVol)).toLocaleString()} L${isRainSkip ? ' saved' : ''}`
                      : 'Not available'}
                  </div>

                  <motion.div
                    initial={{ height: 0 }}
                    animate={{ height: `${heightPct}%` }}
                    transition={{ duration: 0.4, delay: idx * 0.04 }}
                    className={`w-full max-w-[36px] rounded-t-[6px] transition-all ${
                      isRainSkip
                        ? 'border-2 border-dashed border-sage bg-sage/20 group-hover:bg-sage/35'
                        : !hasVol
                        ? 'border border-dashed border-line bg-bg'
                        : 'bg-ink group-hover:opacity-85 shadow-xs'
                    }`}
                  />
                </div>
              );
            })
          ) : (
            <div className="w-full h-full flex items-center justify-center text-sm text-muted">
              No completed irrigation executions or measured outcomes recorded yet.
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 sm:gap-4 px-2 pt-2 text-[10px] font-mono text-muted justify-between">
          {runs.map((r, idx) => {
            const parsed = Date.parse(r.timestamp);
            const dateStr = Number.isFinite(parsed)
              ? new Date(parsed).toLocaleDateString([], { month: 'numeric', day: 'numeric' })
              : '—';
            return (
              <div key={idx} className="flex-1 text-center truncate">
                {dateStr}
              </div>
            );
          })}
        </div>
      </div>

      {hoveredRecord && (
        <div className="p-3 bg-bg rounded-panel border border-line text-xs font-mono flex flex-wrap items-center justify-between gap-2 animate-fadeIn">
          <div>
            <span className="font-semibold text-ink">{hoveredRecord.provenance}:</span>{' '}
            <span className="text-muted">{hoveredRecord.note}</span>
          </div>
          <div className="flex items-center gap-3">
            <span className="font-bold text-ink">
              {hoveredRecord.kind === 'RAIN_SKIP'
                ? hoveredRecord.savedVolumeLiters != null
                  ? `${Math.round(hoveredRecord.savedVolumeLiters).toLocaleString()} L saved`
                  : 'Not available'
                : hoveredRecord.actualVolumeLiters != null
                ? `${Math.round(hoveredRecord.actualVolumeLiters).toLocaleString()} L`
                : 'Not available'}
            </span>
            <span
              className={`px-2 py-0.5 rounded-pill text-[10px] font-bold uppercase ${
                hoveredRecord.kind === 'RAIN_SKIP' ? 'bg-sage text-on-dark' : 'bg-ink text-on-dark'
              }`}
            >
              {hoveredRecord.status}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
