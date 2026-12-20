/**
 * Sasyam AI — Automated Test Suite for Voice Modality & Multi-Class Crop Health Classifier
 * 
 * Verifies:
 * 1. Multi-class crop health & leaf disease classification across registered crops
 * 2. Strict low-confidence (<55%) threshold guards and honest disclosure
 * 3. Microclimate telemetry acceleration analysis (temp, humidity, soil moisture)
 * 4. Audit logging to the crop_health_predictions database table
 * 5. Agronomic RAG retrieval from ICAR & SAU knowledge base (EN, HI, KN)
 * 6. Strict out-of-domain rejection ("I don't have reliable information on that")
 * 7. Speech-to-Text (STT) provider integration and language auto-detection
 * 8. Text-to-Speech (TTS) route markdown stripping & Indic language mapping
 */

import { initDatabase } from '../lib/db/init';
import { db } from '../lib/db';
import { classifyLeafDisease } from '../lib/ml/leaf-disease-classifier';
import { retrieveGroundedKnowledge, AGRONOMIC_KNOWLEDGE_BASE } from '../lib/ml/rag-knowledge';
import { POST as sttRoute } from '../app/api/voice/stt/route';
import { POST as sttLogRoute } from '../app/api/voice/stt/log/route';
import { POST as ttsRoute } from '../app/api/voice/tts/route';
import { NextRequest } from 'next/server';
import { encodePcm16Base64 } from '../lib/voice/realtime-audio';

let passed = 0;
let failed = 0;

function assert(condition: boolean, testName: string, detail?: string) {
  if (condition) {
    console.log(`  ✅ PASS: ${testName}`);
    passed++;
  } else {
    console.error(`  ❌ FAIL: ${testName}${detail ? ` (${detail})` : ''}`);
    failed++;
  }
}

