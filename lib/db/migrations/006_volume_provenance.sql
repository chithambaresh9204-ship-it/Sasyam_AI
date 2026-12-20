DO $migration$
DECLARE
  has_outcomes BOOLEAN;
  has_executions BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(761204915);

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'irrigation_outcomes'
  ) INTO has_outcomes;

  IF has_outcomes THEN
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS measurement_reference VARCHAR(128);

    -- Classify legacy records accurately without marking historical records as flow-meter verified.
    UPDATE irrigation_outcomes
       SET volume_source = CASE
             WHEN UPPER(COALESCE(data_origin, '')) = 'SIMULATED'
               OR UPPER(COALESCE(source, '')) = 'SIMULATED'
               THEN 'SIMULATED'
             WHEN UPPER(COALESCE(data_origin, '')) IN ('FARMER_REPORTED', 'OPERATOR_ENTERED', 'SENSOR_MEASURED')
               THEN UPPER(data_origin)
             ELSE 'UNVERIFIED_LEGACY'
           END
     WHERE actual_volume_liters IS NOT NULL
       AND (volume_source IS NULL OR TRIM(volume_source) = '' OR UPPER(volume_source) = 'LIVE_INGEST');

    -- Fail closed: any historical record lacking verified flow-meter reference cannot remain ML-ready LIVE_INGEST/VALIDATED.
    UPDATE irrigation_outcomes
       SET data_origin = CASE
             WHEN UPPER(COALESCE(source, '')) = 'SIMULATED' THEN 'SIMULATED'
             ELSE 'FARMER_REPORTED'
           END,
           eligibility_status = CASE
             WHEN review_status = 'REJECTED' THEN 'REJECTED'
             ELSE 'NOT_ELIGIBLE'
           END
     WHERE (
         UPPER(COALESCE(data_origin, '')) = 'LIVE_INGEST'
         OR UPPER(COALESCE(source, '')) = 'LIVE_INGEST'
       )
       AND (
         UPPER(COALESCE(volume_source, '')) <> 'VERIFIED_FLOW_METER'
         OR measurement_reference IS NULL
         OR TRIM(measurement_reference) = ''
       );
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'irrigation_executions'
  ) INTO has_executions;

  IF has_executions THEN
    ALTER TABLE irrigation_executions ADD COLUMN IF NOT EXISTS measurement_reference VARCHAR(128);
  END IF;
END $migration$;
