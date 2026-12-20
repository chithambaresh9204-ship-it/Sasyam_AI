-- =============================================================================
-- Migration 016: Notification Template Localization & Language Preferences
-- Additive, idempotent migration for PostgreSQL and SQLite.
-- Preserves migrations 014 and 015 and all existing English template records.
-- =============================================================================

-- 1. Expand notification_templates.language CHECK constraint to ('en', 'ta')
DO $$
DECLARE
  constraint_name TEXT;
BEGIN
  SELECT c.conname INTO constraint_name
  FROM pg_constraint c
  WHERE c.conrelid = 'notification_templates'::regclass
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%language%'
    AND c.conname <> 'chk_notification_template_language'
  LIMIT 1;

  IF constraint_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE notification_templates DROP CONSTRAINT %I', constraint_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'notification_templates'::regclass
      AND conname = 'chk_notification_template_language'
  ) THEN
    ALTER TABLE notification_templates
      ADD CONSTRAINT chk_notification_template_language
      CHECK (language IN ('en', 'ta'));
  END IF;
END $$;

-- 2. Explicit preferred notification language for authenticated farmers
ALTER TABLE farmers
  ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(16) NOT NULL DEFAULT 'en';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'farmers'::regclass
      AND conname = 'chk_farmers_preferred_language'
  ) THEN
    ALTER TABLE farmers
      ADD CONSTRAINT chk_farmers_preferred_language
      CHECK (preferred_language IN ('en', 'ta'));
  END IF;
END $$;

-- 3. Account-level default notification language
ALTER TABLE account_alert_configs
  ADD COLUMN IF NOT EXISTS default_notification_language VARCHAR(16) NOT NULL DEFAULT 'en';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'account_alert_configs'::regclass
      AND conname = 'chk_acct_default_notification_language'
  ) THEN
    ALTER TABLE account_alert_configs
      ADD CONSTRAINT chk_acct_default_notification_language
      CHECK (default_notification_language IN ('en', 'ta'));
  END IF;
END $$;

-- 4. Explicit per-principal / per-team-member preference language (nullable for inheritance)
ALTER TABLE notification_channel_preferences
  ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(16);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'notification_channel_preferences'::regclass
      AND conname = 'chk_notif_pref_language'
  ) THEN
    ALTER TABLE notification_channel_preferences
      ADD CONSTRAINT chk_notif_pref_language
      CHECK (preferred_language IS NULL OR preferred_language IN ('en', 'ta'));
  END IF;
END $$;
