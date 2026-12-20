/**
 * Sasyam AI — Deterministic Agronomic Irrigation Method Recommender (Phase 2B)
 *
 * Evaluates all six canonical irrigation methods using published Phase 2A
 * reference knowledge (FAO Training Manual No. 5 / Annex I and USDA NRCS NEH
 * Part 652) alongside the registered field's available inputs.
 *
 * Strictly transparent & rule-based:
 * - Never fabricates slope, drainage, measured infiltration, or confidence %.
 * - Never treats soil texture names as measured field infiltration rates.
 * - Never assumes a single crop fits only one irrigation method.
 * - Never assumes a recommended system is already installed on the farm.
 */

import { CONFIG, CROPS, SOIL_PROFILES } from '../config';
import {
  IRRIGATION_METHOD_IDS,
  IRRIGATION_METHODS_REFERENCE,
  InfiltrationApplicationReference,
  IrrigationMethodCategory,
  IrrigationMethodId,
  ProvenanceSource,
  WaterUseEfficiencyReference,
  WindSensitivityReference,
} from './irrigation-methods';
import {
  CropStageResolution,
  normalizeCropStage,
  resolveSupportedCropType,
  resolveSupportedSoilType,
} from '../validation/field';

export type MethodSuitabilityTier =
  | 'recommended'
  | 'suitable_alternative'
  | 'conditional'
  | 'not_recommended';

export interface MethodRecommendationInput {
  cropType: string;
  cropStage?: string | null;
  soilType: string;
  areaAcres: number;
  latitude?: number | null;
  longitude?: number | null;
}

export interface MethodEvaluationDetail {
  methodId: IrrigationMethodId;
  displayName: string;
  category: IrrigationMethodCategory;
  suitabilityTier: MethodSuitabilityTier;
  reasons: string[];
  limitations: string[];
  waterUseEfficiencyReference: WaterUseEfficiencyReference;
  windSensitivity: WindSensitivityReference;
  infiltrationApplicationCharacteristics: InfiltrationApplicationReference;
  infrastructureConsiderations: string[];
}

export interface IrrigationMethodRecommendationResult {
  recommendedMethodId: IrrigationMethodId;
  recommendedDisplayName: string;
  summary: string;
  reasons: string[];
  limitations: string[];
  alternatives: MethodEvaluationDetail[];
  evaluatedMethods: MethodEvaluationDetail[];
  missingInformationWarnings: string[];
  uncertaintyNote: string | null;
  provenance: ProvenanceSource[];
  normalizedInputs: {
    cropType: string;
    cropStageInput: string | null;
    cropStageResolved: string | null;
    cropStageResolution: CropStageResolution;
    soilType: string;
    areaAcres: number;
    hasCoordinates: boolean;
  };
  advisoryNotice: string;
  isRuleBased: true;
}

type CandidateScore = {
  methodId: IrrigationMethodId;
  rankScore: number; // Strictly internal deterministic ordering heuristic — NOT exposed as confidence %
  tier: MethodSuitabilityTier;
  reasons: string[];
  limitations: string[];
};

const ROW_OR_BED_CROPS = new Set(['Sugarcane', 'Cotton', 'Tomato', 'Maize', 'Groundnut', 'Soybean']);
const CLOSE_GROWING_CROPS = new Set(['Wheat', 'Maize', 'Groundnut', 'Soybean']);
const FOLIAR_DISEASE_SENSITIVE_CROPS = new Set(['Tomato']);
const SHALLOW_GERMINATION_CAUTION_CROPS = new Set(['Wheat', 'Groundnut', 'Soybean', 'Tomato']);

const SANDY_SOILS = new Set(['Sandy', 'Sandy Loam']);
const MEDIUM_SOILS = new Set(['Loamy']);
const HEAVY_SOILS = new Set(['Clay Loam', 'Clay', 'Black Soil']);

