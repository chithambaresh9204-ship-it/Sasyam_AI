'use client';

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

export default function DecisionEngineFlowchart() {
  const [isExpanded, setIsExpanded] = useState(true);

  return (
    <div className="border border-line rounded-panel bg-surface/60 overflow-hidden shadow-xs">
      <div
        onClick={() => setIsExpanded(!isExpanded)}
        className="p-4 flex items-center justify-between cursor-pointer hover:bg-ink/5 transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <span className="w-6 h-6 rounded-pill bg-ink text-on-dark flex items-center justify-center text-xs font-mono font-bold">
            02
          </span>
          <div>
            <h4 className="font-display text-sm font-semibold text-ink">
              Automated Irrigation Decision Engine &amp; Rain-Skip Architecture
            </h4>
            <p className="text-[11px] text-muted">
              Diurnal Optimization &bull; 0.8x Precipitation Discount &bull; Solenoid Dispatch
            </p>
          </div>
        </div>

        <button
          type="button"
          className="text-xs font-mono text-muted hover:text-ink px-2.5 py-1 rounded-pill border border-line bg-bg transition-colors"
        >
          {isExpanded ? 'Collapse' : 'Expand Flowchart'}
        </button>
      </div>

      <AnimatePresence>
        {isExpanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.25, ease: 'easeInOut' }}
            className="border-t border-line p-5 bg-bg/60 overflow-x-auto"
          >
            <div className="min-w-[680px] flex flex-col items-center space-y-4 py-2 font-mono text-xs">
              {/* Step 1: Multi-Source Inputs */}
              <div className="w-80 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Dual Inputs</span>
                <span className="font-display font-semibold text-ink">
                  Capacitance VWC% + 48-Hour OpenWeather Forecast
                </span>
                <span className="text-[10px] text-muted block mt-0.5">
                  Soil Hydraulic Characteristics (FC &amp; PWP)
                </span>
              </div>

              {/* Vertical connector */}
              <div className="w-0.5 h-6 bg-line" />

              {/* Step 2: AWC Percentage Score Computation */}
              <div className="w-88 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Calculation Gate 1</span>
                <span className="font-semibold text-ink">
                  AWC% = (Current VWC – PWP) / (FC – PWP) &times; 100
                </span>
              </div>

              {/* Split Branches for Step 2 */}
              <div className="w-[520px] grid grid-cols-2 gap-8 relative">
                {/* Adequate Moisture Branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-sage/40 bg-surface text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-sage block">AWC &gt; 60% (Optimal Reserve)</span>
                    <div className="mt-1 inline-block border border-sage/60 text-sage px-2 py-0.5 rounded-pill text-[10px] font-bold">
                      HOLD_OPTIMAL
                    </div>
                    <span className="text-[9px] text-muted block mt-1">No irrigation dispatched</span>
                  </div>
                </div>

                {/* Root Zone Depletion Branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-line bg-surface text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-ink block">AWC &le; 60% (Moisture Deficit)</span>
                    <span className="text-[9px] text-muted block mt-1">Proceeds to Meteorological Rain Gate</span>
                  </div>
                </div>
              </div>

              {/* Vertical connector */}
              <div className="w-0.5 h-6 bg-line" />

              {/* Step 3: Meteorological Rain-Skip Logic */}
              <div className="w-88 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Calculation Gate 2</span>
                <span className="font-semibold text-ink">
                  Rain Probability &ge; 60% &amp; Expected Precip &ge; 5.0 mm
                </span>
              </div>

              {/* Split Branches for Step 3 */}
              <div className="w-[520px] grid grid-cols-2 gap-8 relative">
                {/* Rain Expected Branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-sage bg-sage/10 text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-sage block">Rain Expected in 48h</span>
                    <div className="mt-1 inline-block bg-sage text-on-dark px-2.5 py-0.5 rounded-pill text-[10px] font-bold">
                      SKIP_RAIN (Groundwater Credit)
                    </div>
                    <span className="text-[9px] text-muted block mt-1">Pumps withheld &bull; Groundwater saved</span>
                  </div>
                </div>

                {/* Dry Forecast Branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-line bg-surface text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-ink block">Dry Weather Projected</span>
                    <div className="mt-1 inline-block bg-ink text-on-dark px-2.5 py-0.5 rounded-pill text-[10px] font-bold">
                      IRRIGATE_FULL / REDUCE_DOSE
                    </div>
                    <span className="text-[9px] text-muted block mt-1">Queued for Diurnal Optimizer</span>
                  </div>
                </div>
              </div>

              {/* Vertical connector */}
              <div className="w-0.5 h-6 bg-line" />

              {/* Step 4: Diurnal Optimizer & Execution */}
              <div className="w-88 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Execution Stage</span>
                <span className="font-semibold text-ink">Diurnal Slot Allocation (Dawn 05:30 / Dusk 17:30)</span>
                <span className="text-[10px] text-muted block mt-0.5">
                  Eliminates solar evaporative loss &bull; Actuates Solenoid Relay
                </span>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
