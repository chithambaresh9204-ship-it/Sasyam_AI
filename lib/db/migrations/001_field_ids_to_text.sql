DO $migration$
DECLARE
  field_id_type TEXT;
  reading_field_id_type TEXT;
  has_sensor_readings BOOLEAN;
BEGIN
  PERFORM pg_advisory_xact_lock(761204913);

  SELECT data_type
    INTO field_id_type
    FROM information_schema.columns
   WHERE table_schema = current_schema()
     AND table_name = 'fields'
     AND column_name = 'id';

  SELECT to_regclass('sensor_readings') IS NOT NULL
    INTO has_sensor_readings;

  IF has_sensor_readings THEN
    SELECT data_type
      INTO reading_field_id_type
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'sensor_readings'
       AND column_name = 'field_id';

    IF field_id_type IN ('smallint', 'integer', 'bigint')
       OR reading_field_id_type IN ('smallint', 'integer', 'bigint') THEN
      ALTER TABLE sensor_readings
      DROP CONSTRAINT IF EXISTS sensor_readings_field_id_fkey;

      IF reading_field_id_type IN ('smallint', 'integer', 'bigint') THEN
      ALTER TABLE sensor_readings
        ALTER COLUMN field_id TYPE VARCHAR(64)
        USING field_id::text;
      END IF;

      IF field_id_type IN ('smallint', 'integer', 'bigint') THEN
      ALTER TABLE fields
        ALTER COLUMN id TYPE VARCHAR(64)
        USING id::text;
      ALTER TABLE fields
        ALTER COLUMN id DROP DEFAULT;
      END IF;

      ALTER TABLE sensor_readings
        ADD CONSTRAINT sensor_readings_field_id_fkey
        FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE;
    END IF;
  ELSIF field_id_type IN ('smallint', 'integer', 'bigint') THEN
    ALTER TABLE fields
      ALTER COLUMN id TYPE VARCHAR(64)
      USING id::text;
    ALTER TABLE fields
      ALTER COLUMN id DROP DEFAULT;
  END IF;
END
$migration$;
