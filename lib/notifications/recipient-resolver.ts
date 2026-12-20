import { db } from '@/lib/db';
import { doesMembershipCoverField, type UserRole } from '@/lib/auth/rbac';
import type {
  AlertSeverity,
  NotificationChannel,
  NotificationChannelPreferenceRecord,
  NotificationPrincipalType,
  NotificationTemplateLanguage,
} from '@/lib/db/types';
import {
  resolveNotificationLanguage,
  type ResolvedLanguageSource,
} from './language';
import {
  mapNotificationPreferenceRow,
  normalizeEmail,
  normalizeIndianPhone,
  severityMeetsMinimum,
} from './validation';
import { isDestinationSuppressed } from './suppressions';

const ROLE_PRIORITY: Record<UserRole, number> = {
  OWNER: 3,
  MANAGER: 2,
  VIEWER: 1,
};

export interface ResolvedRecipientChannelDecision {
  channel: NotificationChannel;
  eligible: boolean;
  reason: string;
}

export interface ResolvedNotificationRecipient {
  principalType: NotificationPrincipalType;
  principalId: string;
  farmerId: string | null;
  membershipId: string | null;
  displayName: string;
  role: UserRole;
  phone: string | null;
  email: string | null;
  activePushSubscriptionIds: string[];
  eligibleChannels: NotificationChannel[];
  channelDecisions: ResolvedRecipientChannelDecision[];
  minimumSeverity: AlertSeverity;
  dailySummaryEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timezone: string;
  preferredLanguage: NotificationTemplateLanguage;
  languageSource: ResolvedLanguageSource;
  preferenceSource: 'FIELD_OVERRIDE' | 'ACCOUNT_DEFAULT' | 'NONE';
}

export interface ExcludedRecipientInfo {
  displayName: string;
  role: UserRole;
  reason: string;
}

export interface FieldRecipientResolutionResult {
  fieldFound: boolean;
  fieldId: string;
  fieldName: string | null;
  ownerId: string | null;
  severity: AlertSeverity;
  recipients: ResolvedNotificationRecipient[];
  excluded: ExcludedRecipientInfo[];
}

interface RawFarmerRow {
  id: string;
  name: string;
  phone: string;
  email: string;
  preferred_language?: string | null;
}

interface RawMembershipRow {
  id: string;
  owner_id: string;
  member_phone: string;
  member_email: string | null;
  member_name: string;
  role: string;
  field_ids: string;
  status: string;
}

interface CandidatePrincipal {
  principalType: NotificationPrincipalType;
  principalId: string;
  farmerId: string | null;
  membershipId: string | null;
  displayName: string;
  role: UserRole;
  phone: string | null;
  email: string | null;
  farmerPreferredLanguage?: string | null;
}

export interface EffectiveNotificationPreference {
  source: 'FIELD_OVERRIDE' | 'ACCOUNT_DEFAULT' | 'NONE';
  minimumSeverity: AlertSeverity;
  dailySummaryEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timezone: string;
  pushEnabled: boolean;
  pushConsentAt: string | null;
  pushOptedOutAt: string | null;
  smsEnabled: boolean;
  smsConsentAt: string | null;
  smsOptedOutAt: string | null;
  emailEnabled: boolean;
  emailConsentAt: string | null;
  emailOptedOutAt: string | null;
}

/**
 * Resolves effective per-channel notification preferences independently.
 * - Omitted (null) field settings inherit from account settings.
 * - Active account-level SMS/Email opt-outs unconditionally block delivery across every field.
 * - Push consent remains strictly independent from SMS and Email consent.
 */
