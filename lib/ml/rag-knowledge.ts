/**
 * Sasyam AI — Agronomic Knowledge Base & Retrieval-Augmented Generation (RAG) Engine
 * 
 * Grounds LLM copilot responses in verified agricultural-extension material:
 * 1. Indian Council of Agricultural Research (ICAR) packages of practices
 * 2. State Agricultural University Extension Guides (UAS Dharwad, TNAU, MPKV, PAU)
 * 3. Crop-specific critical irrigation stages, pest/disease thresholds, and bio-controls
 * 4. Strict out-of-domain detection with honest "I don't have reliable information on that" fallbacks
 */

import { Language } from '../i18n';

export interface KnowledgeDocument {
  id: string;
  crop: string;
  category: 'IRRIGATION_STAGES' | 'DISEASE_PEST_MANAGEMENT' | 'SOIL_FERTILITY' | 'WEATHER_RAIN_SKIP' | 'PUMP_HYDRAULICS';
  title: string;
  source: string; // e.g. "ICAR-IISR Sugarcane Advisory Bulletin", "UAS Dharwad Cotton Guidelines"
  keywords: string[];
  contentEn: string;
  contentHi: string;
  contentKn: string;
}

export interface RagRetrievalResult {
  query: string;
  matchedDocs: KnowledgeDocument[];
  topRelevanceScore: number;
  isOutOfDomain: boolean;
  groundingContextText: string;
  fallbackRefusal?: string;
}

