-- ====================================================================
-- Sasyam AI Storage Layer Architecture
-- Relational Config + Time-Series Storage + Authentication
-- Target Engines: PostgreSQL 14+ / TimescaleDB & SQLite 3
-- ====================================================================

-- 1. Farmers (Accounts & Credentials)
CREATE TABLE IF NOT EXISTS farmers (
  id VARCHAR(64) PRIMARY KEY,
  username VARCHAR(50) NOT NULL UNIQUE,
  phone VARCHAR(20) NOT NULL UNIQUE, -- Stored with +91 prefix
  email VARCHAR(255) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  name VARCHAR(255) NOT NULL,
  preferred_language VARCHAR(16) NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'ta')),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. Sessions (Server-side Session Store)
CREATE TABLE IF NOT EXISTS sessions (
  token VARCHAR(128) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Password Resets (Out-of-band tokens)
CREATE TABLE IF NOT EXISTS password_resets (
  token VARCHAR(128) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
  used BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 4. Auth Rate Limiting (Credential-stuffing protection)
CREATE TABLE IF NOT EXISTS auth_rate_limits (
  identifier VARCHAR(100) PRIMARY KEY,
  failed_attempts INTEGER DEFAULT 0,
  last_attempt_at TIMESTAMP WITH TIME ZONE NOT NULL,
  locked_until TIMESTAMP WITH TIME ZONE
);

-- 5. Fields (Crop & Field Configuration)
CREATE TABLE IF NOT EXISTS fields (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  latitude NUMERIC(9, 6) NOT NULL,
  longitude NUMERIC(9, 6) NOT NULL,
  crop_type VARCHAR(100) NOT NULL,
  crop_stage VARCHAR(50) NOT NULL,
  soil_type VARCHAR(100) NOT NULL,
  area_acres NUMERIC(8, 2) NOT NULL,
  sensor_id VARCHAR(64) NOT NULL UNIQUE,
  field_capacity_pct NUMERIC(5, 2) NOT NULL,
  wilting_point_pct NUMERIC(5, 2) NOT NULL,
  flow_rate_liters_per_min NUMERIC(10, 2),
  flow_rate_origin VARCHAR(20),
  irrigation_method_recommendation VARCHAR(64),
  irrigation_method VARCHAR(64),
  irrigation_method_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
  irrigation_method_source VARCHAR(32),
  irrigation_method_updated_at TIMESTAMP WITH TIME ZONE,
  max_cycle_duration_min INTEGER DEFAULT 60,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fields_id_farmer_unique
  ON fields(id, farmer_id);

-- 6. Sensors Registry
CREATE TABLE IF NOT EXISTS sensors (
  id VARCHAR(64) PRIMARY KEY, -- Uppercase sensor identifier (e.g. SNS-F1-001)
  field_id VARCHAR(64) REFERENCES fields(id) ON DELETE SET NULL,
  model VARCHAR(100) DEFAULT 'Sasyam-Node-v2',
  battery_pct NUMERIC(5, 2) DEFAULT 100.0,
  last_seen TIMESTAMP WITH TIME ZONE,
  status VARCHAR(20) DEFAULT 'OFFLINE', -- ONLINE, STALE, OFFLINE
  device_token VARCHAR(128),
  device_token_hash VARCHAR(128),
  device_token_prefix VARCHAR(24),
  device_token_created_at VARCHAR(64),
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 7. Current Reading (Fast Relational Snapshot for instant dashboard reads)
CREATE TABLE IF NOT EXISTS current_reading (
  sensor_id VARCHAR(64) PRIMARY KEY REFERENCES sensors(id) ON DELETE CASCADE,
  field_id VARCHAR(64) NOT NULL,
  timestamp TIMESTAMP WITH TIME ZONE NOT NULL,
  soil_moisture_pct NUMERIC(5, 2) NOT NULL,
  soil_temp_c NUMERIC(5, 2) NOT NULL,
  battery_pct NUMERIC(5, 2) NOT NULL,
  pump_state VARCHAR(20) DEFAULT 'OFF',
  age_minutes NUMERIC(8, 2) DEFAULT 0.0,
  is_stale BOOLEAN DEFAULT FALSE,
  status VARCHAR(20) DEFAULT 'FRESH', -- FRESH, STALE, OFFLINE
  data_origin VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 8. Ingestion Audit Log (Backing store for live terminal-style event stream)
CREATE TABLE IF NOT EXISTS ingestion_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TIMESTAMP WITH TIME ZONE NOT NULL,
  source VARCHAR(30) NOT NULL, -- mqtt, rest, batch
  sensor_id VARCHAR(64) NOT NULL,
  field_id VARCHAR(64) NOT NULL,
  status VARCHAR(20) NOT NULL, -- ACCEPTED, REJECTED, FLAGGED
  reason_code VARCHAR(50) NOT NULL,
  reason_detail TEXT,
  raw_payload TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 9. Dead Letter Queue
CREATE TABLE IF NOT EXISTS dead_letter_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp TIMESTAMP WITH TIME ZONE NOT NULL,
  source VARCHAR(30) NOT NULL,
  raw_payload TEXT NOT NULL,
  error_code VARCHAR(50) NOT NULL,
  error_detail TEXT NOT NULL,
  retry_count INTEGER DEFAULT 0,
  resolved BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 10. Weather Cache
CREATE TABLE IF NOT EXISTS weather_cache (
  field_id VARCHAR(64) PRIMARY KEY,
  fetched_at TIMESTAMP WITH TIME ZONE NOT NULL,
  current_json TEXT NOT NULL,
  forecast_json TEXT NOT NULL,
  source VARCHAR(50) NOT NULL,
  is_stale BOOLEAN DEFAULT FALSE,
  data_origin VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
  expires_at TIMESTAMP WITH TIME ZONE NOT NULL
);

-- 11. High-Frequency Time-Series Telemetry History
CREATE TABLE IF NOT EXISTS telemetry_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sensor_id VARCHAR(64) NOT NULL,
  field_id VARCHAR(64) NOT NULL,
  timestamp TIMESTAMP WITH TIME ZONE NOT NULL,
  soil_moisture_pct NUMERIC(5, 2) NOT NULL,
  soil_temp_c NUMERIC(5, 2) NOT NULL,
  battery_pct NUMERIC(5, 2) NOT NULL,
  pump_state VARCHAR(20) DEFAULT 'OFF',
  is_interpolated BOOLEAN DEFAULT FALSE,
  flagged_anomaly BOOLEAN DEFAULT FALSE,
  anomaly_reason TEXT,
  data_origin VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indices
CREATE INDEX IF NOT EXISTS idx_telemetry_sensor_ts ON telemetry_history(sensor_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_telemetry_field_ts ON telemetry_history(field_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_ingest_log_ts ON ingestion_log(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_farmer ON sessions(farmer_id);

-- 12. Team Field Memberships, SMS Audit & Farmer Settings
CREATE TABLE IF NOT EXISTS field_memberships (
  id VARCHAR(64) PRIMARY KEY,
  owner_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  member_phone VARCHAR(32) NOT NULL,
  member_email VARCHAR(128),
  member_name VARCHAR(128) NOT NULL,
  role VARCHAR(32) NOT NULL DEFAULT 'VIEWER',
  field_ids TEXT NOT NULL DEFAULT '*',
  status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
  created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS sms_alerts_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  farmer_id VARCHAR(64) NOT NULL,
  field_id VARCHAR(64) NOT NULL,
  phone VARCHAR(32) NOT NULL,
  alert_type VARCHAR(64) NOT NULL,
  message TEXT NOT NULL,
  status VARCHAR(32) NOT NULL DEFAULT 'SENT',
  sent_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS farmer_settings (
  farmer_id VARCHAR(64) PRIMARY KEY REFERENCES farmers(id) ON DELETE CASCADE,
  sms_enabled INTEGER DEFAULT 1,
  sms_phone VARCHAR(32),
  sms_critical_only INTEGER DEFAULT 1,
  demo_mode INTEGER DEFAULT 0,
  tts_mode VARCHAR(32) DEFAULT 'VOICE_ONLY',
  updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 13. Phase 2E-1 & A4-1 Alert Configuration, Preferences, Push Subscriptions & Notification Outbox
CREATE TABLE IF NOT EXISTS account_alert_configs (
  id VARCHAR(64) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL UNIQUE REFERENCES farmers(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  critical_moisture_threshold_pct REAL,
  warning_moisture_threshold_pct REAL,
  excessive_moisture_threshold_pct REAL,
  low_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
  excessive_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
  sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
  schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
  schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
  cooldown_minutes INTEGER NOT NULL DEFAULT 120,
  execution_interrupted_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  default_notification_language VARCHAR(16) NOT NULL DEFAULT 'en' CHECK (default_notification_language IN ('en', 'ta')),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  CONSTRAINT chk_acct_alert_pct_bounds CHECK (
    (critical_moisture_threshold_pct IS NULL OR (critical_moisture_threshold_pct >= 0 AND critical_moisture_threshold_pct <= 100))
    AND (warning_moisture_threshold_pct IS NULL OR (warning_moisture_threshold_pct >= 0 AND warning_moisture_threshold_pct <= 100))
    AND (excessive_moisture_threshold_pct IS NULL OR (excessive_moisture_threshold_pct >= 0 AND excessive_moisture_threshold_pct <= 100))
  ),
  CONSTRAINT chk_acct_alert_pct_order CHECK (
    (critical_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < warning_moisture_threshold_pct)
    AND (warning_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct < excessive_moisture_threshold_pct)
    AND (critical_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < excessive_moisture_threshold_pct)
  ),
  CONSTRAINT chk_acct_consecutive_bounds CHECK (
    low_moisture_consecutive_readings >= 1 AND low_moisture_consecutive_readings <= 10
    AND excessive_moisture_consecutive_readings >= 1 AND excessive_moisture_consecutive_readings <= 10
  )
);

CREATE TABLE IF NOT EXISTS field_alert_configs (
  id VARCHAR(64) PRIMARY KEY,
  field_id VARCHAR(64) NOT NULL UNIQUE REFERENCES fields(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  critical_moisture_threshold_pct REAL,
  warning_moisture_threshold_pct REAL,
  excessive_moisture_threshold_pct REAL,
  low_moisture_consecutive_readings INTEGER,
  excessive_moisture_consecutive_readings INTEGER,
  sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
  schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
  schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
  cooldown_minutes INTEGER NOT NULL DEFAULT 120,
  execution_interrupted_enabled BOOLEAN,
  overridden_fields_json TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  CONSTRAINT chk_field_alert_pct_bounds CHECK (
    (critical_moisture_threshold_pct IS NULL OR (critical_moisture_threshold_pct >= 0 AND critical_moisture_threshold_pct <= 100))
    AND (warning_moisture_threshold_pct IS NULL OR (warning_moisture_threshold_pct >= 0 AND warning_moisture_threshold_pct <= 100))
    AND (excessive_moisture_threshold_pct IS NULL OR (excessive_moisture_threshold_pct >= 0 AND excessive_moisture_threshold_pct <= 100))
  ),
  CONSTRAINT chk_field_alert_pct_order CHECK (
    (critical_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < warning_moisture_threshold_pct)
    AND (warning_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct < excessive_moisture_threshold_pct)
    AND (critical_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < excessive_moisture_threshold_pct)
  )
);

CREATE TABLE IF NOT EXISTS notification_channel_preferences (
  id VARCHAR(64) PRIMARY KEY,
  farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
  field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
  principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
  principal_id VARCHAR(64),
  scope_key VARCHAR(160) NOT NULL UNIQUE,
  push_enabled BOOLEAN,
  sms_enabled BOOLEAN,
  email_enabled BOOLEAN,
  minimum_severity VARCHAR(16),
  daily_summary_enabled BOOLEAN,
  quiet_hours_enabled BOOLEAN,
  quiet_hours_start VARCHAR(5),
  quiet_hours_end VARCHAR(5),
  timezone VARCHAR(64),
  sms_consent_at VARCHAR(64),
  email_consent_at VARCHAR(64),
  push_consent_at VARCHAR(64),
  sms_opted_out_at VARCHAR(64),
  email_opted_out_at VARCHAR(64),
  push_opted_out_at VARCHAR(64),
  preferred_language VARCHAR(16) CHECK (preferred_language IS NULL OR preferred_language IN ('en', 'ta')),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_notif_pref_min_severity CHECK (minimum_severity IS NULL OR minimum_severity IN ('INFO', 'WARNING', 'CRITICAL')),
  CONSTRAINT chk_notif_pref_principal CHECK (principal_type IN ('FARMER', 'TEAM_MEMBER'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_account_unique
  ON notification_channel_preferences(farmer_id)
  WHERE farmer_id IS NOT NULL AND field_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_field_unique
  ON notification_channel_preferences(farmer_id, field_id)
  WHERE farmer_id IS NOT NULL AND field_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notif_pref_field
  ON notification_channel_preferences(field_id);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id VARCHAR(64) PRIMARY KEY,
  principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
  principal_id VARCHAR(64) NOT NULL,
  farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
  membership_id VARCHAR(64) REFERENCES field_memberships(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh_key TEXT NOT NULL,
  auth_key TEXT NOT NULL,
  expiration_time VARCHAR(64),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_success_at VARCHAR(64),
  last_failure_at VARCHAR(64),
  CONSTRAINT chk_push_sub_principal CHECK (principal_type IN ('FARMER', 'TEAM_MEMBER'))
);

CREATE INDEX IF NOT EXISTS idx_push_subs_principal
  ON push_subscriptions(principal_type, principal_id, active);

CREATE INDEX IF NOT EXISTS idx_push_subs_farmer
  ON push_subscriptions(farmer_id, active);

CREATE TABLE IF NOT EXISTS alerts (
  id VARCHAR(64) PRIMARY KEY,
  field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
  owner_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  sensor_id VARCHAR(64) REFERENCES sensors(id) ON DELETE SET NULL,
  schedule_id VARCHAR(64) REFERENCES irrigation_schedules(id) ON DELETE SET NULL,
  execution_id VARCHAR(64) REFERENCES irrigation_executions(id) ON DELETE SET NULL,
  ingestion_event_id INTEGER,
  alert_type VARCHAR(64) NOT NULL,
  severity VARCHAR(16) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  deduplication_key VARCHAR(192) NOT NULL,
  title VARCHAR(255) NOT NULL,
  message TEXT NOT NULL,
  metric_name VARCHAR(64),
  metric_value REAL,
  threshold_value REAL,
  metadata_json TEXT,
  occurrence_count INTEGER NOT NULL DEFAULT 1,
  first_occurred_at VARCHAR(64) NOT NULL,
  last_occurred_at VARCHAR(64) NOT NULL,
  acknowledged_at VARCHAR(64),
  acknowledged_by VARCHAR(64),
  resolved_at VARCHAR(64),
  resolved_by VARCHAR(64),
  muted_until VARCHAR(64),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_alerts_severity CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
  CONSTRAINT chk_alerts_status CHECK (status IN ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'MUTED'))
);

CREATE INDEX IF NOT EXISTS idx_alerts_field_status
  ON alerts(field_id, status, last_occurred_at DESC);

CREATE INDEX IF NOT EXISTS idx_alerts_owner_status
  ON alerts(owner_id, status, severity);

CREATE INDEX IF NOT EXISTS idx_alerts_dedup_lookup
  ON alerts(field_id, deduplication_key, status);

CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_open_dedup_unique
  ON alerts(field_id, deduplication_key)
  WHERE status IN ('ACTIVE', 'ACKNOWLEDGED', 'MUTED');

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id VARCHAR(64) PRIMARY KEY,
  alert_id VARCHAR(64) REFERENCES alerts(id) ON DELETE CASCADE,
  field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
  recipient_principal_type VARCHAR(32) NOT NULL,
  recipient_principal_id VARCHAR(64) NOT NULL,
  recipient_farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  recipient_membership_id VARCHAR(64) REFERENCES field_memberships(id) ON DELETE SET NULL,
  recipient_role VARCHAR(16) NOT NULL,
  channel VARCHAR(16) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
  idempotency_key VARCHAR(192) NOT NULL UNIQUE,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_retry_at VARCHAR(64),
  provider_message_id VARCHAR(192),
  provider_status VARCHAR(64),
  last_error TEXT,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  sent_at VARCHAR(64),
  delivered_at VARCHAR(64),
  failed_at VARCHAR(64),
  CONSTRAINT chk_notif_deliv_principal CHECK (recipient_principal_type IN ('FARMER', 'TEAM_MEMBER')),
  CONSTRAINT chk_notif_deliv_role CHECK (recipient_role IN ('OWNER', 'MANAGER', 'VIEWER')),
  CONSTRAINT chk_notif_deliv_channel CHECK (channel IN ('PUSH', 'SMS', 'EMAIL')),
  CONSTRAINT chk_notif_deliv_status CHECK (status IN ('QUEUED', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_PENDING', 'SUBMISSION_UNKNOWN', 'FAILED', 'CANCELLED'))
);

CREATE INDEX IF NOT EXISTS idx_notif_deliv_pending_retry
  ON notification_deliveries(status, next_retry_at)
  WHERE status IN ('QUEUED', 'RETRY_PENDING');

CREATE INDEX IF NOT EXISTS idx_notif_deliv_alert_channel
  ON notification_deliveries(alert_id, channel);

CREATE INDEX IF NOT EXISTS idx_notif_deliv_recipient
  ON notification_deliveries(recipient_principal_type, recipient_principal_id);

CREATE INDEX IF NOT EXISTS idx_notif_deliv_provider_msg
  ON notification_deliveries(provider_message_id);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_deliv_sms_email_provider_msg_unique
  ON notification_deliveries(channel, provider_message_id)
  WHERE channel IN ('SMS', 'EMAIL') AND provider_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
  id VARCHAR(64) PRIMARY KEY,
  delivery_id VARCHAR(64) NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  provider VARCHAR(64) NOT NULL,
  provider_message_id VARCHAR(192),
  request_timestamp VARCHAR(64) NOT NULL,
  response_timestamp VARCHAR(64),
  response_status INTEGER,
  error_code VARCHAR(64),
  error_message TEXT,
  result VARCHAR(32) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_notif_attempt_result CHECK (
    result IN ('ACCEPTED', 'SENT', 'DELIVERED', 'RETRYABLE_FAILURE', 'PERMANENT_FAILURE', 'SUBMISSION_UNKNOWN', 'CANCELLED')
  ),
  UNIQUE(delivery_id, attempt_number)
);

CREATE INDEX IF NOT EXISTS idx_notif_attempts_delivery
  ON notification_delivery_attempts(delivery_id, attempt_number);

CREATE TABLE IF NOT EXISTS notification_webhook_events (
  id VARCHAR(64) PRIMARY KEY,
  provider VARCHAR(32) NOT NULL,
  event_key VARCHAR(255) NOT NULL,
  event_type VARCHAR(64) NOT NULL,
  provider_message_id VARCHAR(192),
  delivery_id VARCHAR(64) REFERENCES notification_deliveries(id) ON DELETE SET NULL,
  status_applied VARCHAR(32),
  received_at VARCHAR(64) NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_notif_webhook_provider CHECK (provider IN ('twilio', 'sendgrid')),
  CONSTRAINT uq_notif_webhook_provider_event UNIQUE (provider, event_key)
);

CREATE INDEX IF NOT EXISTS idx_notif_webhook_msg
  ON notification_webhook_events(provider, provider_message_id);

CREATE TABLE IF NOT EXISTS notification_suppressions (
  id VARCHAR(64) PRIMARY KEY,
  channel VARCHAR(16) NOT NULL,
  destination_hmac VARCHAR(128) NOT NULL,
  reason VARCHAR(64) NOT NULL,
  source_provider VARCHAR(32) NOT NULL,
  source_event VARCHAR(128),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  suppressed_at VARCHAR(64) NOT NULL,
  lifted_at VARCHAR(64),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT chk_notif_suppression_channel CHECK (channel IN ('SMS', 'EMAIL')),
  CONSTRAINT uq_notif_suppression_channel_dest UNIQUE (channel, destination_hmac)
);

CREATE INDEX IF NOT EXISTS idx_notif_suppression_lookup
  ON notification_suppressions(channel, destination_hmac, active);

CREATE TABLE IF NOT EXISTS notification_templates (
  id VARCHAR(64) PRIMARY KEY,
  name VARCHAR(96) NOT NULL DEFAULT 'Existing notification template'
    CHECK (length(trim(name)) BETWEEN 1 AND 96),
  farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  field_id VARCHAR(64),
  alert_type VARCHAR(64) NOT NULL CHECK (alert_type IN (
    'LOW_SOIL_MOISTURE_CRITICAL',
    'LOW_SOIL_MOISTURE_WARNING',
    'EXCESSIVE_SOIL_MOISTURE',
    'SENSOR_OFFLINE',
    'IRRIGATION_SCHEDULE_DELAY',
    'IRRIGATION_EXECUTION_FAILURE'
  )),
  channel VARCHAR(16) NOT NULL CHECK (channel IN ('SMS', 'EMAIL', 'PUSH')),
  language VARCHAR(16) NOT NULL CHECK (language IN ('en', 'ta')),
  subject_template TEXT,
  title_template TEXT,
  body_template TEXT NOT NULL CHECK (length(trim(body_template)) > 0),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (field_id, farmer_id) REFERENCES fields(id, farmer_id) ON DELETE CASCADE,
  CONSTRAINT chk_notification_template_channel_content CHECK (
    (channel = 'SMS' AND subject_template IS NULL AND title_template IS NULL)
    OR (channel = 'EMAIL' AND subject_template IS NOT NULL AND length(trim(subject_template)) > 0 AND title_template IS NULL)
    OR (channel = 'PUSH' AND subject_template IS NULL AND title_template IS NOT NULL AND length(trim(title_template)) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_templates_account_unique
  ON notification_templates(farmer_id, alert_type, channel, language)
  WHERE field_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_templates_field_unique
  ON notification_templates(farmer_id, field_id, alert_type, channel, language)
  WHERE field_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_templates_lookup
  ON notification_templates(farmer_id, field_id, alert_type, channel, language, enabled);
