DO $migration$
DECLARE
  has_telemetry_history BOOLEAN;
  has_is_spike_flagged BOOLEAN;
  has_flagged_anomaly BOOLEAN;
  has_is_interpolated BOOLEAN;
  has_anomaly_reason BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(761204913);

  SELECT to_regclass('telemetry_history') IS NOT NULL
    INTO has_telemetry_history;
  IF NOT has_telemetry_history THEN
    RETURN;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'telemetry_history'
       AND column_name = 'is_spike_flagged'
  ) INTO has_is_spike_flagged;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'telemetry_history'
       AND column_name = 'flagged_anomaly'
  ) INTO has_flagged_anomaly;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'telemetry_history'
       AND column_name = 'is_interpolated'
  ) INTO has_is_interpolated;

  SELECT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'telemetry_history'
       AND column_name = 'anomaly_reason'
  ) INTO has_anomaly_reason;

  IF NOT has_is_interpolated THEN
    ALTER TABLE telemetry_history
      ADD COLUMN is_interpolated BOOLEAN NOT NULL DEFAULT FALSE;
  END IF;

  IF NOT has_flagged_anomaly THEN
    ALTER TABLE telemetry_history
      ADD COLUMN flagged_anomaly BOOLEAN NOT NULL DEFAULT FALSE;
    IF has_is_spike_flagged THEN
      UPDATE telemetry_history
         SET flagged_anomaly = COALESCE(is_spike_flagged, FALSE);
    END IF;
  END IF;

  IF NOT has_anomaly_reason THEN
    ALTER TABLE telemetry_history
      ADD COLUMN anomaly_reason TEXT;
  END IF;
END
$migration$;
