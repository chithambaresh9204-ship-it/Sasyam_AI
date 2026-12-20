CREATE UNIQUE INDEX IF NOT EXISTS idx_fields_id_farmer_unique
  ON fields(id, farmer_id);

CREATE TABLE IF NOT EXISTS notification_templates (
  id VARCHAR(64) PRIMARY KEY,
  farmer_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
  field_id VARCHAR(64),
  alert_type VARCHAR(64) NOT NULL CHECK (alert_type IN (
    'LOW_SOIL_MOISTURE_CRITICAL',
    'LOW_SOIL_MOISTURE_WARNING',
    'EXCESSIVE_SOIL_MOISTURE',
    'SENSOR_OFFLINE',
    'IRRIGATION_SCHEDULE_DELAY',
    'IRRIGATION_EXECUTION_FAILURE'
  )),
  channel VARCHAR(16) NOT NULL CHECK (channel IN ('SMS', 'EMAIL', 'PUSH')),
  language VARCHAR(16) NOT NULL CHECK (language IN ('en')),
  subject_template TEXT,
  title_template TEXT,
  body_template TEXT NOT NULL CHECK (length(trim(body_template)) > 0),
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (field_id, farmer_id) REFERENCES fields(id, farmer_id) ON DELETE CASCADE,
  CONSTRAINT chk_notification_template_channel_content CHECK (
    (channel = 'SMS' AND subject_template IS NULL AND title_template IS NULL)
    OR (channel = 'EMAIL' AND subject_template IS NOT NULL AND length(trim(subject_template)) > 0 AND title_template IS NULL)
    OR (channel = 'PUSH' AND subject_template IS NULL AND title_template IS NOT NULL AND length(trim(title_template)) > 0)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_templates_account_unique
  ON notification_templates(farmer_id, alert_type, channel, language)
  WHERE field_id IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_templates_field_unique
  ON notification_templates(farmer_id, field_id, alert_type, channel, language)
  WHERE field_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_notification_templates_lookup
  ON notification_templates(farmer_id, field_id, alert_type, channel, language, enabled);
