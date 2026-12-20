import asyncio
import logging
import os
from pathlib import Path
from typing import Any, Dict, Optional

import httpx
from dotenv import load_dotenv
from fastapi import APIRouter, File, Form, HTTPException, UploadFile

load_dotenv(Path(__file__).resolve().with_name(".env"))

logger = logging.getLogger(__name__)
router = APIRouter(tags=["Voice Transcription"])

MAX_AUDIO_BYTES = 10 * 1024 * 1024
MIN_AUDIO_BYTES = 50
PROVIDER_TIMEOUT_SECONDS = 30.0
SARVAM_SPEECH_TO_TEXT_URL = "https://api.sarvam.ai/speech-to-text"
SARVAM_SPEECH_TO_TEXT_MODEL = "saaras:v4"
SUPPORTED_AUDIO_TYPES = {
    "audio/aac",
    "audio/flac",
    "audio/mpeg",
    "audio/mp4",
    "audio/ogg",
    "audio/wav",
    "audio/webm",
    "audio/x-m4a",
    "audio/x-wav",
}
LANGUAGE_NAMES = {
    "as": "Assamese",
    "bn": "Bengali",
    "brx": "Bodo",
    "doi": "Dogri",
    "en": "English",
    "gu": "Gujarati",
    "hi": "Hindi",
    "kn": "Kannada",
    "ks": "Kashmiri",
    "kok": "Konkani",
    "mai": "Maithili",
    "ml": "Malayalam",
    "mni": "Manipuri",
    "mr": "Marathi",
    "ne": "Nepali",
    "or": "Odia",
    "pa": "Punjabi",
    "sa": "Sanskrit",
    "sat": "Santali",
    "sd": "Sindhi",
    "ta": "Tamil",
    "te": "Telugu",
    "ur": "Urdu",
}


class VoiceProviderError(Exception):
    pass


class VoiceProviderTimeout(VoiceProviderError):
    pass


class VoiceProviderAuthenticationError(VoiceProviderError):
    pass


class VoiceProviderRateLimitError(VoiceProviderError):
    pass


def _audio_signature_matches(audio: bytes, content_type: str) -> bool:
    if content_type == "audio/webm":
        return audio.startswith(b"\x1a\x45\xdf\xa3")
    if content_type == "audio/ogg":
        return audio.startswith(b"OggS")
    if content_type in {"audio/wav", "audio/x-wav"}:
        return audio.startswith(b"RIFF") and audio[8:12] == b"WAVE"
    if content_type in {"audio/mp4", "audio/x-m4a"}:
        return len(audio) >= 8 and audio[4:8] == b"ftyp"
    if content_type == "audio/mpeg":
        return audio.startswith(b"ID3") or (
            len(audio) >= 2 and audio[0] == 0xFF and audio[1] & 0xE0 == 0xE0
        )
    if content_type == "audio/aac":
        return len(audio) >= 2 and audio[0] == 0xFF and audio[1] & 0xF6 == 0xF0
    if content_type == "audio/flac":
        return audio.startswith(b"fLaC")
    return False


async def _request_sarvam(
    audio: bytes,
    filename: str,
    content_type: str,
    mode: str,
) -> Dict[str, Any]:
    api_key = os.getenv("SARVAM_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(
            status_code=503,
            detail="Speech transcription is not configured. Add SARVAM_API_KEY to the project .env file.",
        )

    try:
        async with httpx.AsyncClient(timeout=PROVIDER_TIMEOUT_SECONDS) as client:
            response = await client.post(
                SARVAM_SPEECH_TO_TEXT_URL,
                headers={"api-subscription-key": api_key},
                data={
                    "model": SARVAM_SPEECH_TO_TEXT_MODEL,
                    "language_code": "unknown",
                    "mode": mode,
                },
                files={"file": (filename, audio, content_type)},
            )
            response.raise_for_status()
            payload = response.json()
    except httpx.HTTPStatusError as exc:
        if exc.response.status_code in {401, 403}:
            raise VoiceProviderAuthenticationError from exc
        if exc.response.status_code == 429:
            raise VoiceProviderRateLimitError from exc
        raise VoiceProviderError from exc
    except httpx.TimeoutException as exc:
        raise VoiceProviderTimeout from exc
    except (httpx.HTTPError, ValueError) as exc:
        raise VoiceProviderError from exc

    if not isinstance(payload, dict):
        raise VoiceProviderError("The transcription service returned an invalid response.")
    return payload


def _normalized_language_code(provider_code: object) -> str:
    if not isinstance(provider_code, str) or not provider_code.strip():
        return "unknown"
    return provider_code.strip().lower().split("-", 1)[0]