function evaluateSingleMethod(
  methodId: IrrigationMethodId,
  cropType: string,
  faoStage: string | null,
  soilType: string,
  areaAcres: number
): CandidateScore {
  const ref = IRRIGATION_METHODS_REFERENCE[methodId];
  const reasons: string[] = [];
  const limitations: string[] = [...ref.limitations];
  let score = 0;
  let strongConflict = false;
  let minorCaution = false;

  // 1. Crop suitability rules (grounded in FAO Manual No. 5 & NRCS NEH Part 652)
  if (cropType === 'Paddy') {
    if (methodId === 'basin_flood') {
      score += 45;
      reasons.push(
        'Paddy rice is well suited to ponded basin/flood irrigation on level bunded plots where standing water can be held.'
      );
    } else if (methodId === 'drip' || methodId === 'subsurface_drip') {
      score += 10;
      minorCaution = true;
      reasons.push(
        `${ref.displayName} can support aerobic/alternate-wetting paddy systems with high efficiency, though it departs from traditional flooded paddy.`
      );
      limitations.push('Requires aerobic rice cultivars or specialized pressurized lateral layout instead of standing-water bunds.');
    } else if (methodId === 'sprinkler') {
      score += 5;
      minorCaution = true;
      limitations.push('Overhead sprinkler is conditional for paddy and only applicable to non-flooded/upland rice cultivation.');
    } else {
      score -= 30;
      strongConflict = true;
      limitations.push(`${ref.displayName} is generally unsuited to traditional flooded paddy rice.`);
    }
  } else {
    // Non-paddy upland / row / close crops
    if (methodId === 'drip') {
      if (cropType === 'Sugarcane' || cropType === 'Cotton' || cropType === 'Tomato') {
        score += 35;
        reasons.push(
          `${cropType} responds well to root-zone drip emitters with minimal evaporation and runoff loss.`
        );
      } else if (CLOSE_GROWING_CROPS.has(cropType)) {
        score += 24;
        reasons.push(
          `Drip delivers high indicative application efficiency (${ref.waterUseEfficiencyReference.indicativeValuePct}% FAO Annex I baseline) for ${cropType}.`
        );
        if (cropType === 'Wheat') {
          minorCaution = true;
          limitations.push('Closely spaced wheat stands require dense drip lateral spacing, increasing equipment cost.');
        }
      }
      if (FOLIAR_DISEASE_SENSITIVE_CROPS.has(cropType)) {
        score += 8;
        reasons.push('Keeps foliage dry, reducing foliar disease risk relative to overhead spraying.');
      }
    } else if (methodId === 'subsurface_drip') {
      if (cropType === 'Sugarcane' || cropType === 'Cotton' || cropType === 'Maize') {
        score += 28;
        reasons.push(
          `Subsurface drip reduces surface evaporation for multi-season or wide-row ${cropType} under minimum-tillage systems.`
        );
      } else {
        score += 18;
        reasons.push('Buried laterals avoid wind drift and keep the upper soil surface dry.');
      }
      if (faoStage === 'Initial' && SHALLOW_GERMINATION_CAUTION_CROPS.has(cropType)) {
        score -= 8;
        minorCaution = true;
        limitations.push(
          'Early germination (Initial stage) may need supplemental shallow wetting because buried emitters deliver below the seedbed.'
        );
      }
    } else if (methodId === 'sprinkler') {
      if (CLOSE_GROWING_CROPS.has(cropType)) {
        score += 30;
        reasons.push(
          `${cropType} is well matched to sprinkler uniformity across dense plant stands without tight drip lateral spacing.`
        );
      } else if (ROW_OR_BED_CROPS.has(cropType)) {
        score += 16;
        reasons.push(`Sprinklers can irrigate ${cropType} evenly without intensive land leveling.`);
      }
      if (FOLIAR_DISEASE_SENSITIVE_CROPS.has(cropType)) {
        score -= 10;
        minorCaution = true;
        limitations.push('Overhead wetting of Tomato leaves can elevate fungal foliar disease risk.');
      }
    } else if (methodId === 'micro_sprinkler') {
      if (cropType === 'Tomato' || cropType === 'Groundnut' || cropType === 'Cotton' || cropType === 'Sugarcane') {
        score += 24;
        reasons.push(
          `Micro-sprinklers wet a wider localized soil volume near roots than point drip while keeping spray height below tall overhead risers.`
        );
      } else {
        score += 18;
        reasons.push('Low-pressure localized spray operates at lower head and drift exposure than standard overhead sprinklers.');
      }
    } else if (methodId === 'furrow') {
      if (ROW_OR_BED_CROPS.has(cropType)) {
        score += 22;
        reasons.push(
          `${cropType} grown on ridges/beds suits furrow conveyance without submerging plant stems.`
        );
      } else {
        score += 10;
        minorCaution = true;
        limitations.push(`Closely sown ${cropType} is typically better suited to level basins or sprinklers than wide furrows.`);
      }
    } else if (methodId === 'basin_flood') {
      if (cropType === 'Wheat') {
        score += 20;
        reasons.push('Closely sown wheat can be irrigated in level basins on flat clay/loam plots.');
      } else if (cropType === 'Tomato' || cropType === 'Cotton' || cropType === 'Groundnut') {
        score -= 14;
        strongConflict = true;
        limitations.push(
          `${cropType} is sensitive to collar wetting and standing water around stems in flooded basins.`
        );
      } else {
        score += 6;
        minorCaution = true;
        limitations.push('Surface basin ponding has lower indicative FAO application efficiency (60%) than pressurized systems.');
      }
    }
  }

  // 2. Soil texture rules (texture category only — NEVER treated as measured infiltration)
  if (SANDY_SOILS.has(soilType)) {
    if (methodId === 'drip' || methodId === 'micro_sprinkler' || methodId === 'sprinkler') {
      score += methodId === 'micro_sprinkler' ? 18 : 16;
      reasons.push(
        `${soilType} texture typically has lower water-holding capacity and faster downward drainage, favoring controlled frequent doses.`
      );
      if (methodId === 'micro_sprinkler' && soilType === 'Sandy') {
        reasons.push('Micro-sprinklers expand lateral root-zone wetting compared with point emitters on coarse sand.');
      }
    } else if (methodId === 'subsurface_drip') {
      score += 10;
      limitations.push('Coarse sandy soils have limited lateral capillary spread from buried emitters unless closely spaced.');
    } else if (methodId === 'furrow' || methodId === 'basin_flood') {
      score -= 22;
      strongConflict = true;
      limitations.push(
        `${soilType} soil loses substantial water to deep percolation under gravity ${methodId === 'furrow' ? 'furrow' : 'basin'} flow (FAO Manual No. 5).`
      );
    }
  } else if (MEDIUM_SOILS.has(soilType)) {
    if (methodId === 'drip' || methodId === 'subsurface_drip' || methodId === 'sprinkler' || methodId === 'micro_sprinkler') {
      score += 14;
      reasons.push('Loamy soil provides balanced retention and lateral distribution compatible with pressurized methods.');
    } else {
      score += 12;
      reasons.push('Loamy soil supports moderate advance and lateral wetting when field grade is properly leveled.');
    }
  } else if (HEAVY_SOILS.has(soilType)) {
    if (methodId === 'drip') {
      score += 16;
      reasons.push(
        `${soilType} holds substantial moisture and benefits from slow emitter rates matched to site soil intake to avoid surface ponding.`
      );
    } else if (methodId === 'subsurface_drip') {
      score += 12;
      reasons.push('Structured clay loam / black soils promote lateral capillary wetting around buried laterals if subsurface drainage is adequate.');
      limitations.push('Site subsoil drainage must be verified so buried zones do not become waterlogged.');
    } else if (methodId === 'basin_flood' && (cropType === 'Paddy' || cropType === 'Wheat')) {
      score += 18;
      reasons.push(`${soilType} minimizes deep percolation losses in level bunded basins (FAO Manual No. 5).`);
    } else if (methodId === 'furrow' && ROW_OR_BED_CROPS.has(cropType)) {
      score += 14;
      reasons.push(`${soilType} retains moisture well along graded furrows when runoff tailwater is managed.`);
      if (soilType === 'Clay' || soilType === 'Black Soil') {
        limitations.push('Swelling/cracking heavy clays can cause uneven furrow advance unless intake is measured.');
      }
    } else if (methodId === 'sprinkler') {
      score += 4;
      minorCaution = true;
      limitations.push(
        `On ${soilType}, overhead sprinkler rates must remain below measured soil intake to avoid crusting and runoff.`
      );
    } else if (methodId === 'micro_sprinkler') {
      score += 10;
    }
  }

  // 3. Crop growth stage refinement (when canonical/normalized FAO stage is known)
  if (faoStage === 'Initial') {
    if (methodId === 'drip' || methodId === 'micro_sprinkler' || methodId === 'sprinkler') {
      score += 4;
      reasons.push('Supports light, frequent applications helpful for shallow root zones during Initial establishment.');
    } else if (methodId === 'basin_flood' && cropType !== 'Paddy') {
      score -= 4;
      limitations.push('Flooding whole basins at Initial stage can crust soil over emerging seedlings.');
    }
  } else if (faoStage === 'Mid-season') {
    if (methodId === 'drip' || methodId === 'subsurface_drip') {
      score += 5;
      reasons.push('High application efficiency helps satisfy peak Mid-season evapotranspiration without excessive deep loss.');
    }
  } else if (faoStage === 'Late-season') {
    if (methodId === 'sprinkler') {
      score -= 3;
      limitations.push('Overhead wetting late in the season can elevate canopy humidity near harvest.');
    }
  }

  // 4. Field area operational scale context (not pump pressure or capital certainty)
  if (areaAcres > 0 && areaAcres < 2.0) {
    if (methodId === 'drip' || methodId === 'micro_sprinkler') {
      score += 4;
      reasons.push('Compact field size (< 2 acres) eases localized manifold pressure balancing and targeted watering.');
    } else if (methodId === 'subsurface_drip') {
      score -= 4;
      limitations.push('Permanent buried SDI infrastructure may carry higher per-acre installation overhead on small plots (< 2 acres).');
    }
  } else if (areaAcres >= 10.0) {
    if (methodId === 'subsurface_drip' || methodId === 'sprinkler') {
      score += 3;
      reasons.push('Larger plot size (>= 10 acres) spreads pressurized mainline/pumping infrastructure across a broader cropped area.');
    }
  }

  if (reasons.length === 0) {
    reasons.push(ref.description);
  }

  let tier: MethodSuitabilityTier = 'suitable_alternative';
  if (strongConflict) {
    tier = 'not_recommended';
  } else if (minorCaution && score < 25) {
    tier = 'conditional';
  }

  return {
    methodId,
    rankScore: score,
    tier,
    reasons,
    limitations: Array.from(new Set(limitations)),
  };
}