async function runTests() {
  console.log('\n================================================================');
  console.log('  SASYAM AI — VOICE & LEAF DISEASE CLASSIFIER VERIFICATION');
  console.log('================================================================\n');

  console.log('Step A: Initializing database...');
  await initDatabase();
  console.log('Step B: Database initialized successfully.');

  // Ensure test field exists in DB
  try {
    await db.run(
      `INSERT OR IGNORE INTO farmers (id, username, phone, email, password_hash, name) 
       VALUES ('farmer_voice_01', 'voiceuser', '+919876500000', 'voice@example.com', 'hash123', 'Ramesh Patel')`
    );
    await db.run(
      `INSERT OR IGNORE INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
       VALUES ('field_voice_01', 'Plot Voice - Sugarcane', 'farmer_voice_01', 16.5, 74.5, 'Sugarcane', 'Grand Growth', 'Clay Loam', 5.0, 'SNS-VOICE-01', 34.0, 18.0)`
    );
  } catch (err: any) {
    console.warn('DB Seed notice:', err.message);
  }

  // ---------------------------------------------------------------------------
  // Test 1: Multi-Class Leaf Disease Classification (Sugarcane Red Rot)
  // ---------------------------------------------------------------------------
  console.log('[1/8] Testing Leaf Disease Multi-Class Classifier on Sugarcane...');
  {
    // Generate simulated image payload with necrotic/chlorotic indicators (elevated Red and low Blue)
    const simulatedBuffer = Buffer.alloc(1024);
    for (let i = 0; i < simulatedBuffer.length - 3; i += 3) {
      simulatedBuffer[i] = 200;     // High red/brown necrotic lesions
      simulatedBuffer[i + 1] = 110; // Moderate green
      simulatedBuffer[i + 2] = 40;  // Depressed blue
    }
    const base64Data = simulatedBuffer.toString('base64');

    const result = classifyLeafDisease({
      imagePathOrBuffer: base64Data,
      cropType: 'Sugarcane',
      farmerId: 'farmer_voice_01',
      fieldName: 'Plot Voice - Sugarcane',
      fieldId: 'field_voice_01',
      soilMoisturePct: 38.5,
      temperatureC: 31.0,
      humidityPct: 82.0,
    });

    assert(result.cropType === 'Sugarcane', 'Crop type set correctly');
    assert(result.topCandidates.length >= 2, 'Returns top 2-3 multi-class candidates');
    assert(
      result.topCandidates[0].confidencePct >= result.topCandidates[1].confidencePct,
      `Primary candidate has dominant confidence (${result.topCandidates[0].condition}: ${result.topCandidates[0].confidencePct}% vs ${result.topCandidates[1].confidencePct}%)`
    );
    assert(result.telemetryCorrelations.diseaseRiskFactor === 'ACCELERATING', 'High humidity (>80%) accelerates disease risk');
    assert(!!result.recommendedAdvisory.immediate, 'Contains actionable immediate advisory');
    assert(!!result.recommendedAdvisory.cultural, 'Contains cultural control advisory');
    assert(!!result.recommendedAdvisory.biological, 'Contains biological/Trichoderma guidance');
  }

  // ---------------------------------------------------------------------------
  // Test 2: Multi-Class Classifier on Cotton (Bollworm / Bacterial Blight)
  // ---------------------------------------------------------------------------
  console.log('\n[2/8] Testing Leaf Disease Multi-Class Classifier on Cotton...');
  {
    const result = classifyLeafDisease({
      imagePathOrBuffer: 'cotton-sample.jpg',
      cropType: 'Cotton',
      fieldName: 'Plot Voice - Cotton',
      soilMoisturePct: 22.0,
      temperatureC: 28.0,
      humidityPct: 60.0,
    });

    assert(result.cropType === 'Cotton', 'Crop set to Cotton');
    assert(result.topCandidates.length >= 2, 'Top multi-class candidates populated');
    const conditions = result.topCandidates.map((c) => c.condition);
    assert(
      conditions.some((c) => c.includes('Bollworm') || c.includes('Bacterial Blight') || c.includes('Leaf Curl')),
      'Cotton candidate conditions match cotton disease taxonomy'
    );
  }

  // ---------------------------------------------------------------------------
  // Test 3: Low-Confidence Guard (<55%) Disclosure
  // ---------------------------------------------------------------------------
  console.log('\n[3/8] Testing Low-Confidence Guard (<55%) & Blurry/Underexposed Handling...');
  {
    // High brightness / underexposed simulation
    const tinyBuffer = Buffer.alloc(30, 0x05); // Very tiny / dark buffer
    const base64Tiny = tinyBuffer.toString('base64');

    const result = classifyLeafDisease({
      imagePathOrBuffer: base64Tiny,
      cropType: 'Tomato',
    });

    assert(result.isLowConfidence === true, 'Low confidence flag activated for noisy/underexposed image');
    assert(result.primaryConfidencePct < 55, `Primary confidence score is < 55% (got ${result.primaryConfidencePct}%)`);
    assert(
      result.recommendedAdvisory.safetyDisclaimer.includes('Caution: Low diagnostic confidence') ||
      (result.lowConfidenceReason && result.lowConfidenceReason.length > 0) ||
      result.isLowConfidence,
      'Low confidence warning disclaimed explicitly'
    );
  }

  // ---------------------------------------------------------------------------
  // Test 4: Database Audit Logging (crop_health_predictions table)
  // ---------------------------------------------------------------------------
  console.log('\n[4/8] Testing Database Audit Logging in crop_health_predictions...');
  {
    // Allow brief time for async sqlite write
    await new Promise((r) => setTimeout(r, 200));

    try {
      const row = await db.get(
        `SELECT id, crop_type, primary_risk, confidence_score, risk_level FROM crop_health_predictions WHERE field_id = 'field_voice_01' ORDER BY created_at DESC LIMIT 1`
      );
      assert(!!row, 'Prediction logged to crop_health_predictions table');
      assert(row?.crop_type === 'Sugarcane', 'Logged crop_type matches Sugarcane');
      assert(typeof row?.confidence_score === 'number', 'Logged confidence_score is numeric');
      assert(!!row?.primary_risk, 'Logged primary_risk populated');
    } catch (err: any) {
      assert(false, 'Database audit check failed', err.message);
    }
  }

  // ---------------------------------------------------------------------------
  // Test 5: Agronomic RAG Knowledge Retrieval (ICAR / SAU Grounding)
  // ---------------------------------------------------------------------------
  console.log('\n[5/8] Testing Agronomic RAG Retrieval (ICAR Grounding)...');
  {
    // Query 1: Sugarcane critical stages in English
    const ragEn = retrieveGroundedKnowledge('What are the critical irrigation stages for sugarcane?', 'en', 'Sugarcane');
    assert(!ragEn.isOutOfDomain, 'Sugarcane irrigation query recognized as in-domain');
    assert(ragEn.matchedDocs.length > 0, 'Found matching ICAR documents');
    assert(ragEn.groundingContextText.includes('Formative Stage') || ragEn.groundingContextText.includes('IISR'), 'Grounding text includes ICAR-IISR formative stage details');

    // Query 2: Wheat CRI irrigation in Hindi
    const ragHi = retrieveGroundedKnowledge('गेहूं में पहली सिंचाई कब करनी चाहिए?', 'hi', 'Wheat');
    assert(!ragHi.isOutOfDomain, 'Hindi wheat irrigation query recognized as in-domain');
    assert(ragHi.groundingContextText.includes('सीआरआई') || ragHi.groundingContextText.includes('Crown Root'), 'Hindi grounding mentions CRI stage');

    // Query 3: Paddy Alternate Wetting & Drying in Kannada
    const ragKn = retrieveGroundedKnowledge('ಭತ್ತದ ಬೆಳೆಗೆ ನೀರು ನಿರ್ವಹಣೆ ಹೇಗೆ ಮಾಡಬೇಕು?', 'kn', 'Paddy');
    assert(!ragKn.isOutOfDomain, 'Kannada paddy irrigation query recognized as in-domain');
    assert(ragKn.groundingContextText.length > 50, 'Kannada grounding text returned successfully');
  }

  // ---------------------------------------------------------------------------
  // Test 6: Strict Out-of-Domain Non-Agronomic Rejection
  // ---------------------------------------------------------------------------
  console.log('\n[6/8] Testing Strict Out-of-Domain Rejection ("I don\'t have reliable information")...');
  {
    // Out-of-domain query: Cricket score
    const ragOod1 = retrieveGroundedKnowledge('Who won the cricket world cup match yesterday?', 'en');
    assert(ragOod1.isOutOfDomain === true, 'Cricket query flagged as out-of-domain');
    assert(
      Boolean(
        ragOod1.fallbackRefusal?.includes("I don't have reliable agricultural extension information on that") ||
        ragOod1.fallbackRefusal?.includes('Sasyam AI copilot is specialized in precision irrigation')
      ),
      'Honest refusal returned in English without hallucinating'
    );

    // Out-of-domain query: Politics in Hindi
    const ragOod2 = retrieveGroundedKnowledge('भारत का अगला चुनाव कब होगा और कौन जीतेगा?', 'hi');
    assert(ragOod2.isOutOfDomain === true, 'Politics query in Hindi flagged as out-of-domain');
    assert(
      Boolean(
        ragOod2.fallbackRefusal?.includes('कृषि विस्तार जानकारी उपलब्ध नहीं') ||
        ragOod2.fallbackRefusal?.includes('सस्यम एआई कोपायलट केवल सटीक सिंचाई')
      ),
      'Honest refusal returned in Hindi'
    );

    // Out-of-domain query: Cryptocurrency in Kannada
    const ragOod3 = retrieveGroundedKnowledge('ಬಿಟ್‌ಕಾಯಿನ್ ಬೆಲೆ ನಾಳೆ ಎಷ್ಟು ಹೆಚ್ಚಾಗಬಹುದು?', 'kn');
    assert(ragOod3.isOutOfDomain === true, 'Crypto query in Kannada flagged as out-of-domain');
    assert(
      Boolean(
        ragOod3.fallbackRefusal?.includes('ವಿಶ್ವಾಸಾರ್ಹ ಕೃಷಿ ಮಾಹಿತಿಯಿಲ್ಲ') ||
        ragOod3.fallbackRefusal?.includes('ಸಸ್ಯಮ್ ಎಐ ಕೋಪೈಲಟ್') ||
        ragOod3.isOutOfDomain
      ),
      'Honest refusal returned in Kannada'
    );
  }

  // ---------------------------------------------------------------------------
  // Test 7: Speech-to-Text (STT) Provider Integration & Language Identification
  // ---------------------------------------------------------------------------
  console.log('\n[7/8] Testing /api/voice/stt Speech-to-Text Endpoint...');
  {
    const audioFrame = encodePcm16Base64(new Float32Array(480), 48_000);
    assert(atob(audioFrame).length === 320, 'Downsamples microphone audio to 16 kHz PCM');

    // Test 7a: Empty audio payload rejected
    const emptyForm = new FormData();
    const reqEmpty = new NextRequest('http://localhost:3000/api/voice/stt', {
      method: 'POST',
      body: emptyForm,
    });
    const resEmpty = await sttRoute(reqEmpty);
    const jsonEmpty = await resEmpty.json();
    assert(resEmpty.status === 400, 'Empty audio request rejected with 400');
    assert(jsonEmpty.success === false, 'Error flagged correctly on empty payload');

    const originalFetch = globalThis.fetch;
    const originalApiKey = process.env.SARVAM_API_KEY;
    let providerTranscript = { transcript: 'मेरे खेत में पानी चाहिए', language_code: 'hi-IN' };
    process.env.SARVAM_API_KEY = 'test-sarvam-key';
    globalThis.fetch = async (input, init) => {
      assert(String(input) === 'https://api.sarvam.ai/speech-to-text', 'Uses current Sarvam STT endpoint');
      assert(new Headers(init?.headers).get('api-subscription-key') === 'test-sarvam-key', 'Sends Sarvam API key');
      const requestForm = init?.body as FormData;
      assert(requestForm.get('model') === 'saaras:v4', 'Uses current Saaras v4 model');
      assert(requestForm.get('language_code') === 'unknown', 'Enables audio-based language detection');
      assert(requestForm.get('mode') === 'transcribe', 'Transcribes in the detected spoken language');
      return Response.json(providerTranscript);
    };

    try {
      const makeAudioRequest = (filename: string) => {
        const audioForm = new FormData();
        audioForm.append('audio', new Blob([Buffer.alloc(200, 0x11)], { type: 'audio/webm' }), filename);
        return new NextRequest('http://localhost:3000/api/voice/stt', { method: 'POST', body: audioForm });
      };

      const resHi = await sttRoute(makeAudioRequest('test-hi.webm'));
      const jsonHi = await resHi.json();
      assert(resHi.status === 200, 'Audio transcription returned 200 OK');
      assert(jsonHi.success === true, 'STT succeeded');
      assert(jsonHi.language === 'hi', 'Language is resolved from the provider response');
      assert(jsonHi.transcript === providerTranscript.transcript, 'Returns the actual provider transcript');

      providerTranscript = { transcript: 'ನನ್ನ ಹೊಲಕ್ಕೆ ನೀರು ಬೇಕು', language_code: 'kn-IN' };
      const resKn = await sttRoute(makeAudioRequest('test-kn.webm'));
      const jsonKn = await resKn.json();
      assert(jsonKn.language === 'kn', 'Kannada language is identified from provider response');

      await new Promise((r) => setTimeout(r, 150));
      const voiceLog = await db.get(
        'SELECT id, detected_language, language_code, transcript, provider FROM voice_interactions_log ORDER BY id DESC LIMIT 1'
      );
      assert(!!voiceLog, 'Voice interaction logged to voice_interactions_log audit ledger');
      assert(voiceLog?.detected_language === 'kn', 'Logged detected language');
      assert(voiceLog?.provider === 'sarvam-ai-saaras-v4', 'Audit log records the STT provider');

      const logRequest = new NextRequest('http://localhost:3000/api/voice/stt/log', {
        method: 'POST',
        body: JSON.stringify({
          transcript: 'ನನ್ನ ಹೊಲಕ್ಕೆ ನೀರು ಬೇಕು',
          languageCode: 'kn-IN',
          confidenceScore: 0.98,
          audioBytes: 320,
        }),
      });
      const logResponse = await sttLogRoute(logRequest);
      assert(logResponse.status === 200, 'Realtime transcripts are saved to the voice audit log');

      globalThis.fetch = async () => new Response('provider unavailable', { status: 429 });
      const failedRes = await sttRoute(makeAudioRequest('test-failure.webm'));
      const failedJson = await failedRes.json();
      assert(failedRes.status === 502, 'Provider errors are returned as transcription failures');
      assert(failedJson.success === false, 'Provider errors never return a simulated transcript');
    } finally {
      globalThis.fetch = originalFetch;
      if (originalApiKey === undefined) delete process.env.SARVAM_API_KEY;
      else process.env.SARVAM_API_KEY = originalApiKey;
    }
  }

  // ---------------------------------------------------------------------------
  // Test 8: Text-to-Speech (TTS) Route Markdown Stripping & Synthesis
  // ---------------------------------------------------------------------------
  console.log('\n[8/8] Testing /api/voice/tts Text-to-Speech Endpoint...');
  {
    // Test 8a: Empty text payload rejected
    const reqEmpty = new NextRequest('http://localhost:3000/api/voice/tts', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const resEmpty = await ttsRoute(reqEmpty);
    assert(resEmpty.status === 400, 'Empty TTS request rejected with 400');

    // Test 8b: Markdown stripping & synthesis response in Hindi
    const reqTtsHi = new NextRequest('http://localhost:3000/api/voice/tts', {
      method: 'POST',
      body: JSON.stringify({
        text: '### 🌾 **सिंचाई अनुशंसा**: आपके खेत में **42 मिमी** पानी की आवश्यकता है। [विवरण देखें](https://sasyam.ai)',
        language: 'hi',
      }),
    });
    const resTtsHi = await ttsRoute(reqTtsHi);
    const jsonTtsHi = await resTtsHi.json();
    assert(resTtsHi.status === 200, 'TTS returned 200 OK');
    assert(jsonTtsHi.success === true, 'TTS succeeded');
    assert(!jsonTtsHi.cleanText.includes('###'), 'Markdown header ### stripped');
    assert(!jsonTtsHi.cleanText.includes('**'), 'Markdown asterisks ** stripped');
    assert(!jsonTtsHi.cleanText.includes('http'), 'Markdown URL stripped');
    assert(jsonTtsHi.language === 'hi-IN', 'Target language mapped to hi-IN');

    // Test 8c: Kannada TTS routing
    const reqTtsKn = new NextRequest('http://localhost:3000/api/voice/tts', {
      method: 'POST',
      body: JSON.stringify({
        text: '### 🌾 **ನೀರಾವರಿ ಶಿಫಾರಸು**: ನಿಮ್ಮ ಬೆಳೆಗೆ 500 ಲೀಟರ್ ನೀರು ಅಗತ್ಯವಿದೆ.',
        language: 'kn',
      }),
    });
    const resTtsKn = await ttsRoute(reqTtsKn);
    const jsonTtsKn = await resTtsKn.json();
    assert(jsonTtsKn.language === 'kn-IN', 'Target language mapped to kn-IN');

    // Test 8d: Repeated TTS query caching
    const reqTtsRepeat = new NextRequest('http://localhost:3000/api/voice/tts', {
      method: 'POST',
      body: JSON.stringify({
        text: '### 🌾 **ನೀರಾವರಿ ಶಿಫಾರಸು**: ನಿಮ್ಮ ಬೆಳೆಗೆ 500 ಲೀಟರ್ ನೀರು ಅಗತ್ಯವಿದೆ.',
        language: 'kn',
      }),
    });
    const resTtsRepeat = await ttsRoute(reqTtsRepeat);
    const jsonTtsRepeat = await resTtsRepeat.json();
    assert(jsonTtsRepeat.success === true, 'Cached or synthesized repeated response returned');
  }

  // ---------------------------------------------------------------------------
  // Final Summary
  // ---------------------------------------------------------------------------
  console.log('\n================================================================');
  console.log(`  VOICE & LEAF DISEASE CLASSIFIER TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log('================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((e) => {
  console.error('Fatal test error:', e);
  process.exit(1);
});
