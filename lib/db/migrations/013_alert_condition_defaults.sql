-- =============================================================================
-- Migration 013: Account-Level Alert Condition Defaults & Field Inheritance
-- Additive, idempotent migration for PostgreSQL and SQLite.
-- =============================================================================

CREATE TABLE IF NOT EXISTS account_alert_configs (
  id VARCHAR(64) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL UNIQUE REFERENCES farmers(id) ON DELETE CASCADE,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  critical_moisture_threshold_pct REAL,
  warning_moisture_threshold_pct REAL,
  excessive_moisture_threshold_pct REAL,
  low_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
  excessive_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
  sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
  schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
  schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
  cooldown_minutes INTEGER NOT NULL DEFAULT 120,
  execution_interrupted_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  CONSTRAINT chk_acct_alert_pct_bounds CHECK (
    (critical_moisture_threshold_pct IS NULL OR (critical_moisture_threshold_pct >= 0 AND critical_moisture_threshold_pct <= 100))
    AND (warning_moisture_threshold_pct IS NULL OR (warning_moisture_threshold_pct >= 0 AND warning_moisture_threshold_pct <= 100))
    AND (excessive_moisture_threshold_pct IS NULL OR (excessive_moisture_threshold_pct >= 0 AND excessive_moisture_threshold_pct <= 100))
  ),
  CONSTRAINT chk_acct_alert_pct_order CHECK (
    (critical_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < warning_moisture_threshold_pct)
    AND (warning_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct < excessive_moisture_threshold_pct)
    AND (critical_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < excessive_moisture_threshold_pct)
  ),
  CONSTRAINT chk_acct_consecutive_bounds CHECK (
    low_moisture_consecutive_readings >= 1 AND low_moisture_consecutive_readings <= 10
    AND excessive_moisture_consecutive_readings >= 1 AND excessive_moisture_consecutive_readings <= 10
  )
);

CREATE INDEX IF NOT EXISTS idx_account_alert_configs_farmer
  ON account_alert_configs(farmer_id);

ALTER TABLE field_alert_configs
  ADD COLUMN IF NOT EXISTS low_moisture_consecutive_readings INTEGER;

ALTER TABLE field_alert_configs
  ADD COLUMN IF NOT EXISTS excessive_moisture_consecutive_readings INTEGER;

ALTER TABLE field_alert_configs
  ADD COLUMN IF NOT EXISTS execution_interrupted_enabled BOOLEAN;

ALTER TABLE field_alert_configs
  ADD COLUMN IF NOT EXISTS overridden_fields_json TEXT;
