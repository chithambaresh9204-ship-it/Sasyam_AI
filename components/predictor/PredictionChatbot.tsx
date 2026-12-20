'use client';

import React, { useState, useEffect, useRef } from 'react';
import { MLPredictionOutput } from '@/lib/ml/predictor';
import { serializePredictionContext } from '@/lib/ml/chat-context';
import { Language, translateCrop, translateStage } from '@/lib/i18n';
import MultilingualVoiceInput from './MultilingualVoiceInput';
export interface ChatAttachmentItem {
  id?: string;
  url: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
}

export interface StagedAttachment {
  id: string;
  file: File;
  previewUrl: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploading?: boolean;
}

export interface ChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
  attachments?: ChatAttachmentItem[];
  actions?: {
    canIrrigateNow?: boolean;
    canScheduleOptimal?: boolean;
    canScheduleCustom?: boolean;
    canSkipRain?: boolean;
    canRegisterField?: boolean;
    fieldToRegister?: {
      name: string;
      cropType: string;
      cropStage: string;
      soilType: string;
      areaAcres: number;
      sensorId?: string;
    };
    fieldId?: string;
    recommendedWaterMm?: number;
    recommendedVolumeLiters?: number;
    pumpDurationFormatted?: string;
    rainForecastMm?: number | null;
    rainProbPct?: number | null;
  };
  actionExecuted?: {
    type: 'NOW' | 'OPTIMAL' | 'CUSTOM' | 'SKIP';
    label: string;
    timestamp: string;
  };
}

export interface SavedChatSession {
  id: string;
  title: string;
  timestamp: string;
  fieldName: string;
  cropType: string;
  messages: ChatMessageItem[];
}

interface PredictionChatbotProps {
  prediction?: MLPredictionOutput | null;
  activeField?: any;
  fields?: any[];
  lang: Language;
  isDrawer?: boolean;
  onClose?: () => void;
  onScheduleUpdated?: () => void;
  onLanguageChange?: (newLang: Language) => void;
  onFieldSelect?: (fieldId: string) => void;
  onFieldCreated?: () => void;
}

