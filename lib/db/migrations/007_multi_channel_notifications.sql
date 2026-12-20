DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(761204916);

  -- A. Per-Field Alert Threshold & Timing Configuration
  CREATE TABLE IF NOT EXISTS field_alert_configs (
    id VARCHAR(64) PRIMARY KEY,
    field_id VARCHAR(64) NOT NULL UNIQUE REFERENCES fields(id) ON DELETE CASCADE,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    critical_moisture_threshold_pct REAL,
    warning_moisture_threshold_pct REAL,
    excessive_moisture_threshold_pct REAL,
    sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
    schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
    schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
    cooldown_minutes INTEGER NOT NULL DEFAULT 120,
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

  -- B. Account-Level & Per-Field Notification Channel Preferences
  CREATE TABLE IF NOT EXISTS notification_channel_preferences (
    id VARCHAR(64) PRIMARY KEY,
    farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
    field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
    principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
    principal_id VARCHAR(64),
    scope_key VARCHAR(160) NOT NULL UNIQUE,
    push_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    sms_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    minimum_severity VARCHAR(16) NOT NULL DEFAULT 'WARNING',
    daily_summary_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    quiet_hours_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    quiet_hours_start VARCHAR(5),
    quiet_hours_end VARCHAR(5),
    timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
    sms_consent_at VARCHAR(64),
    email_consent_at VARCHAR(64),
    push_consent_at VARCHAR(64),
    sms_opted_out_at VARCHAR(64),
    email_opted_out_at VARCHAR(64),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT chk_notif_pref_min_severity CHECK (minimum_severity IN ('INFO', 'WARNING', 'CRITICAL')),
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

  -- C. Browser Web Push Subscriptions (Farmer & Authorized Team Member Principals)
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

  -- D. Persistent Alert Lifecycle Entity (Independent of Delivery)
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

  -- E. Durable Multi-Channel Notification Outbox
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
    CONSTRAINT chk_notif_deliv_status CHECK (status IN ('QUEUED', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_PENDING', 'FAILED', 'CANCELLED'))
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

  -- F. Per-Attempt Notification Audit History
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
      result IN ('ACCEPTED', 'SENT', 'DELIVERED', 'RETRYABLE_FAILURE', 'PERMANENT_FAILURE', 'CANCELLED')
    ),
    CONSTRAINT uq_notif_delivery_attempt_num UNIQUE (delivery_id, attempt_number)
  );

  CREATE INDEX IF NOT EXISTS idx_notif_attempts_delivery
    ON notification_delivery_attempts(delivery_id, attempt_number);
END $migration$;
