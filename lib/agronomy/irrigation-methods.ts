/**
 * Sasyam AI — Agronomic Irrigation Method Reference Knowledge (Phase 2A)
 *
 * Provides published engineering and agronomic reference metadata for the six
 * supported field irrigation methods. Values here are strictly published
 * baselines with explicit provenance and limitations — NEVER site measurements
 * and NEVER a substitute for measured soil infiltration or pump discharge rate.
 */

export const IRRIGATION_METHOD_IDS = [
  'drip',
  'subsurface_drip',
  'sprinkler',
  'micro_sprinkler',
  'furrow',
  'basin_flood',
] as const;

export type IrrigationMethodId = (typeof IRRIGATION_METHOD_IDS)[number];

export type IrrigationMethodCategory =
  | 'micro'
  | 'pressurized_overhead'
  | 'surface_gravity';

export type ReferenceValueStatus =
  | 'published_reference'
  | 'unavailable'
  | 'not_applicable';

export type WindSensitivityLevel = 'negligible' | 'moderate' | 'high';

export interface ProvenanceSource {
  sourceName: string;
  publication: string;
  section: string;
  sourceUrl: string;
  notes: string;
}

export interface WaterUseEfficiencyReference {
  indicativeValuePct: number | null;
  rangeMinPct: number | null;
  rangeMaxPct: number | null;
  unit: '%';
  status: ReferenceValueStatus;
  isPublishedReference: true;
  isFieldMeasurement: false;
  sourceName: string;
  sourceUrl: string;
  assumptions: string[];
  limitations: string[];
}

export interface WindSensitivityReference {
  level: WindSensitivityLevel;
  summary: string;
  maxRecommendedWindSpeedKmh: number | null;
  unit: 'km/h';
  status: ReferenceValueStatus;
  isPublishedReference: true;
  isFieldMeasurement: false;
  sourceName: string;
  sourceUrl: string;
  assumptions: string[];
  limitations: string[];
}

export interface InfiltrationApplicationReference {
  applicationMode:
    | 'point_emitter_surface'
    | 'subsurface_root_zone'
    | 'overhead_droplet_spray'
    | 'localized_low_pressure_spray'
    | 'gravity_channel_furrow'
    | 'impounded_surface_basin';
  soilInfiltrationGuidance: string;
  publishedApplicationRateMmHr: number | null;
  unit: 'mm/hr';
  status: ReferenceValueStatus;
  isPublishedReference: true;
  isFieldMeasurement: false;
  requiresSiteInfiltrationMeasurement: true;
  sourceName: string;
  sourceUrl: string;
  assumptions: string[];
  limitations: string[];
}

export interface CropSuitabilityReference {
  summary: string;
  favorableCropCharacteristics: string[];
  cautions: string[];
  multipleMethodsNote: string;
}

export interface SoilSuitabilityReference {
  summary: string;
  favorableSoilCharacteristics: string[];
  slopeGuidance: string;
  drainageGuidance: string;
  soilTypeIsNotMeasuredInfiltration: true;
}

export interface IrrigationMethodReference {
  id: IrrigationMethodId;
  displayName: string;
  category: IrrigationMethodCategory;
  description: string;
  suitableCropConditions: CropSuitabilityReference;
  suitableSoilConditions: SoilSuitabilityReference;
  advantages: string[];
  limitations: string[];
  waterUseEfficiencyReference: WaterUseEfficiencyReference;
  windSensitivity: WindSensitivityReference;
  infiltrationApplicationCharacteristics: InfiltrationApplicationReference;
  infrastructureConsiderations: string[];
  provenance: ProvenanceSource[];
}

const FAO_MANUAL_5_URL = 'https://www.fao.org/4/s8684e/s8684e00.htm';
const FAO_MANUAL_5_CHOICE_URL = 'https://www.fao.org/4/s8684e/s8684e08.htm';
const FAO_EFFICIENCY_ANNEX_URL = 'https://www.fao.org/4/t7202e/t7202e08.htm';
const USDA_NRCS_EDIR_URL = 'https://directives.sc.egov.usda.gov/';

export const IRRIGATION_METHODS_REFERENCE: Record<
  IrrigationMethodId,
  IrrigationMethodReference
