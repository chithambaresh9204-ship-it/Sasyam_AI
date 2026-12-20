'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Language,
  DICTIONARY,
  translateCrop,
  translateStage,
  translateSoil,
  translateStatus,
  translateFieldName,
  translateAction,
  getLocalizedPredictionReasoning,
} from '@/lib/i18n';
import { motion, AnimatePresence } from 'framer-motion';
import { AnimatedNumber } from '@/components/ui/AnimatedNumber';
import { MLPredictionOutput } from '@/lib/ml/predictor';
import PredictionChatbot from '@/components/predictor/PredictionChatbot';
import IngestionFlowchart from '@/components/flowcharts/IngestionFlowchart';
import DecisionEngineFlowchart from '@/components/flowcharts/DecisionEngineFlowchart';
import IrrigationVolumeChart from '@/components/charts/IrrigationVolumeChart';
import IrrigationScheduleOptimizer from '@/components/irrigation/IrrigationScheduleOptimizer';
import ReportPreviewCard from '@/components/reports/ReportPreviewCard';
import WeatherRangeChart from '@/components/weather/WeatherRangeChart';
import AlertsManager from '@/components/alerts/AlertsManager';
import AlertConfigCard from '@/components/alerts/AlertConfigCard';
import OfflineBanner from '@/components/offline/OfflineBanner';
import PwaInstallPrompt from '@/components/pwa/PwaInstallPrompt';
import BulkImportModal from '@/components/fields/BulkImportModal';
import IrrigationMethodPanel, { type RecommendationUiState } from '@/components/fields/IrrigationMethodPanel';
import { getIrrigationMethodReference, type IrrigationMethodId } from '@/lib/agronomy/irrigation-methods';
import type { IrrigationMethodRecommendationResult } from '@/lib/agronomy/irrigation-method-recommender';
import TeamAccessManager from '@/components/team/TeamAccessManager';
import WebPushSettingsCard from '@/components/notifications/WebPushSettingsCard';
import ChannelPreferencesCard from '@/components/notifications/ChannelPreferencesCard';
import NotificationTemplateManager from '@/components/notifications/NotificationTemplateManager';
import AdminCustomSmsComposer from '@/components/notifications/AdminCustomSmsComposer';
import PushNotificationCenter from '@/components/notifications/PushNotificationCenter';
import TodaysScheduleView from '@/components/schedule/TodaysScheduleView';
import { OfflineActionQueue } from '@/lib/offline/action-queue';
import { buildIllustrativeIrrigationHistory } from '@/lib/presentation/illustrative-data';

const PROVENANCE_PILL_CLASS =
  'inline-flex items-center rounded-pill border border-line bg-bg px-2.5 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider text-muted';

