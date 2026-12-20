import os
import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from voice_transcription import (
    VoiceProviderError,
    VoiceProviderRateLimitError,
    VoiceProviderTimeout,
    router,
)


app = FastAPI()
app.include_router(router, prefix="/api")
client = TestClient(app)
WEBM_AUDIO = b"\x1a\x45\xdf\xa3" + (b"\x00" * 100)


class VoiceTranscriptionTests(unittest.TestCase):
    def test_missing_api_key_returns_configuration_error(self):
        with patch.dict(os.environ, {}, clear=True):
            with patch("voice_transcription.httpx.AsyncClient") as sarvam_client:
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                )

        self.assertEqual(response.status_code, 503)
        self.assertIn("SARVAM_API_KEY", response.json()["detail"])
        sarvam_client.assert_not_called()

    def test_transcribes_original_language_and_detects_tamil(self):
        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            with patch(
                "voice_transcription._request_sarvam",
                new_callable=AsyncMock,
                return_value={
                    "transcript": "மண்ணின் ஈரப்பதம் என்ன?",
                    "language_code": "ta-IN",
                },
            ) as request:
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(),
            {
                "success": True,
                "detected_language": "Tamil",
                "language_code": "ta",
                "transcription": "மண்ணின் ஈரப்பதம் என்ன?",
                "english_translation": None,
                "processing_status": "completed",
            },
        )
        self.assertEqual(request.await_args.args[3], "transcribe")

    def test_detects_supported_languages_and_preserves_original_transcripts(self):
        examples = [
            ("en-IN", "Soil moisture, please.", "English"),
            ("hi-IN", "मिट्टी की नमी कितनी है?", "Hindi"),
            ("te-IN", "నేల తేమ ఎంత?", "Telugu"),
            ("ml-IN", "മണ്ണിലെ ഈർപ്പം എത്രയാണ്?", "Malayalam"),
            ("kn-IN", "ಮಣ್ಣಿನ ತೇವಾಂಶ ಎಷ್ಟು?", "Kannada"),
        ]

        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            for language_code, transcript, language_name in examples:
                with self.subTest(language=language_code):
                    with patch(
                        "voice_transcription._request_sarvam",
                        new_callable=AsyncMock,
                        return_value={"transcript": transcript, "language_code": language_code},
                    ):
                        response = client.post(
                            "/api/voice/transcribe",
                            files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                        )

                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.json()["detected_language"], language_name)
                self.assertEqual(response.json()["transcription"], transcript)

    def test_uses_official_saaras_v4_endpoint_and_multipart_contract(self):
        provider_response = Mock()
        provider_response.raise_for_status.return_value = None
        provider_response.json.return_value = {
            "transcript": "மண்ணின் ஈரப்பதம் என்ன?",
            "language_code": "ta-IN",
        }
        sarvam_client = AsyncMock()
        sarvam_client.__aenter__.return_value = sarvam_client
        sarvam_client.__aexit__.return_value = False
        sarvam_client.post.return_value = provider_response

        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            with patch("voice_transcription.httpx.AsyncClient", return_value=sarvam_client):
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                )

        self.assertEqual(response.status_code, 200)
        request = sarvam_client.post.await_args
        self.assertEqual(request.args[0], "https://api.sarvam.ai/speech-to-text")
        self.assertEqual(request.kwargs["headers"], {"api-subscription-key": "test-key"})
        self.assertEqual(
            request.kwargs["data"],
            {"model": "saaras:v4", "language_code": "unknown", "mode": "transcribe"},
        )
        self.assertEqual(
            request.kwargs["files"]["file"],
            ("farmer.webm", WEBM_AUDIO, "audio/webm"),
        )

    def test_invalid_sarvam_key_returns_a_clear_error(self):
        provider_response = httpx.Response(
            403,
            request=httpx.Request("POST", "https://api.sarvam.ai/speech-to-text"),
            json={"error": {"code": "invalid_api_key_error", "message": "Invalid key"}},
        )
        sarvam_client = AsyncMock()
        sarvam_client.__aenter__.return_value = sarvam_client
        sarvam_client.__aexit__.return_value = False
        sarvam_client.post.return_value = provider_response

        with patch.dict(os.environ, {"SARVAM_API_KEY": "invalid-test-key"}):
            with patch("voice_transcription.httpx.AsyncClient", return_value=sarvam_client):
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                )

        self.assertEqual(response.status_code, 502)
        self.assertIn("API key", response.json()["detail"])

    def test_rate_limit_and_timeout_have_actionable_errors(self):
        failures = [
            (
                VoiceProviderRateLimitError("rate limited"),
                503,
                "rate limit or quota",
            ),
            (
                VoiceProviderTimeout("timed out"),
                504,
                "took too long",
            ),
        ]

        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            for failure, status_code, message in failures:
                with self.subTest(failure=type(failure).__name__):
                    with patch(
                        "voice_transcription._request_sarvam",
                        new_callable=AsyncMock,
                        side_effect=failure,
                    ):
                        response = client.post(
                            "/api/voice/transcribe",
                            files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                        )

                self.assertEqual(response.status_code, status_code)
                self.assertIn(message, response.json()["detail"])

    def test_translation_is_separate_and_optional(self):
        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            with patch(
                "voice_transcription._request_sarvam",
                new_callable=AsyncMock,
                side_effect=[
                    {"transcript": "வணக்கம்", "language_code": "ta-IN"},
                    {"transcript": "Hello"},
                ],
            ) as request:
                response = client.post(
                    "/api/voice/transcribe",
                    files={"file": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                    data={"translate_to_english": "true"},
                )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["transcription"], "வணக்கம்")
        self.assertEqual(response.json()["english_translation"], "Hello")
        self.assertEqual(request.await_args_list[0].args[3], "transcribe")
        self.assertEqual(request.await_args_list[1].args[3], "translate")

    def test_rejects_empty_unsupported_and_invalid_audio(self):
        empty_response = client.post(
            "/api/voice/transcribe",
            files={"audio": ("empty.webm", b"", "audio/webm")},
        )
        unsupported_response = client.post(
            "/api/voice/transcribe",
            files={"audio": ("voice.txt", b"not audio" * 20, "text/plain")},
        )
        invalid_signature_response = client.post(
            "/api/voice/transcribe",
            files={"audio": ("voice.webm", b"not a webm file" * 10, "audio/webm")},
        )

        self.assertEqual(empty_response.status_code, 400)
        self.assertEqual(unsupported_response.status_code, 415)
        self.assertEqual(invalid_signature_response.status_code, 415)

    def test_rejects_oversized_audio_before_provider_request(self):
        oversized_audio = b"\x1a\x45\xdf\xa3" + (b"\x00" * (10 * 1024 * 1024))
        with patch("voice_transcription._request_sarvam", new_callable=AsyncMock) as request:
            response = client.post(
                "/api/voice/transcribe",
                files={"audio": ("farmer.webm", oversized_audio, "audio/webm")},
            )

        self.assertEqual(response.status_code, 413)
        request.assert_not_awaited()

    def test_empty_provider_transcription_is_a_clear_no_speech_error(self):
        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            with patch(
                "voice_transcription._request_sarvam",
                new_callable=AsyncMock,
                return_value={"transcript": "  ", "language_code": "ta-IN"},
            ):
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                )

        self.assertEqual(response.status_code, 422)
        self.assertIn("No speech", response.json()["detail"])

    def test_translation_failure_keeps_original_transcription(self):
        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            with patch(
                "voice_transcription._request_sarvam",
                new_callable=AsyncMock,
                side_effect=[
                    {"transcript": "வணக்கம்", "language_code": "ta-IN"},
                    VoiceProviderError("provider unavailable"),
                ],
            ):
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                    data={"translate_to_english": "true"},
                )

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["transcription"], "வணக்கம்")
        self.assertIsNone(response.json()["english_translation"])
        self.assertIn("unavailable", response.json()["translation_error"])

    def test_transcription_provider_failure_is_reported(self):
        with patch.dict(os.environ, {"SARVAM_API_KEY": "test-key"}):
            with patch(
                "voice_transcription._request_sarvam",
                new_callable=AsyncMock,
                side_effect=VoiceProviderError("provider unavailable"),
            ):
                response = client.post(
                    "/api/voice/transcribe",
                    files={"audio": ("farmer.webm", WEBM_AUDIO, "audio/webm")},
                )

        self.assertEqual(response.status_code, 502)
        self.assertIn("Speech transcription is unavailable", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()
