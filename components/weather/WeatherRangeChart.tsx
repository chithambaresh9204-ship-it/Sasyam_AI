'use client';

import React, { useState } from 'react';
import { motion } from 'framer-motion';

export interface ForecastDayItem {
  date: string;
  tempC: number;
  maxTempC?: number;
  minTempC?: number;
  rainMm?: number;
  rainProbabilityPct?: number;
  conditions?: string;
}

interface WeatherRangeChartProps {
  forecast: ForecastDayItem[];
}

export default function WeatherRangeChart({ forecast }: WeatherRangeChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  const days = (forecast || []).slice(0, 5).map((f) => {
    const baseTemp = Number(f.tempC) || 28;
    const high = f.maxTempC != null ? Number(f.maxTempC) : Math.round(baseTemp + 4.5);
    const low = f.minTempC != null ? Number(f.minTempC) : Math.round(baseTemp - 4.5);
    const rainMm = f.rainMm != null ? Number(f.rainMm) : 0;
    const rainProb = f.rainProbabilityPct != null ? Number(f.rainProbabilityPct) : 10;
    const dateObj = new Date(f.date || Date.now());

    return {
      dateLabel: dateObj.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
      shortDay: dateObj.toLocaleDateString(undefined, { weekday: 'short' }),
      high,
      low,
      rainMm,
      rainProb,
      conditions: f.conditions || 'Partly Cloudy',
    };
  });

  const maxTempScale = 45; // 0 to 45°C scale

  return (
    <div className="p-5 border border-line rounded-panel bg-surface/50 space-y-5 shadow-xs">
      {/* Header and Legend */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="text-[10px] uppercase font-mono tracking-wider text-muted block mb-0.5">
            5-DAY METEOROLOGICAL PROJECTION
          </span>
          <h3 className="font-display text-base font-bold text-ink">
            Diurnal Temperature Range &amp; Precipitation Probability
          </h3>
        </div>

        <div className="flex items-center gap-4 text-xs font-mono">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-ink" />
            <span className="text-muted">High Temp</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-sage" />
            <span className="text-muted">Low Temp</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-cyan-600" />
            <span className="text-muted">Rain Prob (%)</span>
          </div>
        </div>
      </div>

      {/* Main Dual Bar Chart Container */}
      <div className="space-y-4 pt-1">
        <div className="h-44 flex items-end gap-3 sm:gap-6 px-2 sm:px-4 pb-2 border-b border-line">
          {days.map((d, idx) => {
            const highH = Math.round((d.high / maxTempScale) * 100);
            const lowH = Math.round((d.low / maxTempScale) * 100);
            const rainH = Math.max(Math.round(d.rainProb), 6);

            return (
              <div
                key={idx}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
                className="flex-1 flex flex-col items-center justify-end h-full group cursor-pointer relative"
              >
                {/* Hover Popover Tooltip */}
                <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-12 z-20 pointer-events-none whitespace-nowrap bg-ink text-on-dark text-[10px] font-mono px-2.5 py-1 rounded-pill shadow-md flex items-center gap-2">
                  <span>{d.dateLabel}:</span>
                  <span className="font-bold text-amber-300">{d.high}°C</span> /{' '}
                  <span className="font-bold text-sage">{d.low}°C</span> &bull;{' '}
                  <span className="text-cyan-300">{d.rainProb}% rain</span>
                </div>

                {/* Bars Group */}
                <div className="w-full flex items-end justify-center gap-1 sm:gap-2 h-full">
                  {/* High Temp Bar */}
                  <div className="w-3.5 sm:w-5 flex flex-col items-center justify-end h-full">
                    <span className="text-[9px] font-mono font-medium text-ink mb-1 group-hover:font-bold">
                      {d.high}°
                    </span>
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: `${highH}%` }}
                      transition={{ duration: 0.35, delay: idx * 0.05 }}
                      className="w-full bg-ink rounded-t-[4px] shadow-2xs group-hover:opacity-85"
                    />
                  </div>

                  {/* Low Temp Bar */}
                  <div className="w-3.5 sm:w-5 flex flex-col items-center justify-end h-full">
                    <span className="text-[9px] font-mono font-medium text-sage mb-1 group-hover:font-bold">
                      {d.low}°
                    </span>
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: `${lowH}%` }}
                      transition={{ duration: 0.35, delay: idx * 0.05 + 0.02 }}
                      className="w-full bg-sage rounded-t-[4px] shadow-2xs group-hover:brightness-110"
                    />
                  </div>

                  {/* Rain Probability Bar */}
                  <div className="w-2.5 sm:w-3.5 flex flex-col items-center justify-end h-full opacity-80 group-hover:opacity-100">
                    <span className="text-[8px] font-mono text-cyan-700 dark:text-cyan-300 mb-1">
                      {d.rainProb}%
                    </span>
                    <motion.div
                      initial={{ height: 0 }}
                      animate={{ height: `${rainH}%` }}
                      transition={{ duration: 0.35, delay: idx * 0.05 + 0.04 }}
                      className="w-full bg-cyan-600 rounded-t-[3px] shadow-2xs"
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* X-Axis Date Labels */}
        <div className="flex items-center gap-3 sm:gap-6 px-2 sm:px-4 text-[10px] font-mono text-muted text-center justify-between">
          {days.map((d, idx) => (
            <div key={idx} className="flex-1 truncate">
              <span className="font-semibold text-ink block">{d.shortDay}</span>
              <span className="text-[9px] text-muted block truncate">{d.conditions}</span>
            </div>
          ))}
        </div>
      </div>

      {/* Selected / Hovered Day Insight Bar */}
      {hoveredIdx !== null && days[hoveredIdx] && (
        <div className="p-3 bg-bg rounded-panel border border-line text-xs font-mono flex flex-wrap items-center justify-between gap-2 animate-fadeIn">
          <div>
            <span className="font-semibold text-ink">{days[hoveredIdx].dateLabel}:</span>{' '}
            <span className="text-muted">{days[hoveredIdx].conditions}</span>
          </div>
          <div className="flex items-center gap-3">
            <span>Range: <strong>{days[hoveredIdx].low}°C &ndash; {days[hoveredIdx].high}°C</strong></span>
            <span>Rain: <strong>{days[hoveredIdx].rainMm} mm ({days[hoveredIdx].rainProb}%)</strong></span>
            <span className={`px-2 py-0.5 rounded-pill text-[10px] font-bold ${
              days[hoveredIdx].rainProb >= 60 ? 'bg-sage text-on-dark' : 'bg-surface border border-line text-muted'
            }`}>
              {days[hoveredIdx].rainProb >= 60 ? 'Rain-Skip Trigger Ready' : 'Irrigation Required'}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
