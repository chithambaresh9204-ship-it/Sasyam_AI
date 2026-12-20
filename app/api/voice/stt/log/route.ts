import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkUserRateLimit, buildRateLimitExceededResponse } from '@/lib/security/rate-limiter';

export const dynamic = 'force-dynamic';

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
      operation: 'sarvam_stt_log',
    });
    if (!rateLimit.allowed) {
      return buildRateLimitExceededResponse(rateLimit);
    }

    const body = await req.json();
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ success: false, error: 'A transcript is required.' }, { status: 400 });
    }

    const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
    const languageCode =
      typeof body.languageCode === 'string' && body.languageCode.length <= 20 ? body.languageCode : 'unknown';
    const audioBytes = Number(body.audioBytes);
    const confidenceScore = Number(body.confidenceScore);

    if (!transcript || transcript.length > 10_000 || !Number.isInteger(audioBytes) || audioBytes < 0) {
      return NextResponse.json(
        { success: false, error: 'A transcript and valid audio size are required.' },
        { status: 400 }
      );
    }

    const code = languageCode.toLowerCase();
    const detectedLanguage = code.includes('kn') ? 'kn' : code.includes('hi') ? 'hi' : 'en';
    await db.run(
      `INSERT INTO voice_interactions_log
       (farmer_id, audio_bytes, audio_mime, detected_language, language_code, transcript, confidence_score, provider, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
      [
        farmer.id,
        audioBytes,
        'audio/pcm;rate=16000',
        detectedLanguage,
        languageCode,
        transcript,
        Number.isFinite(confidenceScore) ? confidenceScore : 0,
        'sarvam-ai-saaras-v4-realtime',
      ]
    );

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[/api/voice/stt/log POST Error]:', error);
    return NextResponse.json(
      { success: false, error: 'Could not save the voice interaction.' },
      { status: 500 }
    );
  }
}