export function recommendIrrigationMethod(
  input: MethodRecommendationInput
): IrrigationMethodRecommendationResult {
  const cropType = resolveSupportedCropType(input.cropType);
  if (!cropType) {
    throw new Error(
      `Unsupported cropType '${input.cropType}'. Supported crops: ${CROPS.join(', ')}.`
    );
  }

  const soilType = resolveSupportedSoilType(input.soilType);
  if (!soilType) {
    throw new Error(
      `Unsupported soilType '${input.soilType}'. Supported soils: ${Object.keys(SOIL_PROFILES).join(', ')}.`
    );
  }

  const areaAcres = Number(input.areaAcres);
  if (
    !Number.isFinite(areaAcres) ||
    areaAcres < CONFIG.FIELD_RULES.AREA_MIN ||
    areaAcres > CONFIG.FIELD_RULES.AREA_MAX
  ) {
    throw new Error(
      `areaAcres must be between ${CONFIG.FIELD_RULES.AREA_MIN} and ${CONFIG.FIELD_RULES.AREA_MAX}.`
    );
  }

  const stageNorm = normalizeCropStage(input.cropStage);
  const hasLat = input.latitude !== undefined && input.latitude !== null && Number.isFinite(Number(input.latitude));
  const hasLon = input.longitude !== undefined && input.longitude !== null && Number.isFinite(Number(input.longitude));
  const hasCoordinates = hasLat && hasLon;

  const missingInformationWarnings: string[] = [
    'Site measurements not provided: field slope (%), internal drainage class, measured soil infiltration rate, prevailing wind speed, and water salinity — soil texture alone does not equal measured infiltration.',
    'Existing on-farm irrigation hardware, filtration, and pumping pressure are not recorded; verify farm feasibility before confirming.',
  ];

  if (!hasCoordinates) {
    missingInformationWarnings.push(
      'Field coordinates (latitude/longitude) were omitted; regional geographic context could not be included.'
    );
  }
  if (stageNorm.warning) {
    missingInformationWarnings.push(stageNorm.warning);
  }

  const candidates = IRRIGATION_METHOD_IDS.map((id) =>
    evaluateSingleMethod(id, cropType, stageNorm.faoStage, soilType, areaAcres)
  );

  // Deterministic descending order by heuristic suitability score, preserving canonical ID tie-break
  candidates.sort((a, b) => {
    if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
    return IRRIGATION_METHOD_IDS.indexOf(a.methodId) - IRRIGATION_METHOD_IDS.indexOf(b.methodId);
  });

  const top = candidates[0];
  const second = candidates[1];
  top.tier = 'recommended';

  const evaluatedMethods: MethodEvaluationDetail[] = candidates.map((c, idx) => {
    const ref = IRRIGATION_METHODS_REFERENCE[c.methodId];
    return {
      methodId: c.methodId,
      displayName: ref.displayName,
      category: ref.category,
      suitabilityTier: idx === 0 ? 'recommended' : c.tier,
      reasons: c.reasons,
      limitations: c.limitations,
      waterUseEfficiencyReference: ref.waterUseEfficiencyReference,
      windSensitivity: ref.windSensitivity,
      infiltrationApplicationCharacteristics: ref.infiltrationApplicationCharacteristics,
      infrastructureConsiderations: ref.infrastructureConsiderations,
    };
  });

  const primary = evaluatedMethods[0];
  const alternatives = evaluatedMethods.slice(1);

  let uncertaintyNote: string | null = null;
  if (second && Math.abs(top.rankScore - second.rankScore) <= 6) {
    const closeNames = evaluatedMethods
      .filter((_, idx) => idx > 0 && Math.abs(candidates[idx].rankScore - top.rankScore) <= 6)
      .map((m) => m.displayName);
    uncertaintyNote =
      `Multiple methods are similarly suitable for ${cropType} on ${soilType} (${[primary.displayName, ...closeNames].join(', ')}) because field slope, wind speed, infiltration rate, and installed pump infrastructure are unknown. Review the alternatives and confirm the method matching your field setup.`;
  } else if (!stageNorm.faoStage || !hasCoordinates) {
    uncertaintyNote =
      'Some field metadata (growth stage or coordinates) is missing or unverified; growth-stage adjustments were conservative and suitable alternatives should be reviewed.';
  }

  const provenanceMap = new Map<string, ProvenanceSource>();
  for (const method of evaluatedMethods) {
    for (const p of IRRIGATION_METHODS_REFERENCE[method.methodId].provenance) {
      provenanceMap.set(`${p.sourceName}:${p.publication}:${p.section}`, p);
    }
  }

  const stageSummaryLabel = stageNorm.faoStage
    ? `${stageNorm.faoStage}${stageNorm.resolution === 'alias_normalized' && stageNorm.originalInput ? ` (from '${stageNorm.originalInput}')` : ''}`
    : stageNorm.resolution === 'unknown' && stageNorm.originalInput
      ? `Unverified stage '${stageNorm.originalInput}'`
      : 'Stage unspecified';

  return {
    recommendedMethodId: primary.methodId,
    recommendedDisplayName: primary.displayName,
    summary: `${primary.displayName} is suggested for ${cropType} (${stageSummaryLabel}) on ${soilType} (${areaAcres} acres). This is an advisory recommendation and requires explicit farmer review/confirmation.`,
    reasons: primary.reasons,
    limitations: primary.limitations,
    alternatives,
    evaluatedMethods,
    missingInformationWarnings,
    uncertaintyNote,
    provenance: Array.from(provenanceMap.values()),
    normalizedInputs: {
      cropType,
      cropStageInput: stageNorm.originalInput,
      cropStageResolved: stageNorm.faoStage,
      cropStageResolution: stageNorm.resolution,
      soilType,
      areaAcres: Number(areaAcres.toFixed(2)),
      hasCoordinates,
    },
    advisoryNotice:
      'Advisory recommendation only: Sasyam AI does not assume this method is currently installed on your farm.',
    isRuleBased: true,
  };
}