> = {
  drip: {
    id: 'drip',
    displayName: 'Drip Irrigation',
    category: 'micro',
    description:
      'Low-pressure localized water delivery applied slowly drop-by-drop at or near individual plant root zones through emitters along surface laterals.',
    suitableCropConditions: {
      summary:
        'Well suited to widely spaced row crops, horticultural vegetables, orchards, and high-value field crops such as cotton, sugarcane, and tomato; row crops may also succeed under furrow or sprinkler irrigation depending on infrastructure.',
      favorableCropCharacteristics: [
        'Row-planted crops and horticultural crops (e.g., tomato, cotton, sugarcane)',
        'Crops sensitive to wet foliage or foliar fungal diseases',
        'Perennial orchards and trellis crops needing targeted root-zone wetting',
      ],
      cautions: [
        'Closely spaced broadcast cereals (e.g., wheat) require dense lateral spacing, raising per-acre capital cost',
        'Flooded paddy cultivation does not normally match surface drip unless converted to aerobic/alternate wetting management',
      ],
      multipleMethodsNote:
        'A crop can typically be irrigated via multiple methods depending on farm capital, field geometry, and water supply.',
    },
    suitableSoilConditions: {
      summary:
        'Adaptable across almost all mineral soils, and particularly beneficial on coarse sandy soils, shallow/rocky profiles, and steep or uneven slopes where gravity flow fails.',
      favorableSoilCharacteristics: [
        'Sandy and sandy-loam soils with high vertical permeability and low water-holding capacity',
        'Sloping, undulating, or problem soils where land leveling is impractical',
        'Heavy clay/black soils when emitter discharge is matched to low soil intake rates to prevent surface ponding',
      ],
      slopeGuidance:
        'Adaptable to steep or uneven terrain when pressure-compensating emitters and pressure regulation are used (FAO Training Manual No. 5).',
      drainageGuidance:
        'Low localized application volume limits deep percolation and waterlogging when managed within root-zone field capacity.',
      soilTypeIsNotMeasuredInfiltration: true,
    },
    advantages: [
      'High potential field application efficiency by minimizing evaporation, runoff, and deep percolation',
      'Virtually unaffected by ambient wind drift',
      'Keeps plant foliage dry, reducing foliar disease pressure',
      'Supports small, frequent applications suited to low-AWC sandy soils',
    ],
    limitations: [
      'Requires clean filtration and routine flushing to prevent emitter clogging from sediment, algae, or precipitates',
      'Higher upfront pipe, filter, and emitter investment and maintenance skill',
      'Wetted bulb width can restrict lateral root expansion on very coarse sands without appropriate emitter spacing',
    ],
    waterUseEfficiencyReference: {
      indicativeValuePct: 90,
      rangeMinPct: 80,
      rangeMaxPct: 90,
      unit: '%',
      status: 'published_reference',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName:
        'FAO Irrigation Water Management Manual No. 4/5 (Annex I) & USDA NRCS NEH Part 652 / CPS 441',
      sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
      assumptions: [
        'Proper hydraulic manifold design and uniform emitter pressure',
        'Functional filtration and unobstructed emitters',
        'Irrigation dose matched to root-zone storage without prolonged over-application',
      ],
      limitations: [
        'Published reference baseline only, not a measured or guaranteed field outcome',
        'Clogged emitters, line leaks, or excessive run durations lower realized field efficiency',
      ],
    },
    windSensitivity: {
      level: 'negligible',
      summary:
        'Water is discharged directly at the soil surface, making distribution virtually unaffected by wind (FAO Manual No. 5).',
      maxRecommendedWindSpeedKmh: null,
      unit: 'km/h',
      status: 'not_applicable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'FAO Training Manual No. 5: Irrigation Methods (s8684e)',
      sourceUrl: FAO_MANUAL_5_CHOICE_URL,
      assumptions: ['Emitters sit on or just above the soil surface below the canopy wind profile'],
      limitations: ['Wind cutoff threshold does not apply to point-source surface drip emitters'],
    },
    infiltrationApplicationCharacteristics: {
      applicationMode: 'point_emitter_surface',
      soilInfiltrationGuidance:
        'Slow localized discharge must stay below site soil intake capacity around each emitter to prevent localized surface puddling on clay or crusting soils (FAO Manual No. 5).',
      publishedApplicationRateMmHr: null,
      unit: 'mm/hr',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      requiresSiteInfiltrationMeasurement: true,
      sourceName: 'FAO Training Manual No. 5 (s8684e)',
      sourceUrl: FAO_MANUAL_5_URL,
      assumptions: ['Effective depth rate depends on emitter L/hr, emitter spacing, and lateral spacing'],
      limitations: [
        'Soil texture names alone do not establish a field infiltration rate or emitter precipitation rate',
      ],
    },
    infrastructureConsiderations: [
      'Pressurized pump or elevated header tank',
      'Sand media / disc / screen filtration and pressure regulators',
      'Mainline, submain manifolds, flush valves, and drip laterals',
    ],
    provenance: [
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Training Manual No. 5: Irrigation Methods (Brouwer et al., 1988)',
        section: 'Drip Irrigation & Chapter 7: Choosing an Irrigation Method',
        sourceUrl: FAO_MANUAL_5_CHOICE_URL,
        notes: 'Crop, soil, slope, and negligible wind-sensitivity criteria.',
      },
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Annex I: Irrigation Efficiencies',
        section: 'Indicative values of field application efficiency (ea)',
        sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
        notes: 'Indicative drip application efficiency: 90%.',
      },
      {
        sourceName: 'USDA NRCS',
        publication: 'National Engineering Handbook (NEH) Part 652 Irrigation Guide / CPS 441',
        section: 'Microirrigation Application Efficiency Benchmarks',
        sourceUrl: USDA_NRCS_EDIR_URL,
        notes: 'Typical microirrigation design application efficiency range: 80%–90%.',
      },
    ],
  },

  subsurface_drip: {
    id: 'subsurface_drip',
    displayName: 'Subsurface Drip Irrigation',
    category: 'micro',
    description:
      'Microirrigation laterals permanently or semi-permanently buried below the tillage surface to deliver water and nutrients directly within the active root zone.',
    suitableCropConditions: {
      summary:
        'Effective for long-duration row crops, ratoon crops (e.g., sugarcane), deep-rooted perennials, and row crops (e.g., cotton, maize) managed under conservation/minimum tillage; alternative methods remain viable depending on rotation needs.',
      favorableCropCharacteristics: [
        'Multi-season or ratoon row crops (e.g., sugarcane)',
        'High-value row crops (e.g., cotton, maize, soybean) under controlled traffic or minimum tillage',
        'Crops grown where dry soil surface helps suppress weed germination and foliar disease',
      ],
      cautions: [
        'Germination of shallow-seeded crops may require supplemental pre-emergence wetting or shallow burial depth',
        'Deep primary tillage can damage buried drip tape unless lateral depth is mapped and respected',
      ],
      multipleMethodsNote:
        'Suitable row crops can also use surface drip, furrow, or sprinkler irrigation depending on rotation and tillage practices.',
    },
    suitableSoilConditions: {
      summary:
        'Works across uniform loam, clay loam, black soil, and sandy loam profiles where capillary redistribution moves moisture toward active roots; requires adequate drainage to avoid anaerobic zones around buried emitters.',
      favorableSoilCharacteristics: [
        'Medium-textured loams, clay loams, and structured black soils with good lateral capillary redistribution',
        'Sloping or wind-exposed fields where surface ponding or spray drift is problematic',
      ],
      slopeGuidance:
        'Highly adaptable across moderate slopes with pressure-compensating buried emitters (USDA NRCS NEH Part 652).',
      drainageGuidance:
        'Requires good subsoil drainage; poor drainage can create saturated anaerobic pockets near buried emitters or promote back-siphoning soil ingestion if vacuum relief fails.',
      soilTypeIsNotMeasuredInfiltration: true,
    },
    advantages: [
      'Highest potential application efficiency by eliminating direct surface evaporation and wind drift (USDA NRCS NEH Part 652)',
      'Keeps soil surface dry, reducing weed pressure and allowing field operations during irrigation',
      'Reduces surface lateral handling once installed',
    ],
    limitations: [
      'Requires rigorous filtration, air/vacuum relief valves, and root-intrusion prevention',
      'Visual leak or emitter-clogging inspection is harder because laterals are buried',
      'Higher capital cost and vulnerability to rodent or tillage damage',
    ],
    waterUseEfficiencyReference: {
      indicativeValuePct: null,
      rangeMinPct: 85,
      rangeMaxPct: 95,
      unit: '%',
      status: 'published_reference',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'USDA NRCS National Engineering Handbook (NEH) Part 652 Irrigation Guide',
      sourceUrl: USDA_NRCS_EDIR_URL,
      assumptions: [
        'Proper burial depth matched to soil capillarity and crop root zone',
        'Pressure-regulated manifold, vacuum relief, and scheduled pulse/dose control preventing deep percolation',
      ],
      limitations: [
        'Published design range only, not a field measurement',
        'FAO Annex I does not publish a separate single-point indicative % distinct from surface drip (90%)',
        'Over-irrigation below root depth silently reduces actual field efficiency',
      ],
    },
    windSensitivity: {
      level: 'negligible',
      summary:
        'Water is applied completely below the soil surface, eliminating wind drift and airborne spray evaporation (USDA NRCS NEH Part 652).',
      maxRecommendedWindSpeedKmh: null,
      unit: 'km/h',
      status: 'not_applicable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'USDA NRCS National Engineering Handbook (NEH) Part 652',
      sourceUrl: USDA_NRCS_EDIR_URL,
      assumptions: ['Subsurface emission eliminates atmospheric exposure during irrigation'],
      limitations: ['Wind speed threshold does not apply to buried emitters'],
    },
    infiltrationApplicationCharacteristics: {
      applicationMode: 'subsurface_root_zone',
      soilInfiltrationGuidance:
        'Discharges directly inside soil matrix; excessive emitter discharge on low-permeability clay or compacted layers can cause surfacing ("chimneying") or sub-surface waterlogging.',
      publishedApplicationRateMmHr: null,
      unit: 'mm/hr',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      requiresSiteInfiltrationMeasurement: true,
      sourceName: 'USDA NRCS NEH Part 652 / CPS 441',
      sourceUrl: USDA_NRCS_EDIR_URL,
      assumptions: ['System rate depends on buried emitter flow, depth, and line spacing'],
      limitations: [
        'Subsurface hydraulic redistribution depends on site soil structure and compaction, not texture label alone',
      ],
    },
    infrastructureConsiderations: [
      'High-grade media/disc filtration and chemical injection ports against root intrusion',
      'Air release and vacuum-breaker valves at manifold high points',
      'Pressurized pumping unit and underground submain/flush headers',
    ],
    provenance: [
      {
        sourceName: 'USDA NRCS',
        publication: 'National Engineering Handbook (NEH) Part 652 Irrigation Guide / CPS 441',
        section: 'Subsurface Drip Irrigation (SDI) Application Efficiency',
        sourceUrl: USDA_NRCS_EDIR_URL,
        notes: 'Typical SDI design application efficiency range: 85%–95%.',
      },
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Manual No. 4/5 Annex I',
        section: 'Field Application Efficiency (Microirrigation context)',
        sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
        notes: 'References pressurized microirrigation losses; SDI range drawn from USDA NRCS NEH Part 652.',
      },
    ],
  },

  sprinkler: {
    id: 'sprinkler',
    displayName: 'Sprinkler Irrigation',
    category: 'pressurized_overhead',
    description:
      'Pressurized piped distribution that sprays water overhead through nozzles into the air so droplets fall onto crop and soil similarly to rainfall.',
    suitableCropConditions: {
      summary:
        'Suitable for most closely spaced field crops, cereals, pulses, oilseeds, and vegetables (e.g., wheat, groundnut, soybean, maize); most of these crops can alternatively use surface or micro systems.',
      favorableCropCharacteristics: [
        'Close-growing cereals, legumes, and oilseeds (e.g., wheat, groundnut, soybean, maize)',
        'Crops benefitting from uniform full-area wetting across dense plant stands',
      ],
      cautions: [
        'Overhead canopy wetting can heighten fungal leaf disease risk on susceptible crops (e.g., tomato) under humid conditions',
        'Saline irrigation water can cause leaf scorch when sprayed onto foliage',
      ],
      multipleMethodsNote:
        'Close-row crops often adapt well to sprinklers, micro-sprinklers, or level border/furrow systems depending on soil and wind conditions.',
    },
    suitableSoilConditions: {
      summary:
        'Best suited to sandy and coarse soils with high infiltration rates where gravity surface methods lose excessive water to deep percolation, and adaptable to rolling or undulating terrain (FAO Manual No. 5).',
      favorableSoilCharacteristics: [
        'Sandy and sandy-loam soils with high intake capacity',
        'Rolling or uneven topography where land leveling is costly or exposes subsoil',
      ],
      slopeGuidance:
        'Adaptable to moderate and rolling slopes without extensive land grading, provided application rate stays below soil intake rate to prevent runoff (FAO Manual No. 5).',
      drainageGuidance:
        'Well-suited to soils with moderate to rapid internal drainage; on heavy clay soils, droplet impact and high application rates can cause crusting and runoff.',
      soilTypeIsNotMeasuredInfiltration: true,
    },
    advantages: [
      'Avoids land leveling required by gravity basin or furrow irrigation',
      'Effective on permeable sandy soils where surface advance is too slow',
      'Flexible coverage across closely spaced crops and crop rotations',
    ],
    limitations: [
      'Highly sensitive to wind speed, causing spray drift, uneven uniformity, and dry patches (FAO Manual No. 5)',
      'Higher daytime droplet evaporation and canopy interception losses in hot/windy weather',
      'Requires higher pumping pressure (energy cost) than gravity or low-pressure drip',
    ],
    waterUseEfficiencyReference: {
      indicativeValuePct: 75,
      rangeMinPct: 70,
      rangeMaxPct: 85,
      unit: '%',
      status: 'published_reference',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName:
        'FAO Training Manual No. 4/5 (Annex I) & USDA NRCS National Engineering Handbook Part 652',
      sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
      assumptions: [
        'Nozzle pressure and riser spacing matched to design specification',
        'Irrigated during calm or low-evaporation periods to curb wind drift and evaporation',
      ],
      limitations: [
        'Published reference baseline only, not a field measurement',
        'Hot, windy daytime operation can push efficiency below 70% (USDA NRCS NEH Part 652)',
      ],
    },
    windSensitivity: {
      level: 'high',
      summary:
        'High winds disrupt spray trajectories, degrade distribution uniformity, and increase drift and droplet evaporation losses; FAO Manual No. 5 advises against irrigating under strong winds.',
      maxRecommendedWindSpeedKmh: null,
      unit: 'km/h',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'FAO Training Manual No. 5 (s8684e) & USDA NRCS NEH Part 652',
      sourceUrl: FAO_MANUAL_5_CHOICE_URL,
      assumptions: [
        'Uniformity degradation depends on sprinkler spacing, nozzle diameter, trajectory angle, and operating pressure',
      ],
      limitations: [
        'No single universal numeric km/h wind threshold is assumed without hardware nozzle/spacing specifications',
      ],
    },
    infiltrationApplicationCharacteristics: {
      applicationMode: 'overhead_droplet_spray',
      soilInfiltrationGuidance:
        'Application intensity must stay below site soil infiltration rate to avoid surface sealing, ponding, and slope runoff, especially on clay or black soils (FAO Manual No. 5).',
      publishedApplicationRateMmHr: null,
      unit: 'mm/hr',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      requiresSiteInfiltrationMeasurement: true,
      sourceName: 'FAO Training Manual No. 5 (s8684e)',
      sourceUrl: FAO_MANUAL_5_URL,
      assumptions: ['Mean precipitation rate depends on sprinkler nozzle flow and lateral/sprinkler spacing'],
      limitations: [
        'Requires field nozzle specifications and measured infiltration testing to verify runoff safety',
      ],
    },
    infrastructureConsiderations: [
      'Higher-head pressurized pump and power supply',
      'Portable/solid-set aluminum or HDPE pipes, risers, and impact/rotary nozzles',
      'Coarse sediment screening to avoid nozzle wear/plugging',
    ],
    provenance: [
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Manual No. 5 (Brouwer et al., 1988)',
        section: 'Sprinkler Irrigation & Chapter 7 Selection Criteria',
        sourceUrl: FAO_MANUAL_5_CHOICE_URL,
        notes: 'High wind vulnerability, sandy soil suitability, and slope adaptability.',
      },
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Annex I',
        section: 'Indicative field application efficiency',
        sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
        notes: 'Indicative sprinkler application efficiency: 75%.',
      },
      {
        sourceName: 'USDA NRCS',
        publication: 'National Engineering Handbook (NEH) Part 652 Irrigation Guide',
        section: 'Sprinkler Systems Efficiency Benchmarks',
        sourceUrl: USDA_NRCS_EDIR_URL,
        notes: 'Typical sprinkler range: 70%–85% depending on climate and nozzle package.',
      },
    ],
  },

  micro_sprinkler: {
    id: 'micro_sprinkler',
    displayName: 'Micro-Sprinkler Irrigation',
    category: 'micro',
    description:
      'Low-pressure, small-radius spray heads delivering fine droplets close to the soil surface over a localized root zone without full-field overhead trajectory.',
    suitableCropConditions: {
      summary:
        'Suited to wider-spaced row crops, orchards, and shallow-rooted vegetables/legumes needing broader root-zone wetting than point drip emitters while still limiting full-canopy wetting.',
      favorableCropCharacteristics: [
        'Orchard trees, vineyards, and wide-spaced row crops requiring a broader wetted soil volume than drip',
        'Crops on coarse soils where point drip produces an overly narrow wetting bulb',
      ],
      cautions: [
        'Dense low-lying foliage can intercept spray patterns if stake height and throw radius are mismatched',
        'Open-air low-level droplets still experience more evaporation than surface/subsurface drip',
      ],
      multipleMethodsNote:
        'Crops suited to micro-sprinklers frequently also perform well under surface drip or standard sprinkler setups.',
    },
    suitableSoilConditions: {
      summary:
        'Particularly helpful on sandy and sandy-loam soils needing wider lateral wetting than point emitters, and adaptable to sloping or uneven ground (USDA NRCS NEH Part 652).',
      favorableSoilCharacteristics: [
        'Coarse sandy and sandy-loam soils with poor lateral capillary spread',
        'Sloping or undulating fields unsuitable for surface flooding',
      ],
      slopeGuidance:
        'Adaptable to uneven and sloping plots with pressure-regulated emitters and stakes.',
      drainageGuidance:
        'Low localized precipitation rate limits deep drainage compared with flood or high-volume overhead sprinklers.',
      soilTypeIsNotMeasuredInfiltration: true,
    },
    advantages: [
      'Creates a wider horizontal wetted zone than point-source drip emitters on coarse sands',
      'Lower operating pressure and reduced wind drift compared to conventional overhead impact sprinklers (USDA NRCS NEH Part 652)',
      'Less susceptible to complete clogging than very small drip orifices, though filtration remains essential',
    ],
    limitations: [
      'Greater soil-surface evaporation and low-level wind sensitivity than drip or subsurface drip',
      'Stakes and micro-tubing can interfere with inter-row mechanical weeding or harvesting',
      'Requires reliable filtration and routine inspection of spinning/static deflectors',
    ],
    waterUseEfficiencyReference: {
      indicativeValuePct: null,
      rangeMinPct: 80,
      rangeMaxPct: 90,
      unit: '%',
      status: 'published_reference',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'USDA NRCS National Engineering Handbook (NEH) Part 652 Irrigation Guide',
      sourceUrl: USDA_NRCS_EDIR_URL,
      assumptions: [
        'Low-pressure localized spray beneath or near crop canopy',
        'Proper stake spacing and scheduled runtime matched to soil root-zone storage',
      ],
      limitations: [
        'Published design range only, not a field measurement',
        'FAO Annex I does not publish a separate micro-sprinkler value distinct from drip (90%) and sprinkler (75%)',
      ],
    },
    windSensitivity: {
      level: 'moderate',
      summary:
        'Low throw height avoids broad-scale high-trajectory drift common to full-coverage sprinklers, though fine low-pressure droplets remain moderately affected by strong winds (USDA NRCS NEH Part 652).',
      maxRecommendedWindSpeedKmh: null,
      unit: 'km/h',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'USDA NRCS National Engineering Handbook (NEH) Part 652',
      sourceUrl: USDA_NRCS_EDIR_URL,
      assumptions: ['Lower droplet trajectory near soil surface reduces wind exposure relative to tall risers'],
      limitations: ['Exact wind-speed limits vary with nozzle orifice, operating pressure, and canopy shelter'],
    },
    infiltrationApplicationCharacteristics: {
      applicationMode: 'localized_low_pressure_spray',
      soilInfiltrationGuidance:
        'Distributes water over a larger wetted circle than a drip emitter, easing infiltration load on finer soils while preserving lateral distribution on sands.',
      publishedApplicationRateMmHr: null,
      unit: 'mm/hr',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      requiresSiteInfiltrationMeasurement: true,
      sourceName: 'USDA NRCS National Engineering Handbook (NEH) Part 652',
      sourceUrl: USDA_NRCS_EDIR_URL,
      assumptions: ['Local application rate equals emitter discharge divided by wetted pattern area'],
      limitations: ['Actual application intensity must be verified against site soil intake characteristics'],
    },
    infrastructureConsiderations: [
      'Low-pressure pump and pressure regulation',
      'Screen/disc filtration (~80–120 mesh equivalent depending on nozzle size)',
      'Lateral poly tubing, riser stakes, and micro-spray heads',
    ],
    provenance: [
      {
        sourceName: 'USDA NRCS',
        publication: 'National Engineering Handbook (NEH) Part 652 Irrigation Guide / CPS 441',
        section: 'Micro-Sprinkler (Micro-Spray) Design Efficiency & Characteristics',
        sourceUrl: USDA_NRCS_EDIR_URL,
        notes: 'Typical micro-sprinkler application efficiency range: 80%–90%, reduced drift vs overhead.',
      },
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Manual No. 5 (s8684e)',
        section: 'Localized vs Overhead Pressurized Irrigation Concepts',
        sourceUrl: FAO_MANUAL_5_CHOICE_URL,
        notes: 'Supports qualitative comparison between localized low-pressure wetting and overhead sprinklers.',
      },
    ],
  },

  furrow: {
    id: 'furrow',
    displayName: 'Furrow Irrigation',
    category: 'surface_gravity',
    description:
      'Gravity-fed surface method conveying water down small parallel channels (furrows) between crop ridges so water infiltrates laterally and vertically without submerging the crop crown.',
    suitableCropConditions: {
      summary:
        'Well suited to row crops planted on ridges or beds (e.g., cotton, sugarcane, maize, tomato, groundnut) that cannot tolerate standing surface water around crowns; many row crops can also use drip or sprinkler.',
      favorableCropCharacteristics: [
        'Row crops grown on ridges/beds (e.g., sugarcane, cotton, maize, soybean, groundnut)',
        'Crops sensitive to ponding/collar rot if flooded across the entire basin',
      ],
      cautions: [
        'Not suited to broadcast/flooded crops like lowland paddy requiring continuous standing water',
        'Over-irrigation at field head causes leaching/waterlogging while tail ends may under-irrigate',
      ],
      multipleMethodsNote:
        'Row crops suited to furrows are commonly viable under drip, subsurface drip, or sprinkler irrigation when pressurized supply is available.',
    },
    suitableSoilConditions: {
      summary:
        'Suited to most medium- and moderately fine-textured soils (loam, clay loam, sandy loam, structured black soil), but unsuited to coarse sands (excess vertical seepage, poor lateral spread) and problematic on severe cracking clays (FAO Manual No. 5).',
      favorableSoilCharacteristics: [
        'Loamy, clay-loam, and moderately permeable soils supporting both vertical and lateral wetting',
        'Uniformly graded fields allowing steady advance along furrow length',
      ],
      slopeGuidance:
        'Best on gentle, uniform slopes (typically < 2–3% general surface range in FAO Manual No. 5); contour furrows can adapt moderate slopes, whereas steep slopes risk erosion and dead-flat slopes drain poorly.',
      drainageGuidance:
        'Requires tailwater drainage provision and avoidance of prolonged head-end ponding in slow-draining clays.',
      soilTypeIsNotMeasuredInfiltration: true,
    },
    advantages: [
      'Lower capital investment and no high-pressure pumping requirement when gravity head is available',
      'Keeps plant stems/crowns drier than basin flooding while wetting root zones',
      'Unaffected by ambient wind speed (FAO Manual No. 5)',
    ],
    limitations: [
      'Lower field application efficiency due to deep percolation at the furrow head and tailwater runoff (FAO Manual No. 5, USDA NRCS NEH Part 652)',
      'Unsuitable on coarse sandy soils or ungraded steep/undulating land',
      'Higher manual labor needed for furrow shaping, siphon/gated-pipe control, and stream cutback',
    ],
    waterUseEfficiencyReference: {
      indicativeValuePct: 60,
      rangeMinPct: 50,
      rangeMaxPct: 70,
      unit: '%',
      status: 'published_reference',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName:
        'FAO Training Manual No. 4/5 (Annex I) & USDA NRCS National Engineering Handbook Part 652',
      sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
      assumptions: [
        'Standard gravity furrow system without automated tailwater reuse',
        'Furrow length and inflow stream sized to soil intake rate and field slope',
      ],
      limitations: [
        'Published reference baseline only, not a field measurement',
        'Poorly graded furrows or oversized stream flows yield lower realized efficiency',
      ],
    },
    windSensitivity: {
      level: 'negligible',
      summary:
        'Gravity-driven channel flow along the soil surface is unaffected by wind (FAO Manual No. 5).',
      maxRecommendedWindSpeedKmh: null,
      unit: 'km/h',
      status: 'not_applicable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'FAO Training Manual No. 5 (s8684e)',
      sourceUrl: FAO_MANUAL_5_CHOICE_URL,
      assumptions: ['Surface gravity channel conveyance avoids airborne droplet dispersion'],
      limitations: ['Wind speed threshold does not apply to furrow irrigation'],
    },
    infiltrationApplicationCharacteristics: {
      applicationMode: 'gravity_channel_furrow',
      soilInfiltrationGuidance:
        'Relies on intake opportunity time along furrow length; coarse sands absorb vertically too fast for advance, while very tight clays require long contact time and runoff control (FAO Manual No. 5).',
      publishedApplicationRateMmHr: null,
      unit: 'mm/hr',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      requiresSiteInfiltrationMeasurement: true,
      sourceName: 'FAO Training Manual No. 5 (s8684e) & USDA NRCS NEH Part 652',
      sourceUrl: FAO_MANUAL_5_URL,
      assumptions: ['Intake rate varies strongly with furrow stream size, wetted perimeter, and advance time'],
      limitations: [
        'Requires field advance/recession or infiltrometer measurements rather than soil texture name alone',
      ],
    },
    infrastructureConsiderations: [
      'Field grading, ridge/furrow ridger implements, and head ditch or gated pipe',
      'Siphons, spiles, or bund checks for stream division',
      'Tailwater drainage ditch (and optional tailwater recovery pit)',
    ],
    provenance: [
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Manual No. 5 (Brouwer et al., 1988)',
        section: 'Furrow Irrigation & Chapter 7 Natural Conditions',
        sourceUrl: FAO_MANUAL_5_CHOICE_URL,
        notes: 'Row crop suitability, exclusion of coarse sands/steep slopes, negligible wind effect.',
      },
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Annex I',
        section: 'Indicative field application efficiency',
        sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
        notes: 'Indicative surface irrigation efficiency: 60%.',
      },
      {
        sourceName: 'USDA NRCS',
        publication: 'National Engineering Handbook (NEH) Part 652 Irrigation Guide',
        section: 'Furrow Irrigation Application Efficiency',
        sourceUrl: USDA_NRCS_EDIR_URL,
        notes: 'Typical furrow application efficiency range: 50%–70%.',
      },
    ],
  },

  basin_flood: {
    id: 'basin_flood',
    displayName: 'Basin/Flood Irrigation',
    category: 'surface_gravity',
    description:
      'Gravity surface method delivering a large stream quickly onto flat, bund-enclosed basins so water ponds temporarily and infiltrates evenly across the plot.',
    suitableCropConditions: {
      summary:
        'Particularly suited to crops tolerating standing water for 12–24+ hours (such as lowland paddy rice), tree orchards in ring basins, and close-growing cereals on very flat clay/loam soils (FAO Manual No. 5).',
      favorableCropCharacteristics: [
        'Flood-tolerant crops such as paddy rice',
        'Orchards (individual tree basins) and closely spaced cereals on level clay/loam soils',
      ],
      cautions: [
        'Unsuitable for crops sensitive to wet collars or waterlogging (e.g., tomato, cotton, groundnut on slow-draining clays)',
        'Crust-forming soils can hinder seedling emergence if basin surface is flooded after planting',
      ],
      multipleMethodsNote:
        'Non-ponded crops such as wheat or maize can use basin, furrow, or sprinkler irrigation on well-drained level land.',
    },
    suitableSoilConditions: {
      summary:
        'Best suited to clay, clay-loam, and black soils with moderate-to-low infiltration rates on very flat, level plots; unsuitable on high-permeability sandy soils due to excessive percolation (FAO Manual No. 5).',
      favorableSoilCharacteristics: [
        'Clay, clay-loam, and black soils with low vertical intake rates',
        'Flat, laser-leveled or terraced plots allowing rapid uniform sheet coverage',
      ],
      slopeGuidance:
        'Requires flat or terraced, precision-leveled land (near 0% slope; general surface threshold < 2–3% in FAO Manual No. 5 requires terracing/bunds).',
      drainageGuidance:
        'Requires surface drainage outlets to remove excess storm or ponded water for non-aquatic crops.',
      soilTypeIsNotMeasuredInfiltration: true,
    },
    advantages: [
      'Minimal pressurized equipment needed; operates with low-head gravity or high-flow delivery',
      'Eliminates surface runoff losses when bunds hold water within leveled basins (USDA NRCS NEH Part 652)',
      'Unaffected by wind drift',
    ],
    limitations: [
      'Strict requirement for flat/level topography and sturdy earthen bunds',
      'High deep percolation losses on permeable sandy or un-leveled soils',
      'Can cause root hypoxia/waterlogging in sensitive crops if soil drains slowly',
    ],
    waterUseEfficiencyReference: {
      indicativeValuePct: 60,
      rangeMinPct: 60,
      rangeMaxPct: 80,
      unit: '%',
      status: 'published_reference',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName:
        'FAO Training Manual No. 4/5 (Annex I) & USDA NRCS National Engineering Handbook Part 652',
      sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
      assumptions: [
        'FAO 60% reflects typical un-leveled surface basin/flood conditions; upper 80% NRCS range reflects precision laser-leveled basins with rapid inflow',
      ],
      limitations: [
        'Published reference baseline only, not a field measurement',
        'Permeable soils or slow inflow streams result in lower efficiency',
      ],
    },
    windSensitivity: {
      level: 'negligible',
      summary:
        'Impounded basin water spreads across the soil surface under gravity without airborne spraying, making application unaffected by wind (FAO Manual No. 5).',
      maxRecommendedWindSpeedKmh: null,
      unit: 'km/h',
      status: 'not_applicable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      sourceName: 'FAO Training Manual No. 5 (s8684e)',
      sourceUrl: FAO_MANUAL_5_CHOICE_URL,
      assumptions: ['Basin ponding operates directly on the soil surface'],
      limitations: ['Wind threshold does not apply to gravity basin distribution'],
    },
    infiltrationApplicationCharacteristics: {
      applicationMode: 'impounded_surface_basin',
      soilInfiltrationGuidance:
        'Requires high inflow stream relative to soil intake rate so water advances across the entire basin quickly before deep percolation dominates at the inlet (FAO Manual No. 5).',
      publishedApplicationRateMmHr: null,
      unit: 'mm/hr',
      status: 'unavailable',
      isPublishedReference: true,
      isFieldMeasurement: false,
      requiresSiteInfiltrationMeasurement: true,
      sourceName: 'FAO Training Manual No. 5 (s8684e) & USDA NRCS NEH Part 652',
      sourceUrl: FAO_MANUAL_5_URL,
      assumptions: ['Basin intake depth depends on inflow rate, basin area, leveling precision, and soil intake curve'],
      limitations: [
        'Requires site soil intake testing and basin inflow measurements rather than soil texture name alone',
      ],
    },
    infrastructureConsiderations: [
      'Precision land leveling or contour terracing',
      'Compacted earthen bunds/dikes and field turnouts',
      'High-capacity supply channel/pipe and excess surface drainage outlet',
    ],
    provenance: [
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Manual No. 5 (Brouwer et al., 1988)',
        section: 'Basin Irrigation & Chapter 7 Selection Criteria',
        sourceUrl: FAO_MANUAL_5_CHOICE_URL,
        notes: 'Flat land, heavy clay/loam soils, standing-water crop suitability (e.g., paddy), negligible wind effect.',
      },
      {
        sourceName: 'FAO',
        publication: 'Irrigation Water Management Annex I',
        section: 'Indicative field application efficiency',
        sourceUrl: FAO_EFFICIENCY_ANNEX_URL,
        notes: 'Indicative surface irrigation efficiency: 60%.',
      },
      {
        sourceName: 'USDA NRCS',
        publication: 'National Engineering Handbook (NEH) Part 652 Irrigation Guide',
        section: 'Level Basin Irrigation Application Efficiency',
        sourceUrl: USDA_NRCS_EDIR_URL,
        notes: 'Typical level-basin design application efficiency range: 60%–80%.',
      },
    ],
  },
};

export function isValidIrrigationMethodId(value: unknown): value is IrrigationMethodId {
  return typeof value === 'string' && (IRRIGATION_METHOD_IDS as readonly string[]).includes(value);
}

export function getIrrigationMethodReference(
  methodId: string | null | undefined
): IrrigationMethodReference | null {
  if (!methodId) return null;
  const normalized = methodId.trim().toLowerCase();
  return isValidIrrigationMethodId(normalized) ? IRRIGATION_METHODS_REFERENCE[normalized] : null;
}

export function listIrrigationMethodReferences(): IrrigationMethodReference[] {
  return IRRIGATION_METHOD_IDS.map((id) => IRRIGATION_METHODS_REFERENCE[id]);
}
