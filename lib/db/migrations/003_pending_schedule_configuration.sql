ALTER TABLE irrigation_schedules
  ALTER COLUMN scheduled_time DROP NOT NULL;

ALTER TABLE irrigation_schedules
  ALTER COLUMN duration_minutes DROP NOT NULL;
