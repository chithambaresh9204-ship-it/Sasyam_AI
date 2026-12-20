'use client';

import React from 'react';
import {
  getIrrigationMethodReference,
  listIrrigationMethodReferences,
  type IrrigationMethodId,
} from '@/lib/agronomy/irrigation-methods';
import type {
  IrrigationMethodRecommendationResult,
  MethodEvaluationDetail,
} from '@/lib/agronomy/irrigation-method-recommender';

export type RecommendationUiState = 'idle' | 'loading' | 'ready' | 'error';

interface IrrigationMethodPanelProps {
  state: RecommendationUiState;
  recommendation: IrrigationMethodRecommendationResult | null;
  errorMessage: string | null;
  selectedMethod: IrrigationMethodId | '';
  confirmed: boolean;
  existingConfirmedMethod?: IrrigationMethodId | null;
  existingRecommendedMethod?: IrrigationMethodId | null;
  existingSource?: string | null;
  outdatedNotice?: boolean;
  onRequestRecommendation: () => void;
  onSelectMethod: (methodId: IrrigationMethodId) => void;
  onToggleConfirm: (nextConfirmed: boolean) => void;
  compactHeaderNote?: string;
}

const SUITABILITY_BADGE_MAP: Record<string, string> = {
  recommended: 'border-sage/40 bg-sage/10 text-ink',
  suitable_alternative: 'border-line bg-bg text-ink',
  conditional: 'border-amber-700/30 bg-amber-50/50 text-ink',
  not_recommended: 'border-line bg-bg text-muted',
};

const SUITABILITY_LABELS: Record<string, string> = {
  recommended: 'Recommended',
  suitable_alternative: 'Suitable Alternative',
  conditional: 'Conditional',
  not_recommended: 'Not Recommended',
};

