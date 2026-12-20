DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(761204920);

  -- Allow explicit uncertain provider submission outcome ('SUBMISSION_UNKNOWN') without fabricating SENT/DELIVERED
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'notification_deliveries'
  ) THEN
    ALTER TABLE notification_deliveries DROP CONSTRAINT IF EXISTS chk_notif_deliv_status;
    ALTER TABLE notification_deliveries
      ADD CONSTRAINT chk_notif_deliv_status
      CHECK (status IN ('QUEUED', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_PENDING', 'SUBMISSION_UNKNOWN', 'FAILED', 'CANCELLED'));
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'notification_delivery_attempts'
  ) THEN
    ALTER TABLE notification_delivery_attempts DROP CONSTRAINT IF EXISTS chk_notif_attempt_result;
    ALTER TABLE notification_delivery_attempts
      ADD CONSTRAINT chk_notif_attempt_result
      CHECK (result IN ('ACCEPTED', 'SENT', 'DELIVERED', 'RETRYABLE_FAILURE', 'PERMANENT_FAILURE', 'SUBMISSION_UNKNOWN', 'CANCELLED'));
  END IF;

  -- Provider webhook event tracking & deduplication (SendGrid sg_event_id, Twilio composite status/inbound key)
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

  -- Keyed HMAC destination suppression list for STOP / bounce / spamreport / unsubscribe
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
END $migration$;
