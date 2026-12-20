DO $migration$
DECLARE
  has_outcomes BOOLEAN;
  vol_not_null BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(761204914);

  CREATE TABLE IF NOT EXISTS irrigation_executions (
    id VARCHAR(64) PRIMARY KEY,
    field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
    farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
    schedule_id VARCHAR(64) NOT NULL REFERENCES irrigation_schedules(id) ON DELETE CASCADE,
    prediction_id VARCHAR(64) REFERENCES irrigation_predictions(id) ON DELETE SET NULL,
    cycle_group_id VARCHAR(128),
    cycle_index INTEGER,
    planned_start_time VARCHAR(64),
    planned_duration_minutes INTEGER,
    planned_volume_liters REAL,
    planned_irrigation_method VARCHAR(64),
    actual_start_time VARCHAR(64),
    actual_end_time VARCHAR(64),
    actual_duration_minutes INTEGER,
    actual_volume_liters REAL,
    actual_irrigation_method VARCHAR(64),
    execution_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    data_origin VARCHAR(32) NOT NULL DEFAULT 'FARMER_REPORTED',
    volume_source VARCHAR(32),
    duration_source VARCHAR(32),
    interrupted BOOLEAN NOT NULL DEFAULT FALSE,
    deviation_reason TEXT,
    farmer_notes TEXT,
    recorded_by VARCHAR(64),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_executions_field_time
    ON irrigation_executions(field_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_executions_farmer
    ON irrigation_executions(farmer_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_unique_active_schedule
    ON irrigation_executions(schedule_id)
    WHERE execution_status <> 'CANCELLED';

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'irrigation_outcomes'
  ) INTO has_outcomes;

  IF NOT has_outcomes THEN
    CREATE TABLE IF NOT EXISTS irrigation_outcomes (
      id VARCHAR(64) PRIMARY KEY,
      prediction_id VARCHAR(64),
      schedule_id VARCHAR(64) REFERENCES irrigation_schedules(id) ON DELETE SET NULL,
      execution_id VARCHAR(64) REFERENCES irrigation_executions(id) ON DELETE SET NULL,
      field_id VARCHAR(64) NOT NULL,
      farmer_id VARCHAR(64) NOT NULL,
      irrigation_method VARCHAR(64),
      actual_irrigation_at VARCHAR(64) NOT NULL,
      actual_volume_liters REAL,
      actual_duration_minutes REAL,
      source VARCHAR(32) NOT NULL,
      data_origin VARCHAR(32) NOT NULL DEFAULT 'FARMER_REPORTED',
      volume_source VARCHAR(32),
      duration_source VARCHAR(32),
      review_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
      eligibility_status VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION',
      validation_notes TEXT,
      observed_moisture_before_pct REAL,
      observed_moisture_after_pct REAL,
      farmer_feedback TEXT,
      notes TEXT,
      reviewed_by VARCHAR(64),
      reviewed_at VARCHAR(64),
      created_at VARCHAR(64) NOT NULL,
      updated_at VARCHAR(64)
    );
  ELSE
    SELECT (is_nullable = 'NO') INTO vol_not_null
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'irrigation_outcomes'
       AND column_name = 'actual_volume_liters';

    IF COALESCE(vol_not_null, FALSE) THEN
      ALTER TABLE irrigation_outcomes ALTER COLUMN actual_volume_liters DROP NOT NULL;
    END IF;

    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS schedule_id VARCHAR(64);
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS execution_id VARCHAR(64);
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS irrigation_method VARCHAR(64);
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS actual_duration_minutes REAL;
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS data_origin VARCHAR(32) NOT NULL DEFAULT 'FARMER_REPORTED';
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS volume_source VARCHAR(32);
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS duration_source VARCHAR(32);
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS eligibility_status VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION';
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS validation_notes TEXT;
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS observed_moisture_before_pct REAL;
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS observed_moisture_after_pct REAL;
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS farmer_feedback TEXT;
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS notes TEXT;
    ALTER TABLE irrigation_outcomes ADD COLUMN IF NOT EXISTS updated_at VARCHAR(64);
  END IF;

  CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_field_time
    ON irrigation_outcomes(field_id, actual_irrigation_at);
  CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_review
    ON irrigation_outcomes(review_status, actual_irrigation_at);
  CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_schedule
    ON irrigation_outcomes(schedule_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_unique_execution
    ON irrigation_outcomes(execution_id)
    WHERE execution_id IS NOT NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED';
  CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_unique_schedule_no_exec
    ON irrigation_outcomes(schedule_id)
    WHERE schedule_id IS NOT NULL AND execution_id IS NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED';
END $migration$;