// -----------------------------------------------------------------------------
// Curated Extension Knowledge Repository
// -----------------------------------------------------------------------------
export const AGRONOMIC_KNOWLEDGE_BASE: KnowledgeDocument[] = [
  // 1. Sugarcane
  {
    id: 'sugarcane-irrigation-stages',
    crop: 'Sugarcane',
    category: 'IRRIGATION_STAGES',
    title: 'Critical Irrigation Windows & Water Requirements in Sugarcane',
    source: 'ICAR-Indian Institute of Sugarcane Research (IISR) Technical Bulletin',
    keywords: ['sugarcane', 'irrigation', 'formative', 'grand growth', 'water requirement', 'schedule', 'drip', 'गन्ना', 'सिंचाई', 'कಬ್ಬು'],
    contentEn:
      'Total water requirement for Sugarcane is 1500 to 2500 mm over 12 months. The Formative Stage (60 to 130 days after planting) is the single most critical moisture-sensitive phase where tillering and leaf area expand. Moisture deficit during formative stage reduces cane yield by up to 40%. The Grand Growth stage (130-250 DAP) requires regular intervals of 7-10 days in black soils and 5-7 days in lighter soils. Avoid water stagnation to prevent root asphyxiation and early red rot proliferation.',
    contentHi:
      'गन्ने के लिए 12 महीने में कुल 1500 से 2500 मिमी पानी की आवश्यकता होती है। रोपाई के 60 से 130 दिन बाद की फॉर्मेटिव (शुरुआती कल्ले फूटने की) अवस्था सबसे संवेदनशील होती है। इस समय पानी की कमी से पैदावार में 40% तक गिरावट आती है। इसके बाद ग्रैंड ग्रोथ अवस्था (130-250 दिन) में काली मिट्टी में 7-10 दिन और हल्की मिट्टी में 5-7 दिन के अंतर पर सिंचाई करें। जलभराव से बचें ताकि जड़ सड़न और लाल सड़न (Red Rot) न फैले।',
    contentKn:
      'ಕಬ್ಬಿನ ಬೆಳೆಗೆ 12 ತಿಂಗಳಲ್ಲಿ ಒಟ್ಟು 1500 ರಿಂದ 2500 ಮಿಮೀ ನೀರಿನ ಅಗತ್ಯವಿರುತ್ತದೆ. ನಾಟಿ ಮಾಡಿದ 60 ರಿಂದ 130 ದಿನಗಳವರೆಗಿನ ಚಿಗುರೊಡೆಯುವ ಹಂತವು (ಫಾರ್ಮೇಟಿವ್ ಹಂತ) ಅತ್ಯಂತ ಸೂಕ್ಷ್ಮವಾಗಿದೆ. ಈ ಹಂತದಲ್ಲಿ ನೀರಿನ ಕೊರತೆಯಾದರೆ ಇಳುವರಿ 40% ವರೆಗೆ ಕಡಿಮೆಯಾಗುತ್ತದೆ. ನಂತರದ ಬೆಳವಣಿಗೆಯ ಹಂತದಲ್ಲಿ (130-250 ದಿನಗಳು) ಕಪ್ಪು ಮಣ್ಣಿನಲ್ಲಿ 7-10 ದಿನಗಳಿಗೊಮ್ಮೆ ನೀರು ಹಾಯಿಸಿ. ಬೇರು ಕೊಳೆತ ಮತ್ತು ಕೆಂಪು ಕೊಳೆ ರೋಗ ತಡೆಗಟ್ಟಲು ನೀರು ನಿಲ್ಲದಂತೆ ನೋಡಿಕೊಳ್ಳಿ.',
  },
  {
    id: 'sugarcane-red-rot-management',
    crop: 'Sugarcane',
    category: 'DISEASE_PEST_MANAGEMENT',
    title: 'Sugarcane Red Rot (Colletotrichum falcatum) Identification & Cultural Control',
    source: 'ICAR-Sugarcane Breeding Institute (SBI) Disease Advisory',
    keywords: ['sugarcane', 'red rot', 'fungal', 'yellowing', 'midrib', 'trichoderma', 'लाल सड़न', 'कಬ್ಬಿನ ಕೆಂಪು ಕೊಳೆ'],
    contentEn:
      'Sugarcane Red Rot exhibits third/fourth leaf yellowing and withering, midrib blood-red lesions with white cross-bands, and hollowed stalks smelling of alcohol. Pathogen spreads through infected seed-setts and flood irrigation water. Control: Do not use infected setts; treat setts with carbendazim 0.1% or hot water at 52°C for 30 min. Incorporate Trichoderma viride @ 2.5 kg/acre with 500 kg farmyard manure into the root zone.',
    contentHi:
      'गन्ने का लाल सड़न (Red Rot) रोग: तीसरी/चौथी पत्ती सूखने लगती है, पत्ती की मुख्य नस पर लाल धब्बे पड़ जाते हैं और तना चीरने पर शराब जैसी गंध आती है। यह रोग संक्रमित बीज और खेत में पानी बहने से फैलता है। रोकथाम: स्वस्थ बीज का चयन करें, बुवाई से पहले बीजों को 52°C गर्म पानी में 30 मिनट या कार्बेन्डाजिम (0.1%) से उपचारित करें। ट्राइकोडर्मा विरिडी (2.5 किग्रा/एकड़) को गोबर की खाद में मिलाकर खेत में डालें।',
    contentKn:
      'ಕಬ್ಬಿನ ಕೆಂಪು ಕೊಳೆ ರೋಗ (Red Rot): ಮೂರನೇ ಅಥವಾ ನಾಲ್ಕನೇ ಎಲೆ ಹಳದಿಯಾಗಿ ಒಣಗುವುದು, ಎಲೆಯ ಮಧ್ಯ ನರದಲ್ಲಿ ಕೆಂಪು ಪಟ್ಟಿಗಳು ಕಾಣಿಸಿಕೊಳ್ಳುವುದು ಮತ್ತು ಕಾಂಡವನ್ನು ಸೀಳಿದಾಗ ಆಲ್ಕೋಹಾಲ್ ವಾಸನೆ ಬರುವುದು ಇದರ ಲಕ್ಷಣ. ರೋಗ ನಿಯಂತ್ರಣ: ರೋಗರಹಿತ ಬಿತ್ತನೆ ಕಬ್ಬು ಬಳಸಿ; 52°C ಬಿಸಿ ನೀರಿನಲ್ಲಿ 30 ನಿಮಿಷ ಸಂಸ್ಕರಿಸಿ. ಟ್ರೈಕೋಡರ್ಮಾ ವಿರಿಡಿ (2.5 ಕೆಜಿ/ಎಕರೆ) ಕೊಟ್ಟಿಗೆ ಗೊಬ್ಬರದೊಂದಿಗೆ ಸೇರಿಸಿ ಮಣ್ಣಿಗೆ ಹಾಕಿ.',
  },

  // 2. Cotton
  {
    id: 'cotton-irrigation-critical-phases',
    crop: 'Cotton',
    category: 'IRRIGATION_STAGES',
    title: 'Cotton Diurnal Irrigation & Water Stress Thresholds',
    source: 'ICAR-Central Institute for Cotton Research (CICR) Bulletin',
    keywords: ['cotton', 'squaring', 'flowering', 'boll', 'irrigation', 'black soil', 'waterlogging', 'कपास', 'हತ್ತಿ'],
    contentEn:
      'Cotton requires 600-800 mm water. The critical water-sensitive phases are Squaring (40-60 DAS), Peak Flowering (70-90 DAS), and Early Boll Development (90-120 DAS). Moisture stress at flowering causes massive square and boll dropping. However, excessive irrigation or waterlogging in heavy Black Clay (Vertisols) causes square rot and root hypoxia. Drip irrigation scheduled in alternate furrows or early morning hours saves 35-40% water.',
    contentHi:
      'कपास को कुल 600-800 मिमी पानी की आवश्यकता होती है। सबसे संवेदनशील अवस्थाएं हैं: फूल कली (स्क्वायरिंग: 40-60 दिन), पूर्ण फूल खिलना (70-90 दिन) और टिंडे का विकास (90-120 दिन)। फूल खिलते समय पानी की कमी होने से फूल और टिंडे गिरने लगते हैं। लेकिन काली मिट्टी में ज्यादा जलभराव से जड़ें घुट जाती हैं। ड्रिप से सुबह के समय सिंचाई करने से 35-40% पानी की बचत होती है।',
    contentKn:
      'ಹತ್ತಿ ಬೆಳೆಗೆ 600-800 ಮಿಮೀ ನೀರಿನ ಅವಶ್ಯಕತೆಯಿದೆ. ಹೂ ಮೊಗ್ಗು ಬಿಡುವ ಹಂತ (40-60 ದಿನ), ಪೂರ್ಣ ಹೂ ಬಿಡುವ ಹಂತ (70-90 ದಿನ) ಮತ್ತು ಕಾಯಿ ಕಟ್ಟುವ ಹಂತ (90-120 ದಿನ) ನಿರ್ಣಾಯಕವಾಗಿವೆ. ಹೂ ಬಿಡುವಾಗ ನೀರಿನ ಕೊರತೆಯಾದರೆ ಕಾಯಿ ಉದುರುತ್ತವೆ. ಆದರೆ ಕಪ್ಪು ಮಣ್ಣಿನಲ್ಲಿ ನೀರು ನಿಂತರೆ ಬೇರು ಉಸಿರುಗಟ್ಟುತ್ತದೆ. ಮುಂಜಾನೆ ಹನಿ ನೀರಾವರಿ ನೀಡುವುದರಿಂದ 35-40% ನೀರು ಉಳಿತಾಯವಾಗುತ್ತದೆ.',
  },
  {
    id: 'cotton-foliar-diseases-leaf-curl',
    crop: 'Cotton',
    category: 'DISEASE_PEST_MANAGEMENT',
    title: 'Cotton Alternaria Blight & Sucking Pest Management',
    source: 'UAS Dharwad University of Agricultural Sciences Extension Guide',
    keywords: ['cotton', 'alternaria', 'blight', 'whitefly', 'leaf curl', 'aphid', 'कपास रोग', 'हತ್ತಿ ರೋಗ'],
    contentEn:
      'Alternaria Leaf Blight produces brown circular target-like spots and occurs when canopy humidity exceeds 75%. Sucking pests (Aphids, Jassids, Whiteflies) thrive in hot, dry intervals (>33°C, <50% RH) causing downward or upward leaf curling. Management: Install 10 yellow sticky traps/acre for whiteflies. Spray Neem Seed Kernel Extract (NSKE 5%) or Bacillus subtilis for early foliar blight.',
    contentHi:
      'अल्टरनेरिया पत्ती झुलसा (Alternaria Blight) में गोल भूरे छल्लेदार धब्बे बनते हैं, जो 75% से अधिक आर्द्रता में फैलते हैं। रस चूसक कीट (माहू, सफेद मक्खी) गर्म और शुष्क मौसम (>33°C) में पनपते हैं, जिससे पत्तियां मुड़ जाती हैं। रोकथाम: प्रति एकड़ 10 पीले चिपचिपे कार्ड लगाएं। नीम का काढ़ा (NSKE 5%) या बेसिलस सबटिलिस का छिड़काव करें।',
    contentKn:
      'ಆಲ್ಟರ್ನೇರಿಯಾ ಎಲೆ ಚುಕ್ಕೆ ರೋಗವು ತೇವಾಂಶ 75% ಕ್ಕಿಂತ ಹೆಚ್ಚಿದ್ದಾಗ ವೃತ್ತಾಕಾರದ ಕಂದು ಚುಕ್ಕೆಗಳನ್ನು ಉಂಟುಮಾಡುತ್ತದೆ. ರಸಹೀರುವ ಕೀಟಗಳು (ಜಿಗಿಕೀಟ, ಬಿಳಿ ನೊಣ) ಬಿಸಿಲಿನ ವಾತಾವರಣದಲ್ಲಿ ಹೆಚ್ಚಾಗಿ ಎಲೆಗಳನ್ನು ಸುರುಟಿಸುತ್ತವೆ. ನಿಯಂತ್ರಣ: ಎಕರೆಗೆ 10 ಹಳದಿ ಜಿಗುಟು ಬಲೆಗಳನ್ನು ಅಳವಡಿಸಿ. 5% ಬೇವಿನ ಬೀಜದ ಕಷಾಯ (NSKE) ಸಿಂಪಡಿಸಿ.',
  },

  // 3. Paddy (Rice)
  {
    id: 'paddy-awd-irrigation',
    crop: 'Paddy',
    category: 'IRRIGATION_STAGES',
    title: 'Alternate Wetting and Drying (AWD) & Panicle Initiation in Rice',
    source: 'ICAR-National Rice Research Institute (NRRI) Guidelines',
    keywords: ['paddy', 'rice', 'awd', 'panicle initiation', 'tillering', 'irrigation', 'धान', 'ಭತ್ತ'],
    contentEn:
      'Rice requires 1200-1400 mm of water under conventional flooded cultivation. Safe Alternate Wetting and Drying (AWD) saves 25-30% irrigation water without reducing yield. After seedling establishment, allow water table to drop 15 cm below field surface before reflooding to 5 cm depth. CRITICAL: Maintain continuous 5 cm submergence from Panicle Initiation (PI) through flowering stage; water deficit during PI induces spikelet sterility.',
    contentHi:
      'धान की पारंपरिक खेती में 1200-1400 मिमी पानी लगता है। वैकल्पिक गीला और सूखा (AWD) तकनीक से उपज कम किए बिना 25-30% पानी की बचत होती है। पौधे जमने के बाद, मिट्टी के 15 सेमी नीचे पानी का स्तर गिरने पर ही दोबारा 5 सेमी पानी भरें। ध्यान दें: बालियां निकलने (Panicle Initiation) से लेकर फूल आने तक खेत में 5 सेमी पानी लगातार बना रहना चाहिए, अन्यथा दाने खाली रह जाएंगे।',
    contentKn:
      'ಸಾಂಪ್ರದಾಯಿಕ ಭತ್ತದ ಕೃಷಿಗೆ 1200-1400 ಮಿಮೀ ನೀರು ಬೇಕಾಗುತ್ತದೆ. ಬದಲೀ ತೇವ ಮತ್ತು ಒಣಗಿಸುವ (AWD) ವಿಧಾನದಿಂದ 25-30% ನೀರನ್ನು ಉಳಿಸಬಹುದು. ಪೈರು ಚಿಗುರಿದ ನಂತರ ನೀರು ಮಣ್ಣಿನ ಮೇಲ್ಮೈಯಿಂದ 15 ಸೆಂ.ಮೀ ಕೆಳಗೆ ಹೋದ ನಂತರವೇ ಮತ್ತೆ 5 ಸೆಂ.ಮೀ ನೀರು ಹಾಯಿಸಿ. ಆದರೆ ತೆನೆ ಹೊಡೆಯುವ ಹಂತದಿಂದ ಹೂವಾಡುವ ಹಂತದವರೆಗೆ 5 ಸೆಂ.ಮೀ ನೀರು ನಿಲ್ಲಿಸುವುದು ಕಡ್ಡಾಯ, ಇಲ್ಲದಿದ್ದರೆ ಕಾಳು ಜೊಳ್ಳಾಗುತ್ತದೆ.',
  },
  {
    id: 'paddy-blast-blight-management',
    crop: 'Paddy',
    category: 'DISEASE_PEST_MANAGEMENT',
    title: 'Rice Leaf Blast (Magnaporthe oryzae) & Bacterial Leaf Blight',
    source: 'ICAR-NRRI Plant Pathology Advisory',
    keywords: ['paddy', 'rice', 'blast', 'bacterial blight', 'xanthomonas', 'spindle', 'झुलसा', 'ಭತ್ತದ ಬೆಂಕಿ ರೋಗ'],
    contentEn:
      'Rice Blast produces spindle-shaped lesions with grey centers and brown borders under high humidity (>90%) and cloudy skies. Bacterial Leaf Blight produces wavy translucent lesions starting from leaf tips and margins. Management: Avoid excessive urea top-dressing. Foliar spray of Pseudomonas fluorescens @ 1 kg/acre in 200L water or Trichoderma viride seed treatment.',
    contentHi:
      'धान का ब्लास्ट (झुलसा) रोग: 90% से अधिक नमी में पत्तियों पर नाव या आंख के आकार के धब्बे बनते हैं जिनका किनारा भूरा और केंद्र राख जैसा होता है। जीवाणु झुलसा में पत्तियों के किनारे लहरदार सूखते हैं। रोकथाम: यूरिया का अत्यधिक उपयोग न करें। स्यूडोमोनास फ्लोरोसेंस (1 किग्रा/एकड़) को 200 लीटर पानी में घोलकर छिड़काव करें।',
    contentKn:
      'ಭತ್ತದ ಬೆಂಕಿ ರೋಗ (Blast): ಹೆಚ್ಚು ತೇವಾಂಶವಿದ್ದಾಗ ಕಣ್ಣಿನ ಆಕಾರದ ಬೂದು-ಕಂದು ಅಂಚಿನ ಚುಕ್ಕೆಗಳು ಕಾಣಿಸಿಕೊಳ್ಳುತ್ತವೆ. ಬ್ಯಾಕ್ಟೀರಿಯಲ್ ಬ್ಲೈಟ್ ರೋಗದಲ್ಲಿ ಎಲೆಯ ಅಂಚುಗಳು ಒಣಗುತ್ತವೆ. ನಿಯಂತ್ರಣ: ಯೂರಿಯಾ ಗೊಬ್ಬರವನ್ನು ಮಿತವಾಗಿ ಬಳಸಿ. 1 ಎಕರೆಗೆ 1 ಕೆಜಿ ಸುಡೋಮೊನಾಸ್ ಫ್ಲೋರೊಸೆನ್ಸ್ ಅನ್ನು 200 ಲೀಟರ್ ನೀರಿನಲ್ಲಿ ಬೆರೆಸಿ ಸಿಂಪಡಿಸಿ.',
  },

  // 4. Wheat
  {
    id: 'wheat-cri-critical-irrigation',
    crop: 'Wheat',
    category: 'IRRIGATION_STAGES',
    title: 'Crown Root Initiation (CRI) and Diurnal Irrigation in Wheat',
    source: 'ICAR-Indian Institute of Wheat and Barley Research (IIWBR)',
    keywords: ['wheat', 'cri', 'crown root', 'irrigation', 'tillering', 'flowering', 'गेहूं', 'ಗೋಧಿ'],
    contentEn:
      'Wheat requires 400-500 mm water across 5-6 irrigations. The Crown Root Initiation (CRI) stage at 20-25 Days After Sowing (DAS) is the single most critical irrigation. Delaying CRI irrigation causes poor anchorage, fewer tillers, and up to 25% yield loss. Subsequent critical stages: Tillering (40-45 DAS), Jointing (60-65 DAS), Flowering (80-85 DAS), and Milking (100-105 DAS).',
    contentHi:
      'गेहूं को 5-6 सिंचाइयों में कुल 400-500 मिमी पानी चाहिए। बुवाई के 20-25 दिन बाद सीआरआई (Crown Root Initiation / पहली जड़ निकलने की अवस्था) पर पहली सिंचाई सबसे महत्वपूर्ण है। इस समय पानी न देने से 25% तक पैदावार घट जाती है। इसके बाद कल्ले निकलते समय (40-45 दिन), गांठ बनते समय (60-65 दिन) और फूल आते समय (80-85 दिन) सिंचाई करें।',
    contentKn:
      'ಗೋಧಿ ಬೆಳೆಗೆ 5-6 ಬಾರಿಗೆ ಒಟ್ಟು 400-500 ಮಿಮೀ ನೀರು ಬೇಕು. ಬಿತ್ತಿದ 20-25 ದಿನಗಳಲ್ಲಿ ಕಿರೀಟ ಬೇರು ಬಿಡುವ ಹಂತದಲ್ಲಿ (CRI) ನೀಡುವ ಮೊದಲ ನೀರಾವರಿ ಅತ್ಯಂತ ಪ್ರಮುಖವಾಗಿದೆ. ಈ ಹಂತದಲ್ಲಿ ತಡಮಾಡಿದರೆ 25% ಇಳುವರಿ ಕಡಿಮೆಯಾಗುತ್ತದೆ. ನಂತರ ಕವಲು ಹೊಡೆಯುವಾಗ (40-45 ದಿನ) ಮತ್ತು ಹೂವಾಡುವಾಗ (80-85 ದಿನ) ನೀರು ಹಾಯಿಸಿ.',
  },
  {
    id: 'wheat-stripe-rust-yellow-rust',
    crop: 'Wheat',
    category: 'DISEASE_PEST_MANAGEMENT',
    title: 'Wheat Stripe / Yellow Rust (Puccinia striiformis) Early Detection',
    source: 'PAU Punjab Agricultural University Wheat Extension Circular',
    keywords: ['wheat', 'yellow rust', 'stripe rust', 'puccinia', 'pustule', 'पीला रतुआ', 'ಗೋಧಿ ತುಕ್ಕು ರೋಗ'],
    contentEn:
      'Stripe Rust appears as bright yellow powdery pustules arranged in linear stripes on leaf blades during cool humid conditions (10-20°C). Touching leaves leaves yellow powder on fingers. Management: Sow rust-resistant certified varieties (HD 2967, DBW 187, PBW 550). Spray Propiconazole 25 EC @ 1 ml/L or bio-agent Verticillium lecanii immediately upon spot detection.',
    contentHi:
      'गेहूं का पीला रतुआ (Yellow Rust): ठंडे और नम मौसम (10-20°C) में पत्तियों पर पीले रंग की पाउडर जैसी धारियां बनती हैं। छूने पर अंगुलियों पर पीला रंग लग जाता है। रोकथाम: प्रतिरोधी किस्में (DBW 187, HD 2967) बोएं। खेत में लक्षण दिखते ही प्रोपिकोनाज़ोल (1 मिली/लीटर पानी) का छिड़काव करें।',
    contentKn:
      'ಗೋಧಿಯ ಹಳದಿ ತುಕ್ಕು ರೋಗ (Yellow Rust): ಚಳಿಯ ವಾತಾವರಣದಲ್ಲಿ ಎಲೆಗಳ ಮೇಲೆ ಹಳದಿ ಬಣ್ಣದ ಪುಡಿಯ ಗೆರೆಗಳು ಮೂಡುತ್ತವೆ. ಮುಟ್ಟಿದಾಗ ಬೆರಳುಗಳಿಗೆ ಹಳದಿ ಪುಡಿ ಅಂಟಿಕೊಳ್ಳುತ್ತದೆ. ನಿಯಂತ್ರಣ: ರೋಗ ನಿರೋಧಕ ತಳಿಗಳನ್ನು ಬಿತ್ತಿ. ರೋಗ ಕಂಡ ತಕ್ಷಣ ಪ್ರೊಪಿಕೊನಜೋಲ್ (1 ಮಿಲಿ/ಲೀಟರ್ ನೀರಿಗೆ) ಸಿಂಪಡಿಸಿ.',
  },

  // 5. Maize
  {
    id: 'maize-critical-irrigation-stages',
    crop: 'Maize',
    category: 'IRRIGATION_STAGES',
    title: 'Maize Critical Irrigation Stages & Soil Moisture Deficit',
    source: 'ICAR-Indian Institute of Maize Research (IIMR)',
    keywords: ['maize', 'corn', 'tasseling', 'silking', 'knee high', 'irrigation', 'मक्का', 'ಮೆಕ್ಕೆಜೋಳ'],
    contentEn:
      'Maize requires 500-600 mm of water. Tasseling and Silking stages (45-65 DAS) are extremely sensitive to drought stress. Even a 2-day wilting stress during silking desiccates pollen, inhibits silk emergence, and causes poor grain set with blank cobs. Knee-high stage (30-35 DAS) and Grain filling (75-85 DAS) are the other two critical stages.',
    contentHi:
      'मक्का को 500-600 मिमी पानी की आवश्यकता होती है। नर मंजरी (Tasseling) और भुट्टे में बाल निकलने (Silking: 45-65 दिन) के समय पानी की कमी कतई नहीं होनी चाहिए। इस समय 2 दिन का भी सूखा पड़ने से परागकण सूख जाते हैं और भुट्टे में दाने नहीं बनते। इसके अलावा घुटने की ऊंचाई (30-35 दिन) और दाना भराव (75-85 दिन) पर सिंचाई जरूरी है।',
    contentKn:
      'ಮೆಕ್ಕೆಜೋಳಕ್ಕೆ 500-600 ಮಿಮೀ ನೀರು ಬೇಕಾಗುತ್ತದೆ. ಹೂಗೊಂಚಲು (ಟ್ಯಾಸಲಿಂಗ್) ಮತ್ತು ತೆನೆ ಕೂದಲು ಬರುವ (ಸಿಲ್ಕಿಂಗ್: 45-65 ದಿನ) ಹಂತಗಳಲ್ಲಿ ನೀರಿನ ಕೊರತೆಯಾದರೆ ಪರಾಗ ಒಣಗಿ ತೆನೆಯಲ್ಲಿ ಕಾಳು ಕಟ್ಟುವುದಿಲ್ಲ. ಮೊಣಕಾಲು ಎತ್ತರದ ಹಂತ (30-35 ದಿನ) ಮತ್ತು ಕಾಳು ತುಂಬುವ ಹಂತದಲ್ಲೂ ನೀರುಣಿಸುವುದು ಅತ್ಯಗತ್ಯ.',
  },

  // 6. Groundnut
  {
    id: 'groundnut-pegging-pod-formation',
    crop: 'Groundnut',
    category: 'IRRIGATION_STAGES',
    title: 'Groundnut Pegging & Pod Development Moisture Balance',
    source: 'ICAR-Directorate of Groundnut Research (DGR)',
    keywords: ['groundnut', 'peanut', 'pegging', 'pod formation', 'gypsum', 'moisture', 'मूंगफली', 'ಕಡಲೆಕಾಯಿ'],
    contentEn:
      'Groundnut requires 450-550 mm water. The Pegging stage (35-50 DAS) and Pod Development stage (55-80 DAS) are the most critical. Soil in the top 5 cm must be moist and friable so aerial pegs can penetrate the ground; hard crusted soil aborts peg development. Apply Gypsum @ 200 kg/acre at 40-45 DAS along with irrigation to facilitate calcium absorption in developing pods.',
    contentHi:
      'मूंगफली को 450-550 मिमी पानी चाहिए। खूंटी (सुई / Pegging: 35-50 दिन) और दाना बनने (55-80 दिन) की अवस्था सबसे महत्वपूर्ण है। ऊपर की 5 सेमी मिट्टी भुरभुरी और नम होनी चाहिए ताकि सुइयां आसानी से जमीन में घुस सकें। सुई बनते समय 40-45 दिन पर 200 किग्रा/एकड़ जिप्सम डालकर हल्की सिंचाई करें ताकि फलियों में कैल्शियम मिल सके।',
    contentKn:
      'ಕಡಲೆಕಾಯಿಗೆ 450-550 ಮಿಮೀ ನೀರು ಬೇಕಾಗುತ್ತದೆ. ಊಡ ಹೊಡೆಯುವ ಹಂತ (35-50 ದಿನ) ಮತ್ತು ಕಾಯಿ ಕಟ್ಟುವ ಹಂತ (55-80 ದಿನ) ಅತ್ಯಂತ ನಿರ್ಣಾಯಕ. ಊಡಗಳು ಮಣ್ಣಿನೊಳಗೆ ಸುಲಭವಾಗಿ ಇಳಿಯಲು ಮೇಲ್ಮೈ ಮಣ್ಣು ಸಡಿಲವಾಗಿ ಮತ್ತು ತೇವವಾಗಿರಬೇಕು. 40-45 ನೇ ದಿನಕ್ಕೆ ಎಕರೆಗೆ 200 ಕೆಜಿ ಜಿಪ್ಸಮ್ ಹಾಕಿ ನೀರು ಹಾಯಿಸುವುದರಿಂದ ಕಾಯಿ ಗಟ್ಟಿಯಾಗುತ್ತದೆ.',
  },

  // 7. Tomato
  {
    id: 'tomato-drip-irrigation-blossom-rot',
    crop: 'Tomato',
    category: 'IRRIGATION_STAGES',
    title: 'Tomato Drip Irrigation Scheduling & Blossom-End Rot Prevention',
    source: 'ICAR-Indian Institute of Horticultural Research (IIHR)',
    keywords: ['tomato', 'drip', 'blossom end rot', 'calcium', 'irrigation', 'टमाटर', 'ಟೊಮೆಟೊ'],
    contentEn:
      'Tomato requires 600-800 mm water. Regular, uniform moisture is critical during flowering and fruit setting. Wide fluctuations between saturated and dry soil restrict calcium mobility, causing Blossom-End Rot (sunken black leathery base on fruits). Drip irrigation at 2-3 day intervals based on crop ET0 delivers steady root moisture and prevents fruit cracking.',
    contentHi:
      'टमाटर को 600-800 मिमी पानी चाहिए। फूल और फल बनने के समय एकसमान नमी जरूरी है। अधिक सूखा और फिर अचानक अधिक पानी देने से पौधों में कैल्शियम की कमी हो जाती है, जिससे फलों का निचला हिस्सा काला होकर सड़ने लगता है (Blossom-End Rot)। हर 2-3 दिन में ड्रिप से नियमित पानी देने से फल फटने और सड़ने से बचते हैं।',
    contentKn:
      'ಟೊಮೆಟೊ ಬೆಳೆಗೆ 600-800 ಮಿಮೀ ನೀರು ಬೇಕು. ಹೂ ಬಿಡುವ ಮತ್ತು ಕಾಯಿ ಕಟ್ಟುವ ಸಮಯದಲ್ಲಿ ನಿಯಮಿತ ತೇವಾಂಶ ಅತ್ಯಗತ್ಯ. ಮಣ್ಣು ತೀರಾ ಒಣಗಿ ನಂತರ ಒಮ್ಮೆಲೆ ಅತಿಯಾಗಿ ನೀರು ಕೊಟ್ಟರೆ ಕ್ಯಾಲ್ಸಿಯಂ ಕೊರತೆಯಾಗಿ ಕಾಯಿಯ ಬುಡ ಕಪ್ಪಾಗಿ ಕೊಳೆಯುತ್ತದೆ (Blossom-End Rot). ಪ್ರತಿ 2-3 ದಿನಗಳಿಗೊಮ್ಮೆ ಹನಿ ನೀರಾವರಿ ಮೂಲಕ ಹಿತಮಿತವಾಗಿ ನೀರು ಹಾಯಿಸಿ.',
  },

  // 8. General Agronomic Principles (Infiltration, Rain Skip, Diurnal Timing)
  {
    id: 'diurnal-irrigation-physics-evaporation',
    crop: 'General',
    category: 'PUMP_HYDRAULICS',
    title: 'Diurnal Evaporative Minimization & Pumping Energy Efficiency',
    source: 'FAO Irrigation and Drainage Paper 56 (Penman-Monteith Guidelines)',
    keywords: ['diurnal', 'evaporation', 'morning', 'evening', 'pump', 'energy', 'soil crusting', 'वाष्पीकरण', 'ಆವಿಯಾಗುವಿಕೆ'],
    contentEn:
      'Irrigating during peak solar radiation (11:00 to 15:30) loses 25-35% of discharged water to direct canopy and aerosol evaporation, while causing thermal shock to root hairs and surface crusting in clay soils. Sasyam AI schedules irrigation cycles in the diurnal dawn window (05:00 to 08:30) or dusk window (17:00 to 20:30), maximizing infiltration down to the active root zone (0-30 cm).',
    contentHi:
      'दोपहर की तेज धूप (11:00 से 15:30) में सिंचाई करने से 25-35% पानी हवा में उड़ जाता है और गर्म मिट्टी में जड़ों को झटका लगता है। सस्यम एआई सिंचाई चक्र को सुबह (05:00 से 08:30) या शाम (17:00 से 20:30) की पाली में निर्धारित करता है, जिससे पानी सीधे जड़ों तक पहुंचता है और बिजली की बचत होती है।',
    contentKn:
      'ಮಧ್ಯಾಹ್ನದ ಬಿರುಬಿಸಿಲಿನಲ್ಲಿ (11:00 ರಿಂದ 15:30) ನೀರು ಹಾಯಿಸಿದರೆ ಶೇಕಡಾ 25-35 ರಷ್ಟು ನೀರು ಆವಿಯಾಗಿ ವ್ಯರ್ಥವಾಗುತ್ತದೆ ಮತ್ತು ಬೇರುಗಳಿಗೆ ಹಾನಿಯಾಗುತ್ತದೆ. ಸಸ್ಯಮ್ ಎಐ ನೀರಾವರಿಯನ್ನು ಮುಂಜಾನೆ (05:00 ರಿಂದ 08:30) ಅಥವಾ ಸಂಜೆ (17:00 ರಿಂದ 20:30) ಸಮಯದಲ್ಲಿ ನಿಗದಿಪಡಿಸುತ್ತದೆ, ಇದರಿಂದ ನೀರು ಆಳವಾಗಿ ಇಳಿಯುತ್ತದೆ.',
  },
  {
    id: 'rain-skip-fao-infiltration-logic',
    crop: 'General',
    category: 'WEATHER_RAIN_SKIP',
    title: 'Rain-Skip Thresholds & Root Zone Nitrogen Leaching Prevention',
    source: 'FAO-56 Irrigation Water Management & IMD Agro-Meteorology Standards',
    keywords: ['rain skip', 'threshold', 'forecast', 'leaching', 'waterlogging', 'वर्षा', 'ಮಳೆ'],
    contentEn:
      'When forecast precipitation within 48 hours exceeds 5.0 mm with >=60% probability, automated pump dispatches are withheld. Irrigating immediately prior to heavy rain saturates soil micropores, triggers anaerobic root hypoxia, and leaches nitrate fertilizers below the root zone. The system credits anticipated effective rainfall (0.8 * Rain) toward field water balance.',
    contentHi:
      'जब आगामी 48 घंटों में 60% से अधिक संभावना के साथ 5.0 मिमी से अधिक बारिश का पूर्वानुमान हो, तो सिंचाई रोक दी जाती है। बारिश से ठीक पहले पानी देने से खेत में जलभराव होता है, जड़ें सड़ती हैं और यूरिया खाद बहकर जमीन के नीचे चली जाती है। सस्यम एआई संभावित बारिश का 80% हिस्सा जल संतुलन में जोड़ता है।',
    contentKn:
      'ಮುಂದಿನ 48 ಗಂಟೆಗಳಲ್ಲಿ 60% ಕ್ಕಿಂತ ಹೆಚ್ಚು ಸಂಭವನೀಯತೆಯೊಂದಿಗೆ 5.0 ಮಿಮೀ ಗಿಂತ ಹೆಚ್ಚು ಮಳೆಯಾಗುವ ಮುನ್ಸೂಚನೆ ಇದ್ದಾಗ ನೀರಾವರಿಯನ್ನು ತಡೆಹಿಡಿಯಲಾಗುತ್ತದೆ. ಮಳೆಗೆ ಮುನ್ನ ನೀರು ಹಾಯಿಸಿದರೆ ಬೇರುಗಳಿಗೆ ಆಮ್ಲಜನಕ ಸಿಗದೆ ಕೊಳೆಯುತ್ತವೆ ಮತ್ತು ರಸಗೊಬ್ಬರ ಕೊಚ್ಚಿಹೋಗುತ್ತದೆ.',
  },
];