export default function Dashboard() {
  const router = useRouter();
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [fields, setFields] = useState<any[]>([]);
  const [flowRateDrafts, setFlowRateDrafts] = useState<Record<string, string>>({});
  const [savingFlowRateFieldId, setSavingFlowRateFieldId] = useState<string | null>(null);
  const [editingFlowRateFieldId, setEditingFlowRateFieldId] = useState<string | null>(null);
  const flowRateInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFieldId, setSelectedFieldId] = useState<string>('');
  const [fieldData, setFieldData] = useState<any>(null);
  const [telemetry, setTelemetry] = useState<any[]>([]);
  const [events, setEvents] = useState<any[]>([]);
  const [queueStats, setQueueStats] = useState<any>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isInterpolating, setIsInterpolating] = useState<boolean>(false);
  const [eventFilter, setEventFilter] = useState<string>('ALL');
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);
  const [dbEngine, setDbEngine] = useState<string>('postgres');
  const [schedules, setSchedules] = useState<any[]>([]);
  const [executions, setExecutions] = useState<any[]>([]);
  const [cycleGroups, setCycleGroups] = useState<any[]>([]);
  const [outcomes, setOutcomes] = useState<any[]>([]);
  const [outcomeReviewLoading, setOutcomeReviewLoading] = useState<string | null>(null);

  // SWR Client-Side Cache for instant (near-0ms) field switching
  const fieldCacheRef = useRef<Record<string, any>>({});

  // PWA, Bulk Import & Shared Access State
  const [isBulkImportOpen, setIsBulkImportOpen] = useState<boolean>(false);
  const [ttsMode, setTtsMode] = useState<'ALWAYS' | 'VOICE_ONLY' | 'NEVER'>('VOICE_ONLY');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [mobileNavOpen, setMobileNavOpen] = useState<boolean>(false);

  // Load server-side TTS preferences without blocking initial dashboard boot
  useEffect(() => {
    let hasCachedTts = false;
    try {
      const savedTts = localStorage.getItem('sasyam_tts_mode') as 'ALWAYS' | 'VOICE_ONLY' | 'NEVER' | null;
      if (savedTts) {
        setTtsMode(savedTts);
        hasCachedTts = true;
      }
    } catch {}

    if (hasCachedTts) return;

    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/settings/notifications');
        const json = await res.json();
        if (json.success && json.data?.ttsMode) {
          setTtsMode(json.data.ttsMode);
          try { localStorage.setItem('sasyam_tts_mode', json.data.ttsMode); } catch {}
        }
      } catch (e) {
        console.warn('Could not load server settings:', e);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, []);

  const handleUpdateTtsMode = (mode: 'ALWAYS' | 'VOICE_ONLY' | 'NEVER') => {
    setTtsMode(mode);
    try {
      localStorage.setItem('sasyam_tts_mode', mode);
      fetch('/api/settings/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttsMode: mode }),
      }).catch(() => {});
    } catch {}
  };

  // Filtered Display Fields
  const displayFields = useMemo(() => {
    return fields.filter((f) => f.status !== 'DECOMMISSIONED');
  }, [fields]);

  const currentFieldForHistory = useMemo(() => {
    return displayFields.find((f) => f.id === selectedFieldId) || displayFields[0] || null;
  }, [displayFields, selectedFieldId]);

  const illustrativeHistory = useMemo(() => {
    if (!currentFieldForHistory) return null;
    return buildIllustrativeIrrigationHistory(currentFieldForHistory, 'season');
  }, [currentFieldForHistory]);

  const displaySchedules = schedules.length > 0 ? schedules : (illustrativeHistory?.schedules || []);
  const displayExecutions = executions.length > 0 ? executions : (illustrativeHistory?.executions || []);
  const displayOutcomes = outcomes.length > 0 ? outcomes : (illustrativeHistory?.outcomes || []);
  const usingSimulatedSchedules = schedules.length === 0 && displaySchedules.length > 0;
  const usingSimulatedExecutions = executions.length === 0 && displayExecutions.length > 0;
  const usingSimulatedOutcomes = outcomes.length === 0 && displayOutcomes.length > 0;

  const historySummary = useMemo(() => {
    if (schedules.length === 0 && executions.length === 0 && illustrativeHistory) {
      return illustrativeHistory.summary;
    }
    const completedCount = displaySchedules.filter((s: any) => s.status === 'COMPLETED').length;
    const partialCount = displaySchedules.filter((s: any) => s.status === 'PARTIAL' || s.status === 'PARTIALLY_COMPLETED').length;
    const skippedCount = displaySchedules.filter((s: any) => s.status === 'SKIPPED').length;
    const cancelledCount = displaySchedules.filter((s: any) => s.status === 'CANCELLED').length;
    const rainSkipCount = displaySchedules.filter((s: any) => s.status === 'SKIPPED_RAIN').length;
    const estimatedWaterDispatchedLiters = displayExecutions.reduce(
      (sum: number, ex: any) => sum + (Number(ex.actualVolumeLiters) || 0),
      0
    );
    const precipitationCreditSavedLiters = displaySchedules
      .filter((s: any) => s.status === 'SKIPPED_RAIN')
      .reduce((sum: number, s: any) => sum + (Number(s.water_volume_liters) || 0), 0);
    return {
      estimatedWaterDispatchedLiters,
      precipitationCreditSavedLiters,
      recordedEventsCount: displaySchedules.length,
      completedCount,
      partialCount,
      skippedCount,
      cancelledCount,
      rainSkipCount,
    };
  }, [schedules.length, executions.length, illustrativeHistory, displaySchedules, displayExecutions]);

  // Clone a Field's Configuration (Duplication Rule: Sensor ID & Lat/Lon cleared)
  const handleDuplicateField = (f: any) => {
    setRegForm({
      name: `${f.name} (Copy)`,
      cropType: f.crop_type || 'Sugarcane',
      cropStage: 'Initial',
      soilType: f.soil_type || 'Black Soil',
      areaAcres: String(f.area_acres || '10.0'),
      latitude: '', // Left blank as per safety constraint
      longitude: '', // Left blank as per safety constraint
      sensorId: '', // Left blank as per safety constraint
    });
    setRegRecState('idle');
    setRegRecommendation(null);
    setRegMethodError(null);
    setRegSelectedMethod('');
    setRegMethodConfirmed(false);
    setIsRegisterOpen(true);
    showToast(`Cloned configuration for "${f.name}". Assign a new sensor node ID and coordinates before saving.`, 'info');
  };

  // ML Irrigation Prediction State (unified with selectedFieldId — single source of truth)
  const [isMlSidebarOpen, setIsMlSidebarOpen] = useState<boolean>(false);
  const [isChatSidebarOpen, setIsChatSidebarOpen] = useState<boolean>(false);
  const [mlPredictionResult, setMlPredictionResult] = useState<MLPredictionOutput | null>(null);
  const [mlError, setMlError] = useState<string | null>(null);
  const [mlLoading, setMlLoading] = useState<boolean>(false);
  const [scheduleWaterAvailableLiters, setScheduleWaterAvailableLiters] = useState('');
  const [scheduleRefreshToken, setScheduleRefreshToken] = useState(0);
  const [onDemandScheduleLoading, setOnDemandScheduleLoading] = useState(false);
  const [onDemandScheduleMessage, setOnDemandScheduleMessage] = useState('');

  const handleSelectField = useCallback((nextFieldId: string) => {
    setSelectedFieldId(nextFieldId);
    setMlPredictionResult((prev) => (prev && String(prev.field?.id) === String(nextFieldId) ? prev : null));
    setMlError(null);
    setOnDemandScheduleMessage('');
  }, []);

  // Active Sidebar Nav Page (Section 8)
  const [activeNav, setActiveNav] = useState<string>('dashboard');

  // Multilingual State (Section 7)
  const [currentLang, setCurrentLang] = useState<Language>('en');

  // Load language preference from localStorage
  useEffect(() => {
    try {
      const savedLang = localStorage.getItem('sasyam_lang') as Language;
      if (savedLang && (savedLang === 'en' || savedLang === 'hi' || savedLang === 'kn')) {
        setCurrentLang(savedLang);
      }
    } catch {
      // ignore
    }
  }, []);

  const changeLanguage = (lang: Language) => {
    setCurrentLang(lang);
    try {
      localStorage.setItem('sasyam_lang', lang);
      document.cookie = `sasyam_lang=${lang}; path=/; max-age=31536000`;
    } catch {
      // ignore
    }
  };

  const t = DICTIONARY[currentLang] || DICTIONARY.en;

  // Field Registration Modal State
  const [isRegisterOpen, setIsRegisterOpen] = useState(false);
  const [regForm, setRegForm] = useState({
    name: '',
    cropType: 'Sugarcane',
    cropStage: 'Mid-season',
    soilType: 'Black Soil',
    areaAcres: '10.0',
    latitude: '16.8524',
    longitude: '74.5815',
    sensorId: '',
  });
  const [regRecState, setRegRecState] = useState<RecommendationUiState>('idle');
  const [regRecommendation, setRegRecommendation] = useState<IrrigationMethodRecommendationResult | null>(null);
  const [regMethodError, setRegMethodError] = useState<string | null>(null);
  const [regSelectedMethod, setRegSelectedMethod] = useState<IrrigationMethodId | ''>('');
  const [regMethodConfirmed, setRegMethodConfirmed] = useState(false);

  const resetRegMethodState = useCallback(() => {
    setRegRecState('idle');
    setRegRecommendation(null);
    setRegMethodError(null);
    setRegSelectedMethod('');
    setRegMethodConfirmed(false);
  }, []);

  const handleFetchRegRecommendation = async () => {
    setRegRecState('loading');
    setRegMethodError(null);
    try {
      const res = await fetch('/api/fields/recommend-method', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cropType: regForm.cropType,
          cropStage: regForm.cropStage,
          soilType: regForm.soilType,
          areaAcres: parseFloat(regForm.areaAcres),
          latitude: regForm.latitude ? parseFloat(regForm.latitude) : undefined,
          longitude: regForm.longitude ? parseFloat(regForm.longitude) : undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success || !json.data) {
        setRegRecState('error');
        setRegMethodError(json.error || 'Failed to compute irrigation recommendation.');
        return;
      }
      const rec = json.data as IrrigationMethodRecommendationResult;
      setRegRecommendation(rec);
      setRegSelectedMethod(rec.recommendedMethodId);
      setRegMethodConfirmed(false);
      setRegRecState('ready');
    } catch (err: any) {
      setRegRecState('error');
      setRegMethodError(err.message || 'Network error while recommending irrigation method.');
    }
  };

  // Existing Field Edit & Irrigation Method Modal State
  const [editingField, setEditingField] = useState<any | null>(null);
  const [editForm, setEditForm] = useState({
    name: '',
    cropType: 'Sugarcane',
    cropStage: 'Mid-season',
    soilType: 'Black Soil',
    areaAcres: '10.0',
  });
  const [editRecState, setEditRecState] = useState<RecommendationUiState>('idle');
  const [editRecommendation, setEditRecommendation] = useState<IrrigationMethodRecommendationResult | null>(null);
  const [editRecContext, setEditRecContext] = useState<{
    cropType: string;
    cropStage: string;
    soilType: string;
    areaAcres: string;
  } | null>(null);
  const [editMethodError, setEditMethodError] = useState<string | null>(null);
  const [editSelectedMethod, setEditSelectedMethod] = useState<IrrigationMethodId | ''>('');
  const [editMethodConfirmed, setEditMethodConfirmed] = useState(false);
  const [editOutdatedNotice, setEditOutdatedNotice] = useState(false);
  const [editSaving, setEditSaving] = useState(false);

  const openEditFieldModal = (f: any) => {
    setEditingField(f);
    setEditForm({
      name: f.name || '',
      cropType: f.crop_type || 'Sugarcane',
      cropStage: f.crop_stage || 'Mid-season',
      soilType: f.soil_type || 'Black Soil',
      areaAcres: String(f.area_acres ?? '10.0'),
    });
    setEditRecState('idle');
    setEditRecommendation(null);
    setEditRecContext(null);
    setEditMethodError(null);
    setEditSelectedMethod((f.irrigation_method || f.irrigation_method_recommendation || '') as IrrigationMethodId | '');
    setEditMethodConfirmed(Boolean(f.irrigation_method_confirmed && f.irrigation_method));
    setEditOutdatedNotice(false);
  };

  const handleFetchEditRecommendation = async () => {
    if (!editingField) return;
    setEditRecState('loading');
    setEditMethodError(null);
    try {
      const res = await fetch('/api/fields/recommend-method', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          cropType: editForm.cropType,
          cropStage: editForm.cropStage,
          soilType: editForm.soilType,
          areaAcres: parseFloat(editForm.areaAcres),
          latitude: editingField.latitude ?? undefined,
          longitude: editingField.longitude ?? undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success || !json.data) {
        setEditRecState('error');
        setEditMethodError(json.error || 'Failed to compute irrigation recommendation.');
        return;
      }
      const rec = json.data as IrrigationMethodRecommendationResult;
      setEditRecommendation(rec);
      setEditRecContext({
        cropType: editForm.cropType,
        cropStage: editForm.cropStage,
        soilType: editForm.soilType,
        areaAcres: editForm.areaAcres,
      });
      setEditSelectedMethod(rec.recommendedMethodId);
      setEditMethodConfirmed(false);
      setEditOutdatedNotice(false);
      setEditRecState('ready');
    } catch (err: any) {
      setEditRecState('error');
      setEditMethodError(err.message || 'Network error while recommending irrigation method.');
    }
  };

  // Soft-Decommission Confirmation State
  const [decommissionModalField, setDecommissionModalField] = useState<any | null>(null);

  const handleConfirmDecommission = async () => {
    if (!decommissionModalField) return;
    const fieldId = decommissionModalField.id;
    const fieldName = decommissionModalField.name;
    try {
      const res = await fetch(`/api/fields/${fieldId}`, { method: 'DELETE' });
      const json = await res.json();
      if (json.success) {
        showToast(`Field "${fieldName}" successfully decommissioned. Sensor unlinked & historical logs preserved.`, 'success');
        setFields((prev) => {
          const next = prev.filter((f) => f.id !== fieldId);
          if (selectedFieldId === fieldId && next.length > 0) {
            handleSelectField(String(next[0].id));
          }
          return next;
        });
      } else {
        showToast(json.error || 'Failed to decommission field', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Decommission request failed', 'error');
    } finally {
      setDecommissionModalField(null);
    }
  };

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'info') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 4500);
  };

  // 1. Check Authenticated Session - Gatekeeper to ensure Auth First
  const checkAuth = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/me');
      const data = await res.json();
      if (data.success && data.farmer) {
        setCurrentUser(data.farmer);
      } else {
        router.push('/login');
      }
    } catch {
      router.push('/login');
    }
  }, [router]);

  // 2. Fetch Fields List (Soft-Decommission Aware)
  const fetchFields = useCallback(async () => {
    try {
      const res = await fetch('/api/fields');
      const data = await res.json();
      if (data.metadata?.dbEngine) {
        setDbEngine(data.metadata.dbEngine);
      }
      if (data.success && data.data?.length > 0) {
        const activeOnly = data.data.filter((f: any) => f.status !== 'DECOMMISSIONED');
        setFields(activeOnly);
        setSelectedFieldId((prev) => {
          if (!prev || !activeOnly.some((f: any) => String(f.id) === String(prev))) {
            return activeOnly.length > 0 ? String(activeOnly[0].id) : prev;
          }
          return prev;
        });
      }
    } catch (e) {
      console.error('Failed to fetch fields:', e);
    }
  }, []);

  const requestMlPrediction = useCallback(async (fieldId: string): Promise<MLPredictionOutput> => {
    const response = await fetch('/api/ml/predict', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fieldId, lang: currentLang }),
    });
    if (!response.headers.get('content-type')?.includes('application/json')) {
      throw new Error(`The irrigation advisor returned an unexpected response (${response.status}).`);
    }
    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error || 'ML prediction failed.');
    }
    return result as MLPredictionOutput;
  }, [currentLang]);

  const recalculatePendingOnDemandSchedules = async (fieldId: string) => {
    const response = await fetch(
      `/api/irrigation/schedules?fieldId=${encodeURIComponent(fieldId)}&status=RECOMMENDED`,
      { cache: 'no-store' }
    );
    const result = await response.json();
    if (!response.ok || !result.success || !Array.isArray(result.data)) {
      throw new Error(result.error || 'Unable to retrieve pending irrigation recommendations.');
    }

    const recalculated = new Set<string>();
    for (const schedule of result.data) {
      if (
        schedule.source !== 'AI_ON_DEMAND' ||
        !schedule.configuration_required ||
        !schedule.prediction_id
      ) {
        continue;
      }
      const startDate = String(schedule.optimizer_slot_id || '').match(/SLOT-(\d{4}-\d{2}-\d{2})/)?.[1];
      const budget =
        Number.isFinite(Number(schedule.water_available_liters)) && Number(schedule.water_available_liters) > 0
          ? Number(schedule.water_available_liters)
          : undefined;
      const key = `${schedule.prediction_id}:${budget ?? 'unbudgeted'}:${startDate || ''}`;
      if (recalculated.has(key)) continue;
      recalculated.add(key);

      const optimizeResponse = await fetch('/api/irrigation/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldId,
          predictionId: schedule.prediction_id,
          horizonHours: 48,
          ...(budget !== undefined ? { waterAvailableLiters: budget } : {}),
          onDemand: true,
          ...(startDate ? { startDate } : {}),
        }),
      });
      const optimization = await optimizeResponse.json();
      if (!optimizeResponse.ok || !optimization.success) {
        throw new Error(optimization.error || 'Unable to update a pending recommendation after flow configuration.');
      }
    }

    if (recalculated.size > 0) setScheduleRefreshToken((value) => value + 1);
    return recalculated.size;
  };

  const saveMeasuredFlowRate = async (
    event: React.FormEvent<HTMLFormElement>,
    fieldId: string
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const rawFlowRate = flowRateDrafts[fieldId]?.trim();
    const flowRate = Number(rawFlowRate);
    if (
      !rawFlowRate ||
      !Number.isFinite(flowRate) ||
      flowRate <= 0 ||
      flowRate > 50000 ||
      Math.abs(flowRate - Math.round(flowRate * 100) / 100) > 1e-8
    ) {
      showToast('Enter a valid measured pump flow rate from 0.01 to 50,000 L/min (up to 2 decimal places).', 'error');
      return;
    }

    if (
      mlPredictionResult &&
      String(mlPredictionResult.field.id) === String(fieldId) &&
      mlPredictionResult.recommendedVolumeLiters >= 1000 &&
      Math.abs(flowRate - mlPredictionResult.recommendedVolumeLiters) < 1
    ) {
      showToast(
        `${flowRate.toLocaleString()} is the predicted irrigation water volume (${mlPredictionResult.recommendedVolumeLiters.toLocaleString()} L). Enter your pump discharge flow rate in L/min instead.`,
        'error'
      );
      return;
    }

    setSavingFlowRateFieldId(fieldId);
    try {
      const response = await fetch(`/api/fields/${encodeURIComponent(fieldId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ flowRateLitersPerMinute: flowRate }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Unable to save the measured flow rate.');
      }

      const savedFlowRate = Number(result.data?.flow_rate_liters_per_min ?? flowRate);
      setFields((previous) => previous.map((field) => (
        String(field.id) === String(fieldId)
          ? { ...field, flow_rate_liters_per_min: savedFlowRate, flow_rate_origin: 'MEASURED' }
          : field
      )));
      setFieldData((previous: any) => {
        if (!previous) return previous;
        if (String(previous.field?.id) === String(fieldId)) {
          return {
            ...previous,
            field: {
              ...previous.field,
              flow_rate_liters_per_min: savedFlowRate,
              flow_rate_origin: 'MEASURED',
            },
          };
        }
        if (String(previous.id) === String(fieldId)) {
          return {
            ...previous,
            flow_rate_liters_per_min: savedFlowRate,
            flow_rate_origin: 'MEASURED',
          };
        }
        return previous;
      });
      setFlowRateDrafts((previous) => ({ ...previous, [fieldId]: String(savedFlowRate) }));
      setEditingFlowRateFieldId(null);
      let followupWarning: string | null = null;
      try {
        await recalculatePendingOnDemandSchedules(fieldId);
      } catch (error) {
        followupWarning = `Pending recommendations could not be recalculated: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`;
      }
      await fetchSchedules();
      if (String(mlPredictionResult?.field.id) === String(fieldId)) {
        try {
          setMlPredictionResult(await requestMlPrediction(fieldId));
        } catch (error) {
          followupWarning = `The advisory could not be refreshed: ${
            error instanceof Error ? error.message : 'Unknown error'
          }`;
        }
      }
      showToast(
        followupWarning
          ? `Measured flow saved. ${followupWarning}`
          : 'Measured pump flow rate saved and runtime recalculated.',
        followupWarning ? 'error' : 'success'
      );
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'Unable to save the measured flow rate.', 'error');
    } finally {
      setSavingFlowRateFieldId(null);
    }
  };

  // 3. Fetch Selected Field Detail
  const fetchFieldDetail = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/fields/${id}`);
      const data = await res.json();
      if (data.success) {
        setFieldData(data.data);
      }
    } catch (e) {
      console.error('Failed to fetch field detail:', e);
    }
  }, []);

  // 4. Fetch Time-Series Telemetry
  const fetchTelemetry = useCallback(async (id: string, interp: boolean) => {
    try {
      const res = await fetch(`/api/telemetry/${id}?hours=168&interpolate=${interp}`);
      const data = await res.json();
      if (data.success) {
        setTelemetry(data.data || []);
      }
    } catch (e) {
      console.error('Failed to fetch telemetry:', e);
    }
  }, []);

  // 5. Fetch Live Events Stream
  const fetchEvents = useCallback(async () => {
    try {
      const res = await fetch('/api/ingest/events?limit=40');
      const data = await res.json();
      if (data.success) {
        setEvents(data.data || []);
        if (data.queueStats) setQueueStats(data.queueStats);
      }
    } catch (e) {
      console.error('Failed to fetch events:', e);
    }
  }, []);

  // 6. Fetch Scheduled & Historical Irrigation Cycles
  const fetchSchedules = useCallback(async () => {
    try {
      const url = selectedFieldId ? `/api/irrigation/schedules?fieldId=${selectedFieldId}` : '/api/irrigation/schedules';
      const res = await fetch(url);
      const data = await res.json();
      if (data.success && Array.isArray(data.data)) {
        setSchedules(data.data);
      }
    } catch (e) {
      console.warn('Failed to fetch schedules:', e);
    }
  }, [selectedFieldId]);

  const fetchExecutionsAndOutcomes = useCallback(async () => {
    try {
      const qs = selectedFieldId ? `?fieldId=${encodeURIComponent(selectedFieldId)}` : '';
      const [execRes, outRes] = await Promise.all([
        fetch(`/api/irrigation/executions${qs}`, { cache: 'no-store' }),
        fetch(`/api/irrigation/outcomes${qs}`, { cache: 'no-store' }),
      ]);
      const [execJson, outJson] = await Promise.all([execRes.json(), outRes.json()]);
      if (execRes.ok && execJson.success && Array.isArray(execJson.data)) {
        setExecutions(execJson.data);
        setCycleGroups(Array.isArray(execJson.cycleGroups) ? execJson.cycleGroups : []);
      }
      if (outRes.ok && outJson.success && Array.isArray(outJson.data)) {
        setOutcomes(outJson.data);
      }
    } catch (e) {
      console.warn('Failed to fetch executions/outcomes:', e);
    }
  }, [selectedFieldId]);

  const handleReviewOutcome = useCallback(
    async (outcomeId: string, reviewStatus: 'APPROVED' | 'REJECTED') => {
      setOutcomeReviewLoading(outcomeId);
      try {
        const res = await fetch(`/api/irrigation/outcomes/${encodeURIComponent(outcomeId)}/review`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reviewStatus }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          showToast(json.error || 'Failed to review outcome.', 'error');
          return;
        }
        showToast(
          `Outcome ${reviewStatus.toLowerCase()} (${json.eligibilityStatus}; ML training: ${json.mlTrainingEligible ? 'Eligible' : 'Excluded'}).`,
          'success'
        );
        await fetchExecutionsAndOutcomes();
      } catch (err: any) {
        showToast(err?.message || 'Network error while reviewing outcome.', 'error');
      } finally {
        setOutcomeReviewLoading(null);
      }
    },
    [fetchExecutionsAndOutcomes, showToast]
  );

  useEffect(() => {
    checkAuth();
    fetchFields();
  }, [checkAuth, fetchFields]);

  useEffect(() => {
    if (activeNav === 'history') {
      fetchExecutionsAndOutcomes();
    }
  }, [activeNav, fetchExecutionsAndOutcomes]);

  // Batched Field Data Fetcher with Stale-While-Revalidate (SWR) Caching
  const fetchFieldBundle = useCallback(async (id: string, isInterp: boolean, useCache: boolean = true) => {
    // 1. Instant Cache Hydration: near-0ms perceived latency!
    if (useCache && fieldCacheRef.current[id]) {
      const cached = fieldCacheRef.current[id];
      if (cached.field) {
        setFieldData({
          ...(cached.field || {}),
          field: cached.field,
          sensor: cached.sensor || null,
          telemetryHealth: cached.telemetryHealth || null,
          currentReading: cached.currentReading || null,
          weather: cached.weather,
          weatherDiagnostic: cached.weatherDiagnostic || null,
          rainSkip: cached.rainSkip,
        });
      }
      if (cached.telemetry) setTelemetry(cached.telemetry);
      if (cached.schedules) setSchedules(cached.schedules);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      // 2. Fetch batched bundle in a single network roundtrip
      const res = await fetch(`/api/fields/${id}/dashboard-bundle`);
      const json = await res.json();
      if (json.success && json.data) {
        const d = json.data;
        fieldCacheRef.current[id] = d;

        setFieldData({
          ...(d.field || {}),
          field: d.field,
          sensor: d.sensor || null,
          telemetryHealth: d.telemetryHealth || null,
          currentReading: d.currentReading || null,
          weather: d.weather,
          weatherDiagnostic: d.weatherDiagnostic || null,
          rainSkip: d.rainSkip,
          dailyTrend: d.dailyTrend || [],
        });
        setTelemetry(d.telemetry || []);
        setSchedules(d.schedules || []);
      } else {
        // Fallback
        await Promise.all([
          fetchFieldDetail(id),
          fetchTelemetry(id, isInterp),
          fetchSchedules(),
        ]);
      }
    } catch (err) {
      console.warn('Batched bundle notice, falling back:', err);
      await Promise.all([
        fetchFieldDetail(id),
        fetchTelemetry(id, isInterp),
        fetchSchedules(),
      ]);
    } finally {
      setLoading(false);
    }
  }, [fetchFieldDetail, fetchTelemetry, fetchSchedules]);

  useEffect(() => {
    if (selectedFieldId) {
      fetchFieldBundle(selectedFieldId, isInterpolating, true);
      fetchEvents();
    }
  }, [selectedFieldId, isInterpolating, fetchFieldBundle, fetchEvents]);

  // Periodic polling for events & telemetry (background refresh without blanking)
  useEffect(() => {
    const interval = setInterval(() => {
      fetchEvents();
      if (selectedFieldId) {
        fetchFieldBundle(selectedFieldId, isInterpolating, false);
      }
    }, 14000);
    return () => clearInterval(interval);
  }, [selectedFieldId, isInterpolating, fetchEvents, fetchFieldBundle]);

  // Simulator Handler
  const handleSimulate = async (mode: string) => {
    try {
      setActionLoading(mode);
      const res = await fetch('/api/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, fieldId: selectedFieldId }),
      });
      const data = await res.json();

      if (data.success) {
        showToast(
          `Action queued: ${data.note || 'Packet dispatched to ingestion pipeline'}`,
          mode === 'bounds_error' ? 'error' : 'success'
        );
      } else {
        showToast(`Simulation failed: ${data.error}`, 'error');
      }

      setTimeout(() => {
        fetchEvents();
        fetchFieldDetail(selectedFieldId);
        fetchTelemetry(selectedFieldId, isInterpolating);
      }, 400);
    } catch (e: any) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  // Field Registration Handler
  const handleRegisterField = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      setActionLoading('register');
      const confirmedMethod = regMethodConfirmed && regSelectedMethod ? regSelectedMethod : null;
      const confirmedSource =
        confirmedMethod && regRecommendation
          ? confirmedMethod === regRecommendation.recommendedMethodId
            ? 'AI_RECOMMENDED'
            : 'FARMER_SELECTED'
          : confirmedMethod
            ? 'FARMER_SELECTED'
            : null;

      const res = await fetch('/api/fields', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...regForm,
          areaAcres: parseFloat(regForm.areaAcres),
          latitude: parseFloat(regForm.latitude),
          longitude: parseFloat(regForm.longitude),
          irrigationMethodRecommendation: regRecommendation?.recommendedMethodId ?? null,
          irrigationMethod: confirmedMethod,
          irrigationMethodConfirmed: Boolean(confirmedMethod),
          irrigationMethodSource: confirmedSource,
        }),
      });
      const data = await res.json();

      if (data.success) {
        showToast('Field & Sensor registered successfully', 'success');
        setIsRegisterOpen(false);
        resetRegMethodState();
        await fetchFields();
        if (data.data?.id) handleSelectField(String(data.data.id));
      } else {
        showToast(`Registration failed: ${data.error}`, 'error');
      }
    } catch (e: any) {
      showToast(`Error: ${e.message}`, 'error');
    } finally {
      setActionLoading(null);
    }
  };

  // Existing Field Edit & Irrigation Method Persistence Handler
  const handleSaveFieldEdit = async (mode: 'details_only' | 'recommendation_only' | 'confirm_method') => {
    if (!editingField) return;
    setEditSaving(true);
    try {
      const payload: Record<string, any> = {
        name: editForm.name,
        cropType: editForm.cropType,
        cropStage: editForm.cropStage,
        soilType: editForm.soilType,
        areaAcres: parseFloat(editForm.areaAcres),
      };

      if (mode === 'recommendation_only' && editRecommendation) {
        payload.irrigationMethodRecommendation = editRecommendation.recommendedMethodId;
        payload.expectedMethodUpdatedAt = editingField.irrigation_method_updated_at ?? null;
        if (editRecContext) payload.recommendationContext = editRecContext;
      }

      if (mode === 'confirm_method') {
        if (!editSelectedMethod || !editMethodConfirmed) {
          showToast('Please select and confirm an irrigation method before saving.', 'error');
          return;
        }
        const recommendedId =
          editRecommendation?.recommendedMethodId ?? editingField.irrigation_method_recommendation ?? null;
        if (editRecommendation) {
          payload.irrigationMethodRecommendation = editRecommendation.recommendedMethodId;
        }
        payload.irrigationMethod = editSelectedMethod;
        payload.irrigationMethodConfirmed = true;
        payload.irrigationMethodSource =
          recommendedId && editSelectedMethod === recommendedId ? 'AI_RECOMMENDED' : 'FARMER_SELECTED';
        payload.expectedMethodUpdatedAt = editingField.irrigation_method_updated_at ?? null;
        if (editRecContext) payload.recommendationContext = editRecContext;
      }

      const res = await fetch(`/api/fields/${editingField.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        showToast(json.error || 'Failed to update field', 'error');
        return;
      }

      await fetchFields();
      if (selectedFieldId === editingField.id) {
        await fetchFieldDetail(editingField.id);
      }

      if (mode === 'details_only' && json.recommendationOutdated) {
        setEditingField(json.data);
        setEditOutdatedNotice(true);
        setEditRecommendation(null);
        setEditRecContext(null);
        setEditRecState('idle');
        setEditMethodConfirmed(Boolean(json.data?.irrigation_method_confirmed && json.data?.irrigation_method));
        showToast('Field details updated. Confirmed irrigation method preserved; refresh recommendation to re-evaluate.', 'info');
      } else if (mode === 'recommendation_only') {
        setEditingField(json.data);
        setEditOutdatedNotice(false);
        showToast('Recommendation saved. Farmer confirmation still required to change the confirmed method.', 'info');
      } else {
        setEditingField(null);
        showToast(
          mode === 'confirm_method'
            ? 'Field details & confirmed irrigation method saved.'
            : 'Field updated successfully.',
          'success'
        );
      }
    } catch (err: any) {
      showToast(err.message || 'Failed to update field', 'error');
    } finally {
      setEditSaving(false);
    }
  };

  // Interactive Live Irrigation Pump Toggle Switch
  const [pumpActionLoading, setPumpActionLoading] = useState(false);
  const handleTogglePump = async () => {
    // 1. Viewer Role Guard (Cannot actuate physical valves)
    if (isViewer) {
      showToast('Read-only: Viewers cannot trigger irrigation pumps.', 'error');
      return;
    }

    // 2. Offline Action Queueing Guard
    if (typeof window !== 'undefined' && !navigator.onLine) {
      const nextState = currentReading?.pump_state === 'ON' ? 'OFF' : 'ON';
      OfflineActionQueue.enqueue({
        actionType: 'IRRIGATE_VALVE',
        fieldId: selectedFieldId,
        fieldName: currentField?.name || 'Field',
        endpoint: '/api/irrigation/valve',
        method: 'POST',
        payload: {
          fieldId: selectedFieldId,
          action: nextState === 'ON' ? 'OPEN' : 'CLOSE',
          durationMinutes: 60,
          source: 'MANUAL_OVERRIDE',
        },
        queuedMoisturePct: currentReading?.soil_moisture_pct,
      });
      showToast('Offline — Irrigation action queued locally. Will re-validate & dispatch when online.', 'info');
      return;
    }

    // Record session action count for natural PWA install prompt
    try {
      const count = Number(localStorage.getItem('sasyam_session_actions') || '0') + 1;
      localStorage.setItem('sasyam_session_actions', String(count));
    } catch {}

    setPumpActionLoading(true);
    const nextState = currentReading?.pump_state === 'ON' ? 'OFF' : 'ON';
    try {
      showToast(
        nextState === 'ON'
          ? (currentLang === 'hi' ? 'सिंचाई पंप चालू किया गया' : currentLang === 'kn' ? 'ನೀರಾವರಿ ಪಂಪ್ ಚಾಲು ಮಾಡಲಾಗಿದೆ' : 'Irrigation Pump Override: ACTIVE')
          : (currentLang === 'hi' ? 'सिंचाई पंप बंद किया गया' : currentLang === 'kn' ? 'ನೀರಾವರಿ ಪಂಪ್ ಆಫ್ ಮಾಡಲಾಗಿದೆ' : 'Irrigation Pump Override: IDLE (Valve Closed)'),
        'info'
      );
      await fetch('/api/ingest/telemetry', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sensorId: currentField?.sensor_id || 'SNS-F1-001',
          fieldId: selectedFieldId,
          timestamp: new Date().toISOString(),
          soilMoisturePct: currentReading ? currentReading.soil_moisture_pct + (nextState === 'ON' ? 2.2 : -0.4) : 28.4,
          soilTempC: currentReading?.soil_temp_c || 24.5,
          batteryPct: currentReading?.battery_pct || 92.0,
          pumpState: nextState,
        }),
      });
      await Promise.all([
        fetchFieldDetail(selectedFieldId),
        fetchTelemetry(selectedFieldId, isInterpolating),
        fetchEvents(),
      ]);
    } catch (e: any) {
      showToast(e.message, 'error');
    } finally {
      setPumpActionLoading(false);
    }
  };

  // Weather Sync Handler
  const [syncingWeather, setSyncingWeather] = useState(false);
  const handleSyncWeather = async () => {
    setSyncingWeather(true);
    try {
      const res = await fetch(`/api/weather/sync/${selectedFieldId}`, { method: 'POST' });
      const data = await res.json();
      if (data.success && data.verified !== false) {
        showToast(
          currentLang === 'hi'
            ? `मौसम डेटा सफलतापूर्वक सिंक किया गया (${data.source || 'Provider'})`
            : currentLang === 'kn'
            ? `ಹವಾಮಾನ ಡೇಟಾ ಯಶಸ್ವಿಯಾಗಿ ಸಿಂಕ್ ಆಗಿದೆ (${data.source || 'Provider'})`
            : `Weather synced successfully from ${data.source || 'verified provider'}`,
          'success'
        );
        fetchFieldBundle(selectedFieldId, isInterpolating, false);
      } else {
        showToast(data.error || 'Weather sync failed: external providers could not be reached.', 'error');
        fetchFieldBundle(selectedFieldId, isInterpolating, false);
      }
    } catch (e: any) {
      showToast(e.message, 'error');
    } finally {
      setSyncingWeather(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
      document.cookie = 'sasyam_active=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      document.cookie = 'sasyam_session=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
      showToast(t.auth_logout_toast || 'Logged out of session', 'info');
      setCurrentUser(null);
      router.push('/login');
    } catch (e: any) {
      showToast(e.message, 'error');
      router.push('/login');
    }
  };

  // ML Irrigation Prediction Handlers
  const handleRunMlPrediction = useCallback(async (customFieldId?: string) => {
    const fId = customFieldId || selectedFieldId || (fields[0]?.id ? String(fields[0].id) : '');
    if (!fId) {
      showToast('Select a field before requesting an irrigation advisory.', 'error');
      return;
    }

    setMlLoading(true);
    setMlError(null);
    try {
      setMlPredictionResult(await requestMlPrediction(fId));
      setOnDemandScheduleMessage('');
    } catch (e: any) {
      const message = e?.message || 'Connection error';
      setMlPredictionResult(null);
      setMlError(message);
      showToast(message, 'error');
    } finally {
      setMlLoading(false);
    }
  }, [selectedFieldId, fields, currentLang, requestMlPrediction]);

  const handleScheduleIrrigationFromPrediction = async () => {
    const prediction = mlPredictionResult;
    const predictionId = prediction?.advisoryMetadata?.predictionId;
    const fieldId = prediction?.field?.id ? String(prediction.field.id) : '';
    if (!prediction || !predictionId || !fieldId) {
      setOnDemandScheduleMessage('Run an irrigation advisory first so this schedule can reference its saved prediction.');
      return;
    }
    if (!['IRRIGATE_FULL', 'REDUCE_DOSE'].includes(prediction.action) || prediction.recommendedVolumeLiters <= 0) {
      setOnDemandScheduleMessage('The saved prediction does not currently recommend irrigation; no schedule was created.');
      return;
    }

    setOnDemandScheduleLoading(true);
    setOnDemandScheduleMessage('');
    try {
      const response = await fetch('/api/irrigation/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fieldId,
          predictionId,
          horizonHours: 48,
          onDemand: true,
          predictionContext: {
            waterDepthMm: prediction.recommendedWaterMm,
            waterVolumeLiters: prediction.recommendedVolumeLiters,
            action: prediction.action,
            reason: prediction.reasoning?.summary || prediction.actionLabel,
            predictionTimestamp: prediction.advisoryMetadata?.sensorTimestamp || null,
          },
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Unable to schedule this irrigation recommendation.');
      }

      setScheduleRefreshToken((value) => value + 1);
      await fetchSchedules();
      const configurationRequired = Boolean(
        result.optimized_plan?.configuration_required_fields?.some(
          (field: { field_id: string }) => field.field_id === fieldId
        )
      );
      const blockedReason = result.blocked_fields?.find(
        (field: { field_id: string; reason: string }) => field.field_id === fieldId
      )?.reason;
      if (blockedReason) {
        setOnDemandScheduleMessage(`No schedule was saved: ${blockedReason}`);
      } else if (configurationRequired) {
        setOnDemandScheduleMessage(
          'Pending schedule created with water depth and volume. Configure the actual measured pump flow rate to calculate operating duration and finalize the irrigation time slot.'
        );
      } else if ((result.insertedCount || 0) + (result.updatedCount || 0) > 0) {
        const actionVerb = (result.updatedCount || 0) > 0 && (result.insertedCount || 0) === 0 ? 'updated' : 'saved';
        setOnDemandScheduleMessage(
          prediction.advisoryMetadata?.sensorSource === 'LIVE_INGEST'
            ? `Pending schedule ${actionVerb} in Irrigation Schedule for farmer review and approval. No pump was actuated.`
            : prediction.advisoryMetadata?.sensorSource === 'SIMULATED'
            ? `Pending simulated schedule ${actionVerb} in Irrigation Schedule for farmer review and approval. Software simulation only — no physical pump was actuated.`
            : `Pending advisory schedule ${actionVerb} in Irrigation Schedule (demo/unverified sensor source). No pump was actuated.`
        );
      } else {
        setOnDemandScheduleMessage('No actionable irrigation slot was returned for this prediction and forecast.');
      }
    } catch (error) {
      setOnDemandScheduleMessage(
        error instanceof Error ? error.message : 'Unable to schedule this irrigation recommendation.'
      );
    } finally {
      setOnDemandScheduleLoading(false);
    }
  };

  const filteredEvents = useMemo(() => {
    if (eventFilter === 'ALL') return events;
    return events.filter((ev) => ev.status === eventFilter);
  }, [events, eventFilter]);

  const currentField = fieldData?.field || displayFields.find((f) => f.id === selectedFieldId) || displayFields[0];
  const currentUserRole = currentField?.userRole || 'OWNER';
  const isViewer = currentUserRole === 'VIEWER';
  const currentReading = fieldData?.currentReading;
  const sensor = fieldData?.sensor;
  const telemetryHealth = fieldData?.telemetryHealth || null;
  const weather = fieldData?.weather;
  const weatherDiagnostic = fieldData?.weatherDiagnostic || null;
  const rainSkip = fieldData?.rainSkip;

  // Group 7-day telemetry into 7 daily bar points for Section 5.4 bar chart
  const dailyChartBars = useMemo(() => {
    const serverDaily = fieldData?.dailyTrend;
    if (Array.isArray(serverDaily) && serverDaily.length > 0) {
      return serverDaily.slice(-7).map((item: any) => {
        const [y, m, d] = String(item.dayKey || '').split('-').map(Number);
        const dateObj =
          y && m && d ? new Date(y, m - 1, d) : new Date(item.dayKey);
        return {
          dayLabel: Number.isNaN(dateObj.getTime())
            ? String(item.dayKey)
            : dateObj.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
          moisturePct: Number(item.moisturePct),
          pumpOn: Boolean(item.pumpOn),
          tempC: Number(item.tempC || 0),
        };
      });
    }

    if (!telemetry || telemetry.length === 0) {
      return [];
    }

    const dayMap = new Map<string, { moistureSum: number; count: number; maxMoisture: number; pumpOn: boolean; date: Date; tempSum: number }>();
    telemetry.forEach((t) => {
      const d = new Date(t.timestamp);
      const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
      if (!dayMap.has(key)) {
        dayMap.set(key, { moistureSum: 0, count: 0, maxMoisture: 0, pumpOn: false, date: d, tempSum: 0 });
      }
      const entry = dayMap.get(key)!;
      const mVal = Number(t.soilMoisturePct);
      const tVal = Number(t.soilTempC);
      if (!Number.isFinite(mVal) || !Number.isFinite(tVal)) return;
      entry.moistureSum += mVal;
      entry.tempSum += tVal;
      entry.count += 1;
      if (mVal > entry.maxMoisture) entry.maxMoisture = mVal;
      if (t.pumpState === 'ON') entry.pumpOn = true;
    });

    const sorted = Array.from(dayMap.values()).sort((a, b) => a.date.getTime() - b.date.getTime());
    const last7 = sorted.slice(-7);

    return last7.map((item) => ({
      dayLabel: item.date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' }),
      moisturePct: parseFloat((item.moistureSum / item.count).toFixed(1)),
      pumpOn: item.pumpOn,
      tempC: parseFloat((item.tempSum / item.count).toFixed(1)),
    }));
  }, [telemetry]);

  // Single-color clean line SVG icons (~18px stroke) for every sidebar item
  const renderNavIcon = (id: string, isActive: boolean) => {
    const strokeClass = `w-4 h-4 stroke-[1.8] flex-shrink-0 transition-colors ${
      isActive ? 'text-white' : 'text-stone-500'
    }`;
    switch (id) {
      case 'dashboard':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <rect x="3" y="3" width="7" height="9" rx="1" />
            <rect x="14" y="3" width="7" height="5" rx="1" />
            <rect x="14" y="12" width="7" height="9" rx="1" />
            <rect x="3" y="16" width="7" height="5" rx="1" />
          </svg>
        );
      case 'today-schedule':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <rect x="3" y="4" width="18" height="18" rx="2" />
            <line x1="16" y1="2" x2="16" y2="6" />
            <line x1="8" y1="2" x2="8" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
            <path d="M9 16l2 2 4-4" />
          </svg>
        );
      case 'fields':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M3 21h18M5 21V7l7-4 7 4v14M9 21v-6h6v6" />
          </svg>
        );
      case 'crop-info':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M12 22v-9" />
            <path d="M12 13C12 8 7 4 3 4c0 5 4 9 9 9z" />
            <path d="M12 13c0-5 5-9 9-9 0 5-4 9-9 9z" />
          </svg>
        );
      case 'soil':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
          </svg>
        );
      case 'sensors':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <circle cx="12" cy="12" r="2" />
            <path d="M16.24 7.76a6 6 0 0 1 0 8.49m-8.48 0a6 6 0 0 1 0-8.49m11.31-2.82a10 10 0 0 1 0 14.14m-14.14 0a10 10 0 0 1 0-14.14" />
          </svg>
        );
      case 'weather':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9z" />
          </svg>
        );
      case 'schedule':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M12 2v4M4.93 4.93l2.83 2.83M2 12h4M18 12h4M16.24 7.76l2.83-2.83" />
            <path d="M7 17a5 5 0 0 1 10 0v3H7v-3z" />
          </svg>
        );
      case 'alerts':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
            <path d="M13.73 21a2 2 0 0 1-3.46 0" />
          </svg>
        );
      case 'history':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <circle cx="12" cy="12" r="10" />
            <polyline points="12 6 12 12 16 14" />
          </svg>
        );
      case 'reports':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
            <polyline points="14 2 14 8 20 8" />
            <line x1="16" y1="13" x2="8" y2="13" />
            <line x1="16" y1="17" x2="8" y2="17" />
          </svg>
        );
      case 'settings':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
            <circle cx="12" cy="7" r="4" />
          </svg>
        );
      case 'language':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <circle cx="12" cy="12" r="10" />
            <line x1="2" y1="12" x2="22" y2="12" />
            <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
          </svg>
        );
      case 'logout':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
        );
      case 'ml-prediction':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83" />
            <circle cx="12" cy="12" r="4" />
          </svg>
        );
      case 'ai-chat':
        return (
          <svg className={strokeClass} viewBox="0 0 24 24" fill="none" stroke="currentColor">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        );
      default:
        return null;
    }
  };

  // Reorganized farmer-facing sidebar sections (preserving all Sasyam AI features, no API Docs link)
  const navSections = [
    {
      heading: t.nav_section_main,
      items: [
        { id: 'dashboard', label: t.nav_dashboard },
        { id: 'today-schedule', label: t.nav_today_schedule },
      ],
    },
    {
      heading: t.nav_section_farm_mgmt,
      items: [
        { id: 'fields', label: t.nav_my_fields },
        { id: 'crop-info', label: t.nav_crop_info },
      ],
    },
    {
      heading: t.nav_section_monitoring,
      items: [
        { id: 'soil', label: t.nav_soil_monitoring },
        { id: 'sensors', label: t.nav_sensor_management },
        { id: 'history', label: t.nav_sensor_history },
        { id: 'weather', label: t.nav_weather_forecast },
        { id: 'alerts', label: t.nav_alerts_push },
        { id: 'reports', label: t.nav_reports },
      ],
    },
    {
      heading: t.nav_section_smart_irrigation,
      items: [
        { id: 'schedule', label: t.nav_irrigation_management },
        { id: 'ml-prediction', label: t.nav_ml_prediction || 'ML Irrigation Advisor' },
      ],
    },
    {
      heading: 'AI ASSISTANT',
      items: [
        { id: 'ai-chat', label: t.nav_ai_chat || 'AI AgriTech Copilot' },
      ],
    },
    {
      heading: t.nav_section_account,
      items: [
        { id: 'settings', label: t.nav_farmer_profile },
        { id: 'language', label: t.nav_language_settings },
        { id: 'logout', label: t.nav_logout },
      ],
    },
  ];

  // Render ML Irrigation Advisor Panel (used both in dedicated view and sliding drawer)
  const renderMlPredictionContent = (isDrawer = false) => {
    const activeFieldObj = fields.find((f) => String(f.id) === String(selectedFieldId)) || currentField;
    const localized = mlPredictionResult ? getLocalizedPredictionReasoning(mlPredictionResult, currentLang) : null;
    const canConfigureFlow =
      activeFieldObj &&
      !activeFieldObj.isDemo &&
      (activeFieldObj.userRole === 'OWNER' || (!activeFieldObj.userRole && !isViewer));

    return (
      <div className={`space-y-6 ${isDrawer ? '' : 'max-w-6xl mx-auto'}`}>
        {/* Header Eyebrow & Title */}
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-line">
          <div>
            <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
              {t.ml_subtitle || 'Live sensor advisory • ML validation pending real outcomes'}
            </span>
            <h2 className="font-display text-2xl sm:text-3xl font-bold text-ink">
              {t.ml_title || 'Irrigation Advisor'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <span className="px-3 py-1 rounded-pill text-xs font-mono font-semibold bg-transparent text-sage border border-sage flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-sage" />
              <span>{t.ml_ensemble_badge || 'Rule-based • ML validation pending'}</span>
            </span>
          </div>
        </div>

        {/* Select a field; moisture and forecast inputs are resolved from verified sources by the backend. */}
        <div className="border border-line rounded-panel p-5 bg-gradient-to-b from-surface via-surface-light/40 to-surface-dark/5 shadow-xs space-y-4">
          <div className="grid grid-cols-1 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs uppercase tracking-[0.08em] font-semibold text-muted block">
                {t.ml_field_select_label || 'Target Agricultural Field (Field ID)'}
              </label>
              <div className="border border-line rounded-[12px] px-3.5 py-2.5 bg-bg text-ink text-sm font-medium flex items-center shadow-xs">
                <select
                  value={selectedFieldId}
                  onChange={(e) => handleSelectField(e.target.value)}
                  className="bg-transparent text-ink font-medium text-sm outline-none cursor-pointer w-full"
                >
                  {fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      Field #{f.id}: {translateFieldName(f.name, currentLang)} ({translateCrop(f.crop_type, currentLang)} • {translateSoil(f.soil_type, currentLang)})
                    </option>
                  ))}
                </select>
              </div>
              <p className="text-[11px] text-muted">
                {t.ml_selected} {translateFieldName(activeFieldObj?.name, currentLang) || '—'} • Sensor {activeFieldObj?.sensor_id || 'Unassigned'} • {activeFieldObj?.area_acres ?? '—'} {t.ml_acres}
              </p>
              {telemetryHealth && String(telemetryHealth.fieldId) === String(selectedFieldId) && (
                <div className="mt-2 rounded-[10px] border border-line bg-bg px-3.5 py-2.5 text-xs text-ink">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex flex-wrap items-center gap-2 font-semibold">
                      <span>
                        Sensor {telemetryHealth.sensorId || 'Unassigned'}:{' '}
                        <span
                          className={
                            telemetryHealth.syncStatus === 'SIMULATED_ACTIVE' || telemetryHealth.syncStatus === 'CONNECTED'
                              ? 'text-sage'
                              : 'text-ink'
                          }
                        >
                          {telemetryHealth.syncLabel}
                        </span>
                      </span>
                      {telemetryHealth.isSimulated && (
                        <span className={PROVENANCE_PILL_CLASS}>
                          SIMULATED DATA
                        </span>
                      )}
                    </span>
                    {telemetryHealth.lastRecordedAt && (
                      <span className="font-mono text-[11px] font-normal text-muted">
                        Last updated: {new Date(telemetryHealth.lastRecordedAt).toLocaleString()}
                      </span>
                    )}
                  </div>
                  {telemetryHealth.isSimulated && !telemetryHealth.diagnosticReason && (
                    <p className="mt-1 text-[11px] leading-relaxed text-muted">
                      Sensor readings are generated by the software simulation engine.
                    </p>
                  )}
                  {telemetryHealth.diagnosticReason && (
                    <p className="mt-1 text-[11px] leading-relaxed text-muted">{telemetryHealth.diagnosticReason}</p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Action Trigger Button */}
          <div className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-3 border-t border-line/60">
            <span className="text-xs text-muted">
              {t.ml_eval_desc || 'Uses the latest validated software-simulated or hardware sensor reading and field weather data.'}
            </span>
            <button
              type="button"
              disabled={mlLoading || !(selectedFieldId || fields[0]?.id)}
              onClick={() => handleRunMlPrediction()}
              className="w-full sm:w-auto px-6 py-2.5 rounded-pill bg-ink text-on-dark hover:opacity-90 transition-all font-medium text-xs tracking-wide shadow-sm flex items-center justify-center gap-2 disabled:opacity-50"
            >
              <span className={mlLoading ? 'animate-spin' : ''}>🧠</span>
              <span>{mlLoading ? (t.ml_predicting || 'Analyzing Models...') : (t.ml_btn_predict || 'Analyze & Predict Irrigation')}</span>
            </button>
          </div>
        </div>

        {/* Inline Telemetry / Validation Diagnostic Error Banner */}
        {mlError && !mlPredictionResult && (
          <div className="border border-rose-500/40 bg-rose-500/10 rounded-panel p-5 text-xs space-y-1.5">
            <div className="font-semibold text-rose-800 dark:text-rose-200">
              Advisory unavailable — telemetry validation failed for {activeFieldObj?.name || selectedFieldId}
            </div>
            <p className="text-rose-900 dark:text-rose-100 leading-relaxed">{mlError}</p>
            <p className="text-muted">
              Ensure the simulation engine is running for sensor{' '}
              <span className="font-mono font-semibold text-ink">{activeFieldObj?.sensor_id || 'assigned sensor'}</span>{' '}
              or inspect Ingestion Audit logs.
            </p>
          </div>
        )}

        {/* Prediction Results Display */}
        {mlPredictionResult && (
          <div className="space-y-6 animate-fadeIn">
            {mlPredictionResult.advisoryMetadata?.isSimulated && (
              <div className="rounded-[10px] border border-line bg-bg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-ink">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={PROVENANCE_PILL_CLASS}>
                    SIMULATED DATA
                  </span>
                  <span className="text-muted font-medium">
                    Sensor readings are generated by the software simulation engine.
                  </span>
                </div>
                <span className="font-mono text-[11px] text-muted">
                  Validation: {mlPredictionResult.advisoryMetadata?.validationStatus || 'SIMULATED_VALID'}
                </span>
              </div>
            )}
            {/* 1. Main Recommendation Card */}
            <div className={`border rounded-panel p-6 shadow-sm ${
              mlPredictionResult.action === 'IRRIGATE_FULL'
                ? 'border-rose-500/30 bg-rose-500/5'
                : mlPredictionResult.action === 'REDUCE_DOSE'
                ? 'border-line bg-bg'
                : mlPredictionResult.action === 'SKIP_RAIN'
                ? 'border-line bg-bg'
                : 'border-sage/40 bg-bg'
            }`}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-line/60">
                <div>
                  <span className="text-[11px] uppercase tracking-[0.08em] font-semibold text-muted block mb-1">
                    {t.ml_result_level || 'Recommended Irrigation Level'}
                  </span>
                  <div className="flex items-center gap-2.5 flex-wrap">
                    <span className={`px-3 py-1 rounded-pill text-xs font-bold uppercase tracking-wider ${
                      mlPredictionResult.action === 'IRRIGATE_FULL'
                        ? 'bg-rose-600 text-white shadow-rose-600/30'
                        : mlPredictionResult.action === 'REDUCE_DOSE'
                        ? 'bg-ink text-on-dark'
                        : mlPredictionResult.action === 'SKIP_RAIN'
                        ? 'bg-ink/80 text-on-dark'
                        : 'bg-sage text-on-dark'
                    }`}>
                      {mlPredictionResult.action === 'IRRIGATE_FULL' && '💧 '}
                      {mlPredictionResult.action === 'REDUCE_DOSE' && '⚠️ '}
                      {mlPredictionResult.action === 'HOLD_OPTIMAL' && '🌿 '}
                      {mlPredictionResult.action === 'SKIP_RAIN' && '🌧️ '}
                      {translateAction(mlPredictionResult.action, currentLang)}
                    </span>
                    <span className="text-base font-semibold text-ink">
                      {localized?.actionLabel || mlPredictionResult.actionLabel}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 text-xs font-mono">
                  <strong className="text-muted font-semibold">
                    {mlPredictionResult.advisoryMetadata?.mode === 'RULE_BASED'
                      ? 'Rule-based guidance · not an ML confidence score'
                      : mlPredictionResult.confidenceScore === null
                      ? 'No validated model score'
                      : `${mlPredictionResult.confidenceScore}%`}
                  </strong>
                </div>
              </div>

              {/* 3 Metric Pills */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-5">
                <div className="p-3.5 rounded-[12px] bg-bg border border-line shadow-2xs">
                  <span className="text-[11px] uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                    {t.ml_result_depth || 'Water Depth to Apply'}
                  </span>
                  <div className="font-display text-3xl font-bold text-ink">
                    {mlPredictionResult.recommendedWaterMm}{' '}
                    <span className="text-sm font-sans font-normal text-muted">mm</span>
                  </div>
                  <span className="text-[11px] text-muted">
                    {t.ml_water_depth_sub || 'Net irrigation depth required'}
                  </span>
                </div>

                <div className="p-3.5 rounded-[12px] bg-bg border border-line shadow-2xs">
                  <span className="text-[11px] uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                    {t.ml_result_volume || 'Total Field Water Volume'}
                  </span>
                  <div className="font-display text-3xl font-bold text-emerald-600 dark:text-emerald-400">
                    {mlPredictionResult.recommendedVolumeLiters.toLocaleString()}{' '}
                    <span className="text-sm font-sans font-normal text-muted">L</span>
                  </div>
                  <span className="text-[11px] text-muted">
                    {t.ml_volume_sub.replace('{area}', String(mlPredictionResult.field.areaAcres))}
                  </span>
                </div>

                <div className="p-3.5 rounded-[12px] bg-bg border border-line shadow-2xs">
                  <span className="text-[11px] uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                    {t.ml_result_duration || 'Pump Operating Run-Time'}
                  </span>
                  <div className="font-display text-3xl font-bold text-ink">
                    {mlPredictionResult.recommendedPumpDurationMin === null
                      ? 'Not configured'
                      : localized?.pumpDurationFormatted || mlPredictionResult.pumpDurationFormatted}
                  </div>
                  <span className="text-[11px] text-muted">
                    {mlPredictionResult.field.flowRateLitersPerMin
                      ? `${mlPredictionResult.field.flowRateOrigin === 'DEMO_ESTIMATE' ? 'Demo estimate' : mlPredictionResult.field.flowRateOrigin === 'MEASURED' ? 'Measured flow' : 'Configured flow'}: ${mlPredictionResult.field.flowRateLitersPerMin} L/min`
                      : 'Owner must configure the measured flow rate'}
                  </span>
                </div>
              </div>
            </div>

            {canConfigureFlow && (() => {
              const targetFieldId = String(mlPredictionResult.field.id);
              const effectiveOrigin = activeFieldObj?.flow_rate_origin ?? mlPredictionResult.field.flowRateOrigin;
              const effectiveFlow = activeFieldObj?.flow_rate_liters_per_min ?? mlPredictionResult.field.flowRateLitersPerMin;
              const isConfigured =
                effectiveOrigin === 'MEASURED' &&
                effectiveFlow != null &&
                Number(effectiveFlow) > 0;
              const isEditingFlow = editingFlowRateFieldId === targetFieldId || !isConfigured;

              return (
                <div id="configure-flow-rate-card" className="rounded-panel border border-line bg-surface p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-base font-semibold text-ink">
                        Configure Measured Water Flow Rate
                      </h3>
                      <p className="text-[11px] text-muted mt-0.5">
                        {isConfigured
                          ? `Pump Flow Rate: ${Number(effectiveFlow).toLocaleString()} L/min (Measured)`
                          : 'Enter your field pump’s actual discharge rate (L/min), not the predicted irrigation water volume.'}
                      </p>
                    </div>
                    {isConfigured && !isEditingFlow && (
                      <button
                        type="button"
                        onClick={() => {
                          setFlowRateDrafts((previous) => ({
                            ...previous,
                            [targetFieldId]: String(effectiveFlow),
                          }));
                          setEditingFlowRateFieldId(targetFieldId);
                          setTimeout(() => flowRateInputRef.current?.focus(), 50);
                        }}
                        className="rounded-pill border border-line px-3.5 py-1.5 text-xs font-semibold text-ink hover:border-ink transition-colors"
                      >
                        Edit Flow Rate
                      </button>
                    )}
                  </div>

                  {isEditingFlow && (
                    <form
                      onSubmit={(event) => saveMeasuredFlowRate(event, targetFieldId)}
                      className="flex flex-col gap-3 sm:flex-row sm:items-end"
                    >
                      <label className="flex-1 text-xs font-medium text-muted">
                        Actual Measured Flow Rate (L/min)
                        <div className="mt-1 flex items-center gap-2">
                          <input
                            ref={flowRateInputRef}
                            type="number"
                            min="0.01"
                            max="50000"
                            step="0.01"
                            required
                            value={
                              flowRateDrafts[targetFieldId] !== undefined
                                ? flowRateDrafts[targetFieldId]
                                : isConfigured
                                  ? String(effectiveFlow)
                                  : ''
                            }
                            onChange={(event) =>
                              setFlowRateDrafts((previous) => ({
                                ...previous,
                                [targetFieldId]: event.target.value,
                              }))
                            }
                            placeholder="Enter measured flow rate"
                            className="block w-full rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink"
                          />
                          <span className="text-xs font-mono text-muted whitespace-nowrap">L/min</span>
                        </div>
                      </label>
                      <div className="flex items-center gap-2">
                        <button
                          type="submit"
                          disabled={savingFlowRateFieldId === targetFieldId}
                          className="rounded-pill bg-ink px-4 py-2.5 text-xs font-semibold text-on-dark disabled:opacity-50"
                        >
                          {savingFlowRateFieldId === targetFieldId
                            ? 'Saving…'
                            : 'Save Measured Flow'}
                        </button>
                        {isConfigured && (
                          <button
                            type="button"
                            onClick={() => setEditingFlowRateFieldId(null)}
                            className="rounded-pill border border-line px-3.5 py-2.5 text-xs font-semibold text-muted hover:text-ink"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    </form>
                  )}
                </div>
              );
            })()}

            {/* 2. Available Water Capacity (AWC) Percentage Score Gauge Card */}
            <div className="border border-line rounded-panel p-5 bg-surface space-y-3 shadow-xs">
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-xs uppercase tracking-[0.08em] font-semibold text-muted block">
                    {t.ml_score_label || 'Available Water Capacity (AWC) Score'}
                  </span>
                  <div className="flex items-baseline gap-2 mt-1">
                    <span className="font-display text-3xl font-bold text-ink">
                      {mlPredictionResult.awcScorePct}%
                    </span>
                    <span className="text-xs text-muted">
                      {t.ml_deficit_sub.replace('{deficit}', String(mlPredictionResult.moistureDeficitPct))}
                    </span>
                  </div>
                </div>

                <span className={`px-2.5 py-1 rounded-pill text-[11px] font-mono font-bold ${
                  mlPredictionResult.awcScorePct < 35
                    ? 'bg-rose-500/15 text-rose-600 border border-rose-500/30'
                    : mlPredictionResult.awcScorePct < 55
                    ? 'border border-line bg-bg text-ink'
                    : 'border border-sage bg-transparent text-sage'
                }`}>
                  {mlPredictionResult.awcScorePct < 35
                    ? t.ml_tier_stress
                    : mlPredictionResult.awcScorePct < 55
                    ? t.ml_tier_depletion
                    : t.ml_tier_optimal}
                </span>
              </div>

              {/* 4-Tier Spectrum Bar Gauge */}
              <div className="space-y-1.5 pt-1">
                <div className="relative h-3 w-full bg-surface-dark/10 rounded-full overflow-hidden flex">
                  {/* Wilting 0-30% */}
                  <div className="h-full bg-rose-500" style={{ width: '30%' }} title={t.ml_tier_stress} />
                  {/* Depletion 30-50% */}
                  <div className="h-full bg-amber-400" style={{ width: '20%' }} title={t.ml_tier_depletion} />
                  {/* Optimal 50-80% */}
                  <div className="h-full bg-sage" style={{ width: '30%' }} title={t.ml_tier_optimal} />
                  {/* Saturated 80-100% */}
                  <div className="h-full bg-cyan-400" style={{ width: '20%' }} title={t.ml_tier_saturated} />
                </div>

                <div className="flex justify-between text-[10px] font-mono text-muted">
                  <span>{t.ml_pwp_label}: {mlPredictionResult.field.wiltingPointPct}%</span>
                  <span className="font-bold text-ink">{t.ml_score_title || 'Score:'} {mlPredictionResult.awcScorePct}% AWC</span>
                  <span>{t.ml_fc_label}: {mlPredictionResult.field.fieldCapacityPct}%</span>
                </div>
              </div>
            </div>

            {/* 3. Explainable Agronomic Reasoning Box (The "Why") */}
            <div className="border border-line rounded-panel p-5 bg-surface space-y-4 shadow-xs">
              <div className="flex items-center justify-between pb-3 border-b border-line">
                <div className="flex items-center gap-2">
                  <span className="text-lg">📋</span>
                  <h3 className="font-display text-lg font-semibold text-ink">
                    {t.ml_reason_title || 'Scientific Reasoning & Score Breakdown'}
                  </h3>
                </div>
                <span className="text-xs text-muted font-mono">{t.ml_fao_engine || 'FAO-56 Irrigation Engine'}</span>
              </div>

              <div className="space-y-3.5 text-xs text-ink leading-relaxed">
                <div className="p-3 rounded-[10px] bg-bg border border-line/60 flex items-start gap-3">
                  <span className="text-base flex-shrink-0">🌱</span>
                  <div>
                    <strong className="text-ink block font-semibold mb-0.5">
                      {t.ml_reason_soil_title || '1. Soil Water Balance Analysis'}
                    </strong>
                    <span className="text-muted">
                      {localized?.soilAnalysis || mlPredictionResult.reasoning.soilAnalysis}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-[10px] bg-bg border border-line/60 flex items-start gap-3">
                  <span className="text-base flex-shrink-0">🌾</span>
                  <div>
                    <strong className="text-ink block font-semibold mb-0.5">
                      {t.ml_reason_crop_title || '2. Crop Physiological Demand'}
                    </strong>
                    <span className="text-muted">
                      {localized?.cropDemand || mlPredictionResult.reasoning.cropDemand}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-[10px] bg-bg border border-line/60 flex items-start gap-3">
                  <span className="text-base flex-shrink-0">☁️</span>
                  <div>
                    <strong className="text-ink block font-semibold mb-0.5">
                      {t.ml_reason_weather_title || '3. 48-Hour Meteorological Forecast Influence'}
                    </strong>
                    <span className="text-muted">
                      {localized?.weatherImpact || mlPredictionResult.reasoning.weatherImpact}
                    </span>
                  </div>
                </div>

                <div className="p-3 rounded-[10px] bg-bg border border-line/60 flex items-start gap-3">
                  <span className="text-base flex-shrink-0">⚖️</span>
                  <div>
                    <strong className="text-ink block font-semibold mb-0.5">
                      {t.ml_reason_action_title || '4. Recommended Action & Dosage Justification'}
                    </strong>
                    <span className="text-muted">
                      {localized?.actionJustification || mlPredictionResult.reasoning.actionJustification}
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* 4. Model Training & Validation Provenance */}
            <div className="p-4 rounded-[12px] border border-line bg-surface-dark/5 text-xs flex flex-wrap items-center justify-between gap-3 text-muted">
              <span className="font-semibold text-ink">
                Rule-based cold-start advisory. ML metrics remain withheld until reviewed real outcomes support chronological validation.
              </span>
              <span className="font-mono text-[11px]">
                Sensor: {mlPredictionResult.advisoryMetadata?.sensorTimestamp || 'unknown'} · Forecast: {mlPredictionResult.advisoryMetadata?.weatherStatus || 'unavailable'}
              </span>
              <span className="font-mono text-[11px]">
                Next irrigation estimate: {mlPredictionResult.advisoryMetadata?.nextIrrigationHours === null || mlPredictionResult.advisoryMetadata?.nextIrrigationHours === undefined
                  ? 'insufficient clean history'
                  : `${mlPredictionResult.advisoryMetadata.nextIrrigationHours} h`}
              </span>
              <span className="font-semibold text-amber-700 dark:text-amber-300">Advisory only — no pump is actuated.</span>
            </div>

            <div className="rounded-panel border border-line bg-surface p-5 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-display text-lg font-semibold text-ink">Schedule Irrigation</h3>
                  <p className="text-xs text-muted mt-0.5">
                    Automatically uses the current prediction’s water depth ({mlPredictionResult.recommendedWaterMm} mm) and required volume ({mlPredictionResult.recommendedVolumeLiters.toLocaleString()} L) with your field’s measured pump flow rate.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleScheduleIrrigationFromPrediction}
                  disabled={onDemandScheduleLoading}
                  className="rounded-pill bg-ink px-5 py-2.5 text-xs font-semibold text-on-dark disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                >
                  {onDemandScheduleLoading ? 'Optimizing & Scheduling…' : 'Schedule Irrigation'}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs border-t border-line/60 pt-3">
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted block">Pump Flow Rate</span>
                  <span className="font-semibold text-ink">
                    {mlPredictionResult.field.flowRateOrigin === 'MEASURED' && mlPredictionResult.field.flowRateLitersPerMin
                      ? `${mlPredictionResult.field.flowRateLitersPerMin.toLocaleString()} L/min`
                      : 'Not Configured'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted block">Duration</span>
                  <span className="font-semibold text-ink">
                    {mlPredictionResult.recommendedPumpDurationMin === null
                      ? 'Pending Configuration'
                      : mlPredictionResult.pumpDurationFormatted}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted block">Start / End Time</span>
                  <span className="font-semibold text-ink">
                    {mlPredictionResult.recommendedPumpDurationMin === null
                      ? 'Pending Configuration'
                      : 'Auto-assigned Dawn / Dusk'}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] uppercase tracking-wider text-muted block">Prediction ID</span>
                  <span className="font-mono text-[11px] text-muted truncate block" title={mlPredictionResult.advisoryMetadata?.predictionId || ''}>
                    {mlPredictionResult.advisoryMetadata?.predictionId || '—'}
                  </span>
                </div>
              </div>

              {mlPredictionResult.recommendedPumpDurationMin === null && (
                <div className="rounded-[10px] border border-line bg-bg p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-ink">
                  <span className="text-muted">
                    Configure the actual measured pump flow rate to calculate operating duration and finalize the irrigation time slot.
                  </span>
                  {canConfigureFlow && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFlowRateFieldId(String(mlPredictionResult.field.id));
                        document.getElementById('configure-flow-rate-card')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        setTimeout(() => flowRateInputRef.current?.focus(), 200);
                      }}
                      className="rounded-pill border border-ink/30 bg-transparent px-3 py-1 text-[11px] font-semibold text-ink hover:bg-ink hover:text-on-dark transition-colors"
                    >
                      Configure Measured Water Flow Rate ↑
                    </button>
                  )}
                </div>
              )}

              {onDemandScheduleMessage && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <p role="status" className="text-xs text-ink font-medium">{onDemandScheduleMessage}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveNav('schedule');
                      setIsMlSidebarOpen(false);
                    }}
                    className="text-xs font-semibold text-sage underline"
                  >
                    Review in Irrigation Schedule →
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  };

  if (!currentUser) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-bg text-ink font-body">
        <div className="text-center space-y-4">
          <div className="font-display text-4xl font-bold tracking-tight text-ink">
            {t.app_title}
          </div>
          <div className="flex items-center justify-center gap-2 text-xs font-mono text-muted uppercase tracking-widest">
            <span className="w-2.5 h-2.5 rounded-full bg-sage animate-ping"></span>
            <span>{t.auth_signing_in}</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-full flex flex-col lg:flex-row bg-bg text-ink font-body">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`fixed top-6 right-6 z-50 px-5 py-3 rounded-pill text-xs font-medium tracking-wide shadow-md transition-all ${
            toast.type === 'error'
              ? 'bg-rose-900 text-on-dark'
              : toast.type === 'success'
              ? 'bg-sage text-on-dark'
              : 'bg-surface-dark text-on-dark'
          }`}
        >
          {toast.message}
        </div>
      )}

      {/* Left Sidebar: Original Sasyam AI light theme with grouped sections & collapse/expand */}
      <aside
        className={`w-full ${
          sidebarCollapsed ? 'lg:w-20' : 'lg:w-64 xl:w-72'
        } flex-shrink-0 border-b lg:border-b-0 lg:border-r border-line bg-surface/50 flex flex-col justify-between p-5 lg:p-6 lg:h-screen lg:sticky lg:top-0 transition-all duration-200`}
      >
        <div className="flex flex-col min-h-0 flex-1 space-y-6">
          {/* Brand Wordmark, Tagline, Collapse & Mobile Menu Toggle */}
          <div className="flex items-start justify-between gap-2">
            {!sidebarCollapsed ? (
              <div className="min-w-0">
                <div className="font-display text-3xl font-bold tracking-tight text-ink truncate">
                  {t.app_title}
                </div>
                <div className="text-[11px] uppercase tracking-[0.08em] font-medium text-muted mt-1 truncate">
                  {t.app_subtitle}
                </div>
              </div>
            ) : (
              <div className="font-display text-2xl font-bold tracking-tight text-ink mx-auto">
                {String(t.app_title || 'S').charAt(0)}
              </div>
            )}

            <div className="flex items-center gap-1.5 flex-shrink-0">
              <button
                type="button"
                onClick={() => setSidebarCollapsed((c) => !c)}
                aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
                className="hidden lg:flex w-8 h-8 rounded-pill border border-line text-muted hover:text-ink hover:bg-ink/5 items-center justify-center text-xs transition-colors"
              >
                {sidebarCollapsed ? '→' : '←'}
              </button>
              <button
                type="button"
                onClick={() => setMobileNavOpen((o) => !o)}
                aria-label="Toggle navigation menu"
                className="lg:hidden px-3 py-1.5 rounded-pill border border-line text-xs font-medium text-ink hover:bg-ink/5"
              >
                {mobileNavOpen ? '✕' : '☰ Menu'}
              </button>
            </div>
          </div>

          {/* Grouped Navigation Sections (Scrollable to prevent overflow) */}
          <nav
            className={`${
              mobileNavOpen ? 'block' : 'hidden'
            } lg:block flex-1 overflow-y-auto pr-1 space-y-4`}
          >
            {navSections.map((section) => (
              <div key={section.heading} className="space-y-1">
                {!sidebarCollapsed && (
                  <div className="px-3.5 text-[10px] uppercase tracking-[0.1em] font-semibold text-muted/80 mb-1">
                    {section.heading}
                  </div>
                )}
                {section.items.map((item) => {
                  const isActive = activeNav === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.label}
                      onClick={() => {
                        if (item.id === 'logout') {
                          handleLogout();
                        } else {
                          setActiveNav(item.id);
                        }
                        setMobileNavOpen(false);
                      }}
                      className={`w-full text-left px-3.5 py-2 rounded-pill text-sm font-medium transition-colors flex items-center ${
                        sidebarCollapsed ? 'justify-center' : 'gap-3'
                      } ${
                        isActive
                          ? 'bg-ink text-on-dark font-semibold shadow-xs'
                          : item.id === 'logout'
                          ? 'text-rose-700 hover:text-rose-900 hover:bg-rose-500/10'
                          : 'text-muted hover:text-ink hover:bg-ink/5'
                      }`}
                    >
                      {renderNavIcon(item.id, isActive)}
                      {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
        </div>

        {/* Bottom of Sidebar: Farmer Info & Multilingual Switcher (Section 7 Hard Requirement) */}
        {!sidebarCollapsed && (
          <div className={`${mobileNavOpen ? 'block' : 'hidden'} lg:block pt-5 border-t border-line mt-4 space-y-4`}>
            {/* Farmer Profile Info */}
            <div className="flex items-center justify-between text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-ink truncate">
                  {currentField?.farmer_name || currentUser?.name || 'Sethu Raman'}
                </div>
                <div className="text-[11px] text-muted font-mono truncate">
                  {currentField?.farmer_phone || currentUser?.phone || '+919876543210'}
                </div>
              </div>
              {currentUser && (
                <button
                  type="button"
                  onClick={handleLogout}
                  className="text-[11px] text-muted hover:text-ink hover:underline flex-shrink-0 ml-2"
                >
                  {t.action_sign_out}
                </button>
              )}
            </div>

            {/* Multilingual Switcher (EN / हिंदी / ಕನ್ನಡ) - Section 7 */}
            <div>
              <div className="text-[10px] uppercase tracking-[0.08em] font-medium text-muted mb-1.5">
                LANGUAGE / भाषा / ಭಾಷೆ
              </div>
              <div className="border border-line rounded-pill p-1 flex items-center justify-between text-xs">
                <button
                  type="button"
                  onClick={() => changeLanguage('en')}
                  className={`flex-1 py-1.5 rounded-pill text-xs font-medium transition-colors text-center ${
                    currentLang === 'en' ? 'bg-ink text-on-dark' : 'text-muted hover:text-ink'
                  }`}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => changeLanguage('hi')}
                  className={`flex-1 py-1.5 rounded-pill text-xs font-medium transition-colors text-center ${
                    currentLang === 'hi' ? 'bg-ink text-on-dark' : 'text-muted hover:text-ink'
                  }`}
                >
                  हिंदी
                </button>
                <button
                  type="button"
                  onClick={() => changeLanguage('kn')}
                  className={`flex-1 py-1.5 rounded-pill text-xs font-medium transition-colors text-center ${
                    currentLang === 'kn' ? 'bg-ink text-on-dark' : 'text-muted hover:text-ink'
                  }`}
                >
                  ಕನ್ನಡ
                </button>
              </div>
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Area: Maximum screen estate utilization, fluid & edge-to-edge */}
      <main className="flex-1 min-w-0 w-full p-6 sm:p-8 xl:p-10 space-y-8 overflow-y-auto">
        {/* Offline / Low-Connectivity Resilient Cache Banner */}
        <OfflineBanner
          lastUpdated={fieldData?.currentReading?.timestamp}
          onSyncComplete={() => {
            fetchFields();
            if (selectedFieldId) fetchFieldDetail(selectedFieldId);
          }}
        />

        {/* Top Control Bar: Field Selector & Primary Action Buttons */}
        <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 border-b border-line">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted">
              {t.plot_label}
            </span>
            <div className="border border-line rounded-pill px-4 py-2 bg-transparent text-ink text-sm font-medium flex items-center shadow-xs">
              <select
                value={selectedFieldId}
                onChange={(e) => handleSelectField(e.target.value)}
                className="bg-transparent text-ink font-medium text-sm outline-none cursor-pointer"
              >
                {displayFields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {translateFieldName(f.name, currentLang)} ({translateCrop(f.crop_type, currentLang)}) {f.isDemo ? '[Demo]' : ''}
                  </option>
                ))}
              </select>
            </div>

            {/* Field Role & Status Badges */}
            {currentField?.isDemo && (
              <span className={PROVENANCE_PILL_CLASS}>
                Demo Plot
              </span>
            )}
            {currentUserRole !== 'OWNER' && !currentField?.isDemo && (
              <span className="px-2.5 py-1 rounded-pill text-[10px] font-mono font-bold bg-surface-dark/10 text-muted border border-line">
                Role: {currentUserRole}
              </span>
            )}

            {/* Interactive Live Irrigation Pump Valve Override Control (Hidden for VIEWER role as per RBAC) */}
            {isViewer ? (
              <span className="px-3 py-1.5 rounded-pill border border-line bg-surface-dark/5 text-xs text-muted font-mono">
                Role: Viewer (Read-Only)
              </span>
            ) : (
              <button
                type="button"
                disabled={pumpActionLoading}
                onClick={handleTogglePump}
                title="Manual Irrigation Valve & Pump Override"
                className={`flex items-center gap-2 px-4 py-1.5 rounded-pill text-xs font-semibold tracking-wide transition-all shadow-sm ${
                  currentReading?.pump_state === 'ON'
                    ? 'bg-emerald-600 text-white shadow-emerald-600/30 ring-2 ring-emerald-500/50 hover:bg-emerald-700 animate-pulse'
                    : 'border border-line bg-surface-light text-ink hover:border-ink hover:bg-ink/5'
                } disabled:opacity-50`}
              >
                <span className={`w-2 h-2 rounded-full ${
                  currentReading?.pump_state === 'ON' ? 'bg-white animate-ping' : 'bg-muted'
                }`} />
                <span>
                  {pumpActionLoading
                    ? '...'
                    : currentReading?.pump_state === 'ON'
                    ? `💧 ${t.pump_override_active}`
                    : `🛑 ${t.pump_override_idle}`}
                </span>
              </button>
            )}

            {/* Interactive Live Weather Meteorological Sync Button */}
            <button
              type="button"
              disabled={syncingWeather}
              onClick={handleSyncWeather}
              title="Fetch fresh meteorological data from Open-Meteo Dual-Grid"
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-pill border border-line bg-surface-light hover:border-ink hover:bg-ink/5 text-ink text-xs font-medium transition-colors disabled:opacity-50 shadow-xs"
            >
              <span className={`text-xs ${syncingWeather ? 'animate-spin' : ''}`}>🔄</span>
              <span>{syncingWeather ? t.btn_syncing : t.btn_sync_weather}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {currentUser ? (
              <button
                onClick={handleLogout}
                className="border border-ink bg-transparent text-ink rounded-pill px-5 py-2 text-sm font-medium hover:bg-ink/5 transition-colors"
              >
                {t.action_sign_out}
              </button>
            ) : (
              <Link
                href="/login"
                className="border border-ink bg-transparent text-ink rounded-pill px-5 py-2 text-sm font-medium hover:bg-ink/5 transition-colors"
              >
                {t.action_sign_in}
              </Link>
            )}
          </div>
        </header>

        {/* Dynamic Animated View Routing */}
        <AnimatePresence mode="wait">
          <motion.div
            key={activeNav}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
          >
            {/* View 1: Main Dashboard (Default) */}
            {activeNav === 'dashboard' && (
          <div className="space-y-8">
            {/* Field Identity Block (Section 6.1) */}
            <section className="space-y-4">
              <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-6">
                <div>
                  <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted flex flex-wrap items-center gap-2 mb-1">
                    <span>{currentField?.id || 'FIELD 01'} • {t.sensor_id} {currentField?.sensor_id || 'SNS-F1-001'}</span>
                    {telemetryHealth?.isSimulated && (
                      <span className={PROVENANCE_PILL_CLASS}>
                        SIMULATED DATA
                      </span>
                    )}
                  </span>
                  <h2 className="font-display text-4xl sm:text-5xl lg:text-[56px] font-semibold text-ink leading-tight tracking-tight">
                    {translateFieldName(currentField?.name, currentLang) || 'Plot Alpha'}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-x-8 gap-y-3 text-sm text-ink pb-2">
                  <div>
                    <span className="text-[12px] uppercase tracking-[0.08em] font-medium text-muted block">
                      {t.farmer}
                    </span>
                    <span className="font-medium">
                      {currentField?.farmer_name || currentUser?.name || 'Sethu Raman'}
                    </span>
                  </div>

                  <div>
                    <span className="text-[12px] uppercase tracking-[0.08em] font-medium text-muted block">
                      {t.crop_stage}
                    </span>
                    <span className="font-medium">
                      {translateCrop(currentField?.crop_type || 'Sugarcane', currentLang)} ({translateStage(currentField?.crop_stage || 'Mid-season', currentLang)})
                    </span>
                  </div>

                  <div>
                    <span className="text-[12px] uppercase tracking-[0.08em] font-medium text-muted block">
                      {t.soil_area}
                    </span>
                    <span className="font-medium">
                      {translateSoil(currentField?.soil_type || 'Black Soil', currentLang)} ({currentField?.area_acres || '10.0'} {t.ml_acres || 'Acres'})
                    </span>
                  </div>

                  <div>
                    <span className="text-[12px] uppercase tracking-[0.08em] font-medium text-muted block">
                      {t.coordinates}
                    </span>
                    <span className="font-mono text-xs">
                      {currentField?.latitude != null && currentField?.longitude != null
                        ? `${currentField.latitude}° N, ${currentField.longitude}° E`
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* 4-Column Stat Strip: Divided only by hairline borders, modern SaaS metrics */}
            <section className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-line border-y border-line py-8 gap-y-6 sm:gap-y-0">
              {/* Stat 1: Soil Moisture */}
              <div className="py-2 sm:py-0 sm:pr-8 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                    {t.stat_moisture}
                  </span>
                  {/* Dynamic agronomic status chip */}
                  {(() => {
                    const moisture = currentReading?.soil_moisture_pct;
                    const pwp = currentField?.wilting_point_pct;
                    const fc = currentField?.field_capacity_pct;
                    if (moisture == null || pwp == null || fc == null) {
                      return <span className="text-[10px] text-muted">{t.data_unavailable}</span>;
                    }
                    if (moisture < pwp) {
                      return (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-rose-500/15 text-rose-600 border border-rose-500/30">
                          {t.ml_tier_stress}
                        </span>
                      );
                    } else if (moisture <= fc) {
                      return (
                        <span className="px-2.5 py-0.5 rounded-pill text-[10px] font-bold uppercase tracking-wider border border-sage bg-transparent text-sage flex items-center gap-1">
                          <span className="w-1.5 h-1.5 rounded-full bg-sage animate-pulse" />
                          {t.ml_tier_optimal}
                        </span>
                      );
                    } else {
                      return (
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-cyan-500/15 text-cyan-600 border border-cyan-500/30">
                          {t.ml_tier_saturated}
                        </span>
                      );
                    }
                  })()}
                </div>

                <div className="font-display text-[42px] font-semibold text-ink leading-none tracking-tight flex items-baseline gap-2">
                  {currentReading?.soil_moisture_pct != null ? (
                    <>
                      <AnimatedNumber value={Number(currentReading.soil_moisture_pct)} precision={1} />
                      <span className="text-xl text-muted font-sans font-normal">%</span>
                    </>
                  ) : <span>{t.data_unavailable}</span>}
                </div>

                {/* Visual 3-tier moisture spectrum bar gauge */}
                <div className="space-y-1">
                  {currentField?.wilting_point_pct != null && currentField?.field_capacity_pct != null ? (
                    <>
                      <div className="relative h-2.5 w-full bg-surface-dark/10 rounded-full overflow-hidden flex">
                        <div
                          title="Wilting Zone"
                          className="h-full bg-rose-400/80"
                          style={{ width: `${(currentField.wilting_point_pct / 45) * 100}%` }}
                        />
                        <div
                          title="Optimal Root Zone"
                          className="h-full bg-sage"
                          style={{
                            width: `${((currentField.field_capacity_pct - currentField.wilting_point_pct) / 45) * 100}%`,
                          }}
                        />
                        <div title="Saturated Zone" className="h-full bg-cyan-400 flex-1" />
                      </div>
                      <div className="flex justify-between text-[10px] font-mono text-muted">
                        <span>PWP: {currentField.wilting_point_pct}%</span>
                        <span>FC: {currentField.field_capacity_pct}%</span>
                      </div>
                    </>
                  ) : <p className="text-xs text-muted">{t.data_unavailable}</p>}
                </div>
              </div>

              {/* Stat 2: Soil Temperature */}
              <div className="py-2 sm:py-0 sm:px-8 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                    {t.stat_temp}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider border border-line bg-bg text-muted">
                    🌡️ {t.stat_temp}
                  </span>
                </div>
                <div className="font-display text-[42px] font-semibold text-ink leading-none tracking-tight flex items-baseline gap-2">
                  {currentReading?.soil_temp_c != null ? (
                    <>
                      <AnimatedNumber value={Number(currentReading.soil_temp_c)} precision={1} />
                      <span className="text-xl text-muted font-sans font-normal">°C</span>
                    </>
                  ) : <span>{t.data_unavailable}</span>}
                </div>
                <p className="text-xs text-muted">
                  {t.stat_temp_sub || (currentLang === 'hi' ? 'नाइट्रीकरण गतिविधि शिखर: 24-28°C' : currentLang === 'kn' ? 'ನೈಟ್ರಿಫಿಕೇಶನ್ ಗರಿಷ್ಠ ಚಟುವಟಿಕೆ: 24–28°C' : 'Nitrification Activity Peak: 24–28°C')}
                </p>
              </div>

              {/* Stat 3: Battery Cell */}
              <div className="py-2 sm:py-0 sm:px-8 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                    {t.stat_battery}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-mono font-bold uppercase tracking-wider bg-surface text-muted border border-line">
                    {t.stat_battery}
                  </span>
                </div>
                <div className="font-display text-[42px] font-semibold text-ink leading-none tracking-tight flex items-baseline gap-2">
                  {currentReading?.battery_pct != null ? (
                    <>
                      <AnimatedNumber value={Number(currentReading.battery_pct)} precision={0} />
                      <span className="text-xl text-muted font-sans font-normal">%</span>
                    </>
                  ) : currentReading?.battery_voltage != null ? (
                    <>
                      <AnimatedNumber value={Number(currentReading.battery_voltage)} precision={2} />
                      <span className="text-xl text-muted font-sans font-normal">V</span>
                    </>
                  ) : <span>{t.data_unavailable}</span>}
                </div>
                <div className="flex items-center gap-2 text-xs text-muted">
                  <div className="w-16 h-2 bg-surface-dark/15 rounded-full overflow-hidden flex">
                    <div
                      className="bg-emerald-500 h-full rounded-full"
                      style={{ width: `${currentReading?.battery_pct == null ? 0 : Math.min(100, Number(currentReading.battery_pct))}%` }}
                    />
                  </div>
                  <span>
                    {currentReading?.battery_pct != null
                      ? <AnimatedNumber value={Number(currentReading.battery_pct)} precision={0} suffix="%" />
                      : currentReading?.battery_voltage != null
                      ? `${Number(currentReading.battery_voltage).toFixed(2)} V`
                      : (telemetryHealth?.syncLabel || t.data_unavailable)}
                  </span>
                </div>
              </div>

              {/* Stat 4: Telemetry Sync */}
              <div className="py-2 sm:py-0 sm:pl-8 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                    {t.stat_sync}
                  </span>
                  <span className={`flex items-center gap-1.5 px-2.5 py-0.5 rounded-pill text-[10px] font-mono font-bold uppercase tracking-wider ${
                    telemetryHealth?.syncStatus === 'SIMULATED_ACTIVE' || telemetryHealth?.syncStatus === 'CONNECTED' || currentReading?.status === 'FRESH'
                      ? 'border border-sage bg-transparent text-sage'
                      : telemetryHealth?.syncStatus === 'STALE' || currentReading?.status === 'STALE'
                      ? 'border border-line bg-bg text-muted'
                      : telemetryHealth?.syncStatus === 'VERIFICATION_REQUIRED'
                      ? 'border border-line bg-bg text-muted'
                      : 'bg-rose-500/10 text-rose-700 border border-rose-500/30'
                  }`}>
                    {(telemetryHealth?.syncStatus === 'SIMULATED_ACTIVE' || telemetryHealth?.syncStatus === 'CONNECTED' || currentReading?.status === 'FRESH') && (
                      <span className="w-1.5 h-1.5 rounded-full bg-sage animate-ping" />
                    )}
                    {telemetryHealth?.syncLabel || (currentReading?.status === 'FRESH' ? t.stat_sync_fresh : t.data_unavailable)}
                  </span>
                </div>
                <div className="font-display text-[32px] xl:text-[36px] font-semibold text-ink leading-tight tracking-tight">
                  {telemetryHealth?.syncLabel || (currentReading?.status === 'FRESH' ? t.stat_sync_fresh : t.data_unavailable)}
                </div>
                <div className="text-xs text-muted space-y-1">
                  <p>
                    {currentReading?.age_minutes !== undefined
                      ? `Updated ${currentReading.age_minutes}m ${currentLang === 'hi' ? 'पहले' : currentLang === 'kn' ? 'ಹಿಂದೆ' : 'ago'} · ${new Date(currentReading.timestamp).toLocaleTimeString()}`
                      : telemetryHealth?.lastSuccessfulSyncAt
                      ? `Last sync: ${new Date(telemetryHealth.lastSuccessfulSyncAt).toLocaleString()}`
                      : telemetryHealth?.lastRecordedAt
                      ? `Last record: ${new Date(telemetryHealth.lastRecordedAt).toLocaleString()}`
                      : `Awaiting simulated reading for ${currentField?.sensor_id || 'sensor'}`}
                  </p>
                  {telemetryHealth?.isSimulated && currentReading && (
                    <div className="space-y-0.5 pt-0.5">
                      <span className={PROVENANCE_PILL_CLASS}>
                        SIMULATED DATA
                      </span>
                      <p className="text-[11px] text-muted leading-snug">
                        Sensor readings are generated by the software simulation engine.
                      </p>
                    </div>
                  )}
                  {telemetryHealth?.diagnosticReason && (
                    <p className="text-[11px] text-amber-800 dark:text-amber-300 leading-snug">
                      {telemetryHealth.diagnosticReason}
                    </p>
                  )}
                </div>
              </div>
            </section>

            {/* Two-Column Row: 7-Day Bar Chart (Flexible width, spacious) + Weather Card (Fixed/boxed) */}
            <section className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
              {/* Left Column: 7-Day Bar Chart Block (Section 5.4) */}
              <div className="xl:col-span-8 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                      {t.chart_eyebrow}
                    </span>
                    <h3 className="font-display text-[22px] font-semibold text-ink">
                      {t.chart_title}
                    </h3>
                    {['SIMULATED', 'DEMO_RESTORED', 'DEMO_SIMULATED'].includes(currentReading?.data_origin) && (
                      <span className={`mt-1 ${PROVENANCE_PILL_CLASS}`}>
                        {currentReading?.data_origin === 'SIMULATED' ? 'SIMULATED DATA' : 'Demo Restored Data'}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setIsInterpolating(!isInterpolating)}
                      className={`border border-line rounded-pill px-3.5 py-1.5 text-xs font-medium transition-colors ${
                        isInterpolating
                          ? 'bg-ink text-on-dark'
                          : 'bg-transparent text-ink hover:border-ink'
                      }`}
                      title="Linearly interpolate short gaps for display continuity"
                    >
                      {isInterpolating ? t.chart_interpolate_on : t.chart_interpolate_off}
                    </button>

                    <a
                      href={`/api/telemetry/${selectedFieldId}/export`}
                      download
                      className="border border-line rounded-pill px-3.5 py-1.5 text-xs font-medium text-ink hover:border-ink transition-colors"
                    >
                      {t.chart_export_csv}
                    </a>
                  </div>
                </div>

                {/* Bar Chart Flex Row: bars as divs with modern gradients, pump-on with emerald gradient & droplet */}
                <div className="pt-6">
                  <div className="h-60 flex items-end justify-between gap-3 sm:gap-6 px-2">
                    {dailyChartBars.length === 0 ? (
                      <div className="w-full h-full flex items-center justify-center text-sm text-muted">
                        {t.chart_no_verified_data}
                      </div>
                    ) : dailyChartBars.map((bar, idx) => {
                      const heightPct = Math.min(100, Math.max(14, (bar.moisturePct / 45) * 100));
                      return (
                        <div key={idx} className="flex-1 flex flex-col items-center h-full justify-end group cursor-pointer">
                          <span className="text-[11px] font-mono text-muted mb-2 transition-transform group-hover:-translate-y-1 group-hover:text-ink font-semibold">
                            {bar.moisturePct}%
                          </span>

                          <div
                            style={{ height: `${heightPct}%` }}
                            className={`w-full max-w-[56px] rounded-t-md transition-all group-hover:opacity-90 relative flex flex-col justify-between items-center py-1.5 ${
                              bar.pumpOn
                                ? 'bg-gradient-to-t from-emerald-800 via-emerald-600 to-teal-400 shadow-md shadow-emerald-700/20 ring-1 ring-emerald-400/40'
                                : 'bg-gradient-to-t from-slate-200 to-emerald-200/60 dark:from-slate-800 dark:to-emerald-950/70'
                            }`}
                            title={`${bar.dayLabel}: ${bar.moisturePct}% moisture, ${bar.tempC}°C${
                              bar.pumpOn ? ' (Automated/Manual Irrigation Fired)' : ''
                            }`}
                          >
                            {bar.pumpOn && (
                              <span className="text-[10px] animate-bounce" title="Irrigation active">💧</span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Hairline baseline sits above axis labels */}
                  <div className="border-b border-line w-full" />

                  {/* Axis labels under the baseline in 12px muted text */}
                  <div className="flex items-center justify-between gap-3 sm:gap-6 px-2 pt-2.5">
                    {dailyChartBars.map((bar, idx) => (
                      <div key={idx} className="flex-1 text-center">
                        <span className="text-xs text-muted block font-medium">{bar.dayLabel}</span>
                        {bar.pumpOn && (
                          <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 block tracking-tight">
                            {t.chart_pump_active}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>

                  {/* Agronomic Context Legend */}
                  <div className="mt-6 flex flex-wrap items-center justify-between text-xs text-muted border-t border-line pt-3">
                    <div className="flex items-center gap-6">
                      <span className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-sm bg-gradient-to-t from-emerald-700 to-teal-400 ring-1 ring-emerald-500/40" />
                        <span className="font-medium text-ink">{t.chart_legend_active}</span>
                      </span>
                      <span className="flex items-center gap-2">
                        <span className="w-3 h-3 rounded-sm bg-slate-300 dark:bg-slate-700" />
                        <span>{t.chart_legend_standard}</span>
                      </span>
                    </div>
                    <div className="text-[11px] font-mono">
                      {t.chart_fc_target}: <strong className="text-ink">{currentField?.field_capacity_pct || 36}%</strong>
                    </div>
                  </div>
                </div>
              </div>

              {/* Right Column: Weather Recommendation Card (Section 5.5) */}
              <div className="xl:col-span-4 border border-line rounded-panel p-6 bg-gradient-to-b from-surface via-surface-light/40 to-surface-dark/5 flex flex-col justify-between space-y-6 shadow-sm hover:shadow-md transition-shadow">
                <div>
                  <div className="flex items-start justify-between gap-4 pb-4 border-b border-line">
                    <div>
                      <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                        {t.weather_eyebrow}
                      </span>
                      <h3 className="font-display text-[22px] font-semibold text-ink">
                        {t.weather_title}
                      </h3>
                    </div>

                    <span className={`rounded-pill px-3.5 py-1.5 text-xs font-semibold uppercase tracking-wider flex-shrink-0 shadow-xs ${
                      !rainSkip
                        ? 'bg-transparent text-muted border border-line'
                        : rainSkip.recommendation === 'REDUCE_IRRIGATION'
                        ? 'bg-bg text-ink border border-line'
                        : rainSkip.recommendation === 'PROCEED_IRRIGATION'
                        ? 'bg-transparent text-sage border border-sage'
                        : 'bg-sage text-on-dark'
                    }`}>
                      {!rainSkip
                        ? t.weather_unavailable
                        : rainSkip.recommendation === 'REDUCE_IRRIGATION'
                        ? t.weather_reduce
                        : rainSkip.recommendation === 'PROCEED_IRRIGATION'
                        ? t.weather_proceed
                        : t.weather_skip}
                    </span>
                  </div>

                  <div className="mt-4">
                    <p className="text-sm text-ink leading-relaxed font-normal">
                      {rainSkip?.reason || weatherDiagnostic || telemetryHealth?.diagnosticReason || t.weather_unavailable}
                    </p>
                    {rainSkip?.weatherWarning && (
                      <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-2 font-medium flex items-center gap-1.5">
                        <span>⚠️</span>
                        <span>{rainSkip.weatherWarning}</span>
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-4 my-5 py-4 border-y border-line">
                    <div>
                      <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                        {t.weather_rain_48h}
                      </span>
                      <div className="font-display text-2xl font-semibold text-ink flex items-baseline gap-1">
                        <span>{weather?.rainfall48hMm != null ? Number(weather.rainfall48hMm).toFixed(1) : '—'}</span>
                        <span className="text-sm font-sans font-normal text-muted">mm</span>
                      </div>
                      <span className="text-[11px] text-muted">{t.weather_threshold}</span>
                    </div>

                    <div>
                      <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                        {t.weather_savings}
                      </span>
                      <div className="font-display text-2xl font-semibold text-emerald-600 dark:text-emerald-400 flex items-baseline gap-1">
                        <span>{rainSkip ? rainSkip.waterSavedLiters.toLocaleString() : '—'}</span>
                        <span className="text-sm font-sans font-normal text-muted">L</span>
                      </div>
                      <span className="text-[11px] text-muted">{t.weather_conserved}</span>
                    </div>
                  </div>

                  <div>
                    <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-3">
                      {t.weather_forecast_5day}
                    </span>
                    <div className="space-y-2.5 divide-y divide-line">
                      {weather?.forecast?.length ? weather.forecast.slice(0, 5).map((f: any, idx: number) => {
                        const condLower = (f.conditions || '').toLowerCase();
                        const weatherIcon = condLower.includes('thunder')
                          ? '⛈️'
                          : condLower.includes('rain')
                          ? '🌧️'
                          : condLower.includes('cloud')
                          ? '⛅'
                          : condLower.includes('clear') || condLower.includes('sun')
                          ? '☀️'
                          : '🌤️';

                        return (
                          <div key={idx} className="flex items-center justify-between pt-2.5 text-xs text-ink">
                            <div className="flex items-center gap-2">
                              <span className="text-base">{weatherIcon}</span>
                              <span className="font-mono text-muted w-14">
                                {new Date(f.date).toLocaleDateString(undefined, { weekday: 'short', month: 'numeric', day: 'numeric' })}
                              </span>
                              <span className="font-medium">{f.conditions || 'Partly Cloudy'}</span>
                            </div>
                            <div className="flex items-center gap-3 font-mono">
                              <span className="font-semibold text-ink">{f.tempC}°C</span>
                              <span className="text-muted">
                                {f.rainMm} mm ({f.rainProbabilityPct}%)
                              </span>
                            </div>
                          </div>
                        );
                      }) : (
                        <p className="pt-2.5 text-xs text-muted">{t.weather_unavailable}</p>
                      )}
                    </div>
                  </div>
                </div>

                <div className="pt-4 border-t border-line flex items-center justify-between text-xs text-muted">
                  <span>
                    {weather?.dataOrigin === 'SIMULATED'
                      ? `Simulated Weather (${weather.source})`
                      : weather?.source || t.weather_unavailable}
                  </span>
                  <span>ET₀: {weather?.et0MmDay == null ? '—' : `${weather.et0MmDay} mm/day`}</span>
                </div>
              </div>
            </section>

            {/* Bottom Section: Live Ingestion Stream & Pipeline Simulator (Full width) */}
            <section className="pt-8 border-t border-line space-y-8">
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-8 items-start">
                {/* Live Telemetry Event Stream & Audit Log */}
                <div className="xl:col-span-8 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                        {t.engine_eyebrow}
                      </span>
                      <h3 className="font-display text-[22px] font-semibold text-ink">
                        {t.engine_title}
                      </h3>
                    </div>

                    {/* Filter Pills */}
                    <div className="border border-line rounded-pill p-1 flex items-center">
                      {[
                        { id: 'ALL', label: t.filter_all },
                        { id: 'ACCEPTED', label: t.filter_accepted },
                        { id: 'FLAGGED', label: t.filter_flagged },
                        { id: 'REJECTED', label: t.filter_rejected },
                      ].map((st) => (
                        <button
                          key={st.id}
                          type="button"
                          onClick={() => setEventFilter(st.id)}
                          className={`px-3 py-1 rounded-pill text-xs font-medium transition-colors ${
                            eventFilter === st.id
                              ? 'bg-ink text-on-dark'
                              : 'bg-transparent text-ink hover:text-muted'
                          }`}
                        >
                          {st.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Queue Buffer Stats */}
                  {queueStats && (
                    <div className="flex flex-wrap items-center gap-6 py-2 text-xs font-mono text-muted border-b border-line">
                      <span>{t.queue_buffer}: <strong className="text-ink">{queueStats.queueLength}</strong></span>
                      <span>{t.queue_processed}: <strong className="text-ink">{queueStats.processedCount}</strong></span>
                      <span>{t.queue_accepted}: <strong className="text-ink">{queueStats.acceptedCount}</strong></span>
                      <span>{t.queue_flagged}: <strong className="text-ink">{queueStats.flaggedCount}</strong></span>
                      <span>{t.queue_rejected}: <strong className="text-ink">{queueStats.rejectedCount}</strong></span>
                    </div>
                  )}

                  {/* Scrollable Audit Log Entries */}
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-2 custom-scroll">
                    {filteredEvents.length === 0 ? (
                      <div className="py-8 text-center text-xs text-muted">
                        No ingestion packets matching filter
                      </div>
                    ) : (
                      filteredEvents.map((ev) => (
                        <div
                          key={ev.id}
                          className="p-3 border border-line rounded-[10px] text-xs flex flex-wrap items-start justify-between gap-2 hover:border-ink transition-colors"
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-[10px] font-bold uppercase tracking-wider ${
                                ev.status === 'ACCEPTED'
                                  ? 'font-mono text-sage'
                                  : ev.status === 'FLAGGED'
                                  ? 'border border-sage text-sage px-2 py-0.5 rounded-pill font-mono'
                                  : 'bg-ink text-on-dark px-2 py-0.5 rounded-pill font-mono'
                              }`}
                            >
                              {ev.status}
                            </span>
                            <span className="font-mono text-muted uppercase">[{ev.source}]</span>
                            <span className="font-medium text-ink">{ev.sensor_id}</span>
                            <span className="text-muted">→ {ev.field_id}</span>
                          </div>

                          <div className="text-[11px] font-mono text-muted">
                            {new Date(ev.timestamp).toLocaleTimeString()}
                          </div>

                          <div className="w-full text-muted text-[12px] mt-1 pl-2 border-l border-line">
                            <span className="font-semibold text-ink">[{ev.reason_code}]</span> {ev.reason_detail}
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Pipeline Simulator & Injection Harness */}
                <div className="xl:col-span-4 space-y-4">
                  <div>
                    <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                      {t.sim_eyebrow}
                    </span>
                    <h3 className="font-display text-[22px] font-semibold text-ink">
                      {t.sim_title}
                    </h3>
                    <p className="text-xs text-muted mt-1">
                      {t.sim_sub}
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    <button
                      type="button"
                      disabled={actionLoading !== null}
                      onClick={() => handleSimulate('valid')}
                      className="w-full text-left p-3.5 border border-line rounded-[10px] hover:border-ink transition-colors disabled:opacity-50"
                    >
                      <div className="text-xs font-semibold text-ink">
                        {t.sim_1_title}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {t.sim_1_sub}
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={actionLoading !== null}
                      onClick={() => handleSimulate('mqtt')}
                      className="w-full text-left p-3.5 border border-line rounded-[10px] hover:border-ink transition-colors disabled:opacity-50"
                    >
                      <div className="text-xs font-semibold text-ink">
                        {t.sim_2_title}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {t.sim_2_sub}
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={actionLoading !== null}
                      onClick={() => handleSimulate('spike')}
                      className="w-full text-left p-3.5 border border-line rounded-[10px] hover:border-ink transition-colors disabled:opacity-50"
                    >
                      <div className="text-xs font-semibold text-ink">
                        {t.sim_3_title}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {t.sim_3_sub}
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={actionLoading !== null}
                      onClick={() => handleSimulate('bounds_error')}
                      className="w-full text-left p-3.5 border border-line rounded-[10px] hover:border-ink transition-colors disabled:opacity-50"
                    >
                      <div className="text-xs font-semibold text-ink">
                        {t.sim_4_title}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {t.sim_4_sub}
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={actionLoading !== null}
                      onClick={() => handleSimulate('duplicate')}
                      className="w-full text-left p-3.5 border border-line rounded-[10px] hover:border-ink transition-colors disabled:opacity-50"
                    >
                      <div className="text-xs font-semibold text-ink">
                        {t.sim_5_title}
                      </div>
                      <div className="text-[11px] text-muted mt-0.5">
                        {t.sim_5_sub}
                      </div>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        )}

        {/* View: Today's Farm Schedule */}
        {activeNav === 'today-schedule' && (
          <TodaysScheduleView
            t={t}
            fields={displayFields}
            isViewer={isViewer}
            onNotify={showToast}
          />
        )}

        {/* View: Crop Information */}
        {activeNav === 'crop-info' && (
          <div className="space-y-6 max-w-5xl mx-auto">
            <div className="pb-4 border-b border-line">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-ink">{t.nav_crop_info}</h2>
              <p className="text-sm text-muted mt-1">
                {translateFieldName(currentField?.name, currentLang) || '—'} · {translateCrop(currentField?.crop_type, currentLang)} ({translateStage(currentField?.crop_stage, currentLang)})
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="rounded-panel border border-line bg-surface p-5 space-y-1">
                <span className="text-xs uppercase tracking-wider text-muted font-medium">Crop & Stage</span>
                <div className="font-display text-xl font-bold text-ink">
                  {translateCrop(currentField?.crop_type, currentLang)} · {translateStage(currentField?.crop_stage, currentLang)}
                </div>
              </div>
              <div className="rounded-panel border border-line bg-surface p-5 space-y-1">
                <span className="text-xs uppercase tracking-wider text-muted font-medium">Soil Profile</span>
                <div className="font-display text-xl font-bold text-ink">
                  {translateSoil(currentField?.soil_type, currentLang)}
                </div>
              </div>
              <div className="rounded-panel border border-line bg-surface p-5 space-y-1">
                <span className="text-xs uppercase tracking-wider text-muted font-medium">FC / Wilting Point</span>
                <div className="font-display text-xl font-bold text-ink">
                  {currentField?.field_capacity_pct ?? '—'}% / {currentField?.wilting_point_pct ?? '—'}%
                </div>
              </div>
            </div>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => setActiveNav('ml-prediction')}
                className="px-4 py-2.5 rounded-xl bg-ink text-on-dark text-sm font-semibold hover:bg-ink/90"
              >
                {t.nav_ml_prediction || 'ML Irrigation Advisor'}
              </button>
              <button
                type="button"
                onClick={() => setActiveNav('reports')}
                className="px-4 py-2.5 rounded-xl border border-line bg-surface text-sm font-semibold text-ink hover:bg-stone-100"
              >
                {t.nav_reports}
              </button>
            </div>
          </div>
        )}

        {/* View: Sensor Management */}
        {activeNav === 'sensors' && (
          <div className="space-y-6 max-w-5xl mx-auto">
            <div className="pb-4 border-b border-line">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-ink">{t.nav_sensor_management}</h2>
              <p className="text-sm text-muted mt-1">
                {translateFieldName(currentField?.name, currentLang) || '—'} · Sensor {fieldData?.telemetryHealth?.sensorId || currentField?.sensor_id || 'Unassigned'}
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="rounded-panel border border-line bg-surface p-5 space-y-1">
                <span className="text-xs uppercase tracking-wider text-muted font-medium">Sync Status</span>
                <div className="font-display text-xl font-bold text-ink">
                  {fieldData?.telemetryHealth?.syncLabel || '—'}
                </div>
              </div>
              <div className="rounded-panel border border-line bg-surface p-5 space-y-1">
                <span className="text-xs uppercase tracking-wider text-muted font-medium">Battery</span>
                <div className="font-display text-xl font-bold text-ink">
                  {fieldData?.currentReading?.battery_pct != null ? `${fieldData.currentReading.battery_pct}%` : '—'}
                </div>
              </div>
              <div className="rounded-panel border border-line bg-surface p-5 space-y-1">
                <span className="text-xs uppercase tracking-wider text-muted font-medium">Last Reading</span>
                <div className="font-mono text-sm font-semibold text-ink">
                  {fieldData?.telemetryHealth?.lastRecordedAt
                    ? new Date(fieldData.telemetryHealth.lastRecordedAt).toLocaleString()
                    : '—'}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setActiveNav('soil')}
              className="px-4 py-2.5 rounded-xl bg-ink text-on-dark text-sm font-semibold hover:bg-ink/90"
            >
              {t.nav_soil_monitoring}
            </button>
          </div>
        )}

        {/* View: Language Settings */}
        {activeNav === 'language' && (
          <div className="space-y-6 max-w-2xl mx-auto">
            <div className="pb-4 border-b border-line">
              <h2 className="font-display text-2xl sm:text-3xl font-bold text-ink">{t.nav_language_settings}</h2>
              <p className="text-sm text-muted mt-1">LANGUAGE / भाषा / ಭಾಷೆ</p>
            </div>
            <div className="rounded-panel border border-line bg-surface p-6 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(['en', 'hi', 'kn'] as const).map((langOpt) => (
                  <button
                    key={langOpt}
                    type="button"
                    onClick={() => changeLanguage(langOpt)}
                    className={`h-12 rounded-xl text-sm font-semibold border transition-colors ${
                      currentLang === langOpt
                        ? 'bg-ink text-on-dark border-ink'
                        : 'bg-bg text-ink border-line hover:bg-stone-100'
                    }`}
                  >
                    {langOpt === 'en' ? 'English (EN)' : langOpt === 'hi' ? 'हिंदी (HI)' : 'ಕನ್ನಡ (KN)'}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* View: ML Irrigation Advisor & Prediction */}
        {activeNav === 'ml-prediction' && (
          <div className="space-y-6">
            {renderMlPredictionContent(false)}
          </div>
        )}

        {/* View: Dedicated Full-Screen AI Agritech Copilot Workspace */}
        {activeNav === 'ai-chat' && (
          <div className="space-y-6 h-[calc(100vh-140px)] flex flex-col">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Sarvam AI Indic LLM Engine
                </span>
                <h2 className="font-display text-3xl font-semibold text-ink">
                  {t.nav_ai_chat || 'AI AgriTech Copilot'}
                </h2>
              </div>
            </div>
            <div className="flex-1 min-h-0">
              <PredictionChatbot
                prediction={mlPredictionResult}
                activeField={currentField}
                fields={fields}
                lang={currentLang}
                isDrawer={false}
                onLanguageChange={changeLanguage}
                onScheduleUpdated={fetchSchedules}
                onFieldSelect={(id) => handleSelectField(id)}
                onFieldCreated={fetchFields}
              />
            </div>
          </div>
        )}

        {/* View 2: My Fields (Section 8: Per-field current state across all plots) */}
        {activeNav === 'fields' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  {t.field_id}
                </span>
                <h2 className="font-display text-3xl font-semibold text-ink">
                  {t.nav_my_fields}
                </h2>
              </div>
              <div className="flex items-center gap-2.5">
                {!isViewer && (
                  <button
                    type="button"
                    onClick={() => setIsBulkImportOpen(true)}
                    className="px-4 py-2 rounded-pill border border-line bg-surface hover:border-ink hover:bg-ink/5 text-ink text-xs font-medium transition-colors shadow-xs flex items-center gap-1.5"
                  >
                    <svg className="w-3.5 h-3.5 stroke-[2]" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="7 10 12 15 17 10" />
                      <line x1="12" y1="15" x2="12" y2="3" />
                    </svg>
                    <span>Import CSV</span>
                  </button>
                )}
                {!isViewer && (
                  <button
                    onClick={() => {
                      resetRegMethodState();
                      setIsRegisterOpen(true);
                    }}
                    className="bg-ink text-on-dark rounded-pill px-5 py-2 text-sm font-medium hover:opacity-90 transition-opacity flex items-center gap-2 shadow-xs"
                  >
                    <span>+</span>
                    <span>{t.action_register_field}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
              {displayFields.map((f) => {
                const isSelected = f.id === selectedFieldId;
                return (
                  <div
                    key={f.id}
                    onClick={() => {
                      handleSelectField(f.id);
                      showToast(`Selected field: ${f.name}`, 'info');
                    }}
                    className={`border rounded-panel p-6 cursor-pointer transition-colors relative group ${
                      isSelected
                        ? 'border-ink bg-ink/5'
                        : 'border-line hover:border-muted bg-transparent'
                    }`}
                  >
                    <div className="space-y-3 pb-3 border-b border-line">
                      <div className="flex min-w-0 items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="break-all font-mono text-xs text-muted font-medium uppercase">
                            {f.id}
                          </span>
                          {f.isDemo && (
                            <span className={PROVENANCE_PILL_CLASS}>
                              Demo Data
                            </span>
                          )}
                        </div>
                        <span className="max-w-[45%] break-all text-right text-xs uppercase tracking-wider font-semibold text-sage">
                          {f.sensor_id}
                        </span>
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        {!isViewer && !f.isDemo && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditFieldModal(f);
                            }}
                            className="px-2.5 py-0.5 rounded-pill text-[10px] font-mono text-ink hover:bg-ink/5 border border-line hover:border-ink transition-colors bg-white/50"
                            title="Edit field details & irrigation method"
                          >
                            Edit Field &amp; Method
                          </button>
                        )}
                        {!isViewer && !f.isDemo && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleDuplicateField(f);
                            }}
                            className="px-2.5 py-0.5 rounded-pill text-[10px] font-mono text-stone-600 hover:text-ink border border-line hover:border-muted transition-colors bg-white/50"
                            title="Clone field configuration (clears sensor ID and GPS for safety)"
                          >
                            Duplicate
                          </button>
                        )}
                        {/* Soft-decommission is strictly restricted to field OWNER */}
                        {(f.userRole === 'OWNER' || (!f.userRole && !isViewer)) && !f.isDemo && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDecommissionModalField(f);
                            }}
                            className="px-2.5 py-0.5 rounded-pill text-[10px] font-mono text-stone-500 hover:text-rose-600 border border-line hover:border-rose-300 transition-colors bg-white/50"
                            title="Soft-decommission field"
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="mt-4">
                      <h3 className="font-display text-2xl font-semibold text-ink">{f.name}</h3>
                      <p className="text-xs text-muted mt-1">
                        {translateCrop(f.crop_type, currentLang)} ({translateStage(f.crop_stage, currentLang)}) • {translateSoil(f.soil_type, currentLang)}
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-4 mt-6 pt-4 border-t border-line text-xs">
                      <div>
                        <span className="text-muted block text-[11px] uppercase">{t.soil_area}</span>
                        <span className="font-medium text-ink">{f.area_acres} Acres</span>
                      </div>
                      <div>
                        <span className="text-muted block text-[11px] uppercase">Field Capacity</span>
                        <span className="font-medium text-ink">{f.field_capacity_pct}%</span>
                      </div>
                    </div>

                    <div className="mt-4 pt-3 border-t border-line flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div>
                        <span className="text-muted block text-[10px] font-mono uppercase tracking-wider">
                          Irrigation Method
                        </span>
                        {f.irrigation_method_confirmed && f.irrigation_method ? (
                          <span className="font-medium text-ink">
                            {getIrrigationMethodReference(f.irrigation_method)?.displayName || f.irrigation_method}
                          </span>
                        ) : f.irrigation_method_recommendation ? (
                          <span className="text-muted">
                            Recommended: {getIrrigationMethodReference(f.irrigation_method_recommendation)?.displayName || f.irrigation_method_recommendation}
                          </span>
                        ) : (
                          <span className="text-muted">Not Confirmed</span>
                        )}
                      </div>
                      {f.irrigation_method_confirmed ? (
                        <span className="inline-flex items-center rounded-pill border border-sage/40 bg-sage/10 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-ink">
                          {f.irrigation_method_source === 'AI_RECOMMENDED' ? 'AI Recommended' : 'Farmer Selected'}
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-pill border border-amber-700/30 bg-amber-50/40 px-2 py-0.5 text-[10px] font-mono uppercase tracking-wider text-ink">
                          Confirmation Required
                        </span>
                      )}
                    </div>

                    {(f.userRole === 'OWNER' || (!f.userRole && !isViewer)) && !f.isDemo && (
                      <form
                        onClick={(event) => event.stopPropagation()}
                        onSubmit={(event) => saveMeasuredFlowRate(event, f.id)}
                        className="mt-4 space-y-2 rounded-lg border border-line bg-white/60 p-3"
                      >
                        <label className="block text-[11px] font-medium uppercase tracking-wide text-muted">
                          Actual Measured Flow Rate (L/min)
                          <input
                            type="number"
                            min="0.01"
                            max="50000"
                            step="0.01"
                            required
                            value={
                              flowRateDrafts[f.id] ??
                              (f.flow_rate_origin === 'MEASURED' && f.flow_rate_liters_per_min != null
                                ? String(f.flow_rate_liters_per_min)
                                : '')
                            }
                            onChange={(event) => {
                              setFlowRateDrafts((previous) => ({
                                ...previous,
                                [f.id]: event.target.value,
                              }));
                            }}
                            placeholder="Enter measured flow rate"
                            className="mt-1 block w-full rounded-lg border border-line bg-white px-3 py-2 text-sm normal-case text-ink"
                          />
                        </label>
                        <p className="text-[10px] text-muted">
                          {f.flow_rate_origin === 'MEASURED'
                            ? `${f.flow_rate_liters_per_min} L/min measured`
                            : f.flow_rate_origin
                              ? `Existing ${f.flow_rate_origin} value is not treated as a measurement.`
                              : 'No measured rate is configured; irrigation duration remains unavailable.'}
                        </p>
                        <button
                          type="submit"
                          disabled={savingFlowRateFieldId === f.id}
                          className="rounded-pill bg-ink px-3 py-1.5 text-[11px] font-semibold text-on-dark disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {savingFlowRateFieldId === f.id ? 'Saving…' : 'Save Measured Flow'}
                        </button>
                      </form>
                    )}

                    <div className="mt-4 pt-3 flex items-center justify-between text-xs text-muted">
                      <span>{f.latitude}° N, {f.longitude}° E</span>
                      <span className="font-medium text-ink">
                        {isSelected ? (currentLang === 'hi' ? '✓ सक्रिय' : currentLang === 'kn' ? '✓ ಸಕ್ರಿಯ' : '✓ Active') : (currentLang === 'hi' ? 'देखने के लिए क्लिक करें' : currentLang === 'kn' ? 'ನೋಡಲು ಕ್ಲಿಕ್ ಮಾಡಿ' : 'Click to View')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* View 3: Soil Monitoring (Section 8: Single-field deep view of moisture/temp) */}
        {activeNav === 'soil' && (
          <div className="space-y-6">
            <div>
              <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                AGRONOMIC PROFILE
              </span>
              <h2 className="font-display text-3xl font-semibold text-ink">
                {t.nav_soil_monitoring} — {currentField?.name}
              </h2>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6 border-y border-line py-6">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Volumetric Water Content
                </span>
                <div className="font-display text-4xl font-semibold text-ink">
                  {currentReading?.soil_moisture_pct != null
                    ? `${Number(currentReading.soil_moisture_pct).toFixed(1)}%`
                    : t.data_unavailable}
                </div>
                <span className="text-xs text-muted mt-1 block">Root zone dynamic saturation</span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Field Capacity (FC)
                </span>
                <div className="font-display text-4xl font-semibold text-sage">
                  {currentField?.field_capacity_pct != null
                    ? `${currentField.field_capacity_pct}%`
                    : t.data_unavailable}
                </div>
                <span className="text-xs text-muted mt-1 block">Upper gravitational drainage limit</span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Permanent Wilting Point (PWP)
                </span>
                <div className="font-display text-4xl font-semibold text-rose-800">
                  {currentField?.wilting_point_pct != null
                    ? `${currentField.wilting_point_pct}%`
                    : t.data_unavailable}
                </div>
                <span className="text-xs text-muted mt-1 block">Critical plant extraction threshold</span>
              </div>
            </div>

            {/* Ingestion Validation Architecture Flowchart */}
            <IngestionFlowchart />

            <div className="space-y-4 pt-4">
              <h3 className="font-display text-xl font-semibold text-ink">Recent Soil Time-Series</h3>
              <div className="border border-line rounded-panel overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-line bg-ink/5 text-muted uppercase tracking-wider">
                    <tr>
                      <th className="p-3.5">Timestamp</th>
                      <th className="p-3.5">Soil Moisture (%)</th>
                      <th className="p-3.5">Soil Temp (°C)</th>
                      <th className="p-3.5">Pump Status</th>
                      <th className="p-3.5">Interpolated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {(telemetry || []).slice(-10).reverse().map((tItem: any, idx: number) => (
                      <tr key={idx} className="hover:bg-ink/5">
                        <td className="p-3.5 font-mono text-muted">{new Date(tItem.timestamp).toLocaleString()}</td>
                        <td className="p-3.5 font-medium">{tItem.soilMoisturePct}%</td>
                        <td className="p-3.5 font-mono">{tItem.soilTempC}°C</td>
                        <td className="p-3.5">
                          <span className={`px-2 py-0.5 rounded-pill text-[10px] font-bold ${
                            tItem.pumpState === 'ON' ? 'bg-sage text-on-dark' : 'text-muted'
                          }`}>
                            {tItem.pumpState}
                          </span>
                        </td>
                        <td className="p-3.5 text-muted">{tItem.isInterpolated ? 'YES' : 'RAW'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* View 4: Weather Forecast (Section 8: Current + 5-day forecast) */}
        {activeNav === 'weather' && (
          <div className="space-y-6">
            <div>
              <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                METEOROLOGICAL MODEL
              </span>
              <h2 className="font-display text-3xl font-semibold text-ink">
                {t.nav_weather_forecast} — {currentField?.name}
              </h2>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 border-y border-line py-6">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  48-Hour Expected Rain
                </span>
                <div className="font-display text-4xl font-semibold text-ink">
                  {weather?.rainfall48hMm != null ? `${Number(weather.rainfall48hMm).toFixed(1)} mm` : '—'}
                </div>
                <span className="text-xs text-muted mt-1 block">
                  Decision threshold: {rainSkip ? `${rainSkip.thresholdMm} mm` : '—'}
                </span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Reference ET₀
                </span>
                <div className="font-display text-4xl font-semibold text-ink">
                  {weather?.et0MmDay == null ? '—' : `${weather.et0MmDay} mm/day`}
                </div>
                <span className="text-xs text-muted mt-1 block">Evapotranspiration rate</span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Primary Provider
                </span>
                <div className="font-display text-2xl font-semibold text-ink">
                  {weather?.dataOrigin === 'SIMULATED'
                    ? 'Simulated Weather Engine'
                    : weather?.source || t.weather_unavailable}
                </div>
                <span className="text-xs text-muted mt-1 flex flex-wrap items-center gap-2">
                  {weather?.dataOrigin === 'SIMULATED' ? (
                    <>
                      <span className={PROVENANCE_PILL_CLASS}>SIMULATED DATA</span>
                      <span className="font-mono text-[11px] text-muted">({weather.source})</span>
                    </>
                  ) : (
                    <span>{weather ? t.weather_engine : t.weather_unavailable}</span>
                  )}
                </span>
              </div>
            </div>

            <div className="space-y-4 pt-4">
              <h3 className="font-display text-xl font-semibold text-ink">5-Day Meteorological Breakdown</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
                {weather?.forecast?.length ? weather.forecast.slice(0, 5).map((f: any, idx: number) => (
                  <div key={idx} className="border border-line rounded-panel p-5 space-y-3">
                    <span className="font-mono text-xs text-muted block uppercase">
                      {new Date(f.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}
                    </span>
                    <div className="font-display text-2xl font-semibold text-ink">{f.tempC}°C</div>
                    <p className="text-xs font-medium text-ink">{f.conditions || 'Partly Cloudy'}</p>
                    <div className="pt-2 border-t border-line text-xs font-mono text-muted flex justify-between">
                      <span>Rain: {f.rainMm} mm</span>
                      <span>({f.rainProbabilityPct}%)</span>
                    </div>
                  </div>
                )) : (
                  <p className="text-sm text-muted">{t.weather_unavailable}</p>
                )}
              </div>
            </div>

            {/* 5-Day Diurnal Temperature Range & Rain Probability Chart (Deliverable 2) */}
            {weather?.forecast?.length ? (
              <WeatherRangeChart forecast={weather.forecast} />
            ) : (
              <p className="text-sm text-muted">{t.weather_unavailable}</p>
            )}
          </div>
        )}

        {/* View 5: Irrigation Schedule (Section 8: Computed dose/duration per field) */}
        {activeNav === 'schedule' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  IRRIGATION ADVISORY
                </span>
                <h2 className="font-display text-3xl font-semibold text-ink">
                  {t.nav_irrigation_schedule} — {currentField?.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsChatSidebarOpen(true)}
                className="px-4 py-2 rounded-pill bg-ink text-on-dark font-medium text-xs hover:opacity-90 transition-all flex items-center gap-1.5 shadow-xs"
              >
                <span>💬</span>
                <span>Ask AI Copilot to Schedule</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 border-y border-line py-6">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Recommendation
                </span>
                <div className="font-display text-3xl font-semibold text-ink">
                  {rainSkip?.recommendation?.replace(/_/g, ' ') || t.weather_unavailable}
                </div>
                <span className="text-xs text-muted mt-1 block">{rainSkip?.reason}</span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Recommended Dose
                </span>
                <div className="font-display text-4xl font-semibold text-ink">
                  {rainSkip ? `${rainSkip.recommendedDoseMm} mm` : '—'}
                </div>
                <span className="text-xs text-muted mt-1 block">
                  {rainSkip ? `Standard dose: ${rainSkip.standardDoseMm} mm` : t.weather_unavailable}
                </span>
              </div>
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  Estimated Water Saved
                </span>
                <div className="font-display text-4xl font-semibold text-sage">
                  {rainSkip ? `${rainSkip.waterSavedLiters.toLocaleString()} L` : '—'}
                </div>
                <span className="text-xs text-muted mt-1 block">Preserved for dry spell</span>
              </div>
            </div>

            {/* Automated Irrigation Decision Engine Flowchart */}
            <DecisionEngineFlowchart />

            <IrrigationScheduleOptimizer
              initialFieldId={selectedFieldId}
              availableWater={scheduleWaterAvailableLiters}
              onAvailableWaterChange={setScheduleWaterAvailableLiters}
              refreshToken={scheduleRefreshToken}
            />

            <div className="p-6 border border-line rounded-panel space-y-3">
              <h3 className="font-display text-lg font-semibold text-ink">Irrigation Rule Execution Logic</h3>
              <p className="text-xs text-muted leading-relaxed">
                When rainfall in the upcoming 48 hours is projected to exceed 5.0 mm, automated irrigation pumps are withheld to avoid root zone waterlogging, nutrient leaching, and unnecessary electricity consumption.
              </p>
            </div>
          </div>
        )}

        {/* View 6: Alerts & Notifications (Advanced Resolution, Deep Links, Muting & Weekly Trend) */}
        {activeNav === 'alerts' && (
          <div className="space-y-6">
            <div>
              <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                SYSTEM ANOMALIES &amp; OPERATIONAL AUDIT
              </span>
              <h2 className="font-display text-3xl font-semibold text-ink">
                {t.nav_alerts}
              </h2>
            </div>

            <AlertsManager
              events={events}
              fields={fields}
              onNavigate={(navId, fieldId) => {
                if (fieldId) handleSelectField(fieldId);
                setActiveNav(navId as any);
              }}
            />
          </div>
        )}

        {/* View 7: Irrigation History (Section 8: Audit ledger of past runs) */}
        {activeNav === 'history' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                  WATER DISPATCH AUDIT
                </span>
                <h2 className="font-display text-3xl font-semibold text-ink">
                  {t.nav_irrigation_history} — {currentField?.name}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsChatSidebarOpen(true)}
                className="px-4 py-2 rounded-pill bg-ink text-on-dark font-medium text-xs hover:opacity-90 transition-all flex items-center gap-1.5 shadow-xs"
              >
                <span>💬</span>
                <span>Copilot Audit</span>
              </button>
            </div>

            {/* History Summary Cards */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="border border-line rounded-panel bg-surface p-4 space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                  Estimated Water Dispatched
                </span>
                <div className="font-display text-2xl font-bold text-ink">
                  {historySummary.estimatedWaterDispatchedLiters.toLocaleString()} L
                </div>
                <span className={`text-[10px] font-mono ${usingSimulatedExecutions ? 'text-amber-800' : 'text-sage'}`}>
                  {usingSimulatedExecutions ? 'SIMULATED PRESENTATION' : 'VERIFIED EXECUTIONS'}
                </span>
              </div>
              <div className="border border-line rounded-panel bg-surface p-4 space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                  Precipitation Credit Saved
                </span>
                <div className="font-display text-2xl font-bold text-ink">
                  {historySummary.precipitationCreditSavedLiters.toLocaleString()} L
                </div>
                <span className={`text-[10px] font-mono ${usingSimulatedSchedules ? 'text-amber-800' : 'text-sage'}`}>
                  {historySummary.rainSkipCount} rain-skip event(s){usingSimulatedSchedules ? ' · SIMULATED' : ''}
                </span>
              </div>
              <div className="border border-line rounded-panel bg-surface p-4 space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                  Recorded Events
                </span>
                <div className="font-display text-2xl font-bold text-ink">
                  {historySummary.recordedEventsCount}
                </div>
                <span className="text-[10px] font-mono text-muted">
                  {historySummary.completedCount} completed · {historySummary.partialCount} partial
                </span>
              </div>
              <div className="border border-line rounded-panel bg-surface p-4 space-y-1">
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                  Deferral &amp; Skip Breakdown
                </span>
                <div className="font-display text-2xl font-bold text-ink">
                  {historySummary.skippedCount + historySummary.cancelledCount + historySummary.rainSkipCount}
                </div>
                <span className="text-[10px] font-mono text-muted">
                  {historySummary.rainSkipCount} rain-skip · {historySummary.skippedCount} skipped · {historySummary.cancelledCount} cancelled
                </span>
              </div>
            </div>

            {/* Volume-per-run trend chart */}
            <IrrigationVolumeChart schedules={displaySchedules} executions={displayExecutions} outcomes={displayOutcomes} />

            <div className="border border-line rounded-panel overflow-hidden">
              {usingSimulatedSchedules && (
                <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-900">
                  <span className="font-mono font-semibold">SIMULATED PRESENTATION HISTORY</span>
                  <span>Deterministic illustrative cycles shown while no committed DB schedules exist for this field.</span>
                </div>
              )}
              <table className="w-full text-left text-xs">
                <thead className="border-b border-line bg-ink/5 text-muted uppercase tracking-wider">
                  <tr>
                    <th className="p-3.5">Cycle Date</th>
                    <th className="p-3.5">Field</th>
                    <th className="p-3.5">Source Engine</th>
                    <th className="p-3.5">Dose Applied (mm)</th>
                    <th className="p-3.5">Water Volume</th>
                    <th className="p-3.5">Status & Compensation</th>
                    <th className="p-3.5">Audit Note</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {displaySchedules.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-muted">
                        No irrigation history committed yet.
                      </td>
                    </tr>
                  ) : (
                    displaySchedules.map((row: any) => (
                      <tr key={row.id} className="hover:bg-ink/5 transition-colors">
                        <td className="p-3.5 font-mono text-muted">
                          {new Date(row.scheduled_time || row.created_at).toLocaleString([], {
                            dateStyle: 'medium',
                            timeStyle: 'short',
                          })}
                        </td>
                        <td className="p-3.5 font-medium">{row.field_name || currentField?.name}</td>
                        <td className="p-3.5">
                          {row.source === 'AI_COPILOT' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-pill text-[10px] font-semibold bg-sage/20 text-sage border border-sage/40">
                              <span className="w-1.5 h-1.5 rounded-full bg-sage" />
                              <span>AI Copilot</span>
                            </span>
                          ) : row.source === 'AI_OPTIMIZER' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-pill text-[10px] font-semibold bg-ink/10 text-ink border border-line">
                              <span>Diurnal Optimizer</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-pill text-[10px] font-medium border border-line text-muted">
                              <span>Manual</span>
                            </span>
                          )}
                        </td>
                        <td className="p-3.5 font-mono font-medium">{row.water_depth_mm} mm</td>
                        <td className="p-3.5 font-mono">{(row.water_volume_liters || 0).toLocaleString()} L</td>
                        <td className="p-3.5">
                          <span
                            className={`px-2 py-0.5 rounded-pill text-[10px] font-semibold ${
                              row.status === 'SKIPPED_RAIN'
                                ? 'bg-sage text-on-dark'
                                : row.status === 'COMPLETED'
                                ? 'bg-surface-dark/10 text-ink'
                                : 'border border-line text-ink'
                            }`}
                          >
                            {row.status === 'SKIPPED_RAIN' ? 'Skipped (Rain)' : row.status}
                          </span>
                        </td>
                        <td className="p-3.5 text-muted max-w-xs truncate" title={row.reason}>
                          {row.reason || 'Completed'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {/* Phase 2D: Execution Lifecycle & Planned vs. Actual Comparison */}
            <div className="border border-line rounded-panel bg-surface p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                    Execution Lifecycle &amp; Planned vs. Actual
                  </span>
                  <h3 className="font-display text-lg font-semibold text-ink">
                    Recorded Field Executions
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => fetchExecutionsAndOutcomes()}
                  className="rounded-pill border border-line bg-bg px-3 py-1 text-xs font-semibold text-ink hover:bg-ink/5"
                >
                  Refresh Records
                </button>
              </div>
              {cycleGroups.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {cycleGroups.map((cg: any) => (
                    <div key={cg.cycleGroupId} className="rounded-lg border border-line bg-bg p-3.5 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {cg.fieldName || cg.fieldId} · Group ({cg.expectedTotalCycles} Cycles)
                        </span>
                        <span className="rounded-pill border border-line bg-surface px-2.5 py-0.5 font-mono text-[10px] font-semibold text-ink">
                          {cg.groupStatus}
                        </span>
                      </div>
                      <div className="font-mono text-[10px] text-muted">
                        Done: {cg.completedCount} · Active: {cg.inProgressCount} · Pending:{' '}
                        {cg.pendingCount + cg.unstartedCount} · Partial: {cg.partiallyCompletedCount} · Skipped:{' '}
                        {cg.skippedCount} · Cancelled: {cg.cancelledCount}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {usingSimulatedExecutions && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 font-mono">
                  SIMULATED EXECUTIONS — Illustrative lifecycle comparison (not persisted to database).
                </div>
              )}
              {displayExecutions.length === 0 ? (
                <p className="text-xs text-muted">
                  No irrigation executions recorded yet. Confirm a recommended schedule first, then start execution tracking from the Schedule Optimizer.
                </p>
              ) : (
                <div className="overflow-x-auto border border-line rounded-lg">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-bg font-mono text-[10px] uppercase tracking-wider text-muted border-b border-line">
                      <tr>
                        <th className="p-3">Field / Cycle</th>
                        <th className="p-3">Execution Status</th>
                        <th className="p-3">Planned (Dur · Vol)</th>
                        <th className="p-3">Actual (Dur · Vol)</th>
                        <th className="p-3">Provenance</th>
                        <th className="p-3">Notes / Deviation</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {displayExecutions.map((exec: any) => (
                        <tr key={exec.id} className="hover:bg-bg/60">
                          <td className="p-3">
                            <div className="font-semibold text-ink">{exec.fieldName || exec.fieldId}</div>
                            <div className="font-mono text-[10px] text-muted">
                              Cycle {exec.cycleIndex ?? 1} of {exec.totalCycles ?? 1} · {exec.actualIrrigationMethod || exec.plannedIrrigationMethod || 'Unspecified'}
                            </div>
                          </td>
                          <td className="p-3">
                            <span className="rounded-pill border border-line bg-bg px-2.5 py-0.5 font-mono text-[10px] font-semibold text-ink">
                              {exec.executionStatus}
                            </span>
                            {exec.interrupted && (
                              <span className="ml-1 text-[10px] text-amber-800 font-medium">Interrupted</span>
                            )}
                          </td>
                          <td className="p-3 font-mono text-[11px]">
                            {exec.comparison?.formatted?.plannedDurationLabel || 'Not available'} ·{' '}
                            {exec.comparison?.formatted?.plannedVolumeLabel || 'Not available'}
                          </td>
                          <td className="p-3 font-mono text-[11px]">
                            {exec.comparison?.formatted?.actualDurationLabel || 'Not available'} ·{' '}
                            {exec.comparison?.formatted?.actualVolumeLabel || 'Not available'}
                          </td>
                          <td className="p-3 font-mono text-[10px] text-muted">{exec.dataOrigin}</td>
                          <td className="p-3 text-muted max-w-60">
                            {exec.deviationReason || exec.farmerNotes || '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Phase 2D: Real-World Outcomes, Governance & Owner Validation */}
            <div className="border border-line rounded-panel bg-surface p-5 space-y-4">
              <div>
                <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                  Real-World Outcomes &amp; Governance
                </span>
                <h3 className="font-display text-lg font-semibold text-ink">
                  Observed Outcomes &amp; Validation Queue
                </h3>
              </div>
              {usingSimulatedOutcomes && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900 font-mono">
                  SIMULATED PRESENTATION EXAMPLES — Excluded from owner verification and ML training.
                </div>
              )}
              {displayOutcomes.length === 0 ? (
                <p className="text-xs text-muted">
                  No irrigation outcomes submitted yet. Record observed volume, moisture response, and feedback after completing an execution.
                </p>
              ) : (
                <div className="overflow-x-auto border border-line rounded-lg">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-bg font-mono text-[10px] uppercase tracking-wider text-muted border-b border-line">
                      <tr>
                        <th className="p-3">Field / Method</th>
                        <th className="p-3">Measured Vol / Moisture</th>
                        <th className="p-3">Provenance</th>
                        <th className="p-3">Review &amp; Eligibility</th>
                        <th className="p-3">ML Training Guard</th>
                        <th className="p-3">Feedback / Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {displayOutcomes.map((out: any) => (
                        <tr key={out.id} className="hover:bg-bg/60">
                          <td className="p-3">
                            <div className="font-semibold text-ink">{out.fieldName || out.fieldId}</div>
                            <div className="font-mono text-[10px] text-muted">
                              {new Date(out.actualIrrigationAt).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}
                              {out.irrigationMethod ? ` · ${out.irrigationMethod}` : ''}
                            </div>
                          </td>
                          <td className="p-3 font-mono text-[11px]">
                            <div>
                              {out.actualVolumeLiters != null
                                ? `${Math.round(out.actualVolumeLiters).toLocaleString()} L`
                                : 'Not available'}
                            </div>
                            <div className="text-[10px] text-muted">
                              Moisture: {out.observedMoistureBeforePct ?? 'Not available'}% → {out.observedMoistureAfterPct ?? 'Not available'}%
                            </div>
                          </td>
                          <td className="p-3 font-mono text-[10px] text-ink">
                            <div>{out.dataOrigin}</div>
                            {out.volumeSource && (
                              <div className="text-muted">Vol: {out.volumeSource}</div>
                            )}
                          </td>
                          <td className="p-3">
                            <div className="font-semibold text-ink">{out.reviewStatus}</div>
                            <div className="font-mono text-[10px] text-muted">{out.eligibilityStatus}</div>
                          </td>
                          <td className="p-3">
                            <span
                              className={`rounded-pill border px-2 py-0.5 font-mono text-[10px] ${
                                out.mlTrainingEligible
                                  ? 'border-sage bg-sage/15 text-ink'
                                  : 'border-line bg-bg text-muted'
                              }`}
                            >
                              {out.mlTrainingEligible ? 'Eligible (Verified Meter)' : 'Excluded'}
                            </span>
                          </td>
                          <td className="p-3 space-y-1.5">
                            <div className="text-muted">{out.farmerFeedback || out.notes || '—'}</div>
                            {out.reviewStatus === 'PENDING' && (() => {
                              const outField =
                                fields.find((f) => String(f.id) === String(out.fieldId)) ||
                                (String(currentField?.id) === String(out.fieldId) ? currentField : null);
                              const canReviewAsOwner = Boolean(
                                outField &&
                                  !outField.isDemo &&
                                  (outField.userRole === 'OWNER' ||
                                    (currentUser?.id && outField.farmer_id === currentUser.id))
                              );
                              if (!canReviewAsOwner) {
                                return (
                                  <span className="block font-mono text-[10px] text-muted">
                                    Owner review required
                                  </span>
                                );
                              }
                              return (
                                <div className="flex flex-wrap gap-1.5">
                                  <button
                                    type="button"
                                    disabled={outcomeReviewLoading === out.id}
                                    onClick={() => handleReviewOutcome(out.id, 'APPROVED')}
                                    className="rounded-pill bg-sage px-2.5 py-0.5 text-[10px] font-semibold text-white disabled:opacity-50"
                                  >
                                    Approve
                                  </button>
                                  <button
                                    type="button"
                                    disabled={outcomeReviewLoading === out.id}
                                    onClick={() => handleReviewOutcome(out.id, 'REJECTED')}
                                    className="rounded-pill border border-red-200 px-2.5 py-0.5 text-[10px] font-semibold text-red-700 disabled:opacity-50"
                                  >
                                    Reject
                                  </button>
                                </div>
                              );
                            })()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}

        {/* View 8: Reports & Analytics (PDF & Word Export with Live Demo Preview) */}
        {activeNav === 'reports' && (
          <div className="space-y-6">
            <div>
              <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                SEASONAL SUMMARY &amp; AUDIT EXPORT
              </span>
              <h2 className="font-display text-3xl font-semibold text-ink">
                {t.nav_reports} &mdash; {currentField?.name}
              </h2>
            </div>

            {/* Interactive Live Demo Preview Card & PDF/Word Export Toolbar */}
            <ReportPreviewCard
              fieldId={selectedFieldId}
              fieldName={currentField?.name}
              farmerName={currentUser?.name || 'Farmer Sethu'}
              cropType={currentField?.crop_type || 'Sugarcane'}
              cropStage={currentField?.crop_stage || 'Grand Growth'}
              soilType={currentField?.soil_type || 'Clay Loam'}
              areaAcres={Number(currentField?.area_acres) || 4.5}
            />
          </div>
        )}

        {/* View 9: Settings (Section 7 & 8: Language is first-class, account/preferences) */}
        {activeNav === 'settings' && (
          <div className="space-y-8">
            <div>
              <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
                CONFIGURATION &amp; PREFERENCES
              </span>
              <h2 className="font-display text-3xl font-semibold text-ink">
                {t.settings_title}
              </h2>
              <p className="text-xs text-muted mt-1">
                {t.settings_sub}
              </p>
            </div>

            {/* Language Selection: Section 7 First-Class Requirement */}
            <div className="border border-line rounded-panel p-6 space-y-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-ink">
                  {t.settings_lang_label}
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  {t.settings_lang_desc}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => changeLanguage('en')}
                  className={`p-4 rounded-panel border text-left transition-colors ${
                    currentLang === 'en'
                      ? 'border-ink bg-ink text-on-dark'
                      : 'border-line hover:border-muted text-ink'
                  }`}
                >
                  <div className="font-display text-lg font-semibold">English</div>
                  <div className={`text-xs mt-1 ${currentLang === 'en' ? 'text-sage-light' : 'text-muted'}`}>
                    Primary technical &amp; agronomic vocabulary
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => changeLanguage('hi')}
                  className={`p-4 rounded-panel border text-left transition-colors ${
                    currentLang === 'hi'
                      ? 'border-ink bg-ink text-on-dark'
                      : 'border-line hover:border-muted text-ink'
                  }`}
                >
                  <div className="font-display text-lg font-semibold">हिंदी (Hindi)</div>
                  <div className={`text-xs mt-1 ${currentLang === 'hi' ? 'text-sage-light' : 'text-muted'}`}>
                    भारतीय किसानों के लिए पूर्ण अनुवाद
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => changeLanguage('kn')}
                  className={`p-4 rounded-panel border text-left transition-colors ${
                    currentLang === 'kn'
                      ? 'border-ink bg-ink text-on-dark'
                      : 'border-line hover:border-muted text-ink'
                  }`}
                >
                  <div className="font-display text-lg font-semibold">ಕನ್ನಡ (Kannada)</div>
                  <div className={`text-xs mt-1 ${currentLang === 'kn' ? 'text-sage-light' : 'text-muted'}`}>
                    ಕರ್ನಾಟಕದ ರೈತರಿಗಾಗಿ ಪೂರ್ಣ ಭಾಷಾಂತರ
                  </div>
                </button>
              </div>
            </div>

            {/* Read Responses Aloud (Voice Output & Accessibility Preferences) */}
            <div className="border border-line rounded-panel p-6 space-y-4">
              <div>
                <h3 className="font-display text-lg font-semibold text-ink flex items-center gap-2">
                  <span>🔊</span>
                  <span>
                    {currentLang === 'hi'
                      ? 'उत्तर बोलकर सुनाएं (Read Responses Aloud)'
                      : currentLang === 'kn'
                      ? 'ಉತ್ತರವನ್ನು ಧ್ವನಿಯಲ್ಲಿ ಕೇಳಿಸಿ (Read Responses Aloud)'
                      : 'Read Responses Aloud (Voice Output)'}
                  </span>
                </h3>
                <p className="text-xs text-muted mt-0.5">
                  {currentLang === 'hi'
                    ? 'सस्यम एआई कोपायलट उत्तरों को हिंदी, कन्नड़ या अंग्रेजी में बोलकर सुनाने का विकल्प।'
                    : currentLang === 'kn'
                    ? 'ಸಸ್ಯಮ್ ಎಐ ಕೋಪೈಲಟ್ ಪ್ರತಿಕ್ರಿಯೆಗಳನ್ನು ಕನ್ನಡ, ಹಿಂದಿ ಅಥವಾ ಇಂಗ್ಲಿಷ್‌ನಲ್ಲಿ ಧ್ವನಿಯ ಮೂಲಕ ಕೇಳುವ ಆಯ್ಕೆ.'
                    : 'Choose how Sarvam AI Indic Speech synthesizes copilot responses aloud.'}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
                <button
                  type="button"
                  onClick={() => handleUpdateTtsMode('ALWAYS')}
                  className={`p-4 rounded-panel border text-left transition-all ${
                    ttsMode === 'ALWAYS'
                      ? 'border-ink bg-ink text-on-dark shadow-sm'
                      : 'border-line hover:border-muted text-ink'
                  }`}
                >
                  <div className="font-display text-sm font-semibold flex items-center justify-between">
                    <span>
                      {currentLang === 'hi' ? 'हमेशा बोलें' : currentLang === 'kn' ? 'ಯಾವಾಗಲೂ' : 'Always'}
                    </span>
                    {ttsMode === 'ALWAYS' && <span className="text-xs text-emerald-400">✓</span>}
                  </div>
                  <div className={`text-xs mt-1 ${ttsMode === 'ALWAYS' ? 'text-sage-light' : 'text-muted'}`}>
                    {currentLang === 'hi'
                      ? 'हर उत्तर को स्वतः बोलकर सुनाएं'
                      : currentLang === 'kn'
                      ? 'ಪ್ರತಿಯೊಂದು ಉತ್ತರವನ್ನು ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಕೇಳಿಸಿ'
                      : 'Read every response aloud automatically'}
                  </div>
                </button>

                <button
                  type="button"
                  onClick={() => handleUpdateTtsMode('VOICE_ONLY')}
                  className={`p-4 rounded-panel border text-left transition-all relative ${
                    ttsMode === 'VOICE_ONLY'
                      ? 'border-ink bg-ink text-on-dark shadow-sm'
                      : 'border-line hover:border-muted text-ink'
                  }`}
                >
                  <div className="font-display text-sm font-semibold flex items-center justify-between">
                    <span>
                      {currentLang === 'hi' ? 'केवल आवाज़ इनपुट के बाद' : currentLang === 'kn' ? 'ಧ್ವನಿ ಇನ್‌ಪುಟ್ ನಂತರ ಮಾತ್ರ' : 'After Voice Input Only'}
                    </span>
                    {ttsMode === 'VOICE_ONLY' && <span className="text-xs text-emerald-400">✓</span>}
                  </div>
                  <div className={`text-xs mt-1 ${ttsMode === 'VOICE_ONLY' ? 'text-sage-light' : 'text-muted'}`}>
                    {currentLang === 'hi'
                      ? 'आवाज़ में पूछने पर बोलकर उत्तर दें; टाइप करने पर स्पीकर बटन दबाने की प्रतीक्षा करें (अनुशंसित)'
                      : currentLang === 'kn'
                      ? 'ಧ್ವನಿಯ ಮೂಲಕ ಕೇಳಿದಾಗ ಮಾತ್ರ ಆಟೋ-ಪ್ಲೇ; ಟೈಪ್ ಮಾಡಿದಾಗ ಸ್ಪೀಕರ್ ಬಟನ್ ಕ್ಲಿಕ್ ಮಾಡಲು ಕಾಯಿರಿ (ಶಿಫಾರಸು)'
                      : 'Auto-play after speaking; wait for tap when typing (Recommended)'}
                  </div>
                  <span className="absolute top-2 right-2 text-[9px] font-mono px-1.5 py-0.2 rounded bg-sage/20 text-sage font-bold">
                    DEFAULT
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => handleUpdateTtsMode('NEVER')}
                  className={`p-4 rounded-panel border text-left transition-all ${
                    ttsMode === 'NEVER'
                      ? 'border-ink bg-ink text-on-dark shadow-sm'
                      : 'border-line hover:border-muted text-ink'
                  }`}
                >
                  <div className="font-display text-sm font-semibold flex items-center justify-between">
                    <span>
                      {currentLang === 'hi' ? 'कभी नहीं' : currentLang === 'kn' ? 'ಎಂದಿಗೂ ಬೇಡ' : 'Never'}
                    </span>
                    {ttsMode === 'NEVER' && <span className="text-xs text-emerald-400">✓</span>}
                  </div>
                  <div className={`text-xs mt-1 ${ttsMode === 'NEVER' ? 'text-sage-light' : 'text-muted'}`}>
                    {currentLang === 'hi'
                      ? 'स्वतः ऑडियो न चलाएं; केवल स्पीकर बटन दबाने पर सुनें'
                      : currentLang === 'kn'
                      ? 'ಸ್ವಯಂ ಆಡಿಯೋ ಪ್ಲೇ ಮಾಡಬೇಡಿ; ಸ್ಪೀಕರ್ ಬಟನ್ ಒತ್ತಿದಾಗ ಮಾತ್ರ ಕೇಳಿ'
                      : 'Never auto-play; play only when tapping the speaker icon'}
                  </div>
                </button>
              </div>
            </div>

            {/* Farmer Profile Settings */}
            <div className="border border-line rounded-panel p-6 space-y-4">
              <h3 className="font-display text-lg font-semibold text-ink">
                {t.settings_profile_title}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div>
                  <span className="text-muted block uppercase text-[11px] mb-1">Farmer Name</span>
                  <input
                    type="text"
                    disabled
                    value={currentField?.farmer_name || currentUser?.name || 'Sethu Raman'}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 bg-ink/5 text-ink outline-none"
                  />
                </div>
                <div>
                  <span className="text-muted block uppercase text-[11px] mb-1">Phone Number</span>
                  <input
                    type="text"
                    disabled
                    value={currentField?.farmer_phone || currentUser?.phone || '+919876543210'}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 bg-ink/5 text-ink outline-none font-mono"
                  />
                </div>
              </div>
            </div>

            {/* Alert Condition Defaults & Field Overrides */}
            <AlertConfigCard fields={fields} onToast={showToast} />

            {/* Account and field-scoped notification templates */}
            <NotificationTemplateManager onToast={showToast} />

            {/* Administrator-only custom SMS composer (locked to ADMIN_TEST_PHONE) */}
            <AdminCustomSmsComposer onToast={showToast} />

            {/* Unified SMS & Email Alert Preferences (Twilio & SendGrid) */}
            <ChannelPreferencesCard fields={fields} onToast={showToast} />

            {/* Browser Web Push Notifications */}
            <WebPushSettingsCard onToast={showToast} />

            {/* Shared Field Access & Collaborator RBAC (Team Management) */}
            <TeamAccessManager fields={fields} />

            {/* Ingestion & Telemetry SLAs */}
            <div className="border border-line rounded-panel p-6 space-y-4">
              <h3 className="font-display text-lg font-semibold text-ink">
                {t.settings_telemetry_title}
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
                <div>
                  <span className="text-muted block uppercase text-[11px] mb-1">Stale Reading SLA</span>
                  <div className="font-medium text-ink">15 minutes threshold</div>
                </div>
                <div>
                  <span className="text-muted block uppercase text-[11px] mb-1">Outlier Rejection</span>
                  <div className="font-medium text-ink">&gt; 20% statistical jump</div>
                </div>
                <div>
                  <span className="text-muted block uppercase text-[11px] mb-1">Physical Bounds</span>
                  <div className="font-medium text-ink">0.0% – 100.0% moisture</div>
                </div>
              </div>
            </div>
          </div>
        )}
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Field Registration Modal Dialog (Restyled with Section 5.6 & pill buttons) */}
      {isRegisterOpen && (
        <div className="fixed inset-0 z-50 bg-surface-dark/40 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-bg border border-line rounded-panel max-w-2xl max-h-[90vh] overflow-y-auto w-full p-8 shadow-lg">
            <div className="flex items-center justify-between pb-4 border-b border-line">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block">
                  {t.field_id}
                </span>
                <h3 className="font-display text-2xl font-semibold text-ink">
                  {t.action_register_field}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsRegisterOpen(false)}
                className="text-muted hover:text-ink text-lg p-1"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleRegisterField} className="space-y-4 mt-6">
              <div>
                <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                  {t.modal_field_name} *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Plot Delta - Wheat"
                  value={regForm.name}
                  onChange={(e) => setRegForm({ ...regForm, name: e.target.value })}
                  className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink placeholder-muted/50 focus:outline-none focus:border-ink transition-colors"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_sensor_id} *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. SNS-F4-004"
                    value={regForm.sensorId}
                    onChange={(e) => setRegForm({ ...regForm, sensorId: e.target.value.toUpperCase() })}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink font-mono uppercase placeholder-muted/50 focus:outline-none focus:border-ink transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_area} *
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    required
                    value={regForm.areaAcres}
                    onChange={(e) => {
                      setRegForm({ ...regForm, areaAcres: e.target.value });
                      resetRegMethodState();
                    }}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink placeholder-muted/50 focus:outline-none focus:border-ink transition-colors"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_crop_type} *
                  </label>
                  <select
                    value={regForm.cropType}
                    onChange={(e) => {
                      setRegForm({ ...regForm, cropType: e.target.value });
                      resetRegMethodState();
                    }}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink focus:outline-none focus:border-ink transition-colors cursor-pointer"
                  >
                    {['Sugarcane', 'Cotton', 'Paddy', 'Wheat', 'Maize', 'Groundnut', 'Soybean', 'Tomato'].map((c) => (
                      <option key={c} value={c}>{translateCrop(c, currentLang)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_crop_stage} *
                  </label>
                  <select
                    value={regForm.cropStage}
                    onChange={(e) => {
                      setRegForm({ ...regForm, cropStage: e.target.value });
                      resetRegMethodState();
                    }}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink focus:outline-none focus:border-ink transition-colors cursor-pointer"
                  >
                    {['Initial', 'Development', 'Mid-season', 'Late-season'].map((s) => (
                      <option key={s} value={s}>{translateStage(s, currentLang)}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_soil_type} *
                  </label>
                  <select
                    value={regForm.soilType}
                    onChange={(e) => {
                      setRegForm({ ...regForm, soilType: e.target.value });
                      resetRegMethodState();
                    }}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink focus:outline-none focus:border-ink transition-colors cursor-pointer"
                  >
                    {['Sandy', 'Sandy Loam', 'Loamy', 'Clay Loam', 'Clay', 'Black Soil'].map((sl) => (
                      <option key={sl} value={sl}>{translateSoil(sl, currentLang)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_lat} *
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={regForm.latitude}
                    onChange={(e) => {
                      setRegForm({ ...regForm, latitude: e.target.value });
                      resetRegMethodState();
                    }}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink placeholder-muted/50 focus:outline-none focus:border-ink transition-colors"
                  />
                </div>
                <div>
                  <label className="block text-[13px] font-medium text-muted uppercase tracking-[0.08em] mb-1.5">
                    {t.modal_lon} *
                  </label>
                  <input
                    type="number"
                    step="0.0001"
                    required
                    value={regForm.longitude}
                    onChange={(e) => {
                      setRegForm({ ...regForm, longitude: e.target.value });
                      resetRegMethodState();
                    }}
                    className="w-full border border-line rounded-[10px] px-4 py-3 text-[15px] bg-transparent text-ink placeholder-muted/50 focus:outline-none focus:border-ink transition-colors"
                  />
                </div>
              </div>

              <IrrigationMethodPanel
                state={regRecState}
                recommendation={regRecommendation}
                errorMessage={regMethodError}
                selectedMethod={regSelectedMethod}
                confirmed={regMethodConfirmed}
                onRequestRecommendation={handleFetchRegRecommendation}
                onSelectMethod={(methodId) => {
                  setRegSelectedMethod(methodId);
                  setRegMethodConfirmed(false);
                }}
                onToggleConfirm={(next) => setRegMethodConfirmed(next)}
              />

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-line">
                <span className="text-[11px] text-muted">
                  {regSelectedMethod && !regMethodConfirmed
                    ? 'Selected method is unconfirmed and will save as deferred until confirmed.'
                    : regMethodConfirmed && regSelectedMethod
                      ? 'Selected irrigation method will be saved as confirmed.'
                      : 'You can evaluate and confirm now, or defer to confirm later.'}
                </span>
                <div className="flex items-center gap-3 ml-auto">
                  <button
                    type="button"
                    onClick={() => setIsRegisterOpen(false)}
                    className="border border-ink bg-transparent text-ink rounded-pill px-5 py-2.5 text-sm font-medium hover:bg-ink/5 transition-colors"
                  >
                    {t.action_cancel}
                  </button>
                  <button
                    type="submit"
                    disabled={actionLoading === 'register'}
                    className="bg-ink text-on-dark rounded-pill px-6 py-2.5 text-sm font-medium hover:opacity-90 transition-opacity disabled:opacity-50"
                  >
                    {actionLoading === 'register' ? t.modal_creating : t.action_register_field}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Existing Field Edit & Irrigation Method Modal */}
      {editingField && (
        <div className="fixed inset-0 z-50 bg-surface-dark/40 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-bg border border-line rounded-panel max-w-2xl max-h-[90vh] overflow-y-auto w-full p-8 shadow-lg space-y-5">
            <div className="flex items-center justify-between pb-4 border-b border-line">
              <div>
                <span className="text-xs uppercase tracking-[0.08em] font-mono text-muted block">
                  {editingField.id}
                </span>
                <h3 className="font-display text-2xl font-semibold text-ink">
                  Edit Field &amp; Irrigation Method
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setEditingField(null)}
                className="text-muted hover:text-ink text-lg p-1"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-muted uppercase tracking-[0.08em] mb-1">
                    {t.modal_field_name}
                  </label>
                  <input
                    type="text"
                    value={editForm.name}
                    onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 text-sm bg-transparent text-ink focus:outline-none focus:border-ink"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-muted uppercase tracking-[0.08em] mb-1">
                    {t.modal_area}
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    value={editForm.areaAcres}
                    onChange={(e) => {
                      setEditForm({ ...editForm, areaAcres: e.target.value });
                      setEditRecommendation(null);
                      setEditRecContext(null);
                      setEditRecState('idle');
                      setEditMethodConfirmed(false);
                    }}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 text-sm bg-transparent text-ink focus:outline-none focus:border-ink"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-muted uppercase tracking-[0.08em] mb-1">
                    {t.modal_crop_type}
                  </label>
                  <select
                    value={editForm.cropType}
                    onChange={(e) => {
                      setEditForm({ ...editForm, cropType: e.target.value });
                      setEditRecommendation(null);
                      setEditRecContext(null);
                      setEditRecState('idle');
                      setEditMethodConfirmed(false);
                    }}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 text-sm bg-transparent text-ink focus:outline-none focus:border-ink cursor-pointer"
                  >
                    {['Sugarcane', 'Cotton', 'Paddy', 'Wheat', 'Maize', 'Groundnut', 'Soybean', 'Tomato'].map((c) => (
                      <option key={c} value={c}>{translateCrop(c, currentLang)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-muted uppercase tracking-[0.08em] mb-1">
                    {t.modal_crop_stage}
                  </label>
                  <select
                    value={editForm.cropStage}
                    onChange={(e) => {
                      setEditForm({ ...editForm, cropStage: e.target.value });
                      setEditRecommendation(null);
                      setEditRecContext(null);
                      setEditRecState('idle');
                      setEditMethodConfirmed(false);
                    }}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 text-sm bg-transparent text-ink focus:outline-none focus:border-ink cursor-pointer"
                  >
                    {['Initial', 'Development', 'Mid-season', 'Late-season'].map((s) => (
                      <option key={s} value={s}>{translateStage(s, currentLang)}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-muted uppercase tracking-[0.08em] mb-1">
                    {t.modal_soil_type}
                  </label>
                  <select
                    value={editForm.soilType}
                    onChange={(e) => {
                      setEditForm({ ...editForm, soilType: e.target.value });
                      setEditRecommendation(null);
                      setEditRecContext(null);
                      setEditRecState('idle');
                      setEditMethodConfirmed(false);
                    }}
                    className="w-full border border-line rounded-[10px] px-3.5 py-2.5 text-sm bg-transparent text-ink focus:outline-none focus:border-ink cursor-pointer"
                  >
                    {['Sandy', 'Sandy Loam', 'Loamy', 'Clay Loam', 'Clay', 'Black Soil'].map((sl) => (
                      <option key={sl} value={sl}>{translateSoil(sl, currentLang)}</option>
                    ))}
                  </select>
                </div>
              </div>

              <IrrigationMethodPanel
                state={editRecState}
                recommendation={editRecommendation}
                errorMessage={editMethodError}
                selectedMethod={editSelectedMethod}
                confirmed={editMethodConfirmed}
                existingConfirmedMethod={
                  editingField.irrigation_method_confirmed ? editingField.irrigation_method : null
                }
                existingRecommendedMethod={editingField.irrigation_method_recommendation || null}
                existingSource={editingField.irrigation_method_source || null}
                outdatedNotice={
                  editOutdatedNotice ||
                  editForm.cropType !== editingField.crop_type ||
                  editForm.cropStage !== editingField.crop_stage ||
                  editForm.soilType !== editingField.soil_type ||
                  Math.abs(parseFloat(editForm.areaAcres || '0') - Number(editingField.area_acres || 0)) > 0.01
                }
                compactHeaderNote="Refreshing the recommendation evaluates your current edits without altering the stored confirmed method until you explicitly confirm."
                onRequestRecommendation={handleFetchEditRecommendation}
                onSelectMethod={(methodId) => {
                  setEditSelectedMethod(methodId);
                  setEditMethodConfirmed(false);
                }}
                onToggleConfirm={(next) => setEditMethodConfirmed(next)}
              />

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-4 border-t border-line">
                <button
                  type="button"
                  onClick={() => setEditingField(null)}
                  disabled={editSaving}
                  className="border border-ink bg-transparent text-ink rounded-pill px-4 py-2 text-xs font-medium hover:bg-ink/5 transition-colors"
                >
                  {t.action_cancel}
                </button>
                <button
                  type="button"
                  onClick={() => handleSaveFieldEdit('details_only')}
                  disabled={editSaving}
                  className="border border-line bg-surface text-ink rounded-pill px-4 py-2 text-xs font-medium hover:border-ink transition-colors disabled:opacity-50"
                >
                  {editSaving ? 'Saving…' : 'Save Field Details Only'}
                </button>
                {editRecommendation && !editMethodConfirmed && (
                  <button
                    type="button"
                    onClick={() => handleSaveFieldEdit('recommendation_only')}
                    disabled={editSaving}
                    className="border border-sage/60 bg-sage/10 text-ink rounded-pill px-4 py-2 text-xs font-medium hover:bg-sage/20 transition-colors disabled:opacity-50"
                  >
                    Save Recommendation (Unconfirmed)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleSaveFieldEdit('confirm_method')}
                  disabled={editSaving || !editSelectedMethod || !editMethodConfirmed}
                  className="bg-ink text-on-dark rounded-pill px-5 py-2 text-xs font-medium hover:opacity-90 transition-opacity disabled:opacity-40"
                >
                  {editSaving ? 'Saving…' : 'Confirm Irrigation Method'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Soft-Decommission Confirmation Modal */}
      {decommissionModalField && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/50 backdrop-blur-xs">
          <div className="bg-bg border border-line rounded-panel max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center gap-2.5 text-rose-700">
              <svg className="w-5 h-5 stroke-[2] flex-shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                <circle cx="12" cy="12" r="10" />
                <line x1="12" y1="8" x2="12" y2="12" />
                <line x1="12" y1="16" x2="12.01" y2="16" />
              </svg>
              <h3 className="font-display text-base font-bold text-ink">
                Decommission {decommissionModalField.name}?
              </h3>
            </div>

            <p className="text-xs text-stone-600 leading-relaxed font-sans">
              Removing <strong>{decommissionModalField.name}</strong> will stop sensor monitoring and irrigation scheduling for this field. The assigned sensor ({decommissionModalField.sensor_id || 'SNS'}) will be unassigned and pending schedules cancelled. Past telemetry history and reports stay available. Continue?
            </p>

            <div className="flex items-center justify-end gap-3 pt-3 border-t border-line">
              <button
                type="button"
                onClick={() => setDecommissionModalField(null)}
                className="px-4 py-1.5 rounded-pill text-xs font-semibold border border-line bg-surface hover:bg-stone-100 text-ink transition-colors"
              >
                {t.action_cancel || 'Cancel'}
              </button>
              <button
                type="button"
                onClick={handleConfirmDecommission}
                className="px-4 py-1.5 rounded-pill text-xs font-semibold bg-rose-700 hover:bg-rose-800 text-white transition-colors shadow-xs"
              >
                Confirm Decommission
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Sliding Side Bar Drawer for ML Irrigation Prediction */}
      {isMlSidebarOpen && (
        <>
          {/* Backdrop Overlay */}
          <div
            onClick={() => setIsMlSidebarOpen(false)}
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs transition-opacity"
          />

          {/* Side Bar Panel */}
          <aside className="fixed top-0 right-0 z-50 h-full w-full sm:w-[500px] xl:w-[560px] bg-bg border-l border-line shadow-2xl p-6 overflow-y-auto custom-scroll animate-slideLeft">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-line">
              <div className="flex items-center gap-2">
                <span className="text-xl">🤖</span>
                <span className="font-display text-lg font-bold text-ink">
                  {t.nav_ml_prediction || 'ML Irrigation Advisor'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setIsMlSidebarOpen(false)}
                className="w-8 h-8 rounded-pill border border-line flex items-center justify-center text-muted hover:text-ink hover:border-ink transition-colors text-sm font-semibold"
                title={t.ml_drawer_close || 'Close Sidebar'}
              >
                ✕
              </button>
            </div>

            {renderMlPredictionContent(true)}
          </aside>
        </>
      )}

      {/* Sliding Side Bar Drawer for Dedicated AI Agritech Copilot Chatbot */}
      {isChatSidebarOpen && (
        <>
          {/* Backdrop Overlay */}
          <div
            onClick={() => setIsChatSidebarOpen(false)}
            className="fixed inset-0 z-40 bg-black/40 backdrop-blur-xs transition-opacity"
          />

          {/* Side Bar Panel */}
          <aside className="fixed top-0 right-0 z-50 h-full w-full sm:w-[500px] xl:w-[580px] bg-bg border-l border-line shadow-2xl overflow-hidden flex flex-col animate-slideLeft">
            <PredictionChatbot
              prediction={mlPredictionResult}
              activeField={currentField}
              fields={fields}
              lang={currentLang}
              isDrawer={true}
              onClose={() => setIsChatSidebarOpen(false)}
              onLanguageChange={changeLanguage}
              onScheduleUpdated={fetchSchedules}
              onFieldSelect={(id) => handleSelectField(id)}
              onFieldCreated={fetchFields}
            />
          </aside>
        </>
      )}

      {/* Bulk Import Fields CSV Modal */}
      <BulkImportModal
        isOpen={isBulkImportOpen}
        onClose={() => setIsBulkImportOpen(false)}
        onImportComplete={() => {
          fetchFields();
          showToast('Bulk import finished. Field inventory refreshed.', 'success');
        }}
      />

      {/* Contextual PWA Install Prompt Banner */}
      <PwaInstallPrompt />
      <PushNotificationCenter
        farmerId={currentUser?.id ? String(currentUser.id) : null}
        onOpenSettings={() => setActiveNav('settings')}
      />
    </div>
  );
}