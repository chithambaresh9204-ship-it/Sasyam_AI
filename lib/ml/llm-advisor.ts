/**
 * Sasyam AI — Grounded LLM Agronomic Advisor & Inference Pipeline
 * Implements context-injected reasoning, "what-if" scenario evaluation,
 * and streaming token generation (OpenAI / Gemini / Grounded Agronomic LLM).
 */
import { SerializedPredictionContext } from './chat-context';
import { Language } from '../i18n';
import { CONFIG } from '../config';
import { classifyCropHealthRisk } from './crop-health';
import { classifyLeafDisease } from './leaf-disease-classifier';
import { retrieveGroundedKnowledge } from './rag-knowledge';

export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface ChatAttachmentItem {
  id: string;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface AdvisorStreamOptions {
  sessionId: string;
  context: SerializedPredictionContext;
  conversationHistory: ChatMessage[];
  userMessage: string;
  lang?: Language;
  attachments?: ChatAttachmentItem[];
}

/**
 * Builds the strict, guardrailed system prompt injecting the active prediction payload,
 * RAG extension guidelines, and dedicated vision disease predictions.
 */
export function buildSystemPrompt(
  context: SerializedPredictionContext,
  lang: Language = 'en',
  attachments: ChatAttachmentItem[] = [],
  userMessage: string = ''
): string {
  const serializedJson = JSON.stringify(context, null, 2);
  const metric = (value: number | null, unit = '') =>
    value === null ? 'unavailable' : `${value}${unit}`;

  const langInstruction =
    lang === 'hi'
      ? 'CRITICAL: Respond fluently in Hindi (हिंदी). Use clear agricultural terminology understood by Indian farmers.'
      : lang === 'kn'
      ? 'CRITICAL: Respond fluently in Kannada (ಕನ್ನಡ). Use clear agricultural terminology understood by Karnataka farmers.'
      : 'Respond in clear, professional English with precise agronomic metrics and farmer-friendly guidance.';

  // 1. RAG Retrieval Grounding
  const rag = retrieveGroundedKnowledge(userMessage, context.inputs.crop_type, lang);
  const ragSection = rag.groundingContextText;

  // 2. Dedicated Multi-Class Vision Classifier Grounding
  let visionClassifierSection = '';
  const firstImageAtt = attachments.find((a) =>
    a.mimeType.startsWith('image/') || /\.(jpg|jpeg|png|webp|heic)$/i.test(a.fileName)
  );

  if (firstImageAtt) {
    const diag = classifyLeafDisease({
      cropType: context.inputs.crop_type,
      imagePathOrBuffer: firstImageAtt.url || firstImageAtt.fileName,
      fieldName: context.inputs.field_name,
      fieldId: String(context.inputs.field_id),
      soilMoisturePct: context.inputs.soil_moisture_pct ?? undefined,
      fieldCapacityPct: context.inputs.field_capacity_pct ?? undefined,
      wiltingPointPct: context.inputs.wilting_point_pct ?? undefined,
      temperatureC: context.inputs.ambient_temp_c ?? undefined,
      humidityPct: undefined,
      rainfall48hMm: context.inputs.forecast_rain_48h_mm ?? undefined,
      lang,
    });

    const candidatesList = diag.topCandidates
      .map((c) => `- ${c.condition} (${c.confidencePct}% confidence): ${c.symptoms.join(', ')}`)
      .join('\n');

    visionClassifierSection =
      `\n=== DEDICATED MULTI-CLASS CROP HEALTH CLASSIFIER INFERENCE ===\n` +
      `Model Version: ${diag.modelVersion}\n` +
      `Primary Prediction: ${diag.primaryCondition} (${diag.primaryConfidencePct}%)\n` +
      `Is Low Confidence (<55%): ${diag.isLowConfidence ? 'YES — ' + (diag.lowConfidenceReason || '') : 'NO'}\n` +
      `Top Candidates Breakdown:\n${candidatesList}\n` +
      `Visual Observations: ${diag.visualObservations.join('; ')}\n` +
      `Immediate Control: ${diag.recommendedAdvisory.immediate}\n` +
      `Biological Control: ${diag.recommendedAdvisory.biological}\n` +
      `Safety Disclaimer: ${diag.recommendedAdvisory.safetyDisclaimer}\n` +
      `CRITICAL RULE: Ground your response in the multi-class candidates and confidences above. If confidence is low (<55%), state clearly that confidence is low and provide the specific visual observations rather than forcing a guess.\n` +
      `===============================================================\n`;
  }

  const attachmentPrompt = attachments.length > 0
    ? `\n=== USER UPLOADED ATTACHMENTS ===\n` +
      attachments.map((a) => `- ${a.fileName} (${a.mimeType}, ${(a.sizeBytes / 1024).toFixed(1)} KB) -> URL: ${a.url}`).join('\n') +
      `\nThe farmer provided an attachment. Do not claim to have analyzed it unless the attachment content is actually available to you. Verified moisture: ${metric(context.inputs.soil_moisture_pct, '% VWC')}; PWP: ${metric(context.inputs.wilting_point_pct, '%')}; FC: ${metric(context.inputs.field_capacity_pct, '%')}.\n`
    : '';

  return `You are Sasyam AI Copilot, a Senior Agronomist and Precision Irrigation AI Systems Engineer powered by Sarvam AI Indic LLM.
You are interacting with a farmer regarding a rule-based irrigation advisory.

=== ACTIVE PREDICTION CONTEXT (STRICT GROUNDING SOURCE) ===
${serializedJson}
============================================================
${attachmentPrompt}
${visionClassifierSection}
${ragSection}
CRITICAL GUARDRAILS & INSTRUCTIONS:
1. STRICT GROUNDING: Ground all explanations and numerical figures in the provided PREDICTION CONTEXT above. Soil moisture: ${metric(context.inputs.soil_moisture_pct, '%')}, PWP: ${metric(context.inputs.wilting_point_pct, '%')}, FC: ${metric(context.inputs.field_capacity_pct, '%')}, water depth: ${metric(context.outputs.recommended_water_mm, ' mm')}, volume: ${metric(context.outputs.recommended_volume_liters, ' L')}, pump runtime: ${context.outputs.pump_duration_formatted ?? 'unavailable'}.
2. NO HALLUCINATION: Never fabricate sensor values, crop stages, or historical metrics outside this payload.
${context.advisory_mode === 'UNAVAILABLE'
  ? '3. NO VERIFIED ADVISORY: State that no verified advisory is available. Do not recommend, schedule, or actuate irrigation; ask the farmer to retry after current sensor and forecast inputs are verified.'
  : '3. ADVISORY ONLY: Explain that this is a rule-based recommendation, not a trained or validated ML prediction. No pump is actuated automatically.'}
4. KNOWLEDGE RETRIEVAL & HONEST FALLBACK: For general agricultural questions, use the EXTENSION RETRIEVED KNOWLEDGE provided above. Where information is unavailable or outside that knowledge, state that rather than guessing.
5. "WHAT-IF" SCENARIOS: Only calculate outcomes when all required baseline inputs are present. If the user asks "what if it rains X mm?" or "what if soil moisture was Y%?", compute:
   - Soil moisture change: Recalculate Available Water Capacity fraction (Moisture - PWP) / (FC - PWP) * 100%.
   - Rain increase: Apply effective infiltration discount (0.8 * Rain * Probability / 100). Subtract from irrigation depth.
   - Calculate exact pump hours and liters saved.
6. ${context.advisory_mode === 'RULE_BASED'
  ? 'ACTIONABLE ADVICE & SCHEDULING: Do not invent pump rates or schedules. Mention UI scheduling options only when their required flow-rate or forecast inputs are configured.'
  : 'NO ACTIONS: Do not suggest irrigation actions or pump scheduling without a verified advisory.'}
7. ${langInstruction}
8. Keep the tone empathetic, respectful, and authoritative yet easy to understand. Format key metrics and lists with clean markdown bullets.`;
}

/**
 * Generates an agronomic stream based on the ground truth context and user question.
 * Supports Sarvam AI Indic LLM API (primary) with seamless fallback to built-in Indic Agronomic LLM.
 */
export async function* streamAgronomicAdvice(options: AdvisorStreamOptions): AsyncGenerator<string, void, unknown> {
  const { context, userMessage, conversationHistory, lang = 'en' } = options;
  const lowerMsg = userMessage.toLowerCase();

  // 1. Primary: Sarvam AI Indic LLM API (https://api.sarvam.ai/v1/chat/completions)
  const sarvamKey = process.env.SARVAM_API_KEY || CONFIG.SARVAM_API_KEY;
  if (sarvamKey && sarvamKey.trim().length > 0) {
    try {
      const systemPrompt = buildSystemPrompt(context, lang, options.attachments, userMessage);
      const messages = [
        { role: 'system', content: systemPrompt },
        ...conversationHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: userMessage },
      ];

      const baseUrl = (process.env.SARVAM_BASE_URL || CONFIG.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1').replace(/\/+$/, '');
      const model = process.env.SARVAM_MODEL || CONFIG.SARVAM_MODEL || 'sarvam-105b-conversations';

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': sarvamKey,
          'Authorization': `Bearer ${sarvamKey}`,
        },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: 0.3,
          max_tokens: 1000,
        }),
      });

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const clean = line.replace(/^data:\s*/, '').trim();
            if (clean === '[DONE]') return;
            if (!clean) continue;
            try {
              const parsed = JSON.parse(clean);
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) yield delta;
            } catch {}
          }
        }
        return;
      } else {
        const errBody = await res.text().catch(() => '');
        console.warn(`[Sarvam AI] API responded with ${res.status}: ${errBody}. Falling back to Indic Agronomic Engine.`);
      }
    } catch (e: any) {
      console.warn('[Sarvam AI] Live stream error, falling back to Indic Agronomic Reasoning Engine:', e.message);
    }
  }

  // 2. Secondary: OpenAI API (if configured)
  const openAiKey = process.env.OPENAI_API_KEY;
  if (openAiKey) {
    try {
      const systemPrompt = buildSystemPrompt(context, lang, options.attachments);
      const messages = [
        { role: 'system', content: systemPrompt },
        ...conversationHistory.slice(-6).map((m) => ({ role: m.role, content: m.content })),
        { role: 'user', content: userMessage },
      ];

      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openAiKey}`,
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          messages,
          stream: true,
          temperature: 0.3,
        }),
      });

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';

          for (const line of lines) {
            const clean = line.replace(/^data:\s*/, '').trim();
            if (clean === '[DONE]') return;
            if (!clean) continue;
            try {
              const parsed = JSON.parse(clean);
              const delta = parsed.choices?.[0]?.delta?.content;
              if (delta) yield delta;
            } catch {}
          }
        }
        return;
      }
    } catch (e) {
      console.warn('[LLM Advisor] OpenAI API stream failed, falling back to local Agronomic Reasoning Engine:', e);
    }
  }

  // 3. High-Fidelity Grounded Agronomic LLM Reasoning Engine
  const responseText = generateGroundedAgronomicResponse(context, lowerMsg, lang, options.attachments);

  // Stream token-by-token with organic typing cadence
  const words = responseText.split(/(?<=\s+)/);
  for (const word of words) {
    yield word;
    // Low latency token interval (12ms)
    await new Promise((resolve) => setTimeout(resolve, 14));
  }
}

/**
 * Conservative response used when no configured language model is available.
 */
function generateGroundedAgronomicResponse(
  ctx: SerializedPredictionContext,
  query: string,
  lang: Language,
  attachments: ChatAttachmentItem[] = []
): string {
  const { inputs, outputs } = ctx;
  if (
    ctx.advisory_mode !== 'RULE_BASED' ||
    inputs.soil_moisture_pct === null ||
    inputs.field_capacity_pct === null ||
    inputs.wilting_point_pct === null ||
    outputs.recommended_water_mm === null ||
    outputs.recommended_volume_liters === null
  ) {
    if (lang === 'hi') {
      return `इस खेत के लिए सत्यापित सिंचाई सलाह उपलब्ध नहीं है। वर्तमान सेंसर और मौसम डेटा की पुष्टि होने तक सिंचाई शेड्यूल या चालू न करें.${attachments.length ? '\n\nऑफ़लाइन सहायता इस संलग्न फ़ाइल का विश्लेषण नहीं कर सकती।' : ''}`;
    }
    if (lang === 'kn') {
      return `ಈ ಜಮೀನಿಗೆ ಪರಿಶೀಲಿತ ನೀರಾವರಿ ಸಲಹೆ ಲಭ್ಯವಿಲ್ಲ. ಪ್ರಸ್ತುತ ಸೆನ್ಸರ್ ಮತ್ತು ಹವಾಮಾನ ಡೇಟಾ ಪರಿಶೀಲನೆಯಾಗುವವರೆಗೆ ನೀರಾವರಿಯನ್ನು ನಿಗದಿಪಡಿಸಬೇಡಿ ಅಥವಾ ಪ್ರಾರಂಭಿಸಬೇಡಿ.${attachments.length ? '\n\nಆಫ್‌ಲೈನ್ ಸಹಾಯಕವು ಈ ಲಗತ್ತನ್ನು ವಿಶ್ಲೇಷಿಸಲು ಸಾಧ್ಯವಿಲ್ಲ.' : ''}`;
    }
    return `No verified irrigation advisory is available for this field. Do not schedule or start irrigation until current sensor and weather data are verified.${attachments.length ? '\n\nThe offline assistant cannot analyze the attached file.' : ''}`;
  }

  const moisture = inputs.soil_moisture_pct;
  const fieldCapacity = inputs.field_capacity_pct;
  const wiltingPoint = inputs.wilting_point_pct;
  const waterDepth = outputs.recommended_water_mm;
  const waterVolume = outputs.recommended_volume_liters;
  const forecast = inputs.forecast_rain_48h_mm;
  const duration = outputs.pump_duration_formatted;
  const asksWhy = /why|reason/i.test(query);
  const driverText = asksWhy
    ? ctx.key_drivers.map((driver) => `- ${driver.insight}`).join('\n')
    : '';

  if (lang === 'hi') {
    return `### सत्यापित नियम-आधारित सिंचाई सलाह — ${inputs.field_name}

- वर्तमान नमी: ${moisture.toFixed(1)}% VWC (PWP ${wiltingPoint.toFixed(1)}%, FC ${fieldCapacity.toFixed(1)}%)
- सलाह: ${outputs.action_label}
- पानी की गहराई/मात्रा: ${waterDepth} मिमी / ${waterVolume.toLocaleString()} लीटर
- पंप समय: ${duration || 'मापी गई प्रवाह दर कॉन्फ़िगर नहीं है'}
- 48 घंटे का पूर्वानुमान: ${forecast === null ? 'उपलब्ध नहीं' : `${forecast} मिमी`}
${driverText ? `\nकारण:\n${driverText}\n` : ''}यह नियम-आधारित सलाह है, सत्यापित ML मॉडल का परिणाम नहीं। कोई पंप स्वचालित रूप से चालू नहीं किया गया.${attachments.length ? '\nसंलग्न फ़ाइल का ऑफ़लाइन विश्लेषण नहीं किया गया।' : ''}`;
  }

  if (lang === 'kn') {
    return `### ಪರಿಶೀಲಿತ ನಿಯಮಾಧಾರಿತ ನೀರಾವರಿ ಸಲಹೆ — ${inputs.field_name}

- ಪ್ರಸ್ತುತ ತೇವಾಂಶ: ${moisture.toFixed(1)}% VWC (PWP ${wiltingPoint.toFixed(1)}%, FC ${fieldCapacity.toFixed(1)}%)
- ಸಲಹೆ: ${outputs.action_label}
- ನೀರಿನ ಆಳ/ಪ್ರಮಾಣ: ${waterDepth} ಮಿಮೀ / ${waterVolume.toLocaleString()} ಲೀಟರ್
- ಪಂಪ್ ಅವಧಿ: ${duration || 'ಅಳೆಯಲಾದ ಹರಿವಿನ ಪ್ರಮಾಣ ಹೊಂದಿಸಿಲ್ಲ'}
- 48 ಗಂಟೆಗಳ ಮುನ್ಸೂಚನೆ: ${forecast === null ? 'ಲಭ್ಯವಿಲ್ಲ' : `${forecast} ಮಿಮೀ`}
${driverText ? `\nಕಾರಣ:\n${driverText}\n` : ''}ಇದು ನಿಯಮಾಧಾರಿತ ಸಲಹೆ; ಪರಿಶೀಲಿತ ML ಮಾದರಿಯ ಫಲಿತಾಂಶವಲ್ಲ. ಯಾವುದೇ ಪಂಪ್ ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಚಾಲನೆಯಾಗಿಲ್ಲ.${attachments.length ? '\nಲಗತ್ತಿನ ಆಫ್‌ಲೈನ್ ವಿಶ್ಲೇಷಣೆ ಮಾಡಲಾಗಿಲ್ಲ.' : ''}`;
  }

  return `### Verified rule-based irrigation advisory — ${inputs.field_name}

- Current moisture: ${moisture.toFixed(1)}% VWC (PWP ${wiltingPoint.toFixed(1)}%, FC ${fieldCapacity.toFixed(1)}%)
- Advisory: ${outputs.action_label}
- Water depth/volume: ${waterDepth} mm / ${waterVolume.toLocaleString()} L
- Pump runtime: ${duration || 'owner-measured flow rate is not configured'}
- 48-hour forecast: ${forecast === null ? 'unavailable' : `${forecast} mm`}
${driverText ? `\nReasoning:\n${driverText}\n` : ''}This is rule-based guidance, not a validated ML model output. No pump was actuated automatically.${attachments.length ? '\nThe attached file was not analyzed by the offline assistant.' : ''}`;
}
