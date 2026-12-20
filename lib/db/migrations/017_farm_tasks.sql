-- =============================================================================
-- Migration 017: Today's Farm Schedule (General Farmer Daily Tasks)
-- Additive, idempotent migration for PostgreSQL and SQLite.
-- Kept completely separate from irrigation_schedules & irrigation_executions.
-- =============================================================================

CREATE TABLE IF NOT EXISTS farm_tasks (
  id VARCHAR(64) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  field_id VARCHAR(64) REFERENCES fields(id) ON DELETE SET NULL,
  title VARCHAR(160) NOT NULL,
  description TEXT,
  task_date VARCHAR(16) NOT NULL,
  start_time VARCHAR(8) NOT NULL,
  end_time VARCHAR(8) NOT NULL,
  duration_minutes INTEGER NOT NULL,
  spans_overnight INTEGER NOT NULL DEFAULT 0,
  category VARCHAR(48) NOT NULL DEFAULT 'OTHER',
  notes TEXT,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  completed_at VARCHAR(64),
  created_at VARCHAR(64) NOT NULL,
  updated_at VARCHAR(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_farm_tasks_farmer_date
  ON farm_tasks(farmer_id, task_date, start_time);