@router.post("/voice/transcribe", summary="Transcribe multilingual farmer audio")
async def transcribe_voice(
    audio: Optional[UploadFile] = File(default=None),
    file: Optional[UploadFile] = File(default=None),
    translate_to_english: bool = Form(default=False),
):
    uploaded_audio = audio or file
    if uploaded_audio is None:
        raise HTTPException(status_code=400, detail="Please attach an audio recording.")

    content_type = (uploaded_audio.content_type or "").split(";", 1)[0].strip().lower()
    if content_type not in SUPPORTED_AUDIO_TYPES:
        raise HTTPException(
            status_code=415,
            detail="Unsupported audio format. Record audio as WebM, MP4, WAV, OGG, MP3, AAC, or FLAC.",
        )

    audio_bytes = await uploaded_audio.read(MAX_AUDIO_BYTES + 1)
    if len(audio_bytes) > MAX_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="Audio must be 10 MB or smaller.")
    if len(audio_bytes) < MIN_AUDIO_BYTES:
        raise HTTPException(
            status_code=400,
            detail="The recording is empty or too short. Please record your question again.",
        )
    if not _audio_signature_matches(audio_bytes, content_type):
        raise HTTPException(
            status_code=415,
            detail="The uploaded file does not appear to be a supported audio recording.",
        )

    filename = os.path.basename(uploaded_audio.filename or "farmer-voice")
    provider_requests = [
        _request_sarvam(audio_bytes, filename, content_type, "transcribe")
    ]
    if translate_to_english:
        provider_requests.append(
            _request_sarvam(audio_bytes, filename, content_type, "translate")
        )
    provider_results = await asyncio.gather(*provider_requests, return_exceptions=True)
    transcription_result = provider_results[0]

    if isinstance(transcription_result, HTTPException):
        raise transcription_result
    if isinstance(transcription_result, VoiceProviderTimeout):
        logger.warning("Sarvam transcription request timed out.")
        raise HTTPException(
            status_code=504,
            detail="Transcription took too long. Please try a shorter recording.",
        ) from None
    if isinstance(transcription_result, VoiceProviderAuthenticationError):
        logger.warning("Sarvam rejected the configured API key.")
        raise HTTPException(
            status_code=502,
            detail="Sarvam rejected the API key. Check that SARVAM_API_KEY is valid and active.",
        ) from None
    if isinstance(transcription_result, VoiceProviderRateLimitError):
        logger.warning("Sarvam transcription rate limit or quota was reached.")
        raise HTTPException(
            status_code=503,
            detail="Sarvam transcription is temporarily unavailable due to a rate limit or quota. Please try again later.",
        ) from None
    if isinstance(transcription_result, VoiceProviderError):
        logger.warning("Sarvam transcription request failed.")
        raise HTTPException(
            status_code=502,
            detail="Speech transcription is unavailable right now. Please try again.",
        ) from None
    if isinstance(transcription_result, BaseException):
        raise transcription_result
    if not isinstance(transcription_result, dict):
        raise HTTPException(
            status_code=502,
            detail="Speech transcription returned an invalid response. Please try again.",
        )
    transcription_response = transcription_result

    transcription = transcription_response.get("transcript")
    if not isinstance(transcription, str) or not transcription.strip():
        raise HTTPException(
            status_code=422,
            detail="No speech could be recognized. Please speak clearly and try again.",
        )

    provider_language_code = transcription_response.get("language_code")
    language_code = _normalized_language_code(provider_language_code)
    detected_language = LANGUAGE_NAMES.get(language_code, "Unknown")
    english_translation = None
    translation_error = None

    if translate_to_english:
        translation_result = provider_results[1]
        if isinstance(translation_result, HTTPException):
            logger.warning("English translation could not be configured.")
            translation_error = "English translation is unavailable right now."
        elif isinstance(translation_result, VoiceProviderTimeout):
            logger.warning("Sarvam translation request timed out.")
            translation_error = "English translation took too long and is unavailable."
        elif isinstance(translation_result, VoiceProviderAuthenticationError):
            logger.warning("Sarvam rejected the configured API key for translation.")
            translation_error = "Sarvam rejected the API key. Check that SARVAM_API_KEY is valid and active."
        elif isinstance(translation_result, VoiceProviderRateLimitError):
            logger.warning("Sarvam translation rate limit or quota was reached.")
            translation_error = "English translation is temporarily unavailable due to a rate limit or quota."
        elif isinstance(translation_result, VoiceProviderError):
            logger.warning("Sarvam translation request failed.")
            translation_error = "English translation is unavailable right now."
        elif isinstance(translation_result, BaseException):
            raise translation_result
        elif not isinstance(translation_result, dict):
            translation_error = "English translation returned an invalid response."
        else:
            translated_text = translation_result.get("transcript")
            if isinstance(translated_text, str) and translated_text.strip():
                english_translation = translated_text.strip()
            else:
                translation_error = "English translation was not returned."

    response: Dict[str, Any] = {
        "success": True,
        "detected_language": detected_language,
        "language_code": language_code,
        "transcription": transcription.strip(),
        "english_translation": english_translation,
        "processing_status": "completed",
    }
    if translation_error:
        response["translation_error"] = translation_error
    return response