export function buildEffectivePreference(
  accountPref: NotificationChannelPreferenceRecord | null,
  fieldPref: NotificationChannelPreferenceRecord | null
): EffectiveNotificationPreference {
  if (!accountPref && !fieldPref) {
    return {
      source: 'NONE',
      minimumSeverity: 'WARNING',
      dailySummaryEnabled: false,
      quietHoursEnabled: false,
      quietHoursStart: null,
      quietHoursEnd: null,
      timezone: 'Asia/Kolkata',
      pushEnabled: false,
      pushConsentAt: null,
      pushOptedOutAt: null,
      smsEnabled: false,
      smsConsentAt: null,
      smsOptedOutAt: null,
      emailEnabled: false,
      emailConsentAt: null,
      emailOptedOutAt: null,
    };
  }

  const source = fieldPref ? 'FIELD_OVERRIDE' : 'ACCOUNT_DEFAULT';

  const minimumSeverity: AlertSeverity =
    fieldPref?.minimumSeverity ?? accountPref?.minimumSeverity ?? 'WARNING';
  const dailySummaryEnabled: boolean =
    fieldPref?.dailySummaryEnabled ?? accountPref?.dailySummaryEnabled ?? false;
  const quietHoursEnabled: boolean =
    fieldPref?.quietHoursEnabled ?? accountPref?.quietHoursEnabled ?? false;
  const quietHoursStart: string | null =
    fieldPref?.quietHoursStart ?? accountPref?.quietHoursStart ?? null;
  const quietHoursEnd: string | null =
    fieldPref?.quietHoursEnd ?? accountPref?.quietHoursEnd ?? null;
  const timezone: string =
    fieldPref?.timezone ?? accountPref?.timezone ?? 'Asia/Kolkata';

  // Push channel: account-level opt-out is authoritative across every field; otherwise inherits or respects field overrides independently of SMS/Email.
  let pushEnabled: boolean;
  let pushConsentAt: string | null;
  let pushOptedOutAt: string | null;
  if (accountPref?.pushOptedOutAt) {
    pushEnabled = false;
    pushOptedOutAt = accountPref.pushOptedOutAt;
    pushConsentAt = accountPref.pushConsentAt ?? fieldPref?.pushConsentAt ?? null;
  } else if (fieldPref && fieldPref.pushEnabled === false) {
    pushEnabled = false;
    pushOptedOutAt = fieldPref.pushOptedOutAt ?? null;
    pushConsentAt = fieldPref.pushConsentAt ?? accountPref?.pushConsentAt ?? null;
  } else if (fieldPref && fieldPref.pushEnabled === true) {
    pushEnabled = !fieldPref.pushOptedOutAt;
    pushOptedOutAt = fieldPref.pushOptedOutAt ?? null;
    pushConsentAt = fieldPref.pushConsentAt ?? accountPref?.pushConsentAt ?? null;
  } else {
    pushEnabled = accountPref?.pushEnabled ?? false;
    pushOptedOutAt = accountPref?.pushOptedOutAt ?? null;
    pushConsentAt = accountPref?.pushConsentAt ?? null;
  }

  // SMS channel: account-level opt-out is authoritative across every field until explicit account re-consent.
  let smsEnabled: boolean;
  let smsConsentAt: string | null;
  let smsOptedOutAt: string | null;
  if (accountPref?.smsOptedOutAt) {
    smsEnabled = false;
    smsOptedOutAt = accountPref.smsOptedOutAt;
    smsConsentAt = accountPref.smsConsentAt ?? fieldPref?.smsConsentAt ?? null;
  } else if (fieldPref && fieldPref.smsEnabled === false) {
    smsEnabled = false;
    smsOptedOutAt = fieldPref.smsOptedOutAt ?? null;
    smsConsentAt = fieldPref.smsConsentAt ?? accountPref?.smsConsentAt ?? null;
  } else if (fieldPref && fieldPref.smsEnabled === true) {
    smsEnabled = !fieldPref.smsOptedOutAt;
    smsOptedOutAt = fieldPref.smsOptedOutAt ?? null;
    smsConsentAt = fieldPref.smsConsentAt ?? accountPref?.smsConsentAt ?? null;
  } else {
    smsEnabled = accountPref?.smsEnabled ?? false;
    smsOptedOutAt = accountPref?.smsOptedOutAt ?? null;
    smsConsentAt = accountPref?.smsConsentAt ?? null;
  }

  // Email channel: account-level opt-out is authoritative across every field until explicit account re-consent.
  let emailEnabled: boolean;
  let emailConsentAt: string | null;
  let emailOptedOutAt: string | null;
  if (accountPref?.emailOptedOutAt) {
    emailEnabled = false;
    emailOptedOutAt = accountPref.emailOptedOutAt;
    emailConsentAt = accountPref.emailConsentAt ?? fieldPref?.emailConsentAt ?? null;
  } else if (fieldPref && fieldPref.emailEnabled === false) {
    emailEnabled = false;
    emailOptedOutAt = fieldPref.emailOptedOutAt ?? null;
    emailConsentAt = fieldPref.emailConsentAt ?? accountPref?.emailConsentAt ?? null;
  } else if (fieldPref && fieldPref.emailEnabled === true) {
    emailEnabled = !fieldPref.emailOptedOutAt;
    emailOptedOutAt = fieldPref.emailOptedOutAt ?? null;
    emailConsentAt = fieldPref.emailConsentAt ?? accountPref?.emailConsentAt ?? null;
  } else {
    emailEnabled = accountPref?.emailEnabled ?? false;
    emailOptedOutAt = accountPref?.emailOptedOutAt ?? null;
    emailConsentAt = accountPref?.emailConsentAt ?? null;
  }

  return {
    source,
    minimumSeverity,
    dailySummaryEnabled,
    quietHoursEnabled,
    quietHoursStart,
    quietHoursEnd,
    timezone,
    pushEnabled,
    pushConsentAt,
    pushOptedOutAt,
    smsEnabled,
    smsConsentAt,
    smsOptedOutAt,
    emailEnabled,
    emailConsentAt,
    emailOptedOutAt,
  };
}

