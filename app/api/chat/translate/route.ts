import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { Language } from '@/lib/i18n';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkUserRateLimit, buildRateLimitExceededResponse } from '@/lib/security/rate-limiter';

export const dynamic = 'force-dynamic';

interface TranslateMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
}

/**
 * Translates a text string into target agricultural language (English, Hindi, or Kannada).
 * Uses Sarvam AI Indic LLM / OpenAI if available, with robust agronomic fallback.
 */
async function translateAgronomicText(text: string, targetLang: Language): Promise<string> {
  if (!text || text.trim().length === 0) return text;

  // 1. Primary: Sarvam AI Indic LLM API
  const sarvamKey = process.env.SARVAM_API_KEY || CONFIG.SARVAM_API_KEY;
  if (sarvamKey && sarvamKey.trim().length > 0) {
    try {
      const baseUrl = (process.env.SARVAM_BASE_URL || CONFIG.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1').replace(/\/+$/, '');
      const model = process.env.SARVAM_MODEL || CONFIG.SARVAM_MODEL || 'sarvam-105b-conversations';
      const langName = targetLang === 'hi' ? 'Hindi (हिंदी)' : targetLang === 'kn' ? 'Kannada (ಕನ್ನಡ)' : 'clear English';

      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api-subscription-key': sarvamKey,
          'Authorization': `Bearer ${sarvamKey}`,
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content: `You are an expert agritech translator specializing in Indian agricultural precision terminology.
Translate the user's message accurately into ${langName}.
CRITICAL RULES:
1. Preserve all markdown structure (headers, bolding, lists, bullets).
2. Keep all numerical values, percentages (% VWC), units (mm, L, Liters, hours, minutes), and sensor codes identical.
3. Use respectful Indian farmer-oriented agricultural phrasing.
4. Output ONLY the translated text without introductory commentary.`,
            },
            {
              role: 'user',
              content: text,
            },
          ],
          temperature: 0.2,
          max_tokens: 1200,
        }),
      });

      if (res.ok) {
        const data = await res.json();
        const translated = data.choices?.[0]?.message?.content;
        if (translated && translated.trim().length > 0) {
          return translated.trim();
        }
      }
    } catch (e) {
      console.warn('[Translate] Sarvam AI translation API error, applying fallback:', e);
    }
  }

  // 2. Secondary: OpenAI translation (if key present)
  const openAiKey = process.env.OPENAI_API_KEY;
  if (openAiKey) {
    try {
      const langName = targetLang === 'hi' ? 'Hindi (हिंदी)' : targetLang === 'kn' ? 'Kannada (ಕನ್ನಡ)' : 'clear English';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${openAiKey}`,
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          messages: [
            {
              role: 'system',
              content: `Translate the agricultural message into fluent ${langName}. Retain all markdown formatting, numbers, and units intact. Output only the translated text.`,
            },
            { role: 'user', content: text },
          ],
          temperature: 0.2,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const translated = data.choices?.[0]?.message?.content;
        if (translated && translated.trim().length > 0) {
          return translated.trim();
        }
      }
    } catch (e) {
      console.warn('[Translate] OpenAI translation API error:', e);
    }
  }

  // 3. Fallback: Fast Domain-Specific Terminology Translation Engine
  return applyAgronomicDictionaryTranslation(text, targetLang);
}

/**
 * Domain-specific phrase and token translation dictionary for agricultural advisory content.
 */
function applyAgronomicDictionaryTranslation(text: string, targetLang: Language): string {
  let result = text;

  if (targetLang === 'hi') {
    const hiMap: [RegExp, string][] = [
      [/Hello! I am your \*\*Sasyam AI Agritech Copilot\*\*/g, '🙏 नमस्ते! मैं आपका **सस्यम एआई कृषि कोपायलಟ್** हूँ'],
      [/Current Root-Zone Vital Signs:/g, 'वर्तमान खेत स्थिति सारांश:'],
      [/Current Root Moisture:/g, 'वर्तमान जड़-क्षेत्र नमी:'],
      [/Soil Moisture:/g, 'मृदा नमी:'],
      [/Target Water Depth:/g, 'आवश्यक पानी की गहराई:'],
      [/Water Dosage:/g, 'पानी की मात्रा:'],
      [/Pump Runtime:/g, 'पंप संचालन समय:'],
      [/ML Recommendation:/g, 'एमएल सिंचाई निर्णय:'],
      [/Common Inquiries You Can Ask Me:/g, 'आप मुझसे क्या पूछ सकते हैं?'],
      [/Execute this recommendation using the action chips below:/g, 'कार्रवाई करने के लिए नीचे दिए गए बटन दबाएं:'],
      [/Execute your irrigation plan directly below:/g, 'अपनी सिंचाई योजना नीचे सीधे निष्पादित करें:'],
      [/Recommended Actions:/g, 'अनुशंसित कार्रवाइयां:'],
      [/Irrigate now/g, 'तुरंत सिंचाई करें'],
      [/Schedule for next optimal window/g, 'अगली इष्टतम पाली निर्धारित करें'],
      [/Schedule for a specific time/g, 'विशिष्ट समय निर्धारित करें'],
      [/Skip \(rain expected\)/g, 'बारिश के कारण छोड़ें'],
      [/Confirmed Diagnosis:/g, 'पुष्टीकृत निदान:'],
      [/Visual Crop Symptoms:/g, 'फसल के दृश्य लक्षण:'],
      [/Sensor Cross-Verification:/g, 'सेंसर डेटा से मिलान:'],
      [/Prescribed Dosage:/g, 'अनुशंसित पानी की खुराक:'],
      [/Soil Test Lab Report Agronomic Cross-Analysis/g, 'मृदा परीक्षण रिपोर्ट का कृषि विश्लेषण'],
      [/Field Photo Agronomic Diagnosis/g, 'खेत की तस्वीर का कृषि विश्लेषण'],
      [/Field Capacity/g, 'फील्ड कैपेसिटी'],
      [/Permanent Wilting Point/g, 'स्थायी म्लानि बिंदु'],
      [/Full Irrigation Required — Root Zone Depleted/g, 'पूर्ण सिंचाई आवश्यक — रूट ज़ोन में नमी खत्म'],
      [/Moderate Irrigation Recommended/g, 'मध्यम सिंचाई की अनुशंसा'],
      [/Moisture Optimal — Irrigation Withheld/g, 'नमी इष्टतम — सिंचाई रोकी गई'],
      [/Liters/g, 'लीटर'],
      [/hours/g, 'घंटे'],
      [/minutes/g, 'मिनट'],
      [/Dawn Shift/g, 'भोर पाली'],
      [/Dusk Shift/g, 'शाम पाली'],
    ];
    for (const [pattern, repl] of hiMap) {
      result = result.replace(pattern, repl);
    }
  } else if (targetLang === 'kn') {
    const knMap: [RegExp, string][] = [
      [/Hello! I am your \*\*Sasyam AI Agritech Copilot\*\*/g, '🙏 ನಮಸ್ಕಾರ! ನಾನು ನಿಮ್ಮ **ಸಸ್ಯಮ್ ಎಐ ಕೃಷಿ ಕೋಪೈಲಟ್**'],
      [/Current Root-Zone Vital Signs:/g, 'ಪ್ರಸ್ತುತ ಜಮೀನಿನ ಸ್ಥಿತಿ ಸಂಕ್ಷಿಪ್ತ ವಿವರ:'],
      [/Current Root Moisture:/g, 'ಪ್ರಸ್ತುತ ಬೇರಿನ ವಲಯದ ತೇವಾಂಶ:'],
      [/Soil Moisture:/g, 'ಮಣ್ಣಿನ ತೇವಾಂಶ:'],
      [/Target Water Depth:/g, 'ನೀಡಬೇಕಾದ ನೀರಿನ ಆಳ:'],
      [/Water Dosage:/g, 'ನೀಡಬೇಕಾದ ನೀರಿನ ಪ್ರಮಾಣ:'],
      [/Pump Runtime:/g, 'ಪಂಪ್ ಚಾಲನಾ ಸಮಯ:'],
      [/ML Recommendation:/g, 'ಎಂಎಲ್ ನೀರಾವರಿ ನಿರ್ಧಾರ:'],
      [/Common Inquiries You Can Ask Me:/g, 'ನೀವು ನನ್ನನ್ನು ಕೇಳಬಹುದಾದ ಪ್ರಮುಖ ಪ್ರಶ್ನೆಗಳು:'],
      [/Execute this recommendation using the action chips below:/g, 'ಕ್ರಮ ಕೈಗೊಳ್ಳಲು ಕೆಳಗಿನ ಬಟನ್‌ಗಳನ್ನು ಬಳಸಿ:'],
      [/Execute your irrigation plan directly below:/g, 'ನಿಮ್ಮ ನೀರಾವರಿ ಯೋಜನೆಯನ್ನು ಕೆಳಗೆ ನೇರವಾಗಿ ಆರಂಭಿಸಿ:'],
      [/Recommended Actions:/g, 'ಶಿಫಾರಸು ಮಾಡಿದ ಕ್ರಮಗಳು:'],
      [/Irrigate now/g, 'ಈಗಲೇ ನೀರು ಹಾಯಿಸಿ'],
      [/Schedule for next optimal window/g, 'ಮುಂದಿನ ಸೂಕ್ತ ಸಮಯದಲ್ಲಿ ವೇಳಾಪಟ್ಟಿ'],
      [/Schedule for a specific time/g, 'ನಿರ್ದಿಷ್ಟ ಸಮಯ ನಿಗದಿ'],
      [/Skip \(rain expected\)/g, 'ಮಳೆಯಿಂದ ರದ್ದು'],
      [/Confirmed Diagnosis:/g, 'ದೃಢಪಟ್ಟ ರೋಗನಿರ್ಣಯ:'],
      [/Visual Crop Symptoms:/g, 'ಬೆಳೆಯ ದೃಶ್ಯ ಲಕ್ಷಣಗಳು:'],
      [/Sensor Cross-Verification:/g, 'ಸೆನ್ಸಾರ್ ಡೇಟಾ ತಾಳೆ:'],
      [/Prescribed Dosage:/g, 'ಶಿಫಾರಸು ಮಾಡಿದ ನೀರಿನ ಪ್ರಮಾಣ:'],
      [/Soil Test Lab Report Agronomic Cross-Analysis/g, 'ಮಣ್ಣಿನ ಪರೀಕ್ಷಾ ವರದಿಯ ಕೃಷಿ ವಿಶ್ಲೇಷಣೆ'],
      [/Field Photo Agronomic Diagnosis/g, 'ಜಮೀನಿನ ಚಿತ್ರದ ಕೃಷಿ ರೋಗನಿರ್ಣಯ'],
      [/Field Capacity/g, 'ಫೀಲ್ಡ್ ಕೆಪಾಸಿಟಿ'],
      [/Permanent Wilting Point/g, 'ಖಾಯಂ ಬಾಡುವಿಕೆ ಬಿಂದು'],
      [/Full Irrigation Required — Root Zone Depleted/g, 'ಪೂರ್ಣ ನೀರಾವರಿ ಅಗತ್ಯ — ಬೇರಿನ ತೇವಾಂಶ ಕುಸಿದಿದೆ'],
      [/Moderate Irrigation Recommended/g, 'ಮಧ್ಯಮ ನೀರಾವರಿ ಶಿಫಾರಸು ಮಾಡಲಾಗಿದೆ'],
      [/Moisture Optimal — Irrigation Withheld/g, 'ತೇವಾಂಶ ಸೂಕ್ತವಾಗಿದೆ — ನೀರಾವರಿ ನಿಲ್ಲಿಸಲಾಗಿದೆ'],
      [/Liters/g, 'ಲೀಟರ್'],
      [/hours/g, 'ಗಂಟೆಗಳು'],
      [/minutes/g, 'ನಿಮಿಷಗಳು'],
      [/Dawn Shift/g, 'ಮುಂಜಾನೆ ಪಾಳಿ'],
      [/Dusk Shift/g, 'ಸಂಜೆ ಪಾಳಿ'],
    ];
    for (const [pattern, repl] of knMap) {
      result = result.replace(pattern, repl);
    }
  }

  return result;
}

/**
 * POST /api/chat/translate
 * Translates chat messages into the requested farmer language (en, hi, kn).
 */
export async function POST(req: NextRequest) {
  try {
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Authentication required' },
        { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const rateLimit = await checkUserRateLimit({
      farmerId: farmer.id,
      operation: 'sarvam_translate',
    });
    if (!rateLimit.allowed) {
      return buildRateLimitExceededResponse(rateLimit);
    }

    const body = await req.json();
    const { messages = [], targetLang = 'en', text } = body;

    const validLang: Language = targetLang === 'hi' || targetLang === 'kn' ? targetLang : 'en';

    // Single text translation mode
    if (typeof text === 'string') {
      const translated = await translateAgronomicText(text, validLang);
      return NextResponse.json({
        success: true,
        targetLang: validLang,
        translatedText: translated,
      });
    }

    // Message array translation mode
    if (Array.isArray(messages)) {
      const translatedMessages = await Promise.all(
        messages.map(async (msg: TranslateMessageItem) => {
          // Translate assistant and user messages
          if (msg.role === 'assistant' || msg.role === 'user') {
            const translatedContent = await translateAgronomicText(msg.content, validLang);
            return {
              ...msg,
              content: translatedContent,
            };
          }
          return msg;
        })
      );

      return NextResponse.json({
        success: true,
        targetLang: validLang,
        messages: translatedMessages,
      });
    }

    return NextResponse.json(
      { success: false, error: 'Provide text string or messages array to translate' },
      { status: 400 }
    );
  } catch (err: any) {
    console.error('[/api/chat/translate POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
