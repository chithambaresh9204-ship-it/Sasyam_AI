'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  estimateSmsSegments,
  SUPPORTED_TEMPLATE_LANGUAGES,
  TEMPLATE_LANGUAGE_LABELS,
  type SmsSegmentationEstimate,
} from '@/lib/notifications/language';
import type { NotificationTemplateLanguage } from '@/lib/db/types';

type Channel = 'SMS' | 'EMAIL' | 'PUSH';
type Scope = 'ACCOUNT' | 'FIELD';

interface TemplateField {
  id: string;
  name: string;
  role: 'OWNER' | 'MANAGER' | 'VIEWER';
  canManage: boolean;
}

interface TemplateItem {
  id: string;
  name: string;
  farmerId: string;
  fieldId: string | null;
  alertType: string;
  channel: Channel;
  language: string;
  subjectTemplate: string | null;
  titleTemplate: string | null;
  bodyTemplate: string;
  enabled: boolean;
  scope: Scope;
  canManage: boolean;
}

interface TemplateMetadata {
  alertTypes: string[];
  channels: Channel[];
  language: string;
  languages?: string[];
  languageLabels?: Record<string, string>;
  variablesByAlertType: Record<string, string[]>;
}

interface TemplateDraft {
  name: string;
  scope: Scope;
  fieldId: string;
  alertType: string;
  channel: Channel;
  language: string;
  subjectTemplate: string;
  titleTemplate: string;
  bodyTemplate: string;
}

interface PreviewResult {
  subject: string | null;
  title: string | null;
  body: string;
  language?: string;
  smsSegments?: SmsSegmentationEstimate | null;
  htmlEscapedBody: string | null;
}

