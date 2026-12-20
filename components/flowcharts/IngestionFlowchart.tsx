'use client';

import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

export default function IngestionFlowchart() {
  const [isExpanded, setIsExpanded] = useState(true);

  return (
    <div className="border border-line rounded-panel bg-surface/60 overflow-hidden shadow-xs">
      <div
        onClick={() => setIsExpanded(!isExpanded)}
        className="p-4 flex items-center justify-between cursor-pointer hover:bg-ink/5 transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <span className="w-6 h-6 rounded-pill bg-sage/15 text-sage flex items-center justify-center text-xs font-mono font-bold">
            01
          </span>
          <div>
            <h4 className="font-display text-sm font-semibold text-ink">
              Ingestion Validation Architecture &amp; Physics Filter
            </h4>
            <p className="text-[11px] text-muted">
              3-Way Taxonomy: ACCEPTED, FLAGGED, REJECTED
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
              {/* Step 1: Ingestion Input */}
              <div className="w-72 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Source Node</span>
                <span className="font-display font-semibold text-ink">IoT Capacitance Sensor</span>
                <span className="text-[10px] text-muted block mt-0.5">LoRaWAN / MQTT Gateway Packet</span>
              </div>

              {/* Vertical connector */}
              <div className="w-0.5 h-6 bg-line" />

              {/* Step 2: Range Boundary Gate */}
              <div className="w-80 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Check 1: Physical Bounds</span>
                <span className="font-semibold text-ink">Volumetric Range [0.0% – 60.0% VWC]</span>
              </div>

              {/* Split Branches for Step 2 */}
              <div className="w-[520px] grid grid-cols-2 gap-8 relative">
                {/* Out of bounds branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-ink/40 bg-ink text-on-dark text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase tracking-wider block">Out of Bounds (&lt;0% or &gt;60%)</span>
                    <div className="mt-1 inline-block bg-ink border border-white/20 text-on-dark px-2.5 py-0.5 rounded-pill text-[10px] font-bold">
                      REJECTED
                    </div>
                    <span className="text-[9px] text-on-dark/70 block mt-1">Sensor disconnected or flooded</span>
                  </div>
                </div>

                {/* Valid range branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-sage/40 bg-surface text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-sage block">Valid Range Confirmed</span>
                    <span className="text-[9px] text-muted block mt-1">Passes to Rate-of-Change Inspector</span>
                  </div>
                </div>
              </div>

              {/* Vertical connector */}
              <div className="w-0.5 h-6 bg-line" />

              {/* Step 3: Sensor Dynamics & Stuck Valve Check */}
              <div className="w-80 p-3 rounded-panel border border-line bg-surface text-center shadow-xs">
                <span className="text-[10px] uppercase font-bold text-muted block mb-1">Check 2: Dynamic Telemetry Variance</span>
                <span className="font-semibold text-ink">ΔVWC / Δt &gt; 15% or 48h Flatline Check</span>
              </div>

              {/* Split Branches for Step 3 */}
              <div className="w-[520px] grid grid-cols-2 gap-8 relative">
                {/* Flagged anomaly branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-sage/60 bg-sage/5 text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-sage block">Sudden Jump / Frozen Reading</span>
                    <div className="mt-1 inline-block border border-sage text-sage px-2.5 py-0.5 rounded-pill text-[10px] font-bold">
                      FLAGGED
                    </div>
                    <span className="text-[9px] text-muted block mt-1">Advisory Alert raised to dashboard</span>
                  </div>
                </div>

                {/* Nominal physical telemetry branch */}
                <div className="flex flex-col items-center space-y-2">
                  <div className="w-0.5 h-6 bg-line" />
                  <div className="w-full p-2.5 rounded-[10px] border border-sage bg-sage/10 text-center shadow-xs">
                    <span className="text-[10px] font-bold uppercase text-ink block">Physical Laws Verified</span>
                    <div className="mt-1 inline-block text-sage font-bold text-[11px]">
                      ACCEPTED
                    </div>
                    <span className="text-[9px] text-muted block mt-1">Committed to time-series ledger</span>
                  </div>
                </div>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
