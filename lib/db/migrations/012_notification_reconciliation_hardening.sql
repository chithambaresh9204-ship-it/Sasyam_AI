DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(761204921);

  -- Enforce one logical SMS/Email delivery per provider message ID so late reconciliation
  -- callbacks cannot attach a single Twilio SID or SendGrid X-Message-Id to multiple rows.
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'notification_deliveries'
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_deliv_sms_email_provider_msg_unique
      ON notification_deliveries(channel, provider_message_id)
      WHERE channel IN ('SMS', 'EMAIL') AND provider_message_id IS NOT NULL;
  END IF;
END $migration$;