const DEFAULT_SMS_TEMPLATES: Record<string, Record<string, string>> = {
  LOW_SOIL_MOISTURE_CRITICAL: {
    en: 'Sasyam Alert: {{field_name}} ({{crop_name}}) soil moisture is critical at {{moisture}}% (threshold {{threshold}}%). Irrigate promptly.',
    ta: 'Sasyam எச்சரிக்கை: {{field_name}} ({{crop_name}}) மண் ஈரப்பதம் {{moisture}}% ஆக குறைந்துள்ளது (வரம்பு {{threshold}}%). உடனே நீர்ப்பாசனம் செய்யவும்.',
    hi: 'Sasyam चेतावनी: {{field_name}} ({{crop_name}}) की मिट्टी में नमी {{moisture}}% है (सीमा {{threshold}}%)। कृपया तुरंत सिंचाई करें।',
    kn: 'Sasyam ಎಚ್ಚರಿಕೆ: {{field_name}} ({{crop_name}}) ಮಣ್ಣಿನ ತೇವಾಂಶ {{moisture}}% ಗೆ ಇಳಿದಿದೆ (ಮಿತಿ {{threshold}}%). ತಕ್ಷಣ ನೀರಾವರಿ ಮಾಡಿ.',
  },
  LOW_SOIL_MOISTURE_WARNING: {
    en: 'Sasyam Notice: {{field_name}} soil moisture is {{moisture}}% (warning threshold {{threshold}}%). Plan irrigation.',
    ta: 'Sasyam தகவல்: {{field_name}} மண் ஈரப்பதம் {{moisture}}% (எச்சரிக்கை {{threshold}}%). நீர்ப்பாசனத்தை திட்டமிடவும்.',
    hi: 'Sasyam सूचना: {{field_name}} की मिट्टी में नमी {{moisture}}% है (चेतावनी सीमा {{threshold}}%)। सिंचाई की योजना बनाएं।',
    kn: 'Sasyam ಸೂಚನೆ: {{field_name}} ಮಣ್ಣಿನ ತೇವಾಂಶ {{moisture}}% ಆಗಿದೆ (ಎಚ್ಚರಿಕೆ ಮಿತಿ {{threshold}}%). ನೀರಾವರಿ ಯೋಜಿಸಿ.',
  },
  EXCESSIVE_SOIL_MOISTURE: {
    en: 'Sasyam Alert: {{field_name}} soil moisture is excessive at {{moisture}}% (limit {{threshold}}%). Pause irrigation and check drainage.',
    ta: 'Sasyam எச்சரிக்கை: {{field_name}} மண் ஈரப்பதம் அதிகமாக {{moisture}}% உள்ளது (வரம்பு {{threshold}}%). நீர்ப்பாசனத்தை நிறுத்தவும்.',
    hi: 'Sasyam चेतावनी: {{field_name}} में नमी अधिक {{moisture}}% है (सीमा {{threshold}}%)। सिंचाई रोकें और जल निकासी जांचें।',
    kn: 'Sasyam ಎಚ್ಚರಿಕೆ: {{field_name}} ಮಣ್ಣಿನ ತೇವಾಂಶ ಅಧಿಕ {{moisture}}% ಇದೆ (ಮಿತಿ {{threshold}}%). ನೀರಾವರಿ ನಿಲ್ಲಿಸಿ.',
  },
  SENSOR_OFFLINE: {
    en: 'Sasyam Alert: Sensor {{sensor_name}} ({{sensor_id}}) on {{field_name}} is offline since {{last_reading_time}}.',
    ta: 'Sasyam எச்சரிக்கை: {{field_name}} சென்சார் {{sensor_name}} ({{sensor_id}}) {{last_reading_time}} முதல் ஆஃப்லைனில் உள்ளது.',
    hi: 'Sasyam चेतावनी: {{field_name}} का सेंसर {{sensor_name}} ({{sensor_id}}) {{last_reading_time}} से ऑफ़लाइन है।',
    kn: 'Sasyam ಎಚ್ಚರಿಕೆ: {{field_name}} ಸೆನ್ಸರ್ {{sensor_name}} ({{sensor_id}}) {{last_reading_time}} ರಿಂದ ಆಫ್‌ಲೈನ್ ಆಗಿದೆ.',
  },
  IRRIGATION_SCHEDULE_DELAY: {
    en: 'Sasyam Alert: Scheduled irrigation for {{field_name}} at {{scheduled_time}} is delayed.',
    ta: 'Sasyam எச்சரிக்கை: {{field_name}} வயலில் {{scheduled_time}} மணிக்கு திட்டமிட்ட நீர்ப்பாசனம் தாமதமாகியுள்ளது.',
    hi: 'Sasyam चेतावनी: {{field_name}} के लिए {{scheduled_time}} की निर्धारित सिंचाई में देरी हुई है।',
    kn: 'Sasyam ಎಚ್ಚರಿಕೆ: {{field_name}} ಗೆ {{scheduled_time}} ಕ್ಕೆ ನಿಗದಿತ ನೀರಾವರಿ ವಿಳಂಬವಾಗಿದೆ.',
  },
  IRRIGATION_EXECUTION_FAILURE: {
    en: 'Sasyam Alert: Irrigation execution on {{field_name}} reported status {{irrigation_status}} at {{alert_time}}.',
    ta: 'Sasyam எச்சரிக்கை: {{field_name}} நீர்ப்பாசன செயல்பாடு {{alert_time}} அன்று {{irrigation_status}} நிலையில் தடைபட்டுள்ளது.',
    hi: 'Sasyam चेतावनी: {{field_name}} पर सिंचाई {{alert_time}} को {{irrigation_status}} स्थिति पर रुक गई।',
    kn: 'Sasyam ಎಚ್ಚರಿಕೆ: {{field_name}} ನೀರಾವರಿ {{alert_time}} ರಂದು {{irrigation_status}} ಸ್ಥಿತಿಯಲ್ಲಿ ವಿಫಲವಾಗಿದೆ.',
  },
};

interface NotificationTemplateManagerProps {
  onToast?: (message: string, type: 'success' | 'info' | 'error') => void;
}

function emptyDraft(
  metadata: TemplateMetadata | null,
  fields: TemplateField[],
  canManageAccount: boolean
): TemplateDraft {
  return {
    name: '',
    scope: canManageAccount ? 'ACCOUNT' : 'FIELD',
    fieldId: fields.find((field) => field.canManage)?.id || '',
    alertType: metadata?.alertTypes[0] || '',
    channel: 'SMS',
    language: 'en',
    subjectTemplate: '',
    titleTemplate: '',
    bodyTemplate: '',
  };
}

function responseError(payload: any, fallback: string): string {
  if (Array.isArray(payload?.errors) && payload.errors.length > 0) {
    return payload.errors.join(' ');
  }
  return typeof payload?.error === 'string' ? payload.error : fallback;
}

