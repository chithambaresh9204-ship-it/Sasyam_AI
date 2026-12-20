ALTER TABLE notification_templates
  ADD COLUMN name VARCHAR(96) NOT NULL
  DEFAULT 'Existing notification template'
  CHECK (length(trim(name)) BETWEEN 1 AND 96);