export default function PredictionChatbot({
  prediction,
  activeField,
  fields,
  lang,
  isDrawer = false,
  onClose,
  onScheduleUpdated,
  onLanguageChange,
  onFieldSelect,
  onFieldCreated,
}: PredictionChatbotProps) {
  // Farmer fields for Section 3 pinned selector (filtering out decommissioned fields)
  const [availableFields, setAvailableFields] = useState<any[]>(() => {
    if (fields && fields.length > 0) return fields.filter((f) => f.status !== 'DECOMMISSIONED');
    return activeField && activeField.status !== 'DECOMMISSIONED' ? [activeField] : [];
  });
  const [pinnedFieldId, setPinnedFieldId] = useState<string>(() => {
    return String(activeField?.id || prediction?.field?.id || '');
  });
  const [chatPrediction, setChatPrediction] = useState<MLPredictionOutput | null>(prediction || null);
  const [predictionLoadError, setPredictionLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (activeField?.id && String(activeField.id) !== pinnedFieldId) {
      setPinnedFieldId(String(activeField.id));
    }
  }, [activeField?.id]);

  // Fetch farmer fields if not passed via props
  useEffect(() => {
    if (fields && fields.length > 0) {
      setAvailableFields(fields.filter((f) => f.status !== 'DECOMMISSIONED'));
      return;
    }
    const fetchFarmerFields = async () => {
      try {
        const res = await fetch('/api/fields');
        const data = await res.json();
        if (data.success && Array.isArray(data.data) && data.data.length > 0) {
          const activeOnly = data.data.filter((f: any) => f.status !== 'DECOMMISSIONED');
          setAvailableFields(activeOnly);
          if (!pinnedFieldId && activeOnly[0]) {
            setPinnedFieldId(String(activeOnly[0].id));
          }
        }
      } catch (err) {
        console.warn('Could not fetch farmer fields for dropdown:', err);
      }
    };
    fetchFarmerFields();
  }, [fields, pinnedFieldId]);

  const pinnedField = availableFields.find((f) => String(f.id) === pinnedFieldId) || activeField || availableFields[0] || {};

  useEffect(() => {
    if (prediction && String(prediction.field.id) === pinnedFieldId) {
      setChatPrediction(prediction);
      setPredictionLoadError(null);
      return;
    }

    if (!pinnedFieldId) {
      setChatPrediction(null);
      return;
    }

    const controller = new AbortController();
    setChatPrediction(null);
    setPredictionLoadError(null);
    fetch(`/api/ml/predict?fieldId=${encodeURIComponent(pinnedFieldId)}`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok || !data.success) {
          throw new Error(data.error || 'A verified irrigation advisory is not available.');
        }
        setChatPrediction(data);
      })
      .catch((error: Error) => {
        if (error.name !== 'AbortError') {
          setChatPrediction(null);
          setPredictionLoadError(error.message);
        }
      });

    return () => controller.abort();
  }, [prediction, pinnedFieldId]);

  const resolvedPrediction: MLPredictionOutput = chatPrediction || {
    success: false,
    field: {
      id: pinnedField?.id || pinnedFieldId || '',
      name: pinnedField?.name || 'Unselected field',
      cropType: pinnedField?.crop_type || pinnedField?.cropType || 'Unknown',
      cropStage: pinnedField?.crop_stage || pinnedField?.cropStage || 'Unknown',
      soilType: pinnedField?.soil_type || pinnedField?.soilType || 'Unknown',
      areaAcres: Number(pinnedField?.area_acres ?? pinnedField?.areaAcres) || 0,
      sensorId: pinnedField?.sensor_id || pinnedField?.sensorId || '',
      fieldCapacityPct: Number(pinnedField?.field_capacity_pct ?? pinnedField?.fieldCapacityPct) || 0,
      wiltingPointPct: Number(pinnedField?.wilting_point_pct ?? pinnedField?.wiltingPointPct) || 0,
      flowRateLitersPerMin: Number(pinnedField?.flow_rate_liters_per_min ?? pinnedField?.flowRateLitersPerMin) || null,
    },
    inputMoisturePct: 0,
    awcScorePct: 0,
    moistureDeficitPct: 0,
    action: 'HOLD_OPTIMAL',
    actionLabel: 'No verified advisory is available.',
    recommendedWaterMm: 0,
    recommendedVolumeLiters: 0,
    recommendedPumpDurationMin: null,
    pumpDurationFormatted: 'Unavailable',
    confidenceScore: null,
    weatherSummary: {
      ambientTempC: null,
      et0MmDay: null,
      etcMmDay: null,
      forecastRain48hMm: null,
      forecastRainProbPct: null,
      cropKc: null,
    },
    reasoning: {
      summary: 'Verified readings are not available.',
      soilAnalysis: 'No current sensor data has been verified.',
      cropDemand: 'No current crop-demand estimate is available.',
      weatherImpact: 'No verified forecast is available.',
      actionJustification: 'No irrigation action is recommended without verified inputs.',
    },
    advisoryMetadata: {
      mode: 'UNAVAILABLE',
      version: 'unavailable',
      predictionId: null,
      sensorSource: null,
      sensorTimestamp: null,
      sensorAgeMinutes: null,
      weatherSource: null,
      weatherFetchedAt: null,
      weatherStatus: 'unavailable',
      splitRecommended: false,
      nextIrrigationHours: null,
      nextIrrigationStatus: 'unavailable',
      noAutomaticActuation: true,
    },
  };

  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [inputMessage, setInputMessage] = useState('');
  const [isStreaming, setIsStreaming] = useState(false);
  const [sessionId, setSessionId] = useState(() => `sess-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`);
  const [savedSessions, setSavedSessions] = useState<SavedChatSession[]>([]);
  const [showSavedDrawer, setShowSavedDrawer] = useState(false);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  // File Attachment & Scheduling Action States
  const [stagedFiles, setStagedFiles] = useState<StagedAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [activeSchedulePickerMsgId, setActiveSchedulePickerMsgId] = useState<string | null>(null);
  const [customScheduleTime, setCustomScheduleTime] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Voice transcription is isolated in a MediaRecorder dialog.
  const [isVoiceInputOpen, setIsVoiceInputOpen] = useState(false);
  const [detectedVoiceLang, setDetectedVoiceLang] = useState<Language | null>(null);
  const [detectedVoiceLangName, setDetectedVoiceLangName] = useState<string | null>(null);

  // Text-to-Speech (TTS) Audio Playback States
  const [playingMessageId, setPlayingMessageId] = useState<string | null>(null);
  const [ttsLoadingMessageId, setTtsLoadingMessageId] = useState<string | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);

  const [activeLang, setActiveLang] = useState<Language>(lang || 'en');
  const [isTranslating, setIsTranslating] = useState<boolean>(false);

  // Sync with prop when parent language changes
  // Sync active language with prop changes
  useEffect(() => {
    if (lang && lang !== activeLang) {
      handleSwitchLanguage(lang);
    }
  }, [lang]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const cropName = translateCrop(resolvedPrediction.field.cropType, activeLang);
  const cropStage = translateStage(resolvedPrediction.field.cropStage, activeLang);

  // Load saved sessions from localStorage on mount
  useEffect(() => {
    try {
      const stored = localStorage.getItem('sasyam_saved_chats');
      if (stored) {
        setSavedSessions(JSON.parse(stored));
      }
    } catch (e) {
      console.warn('Could not load saved chats from storage:', e);
    }
  }, []);

  // Save sessions to localStorage whenever updated
  const persistSessions = (sessions: SavedChatSession[]) => {
    setSavedSessions(sessions);
    try {
      localStorage.setItem('sasyam_saved_chats', JSON.stringify(sessions));
    } catch (e) {
      console.warn('Could not save chats to storage:', e);
    }
  };

  // Auto-scroll chat to latest token
  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    scrollToBottom();
  }, [messages, isStreaming]);

  // Build localized welcome message
  const getGreetingMessage = (targetLang: Language = activeLang): string => {
    const activeCrop = translateCrop(resolvedPrediction.field.cropType, targetLang);
    const activeStage = translateStage(resolvedPrediction.field.cropStage, targetLang);

    if (!resolvedPrediction.success) {
      if (targetLang === 'hi') {
        return `### 🙏 नमस्ते! मैं आपका कृषि कोपायलट हूँ।\n\n${predictionLoadError || 'अभी इस खेत के लिए सत्यापित सेंसर और मौसम डेटा उपलब्ध नहीं है।'}\n\nकृपया डेटा उपलब्ध होने पर सिंचाई सलाह फिर से चलाएँ।`;
      }
      if (targetLang === 'kn') {
        return `### 🙏 ನಮಸ್ಕಾರ! ನಾನು ನಿಮ್ಮ ಕೃಷಿ ಕೋಪೈಲಟ್.\n\n${predictionLoadError || 'ಈ ಜಮೀನಿಗೆ ಪರಿಶೀಲಿತ ಸೆನ್ಸರ್ ಮತ್ತು ಹವಾಮಾನ ಡೇಟಾ ಈಗ ಲಭ್ಯವಿಲ್ಲ.'}\n\nಡೇಟಾ ಲಭ್ಯವಾದ ನಂತರ ನೀರಾವರಿ ಸಲಹೆಯನ್ನು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.`;
      }
      return `### 🙏 Hello! I’m your agronomy copilot.\n\n${predictionLoadError || 'Verified sensor and forecast data are not currently available for this field.'}\n\nPlease retry the irrigation advisory when verified data is available.`;
    }

    if (targetLang === 'hi') {
      return `### 🙏 नमस्ते! मैं आपका **सस्यम एआई कृषि कोपायलट** हूँ।

मैं आपके खेत **${resolvedPrediction.field.name} (${activeCrop}, ${activeStage})** के लाइव आईओटी टेलीमेट्री और मौसम डेटा से सीधे जुड़ा हुआ हूँ। 

- 💧 **वर्तमान नमी**: **${resolvedPrediction.inputMoisturePct.toFixed(1)}% VWC**
- 🚰 **अनुशंसित पानी**: **${resolvedPrediction.recommendedWaterMm} मिमी (${resolvedPrediction.recommendedVolumeLiters.toLocaleString()} लीटर)**
- ⏱️ **पंप संचालन समय**: **${resolvedPrediction.pumpDurationFormatted}**

आप मुझसे सिंचाई निर्णय, क्या-अगर परिदृश्य, पत्तियों के रोग या पंप नियंत्रण के बारे में कुछ भी पूछ सकते हैं!`;
    }

    if (targetLang === 'kn') {
      return `### 🙏 ನಮಸ್ಕಾರ! ನಾನು ನಿಮ್ಮ **ಸಸ್ಯಮ್ ಎಐ ಕೃಷಿ ಕೋಪೈಲಟ್**.

ನಾನು ನಿಮ್ಮ **${resolvedPrediction.field.name} (${activeCrop}, ${activeStage})** ಜಮೀನಿನ ನೈಜ ಸೆನ್ಸಾರ್ ರೀಡಿಂಗ್ ಮತ್ತು ಹವಾಮಾನ ಮುನ್ಸೂಚನೆಯೊಂದಿಗೆ ನೇರವಾಗಿ ಸಂಪರ್ಕದಲ್ಲಿದ್ದೇನೆ.

- 💧 **ಪ್ರಸ್ತುತ ತೇವಾಂಶ**: **${resolvedPrediction.inputMoisturePct.toFixed(1)}% VWC**
- 🚰 **ನೀಡಬೇಕಾದ ನೀರಿನ ಪ್ರಮಾಣ**: **${resolvedPrediction.recommendedWaterMm} ಮಿಮೀ (${resolvedPrediction.recommendedVolumeLiters.toLocaleString()} ಲೀಟರ್)**
- ⏱️ **ಪಂಪ್ ಚಾಲನಾ ಅವಧಿ**: **${resolvedPrediction.pumpDurationFormatted}**

ನೀವು ನನ್ನನ್ನು ನೀರಾವರಿ ವೇಳಾಪಟ್ಟಿ, ಮಳೆಯ ಪ್ರಭಾವ, ಎಲೆಗಳ ರೋಗನಿರ್ಣಯ ಅಥವಾ ತುರ್ತು ಪಂಪ್ ಆಫ್ ಕುರಿತು ಯಾವುದೇ ಪ್ರಶ್ನೆ ಕೇಳಬಹುದು!`;
    }

    return `### 🙏 Hello! I am your **Sasyam AI Agritech Copilot**.

I am grounded in live IoT telemetry and 48-hour forecasts for **${resolvedPrediction.field.name}** (${activeCrop}, ${activeStage} across ${resolvedPrediction.field.areaAcres} Acres).

- 💧 **Current Root Moisture**: **${resolvedPrediction.inputMoisturePct.toFixed(1)}% VWC**
- 🚰 **Water Dosage**: **${resolvedPrediction.recommendedWaterMm} mm (${resolvedPrediction.recommendedVolumeLiters.toLocaleString()} Liters)**
- ⏱️ **Pump Runtime**: **${resolvedPrediction.pumpDurationFormatted}**

Ask me anything about this recommendation, what-if scenarios (e.g. *"What if it rains 25mm tomorrow?"*), leaf health diagnostics, or pump scheduling!`;
  };

  // Section 3: Select & Pin active field for this conversation
  const handleSelectField = (newId: string) => {
    const f = availableFields.find((item) => item.id === newId);
    if (!f) return;
    setPinnedFieldId(newId);
    onFieldSelect?.(newId);

    const activeCrop = translateCrop(f.crop_type || f.cropType || 'Crop', activeLang);
    triggerToast(
      activeLang === 'hi'
        ? `📌 खेत पिन किया गया: ${f.name} (${activeCrop})`
        : activeLang === 'kn'
        ? `📌 ಜಮೀನು ಪಿನ್ ಮಾಡಲಾಗಿದೆ: ${f.name} (${activeCrop})`
        : `📌 Pinned active field: ${f.name}`
    );
  };

  // Section 6: Conversational Field Registration Confirmation
  const handleConfirmRegisterField = async (fieldToRegister: any) => {
    setActionLoading('register-field');
    try {
      const res = await fetch('/api/fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: fieldToRegister.name,
          cropType: fieldToRegister.cropType || 'Cotton',
          cropStage: fieldToRegister.cropStage || 'Vegetative',
          soilType: fieldToRegister.soilType || 'Black Clay',
          areaAcres: Number(fieldToRegister.areaAcres) || 4.0,
          latitude: 16.5,
          longitude: 80.5,
          sensorId: fieldToRegister.sensorId || `SNS-${(fieldToRegister.name || 'NEW').replace(/[^A-Za-z0-9]/g, '').slice(0, 4).toUpperCase()}-${Math.floor(Math.random() * 899 + 100)}`,
        }),
      });
      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Field registration failed');

      const newField = data.field || {
        id: data.id || `field_${Date.now()}`,
        name: fieldToRegister.name,
        crop_type: fieldToRegister.cropType || 'Cotton',
        crop_stage: fieldToRegister.cropStage || 'Vegetative',
        soil_type: fieldToRegister.soilType || 'Black Clay',
        area_acres: Number(fieldToRegister.areaAcres) || 4.0,
      };

      setAvailableFields((prev) => [newField, ...prev]);
      setPinnedFieldId(newField.id);
      onFieldCreated?.();

      setMessages((prev) => [
        ...prev,
        {
          id: `asst-${Date.now()}`,
          role: 'assistant',
          content:
            activeLang === 'hi'
              ? `✅ खेत **${newField.name}** सफलतापूर्वक पंजीकृत हो गया है! अब आप इसके लिए सिंचाई और कीट जोखिम पूर्वानुमान देख सकते हैं।`
              : activeLang === 'kn'
              ? `✅ ಜಮೀನು **${newField.name}** ಯಶಸ್ವಿಯಾಗಿ ನೋಂದಣಿಯಾಗಿದೆ! ಲೈವ್ ಐಒಟಿ ಮೇಲ್ವಿಚಾರಣೆ ಆರಂಭವಾಗಿದೆ.`
              : `✅ Field **${newField.name}** has been registered successfully! Live telemetry and irrigation scheduling are now active.`,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);

      triggerToast(
        activeLang === 'hi'
          ? '✓ नया खेत पंजीकृत हो गया!'
          : activeLang === 'kn'
          ? '✓ ಹೊಸ ಜಮೀನು ನೋಂದಾಯಿಸಲಾಗಿದೆ!'
          : '✓ New field registered!'
      );
    } catch (err: any) {
      console.error('[Register Field Error]:', err);
      triggerToast(`⚠️ ${err.message || 'Registration failed'}`);
    } finally {
      setActionLoading(null);
    }
  };

  // Switch language and auto-translate existing conversation
  const handleSwitchLanguage = async (newLang: Language) => {
    if (newLang === activeLang) return;
    setActiveLang(newLang);
    try {
      localStorage.setItem('sasyam_lang', newLang);
      document.cookie = `sasyam_lang=${newLang}; path=/; max-age=31536000`;
    } catch {}
    if (onLanguageChange && newLang !== lang) {
      onLanguageChange(newLang);
    }

    // If only welcome greeting is present, update it directly
    const userMessages = messages.filter((m) => m.role === 'user');
    if (userMessages.length === 0) {
      setMessages([
        {
          id: `msg-welcome-${Date.now()}`,
          role: 'assistant',
          content: getGreetingMessage(newLang),
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        },
      ]);
      triggerToast(
        newLang === 'hi'
          ? 'भाषा बदलकर हिंदी की गई'
          : newLang === 'kn'
          ? 'ಭಾಷೆಯನ್ನು ಕನ್ನಡಕ್ಕೆ ಬದಲಾಯಿಸಲಾಗಿದೆ'
          : 'Language switched to English'
      );
      return;
    }

    // Auto-translate ongoing conversation
    await handleTranslateCurrentChat(newLang);
  };

  // Translate all messages in current chat to target language
  const handleTranslateCurrentChat = async (targetLang: Language = activeLang) => {
    if (messages.length === 0 || isTranslating) return;
    setIsTranslating(true);
    triggerToast(
      targetLang === 'hi'
        ? '🌐 बातचीत का हिंदी में अनुवाद हो रहा है...'
        : targetLang === 'kn'
        ? '🌐 ಸಂಭಾಷಣೆಯನ್ನು ಕನ್ನಡಕ್ಕೆ ಭಾಷಾಂತರಿಸಲಾಗುತ್ತಿದೆ...'
        : '🌐 Translating conversation to English...'
    );

    try {
      const res = await fetch('/api/chat/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages,
          targetLang,
        }),
      });
      const data = await res.json();
      if (data.success && Array.isArray(data.messages)) {
        setMessages(data.messages);
        triggerToast(
          targetLang === 'hi'
            ? '✓ हिंदी अनुवाद पूर्ण!'
            : targetLang === 'kn'
            ? '✓ ಕನ್ನಡ ಭಾಷಾಂತರ ಪೂರ್ಣಗೊಂಡಿದೆ!'
            : '✓ Translation completed!'
        );
      }
    } catch (err) {
      console.warn('[Translate Chat Error]:', err);
      triggerToast('⚠️ Translation service error');
    } finally {
      setIsTranslating(false);
    }
  };

  // Auto-update welcome message on language or field change if no user queries sent yet
  useEffect(() => {
    setMessages((prev) => {
      const hasUserMsg = prev.some((m) => m.role === 'user');
      if (!hasUserMsg) {
        return [
          {
            id: `msg-welcome-${Date.now()}`,
            role: 'assistant',
            content: getGreetingMessage(activeLang),
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          },
        ];
      }
      return prev;
    });
  }, [resolvedPrediction.success, resolvedPrediction.field.id, resolvedPrediction.inputMoisturePct, predictionLoadError, activeLang]);

  // Context-aware suggested prompt chips
  const suggestionChips = [
    {
      label:
        activeLang === 'hi'
          ? '👋 नमस्ते! सहायता करें'
          : activeLang === 'kn'
          ? '👋 ನಮಸ್ಕಾರ! ಸಹಾಯ ಮಾಡಿ'
          : '👋 Hello! How can you help me?',
      prompt:
        activeLang === 'hi'
          ? 'नमस्ते! आज मेरे खेत की सिंचाई के संबंध में आप मेरी क्या सहायता कर सकते हैं?'
          : activeLang === 'kn'
          ? 'ನಮಸ್ಕಾರ! ಇಂದು ನನ್ನ ಜಮೀನಿನ ನೀರಾವರಿಗೆ ಸಂಬಂಧಿಸಿದಂತೆ ನೀವು ನನಗೆ ಹೇಗೆ ಸಹಾಯ ಮಾಡಬಹುದು?'
          : 'Hello! What can you help me with regarding my field irrigation today?',
    },
    {
      label:
        !resolvedPrediction.success
          ? activeLang === 'hi'
            ? '💡 सलाह के लिए कौन-सा डेटा चाहिए?'
            : activeLang === 'kn'
            ? '💡 ಸಲಹೆಗೆ ಯಾವ ಡೇಟಾ ಬೇಕು?'
            : '💡 What data is needed for advice?'
          : activeLang === 'hi'
          ? `💡 पंप समय ${resolvedPrediction.pumpDurationFormatted} का कारण?`
          : activeLang === 'kn'
          ? `💡 ಪಂಪ್ ಸಮಯ ${resolvedPrediction.pumpDurationFormatted} ರ ಕಾರಣ?`
          : `💡 Why is pump runtime ${resolvedPrediction.pumpDurationFormatted}?`,
      prompt:
        !resolvedPrediction.success
          ? activeLang === 'hi'
            ? 'विश्वसनीय सिंचाई सलाह के लिए कौन-से सेंसर और मौसम डेटा की जरूरत है?'
            : activeLang === 'kn'
            ? 'ವಿಶ್ವಾಸಾರ್ಹ ನೀರಾವರಿ ಸಲಹೆಗೆ ಯಾವ ಸೆನ್ಸರ್ ಮತ್ತು ಹವಾಮಾನ ಡೇಟಾ ಅಗತ್ಯವಿದೆ?'
            : 'What sensor and weather data are required for a reliable irrigation advisory?'
          : activeLang === 'hi'
          ? `अनुशंसित पंप संचालन समय ${resolvedPrediction.pumpDurationFormatted} क्यों है? इसके पीछे की गणित और नमी की कमी समझाइए।`
          : activeLang === 'kn'
          ? `ಶಿಫಾರಸು ಮಾಡಿದ ಪಂಪ್ ಚಾಲನಾ ಅವಧಿ ${resolvedPrediction.pumpDurationFormatted} ಏಕೆ? ಇದರ ಲೆಕ್ಕಾಚಾರ ಮತ್ತು ತೇವಾಂಶದ ಕೊರತೆಯನ್ನು ವಿವರಿಸಿ.`
          : `Why is the recommended pump runtime ${resolvedPrediction.pumpDurationFormatted}? Explain the math and moisture deficit.`,
    },
    {
      label:
        activeLang === 'hi'
          ? '🌦️ अगर कल 25 मिमी बारिश हो जाए?'
          : activeLang === 'kn'
          ? '🌦️ ನಾಳೆ 25 ಮಿಮೀ ಮಳೆಯಾದರೆ?'
          : '🌦️ What if it rains 25mm tomorrow?',
      prompt:
        activeLang === 'hi'
          ? 'अगर वर्तमान पूर्वानुमान के बजाय कल 25 मिमी बारिश हो जाए तो क्या होगा? आवश्यक सिंचाई और पानी की बचत की पुनर्गणना करें।'
          : activeLang === 'kn'
          ? 'ಪ್ರಸ್ತುತ ಮುನ್ಸೂಚನೆಗಿಂತ ಭಿನ್ನವಾಗಿ ನಾಳೆ 25 ಮಿಮೀ ಮಳೆಯಾದರೆ ಏನಾಗುತ್ತದೆ? ಅಗತ್ಯವಿರುವ ನೀರಾವರಿ ಮತ್ತು ನೀರಿನ ಉಳಿತಾಯವನ್ನು ಮರುಲೆಕ್ಕಾಚಾರ ಮಾಡಿ.'
          : 'What if it rains 25 mm instead of the current forecast? Recalculate the required irrigation and water savings.',
    },
    {
      label:
        activeLang === 'hi'
          ? '⏱️ क्या सुबह-शाम 2 पारियों में चला सकते हैं?'
          : activeLang === 'kn'
          ? '⏱️ ಬೆಳಿಗ್ಗೆ-ಸಂಜೆ 2 ಪಾಳಿಯಲ್ಲಿ ಓಡಿಸಬಹುದೇ?'
          : '⏱️ Split into morning & evening cycles?',
      prompt:
        activeLang === 'hi'
          ? 'क्या इस मिट्टी में पानी बहने (रनऑफ़) से बचने के लिए मैं इस पंप समय को सुबह और शाम दो पारियों में विभाजित कर सकता हूँ?'
          : activeLang === 'kn'
          ? 'ಈ ಮಣ್ಣಿನಲ್ಲಿ ನೀರು ವ್ಯರ್ಥವಾಗುವುದನ್ನು ತಡೆಯಲು ನಾನು ಈ ಪಂಪ್ ವೇಳಾಪಟ್ಟಿಯನ್ನು ಬೆಳಿಗ್ಗೆ ಮತ್ತು ಸಂಜೆ ಎರಡು ಪಾಳಿಗಳಾಗಿ ವಿಭಜಿಸಬಹುದೇ?'
          : 'Can I split this pump schedule into two cycles (morning and evening) to avoid surface runoff in this soil?',
    },
    {
      label:
        activeLang === 'hi'
          ? '🍃 पत्तियां पीली पड़ रही हैं, क्या पानी दें?'
          : activeLang === 'kn'
          ? '🍃 ಎಲೆಗಳು ಹಳದಿಯಾಗುತ್ತಿವೆ, ನೀರು ಹಾಯಿಸಬೇಕೆ?'
          : '🍃 Leaves turning yellow, should I water?',
      prompt:
        activeLang === 'hi'
          ? 'मेरी फसल की पत्तियां पीली पड़ रही हैं, क्या मुझे सिंचाई बढ़ानी चाहिए या यह बीमारी/अधिक पानी की समस्या है?'
          : activeLang === 'kn'
          ? 'ನನ್ನ ಎಲೆಗಳು ಹಳದಿಯಾಗುತ್ತಿವೆ, ನಾನು ನೀರಾವರಿ ಹೆಚ್ಚಿಸಬೇಕೇ ಅಥವಾ ಇದು ರೋಗ/ಅತಿಯಾದ ನೀರಿನ ಲಕ್ಷಣವೇ?'
          : 'My leaves are turning yellow, should I increase irrigation or is this disease/overwatering?',
    },
    {
      label:
        activeLang === 'hi'
          ? '⚠️ सेंसर 0% दिखा रहा है, क्या करूँ?'
          : activeLang === 'kn'
          ? '⚠️ ಸೆನ್ಸಾರ್ 0% ತೋರಿಸುತ್ತಿದೆ, ಏನು ಮಾಡಬೇಕು?'
          : '⚠️ Sensor shows 0% moisture',
      prompt:
        activeLang === 'hi'
          ? 'मेरा मिट्टी सेंसर 0% नमी दिखा रहा है। क्या यह खराब है या मुझे खेत में पानी भरना चाहिए?'
          : activeLang === 'kn'
          ? 'ನನ್ನ ಮಣ್ಣಿನ ಸೆನ್ಸಾರ್ 0% ತೇವಾಂಶ ತೋರಿಸುತ್ತಿದೆ. ಇದು ಹಾಳಾಗಿದೆಯೇ ಅಥವಾ ನಾನು ಜಮೀನಿಗೆ ನೀರು ಹಾಯಿಸಬೇಕೇ?'
          : 'My soil sensor is reporting 0% moisture. Is it broken or should I flood the field?',
    },
    {
      label:
        activeLang === 'hi'
          ? '🚨 आपातकाल: मोटर बंद नहीं हो रही!'
          : activeLang === 'kn'
          ? '🚨 ತುರ್ತು: ಮೋಟರ್ ಆಫ್ ಆಗುತ್ತಿಲ್ಲ!'
          : '🚨 Emergency: Motor won’t shut off!',
      prompt:
        activeLang === 'hi'
          ? 'आपातकाल! मोटर बंद नहीं हो रही है और खेत में पानी भर रहा है! मैं इसे कैसे रोकूँ?'
          : activeLang === 'kn'
          ? 'ತುರ್ತು ಪರಿಸ್ಥಿತಿ! ಮೋಟರ್ ಆಫ್ ಆಗುತ್ತಿಲ್ಲ ಮತ್ತು ಹೊಲದಲ್ಲಿ ನೀರು ತುಂಬಿ ಹರಿಯುತ್ತಿದೆ! ನಾನು ಇದನ್ನು ಹೇಗೆ ನಿಲ್ಲಿಸುವುದು?'
          : 'Emergency! The motor won’t shut off and the field is flooding! How do I stop it?',
    },
    {
      label:
        activeLang === 'hi'
          ? '🐛 कीट व रोग जोखिम जांच'
          : activeLang === 'kn'
          ? '🐛 ಕೀಟ ಮತ್ತು ರೋಗದ ಅಪಾಯ ಪರಿಶೀಲನೆ'
          : '🐛 Crop health & pest risk check',
      prompt:
        activeLang === 'hi'
          ? 'वर्तमान नमी और मौसम के आधार पर मेरी फसल में कीट और फफूंद रोग का क्या जोखिम है?'
          : activeLang === 'kn'
          ? 'ಪ್ರಸ್ತುತ ತೇವಾಂಶ ಮತ್ತು ಹವಾಮಾನದ ಆಧಾರದ ಮೇಲೆ ನನ್ನ ಬೆಳೆಯಲ್ಲಿ ಕೀಟ ಮತ್ತು ರೋಗದ ಅಪಾಯ ಹೇಗಿದೆ?'
          : 'What is the current pest and disease risk for this field under current weather and moisture conditions?',
    },
    {
      label:
        activeLang === 'hi'
          ? '📡 टेलीमेट्री डेटा गुणवत्ता स्थिति'
          : activeLang === 'kn'
          ? '📡 ಸಂವೇದಕ ಡೇಟಾ ಗುಣಮಟ್ಟ ಸ್ಥಿತಿ'
          : '📡 Telemetry quality (ACCEPTED / FLAGGED)',
      prompt:
        activeLang === 'hi'
          ? 'मेरी टेलीमेट्री डेटा गुणवत्ता स्थिति समझाइए (ACCEPTED बनाम FLAGGED बनाम REJECTED)।'
          : activeLang === 'kn'
          ? 'ನನ್ನ ಸಂವೇದಕ ಡೇಟಾ ಗುಣಮಟ್ಟ ಸ್ಥಿತಿಯನ್ನು ವಿವರಿಸಿ (ACCEPTED vs FLAGGED vs REJECTED).'
          : 'Explain the telemetry data quality (ACCEPTED vs FLAGGED vs REJECTED) for my sensor readings.',
    },
    {
      label:
        activeLang === 'hi'
          ? '➕ 4 एकड़ नया गेहूं का खेत जोड़ें'
          : activeLang === 'kn'
          ? '➕ 4 ಎಕರೆ ಹೊಸ ಗೋಧಿ ಜಮೀನು ಸೇರಿಸಿ'
          : '➕ Register new 4-acre wheat field',
      prompt:
        activeLang === 'hi'
          ? 'मैं एक नया खेत पंजीकृत करना चाहता हूँ: Field 2, Wheat, Vegetative stage, Black Soil, 4 acres.'
          : activeLang === 'kn'
          ? 'ನಾನು ಹೊಸ ಜಮೀನು ನೋಂದಾಯಿಸಲು ಬಯಸುತ್ತೇನೆ: Field 2, Wheat, Vegetative stage, Black Soil, 4 acres.'
          : 'I want to register a new field: Field 2, Wheat, Vegetative stage, Black Soil, 4 acres.',
    },
  ];

  // File Selection & Client-Side Validation
  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    setAttachmentError(null);
    const files = Array.from(e.target.files || []);
    if (!files.length) return;

    if (stagedFiles.length + files.length > 3) {
      setAttachmentError(
        activeLang === 'hi'
          ? 'प्रति संदेश अधिकतम 3 फाइलें अनुमत हैं।'
          : activeLang === 'kn'
          ? 'ಪ್ರತಿ ಸಂದೇಶಕ್ಕೆ ಗರಿಷ್ಠ 3 ಫೈಲ್‌ಗಳಿಗೆ ಮಾತ್ರ ಅವಕಾಶವಿದೆ.'
          : 'Maximum 3 files allowed per message.'
      );
      if (e.target) e.target.value = '';
      return;
    }

    const allowedMimes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'application/pdf'];
    const allowedExts = ['jpg', 'jpeg', 'png', 'webp', 'heic', 'pdf'];
    const newStaged: StagedAttachment[] = [];

    for (const f of files) {
      const ext = f.name.split('.').pop()?.toLowerCase() || '';
      const isTypeAllowed = allowedMimes.includes(f.type.toLowerCase()) || allowedExts.includes(ext);

      if (!isTypeAllowed) {
        setAttachmentError(
          activeLang === 'hi'
            ? `अमान्य प्रारूप (${f.name})। केवल JPG, PNG, WEBP, HEIC और PDF अनुमत हैं।`
            : activeLang === 'kn'
            ? `ಅಮಾನ್ಯ ಫೈಲ್ (${f.name}). ಕೇವಲ JPG, PNG, WEBP, HEIC ಮತ್ತು PDF ಮಾತ್ರ ಸಾಧ್ಯ.`
            : `Unsupported format (${f.name}). Allowed: JPG, PNG, WEBP, HEIC, PDF.`
        );
        if (e.target) e.target.value = '';
        return;
      }

      if (f.size > 10 * 1024 * 1024) {
        setAttachmentError(
          activeLang === 'hi'
            ? `फ़ाइल "${f.name}" का आकार 10 MB सीमा से अधिक है (${(f.size / (1024 * 1024)).toFixed(1)} MB)।`
            : activeLang === 'kn'
            ? `"${f.name}" ಫೈಲ್ ಗಾತ್ರ 10 MB ಮೀರಿದೆ (${(f.size / (1024 * 1024)).toFixed(1)} MB).`
            : `File "${f.name}" exceeds 10 MB limit (${(f.size / (1024 * 1024)).toFixed(1)} MB).`
        );
        if (e.target) e.target.value = '';
        return;
      }

      newStaged.push({
        id: `file-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        file: f,
        previewUrl: f.type.startsWith('image/') || ['jpg', 'jpeg', 'png', 'webp', 'heic'].includes(ext) ? URL.createObjectURL(f) : '',
        fileName: f.name,
        mimeType: f.type || (ext === 'pdf' ? 'application/pdf' : 'image/jpeg'),
        sizeBytes: f.size,
      });
    }

    setStagedFiles((prev) => [...prev, ...newStaged]);
    if (e.target) e.target.value = '';
  };

  const handleRemoveStagedFile = (id: string) => {
    setStagedFiles((prev) => {
      const target = prev.find((f) => f.id === id);
      if (target?.previewUrl) {
        URL.revokeObjectURL(target.previewUrl);
      }
      return prev.filter((f) => f.id !== id);
    });
    setAttachmentError(null);
  };

  // Text-to-Speech: Read assistant response aloud in matching Indic language
  const handlePlayTts = async (msgId: string, content: string) => {
    // If currently playing this message, toggle pause/stop
    if (playingMessageId === msgId) {
      if (audioPlayerRef.current) {
        audioPlayerRef.current.pause();
        audioPlayerRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      setPlayingMessageId(null);
      return;
    }

    // Stop any existing playing audio
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }

    setTtsLoadingMessageId(msgId);

    // Auto-detect script language from text characters
    let targetLang: Language = activeLang;
    if (/[\u0C80-\u0CFF]/.test(content)) targetLang = 'kn';
    else if (/[\u0900-\u097F]/.test(content)) targetLang = 'hi';

    try {
      const res = await fetch('/api/voice/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: content,
          language: targetLang,
        }),
      });

      const data = await res.json();
      if (!data.success) throw new Error(data.error || 'Speech synthesis failed');

      if (data.audioBase64) {
        const audio = new Audio(`data:${data.mimeType || 'audio/wav'};base64,${data.audioBase64}`);
        audioPlayerRef.current = audio;
        audio.onended = () => {
          setPlayingMessageId(null);
          audioPlayerRef.current = null;
        };
        audio.onerror = () => {
          setPlayingMessageId(null);
          audioPlayerRef.current = null;
          triggerToast('⚠️ Audio playback failed');
        };
        await audio.play();
        setPlayingMessageId(msgId);
      } else if (data.useClientSynthesis) {
        if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
          const utterance = new SpeechSynthesisUtterance(data.cleanText || content);
          utterance.lang = data.language || (targetLang === 'kn' ? 'kn-IN' : targetLang === 'hi' ? 'hi-IN' : 'en-IN');
          utterance.onend = () => setPlayingMessageId(null);
          utterance.onerror = () => setPlayingMessageId(null);
          window.speechSynthesis.speak(utterance);
          setPlayingMessageId(msgId);
        } else {
          triggerToast('⚠️ Browser does not support speech synthesis.');
        }
      }
    } catch (err: any) {
      console.warn('[TTS Error]:', err);
      triggerToast(`⚠️ ${err.message || 'Could not play voice response'}`);
      setPlayingMessageId(null);
    } finally {
      setTtsLoadingMessageId(null);
    }
  };

  // Execute Action Chips (Irrigate Now, Optimal Window, Custom Time, Rain Skip)
  const handleExecuteAction = async (
    msgId: string,
    actionType: 'NOW' | 'OPTIMAL' | 'CUSTOM' | 'SKIP',
    customTime?: string
  ) => {
    if (!resolvedPrediction.success) {
      triggerToast('A verified irrigation advisory is required before scheduling or actuating.');
      return;
    }

    if (
      actionType !== 'SKIP' &&
      (!resolvedPrediction.field.flowRateLitersPerMin ||
        resolvedPrediction.field.flowRateOrigin !== 'MEASURED' ||
        resolvedPrediction.recommendedPumpDurationMin === null ||
        resolvedPrediction.recommendedPumpDurationMin <= 0)
    ) {
      triggerToast('A measured owner flow rate is required for irrigation scheduling and actuation; demo estimates are advisory-only.');
      return;
    }

    if (
      actionType === 'SKIP' &&
      (resolvedPrediction.weatherSummary.forecastRain48hMm === null ||
        resolvedPrediction.weatherSummary.forecastRainProbPct === null)
    ) {
      triggerToast('A verified rainfall forecast is required before skipping irrigation.');
      return;
    }

    setActionLoading(msgId);
    try {
      if (actionType === 'NOW') {
        const res = await fetch('/api/irrigation/valve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fieldId: resolvedPrediction.field.id,
            action: 'OPEN',
            durationMinutes: resolvedPrediction.recommendedPumpDurationMin,
            source: 'AI_COPILOT',
            reason: `Immediate pump run (${resolvedPrediction.pumpDurationFormatted}) triggered via Sasyam AI Copilot recommendation`,
          }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to actuate valve');

        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  actionExecuted: {
                    type: 'NOW',
                    label:
                      activeLang === 'hi'
                        ? `✓ वाल्व चालू — पंप चल रहा है (${resolvedPrediction.pumpDurationFormatted}) (AI Copilot)`
                        : activeLang === 'kn'
                        ? `✓ ಕವಾಟ ಚಾಲೂ — ಪಂಪ್ ಆರಂಭವಾಗಿದೆ (${resolvedPrediction.pumpDurationFormatted}) (AI Copilot)`
                        : `✓ Valve Opened — Running Pump (${resolvedPrediction.pumpDurationFormatted}) (AI Copilot)`,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  },
                }
              : m
          )
        );
        triggerToast(
          activeLang === 'hi'
            ? '⚡ वाल्व चालू! सिंचाई आरंभ हो गई।'
            : activeLang === 'kn'
            ? '⚡ ಕವಾಟ ಚಾಲೂ! ನೀರಾವರಿ ಆರಂಭವಾಯಿತು.'
            : '⚡ Valve opened! Real-time irrigation initiated.'
        );
      } else if (actionType === 'OPTIMAL') {
        triggerToast(
          activeLang === 'hi'
            ? 'अनुकूलित योजना के लिए सिंचाई समय-सारणी खोलें और उपलब्ध पानी दर्ज करें। कोई समय-सारणी नहीं बनाई गई।'
            : activeLang === 'kn'
            ? 'ಅನುಕೂಲಿತ ಯೋಜನೆಗೆ ನೀರಾವರಿ ವೇಳಾಪಟ್ಟಿ ತೆರೆಯಿರಿ ಮತ್ತು ಲಭ್ಯವಿರುವ ನೀರನ್ನು ನಮೂದಿಸಿ. ಯಾವುದೇ ವೇಳಾಪಟ್ಟಿ ರಚಿಸಲಾಗಿಲ್ಲ.'
            : 'Open Irrigation Schedule and enter the verified available-water budget to optimize. No schedule was created.'
        );
        return;
      } else if (actionType === 'CUSTOM') {
        if (!customTime) return;
        const res = await fetch('/api/irrigation/schedule', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fieldId: resolvedPrediction.field.id,
            scheduledTime: customTime,
            durationMinutes: resolvedPrediction.recommendedPumpDurationMin,
            waterDepthMm: resolvedPrediction.recommendedWaterMm,
            source: 'AI_COPILOT',
          }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to schedule time');

        setActiveSchedulePickerMsgId(null);
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  actionExecuted: {
                    type: 'CUSTOM',
                    label:
                      activeLang === 'hi'
                        ? `✓ निर्धारित: ${new Date(customTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} (AI Copilot)`
                        : activeLang === 'kn'
                        ? `✓ ನಿಗದಿ: ${new Date(customTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} (AI Copilot)`
                        : `✓ Scheduled for ${new Date(customTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} (AI Copilot)`,
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  },
                }
              : m
          )
        );
        triggerToast(
          activeLang === 'hi'
            ? '🕒 निर्धारित समय पर सिंचाई सफलतापूर्वक शेड्यूल की गई!'
            : activeLang === 'kn'
            ? '🕒 ನಿರ್ದಿಷ್ಟ ಸಮಯಕ್ಕೆ ನೀರಾವರಿ ನಿಗದಿಯಾಗಿದೆ!'
            : '🕒 Custom irrigation slot confirmed!'
        );
      } else if (actionType === 'SKIP') {
        const res = await fetch('/api/irrigation/skip', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fieldId: resolvedPrediction.field.id,
            rainForecastMm: resolvedPrediction.weatherSummary.forecastRain48hMm,
            rainProbPct: resolvedPrediction.weatherSummary.forecastRainProbPct,
            source: 'AI_COPILOT',
          }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || 'Failed to skip irrigation');

        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  actionExecuted: {
                    type: 'SKIP',
                    label:
                      activeLang === 'hi'
                        ? '✓ बारिश के कारण सिंचाई रोकी गई (भूजल बचत) (AI Copilot)'
                        : activeLang === 'kn'
                        ? '✓ ಮಳೆಯ ಕಾರಣ ನೀರಾವರಿ ರದ್ದು (ಅಂತರ್ಜಲ ಸಂರಕ್ಷಣೆ) (AI Copilot)'
                        : '✓ Skipped — Rain Expected (Groundwater Conserved) (AI Copilot)',
                    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
                  },
                }
              : m
          )
        );
        triggerToast(
          activeLang === 'hi'
            ? '🌧️ बारिश क्रेडिट: सिंचाई रोक दी गई, भूजल सुरक्षित!'
            : activeLang === 'kn'
            ? '🌧️ ಮಳೆ ಮುನ್ಸೂಚನೆ: ನೀರಾವರಿ ರದ್ದುಗೊಳಿಸಲಾಗಿದೆ!'
            : '🌧️ Rain compensation: Irrigation withheld to protect root zone!'
        );
      }

      onScheduleUpdated?.();
    } catch (err: any) {
      console.error('[Action Execution Error]:', err);
      triggerToast(`⚠️ ${err.message || 'Action failed'}`);
    } finally {
      setActionLoading(null);
    }
  };

  // Send message & stream response via SSE (with file upload support)
  const handleSendMessage = async (textToSend?: string) => {
    const text = (textToSend || inputMessage).trim();
    if ((!text && stagedFiles.length === 0) || isStreaming) return;

    setIsStreaming(true);
    setAttachmentError(null);

    // 1. Upload any staged files first
    const uploadedAttachments: ChatAttachmentItem[] = [];
    if (stagedFiles.length > 0) {
      setStagedFiles((prev) => prev.map((f) => ({ ...f, uploading: true })));
      try {
        for (const item of stagedFiles) {
          const formData = new FormData();
          formData.append('file', item.file);
          formData.append('fieldId', String(resolvedPrediction.field.id));

          const upRes = await fetch('/api/copilot/attachments', {
            method: 'POST',
            body: formData,
          });
          const upData = await upRes.json();
          if (upData.success && upData.attachment) {
            uploadedAttachments.push({
              id: upData.attachment.id,
              url: upData.attachment.url,
              fileName: upData.attachment.fileName,
              mimeType: upData.attachment.mimeType,
              sizeBytes: upData.attachment.sizeBytes,
            });
          } else {
            throw new Error(upData.error || `Upload failed for ${item.fileName}`);
          }
        }
      } catch (uploadErr: any) {
        console.error('[Attachment Upload Error]:', uploadErr);
        setAttachmentError(`Upload error: ${uploadErr.message}`);
        setIsStreaming(false);
        setStagedFiles((prev) => prev.map((f) => ({ ...f, uploading: false })));
        return;
      }
      setStagedFiles([]);
    }

    const displayText = text || (activeLang === 'hi' ? 'खेत की संलग्न तस्वीर/रिपोर्ट का कृषि विश्लेषण करें।' : activeLang === 'kn' ? 'ಲಗತ್ತಿಸಲಾದ ಚಿತ್ರ/ವರದಿಯ ಕೃಷಿ ರೋಗನಿರ್ಣಯ ಮಾಡಿ.' : 'Attached field photo / report for agronomic diagnosis.');

    const userMsg: ChatMessageItem = {
      id: `user-${Date.now()}`,
      role: 'user',
      content: displayText,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      attachments: uploadedAttachments.length > 0 ? uploadedAttachments : undefined,
    };

    const assistantMsgId = `asst-${Date.now()}`;
    const hasSafeIrrigationPlan =
      resolvedPrediction.success &&
      Boolean(resolvedPrediction.field.flowRateLitersPerMin) &&
      resolvedPrediction.field.flowRateOrigin === 'MEASURED' &&
      resolvedPrediction.recommendedPumpDurationMin !== null &&
      resolvedPrediction.recommendedPumpDurationMin > 0;
    const hasVerifiedRainForecast =
      resolvedPrediction.success &&
      resolvedPrediction.weatherSummary.forecastRain48hMm !== null &&
      resolvedPrediction.weatherSummary.forecastRainProbPct !== null;
    const initialAssistantMsg: ChatMessageItem = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      actions: {
        canIrrigateNow: hasSafeIrrigationPlan && resolvedPrediction.action !== 'HOLD_OPTIMAL',
        canScheduleOptimal: hasSafeIrrigationPlan && resolvedPrediction.action !== 'HOLD_OPTIMAL',
        canScheduleCustom: hasSafeIrrigationPlan && resolvedPrediction.action !== 'HOLD_OPTIMAL',
        canSkipRain: hasVerifiedRainForecast && (resolvedPrediction.weatherSummary.forecastRainProbPct ?? 0) >= 60,
        fieldId: String(resolvedPrediction.field.id),
        recommendedWaterMm: resolvedPrediction.recommendedWaterMm,
        recommendedVolumeLiters: resolvedPrediction.recommendedVolumeLiters,
        pumpDurationFormatted: resolvedPrediction.pumpDurationFormatted,
        rainForecastMm: resolvedPrediction.weatherSummary.forecastRain48hMm,
        rainProbPct: resolvedPrediction.weatherSummary.forecastRainProbPct,
      },
    };

    const updatedHistory = [...messages, userMsg];
    setMessages([...updatedHistory, initialAssistantMsg]);
    setInputMessage('');

    // Respect interruption: cleanly stop any playing audio when farmer sends new message
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current = null;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setPlayingMessageId(null);

    // Track whether this turn originated from voice input for auto-play loop
    const isVoiceTurn = Boolean(detectedVoiceLang);
    const turnLang = detectedVoiceLang || activeLang;
    if (detectedVoiceLang) {
      setDetectedVoiceLang(null);
      setDetectedVoiceLangName(null);
    }

    try {
      const serializedContext = serializePredictionContext(resolvedPrediction);

      const res = await fetch('/api/predictor/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          session_id: sessionId,
          prediction_context: serializedContext,
          conversation_history: updatedHistory.map((m) => ({ role: m.role, content: m.content })),
          user_message: displayText,
          lang: turnLang,
          attachments: uploadedAttachments,
        }),
      });

      if (!res.ok) {
        throw new Error(`Server returned status: ${res.status}`);
      }

      const reader = res.body?.getReader();
      if (!reader) throw new Error('No readable stream available');

      const decoder = new TextDecoder();
      let buffer = '';
      let accumulatedContent = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const clean = line.replace(/^data:\s*/, '').trim();
          if (!clean) continue;

          try {
            const parsed = JSON.parse(clean);
            if (parsed.token) {
              accumulatedContent += parsed.token;
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantMsgId ? { ...m, content: accumulatedContent } : m))
              );
            }
            if (parsed.actions) {
              setMessages((prev) =>
                prev.map((m) => (m.id === assistantMsgId ? { ...m, actions: parsed.actions } : m))
              );
            }
            if (parsed.done) {
              setIsStreaming(false);

              // Auto-play response per farmer setting (Always / After voice input only / Never)
              try {
                const ttsPref = localStorage.getItem('sasyam_tts_mode') || 'VOICE_ONLY';
                if (ttsPref === 'ALWAYS' || (ttsPref === 'VOICE_ONLY' && isVoiceTurn)) {
                  if (accumulatedContent && accumulatedContent.trim().length > 0) {
                    setTimeout(() => {
                      handlePlayTts(assistantMsgId, accumulatedContent);
                    }, 250);
                  }
                }
              } catch {}
            }
          } catch {}
        }
      }
    } catch (err: any) {
      console.error('[Chatbot error]:', err);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                content:
                  activeLang === 'hi'
                    ? `⚠️ उत्तर प्राप्त करने में समस्या हुई: ${err.message || 'नेटवर्क त्रुटि'}`
                    : activeLang === 'kn'
                    ? `⚠️ ಪ್ರತಿಕ್ರಿಯೆ ಪಡೆಯುವಲ್ಲಿ ದೋಷ ಸಂಭವಿಸಿದೆ: ${err.message || 'ನೆಟ್‌ವರ್ಕ್ ದೋಷ'}`
                    : `⚠️ Error receiving advice: ${err.message || 'Network stream failure'}`,
              }
            : m
        )
      );
    } finally {
      setIsStreaming(false);
      setTimeout(() => inputRef.current?.focus(), 100);
    }
  };

  // 1. "+ New Chat" Action: auto-archives current conversation if it has user messages, then resets
  const handleNewChat = () => {
    // If current conversation has user messages, automatically save it first
    const userMessages = messages.filter((m) => m.role === 'user');
    if (userMessages.length > 0) {
      const firstQuery = userMessages[0].content.slice(0, 36);
      const newSavedSession: SavedChatSession = {
        id: sessionId,
        title: `${firstQuery}...`,
        timestamp: new Date().toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }),
        fieldName: resolvedPrediction.field.name,
        cropType: resolvedPrediction.field.cropType,
        messages: [...messages],
      };
      // Prepend without duplicates
      const filtered = savedSessions.filter((s) => s.id !== sessionId);
      persistSessions([newSavedSession, ...filtered]);
    }

    // Start fresh session
    const newSessId = `sess-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    setSessionId(newSessId);
    setMessages([
      {
        id: `msg-welcome-${Date.now()}`,
        role: 'assistant',
        content: getGreetingMessage(activeLang),
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);
    triggerToast(activeLang === 'hi' ? 'नई चैट शुरू की गई!' : activeLang === 'kn' ? 'ಹೊಸ ಚಾಟ್ ಪ್ರಾರಂಭವಾಗಿದೆ!' : 'New chat started!');
  };

  // 2. "Save Chat" Action: explicitly saves the current chat to storage
  const handleSaveChat = () => {
    const userMessages = messages.filter((m) => m.role === 'user');
    const title = userMessages.length > 0
      ? `${userMessages[0].content.slice(0, 36)}...`
      : `${resolvedPrediction.field.name} Advisory`;

    const newSavedSession: SavedChatSession = {
      id: sessionId,
      title,
      timestamp: new Date().toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }),
      fieldName: resolvedPrediction.field.name,
      cropType: resolvedPrediction.field.cropType,
      messages: [...messages],
    };

    const filtered = savedSessions.filter((s) => s.id !== sessionId);
    persistSessions([newSavedSession, ...filtered]);
    triggerToast(
      activeLang === 'hi'
        ? '💾 बातचीत सफलतापूर्वक सहेजी गई!'
        : activeLang === 'kn'
        ? '💾 ಸಂಭಾಷಣೆಯನ್ನು ಯಶಸ್ವಿಯಾಗಿ ಉಳಿಸಲಾಗಿದೆ!'
        : '💾 Chat session saved successfully!'
    );
  };

  // 3. Load previous saved chat session
  const handleLoadSession = (sess: SavedChatSession) => {
    setSessionId(sess.id);
    setMessages(sess.messages);
    setShowSavedDrawer(false);
    triggerToast(
      activeLang === 'hi'
        ? `पुनः लोड किया गया: ${sess.title}`
        : activeLang === 'kn'
        ? `ಮರುಲೋಡ್ ಮಾಡಲಾಗಿದೆ: ${sess.title}`
        : `Loaded chat: ${sess.title}`
    );
  };

  // 4. Delete saved session
  const handleDeleteSession = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = savedSessions.filter((s) => s.id !== id);
    persistSessions(updated);
  };

  // 5. Export chat transcript as a .txt file
  const handleExportChat = () => {
    const textContent = [
      `============================================================`,
      `SASYAM AI - PRECISION IRRIGATION ADVISORY TRANSCRIPT`,
      `============================================================`,
      `Field: ${resolvedPrediction.field.name} (${resolvedPrediction.field.cropType})`,
      `Soil Type: ${resolvedPrediction.field.soilType} | Area: ${resolvedPrediction.field.areaAcres} Acres`,
      `Exported At: ${new Date().toLocaleString()}`,
      `Session ID: ${sessionId}`,
      `============================================================\n`,
      ...messages.map((m) => `[${m.timestamp}] ${m.role.toUpperCase()}:\n${m.content}\n`),
    ].join('\n');

    const blob = new Blob([textContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Sasyam_Chat_${resolvedPrediction.field.id}_${Date.now()}.txt`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const triggerToast = (msg: string) => {
    setSaveToast(msg);
    setTimeout(() => setSaveToast(null), 3000);
  };

  return (
    <div className="flex flex-col h-full border border-emerald-500/30 rounded-panel bg-gradient-to-b from-surface via-surface-light/50 to-surface-dark/5 shadow-md overflow-hidden transition-all relative">
      {/* Toast Notification Banner */}
      {saveToast && (
        <div className="absolute top-14 left-1/2 -translate-x-1/2 z-50 bg-emerald-600 text-white text-xs font-semibold px-4 py-1.5 rounded-pill shadow-lg flex items-center gap-1.5 animate-bounce">
          <span>✓</span>
          <span>{saveToast}</span>
        </div>
      )}

      {/* Header Bar */}
      <div className="p-3 sm:p-3.5 bg-gradient-to-r from-emerald-950 via-surface-dark to-emerald-950 text-white flex flex-col md:flex-row md:items-center justify-between gap-2.5 border-b border-emerald-800/40 flex-shrink-0">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="w-8 h-8 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center text-lg shadow-xs flex-shrink-0">
            🤖
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h3 className="font-display text-sm sm:text-base font-bold text-white tracking-wide truncate">
                {activeLang === 'hi'
                  ? 'सस्यम एआई कृषि कोपायलट'
                  : activeLang === 'kn'
                  ? 'ಸಸ್ಯಮ್ ಎಐ ಕೃಷಿ ಕೋಪೈಲಟ್'
                  : 'Sasyam AI Agritech Copilot'}
              </h3>
              <span className="hidden lg:inline-flex items-center gap-1 px-2 py-0.5 rounded-pill text-[10px] font-mono bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                <span>Sarvam AI Indic LLM</span>
              </span>
            </div>
            <p className="text-[11px] text-emerald-200/80 truncate">
              {resolvedPrediction.field.name} • {cropName} ({cropStage})
            </p>
          </div>
        </div>

        {/* Action Controls: Language Switcher, Translate, New Chat, Save Chat, Saved History, Close */}
        <div className="flex items-center flex-wrap gap-1.5 flex-shrink-0">
          {/* Language Selector Pills */}
          <div className="flex items-center rounded-pill bg-emerald-900/70 p-0.5 border border-emerald-700/60 text-[11px] font-medium mr-0.5">
            {(['en', 'hi', 'kn'] as Language[]).map((l) => (
              <button
                key={l}
                type="button"
                onClick={() => handleSwitchLanguage(l)}
                className={`px-2 py-0.5 rounded-pill transition-all ${
                  activeLang === l
                    ? 'bg-emerald-500 text-ink font-bold shadow-xs'
                    : 'text-emerald-200/80 hover:text-white'
                }`}
                title={l === 'hi' ? 'हिंदी में बदलें' : l === 'kn' ? 'ಕನ್ನಡಕ್ಕೆ ಬದಲಿಸಿ' : 'Switch to English'}
              >
                {l === 'en' ? 'EN' : l === 'hi' ? 'हिंदी' : 'ಕನ್ನಡ'}
              </button>
            ))}
          </div>

          {/* Translate Current Chat Button */}
          {messages.some((m) => m.role === 'user') && (
            <button
              type="button"
              disabled={isTranslating}
              onClick={() => handleTranslateCurrentChat(activeLang)}
              className="px-2 py-1 rounded-pill text-[11px] font-semibold text-emerald-300 hover:text-white hover:bg-emerald-900/60 transition-colors border border-emerald-700/60 flex items-center gap-1 disabled:opacity-50"
              title={
                activeLang === 'hi'
                  ? 'पूरी बातचीत का हिंदी में अनुवाद करें'
                  : activeLang === 'kn'
                  ? 'ಸಂಪೂರ್ಣ ಸಂಭಾಷಣೆಯನ್ನು ಕನ್ನಡಕ್ಕೆ ಭಾಷಾಂತರಿಸಿ'
                  : 'Translate entire conversation'
              }
            >
              <span>{isTranslating ? '⏳' : '🌐'}</span>
              <span className="hidden sm:inline">
                {isTranslating
                  ? (activeLang === 'hi' ? 'अनुवाद...' : activeLang === 'kn' ? 'ಅನುವಾದ...' : 'Translating...')
                  : (activeLang === 'hi' ? 'अनुवाद' : activeLang === 'kn' ? 'ಅನುವಾದ' : 'Translate')}
              </span>
            </button>
          )}

          {/* New Chat Button */}
          <button
            type="button"
            onClick={handleNewChat}
            className="px-2 py-1 rounded-pill text-[11px] font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition-all shadow-xs flex items-center gap-1 border border-emerald-400/30"
            title="Start New Chat Session"
          >
            <span>+</span>
            <span className="hidden sm:inline">
              {activeLang === 'hi' ? 'नई चैट' : activeLang === 'kn' ? 'ಹೊಸ ಚಾಟ್' : 'New Chat'}
            </span>
          </button>

          {/* Save Chat Button */}
          <button
            type="button"
            onClick={handleSaveChat}
            className="px-2 py-1 rounded-pill text-[11px] font-semibold text-emerald-300 hover:text-white hover:bg-emerald-900/60 transition-colors border border-emerald-700/60 flex items-center gap-1"
            title="Save Current Conversation"
          >
            <span>💾</span>
            <span className="hidden sm:inline">
              {activeLang === 'hi' ? 'सहेजें' : activeLang === 'kn' ? 'ಉಳಿಸಿ' : 'Save'}
            </span>
          </button>

          {/* Saved Chats Drawer Toggle */}
          <button
            type="button"
            onClick={() => setShowSavedDrawer(!showSavedDrawer)}
            className={`px-2 py-1 rounded-pill text-[11px] font-semibold transition-colors border flex items-center gap-1 ${
              showSavedDrawer
                ? 'bg-emerald-500 text-ink border-emerald-400'
                : 'text-emerald-300 hover:text-white hover:bg-emerald-900/60 border-emerald-700/60'
            }`}
            title="View Saved Conversations"
          >
            <span>📁</span>
            <span className="hidden sm:inline">
              {activeLang === 'hi'
                ? `सहेजी गई (${savedSessions.length})`
                : activeLang === 'kn'
                ? `ಉಳಿಸಿದ (${savedSessions.length})`
                : `Saved (${savedSessions.length})`}
            </span>
          </button>

          {/* Export Transcript */}
          <button
            type="button"
            onClick={handleExportChat}
            className="w-7 h-7 rounded-pill text-emerald-300 hover:text-white hover:bg-emerald-900/60 transition-colors flex items-center justify-center text-xs border border-transparent hover:border-emerald-700/60"
            title="Export Chat as Text Transcript"
          >
            ⬇
          </button>

          {/* Close Sidebar Drawer (if in drawer mode) */}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="w-7 h-7 rounded-pill text-emerald-300 hover:text-white hover:bg-emerald-900/60 transition-colors flex items-center justify-center text-sm font-bold border border-transparent hover:border-emerald-700/60"
              title="Close Chatbot Sidebar"
            >
              ✕
            </button>
          )}
        </div>
      </div>

      {/* Main Body */}
      <div className="flex-1 flex flex-col min-h-0 relative">
        {/* Slide-over Saved Chats Panel */}
        {showSavedDrawer && (
          <div className="absolute inset-0 z-30 bg-bg/95 backdrop-blur-md p-4 flex flex-col border-b border-line animate-fadeIn">
            <div className="flex items-center justify-between pb-3 border-b border-line mb-3">
              <div className="flex items-center gap-2">
                <span className="text-base">📁</span>
                <h4 className="font-semibold text-sm text-ink">
                  {activeLang === 'hi'
                    ? 'सहेजी गई बातचीत'
                    : activeLang === 'kn'
                    ? 'ಉಳಿಸಿದ ಸಂಭಾಷಣೆಗಳು'
                    : 'Saved Conversations'}
                </h4>
                <span className="text-xs px-2 py-0.5 rounded-pill border border-sage bg-transparent text-sage font-mono">
                  {savedSessions.length}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowSavedDrawer(false)}
                className="w-7 h-7 rounded-pill border border-line flex items-center justify-center text-xs text-muted hover:text-ink transition-colors"
              >
                ✕
              </button>
            </div>

            {savedSessions.length === 0 ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center p-6 text-muted space-y-2">
                <div className="text-3xl">📭</div>
                <p className="text-xs">
                  {activeLang === 'hi'
                    ? 'अभी तक कोई सहेजी गई चैट नहीं है। बातचीत को सहेजने के लिए "💾 सहेजें" पर क्लिक करें।'
                    : activeLang === 'kn'
                    ? 'ಇನ್ನೂ ಯಾವುದೇ ಚಾಟ್ ಉಳಿಸಿಲ್ಲ. ಸಂಭಾಷಣೆಯನ್ನು ಉಳಿಸಲು "💾 ಉಳಿಸಿ" ಕ್ಲಿಕ್ ಮಾಡಿ.'
                    : 'No saved chats yet. Click "💾 Save" to archive active conversations.'}
                </p>
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto space-y-2 pr-1 custom-scroll">
                {savedSessions.map((sess) => (
                  <div
                    key={sess.id}
                    onClick={() => handleLoadSession(sess)}
                    className="p-3 rounded-[12px] border border-line bg-surface hover:border-sage hover:bg-sage/5 cursor-pointer transition-all flex items-center justify-between gap-3 shadow-xs group"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="font-medium text-xs text-ink truncate">{sess.title}</span>
                        <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-surface-dark/10 text-muted">
                          {sess.fieldName}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 text-[10px] text-muted mt-1 font-mono">
                        <span>🕒 {sess.timestamp}</span>
                        <span>💬 {sess.messages.length} msgs</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={(e) => handleDeleteSession(sess.id, e)}
                      className="w-6 h-6 rounded-pill text-muted hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 flex items-center justify-center text-xs opacity-0 group-hover:opacity-100 transition-opacity"
                      title="Delete saved conversation"
                    >
                      🗑️
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Pinned Field Context Chip / Banner */}
        <div className="px-3 py-2 bg-surface border-b border-line/60 flex items-center justify-between text-xs flex-shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sage font-bold text-xs">📌</span>
            <div className="min-w-0 truncate">
              <span className="font-semibold text-ink text-xs">{pinnedField?.name || 'Plot Alpha'}</span>
              <span className="text-[10px] text-muted font-mono ml-1.5">
                ({pinnedField?.crop_type || pinnedField?.cropType || 'Crop'}, {pinnedField?.crop_stage || pinnedField?.cropStage || 'Stage'} • {Number(pinnedField?.area_acres ?? pinnedField?.areaAcres) || '—'} ac • {resolvedPrediction.success ? `${resolvedPrediction.inputMoisturePct.toFixed(1)}% VWC` : 'No verified reading'})
              </span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <span className={`w-2 h-2 rounded-full ${
              resolvedPrediction.action === 'HOLD_OPTIMAL' ? 'bg-sage' :
              resolvedPrediction.action === 'SKIP_RAIN' ? 'bg-cyan-500' : 'bg-amber-500'
            }`} />
            <span className="text-[10px] font-mono text-muted uppercase">
              {resolvedPrediction.action}
            </span>
          </div>
        </div>

        {/* Quick Suggestion Chips Carousel */}
        <div className="p-3 bg-surface/50 border-b border-line/60 flex-shrink-0 space-y-1.5">
          <div className="flex items-center justify-between text-[10px] uppercase font-mono tracking-wider text-muted">
            <span>
              {activeLang === 'hi'
                ? '⚡ त्वरित प्रश्न (सुझाव):'
                : activeLang === 'kn'
                ? '⚡ ತ್ವರಿತ ಪ್ರಶ್ನೆಗಳು (ಸಲಹೆಗಳು):'
                : '⚡ Suggested Inquiries & What-If Scenarios:'}
            </span>
            <span className="text-[9px] font-normal lowercase opacity-75">click to ask</span>
          </div>
          <div className="flex items-center gap-2 overflow-x-auto pb-1 custom-scroll text-xs">
            {suggestionChips.map((chip, idx) => (
              <button
                key={idx}
                type="button"
                disabled={isStreaming}
                onClick={() => handleSendMessage(chip.prompt)}
                className="whitespace-nowrap px-3 py-1.5 rounded-pill bg-bg border border-line hover:border-sage hover:bg-sage/10 text-ink text-xs font-medium transition-all shadow-2xs disabled:opacity-50 flex-shrink-0"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Chat Message Scrollable Container */}
        <div className="flex-1 p-4 overflow-y-auto space-y-3 custom-scroll">
          {messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex gap-2.5 ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              {msg.role === 'assistant' && (
                <div className="w-7 h-7 rounded-full bg-emerald-600/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 flex items-center justify-center text-xs flex-shrink-0 mt-0.5 shadow-2xs">
                  🤖
                </div>
              )}

              <div
                className={`max-w-[85%] rounded-[14px] px-4 py-2.5 text-xs leading-relaxed shadow-2xs ${
                  msg.role === 'user'
                    ? 'bg-ink text-on-dark rounded-tr-xs'
                    : 'bg-bg text-ink border border-line rounded-tl-xs'
                }`}
              >
                {/* Inline Message Attachments (Photos / Soil Reports) */}
                {msg.attachments && msg.attachments.length > 0 && (
                  <div className="mb-2.5 flex flex-wrap gap-2">
                    {msg.attachments.map((att, idx) => (
                      <div key={idx} className="group relative">
                        {att.mimeType.startsWith('image/') || /\.(jpg|jpeg|png|webp|heic)$/i.test(att.fileName) ? (
                          <a
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block overflow-hidden rounded-panel border border-line hover:border-sage transition-all"
                            title={`View ${att.fileName}`}
                          >
                            <img
                              src={att.url}
                              alt={att.fileName}
                              className="max-h-36 max-w-[200px] object-cover rounded-panel"
                            />
                            <div className="text-[10px] px-1.5 py-0.5 truncate max-w-[200px] text-muted font-mono bg-surface/80">
                              {att.fileName}
                            </div>
                          </a>
                        ) : (
                          <a
                            href={att.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center gap-2 p-2 rounded-panel border border-line hover:border-sage bg-surface text-ink transition-colors"
                            title={`Open ${att.fileName}`}
                          >
                            <div className="w-6 h-6 rounded bg-sage/20 text-sage flex items-center justify-center text-[10px] font-bold font-mono">
                              PDF
                            </div>
                            <div className="min-w-0 max-w-[160px]">
                              <p className="text-[11px] font-medium truncate">{att.fileName}</p>
                              <p className="text-[9px] text-muted font-mono">{(att.sizeBytes / 1024).toFixed(0)} KB</p>
                            </div>
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {/* Message body with Markdown support */}
                <div className="whitespace-pre-wrap space-y-1 font-sans">
                  {msg.content}
                  {isStreaming && msg.role === 'assistant' && msg.content && (
                    <span className="inline-block w-1.5 h-3 ml-1 bg-emerald-500 animate-pulse" />
                  )}
                </div>

                {/* Irrigation Action Chips (under recommendations) */}
                {msg.role === 'assistant' && msg.content && !isStreaming && (
                  <>
                    {msg.actionExecuted ? (
                      <div className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1 rounded-pill text-[11px] font-medium bg-sage/15 text-sage border border-sage/30">
                        <span className="w-1.5 h-1.5 rounded-full bg-sage" />
                        <span>{msg.actionExecuted.label}</span>
                        <span className="text-[9px] font-mono text-muted">[{msg.actionExecuted.timestamp}]</span>
                      </div>
                    ) : (
                      resolvedPrediction.success &&
                      (msg.actions?.canIrrigateNow || resolvedPrediction.action !== 'HOLD_OPTIMAL') && (
                        <div className="mt-3 pt-2.5 border-t border-line/60 space-y-2">
                          <div className="text-[10px] uppercase font-mono tracking-wider text-muted flex items-center justify-between">
                            <span>
                              {activeLang === 'hi' ? 'सिंचाई क्रियाएं:' : activeLang === 'kn' ? 'ನೀರಾವರಿ ಕ್ರಮಗಳು:' : 'Irrigation Actions:'}
                            </span>
                            <span className="text-[9px] text-sage font-medium">AI Copilot</span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {/* 1. Irrigate now */}
                            <button
                              type="button"
                              disabled={actionLoading === msg.id}
                              onClick={() => handleExecuteAction(msg.id, 'NOW')}
                              className="px-2.5 py-1 rounded-pill text-[11px] font-medium bg-ink text-on-dark hover:opacity-90 transition-all flex items-center gap-1 border border-ink disabled:opacity-50 shadow-2xs"
                              title="Actuate pump immediately"
                            >
                              <span>⚡</span>
                              <span>{activeLang === 'hi' ? 'तुरंत सिंचाई करें' : activeLang === 'kn' ? 'ಈಗಲೇ ನೀರು ಹಾಯಿಸಿ' : 'Irrigate now'}</span>
                              <span className="text-[10px] opacity-75">({resolvedPrediction.pumpDurationFormatted})</span>
                            </button>

                            {/* 2. Schedule for next optimal window */}
                            <button
                              type="button"
                              disabled={actionLoading === msg.id}
                              onClick={() => handleExecuteAction(msg.id, 'OPTIMAL')}
                              className="px-2.5 py-1 rounded-pill text-[11px] font-medium bg-bg hover:bg-surface border border-line text-ink hover:border-sage transition-all flex items-center gap-1 disabled:opacity-50 shadow-2xs"
                              title="Schedule for Dawn 05:30 or Dusk 17:30 slot"
                            >
                              <span>🌅</span>
                              <span>{activeLang === 'hi' ? 'अगली इष्टतम पाली' : activeLang === 'kn' ? 'ಸೂಕ್ತ ಸಮಯ ನಿಗದಿ' : 'Schedule optimal window'}</span>
                              <span className="text-[9px] text-muted">(05:30 / 17:30)</span>
                            </button>

                            {/* 3. Schedule for a specific time */}
                            <button
                              type="button"
                              disabled={actionLoading === msg.id}
                              onClick={() =>
                                setActiveSchedulePickerMsgId(
                                  activeSchedulePickerMsgId === msg.id ? null : msg.id
                                )
                              }
                              className="px-2.5 py-1 rounded-pill text-[11px] font-medium bg-bg hover:bg-surface border border-line text-ink hover:border-sage transition-all flex items-center gap-1 disabled:opacity-50 shadow-2xs"
                              title="Choose specific date and time"
                            >
                              <span>🕒</span>
                              <span>{activeLang === 'hi' ? 'समय चुनें...' : activeLang === 'kn' ? 'ಸಮಯ ಆಯ್ಕೆ...' : 'Schedule specific time...'}</span>
                            </button>

                            {/* 4. Skip (rain expected) */}
                            {(msg.actions?.canSkipRain || (resolvedPrediction.weatherSummary.forecastRainProbPct ?? 0) >= 60) && (
                              <button
                                type="button"
                                disabled={actionLoading === msg.id}
                                onClick={() => handleExecuteAction(msg.id, 'SKIP')}
                                className="px-2.5 py-1 rounded-pill text-[11px] font-medium bg-sage/15 text-sage hover:bg-sage/25 border border-sage/40 transition-all flex items-center gap-1 disabled:opacity-50 shadow-2xs"
                                title="Withhold irrigation for upcoming rain"
                              >
                                <span>🌧️</span>
                                <span>{activeLang === 'hi' ? 'बारिश के कारण छोड़ें' : activeLang === 'kn' ? 'ಮಳೆಯಿಂದ ರದ್ದು' : 'Skip (rain expected)'}</span>
                                <span className="text-[9px] opacity-80">
                                  ({resolvedPrediction.weatherSummary.forecastRain48hMm}mm)
                                </span>
                              </button>
                            )}
                          </div>

                          {/* Specific time selector input popover */}
                          {activeSchedulePickerMsgId === msg.id && (
                            <div className="p-2.5 bg-surface rounded-panel border border-line mt-2 space-y-2 animate-fadeIn">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-medium text-ink">
                                  {activeLang === 'hi' ? 'सिंचाई समय चुनें:' : activeLang === 'kn' ? 'ನೀರಾವರಿ ಸಮಯ ಆಯ್ಕೆಮಾಡಿ:' : 'Select Irrigation Time:'}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setActiveSchedulePickerMsgId(null)}
                                  className="text-muted hover:text-ink text-xs"
                                >
                                  ✕
                                </button>
                              </div>
                              <div className="flex items-center gap-2">
                                <input
                                  type="datetime-local"
                                  value={customScheduleTime}
                                  onChange={(e) => setCustomScheduleTime(e.target.value)}
                                  className="bg-bg border border-line rounded-pill px-3 py-1 text-xs text-ink focus:outline-none focus:border-sage"
                                />
                                <button
                                  type="button"
                                  disabled={!customScheduleTime || actionLoading === msg.id}
                                  onClick={() => handleExecuteAction(msg.id, 'CUSTOM', customScheduleTime)}
                                  className="px-3 py-1 rounded-pill text-xs font-medium bg-ink text-on-dark hover:opacity-90 disabled:opacity-50 transition-all"
                                >
                                  {actionLoading === msg.id ? '...' : (activeLang === 'hi' ? 'पुष्टि करें' : activeLang === 'kn' ? 'ಖಚಿತಪಡಿಸಿ' : 'Confirm')}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )
                    )}

                    {/* Conversational Field Registration Confirmation Action */}
                    {msg.actions?.canRegisterField && msg.actions?.fieldToRegister && !msg.actionExecuted && (
                      <div className="mt-3 pt-2.5 bg-bg p-2.5 rounded-panel border border-line space-y-2">
                        <div className="text-[11px] text-ink">
                          <span className="font-semibold text-sage">
                            {activeLang === 'hi' ? '📝 नया खेत पंजीकरण विवरण:' : activeLang === 'kn' ? '📝 ಹೊಸ ಜಮೀನು ನೋಂದಣಿ ವಿವರ:' : '📝 Confirm Field Intake:'}
                          </span>
                          <p className="text-[10px] text-muted font-mono mt-0.5">
                            {msg.actions.fieldToRegister.name} • {msg.actions.fieldToRegister.cropType} ({msg.actions.fieldToRegister.cropStage}) • {msg.actions.fieldToRegister.soilType} • {msg.actions.fieldToRegister.areaAcres} ac
                          </p>
                        </div>
                        <button
                          type="button"
                          disabled={actionLoading === 'register-field'}
                          onClick={() => handleConfirmRegisterField(msg.actions?.fieldToRegister)}
                          className="px-3 py-1.5 rounded-pill text-xs font-semibold bg-sage hover:bg-sage/90 text-on-dark transition-all shadow-xs flex items-center gap-1 disabled:opacity-50"
                        >
                          <span>✓</span>
                          <span>
                            {actionLoading === 'register-field'
                              ? (activeLang === 'hi' ? 'पंजीकरण हो रहा है...' : activeLang === 'kn' ? 'ನೋಂದಾಯಿಸಲಾಗುತ್ತಿದೆ...' : 'Registering...')
                              : (activeLang === 'hi' ? 'खेत पंजीकृत करें' : activeLang === 'kn' ? 'ಜಮೀನು ನೋಂದಾಯಿಸಿ' : 'Register Field')}
                          </span>
                        </button>
                      </div>
                    )}
                  </>
                )}

                <div
                  className={`text-[9px] mt-1.5 font-mono ${
                    msg.role === 'user' ? 'text-on-dark/60 text-right' : 'text-muted flex items-center justify-between'
                  }`}
                >
                  <span>{msg.timestamp}</span>
                  {msg.role === 'assistant' && msg.content && !isStreaming && (
                    <button
                      type="button"
                      onClick={() => handlePlayTts(msg.id, msg.content)}
                      disabled={ttsLoadingMessageId === msg.id}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-pill transition-all ${
                        playingMessageId === msg.id
                          ? 'border border-sage bg-transparent text-sage font-semibold'
                          : 'text-muted hover:text-ink hover:bg-surface-dark/10'
                      }`}
                      title={
                        playingMessageId === msg.id
                          ? 'Stop audio playback'
                          : ttsLoadingMessageId === msg.id
                          ? 'Generating speech...'
                          : 'Listen to advice (Text-to-Speech)'
                      }
                    >
                      {ttsLoadingMessageId === msg.id ? (
                        <span className="w-2.5 h-2.5 border border-current border-t-transparent rounded-full animate-spin" />
                      ) : playingMessageId === msg.id ? (
                        <>
                          <svg className="w-3 h-3 text-emerald-600 dark:text-emerald-400 animate-pulse motion-reduce:animate-none" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          <span className="text-[10px]">Playing...</span>
                        </>
                      ) : (
                        <>
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path
                              strokeLinecap="round"
                              strokeLinejoin="round"
                              strokeWidth="2"
                              d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M11 5L6 9H2v6h4l5 4V5z"
                            />
                          </svg>
                          <span className="text-[10px] hidden sm:inline">Listen</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {msg.role === 'user' && (
                <div className="w-7 h-7 rounded-full bg-ink text-on-dark flex items-center justify-center text-[10px] font-bold flex-shrink-0 mt-0.5 shadow-2xs">
                  🧑‍🌾
                </div>
              )}
            </div>
          ))}
          <div ref={messagesEndRef} />
        </div>

        {/* Inline Attachment Error Message Banner */}
        {attachmentError && (
          <div className="px-3 py-1.5 bg-rose-500/10 border-t border-rose-500/20 text-rose-700 dark:text-rose-300 text-[11px] flex items-center justify-between flex-shrink-0">
            <span>⚠️ {attachmentError}</span>
            <button
              type="button"
              onClick={() => setAttachmentError(null)}
              className="text-muted hover:text-ink text-xs px-1"
            >
              ✕
            </button>
          </div>
        )}

        {/* Staged Attachments Strip (before sending) */}
        {stagedFiles.length > 0 && (
          <div className="p-2 bg-surface/90 border-t border-line/60 flex items-center gap-2 overflow-x-auto custom-scroll flex-shrink-0">
            {stagedFiles.map((stg) => (
              <div
                key={stg.id}
                className="relative group flex items-center gap-1.5 p-1.5 pr-2 rounded-panel border border-line bg-bg shadow-2xs flex-shrink-0 text-xs"
              >
                {stg.previewUrl ? (
                  <img
                    src={stg.previewUrl}
                    alt={stg.fileName}
                    className="w-8 h-8 rounded object-cover border border-line/60"
                  />
                ) : (
                  <div className="w-8 h-8 rounded bg-sage/15 text-sage flex items-center justify-center font-mono text-[10px] font-bold">
                    PDF
                  </div>
                )}
                <div className="max-w-[130px] min-w-0">
                  <p className="text-[11px] text-ink truncate font-medium">{stg.fileName}</p>
                  <p className="text-[9px] text-muted font-mono">{(stg.sizeBytes / 1024).toFixed(0)} KB</p>
                </div>
                <button
                  type="button"
                  onClick={() => handleRemoveStagedFile(stg.id)}
                  className="w-4 h-4 rounded-full bg-surface-dark/10 hover:bg-rose-500 hover:text-white flex items-center justify-center text-[10px] text-muted transition-colors ml-1"
                  title="Remove attachment"
                >
                  ✕
                </button>
                {stg.uploading && (
                  <div className="absolute inset-x-0 bottom-0 h-0.5 bg-sage animate-pulse rounded-b" />
                )}
              </div>
            ))}
          </div>
        )}

        {/* Detected Spoken Language Badge (pre-filled input editable before dispatch) */}
        {detectedVoiceLang && inputMessage && (
          <div className="px-3 py-1 bg-surface-light border-t border-line/60 text-[11px] text-muted flex items-center justify-between flex-shrink-0">
            <div className="flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-sage" />
              <span>
                {activeLang === 'hi' ? 'पहचानी गई भाषा:' : activeLang === 'kn' ? 'ಪತ್ತೆಯಾದ ಭಾಷೆ:' : 'Spoken language:'}{' '}
                <strong className="text-ink font-semibold">
                  {detectedVoiceLangName || (detectedVoiceLang === 'kn' ? 'Kannada' : detectedVoiceLang === 'hi' ? 'Hindi' : 'English')}
                </strong>
                <span className="text-muted ml-1.5 hidden sm:inline">
                  {activeLang === 'hi'
                    ? '• उत्तर इसी भाषा में दिया जाएगा'
                    : activeLang === 'kn'
                    ? '• ಉತ್ತರವನ್ನು ಇದೇ ಭಾಷೆಯಲ್ಲಿ ನೀಡಲಾಗುವುದು'
                    : '• Response will match spoken language'}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setDetectedVoiceLang(null);
                setDetectedVoiceLangName(null);
              }}
              className="text-muted hover:text-ink text-[10px]"
              title="Clear language override"
            >
              ✕
            </button>
          </div>
        )}

        {/* Input Box & Action */}
        <div className="p-3 bg-surface border-t border-line/60 flex-shrink-0">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSendMessage();
            }}
            className="flex items-center gap-2"
          >
            {/* Hidden File Input for Photos and Reports */}
            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.heic,.pdf,image/jpeg,image/png,image/webp,image/heic,application/pdf"
              multiple
              onChange={handleFileSelect}
              className="hidden"
            />

            <input
              ref={inputRef}
              type="text"
              value={inputMessage}
              disabled={isStreaming}
              onChange={(e) => setInputMessage(e.target.value)}
              placeholder={
                activeLang === 'hi'
                  ? 'सिंचाई, मौसम, पत्तियों के पीलेपन या पंप के बारे में पूछें...'
                  : activeLang === 'kn'
                  ? 'ನೀರಾವರಿ, ಹವಾಮಾನ, ಎಲೆಗಳ ಹಳದಿ ಅಥವಾ ಪಂಪ್ ಬಗ್ಗೆ ಪ್ರಶ್ನೆ ಕೇಳಿ...'
                  : 'Ask about irrigation schedules, rain forecasts, leaf health, or motor controls...'
              }
              className="flex-1 bg-bg border border-line rounded-pill px-4 py-2.5 text-xs text-ink placeholder-muted/60 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 font-medium shadow-xs"
            />

            {/* Field Selector Dropdown inside chat input bar */}
            <div className="relative flex-shrink-0">
              <select
                value={pinnedFieldId || ''}
                onChange={(e) => handleSelectField(e.target.value)}
                className="h-9 max-w-[130px] sm:max-w-[160px] truncate bg-bg border border-line hover:border-sage rounded-pill pl-2.5 pr-6 text-[11px] font-medium text-ink focus:outline-none focus:ring-1 focus:ring-emerald-500 appearance-none shadow-2xs cursor-pointer"
                title="Switch active field context"
              >
                {availableFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name} ({f.crop_type || f.cropType || 'Crop'})
                  </option>
                ))}
              </select>
              <span className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-[8px] text-muted">
                ▼
              </span>
            </div>

            {/* Attachment Control (plain icon button, no emoji) */}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isStreaming || stagedFiles.length >= 3}
              className="w-9 h-9 rounded-pill border border-line hover:border-sage bg-bg hover:bg-surface text-muted hover:text-ink flex items-center justify-center transition-colors disabled:opacity-40 flex-shrink-0 shadow-2xs"
              title="Attach field photo or soil test report (JPG, PNG, PDF up to 10MB)"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13"
                />
              </svg>
            </button>

            {/* Microphone Button for multilingual voice input */}
            <button
              type="button"
              onClick={() => {
                if (audioPlayerRef.current) {
                  audioPlayerRef.current.pause();
                  audioPlayerRef.current = null;
                }
                if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
                  window.speechSynthesis.cancel();
                }
                setPlayingMessageId(null);
                setIsVoiceInputOpen(true);
              }}
              disabled={isStreaming}
              className="w-9 h-9 rounded-pill border border-line hover:border-sage bg-bg hover:bg-surface text-muted hover:text-ink flex items-center justify-center transition-colors disabled:opacity-40 flex-shrink-0 shadow-2xs"
              aria-label="Open multilingual voice input"
              title="Record a question in Tamil, English, Hindi, Telugu, Malayalam, or another supported language"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M19 11a7 7 0 01-14 0m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z"
                />
              </svg>
            </button>

            {/* Send Button */}
            <button
              type="submit"
              disabled={isStreaming || (!inputMessage.trim() && stagedFiles.length === 0)}
              className="px-4 py-2.5 rounded-pill bg-ink text-on-dark font-medium text-xs tracking-wide hover:opacity-90 transition-all disabled:opacity-50 flex items-center gap-1.5 shadow-sm flex-shrink-0"
            >
              {isStreaming ? (
                <>
                  <span className="w-2.5 h-2.5 border-2 border-on-dark border-t-transparent rounded-full animate-spin" />
                  <span>{activeLang === 'hi' ? 'विश्लेषण...' : activeLang === 'kn' ? 'ಪ್ರತಿಕ್ರಿಯೆ...' : 'Thinking...'}</span>
                </>
              ) : (
                <>
                  <span>{activeLang === 'hi' ? 'पूछें' : activeLang === 'kn' ? 'ಕೇಳಿ' : 'Send'}</span>
                  <span>↗</span>
                </>
              )}
            </button>
          </form>
        </div>
      </div>
      {isVoiceInputOpen && (
        <MultilingualVoiceInput
          onClose={() => setIsVoiceInputOpen(false)}
          onUseTranscript={(transcription, languageCode, languageName) => {
            setInputMessage((previous) =>
              previous ? `${previous} ${transcription}` : transcription,
            );
            const language = languageCode.toLowerCase().split('-')[0];
            const chatLanguage: Language | null =
              language === 'hi' ? 'hi' : language === 'kn' ? 'kn' : language === 'en' ? 'en' : null;
            setDetectedVoiceLang(chatLanguage);
            setDetectedVoiceLangName(languageName);
            setIsVoiceInputOpen(false);
            setTimeout(() => inputRef.current?.focus(), 150);
          }}
        />
      )}
    </div>
  );
}
