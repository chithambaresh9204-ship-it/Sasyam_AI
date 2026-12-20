DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(761204919);

  ALTER TABLE IF EXISTS notification_channel_preferences
    ADD COLUMN IF NOT EXISTS push_opted_out_at VARCHAR(64);
END $migration$;
