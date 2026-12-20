import type { NotificationTemplateLanguage } from '@/lib/db/types';

export const SUPPORTED_TEMPLATE_LANGUAGES: readonly NotificationTemplateLanguage[] = ['en', 'ta', 'hi', 'kn'] as const;
export const DEFAULT_TEMPLATE_LANGUAGE: NotificationTemplateLanguage = 'en';

export const TEMPLATE_LANGUAGE_LABELS: Record<NotificationTemplateLanguage, string> = {
  en: 'English',
  ta: 'Tamil',
  hi: 'Hindi',
  kn: 'Kannada',
};

export type ResolvedLanguageSource =
  | 'RECIPIENT_PREFERENCE'
  | 'ACCOUNT_DEFAULT'
  | 'SYSTEM_DEFAULT';

export interface SmsSegmentationEstimate {
  encoding: 'GSM-7' | 'UCS-2';
  characterCount: number;
  unitCount: number;
  segmentCount: number;
  singleSegmentLimit: number;
  concatenatedSegmentLimit: number;
  segmentCapacity: number;
  remainingCapacity: number;
}

const GSM7_BASIC_CHARS = new Set(
  Array.from(
    "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞ ÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà"
  )
);

const GSM7_EXTENDED_CHARS = new Set(['^', '{', '}', '\\', '[', '~', ']', '|', '€', '\f']);

export function isSupportedTemplateLanguage(
  value: unknown
): value is NotificationTemplateLanguage {
  return (
    typeof value === 'string' &&
    (SUPPORTED_TEMPLATE_LANGUAGES as readonly string[]).includes(value.trim())
  );
}

export function normalizeTemplateLanguage(value: unknown): NotificationTemplateLanguage | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase();
  return isSupportedTemplateLanguage(trimmed) ? trimmed : null;
}

/**
 * Resolves notification language strictly from explicit saved preferences:
 *   1. Recipient's explicitly saved language preference
 *   2. Account-level default notification language
 *   3. English ('en')
 * Never infers language from name, phone, address, geography, or browser headers.
 */
export function resolveNotificationLanguage(params: {
  recipientPreferredLanguage?: unknown;
  accountDefaultLanguage?: unknown;
}): {
  language: NotificationTemplateLanguage;
  source: ResolvedLanguageSource;
} {
  const recipientLang = normalizeTemplateLanguage(params.recipientPreferredLanguage);
  if (recipientLang) {
    return { language: recipientLang, source: 'RECIPIENT_PREFERENCE' };
  }

  const accountLang = normalizeTemplateLanguage(params.accountDefaultLanguage);
  if (accountLang) {
    return { language: accountLang, source: 'ACCOUNT_DEFAULT' };
  }

  return { language: DEFAULT_TEMPLATE_LANGUAGE, source: 'SYSTEM_DEFAULT' };
}

/**
 * Counts Unicode code points without splitting surrogate pairs.
 */
export function countUnicodeCharacters(text: string): number {
  return Array.from(text).length;
}

/**
 * Estimates Twilio-compatible SMS encoding and segment count.
 * - GSM-7: 160 septets single segment, 153 septets per concatenated segment
 * - Unicode (UCS-2): 70 UTF-16 code units single segment, 67 per concatenated segment
 */
export function estimateSmsSegments(text: string): SmsSegmentationEstimate {
  const codePoints = Array.from(text);
  const characterCount = codePoints.length;

  let isGsm7 = true;
  let septets = 0;
  for (const ch of codePoints) {
    if (GSM7_BASIC_CHARS.has(ch)) {
      septets += 1;
    } else if (GSM7_EXTENDED_CHARS.has(ch)) {
      septets += 2;
    } else {
      isGsm7 = false;
      break;
    }
  }

  if (isGsm7) {
    const segmentCount =
      septets === 0 ? 0 : septets <= 160 ? 1 : Math.ceil(septets / 153);
    const segmentCapacity = segmentCount <= 1 ? 160 : segmentCount * 153;
    return {
      encoding: 'GSM-7',
      characterCount,
      unitCount: septets,
      segmentCount,
      singleSegmentLimit: 160,
      concatenatedSegmentLimit: 153,
      segmentCapacity,
      remainingCapacity: Math.max(0, segmentCapacity - septets),
    };
  }

  // UCS-2 counts UTF-16 code units (BMP = 1 unit, astral/surrogate pair = 2 units)
  const utf16Units = text.length;
  const segmentCount =
    utf16Units === 0 ? 0 : utf16Units <= 70 ? 1 : Math.ceil(utf16Units / 67);
  const segmentCapacity = segmentCount <= 1 ? 70 : segmentCount * 67;
  return {
    encoding: 'UCS-2',
    characterCount,
    unitCount: utf16Units,
    segmentCount,
    singleSegmentLimit: 70,
    concatenatedSegmentLimit: 67,
    segmentCapacity,
    remainingCapacity: Math.max(0, segmentCapacity - utf16Units),
  };
}