export default function NotificationTemplateManager({
  onToast,
}: NotificationTemplateManagerProps) {
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [fields, setFields] = useState<TemplateField[]>([]);
  const [metadata, setMetadata] = useState<TemplateMetadata | null>(null);
  const [canManageAccount, setCanManageAccount] = useState(false);
  const [draft, setDraft] = useState<TemplateDraft>(() => emptyDraft(null, [], false));
  const [editingId, setEditingId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [savedPreview, setSavedPreview] = useState<{ id: string; result: PreviewResult } | null>(null);
  const [validatedDraft, setValidatedDraft] = useState<string | null>(null);
  const [activeEditor, setActiveEditor] = useState<'subjectTemplate' | 'titleTemplate' | 'bodyTemplate'>(
    'bodyTemplate'
  );
  const [busyTemplateId, setBusyTemplateId] = useState<string | null>(null);
  const subjectRef = useRef<HTMLTextAreaElement | null>(null);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);

  const notify = useCallback(
    (message: string, type: 'success' | 'info' | 'error') => onToast?.(message, type),
    [onToast]
  );

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetch('/api/notification-templates', { cache: 'no-store' });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(responseError(payload, 'Could not load notification templates.'));
      }
      setTemplates(payload.templates || []);
      setFields(payload.fields || []);
      setMetadata(payload.metadata || null);
      setCanManageAccount(Boolean(payload.permissions?.canManageAccount));
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not load notification templates.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadTemplates();
  }, [loadTemplates]);

  const editableFields = useMemo(() => fields.filter((field) => field.canManage), [fields]);
  const availableVariables = metadata?.variablesByAlertType[draft.alertType] || [];
  const draftSignature = JSON.stringify(draft);
  const isDraftValidated = validatedDraft === draftSignature;

  const resetDraft = useCallback(() => {
    setDraft(emptyDraft(metadata, fields, canManageAccount));
    setEditingId(null);
    setPreview(null);
    setValidatedDraft(null);
    setErrorMessage(null);
  }, [canManageAccount, fields, metadata]);

  const openNewForm = () => {
    resetDraft();
    setSavedPreview(null);
    setFormOpen(true);
  };

  const updateDraft = <K extends keyof TemplateDraft>(key: K, value: TemplateDraft[K]) => {
    setDraft((current) => ({ ...current, [key]: value }));
    if (key === 'channel') setActiveEditor('bodyTemplate');
    setPreview(null);
    setValidatedDraft(null);
    setErrorMessage(null);
  };

  const beginEdit = (template: TemplateItem) => {
    setDraft({
      name: template.name,
      scope: template.scope,
      fieldId: template.fieldId || '',
      alertType: template.alertType,
      channel: template.channel,
      language: template.language,
      subjectTemplate: template.subjectTemplate || '',
      titleTemplate: template.titleTemplate || '',
      bodyTemplate: template.bodyTemplate,
    });
    setEditingId(template.id);
    setPreview(null);
    setValidatedDraft(null);
    setSavedPreview(null);
    setErrorMessage(null);
    setFormOpen(true);
  };

  const previewDraft = async () => {
    setPreviewing(true);
    setErrorMessage(null);
    setPreview(null);
    setValidatedDraft(null);
    try {
      const response = await fetch('/api/notification-templates/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...draft,
          fieldId: draft.scope === 'FIELD' ? draft.fieldId : null,
          subjectTemplate: draft.channel === 'EMAIL' ? draft.subjectTemplate : null,
          titleTemplate: draft.channel === 'PUSH' ? draft.titleTemplate : null,
        }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(responseError(payload, 'Template validation failed.'));
      }
      setPreview(payload.preview);
      setValidatedDraft(draftSignature);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Template validation failed.');
    } finally {
      setPreviewing(false);
    }
  };

  const saveDraft = async () => {
    if (!isDraftValidated) {
      setErrorMessage('Validate and preview the current template before saving.');
      return;
    }
    setSaving(true);
    setErrorMessage(null);
    try {
      const response = await fetch(
        editingId ? `/api/notification-templates/${encodeURIComponent(editingId)}` : '/api/notification-templates',
        {
          method: editingId ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(
            editingId
              ? {
                  name: draft.name,
                  subjectTemplate: draft.channel === 'EMAIL' ? draft.subjectTemplate : null,
                  titleTemplate: draft.channel === 'PUSH' ? draft.titleTemplate : null,
                  bodyTemplate: draft.bodyTemplate,
                }
              : {
                  ...draft,
                  fieldId: draft.scope === 'FIELD' ? draft.fieldId : null,
                  subjectTemplate: draft.channel === 'EMAIL' ? draft.subjectTemplate : null,
                  titleTemplate: draft.channel === 'PUSH' ? draft.titleTemplate : null,
                }
          ),
        }
      );
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(responseError(payload, 'Could not save notification template.'));
      }
      setFormOpen(false);
      resetDraft();
      await loadTemplates();
      notify(editingId ? 'Notification template updated.' : 'Notification template created.', 'success');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not save notification template.');
    } finally {
      setSaving(false);
    }
  };

  const previewSavedTemplate = async (template: TemplateItem) => {
    setBusyTemplateId(template.id);
    setErrorMessage(null);
    try {
      const response = await fetch('/api/notification-templates/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ templateId: template.id }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(responseError(payload, 'Could not preview notification template.'));
      }
      setSavedPreview({ id: template.id, result: payload.preview });
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not preview notification template.');
    } finally {
      setBusyTemplateId(null);
    }
  };

  const toggleTemplate = async (template: TemplateItem) => {
    setBusyTemplateId(template.id);
    setErrorMessage(null);
    try {
      const response = await fetch(`/api/notification-templates/${encodeURIComponent(template.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !template.enabled }),
      });
      const payload = await response.json();
      if (!response.ok || !payload.success) {
        throw new Error(responseError(payload, 'Could not update template status.'));
      }
      await loadTemplates();
      notify(template.enabled ? 'Template disabled.' : 'Template enabled.', 'success');
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not update template status.');
    } finally {
      setBusyTemplateId(null);
    }
  };

  const insertVariable = (name: string) => {
    const key = activeEditor;
    const targetRef =
      key === 'subjectTemplate'
        ? subjectRef
        : key === 'titleTemplate'
          ? titleRef
          : bodyRef;
    const input = targetRef.current;
    const value = draft[key];
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    const insertion = `{{${name}}}`;
    const next = `${value.slice(0, start)}${insertion}${value.slice(end)}`;
    updateDraft(key, next);
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(start + insertion.length, start + insertion.length);
    });
  };

  const closeForm = () => {
    setFormOpen(false);
    resetDraft();
  };

  const canCreate = canManageAccount || editableFields.length > 0;
  const selectedTemplateName = savedPreview
    ? templates.find((template) => template.id === savedPreview.id)?.name || 'Notification template'
    : '';
  const activePreview = preview || (savedPreview ? savedPreview.result : null);

  return (
    <section className="border border-line rounded-panel p-6 space-y-5 bg-white">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-4">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink">Notification Templates</h3>
          <p className="text-xs text-muted mt-1 max-w-3xl">
            Customize SMS, Email, and Web Push messages. Placeholders are replaced with trusted alert information during delivery.
          </p>
        </div>
        {canCreate && (
          <button
            type="button"
            onClick={openNewForm}
            className="shrink-0 rounded-pill bg-ink px-4 py-2 text-xs font-semibold text-on-dark hover:bg-ink/90"
          >
            Create template
          </button>
        )}
      </header>

      {errorMessage && (
        <div role="alert" className="rounded-[10px] border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800">
          {errorMessage}
        </div>
      )}

      {loading ? (
        <p className="py-4 text-xs text-muted">Loading notification templates...</p>
      ) : templates.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-line bg-bg/50 p-5 text-xs text-muted">
          No notification templates are available for your account or accessible fields.
        </div>
      ) : (
        <div className="space-y-3">
          {templates.map((template) => {
            const fieldName = fields.find((field) => field.id === template.fieldId)?.name;
            return (
              <article key={template.id} className="rounded-[10px] border border-line p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="font-semibold text-sm text-ink break-words">{template.name}</h4>
                      <span className="rounded-pill border border-line bg-bg px-2 py-0.5 text-[10px] font-medium text-muted">
                        {template.scope}
                      </span>
                      <span className="rounded-pill border border-line bg-bg px-2 py-0.5 text-[10px] font-medium text-muted">
                        {template.channel}
                      </span>
                      <span
                        className={`rounded-pill border px-2 py-0.5 text-[10px] font-medium ${
                          template.enabled
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-stone-200 bg-stone-100 text-stone-600'
                        }`}
                      >
                        {template.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-muted">
                      {template.alertType.replaceAll('_', ' ')}
                      {fieldName ? ` · ${fieldName}` : ''}
                    </p>
                    <p className="mt-2 line-clamp-2 whitespace-pre-wrap break-words text-xs text-ink">
                      {template.channel === 'EMAIL' ? template.subjectTemplate : template.titleTemplate || template.bodyTemplate}
                      {template.channel !== 'SMS' && template.bodyTemplate
                        ? ` — ${template.bodyTemplate}`
                        : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void previewSavedTemplate(template)}
                      disabled={busyTemplateId === template.id}
                      className="rounded-pill border border-line px-3 py-1.5 text-xs text-ink hover:border-sage disabled:opacity-50"
                    >
                      {busyTemplateId === template.id ? 'Working...' : 'Preview'}
                    </button>
                    {template.canManage && (
                      <>
                        <button
                          type="button"
                          onClick={() => beginEdit(template)}
                          className="rounded-pill border border-line px-3 py-1.5 text-xs text-ink hover:border-sage"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void toggleTemplate(template)}
                          disabled={busyTemplateId === template.id}
                          className="rounded-pill border border-line px-3 py-1.5 text-xs text-ink hover:border-sage disabled:opacity-50"
                        >
                          {template.enabled ? 'Disable' : 'Enable'}
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {savedPreview?.id === template.id && (
                  <div className="mt-4 rounded-[10px] border border-sage/30 bg-bg p-4">
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <h5 className="text-xs font-semibold text-ink">Sample preview: {selectedTemplateName}</h5>
                      <button
                        type="button"
                        onClick={() => setSavedPreview(null)}
                        className="text-[11px] text-muted underline"
                      >
                        Close preview
                      </button>
                    </div>
                    <PreviewContent template={template} result={savedPreview.result} />
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {formOpen && (
        <div className="rounded-[12px] border border-line bg-bg/50 p-4 sm:p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h4 className="font-display text-base font-semibold text-ink">
                {editingId ? 'Edit notification template' : 'Create notification template'}
              </h4>
              <p className="mt-1 text-[11px] text-muted">
                Variables are placeholders replaced with actual alert information at delivery time.
              </p>
            </div>
            <button type="button" onClick={closeForm} className="text-xs text-muted underline">
              Close
            </button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <label className="space-y-1 text-xs font-medium text-ink">
              Template name
              <input
                type="text"
                maxLength={96}
                value={draft.name}
                onChange={(event) => updateDraft('name', event.target.value)}
                className="w-full rounded-[8px] border border-line bg-white px-3 py-2 text-xs"
                placeholder="e.g. Critical moisture alert"
              />
            </label>
            <label className="space-y-1 text-xs font-medium text-ink">
              Alert type
              <select
                disabled={Boolean(editingId)}
                value={draft.alertType}
                onChange={(event) => updateDraft('alertType', event.target.value)}
                className="w-full rounded-[8px] border border-line bg-white px-3 py-2 text-xs disabled:opacity-60"
              >
                {(metadata?.alertTypes || []).map((alertType) => (
                  <option key={alertType} value={alertType}>{alertType.replaceAll('_', ' ')}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-medium text-ink">
              Notification channel
              <select
                disabled={Boolean(editingId)}
                value={draft.channel}
                onChange={(event) => updateDraft('channel', event.target.value as Channel)}
                className="w-full rounded-[8px] border border-line bg-white px-3 py-2 text-xs disabled:opacity-60"
              >
                {(metadata?.channels || ['SMS', 'EMAIL', 'PUSH']).map((channel) => (
                  <option key={channel} value={channel}>{channel}</option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-xs font-medium text-ink">
              Language
              <select
                disabled={Boolean(editingId)}
                value={draft.language}
                onChange={(event) => updateDraft('language', event.target.value)}
                className="w-full rounded-[8px] border border-line bg-white px-3 py-2 text-xs disabled:opacity-60"
              >
                {(metadata?.languages || [...SUPPORTED_TEMPLATE_LANGUAGES]).map((lang) => (
                  <option key={lang} value={lang}>
                    {metadata?.languageLabels?.[lang] ||
                      TEMPLATE_LANGUAGE_LABELS[lang as NotificationTemplateLanguage] ||
                      lang.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            {!editingId && (
              <>
                <label className="space-y-1 text-xs font-medium text-ink">
                  Template scope
                  <select
                    value={draft.scope}
                    onChange={(event) => updateDraft('scope', event.target.value as Scope)}
                    className="w-full rounded-[8px] border border-line bg-white px-3 py-2 text-xs"
                  >
                    {canManageAccount && <option value="ACCOUNT">Account</option>}
                    <option value="FIELD">Field</option>
                  </select>
                </label>
                {draft.scope === 'FIELD' && (
                  <label className="space-y-1 text-xs font-medium text-ink">
                    Field
                    <select
                      value={draft.fieldId}
                      onChange={(event) => updateDraft('fieldId', event.target.value)}
                      className="w-full rounded-[8px] border border-line bg-white px-3 py-2 text-xs"
                    >
                      {editableFields.map((field) => (
                        <option key={field.id} value={field.id}>{field.name}</option>
                      ))}
                    </select>
                  </label>
                )}
              </>
            )}
            {editingId && (
              <div className="space-y-1 text-xs font-medium text-ink">
                Template scope
                <div className="rounded-[8px] border border-line bg-stone-100 px-3 py-2 text-xs text-muted">
                  {draft.scope}{draft.scope === 'FIELD' ? ` · ${fields.find((field) => field.id === draft.fieldId)?.name || draft.fieldId}` : ''}
                </div>
              </div>
            )}
          </div>

          {draft.channel === 'EMAIL' && (
            <label className="block space-y-1 text-xs font-medium text-ink">
              Email subject
              <textarea
                ref={subjectRef}
                rows={2}
                maxLength={140}
                value={draft.subjectTemplate}
                onFocus={() => setActiveEditor('subjectTemplate')}
                onChange={(event) => updateDraft('subjectTemplate', event.target.value)}
                className="w-full resize-y rounded-[8px] border border-line bg-white px-3 py-2 text-xs"
                placeholder="Subject template"
              />
            </label>
          )}

          {draft.channel === 'PUSH' && (
            <label className="block space-y-1 text-xs font-medium text-ink">
              Push notification title
              <textarea
                ref={titleRef}
                rows={2}
                maxLength={100}
                value={draft.titleTemplate}
                onFocus={() => setActiveEditor('titleTemplate')}
                onChange={(event) => updateDraft('titleTemplate', event.target.value)}
                className="w-full resize-y rounded-[8px] border border-line bg-white px-3 py-2 text-xs"
                placeholder="Push title template"
              />
            </label>
          )}

          <label className="block space-y-1 text-xs font-medium text-ink">
            <span className="flex items-center justify-between gap-2">
              <span>Message body</span>
              {draft.channel === 'SMS' && (
                <button
                  type="button"
                  onClick={() => {
                    const fallbackMsg =
                      DEFAULT_SMS_TEMPLATES[draft.alertType]?.[draft.language] ||
                      DEFAULT_SMS_TEMPLATES[draft.alertType]?.en ||
                      '';
                    if (fallbackMsg) {
                      updateDraft('bodyTemplate', fallbackMsg);
                    }
                  }}
                  className="text-[11px] font-medium text-sage underline hover:text-ink"
                >
                  Restore default message
                </button>
              )}
            </span>
            <textarea
              ref={bodyRef}
              rows={5}
              maxLength={draft.channel === 'SMS' ? 320 : draft.channel === 'PUSH' ? 1200 : 5000}
              value={draft.bodyTemplate}
              onFocus={() => setActiveEditor('bodyTemplate')}
              onChange={(event) => updateDraft('bodyTemplate', event.target.value)}
              className="w-full resize-y rounded-[8px] border border-line bg-white px-3 py-2 text-xs"
              placeholder="Write the message template"
            />
            {draft.channel === 'SMS' && (() => {
              const est = estimateSmsSegments(draft.bodyTemplate);
              return (
                <p className="text-[11px] text-muted">
                  Template draft: {est.characterCount} chars · {est.encoding} · {est.segmentCount} segment{est.segmentCount === 1 ? '' : 's'} ({est.unitCount}/{est.segmentCapacity} units, {est.remainingCapacity} remaining)
                </p>
              );
            })()}
          </label>

          <div className="rounded-[10px] border border-line bg-white p-3">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="text-xs font-semibold text-ink">Available variables</p>
                <p className="text-[11px] text-muted">
                  Select a text field above, then insert only alert-type-supported placeholders.
                </p>
              </div>
              <select
                value={activeEditor}
                onChange={(event) =>
                  setActiveEditor(event.target.value as typeof activeEditor)
                }
                className="rounded-[8px] border border-line bg-white px-2.5 py-1.5 text-[11px]"
                aria-label="Choose editor for variable insertion"
              >
                {draft.channel === 'EMAIL' && <option value="subjectTemplate">Email subject</option>}
                {draft.channel === 'PUSH' && <option value="titleTemplate">Push title</option>}
                <option value="bodyTemplate">Message body</option>
              </select>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {availableVariables.map((variable) => (
                <button
                  type="button"
                  key={variable}
                  onClick={() => insertVariable(variable)}
                  className="rounded-pill border border-line bg-bg px-2.5 py-1 font-mono text-[10px] text-ink hover:border-sage"
                  title={`Insert {{${variable}}}`}
                >
                  {`{{${variable}}}`}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={closeForm}
              disabled={saving || previewing}
              className="rounded-pill border border-line px-4 py-2 text-xs text-ink hover:bg-white disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void previewDraft()}
              disabled={saving || previewing || !draft.alertType}
              className="rounded-pill border border-ink px-4 py-2 text-xs font-semibold text-ink hover:bg-white disabled:opacity-50"
            >
              {previewing ? 'Validating...' : 'Validate & preview'}
            </button>
            <button
              type="button"
              onClick={() => void saveDraft()}
              disabled={saving || previewing || !isDraftValidated}
              className="rounded-pill bg-ink px-4 py-2 text-xs font-semibold text-on-dark hover:bg-ink/90 disabled:opacity-50"
            >
              {saving ? 'Saving...' : editingId ? 'Save changes' : 'Create template'}
            </button>
          </div>
          {activePreview && formOpen && (
            <div className="rounded-[10px] border border-sage/30 bg-white p-4">
              <h5 className="mb-2 text-xs font-semibold text-ink">Sample data preview</h5>
              <PreviewContent
                template={{
                  channel: draft.channel,
                  subjectTemplate: draft.subjectTemplate,
                  titleTemplate: draft.titleTemplate,
                }}
                result={activePreview}
              />
              <p className="mt-3 text-[10px] text-muted">
                This preview uses sample values only. It does not send notifications or create delivery records.
              </p>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function PreviewContent({
  template,
  result,
}: {
  template: Pick<TemplateItem, 'channel' | 'subjectTemplate' | 'titleTemplate'>;
  result: PreviewResult;
}) {
  return (
    <div className="space-y-2 text-xs text-ink">
      {template.channel === 'EMAIL' && (
        <p><span className="font-semibold">Subject:</span> {result.subject}</p>
      )}
      {template.channel === 'PUSH' && (
        <p><span className="font-semibold">Title:</span> {result.title}</p>
      )}
      <div>
        <span className="font-semibold">Body:</span>
        <pre className="mt-1 whitespace-pre-wrap break-words rounded-[8px] bg-bg p-3 font-sans text-xs">
          {result.body}
        </pre>
      </div>
      {result.language && (
        <p className="text-[11px] text-muted">
          Language: {TEMPLATE_LANGUAGE_LABELS[result.language as NotificationTemplateLanguage] || result.language.toUpperCase()}
        </p>
      )}
      {template.channel === 'SMS' && (result.smsSegments || estimateSmsSegments(result.body)) && (() => {
        const seg = result.smsSegments || estimateSmsSegments(result.body);
        return (
          <div className="flex flex-wrap gap-3 rounded-[8px] border border-line bg-bg px-3 py-2 text-[11px] text-ink">
            <span><strong>Chars:</strong> {seg.characterCount}</span>
            <span><strong>Encoding:</strong> {seg.encoding}</span>
            <span><strong>Segments:</strong> {seg.segmentCount}</span>
            <span><strong>Capacity:</strong> {seg.unitCount}/{seg.segmentCapacity}</span>
            <span><strong>Remaining:</strong> {seg.remainingCapacity}</span>
          </div>
        );
      })()}
      {template.channel === 'EMAIL' && (
        <p className="text-[10px] text-muted">
          Email HTML preview is safely escaped; template content is displayed as text.
        </p>
      )}
    </div>
  );
}
