/**
 * POST /api/voice/stt
 * Speech-to-Text Endpoint with Audio-Stage Language Auto-Detection.
 * Uses Sarvam AI's current Saaras v4 model for Indic audio with automatic language detection.
 */

import { NextRequest, NextResponse } from 'next/server';
import { CONFIG } from '@/lib/config';
import { db } from '@/lib/db';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkUserRateLimit, buildRateLimitExceededResponse } from '@/lib/security/rate-limiter';

export const dynamic = 'force-dynamic';

async function logVoiceInteraction(data: {
  farmerId?: string;
  sessionId?: string;
  audioBytes: number;
  audioMime: string;
  detectedLanguage: string;
  languageCode: string;
  transcript: string;
  confidenceScore: number;
  provider: string;
}) {
  try {
    await db.run(
      `INSERT INTO voice_interactions_log
       (farmer_id, session_id, audio_bytes, audio_mime, detected_language, language_code, transcript, confidence_score, provider, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [
        data.farmerId || 'farmer_01',
        data.sessionId || null,
        data.audioBytes,
        data.audioMime,
        data.detectedLanguage,
        data.languageCode,
        data.transcript,
        data.confidenceScore,
        data.provider,
      ]
    );
  } catch (err: any) {
    console.warn('[Voice Log Notice]:', err.message);
  }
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
      operation: 'sarvam_stt',
    });
    if (!rateLimit.allowed) {
      return buildRateLimitExceededResponse(rateLimit);
    }

    const formData = await req.formData();
    const audioFile = (formData.get('audio') || formData.get('file')) as File | null;
    if (!audioFile) {
      return NextResponse.json(
        { success: false, error: 'Audio file payload is required in form-data' },
        { status: 400 }
      );
    }

    const arrayBuffer = await audioFile.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    if (buffer.length < 50) {
      return NextResponse.json(
        { success: false, error: 'Audio recording too short or empty' },
        { status: 400 }
      );
    }

    const sarvamKey = (process.env.SARVAM_API_KEY || CONFIG.SARVAM_API_KEY).trim();
    if (!sarvamKey) {
      return NextResponse.json(
        { success: false, error: 'Speech transcription is not configured. Set SARVAM_API_KEY.' },
        { status: 503 }
      );
    }

    const sarvamFormData = new FormData();
    const blob = new Blob([buffer], { type: audioFile.type || 'audio/webm' });
    sarvamFormData.append('file', blob, audioFile.name || 'speech.webm');
    sarvamFormData.append('model', 'saaras:v4');
    sarvamFormData.append('language_code', 'unknown');
    sarvamFormData.append('mode', 'transcribe');
    sarvamFormData.append(
      'keyterms',
      JSON.stringify(['irrigation', 'soil moisture', 'sugarcane', 'paddy', 'cotton', 'pump', 'motor'])
    );

    const baseUrl = (process.env.SARVAM_BASE_URL || CONFIG.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1')
      .replace(/\/v1\/?$/, '')
      .replace(/\/+$/, '');
    let res: Response;
    try {
      res = await fetch(`${baseUrl}/speech-to-text`, {
        method: 'POST',
        headers: { 'api-subscription-key': sarvamKey },
        body: sarvamFormData,
        signal: AbortSignal.timeout(30_000),
      });
    } catch (providerErr) {
      console.error('[Sarvam STT] Request failed:', providerErr);
      return NextResponse.json(
        { success: false, error: 'Speech transcription service is unavailable. Please try again.' },
        { status: 502 }
      );
    }

    if (!res.ok) {
      const errorDetail = await res.text().catch(() => '');
      console.error(`[Sarvam STT] API error (${res.status}): ${errorDetail.slice(0, 200)}`);
      return NextResponse.json(
        { success: false, error: 'Speech transcription failed. Please try again.' },
        { status: 502 }
      );
    }

    const json = await res.json();
    const transcript = typeof json.transcript === 'string' ? json.transcript.trim() : '';
    if (!transcript) {
      return NextResponse.json(
        { success: false, error: 'No speech could be recognized. Please speak clearly and try again.' },
        { status: 422 }
      );
    }

    const languageCode = typeof json.language_code === 'string' ? json.language_code : 'unknown';
    const detectedCode = languageCode.toLowerCase();
    let detectedLang: 'en' | 'hi' | 'kn' = 'en';
    if (detectedCode.includes('kn') || /[\u0C80-\u0CFF]/.test(transcript)) {
      detectedLang = 'kn';
    } else if (detectedCode.includes('hi') || /[\u0900-\u097F]/.test(transcript)) {
      detectedLang = 'hi';
    }

    const sessionIdParam = (formData.get('sessionId') as string) || undefined;

    logVoiceInteraction({
      farmerId: farmer.id,
      sessionId: sessionIdParam,
      audioBytes: buffer.length,
      audioMime: audioFile.type || 'audio/webm',
      detectedLanguage: detectedLang,
      languageCode,
      transcript,
      confidenceScore: typeof json.language_probability === 'number' ? json.language_probability : 0,
      provider: 'sarvam-ai-saaras-v4',
    });

    return NextResponse.json({
      success: true,
      transcript,
      languageCode,
      language: detectedLang,
      provider: 'sarvam-ai-saaras-v4',
      audioBytes: buffer.length,
    });
  } catch (err: any) {
    console.error('[/api/voice/stt POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Speech-to-text processing failed' },
      { status: 500 }
    );
  }
}
