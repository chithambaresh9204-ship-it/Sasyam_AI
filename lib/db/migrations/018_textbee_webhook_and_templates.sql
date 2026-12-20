-- =============================================================================
-- Migration 018: TextBee Webhook Provider & Multilingual SMS Templates (en, ta, hi, kn)
-- Additive, idempotent migration for PostgreSQL.
-- =============================================================================

DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(761204922);

  -- 1. Allow 'textbee' in notification_webhook_events.provider
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'notification_webhook_events'
  ) THEN
    ALTER TABLE notification_webhook_events DROP CONSTRAINT IF EXISTS chk_notif_webhook_provider;
    ALTER TABLE notification_webhook_events
      ADD CONSTRAINT chk_notif_webhook_provider
      CHECK (provider IN ('twilio', 'sendgrid', 'textbee'));
  END IF;

  -- 2. Expand notification_templates.language CHECK constraint to ('en', 'ta', 'hi', 'kn')
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'notification_templates'
  ) THEN
    ALTER TABLE notification_templates DROP CONSTRAINT IF EXISTS chk_notification_template_language;
    ALTER TABLE notification_templates
      ADD CONSTRAINT chk_notification_template_language
      CHECK (language IN ('en', 'ta', 'hi', 'kn'));
  END IF;

  -- 3. Expand farmers.preferred_language CHECK constraint to ('en', 'ta', 'hi', 'kn')
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'farmers'
  ) THEN
    ALTER TABLE farmers DROP CONSTRAINT IF EXISTS chk_farmers_preferred_language;
    ALTER TABLE farmers
      ADD CONSTRAINT chk_farmers_preferred_language
      CHECK (preferred_language IN ('en', 'ta', 'hi', 'kn'));
  END IF;

  -- 4. Expand account_alert_configs.default_notification_language CHECK constraint to ('en', 'ta', 'hi', 'kn')
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'account_alert_configs'
  ) THEN
    ALTER TABLE account_alert_configs DROP CONSTRAINT IF EXISTS chk_account_alert_default_language;
    ALTER TABLE account_alert_configs
      ADD CONSTRAINT chk_account_alert_default_language
      CHECK (default_notification_language IN ('en', 'ta', 'hi', 'kn'));
  END IF;

  -- 5. Expand notification_channel_preferences.preferred_language CHECK constraint to ('en', 'ta', 'hi', 'kn')
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name = 'notification_channel_preferences'
  ) THEN
    ALTER TABLE notification_channel_preferences DROP CONSTRAINT IF EXISTS chk_channel_pref_language;
    ALTER TABLE notification_channel_preferences
      ADD CONSTRAINT chk_channel_pref_language
      CHECK (preferred_language IS NULL OR preferred_language IN ('en', 'ta', 'hi', 'kn'));
  END IF;
END $migration$;
