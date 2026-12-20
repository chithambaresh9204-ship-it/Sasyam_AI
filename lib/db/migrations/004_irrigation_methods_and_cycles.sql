DO $migration$
DECLARE
  has_fields BOOLEAN;
  has_schedules BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(761204913);

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'fields'
  ) INTO has_fields;

  IF has_fields THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'fields'
         AND column_name = 'irrigation_method_recommendation'
    ) THEN
      ALTER TABLE fields ADD COLUMN irrigation_method_recommendation VARCHAR(64);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'fields'
         AND column_name = 'irrigation_method'
    ) THEN
      ALTER TABLE fields ADD COLUMN irrigation_method VARCHAR(64);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'fields'
         AND column_name = 'irrigation_method_confirmed'
    ) THEN
      ALTER TABLE fields ADD COLUMN irrigation_method_confirmed BOOLEAN NOT NULL DEFAULT FALSE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'fields'
         AND column_name = 'irrigation_method_source'
    ) THEN
      ALTER TABLE fields ADD COLUMN irrigation_method_source VARCHAR(32);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'fields'
         AND column_name = 'irrigation_method_updated_at'
    ) THEN
      ALTER TABLE fields ADD COLUMN irrigation_method_updated_at TIMESTAMP WITH TIME ZONE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'fields'
         AND column_name = 'max_cycle_duration_min'
    ) THEN
      ALTER TABLE fields ADD COLUMN max_cycle_duration_min INTEGER DEFAULT 60;
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM information_schema.tables
     WHERE table_schema = current_schema()
       AND table_name = 'irrigation_schedules'
  ) INTO has_schedules;

  IF has_schedules THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND column_name = 'irrigation_method'
    ) THEN
      ALTER TABLE irrigation_schedules ADD COLUMN irrigation_method VARCHAR(64);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND column_name = 'cycle_group_id'
    ) THEN
      ALTER TABLE irrigation_schedules ADD COLUMN cycle_group_id VARCHAR(128);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND column_name = 'cycle_index'
    ) THEN
      ALTER TABLE irrigation_schedules ADD COLUMN cycle_index INTEGER;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND column_name = 'total_cycles'
    ) THEN
      ALTER TABLE irrigation_schedules ADD COLUMN total_cycles INTEGER;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND column_name = 'soak_interval_minutes'
    ) THEN
      ALTER TABLE irrigation_schedules ADD COLUMN soak_interval_minutes INTEGER;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND column_name = 'explanation_json'
    ) THEN
      ALTER TABLE irrigation_schedules ADD COLUMN explanation_json TEXT;
    END IF;

    CREATE INDEX IF NOT EXISTS idx_schedules_cycle_group ON irrigation_schedules(cycle_group_id);
  END IF;
END
$migration$;
