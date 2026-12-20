/**
 * POST /api/predictor/chat
 * Dedicated Server-Sent Events (SSE) streaming endpoint for LLM Predictor Chatbot
 */
import { NextRequest, NextResponse } from 'next/server';
import { streamAgronomicAdvice, ChatMessage } from '@/lib/ml/llm-advisor';
import { SerializedPredictionContext } from '@/lib/ml/chat-context';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess, UserRole } from '@/lib/auth/rbac';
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

    const body = await req.json();
    const {
      session_id = `sess-${Date.now()}`,
      prediction_context,
      conversation_history = [],
      user_message,
      lang = 'en',
      attachments = [],
    } = body;

    if (!user_message || typeof user_message !== 'string') {
      return NextResponse.json(
        { success: false, error: 'User message string is required' },
        { status: 400 }
      );
    }

    if (!prediction_context || !prediction_context.inputs || !prediction_context.outputs) {
      return NextResponse.json(
        { success: false, error: 'Valid prediction_context payload is required' },
        { status: 400 }
      );
    }

    let accessRole: UserRole | null = null;
    const rawFieldId = prediction_context.inputs?.field_id;
    if (typeof rawFieldId === 'string' && rawFieldId.trim().length > 0) {
      const access = await checkFieldAccess(farmer.id, rawFieldId.trim(), 'VIEW');
      if (!access.allowed) {
        return NextResponse.json(
          { success: false, error: access.error || 'Access denied for this field' },
          { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
        );
      }
      accessRole = access.role;
    }

    const rateLimit = await checkUserRateLimit({
      farmerId: farmer.id,
      operation: 'sarvam_chat',
    });
    if (!rateLimit.allowed) {
      return buildRateLimitExceededResponse(rateLimit);
    }

    const context: SerializedPredictionContext = prediction_context;
    const history: ChatMessage[] = Array.isArray(conversation_history) ? conversation_history : [];

    // Create ReadableStream for SSE
    const stream = new ReadableStream({
      async start(controller) {
        const encoder = new TextEncoder();

        try {
          // Stream tokens
          const tokenGenerator = streamAgronomicAdvice({
            sessionId: session_id,
            context,
            conversationHistory: history,
            userMessage: user_message,
            lang: lang === 'hi' || lang === 'kn' ? lang : 'en',
            attachments: Array.isArray(attachments) ? attachments : [],
          });

          for await (const token of tokenGenerator) {
            const sseChunk = `data: ${JSON.stringify({ token })}\n\n`;
            controller.enqueue(encoder.encode(sseChunk));
          }

          // Evaluate action triggers based on prediction context
          const rainProb = Number(context.inputs?.forecast_rain_prob_pct || 0);
          const rainMm = Number(context.inputs?.forecast_rain_48h_mm || 0);
          const canSkipRain = rainProb >= 60 && rainMm >= 5.0;
          const recDepthMm = Number(context.outputs?.recommended_water_mm || 0);
          const hasWateringNeed = recDepthMm > 0 || context.outputs?.action === 'IRRIGATE_FULL' || context.outputs?.action === 'IRRIGATE_MODERATE';

          // Conversational Field-Data Intake detection
          const isFieldRegistration = /register|add\s+field|create\s+field|नया\s+खेत|खेत\s+पंजीकृत|ಹೊಸ\s+ಜಮೀನು/i.test(user_message);
          let canRegisterField = false;
          let fieldToRegister: any = undefined;

          if (isFieldRegistration) {
            const nameMatch = user_message.match(/(?:named?|called?|field\s+)(\b[A-Za-z0-9\s_-]+?\b)(?:,|\s+with|\s+for|\s+of|$)/i);
            const cropMatch = user_message.match(/(cotton|wheat|sugarcane|paddy|rice|maize|tomato|chilli|कपास|गेहूं|गन्ना|टमाटर|ಹತ್ತಿ|ಗೋಧಿ|ಕಬ್ಬು)/i);
            const areaMatch = user_message.match(/(\d+(?:\.\d+)?)\s*(?:acres?|acre|ac|एकड़|ಎಕರೆ)/i);
            const soilMatch = user_message.match(/(black(?:\s+clay)?|red(?:\s+loam)?|alluvial|sandy(?:\s+loam)?|clay(?:\s+loam)?|काली|लाल|ಬೆಳೆಯ|ಮಣ್ಣು)/i);
            const stageMatch = user_message.match(/(flowering|vegetative|initial|mid-season|maturity|फूल|विकास|ಹೂಬಿಡುವ)/i);

            fieldToRegister = {
              name: nameMatch ? nameMatch[1].trim() : 'Field 2',
              cropType: cropMatch ? cropMatch[1] : 'Wheat',
              cropStage: stageMatch ? stageMatch[1] : 'Vegetative',
              soilType: soilMatch ? soilMatch[1] : 'Black Clay',
              areaAcres: areaMatch ? parseFloat(areaMatch[1]) : 4.0,
            };
            canRegisterField = true;
          }

          const isReadOnlyViewer = accessRole === 'VIEWER';

          // Final completion packet with action triggers
          const doneChunk = `data: ${JSON.stringify({
            done: true,
            session_id,
            actions: {
              canIrrigateNow: !isReadOnlyViewer && hasWateringNeed,
              canScheduleOptimal: !isReadOnlyViewer && hasWateringNeed,
              canScheduleCustom: !isReadOnlyViewer && hasWateringNeed,
              canSkipRain: !isReadOnlyViewer && canSkipRain,
              canRegisterField: !isReadOnlyViewer && canRegisterField,
              fieldToRegister: !isReadOnlyViewer ? fieldToRegister : undefined,
              fieldId: context.inputs?.field_id || 'field_01',
              recommendedWaterMm: context.outputs?.recommended_water_mm || 0,
              recommendedVolumeLiters: context.outputs?.recommended_volume_liters || 0,
              pumpDurationFormatted: context.outputs?.pump_duration_formatted || '0m',
              rainForecastMm: rainMm,
              rainProbPct: rainProb,
            },
          })}\n\n`;
          controller.enqueue(encoder.encode(doneChunk));
          controller.close();
        } catch (err: any) {
          console.error('[SSE Stream Error]:', err);
          const errorChunk = `data: ${JSON.stringify({ error: err.message || 'Stream processing error', done: true })}\n\n`;
          controller.enqueue(encoder.encode(errorChunk));
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  } catch (err: any) {
    console.error('[/api/predictor/chat POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  const farmer = await getStrictlyAuthenticatedFarmer(req);
  if (!farmer) {
    return NextResponse.json(
      { success: false, error: 'Authentication required' },
      { status: 401, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
  const hasSarvamKey = Boolean(process.env.SARVAM_API_KEY && process.env.SARVAM_API_KEY.trim().length > 0);
  return NextResponse.json({
    success: true,
    provider: 'sarvam-ai',
    providerName: 'Sarvam AI Indic LLM Engine',
    model: process.env.SARVAM_MODEL || 'sarvam-105b-conversations',
    hasLiveKey: hasSarvamKey,
    supportedLanguages: ['en', 'hi', 'kn'],
    status: hasSarvamKey ? 'ONLINE_SARVAM_CLOUD' : 'ONLINE_INDIC_ENGINE',
  });
}