export default function IrrigationMethodPanel({
  state,
  recommendation,
  errorMessage,
  selectedMethod,
  confirmed,
  existingConfirmedMethod,
  existingRecommendedMethod,
  existingSource,
  outdatedNotice = false,
  onRequestRecommendation,
  onSelectMethod,
  onToggleConfirm,
  compactHeaderNote,
}: IrrigationMethodPanelProps) {
  const allMethods = listIrrigationMethodReferences();
  const orderedMethods = React.useMemo(() => {
    if (!recommendation) return allMethods;
    const evalOrder = new Map<IrrigationMethodId, number>(
      recommendation.evaluatedMethods.map((item: MethodEvaluationDetail, idx: number) => [
        item.methodId,
        idx,
      ])
    );
    return [...allMethods].sort(
      (a, b) => (evalOrder.get(a.id) ?? 99) - (evalOrder.get(b.id) ?? 99)
    );
  }, [allMethods, recommendation]);

  const evalById = React.useMemo(() => {
    const map = new Map<IrrigationMethodId, MethodEvaluationDetail>();
    if (recommendation) {
      for (const item of recommendation.evaluatedMethods) {
        map.set(item.methodId, item);
      }
    }
    return map;
  }, [recommendation]);

  const recommendedId = recommendation?.recommendedMethodId || existingRecommendedMethod || null;
  const recommendedRef = recommendedId ? getIrrigationMethodReference(recommendedId) : null;
  const selectedRef = selectedMethod ? getIrrigationMethodReference(selectedMethod) : null;
  const existingConfirmedRef = existingConfirmedMethod
    ? getIrrigationMethodReference(existingConfirmedMethod)
    : null;

  const isAlternativeSelected = Boolean(
    selectedMethod && recommendedId && selectedMethod !== recommendedId
  );

  return (
    <div className="rounded-panel border border-line bg-surface p-4 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-line">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-mono uppercase tracking-wider font-semibold text-muted">
              Irrigation Method Evaluation
            </span>
            <span className="inline-flex items-center rounded-pill border border-line bg-bg px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-muted">
              Rule-based Agronomic Advisory
            </span>
          </div>
          <p className="text-xs text-muted mt-1">
            {compactHeaderNote ||
              'Sasyam AI recommends an irrigation method from crop, stage, soil, and field scale. You remain in control to accept or pick another option.'}
          </p>
        </div>
        <button
          type="button"
          onClick={onRequestRecommendation}
          disabled={state === 'loading'}
          className="self-start sm:self-center shrink-0 rounded-pill border border-ink bg-transparent px-4 py-1.5 text-xs font-medium text-ink hover:bg-ink/5 transition-colors disabled:opacity-50"
        >
          {state === 'loading'
            ? 'Evaluating…'
            : recommendation
              ? 'Refresh Recommendation'
              : 'Recommend Irrigation Method'}
        </button>
      </div>

      {outdatedNotice && (
        <div className="rounded-lg border border-amber-700/30 bg-amber-50/40 px-3 py-2 text-xs text-ink">
          <span className="font-semibold">Agronomic context updated:</span> Crop, growth stage, soil, or area changed. Stored confirmed method stays unchanged until you refresh and confirm a new selection.
        </div>
      )}

      {existingConfirmedRef && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg px-3 py-2 text-xs">
          <div>
            <span className="text-muted">Saved Confirmed Method: </span>
            <span className="font-semibold text-ink">{existingConfirmedRef.displayName}</span>
          </div>
          <span className="inline-flex items-center rounded-pill border border-sage/40 bg-sage/10 px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-ink">
            {existingSource === 'AI_RECOMMENDED' ? 'Confirmed · AI Recommended' : 'Confirmed · Farmer Selected'}
          </span>
        </div>
      )}

      {state === 'idle' && !recommendation && (
        <div className="rounded-lg border border-dashed border-line bg-bg/60 p-3 text-xs text-muted space-y-1">
          <p className="font-medium text-ink">No fresh recommendation run yet.</p>
          <p>
            Click <strong>Recommend Irrigation Method</strong> above to evaluate all 6 irrigation methods for this field&apos;s crop, growth stage, soil, and area, or select and confirm a method below. Leaving this unconfirmed saves the field with confirmation deferred.
          </p>
        </div>
      )}

      {state === 'loading' && (
        <div className="rounded-lg border border-line bg-bg p-3 text-xs text-muted flex items-center gap-2">
          <span className="inline-block h-2.5 w-2.5 rounded-full bg-sage animate-pulse" />
          <span>Evaluating drip, subsurface drip, sprinkler, micro-sprinkler, furrow, and basin flood suitability…</span>
        </div>
      )}

      {state === 'error' && (
        <div className="rounded-lg border border-rose-700/30 bg-rose-50/40 p-3 text-xs text-ink space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-rose-800">
              Recommendation Failed: {errorMessage || 'Could not compute irrigation recommendation.'}
            </span>
            <button
              type="button"
              onClick={onRequestRecommendation}
              className="rounded-pill border border-ink bg-white px-3 py-1 text-[11px] font-medium text-ink hover:bg-ink/5"
            >
              Retry
            </button>
          </div>
          <p className="text-muted">
            You can retry above, select a method manually below, or save without confirming and evaluate later.
          </p>
        </div>
      )}

      {state === 'ready' && recommendation && recommendedRef && (
        <div className="rounded-lg border border-sage/40 bg-bg p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-muted block">
                Recommended for Field Profile
              </span>
              <h4 className="font-display text-lg font-semibold text-ink">
                {recommendedRef.displayName}
              </h4>
            </div>
            <span className="inline-flex items-center rounded-pill border border-line bg-surface px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-ink">
              {recommendation.isRuleBased ? 'Agronomic Rule Match' : 'Evaluated'}
            </span>
          </div>

          <p className="text-xs text-muted">{recommendation.advisoryNotice}</p>

          {recommendation.reasons.length > 0 && (
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-muted block mb-1">
                Why This Fits
              </span>
              <ul className="list-disc pl-4 space-y-0.5 text-xs text-ink">
                {recommendation.reasons.map((reason: string, idx: number) => (
                  <li key={idx}>{reason}</li>
                ))}
              </ul>
            </div>
          )}

          {recommendation.limitations.length > 0 && (
            <div>
              <span className="text-[10px] font-mono uppercase tracking-wider text-muted block mb-1">
                Key Limitations &amp; Caveats
              </span>
              <ul className="list-disc pl-4 space-y-0.5 text-xs text-muted">
                {recommendation.limitations.map((lim: string, idx: number) => (
                  <li key={idx}>{lim}</li>
                ))}
              </ul>
            </div>
          )}

          {recommendation.uncertaintyNote && (
            <div className="rounded border border-amber-700/25 bg-amber-50/40 px-2.5 py-1.5 text-xs text-ink">
              {recommendation.uncertaintyNote}
            </div>
          )}

          {recommendation.missingInformationWarnings.length > 0 && (
            <div className="rounded border border-line bg-surface px-2.5 py-1.5 text-[11px] text-muted space-y-0.5">
              {recommendation.missingInformationWarnings.map((warn: string, idx: number) => (
                <p key={idx}>Note: {warn}</p>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Selectable Method Options (Always preserves recommendation separately) */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-mono uppercase tracking-wider text-muted">
            Select Irrigation Method ({orderedMethods.length} Supported)
          </span>
          {selectedRef && !confirmed && (
            <span className="inline-flex items-center rounded-pill border border-amber-700/30 bg-amber-50/50 px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-ink">
              Confirmation Required
            </span>
          )}
          {isAlternativeSelected && (
            <span className="inline-flex items-center rounded-pill border border-line bg-bg px-2.5 py-0.5 text-[10px] font-mono uppercase tracking-wider text-ink">
              Alternative Selected · AI Recommendation Preserved
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-60 overflow-y-auto pr-1">
          {orderedMethods.map((method) => {
            const evalInfo = evalById.get(method.id);
            const isRec = recommendedId === method.id;
            const isChosen = selectedMethod === method.id;
            const effRef = method.waterUseEfficiencyReference;
            const effText =
              effRef.rangeMinPct !== null && effRef.rangeMaxPct !== null
                ? `${effRef.rangeMinPct}–${effRef.rangeMaxPct}%`
                : effRef.indicativeValuePct !== null
                  ? `~${effRef.indicativeValuePct}%`
                  : 'Reference unavailable';

            return (
              <button
                key={method.id}
                type="button"
                onClick={() => onSelectMethod(method.id)}
                className={`text-left rounded-lg border p-2.5 transition-colors space-y-1 ${
                  isChosen
                    ? 'border-ink bg-ink/5'
                    : 'border-line bg-bg/70 hover:border-muted'
                }`}
              >
                <div className="flex items-start justify-between gap-1.5">
                  <span className="text-xs font-semibold text-ink">{method.displayName}</span>
                  <div className="flex flex-wrap justify-end gap-1">
                    {isRec && (
                      <span className="rounded-pill border border-sage/40 bg-sage/10 px-1.5 py-0.5 text-[9px] font-mono uppercase text-ink">
                        AI Recommended
                      </span>
                    )}
                    {evalInfo && (
                      <span
                        className={`rounded-pill border px-1.5 py-0.5 text-[9px] font-mono uppercase ${
                          SUITABILITY_BADGE_MAP[evalInfo.suitabilityTier] || 'border-line bg-bg text-muted'
                        }`}
                      >
                        {SUITABILITY_LABELS[evalInfo.suitabilityTier] || evalInfo.suitabilityTier}
                      </span>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-muted line-clamp-2">
                  {evalInfo?.reasons[0] || method.description}
                </p>
                <p className="text-[10px] font-mono text-muted">
                  Indicative FAO Efficiency: {effText}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Explicit Farmer Confirmation Gate */}
      <div className="rounded-lg border border-line bg-bg p-3 space-y-2">
        <label className="flex items-start gap-2.5 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={confirmed && Boolean(selectedMethod)}
            disabled={!selectedMethod}
            onChange={(e) => onToggleConfirm(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-line accent-ink disabled:opacity-40"
          />
          <span className="text-xs text-ink leading-relaxed">
            {selectedRef ? (
              <>
                <strong>Confirm selection:</strong> Record <strong>{selectedRef.displayName}</strong> as the farmer-confirmed irrigation method for this field
                {isAlternativeSelected && recommendedRef
                  ? ` (alternative chosen over AI recommendation: ${recommendedRef.displayName}).`
                  : '.'}
              </>
            ) : (
              <span className="text-muted">
                Select an irrigation method card above to confirm it now, or leave unconfirmed to decide later.
              </span>
            )}
          </span>
        </label>
        <p className="text-[10px] text-muted">
          The system will never mark a method confirmed automatically without your explicit confirmation.
        </p>
      </div>
    </div>
  );
}
