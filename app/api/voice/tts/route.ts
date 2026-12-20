/**
 * POST /api/voice/tts
 * Text-to-Speech Endpoint for AI Copilot Voice Playback
 * 
 * Powered by Sarvam AI Indic Speech Synthesis (bulbul:v1) with Web Speech API fallback:
 * 1. Speaks copilot advice in the matching response language (Kannada / Hindi / English)
 * 2. Strips markdown asterisks and technical headers for natural spoken cadence
 * 3. Returns audio base64 payload or signals client-side browser synthesis
 */

import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkUserRateLimit, buildRateLimitExceededResponse } from '@/lib/security/rate-limiter';

export const dynamic = 'force-dynamic';

// In-Memory TTS Synthesis Cache to prevent redundant billing & latency on repeated responses
const ttsAudioCache = new Map<string, { audioBase64: string; mimeType: string; cachedAt: number }>();

function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/###\s+/g, '')
    .replace(/[*_#`~]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // [text](url) -> text
    .replace(/[-*•]\s+/g, '')               // bullets
    .replace(/\s+/g, ' ')
    .trim();
}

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
      operation: 'sarvam_tts',
    });
    if (!rateLimit.allowed) {
      return buildRateLimitExceededResponse(rateLimit);
    }

    const body = await req.json();
    const { text, language = 'en', speaker } = body;

    if (!text || typeof text !== 'string') {
      return NextResponse.json(
        { success: false, error: 'Text string is required for audio synthesis' },
        { status: 400 }
      );
    }

    const cleanText = cleanTextForSpeech(text).slice(0, 600); // capped for optimal latency

    // Map language
    let langCode = 'en-IN';
    let defaultSpeaker = 'meera';
    if (language === 'hi' || /[\u0900-\u097F]/.test(text)) {
      langCode = 'hi-IN';
      defaultSpeaker = 'meera';
    } else if (language === 'kn' || /[\u0C80-\u0CFF]/.test(text)) {
      langCode = 'kn-IN';
      defaultSpeaker = 'pavithra';
    }

    const cacheKey = `${langCode}:${speaker || defaultSpeaker}:${cleanText}`;
    if (ttsAudioCache.has(cacheKey)) {
      const cached = ttsAudioCache.get(cacheKey)!;
      return NextResponse.json({
        success: true,
        audioBase64: cached.audioBase64,
        mimeType: cached.mimeType,
        language: langCode,
        cleanText,
        cached: true,
        provider: 'sarvam-ai-bulbul-cached',
      });
    }

    const sarvamKey = process.env.SARVAM_API_KEY || CONFIG.SARVAM_API_KEY;

    // 1. Primary: Sarvam AI Indic Text-to-Speech
    if (sarvamKey && sarvamKey.trim().length > 0) {
      try {
        const baseUrl = (process.env.SARVAM_BASE_URL || CONFIG.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1').replace(/\/+$/, '');
        const res = await fetch(`${baseUrl}/text-to-speech`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'api-subscription-key': sarvamKey,
            Authorization: `Bearer ${sarvamKey}`,
          },
          body: JSON.stringify({
            inputs: [cleanText],
            target_language_code: langCode,
            speaker: speaker || defaultSpeaker,
            model: 'bulbul:v1',
          }),
        });

        if (res.ok) {
          const json = await res.json();
          const audioBase64 = json.audios?.[0];
          if (audioBase64) {
            // Evict oldest if cache exceeded size limit
            if (ttsAudioCache.size > 250) {
              const oldest = ttsAudioCache.keys().next().value;
              if (oldest) ttsAudioCache.delete(oldest);
            }
            ttsAudioCache.set(cacheKey, { audioBase64, mimeType: 'audio/wav', cachedAt: Date.now() });

            return NextResponse.json({
              success: true,
              audioBase64,
              mimeType: 'audio/wav',
              language: langCode,
              cleanText,
              provider: 'sarvam-ai-bulbul',
            });
          }
        } else {
          const errText = await res.text().catch(() => '');
          console.warn(`[Sarvam TTS] API notice (${res.status}): ${errText.slice(0, 200)}`);
        }
      } catch (sarvamErr: any) {
        console.warn('[Sarvam TTS] Network notice:', sarvamErr.message);
      }
    }

    // 2. Client-Side Speech Synthesis Signaling Fallback
    return NextResponse.json({
      success: true,
      useClientSynthesis: true,
      cleanText,
      language: langCode,
      provider: 'client-speech-synthesis',
    });
  } catch (err: any) {
    console.error('[/api/voice/tts POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'TTS generation failed' },
      { status: 500 }
    );
  }
}