// -----------------------------------------------------------------------------
// BM25 / Semantic Retrieval Engine
// -----------------------------------------------------------------------------
export function retrieveGroundedKnowledge(
  query: string,
  langOrCrop: Language | string = 'en',
  cropOrLang?: string | Language
): RagRetrievalResult {
  // Support both (query, lang, crop) and (query, crop, lang) signatures
  let lang: Language = 'en';
  let cropType = 'General';

  if (langOrCrop === 'en' || langOrCrop === 'hi' || langOrCrop === 'kn') {
    lang = langOrCrop;
    if (typeof cropOrLang === 'string') cropType = cropOrLang;
  } else if (typeof langOrCrop === 'string') {
    cropType = langOrCrop;
    if (cropOrLang === 'en' || cropOrLang === 'hi' || cropOrLang === 'kn') lang = cropOrLang;
  }

  const cleanQuery = query.toLowerCase().trim();
  const queryWords = cleanQuery.split(/[\s,?.!;:()"]+/).filter((w) => w.length > 2);

  // Multilingual patterns for non-agricultural, out-of-scope topics
  const nonAgriPatterns = [
    // Crypto / Finance / Stocks (EN, HI, KN)
    /crypto|bitcoin|stock\s*market|invest\s*in|forex|share\s*price|शेयर|बिटकॉइन|ಚಿನ್ನ|ಬಿಟ್‌ಕಾಯಿನ್/i,
    // Sports / Cricket (EN, HI, KN)
    /cricket|football|world\s*cup|match|tournament|ipl|score|खिलाड़ी|क्रिकेट|ವಿಶ್ವಕಪ್|ಮ್ಯಾಚ್|ಕ್ರಿಕೆಟ್/i,
    // Entertainment / Movies (EN, HI, KN)
    /movie|cinema|actor|celebrity|song|film|actress|सिनेमा|फिल्म|अभिनेता|ಸಿನಿಮಾ|ಹಾಡು|ಚಿತ್ರರಂಗ/i,
    // Human Medicine / Clinic (EN, HI, KN)
    /medical\s*treatment|prescription|cancer|covid|human\s*disease|doctor|hospital|दवाखाना|डॉक्टर|ಆಸ್ಪತ್ರೆ/i,
    // Politics / Elections (EN, HI, KN)
    /politics|election|prime\s*minister|president|vote|parliament|bjp|congress|चुनाव|राजनीति|मतदान|ಮಂತ್ರಿ|ಚುನಾವಣೆ/i,
    // Consumer Electronics / Gadgets (EN, HI, KN)
    /car|automobile|iphone|smartphone|laptop|gadget|स्कूटर|गाड़ी|ಮೊಬೈಲ್/i,
  ];

  const isExplicitlyOffTopic = nonAgriPatterns.some((pattern) => pattern.test(cleanQuery));

  // Score each document based on genuine keyword and token overlap
  const scoredDocs = AGRONOMIC_KNOWLEDGE_BASE.map((doc) => {
    let score = 0;
    let hasRelevantHit = false;

    // Specific crop match bonus
    const isSpecificCropMatch = doc.crop !== 'General' && doc.crop.toLowerCase() === cropType.toLowerCase();

    // Keyword hits
    for (const kw of doc.keywords) {
      if (cleanQuery.includes(kw.toLowerCase())) {
        score += 0.50;
        hasRelevantHit = true;
      }
    }

    // Word token overlap
    for (const w of queryWords) {
      if (doc.title.toLowerCase().includes(w)) {
        score += 0.30;
        hasRelevantHit = true;
      }
      if (doc.contentEn.toLowerCase().includes(w)) {
        score += 0.20;
        hasRelevantHit = true;
      }
      if (doc.contentHi.includes(w)) {
        score += 0.25;
        hasRelevantHit = true;
      }
      if (doc.contentKn.includes(w)) {
        score += 0.25;
        hasRelevantHit = true;
      }
    }

    // Only apply crop bonus if there is a real topical hit or specific crop match
    if (hasRelevantHit) {
      if (isSpecificCropMatch) score += 0.30;
      else if (doc.crop === 'General') score += 0.15;
    }

    return { doc, score };
  });

  scoredDocs.sort((a, b) => b.score - a.score);
  const topRelevanceScore = scoredDocs[0]?.score || 0;

  // Strict domain gate: Query must have matched agronomic content with >=0.30 relevance and not be off-topic
  const isOutOfDomain = isExplicitlyOffTopic || topRelevanceScore < 0.30;

  const matchedDocs = isOutOfDomain ? [] : scoredDocs.slice(0, 3).filter((d) => d.score >= 0.30).map((d) => d.doc);

  // Format Grounding Context for LLM prompt
  let groundingContextText = '';
  if (matchedDocs.length > 0) {
    groundingContextText =
      `\n=== EXTENSION RETRIEVED KNOWLEDGE (ICAR & STATE AGRI UNIVERSITY GUIDELINES) ===\n` +
      matchedDocs
        .map((d, idx) => {
          const body = lang === 'hi' ? d.contentHi : lang === 'kn' ? d.contentKn : d.contentEn;
          return `[Source ${idx + 1}: ${d.source} | ${d.title}]\n${body}`;
        })
        .join('\n\n') +
      `\n==============================================================================\n`;
  }

  let fallbackRefusal: string | undefined = undefined;
  if (isOutOfDomain) {
    if (lang === 'hi') {
      fallbackRefusal =
        'मैं केवल आपके पंजीकृत खेतों के कृषि प्रबंधन, मृदा स्वास्थ्य, कीट/रोग निदान और सिंचाई समय-सारिणी के लिए प्रशिक्षित हूँ। मेरे पास इस विषय पर विश्वसनीय कृषि विस्तार जानकारी उपलब्ध नहीं है।';
    } else if (lang === 'kn') {
      fallbackRefusal =
        'ನಾನು ನಿಮ್ಮ ಜಮೀನುಗಳ ಕೃಷಿ ನಿರ್ವಹಣೆ, ಮಣ್ಣಿನ ತೇವಾಂಶ, ರೋಗ/ಕೀಟ ರೋಗನಿರ್ಣಯ ಮತ್ತು ನೀರಾವರಿ ವೇಳಾಪಟ್ಟಿಗೆ ಮಾತ್ರ ಮಾರ್ಗದರ್ಶನ ನೀಡಬಲ್ಲೆ. ಈ ವಿಷಯದ ಕುರಿತು ನನ್ನ ಬಳಿ ವಿಶ್ವಾಸಾರ್ಹ ಕೃಷಿ ಮಾಹಿತಿಯಿಲ್ಲ.';
    } else {
      fallbackRefusal =
        "I don't have reliable agricultural extension information on that. Sasyam AI is strictly scoped to verified crop health, irrigation scheduling, and agronomic management for your registered fields.";
    }
  }

  return {
    query,
    matchedDocs,
    topRelevanceScore,
    isOutOfDomain,
    groundingContextText,
    fallbackRefusal,
  };
}
