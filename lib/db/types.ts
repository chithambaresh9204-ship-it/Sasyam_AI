/**
 * Sasyam AI - Storage Layer TypeScript Types
 */

export interface FarmerRecord {
  id: string;
  name: string;
  phone: string;
  email?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FieldRecord {
  id: string;
  name: string;
  farmerId: string;
  latitude: number;
  longitude: number;
  cropType: string;
  cropStage: string;
  soilType: string;
  areaAcres: number;
  sensorId: string;
  fieldCapacityPct: number;
  wiltingPointPct: number;
  flowRateLitersPerMin?: number | null;
  flowRateOrigin?: string | null;
  irrigationMethodRecommendation?: string | null;
  irrigationMethod?: string | null;
  irrigationMethodConfirmed?: boolean;
  irrigationMethodSource?: string | null;
  irrigationMethodUpdatedAt?: string | null;
  maxCycleDurationMin?: number | null;
  createdAt: string;
  updatedAt: string;
  // Optional enriched join fields
  farmerName?: string;
  farmerPhone?: string;
}

export interface IrrigationScheduleRecord {
  id: string;
  farmerId: string;
  fieldId: string;
  source: string;
  status: string;
  scheduledTime?: string | null;
  durationMinutes?: number | null;
  waterDepthMm: number;
  waterVolumeLiters: number;
  reason?: string | null;
  predictionId?: string | null;
  optimizerSlotId?: string | null;
  predictionAction?: string | null;
  currentSoilMoisturePct?: number | null;
  predictedSoilMoisturePct?: number | null;
  expectedRainfallMm?: number | null;
  priority?: string | null;
  dataOrigin: string;
  requiresConfirmation: boolean;
  configurationRequired: boolean;
  flowRateSnapshotLpm?: number | null;
  waterAvailableLiters?: number | null;
  irrigationMethod?: string | null;
  cycleGroupId?: string | null;
  cycleIndex?: number | null;
  totalCycles?: number | null;
  soakIntervalMinutes?: number | null;
  explanationJson?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ExecutionStatus =
  | 'PENDING'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'PARTIALLY_COMPLETED'
  | 'SKIPPED'
  | 'CANCELLED';

export type DataProvenanceOrigin =
  | 'LIVE_INGEST'
  | 'SENSOR_MEASURED'
  | 'FARMER_REPORTED'
  | 'OPERATOR_ENTERED'
  | 'SIMULATED';

export type VolumeProvenanceSource =
  | 'VERIFIED_FLOW_METER'
  | 'SENSOR_MEASURED'
  | 'FARMER_REPORTED'
  | 'OPERATOR_ENTERED'
  | 'SIMULATED'
  | 'UNVERIFIED_LEGACY';

export type OutcomeEligibilityStatus =
  | 'PENDING_VALIDATION'
  | 'VALIDATED'
  | 'REJECTED'
  | 'NOT_ELIGIBLE';

export interface IrrigationExecutionRecord {
  id: string;
  fieldId: string;
  farmerId: string;
  scheduleId: string;
  predictionId?: string | null;
  cycleGroupId?: string | null;
  cycleIndex?: number | null;
  plannedStartTime?: string | null;
  plannedDurationMinutes?: number | null;
  plannedVolumeLiters?: number | null;
  plannedIrrigationMethod?: string | null;
  actualStartTime?: string | null;
  actualEndTime?: string | null;
  actualDurationMinutes?: number | null;
  actualVolumeLiters?: number | null;
  actualIrrigationMethod?: string | null;
  executionStatus: ExecutionStatus;
  dataOrigin: DataProvenanceOrigin;
  volumeSource?: VolumeProvenanceSource | null;
  durationSource?: DataProvenanceOrigin | null;
  measurementReference?: string | null;
  interrupted: boolean;
  deviationReason?: string | null;
  farmerNotes?: string | null;
  recordedBy?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface IrrigationOutcomeRecord {
  id: string;
  predictionId?: string | null;
  scheduleId?: string | null;
  executionId?: string | null;
  fieldId: string;
  farmerId: string;
  irrigationMethod?: string | null;
  actualIrrigationAt: string;
  actualVolumeLiters?: number | null;
  actualDurationMinutes?: number | null;
  source: string;
  dataOrigin: DataProvenanceOrigin;
  volumeSource?: VolumeProvenanceSource | null;
  durationSource?: DataProvenanceOrigin | null;
  measurementReference?: string | null;
  reviewStatus: 'PENDING' | 'APPROVED' | 'REJECTED';
  eligibilityStatus: OutcomeEligibilityStatus;
  validationNotes?: string | null;
  observedMoistureBeforePct?: number | null;
  observedMoistureAfterPct?: number | null;
  farmerFeedback?: string | null;
  notes?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt?: string | null;
}

export interface SensorRecord {
  id: string;          // Uppercase unique
  fieldId: string | null;
  model: string;
  batteryPct: number;
  lastSeen: string | null;
  status: 'ONLINE' | 'STALE' | 'OFFLINE';
  createdAt: string;
}

export interface CurrentReadingRecord {
  sensorId: string;
  fieldId: string;
  timestamp: string;
  soilMoisturePct: number;
  soilTempC: number;
  batteryPct: number;
  pumpState: 'ON' | 'OFF' | 'AUTO';
  ageMinutes: number;
  isStale: boolean;
  status: 'FRESH' | 'STALE' | 'OFFLINE';
  updatedAt: string;
}

export interface TelemetryHistoryRecord {
  id: number;
  sensorId: string;
  fieldId: string;
  timestamp: string;
  soilMoisturePct: number;
  soilTempC: number;
  batteryPct: number;
  pumpState: string;
  isInterpolated: boolean;
  flaggedAnomaly: boolean;
  anomalyReason?: string | null;
  createdAt: string;
}

export type IngestionStatus = 'ACCEPTED' | 'REJECTED' | 'FLAGGED';

export interface IngestionLogRecord {
  id: number;
  timestamp: string;
  source: 'mqtt' | 'rest' | 'batch';
  sensorId: string;
  fieldId: string;
  status: IngestionStatus;
  reasonCode: string;
  reasonDetail: string;
  rawPayload: string;
  createdAt: string;
}

export interface DeadLetterRecord {
  id: number;
  timestamp: string;
  source: string;
  rawPayload: string;
  errorCode: string;
  errorDetail: string;
  retryCount: number;
  resolved: boolean;
  createdAt: string;
}

export interface WeatherCacheRecord {
  fieldId: string;
  fetchedAt: string;
  currentJson: string;
  forecastJson: string;
  source: string;
  isStale: boolean;
  expiresAt: string;
}

export type AlertSeverity = 'INFO' | 'WARNING' | 'CRITICAL';

export type AlertStatus = 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED' | 'MUTED';

export type NotificationChannel = 'PUSH' | 'SMS' | 'EMAIL';

export type NotificationTemplateLanguage = 'en' | 'ta' | 'hi' | 'kn';

export type NotificationTemplateAlertType =
  | 'LOW_SOIL_MOISTURE_CRITICAL'
  | 'LOW_SOIL_MOISTURE_WARNING'
  | 'EXCESSIVE_SOIL_MOISTURE'
  | 'SENSOR_OFFLINE'
  | 'IRRIGATION_SCHEDULE_DELAY'
  | 'IRRIGATION_EXECUTION_FAILURE';

export interface NotificationTemplateRecord {
  id: string;
  farmerId: string;
  fieldId: string | null;
  alertType: NotificationTemplateAlertType;
  channel: NotificationChannel;
  language: NotificationTemplateLanguage;
  subjectTemplate: string | null;
  titleTemplate: string | null;
  bodyTemplate: string;
  enabled: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type NotificationPrincipalType = 'FARMER' | 'TEAM_MEMBER';

export type NotificationDeliveryStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'SENT'
  | 'DELIVERED'
  | 'RETRY_PENDING'
  | 'SUBMISSION_UNKNOWN'
  | 'FAILED'
  | 'CANCELLED';

export type NotificationAttemptResult =
  | 'ACCEPTED'
  | 'SENT'
  | 'DELIVERED'
  | 'RETRYABLE_FAILURE'
  | 'PERMANENT_FAILURE'
  | 'SUBMISSION_UNKNOWN'
  | 'CANCELLED';

export type AlertConfigValueSource =
  | 'FIELD_OVERRIDE'
  | 'ACCOUNT_DEFAULT'
  | 'OPERATIONAL_DEFAULT'
  | 'UNCONFIGURED';

export interface AccountAlertConfigRecord {
  id: string;
  farmerId: string;
  enabled: boolean;
  criticalMoistureThresholdPct: number | null;
  warningMoistureThresholdPct: number | null;
  excessiveMoistureThresholdPct: number | null;
  lowMoistureConsecutiveReadings: number;
  excessiveMoistureConsecutiveReadings: number;
  sensorOfflineMinutes: number;
  scheduleLeadMinutes: number;
  scheduleGraceMinutes: number;
  cooldownMinutes: number;
  executionInterruptedEnabled: boolean;
  defaultNotificationLanguage?: NotificationTemplateLanguage;
  createdAt: string;
  updatedAt: string;
  updatedBy?: string | null;
}

export interface FieldAlertConfigRecord {
  id: string;
  fieldId: string;
  enabled: boolean;
  criticalMoistureThresholdPct: number | null;
  warningMoistureThresholdPct: number | null;
  excessiveMoistureThresholdPct: number | null;
  lowMoistureConsecutiveReadings?: number | null;
  excessiveMoistureConsecutiveReadings?: number | null;
  sensorOfflineMinutes: number;
  scheduleLeadMinutes: number;
  scheduleGraceMinutes: number;
  cooldownMinutes: number;
  executionInterruptedEnabled?: boolean | null;
  overriddenFields?: string[];
  createdAt: string;
  updatedAt: string;
  updatedBy?: string | null;
}

export interface EffectiveAlertConfig {
  fieldId: string;
  enabled: boolean;
  criticalMoistureThresholdPct: number | null;
  warningMoistureThresholdPct: number | null;
  excessiveMoistureThresholdPct: number | null;
  lowMoistureConsecutiveReadings: number;
  excessiveMoistureConsecutiveReadings: number;
  sensorOfflineMinutes: number;
  scheduleLeadMinutes: number;
  scheduleGraceMinutes: number;
  cooldownMinutes: number;
  executionInterruptedEnabled: boolean;
  sources: {
    enabled: AlertConfigValueSource;
    criticalMoistureThresholdPct: AlertConfigValueSource;
    warningMoistureThresholdPct: AlertConfigValueSource;
    excessiveMoistureThresholdPct: AlertConfigValueSource;
    lowMoistureConsecutiveReadings: AlertConfigValueSource;
    excessiveMoistureConsecutiveReadings: AlertConfigValueSource;
    sensorOfflineMinutes: AlertConfigValueSource;
    scheduleLeadMinutes: AlertConfigValueSource;
    scheduleGraceMinutes: AlertConfigValueSource;
    cooldownMinutes: AlertConfigValueSource;
    executionInterruptedEnabled: AlertConfigValueSource;
  };
}

export interface NotificationChannelPreferenceRecord {
  id: string;
  farmerId?: string | null;
  fieldId?: string | null;
  principalType: NotificationPrincipalType;
  principalId?: string | null;
  scopeKey: string;
  pushEnabled: boolean | null;
  smsEnabled: boolean | null;
  emailEnabled: boolean | null;
  minimumSeverity: AlertSeverity | null;
  dailySummaryEnabled: boolean | null;
  quietHoursEnabled: boolean | null;
  quietHoursStart?: string | null;
  quietHoursEnd?: string | null;
  timezone: string | null;
  smsConsentAt?: string | null;
  emailConsentAt?: string | null;
  pushConsentAt?: string | null;
  smsOptedOutAt?: string | null;
  emailOptedOutAt?: string | null;
  pushOptedOutAt?: string | null;
  preferredLanguage?: NotificationTemplateLanguage | null;
  createdAt: string;
  updatedAt: string;
}

export interface PushSubscriptionRecord {
  id: string;
  principalType: NotificationPrincipalType;
  principalId: string;
  farmerId?: string | null;
  membershipId?: string | null;
  endpoint: string;
  p256dhKey: string;
  authKey: string;
  expirationTime?: string | null;
  active: boolean;
  createdAt: string;
  updatedAt: string;
  lastSuccessAt?: string | null;
  lastFailureAt?: string | null;
}

export interface AlertRecord {
  id: string;
  fieldId: string;
  ownerId: string;
  sensorId?: string | null;
  scheduleId?: string | null;
  executionId?: string | null;
  ingestionEventId?: number | null;
  alertType: string;
  severity: AlertSeverity;
  status: AlertStatus;
  deduplicationKey: string;
  title: string;
  message: string;
  metricName?: string | null;
  metricValue?: number | null;
  thresholdValue?: number | null;
  metadataJson?: string | null;
  occurrenceCount: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  acknowledgedAt?: string | null;
  acknowledgedBy?: string | null;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  mutedUntil?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface NotificationDeliveryRecord {
  id: string;
  alertId?: string | null;
  fieldId: string;
  recipientPrincipalType: NotificationPrincipalType;
  recipientPrincipalId: string;
  recipientFarmerId?: string | null;
  recipientMembershipId?: string | null;
  recipientRole: 'OWNER' | 'MANAGER' | 'VIEWER';
  channel: NotificationChannel;
  status: NotificationDeliveryStatus;
  idempotencyKey: string;
  attemptCount: number;
  nextRetryAt?: string | null;
  providerMessageId?: string | null;
  providerStatus?: string | null;
  lastError?: string | null;
  createdAt: string;
  updatedAt: string;
  sentAt?: string | null;
  deliveredAt?: string | null;
  failedAt?: string | null;
}

export interface NotificationDeliveryAttemptRecord {
  id: string;
  deliveryId: string;
  attemptNumber: number;
  provider: string;
  providerMessageId?: string | null;
  requestTimestamp: string;
  responseTimestamp?: string | null;
  responseStatus?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  result: NotificationAttemptResult;
  createdAt: string;
}

export interface NotificationWebhookEventRecord {
  id: string;
  provider: 'twilio' | 'sendgrid';
  eventKey: string;
  eventType: string;
  providerMessageId?: string | null;
  deliveryId?: string | null;
  statusApplied?: string | null;
  receivedAt: string;
  createdAt: string;
}

export interface NotificationSuppressionRecord {
  id: string;
  channel: 'SMS' | 'EMAIL';
  destinationHmac: string;
  reason: string;
  sourceProvider: string;
  sourceEvent?: string | null;
  active: boolean;
  suppressedAt: string;
  liftedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

