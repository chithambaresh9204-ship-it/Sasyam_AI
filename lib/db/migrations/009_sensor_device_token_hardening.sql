DO $migration$
BEGIN
  PERFORM pg_advisory_xact_lock(761204918);

  ALTER TABLE IF EXISTS sensors
    ADD COLUMN IF NOT EXISTS device_token_hash VARCHAR(128);

  ALTER TABLE IF EXISTS sensors
    ADD COLUMN IF NOT EXISTS device_token_prefix VARCHAR(24);

  ALTER TABLE IF EXISTS sensors
    ADD COLUMN IF NOT EXISTS device_token_created_at VARCHAR(64);

  CREATE INDEX IF NOT EXISTS idx_sensors_device_token_hash
    ON sensors(device_token_hash)
    WHERE device_token_hash IS NOT NULL;
END $migration$;
