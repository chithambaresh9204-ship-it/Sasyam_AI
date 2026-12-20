CREATE TABLE IF NOT EXISTS irrigation_predictions (
  id VARCHAR(64) PRIMARY KEY,
  field_id VARCHAR(64) NOT NULL,
  farmer_id VARCHAR(64) NOT NULL,
  created_at VARCHAR(64) NOT NULL,
  sensor_timestamp VARCHAR(64) NOT NULL,
  weather_fetched_at VARCHAR(64),
  sensor_source VARCHAR(32) NOT NULL,
  weather_source VARCHAR(32),
  input_json TEXT NOT NULL,
  recommendation_json TEXT NOT NULL,
  advisory_version VARCHAR(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_irrigation_predictions_field_created
  ON irrigation_predictions(field_id, created_at);

CREATE TABLE IF NOT EXISTS irrigation_executions (
  id VARCHAR(64) PRIMARY KEY,
  field_id VARCHAR(64) NOT NULL,
  farmer_id VARCHAR(64) NOT NULL,
  schedule_id VARCHAR(64) NOT NULL,
  prediction_id VARCHAR(64),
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
  measurement_reference VARCHAR(128),
  interrupted BOOLEAN NOT NULL DEFAULT FALSE,
  deviation_reason TEXT,
  farmer_notes TEXT,
  recorded_by VARCHAR(64),
  created_at VARCHAR(64),
  updated_at VARCHAR(64)
);

CREATE TABLE IF NOT EXISTS irrigation_outcomes (
  id VARCHAR(64) PRIMARY KEY,
  prediction_id VARCHAR(64),
  schedule_id VARCHAR(64),
  execution_id VARCHAR(64),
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
  measurement_reference VARCHAR(128),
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

CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_field_time
  ON irrigation_outcomes(field_id, actual_irrigation_at);

CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_review
  ON irrigation_outcomes(review_status, actual_irrigation_at);
