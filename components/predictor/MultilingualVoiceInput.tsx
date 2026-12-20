'use client';

import { useEffect, useRef, useState } from 'react';

interface VoiceTranscriptionResponse {
  success: boolean;
  detected_language: string;
  language_code: string;
  transcription: string;
  english_translation: string | null;
  translation_error?: string;
  detail?: string;
}

interface MultilingualVoiceInputProps {
  onClose: () => void;
  onUseTranscript: (transcription: string, languageCode: string, languageName: string) => void;
}

const MAX_RECORDING_SECONDS = 60;
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const TRANSCRIPTION_TIMEOUT_MS = 35_000;

function formatDuration(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return `${minutes}:${remainder.toString().padStart(2, '0')}`;
}

function getRecordingMimeType() {
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  return candidates.find((mimeType) => MediaRecorder.isTypeSupported(mimeType)) || '';
}

function getRecordingExtension(mimeType: string) {
  if (mimeType.includes('webm')) return 'webm';
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4')) return 'mp4';
  if (mimeType.includes('wav')) return 'wav';
  return 'audio';
}

export default function MultilingualVoiceInput({
  onClose,
  onUseTranscript,
}: MultilingualVoiceInputProps) {
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioStatus, setAudioStatus] = useState('Ready to record');
  const [translateToEnglish, setTranslateToEnglish] = useState(false);
  const [result, setResult] = useState<VoiceTranscriptionResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const maxDurationTimerRef = useRef<number | null>(null);
  const durationRef = useRef(0);
  const abortControllerRef = useRef<AbortController | null>(null);

  const stopTimers = () => {
    if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
    if (maxDurationTimerRef.current !== null) window.clearTimeout(maxDurationTimerRef.current);
    recordingTimerRef.current = null;
    maxDurationTimerRef.current = null;
  };

  const stopTracks = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  };

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current !== null) window.clearInterval(recordingTimerRef.current);
      if (maxDurationTimerRef.current !== null) window.clearTimeout(maxDurationTimerRef.current);
      abortControllerRef.current?.abort();
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.onstop = null;
        recorder.stop();
      }
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    };
  }, []);

  const transcribe = async (recording: Blob) => {
    if (recording.size > MAX_UPLOAD_BYTES) {
      setError('This recording is over 10 MB. Please record a shorter question.');
      setAudioStatus('Recording too large');
      return;
    }

    if (recording.size < 50) {
      setError('No audio was captured. Check your microphone and try again.');
      setAudioStatus('No audio detected');
      return;
    }

    setIsProcessing(true);
    setError(null);
    setAudioStatus('Sending audio for language detection and transcription...');
    const formData = new FormData();
    const mimeType = recording.type || 'audio/webm';
    formData.append('audio', recording, `farmer-voice.${getRecordingExtension(mimeType)}`);
    formData.append('translate_to_english', String(translateToEnglish));

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TRANSCRIPTION_TIMEOUT_MS);

    try {
      const apiBaseUrl = (
        process.env.NEXT_PUBLIC_IRRIGATION_API_URL || 'http://127.0.0.1:8000'
      ).replace(/\/+$/, '');
      const response = await fetch(`${apiBaseUrl}/api/voice/transcribe`, {
        method: 'POST',
        body: formData,
        signal: controller.signal,
      });

      let payload: VoiceTranscriptionResponse;
      try {
        payload = (await response.json()) as VoiceTranscriptionResponse;
      } catch {
        throw new Error('The transcription service returned an unreadable response.');
      }

      if (!response.ok || !payload.success) {
        throw new Error(payload.detail || 'Transcription failed. Please try again.');
      }

      if (!payload.transcription?.trim()) {
        throw new Error('No speech could be recognized. Please speak clearly and try again.');
      }

      setResult(payload);
      setAudioStatus(`Recording processed (${formatDuration(durationRef.current)})`);
    } catch (requestError) {
      if (controller.signal.aborted && !timedOut) return;
      if (timedOut) {
        setError('Transcription is taking too long. Try a shorter recording or check your connection.');
      } else if (
        requestError instanceof TypeError &&
        requestError.message.toLowerCase().includes('fetch')
      ) {
        setError('Could not reach the Python voice service. Check that the API is running on port 8000.');
      } else if (requestError instanceof Error) {
        setError(requestError.message);
      } else {
        setError('Transcription failed. Please try again.');
      }
      setAudioStatus('Transcription failed');
    } finally {
      window.clearTimeout(timeoutId);
      abortControllerRef.current = null;
      setIsProcessing(false);
    }
  };

  const startRecording = async () => {
    setError(null);
    setResult(null);
    setRecordingSeconds(0);
    durationRef.current = 0;
    chunksRef.current = [];

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Audio recording is not supported in this browser. Try a recent version of Chrome, Edge, or Safari.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      const mimeType = getRecordingMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };
      recorder.onerror = () => {
        stopTimers();
        recorder.onstop = null;
        if (recorder.state !== 'inactive') recorder.stop();
        stopTracks();
        setIsRecording(false);
        setAudioStatus('Recording failed');
        setError('The microphone recording failed. Please try again.');
      };
      recorder.onstop = () => {
        stopTimers();
        stopTracks();
        setIsRecording(false);
        const recording = new Blob(chunksRef.current, {
          type: recorder.mimeType || mimeType || 'audio/webm',
        });
        setAudioStatus(`Recording captured (${formatDuration(durationRef.current)})`);
        void transcribe(recording);
      };
      recorder.start();
      setIsRecording(true);
      setAudioStatus('Recording in progress');
      recordingTimerRef.current = window.setInterval(() => {
        durationRef.current += 1;
        setRecordingSeconds(durationRef.current);
      }, 1000);
      maxDurationTimerRef.current = window.setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, MAX_RECORDING_SECONDS * 1000);
    } catch (recordingError) {
      stopTracks();
      const errorName =
        recordingError instanceof DOMException ? recordingError.name : '';
      setAudioStatus('Could not start recording');
      if (errorName === 'NotAllowedError' || errorName === 'PermissionDeniedError') {
        setError('Microphone access was denied. Allow microphone access in your browser settings, then try again.');
      } else if (errorName === 'NotFoundError') {
        setError('No microphone was found. Connect a microphone and try again.');
      } else {
        setError('Could not start the microphone. Check its connection and browser permissions.');
      }
    }
  };

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder?.state === 'recording') {
      recorder.stop();
    }
  };

  const retryRecording = () => {
    setResult(null);
    setError(null);
    setAudioStatus('Ready to record again');
    void startRecording();
  };

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/55 p-3 sm:p-6"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isRecording && !isProcessing) onClose();
      }}
    >
      <section
        className="w-full max-w-lg overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-labelledby="voice-input-title"
      >
        <header className="flex items-start justify-between gap-4 border-b border-line bg-gradient-to-r from-emerald-950 to-surface-dark px-5 py-4 text-white">
          <div>
            <h2 id="voice-input-title" className="text-base font-bold">
              Multilingual voice input
            </h2>
            <p className="mt-1 text-xs text-white/75">
              Speak naturally. We&apos;ll detect the language automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full p-1 text-white/80 hover:bg-white/10 hover:text-white"
            aria-label="Close voice input"
          >
            <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none" stroke="currentColor">
              <path d="m6 6 12 12M18 6 6 18" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between rounded-xl bg-bg px-4 py-3 text-xs">
            <span className="font-medium text-ink">Audio status</span>
            <span className="flex items-center gap-2 text-muted">
              {isRecording ? (
                <span className="h-2 w-2 animate-pulse rounded-full bg-rose-500" />
              ) : isProcessing ? (
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-emerald-600 border-t-transparent" />
              ) : (
                <span className="h-2 w-2 rounded-full bg-emerald-500" />
              )}
              {audioStatus}
            </span>
          </div>

          <div className="flex flex-col items-center rounded-2xl border border-line bg-surface-light/50 px-4 py-6 text-center">
            <div
              className={`mb-3 flex h-16 w-16 items-center justify-center rounded-full ${
                isRecording ? 'animate-pulse bg-rose-500/15 text-rose-600' : 'bg-emerald-600/10 text-emerald-700'
              }`}
            >
              <svg className="h-8 w-8" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <path
                  d="M12 15a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v7a3 3 0 0 0 3 3Zm7-3a7 7 0 0 1-14 0m7 7v3m-4 0h8"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <p className="text-sm font-semibold text-ink">
              {isRecording ? 'Listening to your question' : isProcessing ? 'Transcribing your recording' : 'Ready when you are'}
            </p>
            <p className="mt-1 text-xs text-muted">
              {isRecording
                ? `Recording ${formatDuration(recordingSeconds)} of ${formatDuration(MAX_RECORDING_SECONDS)}`
                : 'Record up to 60 seconds. Tamil, English, Hindi, Telugu, Malayalam, and more.'}
            </p>
          </div>

          <label className="flex cursor-pointer items-start gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={translateToEnglish}
              onChange={(event) => setTranslateToEnglish(event.target.checked)}
              disabled={isRecording || isProcessing || Boolean(result)}
              className="mt-0.5 accent-emerald-700"
            />
            <span>Also request an optional English translation (keeps the original transcript unchanged)</span>
          </label>

          {error && (
            <div
              className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2.5 text-xs text-rose-700"
              role="alert"
            >
              {error}
            </div>
          )}

          {result && (
            <div className="space-y-3 rounded-xl border border-emerald-600/20 bg-emerald-600/5 p-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
                  Detected language
                </p>
                <p className="mt-1 text-sm font-semibold text-ink">
                  {result.detected_language}
                  {result.language_code === 'unknown' && (
                    <span className="ml-2 text-xs font-normal text-muted">
                      Language could not be identified with confidence
                    </span>
                  )}
                </p>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
                  Original transcription
                </p>
                <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-ink">
                  {result.transcription}
                </p>
              </div>
              {translateToEnglish && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
                    English translation
                  </p>
                  {result.english_translation ? (
                    <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-ink">
                      {result.english_translation}
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-muted">
                      {result.translation_error || 'No English translation was returned.'}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            {result ? (
              <>
                <button
                  type="button"
                  onClick={retryRecording}
                  disabled={isProcessing}
                  className="rounded-full border border-line px-4 py-2 text-xs font-semibold text-ink hover:bg-bg disabled:opacity-50"
                >
                  Record again
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUseTranscript(
                      result.transcription,
                      result.language_code,
                      result.detected_language,
                    )
                  }
                  className="rounded-full bg-emerald-700 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-800"
                >
                  Use original transcript
                </button>
              </>
            ) : isRecording ? (
              <button
                type="button"
                onClick={stopRecording}
                className="rounded-full bg-rose-600 px-5 py-2.5 text-xs font-semibold text-white hover:bg-rose-700"
              >
                Stop recording
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void startRecording()}
                disabled={isProcessing}
                className="rounded-full bg-emerald-700 px-5 py-2.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:cursor-wait disabled:opacity-60"
              >
                {isProcessing ? 'Processing audio...' : error ? 'Try again' : 'Start recording'}
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