/**
 * Resolves authorized notification recipients and eligible channels for a specific field.
 * Does NOT dispatch notifications or expose secrets/credentials.
 */
export async function resolveFieldNotificationRecipients(options: {
  fieldId: string;
  severity?: AlertSeverity;
  includeViewers?: boolean;
}): Promise<FieldRecipientResolutionResult> {
  const { fieldId, severity = 'WARNING', includeViewers = false } = options;

  const field = await db.get<{ id: string; name: string; farmer_id: string }>(
    'SELECT id, name, farmer_id FROM fields WHERE id = ?',
    [fieldId]
  );

  if (!field) {
    return {
      fieldFound: false,
      fieldId,
      fieldName: null,
      ownerId: null,
      severity,
      recipients: [],
      excluded: [],
    };
  }

  const excluded: ExcludedRecipientInfo[] = [];
  const deduped = new Map<string, CandidatePrincipal>();
  const identityAliasMap = new Map<string, string>();

  const registerCandidate = (candidate: CandidatePrincipal) => {
    const keys: string[] = [];
    if (candidate.farmerId) keys.push(`farmer:${candidate.farmerId}`);
    if (candidate.phone) keys.push(`phone:${candidate.phone}`);
    if (candidate.email) keys.push(`email:${candidate.email}`);
    if (keys.length === 0) keys.push(`member:${candidate.principalId}`);

    let existingCanonicalKey: string | undefined;
    for (const k of keys) {
      const mapped = identityAliasMap.get(k);
      if (mapped) {
        existingCanonicalKey = mapped;
        break;
      }
    }

    if (!existingCanonicalKey) {
      const canonical = keys[0];
      deduped.set(canonical, candidate);
      for (const k of keys) {
        identityAliasMap.set(k, canonical);
      }
      return;
    }

    const prev = deduped.get(existingCanonicalKey)!;
    const merged: CandidatePrincipal =
      ROLE_PRIORITY[candidate.role] > ROLE_PRIORITY[prev.role]
        ? {
            ...candidate,
            phone: candidate.phone ?? prev.phone,
            email: candidate.email ?? prev.email,
            membershipId: candidate.membershipId ?? prev.membershipId,
          }
        : {
            ...prev,
            phone: prev.phone ?? candidate.phone,
            email: prev.email ?? candidate.email,
            farmerId: prev.farmerId ?? candidate.farmerId,
            membershipId: prev.membershipId ?? candidate.membershipId,
          };

    deduped.set(existingCanonicalKey, merged);
    for (const k of keys) {
      identityAliasMap.set(k, existingCanonicalKey);
    }
  };

  // 1. Resolve Field Owner (OWNER)
  const [owner, acctAlertCfg] = await Promise.all([
    db.get<RawFarmerRow>(
      'SELECT id, name, phone, email, preferred_language FROM farmers WHERE id = ?',
      [field.farmer_id]
    ),
    db.get<{ default_notification_language?: string | null }>(
      'SELECT default_notification_language FROM account_alert_configs WHERE farmer_id = ?',
      [field.farmer_id]
    ),
  ]);
  const accountDefaultLanguage = acctAlertCfg?.default_notification_language ?? null;
  if (owner) {
    registerCandidate({
      principalType: 'FARMER',
      principalId: owner.id,
      farmerId: owner.id,
      membershipId: null,
      displayName: owner.name,
      role: 'OWNER',
      phone: normalizeIndianPhone(owner.phone) ?? owner.phone?.trim() ?? null,
      email: normalizeEmail(owner.email),
      farmerPreferredLanguage: owner.preferred_language ?? null,
    });
  }

  // 2. Resolve Field Memberships (only members granted access to THIS field)
  const memberships = await db.all<RawMembershipRow>(
    'SELECT id, owner_id, member_phone, member_email, member_name, role, field_ids, status FROM field_memberships WHERE owner_id = ?',
    [field.farmer_id]
  );

  for (const membership of memberships) {
    const memberRole: UserRole =
      String(membership.role || '').toUpperCase() === 'MANAGER' ? 'MANAGER' : 'VIEWER';

    if (String(membership.status || '').toUpperCase() !== 'ACTIVE') {
      excluded.push({
        displayName: membership.member_name,
        role: memberRole,
        reason: `Membership status is '${membership.status}', not ACTIVE.`,
      });
      continue;
    }

    if (!doesMembershipCoverField(membership.field_ids, field.id)) {
      continue;
    }

    if (memberRole === 'VIEWER' && !includeViewers) {
      excluded.push({
        displayName: membership.member_name,
        role: 'VIEWER',
        reason: 'VIEWER role is excluded from operational field alerts by policy.',
      });
      continue;
    }

    const cleanPhone = normalizeIndianPhone(membership.member_phone) ?? (membership.member_phone?.trim() || null);
    const cleanEmail = normalizeEmail(membership.member_email);

    // Match existing registered farmer account using phone or email (mirrors RBAC resolution)
    let matchedFarmer: RawFarmerRow | undefined;
    if (cleanPhone && cleanEmail) {
      matchedFarmer = await db.get<RawFarmerRow>(
        'SELECT id, name, phone, email, preferred_language FROM farmers WHERE phone = ? OR LOWER(email) = ?',
        [cleanPhone, cleanEmail]
      );
    } else if (cleanPhone) {
      matchedFarmer = await db.get<RawFarmerRow>(
        'SELECT id, name, phone, email, preferred_language FROM farmers WHERE phone = ?',
        [cleanPhone]
      );
    } else if (cleanEmail) {
      matchedFarmer = await db.get<RawFarmerRow>(
        'SELECT id, name, phone, email, preferred_language FROM farmers WHERE LOWER(email) = ?',
        [cleanEmail]
      );
    }

    registerCandidate({
      principalType: matchedFarmer ? 'FARMER' : 'TEAM_MEMBER',
      principalId: matchedFarmer ? matchedFarmer.id : membership.id,
      farmerId: matchedFarmer ? matchedFarmer.id : null,
      membershipId: membership.id,
      displayName: matchedFarmer?.name || membership.member_name,
      role: memberRole,
      phone: matchedFarmer
        ? normalizeIndianPhone(matchedFarmer.phone) ?? cleanPhone
        : cleanPhone,
      email: matchedFarmer ? normalizeEmail(matchedFarmer.email) ?? cleanEmail : cleanEmail,
      farmerPreferredLanguage: matchedFarmer?.preferred_language ?? null,
    });
  }

  // 3. Apply account & field preferences + explicit consent / opt-outs per recipient
  const recipients: ResolvedNotificationRecipient[] = [];

  for (const candidate of Array.from(deduped.values())) {
    let accountPref: NotificationChannelPreferenceRecord | null = null;
    let fieldPref: NotificationChannelPreferenceRecord | null = null;

    if (candidate.farmerId) {
      const accountRow = await db.get<any>(
        'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
        [candidate.farmerId]
      );
      if (accountRow) accountPref = mapNotificationPreferenceRow(accountRow);

      const fieldRow = await db.get<any>(
        'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id = ?',
        [candidate.farmerId, field.id]
      );
      if (fieldRow) fieldPref = mapNotificationPreferenceRow(fieldRow);
    } else {
      const memberScopeKey = `member:${candidate.principalId}:field:${field.id}`;
      const memberAccountKey = `member:${candidate.principalId}:account`;
      const accountRow = await db.get<any>(
        'SELECT * FROM notification_channel_preferences WHERE scope_key = ?',
        [memberAccountKey]
      );
      if (accountRow) accountPref = mapNotificationPreferenceRow(accountRow);

      const fieldRow = await db.get<any>(
        'SELECT * FROM notification_channel_preferences WHERE scope_key = ?',
        [memberScopeKey]
      );
      if (fieldRow) fieldPref = mapNotificationPreferenceRow(fieldRow);
    }

    const effective = buildEffectivePreference(accountPref, fieldPref);
    const meetsSeverity = severityMeetsMinimum(severity, effective.minimumSeverity);

    const activeSubs = candidate.farmerId
      ? await db.all<{ id: string }>(
          'SELECT id FROM push_subscriptions WHERE farmer_id = ? AND active = ?',
          [candidate.farmerId, db.toBool(true)]
        )
      : await db.all<{ id: string }>(
          'SELECT id FROM push_subscriptions WHERE principal_type = ? AND principal_id = ? AND active = ?',
          [candidate.principalType, candidate.principalId, db.toBool(true)]
        );
    const activePushIds = activeSubs.map((s) => s.id);

    const pushDecision: ResolvedRecipientChannelDecision = effective.pushOptedOutAt
      ? { channel: 'PUSH', eligible: false, reason: 'Account or field Push opt-out is active.' }
      : !effective.pushEnabled
        ? { channel: 'PUSH', eligible: false, reason: 'Push notifications disabled or not configured.' }
        : !effective.pushConsentAt
          ? { channel: 'PUSH', eligible: false, reason: 'Explicit push consent has not been recorded.' }
          : activePushIds.length === 0
            ? { channel: 'PUSH', eligible: false, reason: 'No active Web Push subscription registered.' }
            : !meetsSeverity
              ? { channel: 'PUSH', eligible: false, reason: `Alert severity ${severity} is below minimumSeverity ${effective.minimumSeverity}.` }
              : { channel: 'PUSH', eligible: true, reason: 'Eligible with active push subscription and explicit consent.' };

    const [smsSupp, emailSupp] = await Promise.all([
      candidate.phone
        ? isDestinationSuppressed('SMS', candidate.phone)
        : Promise.resolve<{ suppressed: boolean; reason?: string }>({ suppressed: false }),
      candidate.email
        ? isDestinationSuppressed('EMAIL', candidate.email)
        : Promise.resolve<{ suppressed: boolean; reason?: string }>({ suppressed: false }),
    ]);

    const smsDecision: ResolvedRecipientChannelDecision = effective.smsOptedOutAt
      ? { channel: 'SMS', eligible: false, reason: 'Recipient has explicitly opted out of SMS.' }
      : !effective.smsEnabled
        ? { channel: 'SMS', eligible: false, reason: 'SMS notifications disabled or not configured.' }
        : !effective.smsConsentAt
          ? { channel: 'SMS', eligible: false, reason: 'Explicit SMS consent has not been recorded.' }
          : !candidate.phone
            ? { channel: 'SMS', eligible: false, reason: 'No valid recipient phone number available.' }
            : smsSupp.suppressed
              ? { channel: 'SMS', eligible: false, reason: `Destination phone is suppressed (${smsSupp.reason || 'SUPPRESSED'}).` }
              : !meetsSeverity
                ? { channel: 'SMS', eligible: false, reason: `Alert severity ${severity} is below minimumSeverity ${effective.minimumSeverity}.` }
                : { channel: 'SMS', eligible: true, reason: 'Eligible with phone number and explicit consent.' };

    const emailDecision: ResolvedRecipientChannelDecision = effective.emailOptedOutAt
      ? { channel: 'EMAIL', eligible: false, reason: 'Recipient has explicitly opted out of email.' }
      : !effective.emailEnabled
        ? { channel: 'EMAIL', eligible: false, reason: 'Email notifications disabled or not configured.' }
        : !effective.emailConsentAt
          ? { channel: 'EMAIL', eligible: false, reason: 'Explicit email consent has not been recorded.' }
          : !candidate.email
            ? { channel: 'EMAIL', eligible: false, reason: 'No valid recipient email address available.' }
            : emailSupp.suppressed
              ? { channel: 'EMAIL', eligible: false, reason: `Destination email is suppressed (${emailSupp.reason || 'SUPPRESSED'}).` }
              : !meetsSeverity
                ? { channel: 'EMAIL', eligible: false, reason: `Alert severity ${severity} is below minimumSeverity ${effective.minimumSeverity}.` }
                : { channel: 'EMAIL', eligible: true, reason: 'Eligible with email address and explicit consent.' };

    const channelDecisions = [pushDecision, smsDecision, emailDecision];
    const eligibleChannels = channelDecisions
      .filter((d) => d.eligible)
      .map((d) => d.channel);

    const explicitPrefLang =
      fieldPref?.preferredLanguage ??
      accountPref?.preferredLanguage ??
      (candidate.farmerPreferredLanguage && candidate.farmerPreferredLanguage !== 'en'
        ? candidate.farmerPreferredLanguage
        : null);
    const resolvedLanguage = resolveNotificationLanguage({
      recipientPreferredLanguage: explicitPrefLang,
      accountDefaultLanguage,
    });

    recipients.push({
      principalType: candidate.principalType,
      principalId: candidate.principalId,
      farmerId: candidate.farmerId,
      membershipId: candidate.membershipId,
      displayName: candidate.displayName,
      role: candidate.role,
      phone: candidate.phone,
      email: candidate.email,
      activePushSubscriptionIds: activePushIds,
      eligibleChannels,
      channelDecisions,
      minimumSeverity: effective.minimumSeverity,
      dailySummaryEnabled: effective.dailySummaryEnabled,
      quietHoursEnabled: effective.quietHoursEnabled,
      quietHoursStart: effective.quietHoursStart,
      quietHoursEnd: effective.quietHoursEnd,
      timezone: effective.timezone,
      preferredLanguage: resolvedLanguage.language,
      languageSource: resolvedLanguage.source,
      preferenceSource: effective.source,
    });
  }

  return {
    fieldFound: true,
    fieldId: field.id,
    fieldName: field.name,
    ownerId: field.farmer_id,
    severity,
    recipients,
    excluded,
  };
}
