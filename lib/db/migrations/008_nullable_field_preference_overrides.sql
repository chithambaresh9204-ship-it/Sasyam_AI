DO $migration$
DECLARE
  has_prefs BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(761204917);

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'notification_channel_preferences'
  ) INTO has_prefs;

  IF has_prefs THEN
    ALTER TABLE notification_channel_preferences ALTER COLUMN push_enabled DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN push_enabled DROP DEFAULT;
    ALTER TABLE notification_channel_preferences ALTER COLUMN sms_enabled DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN sms_enabled DROP DEFAULT;
    ALTER TABLE notification_channel_preferences ALTER COLUMN email_enabled DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN email_enabled DROP DEFAULT;
    ALTER TABLE notification_channel_preferences ALTER COLUMN minimum_severity DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN minimum_severity DROP DEFAULT;
    ALTER TABLE notification_channel_preferences ALTER COLUMN daily_summary_enabled DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN daily_summary_enabled DROP DEFAULT;
    ALTER TABLE notification_channel_preferences ALTER COLUMN quiet_hours_enabled DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN quiet_hours_enabled DROP DEFAULT;
    ALTER TABLE notification_channel_preferences ALTER COLUMN timezone DROP NOT NULL;
    ALTER TABLE notification_channel_preferences ALTER COLUMN timezone DROP DEFAULT;

    ALTER TABLE notification_channel_preferences DROP CONSTRAINT IF EXISTS chk_notif_pref_min_severity;
    ALTER TABLE notification_channel_preferences
      ADD CONSTRAINT chk_notif_pref_min_severity
      CHECK (minimum_severity IS NULL OR minimum_severity IN ('INFO', 'WARNING', 'CRITICAL'));
  END IF;
END $migration$;
