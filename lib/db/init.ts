/**
 * Sasyam AI - Database Initialization & Seed Data Generator
 * Dual-Engine PostgreSQL & SQLite Support
 * Configured with Authentication & Demo Account support (Section 1 & 6)
 */
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { db } from './index';
import { SOIL_PROFILES } from '../config';

// Global singletons to prevent redundant table/index recreations and concurrent init races
declare global {
  // eslint-disable-next-line no-var
  var __sasyam_db_initialized__: boolean | undefined;
  // eslint-disable-next-line no-var
  var __sasyam_db_init_promise__: Promise<void> | undefined;
}

export async function initDatabase(): Promise<void> {
  if (global.__sasyam_db_initialized__) {
    return;
  }

  if (global.__sasyam_db_init_promise__) {
    return global.__sasyam_db_init_promise__;
  }

  global.__sasyam_db_init_promise__ = runInitDatabase().finally(() => {
    global.__sasyam_db_init_promise__ = undefined;
  });

  return global.__sasyam_db_init_promise__;
}

async function runInitDatabase(): Promise<void> {
  if (global.__sasyam_db_initialized__) {
    return;
  }

  // Fast-path: if core + latest schema tables exist and farmers are already seeded,
  // skip re-running DDL, migrations, and bcrypt demo hashing on every cold worker boot.
  if (process.env.FORCE_DB_INIT !== 'true') {
    try {
      const isPgFast = db.isPostgres();
      const [
        farmerRow,
        ,
        ,
        ,
        legacySensorTokenRow,
        webhook018Row,
        tmpl018Row,
        farmers018Row,
        acctAlert018Row,
        notifPref018Row,
      ] = await Promise.all([
        db.get<{ id: string }>('SELECT id FROM farmers LIMIT 1'),
        db.get('SELECT id FROM irrigation_outcomes LIMIT 1'),
        db.get('SELECT id FROM account_alert_configs LIMIT 1'),
        db.get('SELECT id FROM farm_tasks LIMIT 1'),
        db.get<{ id: string }>('SELECT id FROM sensors WHERE device_token IS NOT NULL LIMIT 1'),
        isPgFast
          ? db.get<{ ok: number }>(
              "SELECT 1 AS ok FROM pg_constraint WHERE conrelid = 'notification_webhook_events'::regclass AND conname = 'chk_notif_webhook_provider' AND pg_get_constraintdef(oid) LIKE '%textbee%' LIMIT 1"
            )
          : db.get<{ sql: string | null }>(
              "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_webhook_events'"
            ),
        isPgFast
          ? db.get<{ ok: number }>(
              "SELECT 1 AS ok FROM pg_constraint WHERE conrelid = 'notification_templates'::regclass AND conname = 'chk_notification_template_language' AND pg_get_constraintdef(oid) LIKE '%kn%' LIMIT 1"
            )
          : db.get<{ sql: string | null }>(
              "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_templates'"
            ),
        isPgFast
          ? Promise.resolve({ ok: 1 })
          : db.get<{ sql: string | null }>(
              "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'farmers'"
            ),
        isPgFast
          ? Promise.resolve({ ok: 1 })
          : db.get<{ sql: string | null }>(
              "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'account_alert_configs'"
            ),
        isPgFast
          ? Promise.resolve({ ok: 1 })
          : db.get<{ sql: string | null }>(
              "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_channel_preferences'"
            ),
      ]);
      const has018Webhook = isPgFast
        ? Boolean((webhook018Row as any)?.ok)
        : Boolean((webhook018Row as any)?.sql?.includes("'textbee'"));
      const has018Templates = isPgFast
        ? Boolean((tmpl018Row as any)?.ok)
        : Boolean((tmpl018Row as any)?.sql?.includes("'hi'") && (tmpl018Row as any)?.sql?.includes("'kn'"));
      const has018LangParity = isPgFast
        ? true
        : Boolean(
            (farmers018Row as any)?.sql?.includes("'hi'") &&
              (farmers018Row as any)?.sql?.includes("'kn'") &&
              (acctAlert018Row as any)?.sql?.includes("'hi'") &&
              (acctAlert018Row as any)?.sql?.includes("'kn'") &&
              (notifPref018Row as any)?.sql?.includes("'hi'") &&
              (notifPref018Row as any)?.sql?.includes("'kn'")
          );
      if (farmerRow && !legacySensorTokenRow && has018Webhook && has018Templates && has018LangParity) {
        global.__sasyam_db_initialized__ = true;
        return;
      }
    } catch {
      // Missing table(s) or uninitialized DB: fall through to full schema setup.
    }
  }

  const isPg = db.isPostgres();
  const autoIdType = isPg ? 'SERIAL PRIMARY KEY' : 'INTEGER PRIMARY KEY AUTOINCREMENT';

  if (isPg) {
    for (const migrationName of [
      '001_field_ids_to_text.sql',
      '002_telemetry_history_compat.sql',
    ]) {
      const migration = fs.readFileSync(
        path.resolve(process.cwd(), 'lib/db/migrations', migrationName),
        'utf8'
      );
      await db.exec(migration);
    }
  }

  // 1. Create tables and indices
  await db.exec(`
    CREATE TABLE IF NOT EXISTS farmers (
      id VARCHAR(64) PRIMARY KEY,
      username VARCHAR(64) NOT NULL UNIQUE,
      phone VARCHAR(32) NOT NULL UNIQUE,
      email VARCHAR(128) NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name VARCHAR(128) NOT NULL,
      preferred_language VARCHAR(16) NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'ta', 'hi', 'kn')),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token VARCHAR(128) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL,
      expires_at VARCHAR(64) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      token VARCHAR(128) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL,
      expires_at VARCHAR(64) NOT NULL,
      used INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS auth_rate_limits (
      identifier VARCHAR(128) PRIMARY KEY,
      failed_attempts INTEGER DEFAULT 0,
      last_attempt_at VARCHAR(64) NOT NULL,
      locked_until VARCHAR(64)
    );

    CREATE TABLE IF NOT EXISTS api_rate_limits (
      rate_key VARCHAR(191) PRIMARY KEY,
      window_start_ms BIGINT NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS fields (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(128) NOT NULL,
      farmer_id VARCHAR(64) NOT NULL,
      latitude REAL NOT NULL,
      longitude REAL NOT NULL,
      crop_type VARCHAR(64) NOT NULL,
      crop_stage VARCHAR(64) NOT NULL,
      soil_type VARCHAR(64) NOT NULL,
      area_acres REAL NOT NULL,
      sensor_id VARCHAR(64) NOT NULL UNIQUE,
      field_capacity_pct REAL NOT NULL,
      wilting_point_pct REAL NOT NULL,
      flow_rate_liters_per_min REAL,
      flow_rate_origin VARCHAR(20),
      irrigation_method_recommendation VARCHAR(64),
      irrigation_method VARCHAR(64),
      irrigation_method_confirmed BOOLEAN NOT NULL DEFAULT FALSE,
      irrigation_method_source VARCHAR(32),
      irrigation_method_updated_at TIMESTAMP,
      max_cycle_duration_min INTEGER DEFAULT 60,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sensors (
      id VARCHAR(64) PRIMARY KEY,
      field_id VARCHAR(64),
      model VARCHAR(64) DEFAULT 'Sasyam-Node-v2',
      battery_pct REAL DEFAULT 100.0,
      last_seen VARCHAR(64),
      status VARCHAR(32) DEFAULT 'OFFLINE',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS current_reading (
      sensor_id VARCHAR(64) PRIMARY KEY,
      field_id VARCHAR(64) NOT NULL,
      timestamp VARCHAR(64) NOT NULL,
      soil_moisture_pct REAL NOT NULL,
      soil_temp_c REAL NOT NULL,
      battery_pct REAL,
      battery_voltage REAL,
      pump_state VARCHAR(16) DEFAULT 'OFF',
      age_minutes REAL DEFAULT 0.0,
      is_stale INTEGER DEFAULT 0,
      status VARCHAR(32) DEFAULT 'FRESH',
      data_origin VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (sensor_id) REFERENCES sensors(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS ingestion_log (
      id ${autoIdType},
      timestamp VARCHAR(64) NOT NULL,
      source VARCHAR(32) NOT NULL,
      sensor_id VARCHAR(64) NOT NULL,
      field_id VARCHAR(64) NOT NULL,
      status VARCHAR(32) NOT NULL,
      reason_code VARCHAR(64) NOT NULL,
      reason_detail TEXT,
      raw_payload TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS dead_letter_queue (
      id ${autoIdType},
      timestamp VARCHAR(64) NOT NULL,
      source VARCHAR(32) NOT NULL,
      raw_payload TEXT NOT NULL,
      error_code VARCHAR(64) NOT NULL,
      error_detail TEXT NOT NULL,
      retry_count INTEGER DEFAULT 0,
      resolved INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS weather_cache (
      field_id VARCHAR(64) PRIMARY KEY,
      fetched_at VARCHAR(64) NOT NULL,
      current_json TEXT NOT NULL,
      forecast_json TEXT NOT NULL,
      source VARCHAR(32) NOT NULL,
      is_stale INTEGER DEFAULT 0,
      data_origin VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
      expires_at VARCHAR(64) NOT NULL
    );

    CREATE TABLE IF NOT EXISTS telemetry_history (
      id ${autoIdType},
      sensor_id VARCHAR(64) NOT NULL,
      field_id VARCHAR(64) NOT NULL,
      timestamp VARCHAR(64) NOT NULL,
      soil_moisture_pct REAL NOT NULL,
      soil_temp_c REAL NOT NULL,
      battery_pct REAL,
      battery_voltage REAL,
      pump_state VARCHAR(16) DEFAULT 'OFF',
      is_interpolated INTEGER DEFAULT 0,
      flagged_anomaly INTEGER DEFAULT 0,
      anomaly_reason TEXT,
      data_origin VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS chat_attachments (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL,
      field_id VARCHAR(64),
      message_id VARCHAR(64),
      file_url TEXT NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      mime_type VARCHAR(64) NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE,
      FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL
    );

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

    CREATE TABLE IF NOT EXISTS irrigation_schedules (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL,
      field_id VARCHAR(64) NOT NULL,
      source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
      status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
      scheduled_time VARCHAR(64),
      duration_minutes INTEGER,
      water_depth_mm REAL NOT NULL,
      water_volume_liters REAL NOT NULL,
      reason TEXT,
      prediction_id VARCHAR(64),
      optimizer_slot_id VARCHAR(160),
      prediction_action VARCHAR(32),
      current_soil_moisture_pct REAL,
      predicted_soil_moisture_pct REAL,
      expected_rainfall_mm REAL,
      priority VARCHAR(16),
      data_origin VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED_LEGACY',
      requires_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
      configuration_required BOOLEAN NOT NULL DEFAULT FALSE,
      flow_rate_snapshot_lpm REAL,
      water_available_liters REAL,
      irrigation_method VARCHAR(64),
      cycle_group_id VARCHAR(128),
      cycle_index INTEGER,
      total_cycles INTEGER,
      soak_interval_minutes INTEGER,
      explanation_json TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE,
      FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE,
      CONSTRAINT fk_schedules_prediction
        FOREIGN KEY (prediction_id) REFERENCES irrigation_predictions(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS crop_health_predictions (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL,
      field_id VARCHAR(64),
      crop_type VARCHAR(64) NOT NULL,
      crop_stage VARCHAR(64) NOT NULL,
      symptoms TEXT,
      risk_level VARCHAR(32) NOT NULL,
      primary_risk VARCHAR(128) NOT NULL,
      confidence_score REAL NOT NULL,
      advisory TEXT NOT NULL,
      safety_disclaimer TEXT NOT NULL,
      model_version VARCHAR(64) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE,
      FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS field_memberships (
      id VARCHAR(64) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      member_phone VARCHAR(32) NOT NULL,
      member_email VARCHAR(128),
      member_name VARCHAR(128) NOT NULL,
      role VARCHAR(32) NOT NULL DEFAULT 'VIEWER',
      field_ids TEXT NOT NULL DEFAULT '*',
      status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (owner_id) REFERENCES farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS sms_alerts_log (
      id ${autoIdType},
      farmer_id VARCHAR(64) NOT NULL,
      field_id VARCHAR(64) NOT NULL,
      phone VARCHAR(32) NOT NULL,
      alert_type VARCHAR(64) NOT NULL,
      message TEXT NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'SENT',
      sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS farmer_settings (
      farmer_id VARCHAR(64) PRIMARY KEY,
      sms_enabled INTEGER DEFAULT 1,
      sms_phone VARCHAR(32),
      sms_critical_only INTEGER DEFAULT 1,
      demo_mode INTEGER DEFAULT 0,
      tts_mode VARCHAR(32) DEFAULT 'VOICE_ONLY',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS voice_interactions_log (
      id ${autoIdType},
      farmer_id VARCHAR(64),
      session_id VARCHAR(128),
      audio_bytes INTEGER NOT NULL,
      audio_mime VARCHAR(64),
      detected_language VARCHAR(32) NOT NULL,
      language_code VARCHAR(32) NOT NULL,
      transcript TEXT NOT NULL,
      confidence_score REAL DEFAULT 0.95,
      provider VARCHAR(64) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_voice_log_farmer ON voice_interactions_log(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_voice_log_ts ON voice_interactions_log(created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_fields_farmer ON fields(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_sensors_field ON sensors(field_id);
    CREATE INDEX IF NOT EXISTS idx_current_reading_field ON current_reading(field_id);
    CREATE INDEX IF NOT EXISTS idx_telemetry_sensor_ts ON telemetry_history(sensor_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_telemetry_field_ts ON telemetry_history(field_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_ingest_log_ts ON ingestion_log(timestamp DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_farmer ON sessions(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_attachments_farmer ON chat_attachments(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_attachments_field ON chat_attachments(field_id);
    CREATE INDEX IF NOT EXISTS idx_schedules_field ON irrigation_schedules(field_id, scheduled_time);
    CREATE INDEX IF NOT EXISTS idx_schedules_farmer ON irrigation_schedules(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_crop_health_farmer ON crop_health_predictions(farmer_id);
    CREATE INDEX IF NOT EXISTS idx_crop_health_field ON crop_health_predictions(field_id);
    CREATE INDEX IF NOT EXISTS idx_memberships_owner ON field_memberships(owner_id);
    CREATE INDEX IF NOT EXISTS idx_memberships_phone ON field_memberships(member_phone);
    CREATE INDEX IF NOT EXISTS idx_sms_log_field_ts ON sms_alerts_log(field_id, alert_type, sent_at);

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

    CREATE INDEX IF NOT EXISTS idx_farm_tasks_farmer_date ON farm_tasks(farmer_id, task_date, start_time);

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
      measurement_reference VARCHAR(128),
      interrupted BOOLEAN NOT NULL DEFAULT FALSE,
      deviation_reason TEXT,
      farmer_notes TEXT,
      recorded_by VARCHAR(64),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_executions_field_time ON irrigation_executions(field_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_executions_farmer ON irrigation_executions(farmer_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_unique_active_schedule
      ON irrigation_executions(schedule_id)
      WHERE execution_status <> 'CANCELLED';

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

    CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_field_time ON irrigation_outcomes(field_id, actual_irrigation_at);
    CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_review ON irrigation_outcomes(review_status, actual_irrigation_at);

    CREATE TABLE IF NOT EXISTS account_alert_configs (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) NOT NULL UNIQUE REFERENCES farmers(id) ON DELETE CASCADE,
      enabled ${isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1'},
      critical_moisture_threshold_pct REAL,
      warning_moisture_threshold_pct REAL,
      excessive_moisture_threshold_pct REAL,
      low_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
      excessive_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
      sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
      schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
      schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
      cooldown_minutes INTEGER NOT NULL DEFAULT 120,
      execution_interrupted_enabled ${isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1'},
      default_notification_language VARCHAR(16) NOT NULL DEFAULT 'en' CHECK (default_notification_language IN ('en', 'ta', 'hi', 'kn')),
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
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

    CREATE TABLE IF NOT EXISTS field_alert_configs (
      id VARCHAR(64) PRIMARY KEY,
      field_id VARCHAR(64) NOT NULL UNIQUE REFERENCES fields(id) ON DELETE CASCADE,
      enabled ${isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1'},
      critical_moisture_threshold_pct REAL,
      warning_moisture_threshold_pct REAL,
      excessive_moisture_threshold_pct REAL,
      low_moisture_consecutive_readings INTEGER,
      excessive_moisture_consecutive_readings INTEGER,
      sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
      schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
      schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
      cooldown_minutes INTEGER NOT NULL DEFAULT 120,
      execution_interrupted_enabled ${isPg ? 'BOOLEAN' : 'INTEGER'},
      overridden_fields_json TEXT,
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
      CONSTRAINT chk_field_alert_pct_bounds CHECK (
        (critical_moisture_threshold_pct IS NULL OR (critical_moisture_threshold_pct >= 0 AND critical_moisture_threshold_pct <= 100))
        AND (warning_moisture_threshold_pct IS NULL OR (warning_moisture_threshold_pct >= 0 AND warning_moisture_threshold_pct <= 100))
        AND (excessive_moisture_threshold_pct IS NULL OR (excessive_moisture_threshold_pct >= 0 AND excessive_moisture_threshold_pct <= 100))
      ),
      CONSTRAINT chk_field_alert_pct_order CHECK (
        (critical_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < warning_moisture_threshold_pct)
        AND (warning_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR warning_moisture_threshold_pct < excessive_moisture_threshold_pct)
        AND (critical_moisture_threshold_pct IS NULL OR excessive_moisture_threshold_pct IS NULL OR critical_moisture_threshold_pct < excessive_moisture_threshold_pct)
      )
    );

    CREATE TABLE IF NOT EXISTS notification_channel_preferences (
      id VARCHAR(64) PRIMARY KEY,
      farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
      field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
      principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
      principal_id VARCHAR(64),
      scope_key VARCHAR(160) NOT NULL UNIQUE,
      push_enabled ${isPg ? 'BOOLEAN' : 'INTEGER'},
      sms_enabled ${isPg ? 'BOOLEAN' : 'INTEGER'},
      email_enabled ${isPg ? 'BOOLEAN' : 'INTEGER'},
      minimum_severity VARCHAR(16),
      daily_summary_enabled ${isPg ? 'BOOLEAN' : 'INTEGER'},
      quiet_hours_enabled ${isPg ? 'BOOLEAN' : 'INTEGER'},
      quiet_hours_start VARCHAR(5),
      quiet_hours_end VARCHAR(5),
      timezone VARCHAR(64),
      sms_consent_at VARCHAR(64),
      email_consent_at VARCHAR(64),
      push_consent_at VARCHAR(64),
      sms_opted_out_at VARCHAR(64),
      email_opted_out_at VARCHAR(64),
      push_opted_out_at VARCHAR(64),
      preferred_language VARCHAR(16) CHECK (preferred_language IS NULL OR preferred_language IN ('en', 'ta', 'hi', 'kn')),
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_notif_pref_min_severity CHECK (minimum_severity IS NULL OR minimum_severity IN ('INFO', 'WARNING', 'CRITICAL')),
      CONSTRAINT chk_notif_pref_principal CHECK (principal_type IN ('FARMER', 'TEAM_MEMBER'))
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_account_unique
      ON notification_channel_preferences(farmer_id)
      WHERE farmer_id IS NOT NULL AND field_id IS NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_field_unique
      ON notification_channel_preferences(farmer_id, field_id)
      WHERE farmer_id IS NOT NULL AND field_id IS NOT NULL;

    CREATE INDEX IF NOT EXISTS idx_notif_pref_field
      ON notification_channel_preferences(field_id);

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id VARCHAR(64) PRIMARY KEY,
      principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
      principal_id VARCHAR(64) NOT NULL,
      farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
      membership_id VARCHAR(64) REFERENCES field_memberships(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL UNIQUE,
      p256dh_key TEXT NOT NULL,
      auth_key TEXT NOT NULL,
      expiration_time VARCHAR(64),
      active ${isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1'},
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_success_at VARCHAR(64),
      last_failure_at VARCHAR(64),
      CONSTRAINT chk_push_sub_principal CHECK (principal_type IN ('FARMER', 'TEAM_MEMBER'))
    );

    CREATE INDEX IF NOT EXISTS idx_push_subs_principal
      ON push_subscriptions(principal_type, principal_id, active);

    CREATE INDEX IF NOT EXISTS idx_push_subs_farmer
      ON push_subscriptions(farmer_id, active);

    CREATE TABLE IF NOT EXISTS alerts (
      id VARCHAR(64) PRIMARY KEY,
      field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
      owner_id VARCHAR(64) NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
      sensor_id VARCHAR(64) REFERENCES sensors(id) ON DELETE SET NULL,
      schedule_id VARCHAR(64) REFERENCES irrigation_schedules(id) ON DELETE SET NULL,
      execution_id VARCHAR(64) REFERENCES irrigation_executions(id) ON DELETE SET NULL,
      ingestion_event_id INTEGER,
      alert_type VARCHAR(64) NOT NULL,
      severity VARCHAR(16) NOT NULL,
      status VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
      deduplication_key VARCHAR(192) NOT NULL,
      title VARCHAR(255) NOT NULL,
      message TEXT NOT NULL,
      metric_name VARCHAR(64),
      metric_value REAL,
      threshold_value REAL,
      metadata_json TEXT,
      occurrence_count INTEGER NOT NULL DEFAULT 1,
      first_occurred_at VARCHAR(64) NOT NULL,
      last_occurred_at VARCHAR(64) NOT NULL,
      acknowledged_at VARCHAR(64),
      acknowledged_by VARCHAR(64),
      resolved_at VARCHAR(64),
      resolved_by VARCHAR(64),
      muted_until VARCHAR(64),
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_alerts_severity CHECK (severity IN ('INFO', 'WARNING', 'CRITICAL')),
      CONSTRAINT chk_alerts_status CHECK (status IN ('ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'MUTED'))
    );

    CREATE INDEX IF NOT EXISTS idx_alerts_field_status
      ON alerts(field_id, status, last_occurred_at DESC);

    CREATE INDEX IF NOT EXISTS idx_alerts_owner_status
      ON alerts(owner_id, status, severity);

    CREATE INDEX IF NOT EXISTS idx_alerts_dedup_lookup
      ON alerts(field_id, deduplication_key, status);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_open_dedup_unique
      ON alerts(field_id, deduplication_key)
      WHERE status IN ('ACTIVE', 'ACKNOWLEDGED', 'MUTED');

    CREATE TABLE IF NOT EXISTS notification_deliveries (
      id VARCHAR(64) PRIMARY KEY,
      alert_id VARCHAR(64) REFERENCES alerts(id) ON DELETE CASCADE,
      field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
      recipient_principal_type VARCHAR(32) NOT NULL,
      recipient_principal_id VARCHAR(64) NOT NULL,
      recipient_farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
      recipient_membership_id VARCHAR(64) REFERENCES field_memberships(id) ON DELETE SET NULL,
      recipient_role VARCHAR(16) NOT NULL,
      channel VARCHAR(16) NOT NULL,
      status VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
      idempotency_key VARCHAR(192) NOT NULL UNIQUE,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      next_retry_at VARCHAR(64),
      provider_message_id VARCHAR(192),
      provider_status VARCHAR(64),
      last_error TEXT,
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      sent_at VARCHAR(64),
      delivered_at VARCHAR(64),
      failed_at VARCHAR(64),
      CONSTRAINT chk_notif_deliv_principal CHECK (recipient_principal_type IN ('FARMER', 'TEAM_MEMBER')),
      CONSTRAINT chk_notif_deliv_role CHECK (recipient_role IN ('OWNER', 'MANAGER', 'VIEWER')),
      CONSTRAINT chk_notif_deliv_channel CHECK (channel IN ('PUSH', 'SMS', 'EMAIL')),
      CONSTRAINT chk_notif_deliv_status CHECK (status IN ('QUEUED', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_PENDING', 'SUBMISSION_UNKNOWN', 'FAILED', 'CANCELLED'))
    );

    CREATE INDEX IF NOT EXISTS idx_notif_deliv_pending_retry
      ON notification_deliveries(status, next_retry_at)
      WHERE status IN ('QUEUED', 'RETRY_PENDING');

    CREATE INDEX IF NOT EXISTS idx_notif_deliv_alert_channel
      ON notification_deliveries(alert_id, channel);

    CREATE INDEX IF NOT EXISTS idx_notif_deliv_recipient
      ON notification_deliveries(recipient_principal_type, recipient_principal_id);

    CREATE INDEX IF NOT EXISTS idx_notif_deliv_provider_msg
      ON notification_deliveries(provider_message_id);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_deliv_sms_email_provider_msg_unique
      ON notification_deliveries(channel, provider_message_id)
      WHERE channel IN ('SMS', 'EMAIL') AND provider_message_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS notification_delivery_attempts (
      id VARCHAR(64) PRIMARY KEY,
      delivery_id VARCHAR(64) NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE,
      attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
      provider VARCHAR(64) NOT NULL,
      provider_message_id VARCHAR(192),
      request_timestamp VARCHAR(64) NOT NULL,
      response_timestamp VARCHAR(64),
      response_status INTEGER,
      error_code VARCHAR(64),
      error_message TEXT,
      result VARCHAR(32) NOT NULL,
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_notif_attempt_result CHECK (
        result IN ('ACCEPTED', 'SENT', 'DELIVERED', 'RETRYABLE_FAILURE', 'PERMANENT_FAILURE', 'SUBMISSION_UNKNOWN', 'CANCELLED')
      ),
      CONSTRAINT uq_notif_delivery_attempt_num UNIQUE (delivery_id, attempt_number)
    );

    CREATE INDEX IF NOT EXISTS idx_notif_attempts_delivery
      ON notification_delivery_attempts(delivery_id, attempt_number);

    CREATE TABLE IF NOT EXISTS notification_webhook_events (
      id VARCHAR(64) PRIMARY KEY,
      provider VARCHAR(32) NOT NULL,
      event_key VARCHAR(255) NOT NULL,
      event_type VARCHAR(64) NOT NULL,
      provider_message_id VARCHAR(192),
      delivery_id VARCHAR(64) REFERENCES notification_deliveries(id) ON DELETE SET NULL,
      status_applied VARCHAR(32),
      received_at VARCHAR(64) NOT NULL,
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_notif_webhook_provider CHECK (provider IN ('twilio', 'sendgrid', 'textbee')),
      CONSTRAINT uq_notif_webhook_provider_event UNIQUE (provider, event_key)
    );

    CREATE INDEX IF NOT EXISTS idx_notif_webhook_msg
      ON notification_webhook_events(provider, provider_message_id);

    CREATE TABLE IF NOT EXISTS notification_suppressions (
      id VARCHAR(64) PRIMARY KEY,
      channel VARCHAR(16) NOT NULL,
      destination_hmac VARCHAR(128) NOT NULL,
      reason VARCHAR(64) NOT NULL,
      source_provider VARCHAR(32) NOT NULL,
      source_event VARCHAR(128),
      active ${isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1'},
      suppressed_at VARCHAR(64) NOT NULL,
      lifted_at VARCHAR(64),
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT chk_notif_suppression_channel CHECK (channel IN ('SMS', 'EMAIL')),
      CONSTRAINT uq_notif_suppression_channel_dest UNIQUE (channel, destination_hmac)
    );

    CREATE INDEX IF NOT EXISTS idx_notif_suppression_lookup
      ON notification_suppressions(channel, destination_hmac, active);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_fields_id_farmer_unique
      ON fields(id, farmer_id);

    CREATE TABLE IF NOT EXISTS notification_templates (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(96) NOT NULL DEFAULT 'Existing notification template'
        CHECK (length(trim(name)) BETWEEN 1 AND 96),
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
      language VARCHAR(16) NOT NULL CHECK (language IN ('en', 'ta', 'hi', 'kn')),
      subject_template TEXT,
      title_template TEXT,
      body_template TEXT NOT NULL CHECK (length(trim(body_template)) > 0),
      enabled ${isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1'},
      created_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
      updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
      created_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at ${isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'} NOT NULL DEFAULT CURRENT_TIMESTAMP,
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
  `);

  const ensureColumn = async (table: string, column: string, definition: string) => {
    const columns = isPg
      ? await db.all<{ name: string }>(
          "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?",
          [table]
        )
      : await db.all<{ name: string }>(`PRAGMA table_info(${table})`);
    if (!columns.some((entry) => entry.name === column)) {
      await db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  };

  await ensureColumn('fields', 'flow_rate_liters_per_min', 'REAL');
  await ensureColumn('farmers', 'preferred_language', "VARCHAR(16) NOT NULL DEFAULT 'en'");
  await ensureColumn('account_alert_configs', 'default_notification_language', "VARCHAR(16) NOT NULL DEFAULT 'en'");
  await ensureColumn('notification_channel_preferences', 'preferred_language', 'VARCHAR(16)');
  if (!isPg) {
    await ensureColumn(
      'notification_templates',
      'name',
      "VARCHAR(96) NOT NULL DEFAULT 'Existing notification template' CHECK (length(trim(name)) BETWEEN 1 AND 96)"
    );
  }
  await ensureColumn('field_alert_configs', 'low_moisture_consecutive_readings', 'INTEGER');
  await ensureColumn('field_alert_configs', 'excessive_moisture_consecutive_readings', 'INTEGER');
  await ensureColumn(
    'field_alert_configs',
    'execution_interrupted_enabled',
    isPg ? 'BOOLEAN' : 'INTEGER'
  );
  await ensureColumn('field_alert_configs', 'overridden_fields_json', 'TEXT');
  await ensureColumn('fields', 'flow_rate_origin', 'VARCHAR(20)');
  await ensureColumn('fields', 'irrigation_method_recommendation', 'VARCHAR(64)');
  await ensureColumn('fields', 'irrigation_method', 'VARCHAR(64)');
  await ensureColumn(
    'fields',
    'irrigation_method_confirmed',
    isPg ? 'BOOLEAN NOT NULL DEFAULT FALSE' : 'INTEGER NOT NULL DEFAULT 0'
  );
  await ensureColumn('fields', 'irrigation_method_source', 'VARCHAR(32)');
  await ensureColumn(
    'fields',
    'irrigation_method_updated_at',
    isPg ? 'TIMESTAMP WITH TIME ZONE' : 'TIMESTAMP'
  );
  await ensureColumn('fields', 'max_cycle_duration_min', 'INTEGER DEFAULT 60');
  await ensureColumn('sensors', 'device_token', 'VARCHAR(128)');
  await ensureColumn('sensors', 'device_token_hash', 'VARCHAR(128)');
  await ensureColumn('sensors', 'device_token_prefix', 'VARCHAR(24)');
  await ensureColumn('sensors', 'device_token_created_at', 'VARCHAR(64)');
  await ensureColumn('sensors', 'reporting_interval_min', 'INTEGER DEFAULT 15');
  await ensureColumn('sensors', 'data_source', "VARCHAR(32) NOT NULL DEFAULT 'SIMULATED'");
  await ensureColumn('sensors', 'simulation_enabled', isPg ? 'BOOLEAN NOT NULL DEFAULT TRUE' : 'INTEGER NOT NULL DEFAULT 1');
  await ensureColumn('current_reading', 'battery_voltage', 'REAL');
  await ensureColumn('current_reading', 'data_source', "VARCHAR(32) NOT NULL DEFAULT 'SIMULATED'");
  await ensureColumn('current_reading', 'validation_status', "VARCHAR(48) NOT NULL DEFAULT 'SIMULATED_VALID'");
  await ensureColumn('current_reading', 'simulation_status', "VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'");
  await ensureColumn('current_reading', 'ambient_temp_c', 'REAL');
  await ensureColumn('current_reading', 'ambient_humidity_pct', 'REAL');
  await ensureColumn('current_reading', 'wind_speed_kmh', 'REAL');
  await ensureColumn('current_reading', 'rainfall_mm', 'REAL');
  await ensureColumn('telemetry_history', 'battery_voltage', 'REAL');
  await ensureColumn('telemetry_history', 'data_source', "VARCHAR(32) NOT NULL DEFAULT 'SIMULATED'");
  await ensureColumn('telemetry_history', 'validation_status', "VARCHAR(48) NOT NULL DEFAULT 'SIMULATED_VALID'");
  await ensureColumn('telemetry_history', 'ambient_temp_c', 'REAL');
  await ensureColumn('telemetry_history', 'ambient_humidity_pct', 'REAL');
  await ensureColumn('telemetry_history', 'wind_speed_kmh', 'REAL');
  await ensureColumn('telemetry_history', 'rainfall_mm', 'REAL');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_telemetry_history_field_ts ON telemetry_history(field_id, timestamp DESC)').catch(() => {});
  if (isPg) {
    await db.exec(`
      ALTER TABLE current_reading ALTER COLUMN battery_pct DROP NOT NULL;
      ALTER TABLE telemetry_history ALTER COLUMN battery_pct DROP NOT NULL;
    `).catch(() => {});
  }
  await ensureColumn('irrigation_schedules', 'prediction_id', 'VARCHAR(64)');
  await ensureColumn('irrigation_schedules', 'optimizer_slot_id', 'VARCHAR(160)');
  await ensureColumn('irrigation_schedules', 'prediction_action', 'VARCHAR(32)');
  await ensureColumn('irrigation_schedules', 'current_soil_moisture_pct', 'REAL');
  await ensureColumn('irrigation_schedules', 'predicted_soil_moisture_pct', 'REAL');
  await ensureColumn('irrigation_schedules', 'expected_rainfall_mm', 'REAL');
  await ensureColumn('irrigation_schedules', 'priority', 'VARCHAR(16)');
  await ensureColumn(
    'irrigation_schedules',
    'data_origin',
    "VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED_LEGACY'"
  );
  await ensureColumn('irrigation_schedules', 'requires_confirmation', 'BOOLEAN NOT NULL DEFAULT FALSE');
  await ensureColumn('irrigation_schedules', 'configuration_required', 'BOOLEAN NOT NULL DEFAULT FALSE');
  await ensureColumn('irrigation_schedules', 'flow_rate_snapshot_lpm', 'REAL');
  await ensureColumn('irrigation_schedules', 'water_available_liters', 'REAL');
  await ensureColumn('irrigation_schedules', 'irrigation_method', 'VARCHAR(64)');
  await ensureColumn('irrigation_schedules', 'cycle_group_id', 'VARCHAR(128)');
  await ensureColumn('irrigation_schedules', 'cycle_index', 'INTEGER');
  await ensureColumn('irrigation_schedules', 'total_cycles', 'INTEGER');
  await ensureColumn('irrigation_schedules', 'soak_interval_minutes', 'INTEGER');
  await ensureColumn('irrigation_schedules', 'explanation_json', 'TEXT');

  if (!isPg) {
    // Phase 2D SQLite migration: rebuild legacy irrigation_outcomes if actual_volume_liters had NOT NULL
    const outcomeCols = await db.all<{ name: string; notnull: number }>(
      'PRAGMA table_info(irrigation_outcomes)'
    );
    const colNames = new Set(outcomeCols.map((col) => col.name));
    const volCol = outcomeCols.find((col) => col.name === 'actual_volume_liters');
    if (volCol && volCol.notnull === 1) {
      const sel = (col: string, fallbackSql: string) => (colNames.has(col) ? col : fallbackSql);
      await db.exec(`
        DROP TABLE IF EXISTS irrigation_outcomes_new;
        CREATE TABLE irrigation_outcomes_new (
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
        INSERT INTO irrigation_outcomes_new (
          id, prediction_id, schedule_id, execution_id, field_id, farmer_id,
          irrigation_method, actual_irrigation_at, actual_volume_liters,
          actual_duration_minutes, source, data_origin, volume_source, duration_source, measurement_reference,
          review_status, eligibility_status, validation_notes,
          observed_moisture_before_pct, observed_moisture_after_pct,
          farmer_feedback, notes, reviewed_by, reviewed_at, created_at, updated_at
        )
        SELECT
          id,
          prediction_id,
          ${sel('schedule_id', 'NULL')},
          ${sel('execution_id', 'NULL')},
          field_id,
          farmer_id,
          ${sel('irrigation_method', 'NULL')},
          actual_irrigation_at,
          actual_volume_liters,
          ${sel('actual_duration_minutes', 'NULL')},
          source,
          ${sel('data_origin', "COALESCE(source, 'FARMER_REPORTED')")},
          ${sel('volume_source', "CASE WHEN actual_volume_liters IS NOT NULL THEN CASE WHEN UPPER(COALESCE(source, '')) = 'SIMULATED' THEN 'SIMULATED' WHEN UPPER(COALESCE(source, '')) IN ('FARMER_REPORTED', 'OPERATOR_ENTERED', 'SENSOR_MEASURED') THEN UPPER(source) ELSE 'UNVERIFIED_LEGACY' END ELSE NULL END")},
          ${sel('duration_source', 'NULL')},
          ${sel('measurement_reference', 'NULL')},
          review_status,
          ${sel(
            'eligibility_status',
            "CASE WHEN UPPER(COALESCE(source, '')) = 'SIMULATED' THEN 'NOT_ELIGIBLE' WHEN review_status = 'REJECTED' THEN 'REJECTED' WHEN review_status = 'APPROVED' AND actual_volume_liters > 0 THEN 'VALIDATED' ELSE 'PENDING_VALIDATION' END"
          )},
          ${sel('validation_notes', 'NULL')},
          ${sel('observed_moisture_before_pct', 'NULL')},
          ${sel('observed_moisture_after_pct', 'NULL')},
          ${sel('farmer_feedback', 'NULL')},
          ${sel('notes', 'NULL')},
          ${sel('reviewed_by', 'NULL')},
          ${sel('reviewed_at', 'NULL')},
          ${sel('created_at', "''")},
          ${sel('updated_at', 'NULL')}
        FROM irrigation_outcomes;
        DROP TABLE irrigation_outcomes;
        ALTER TABLE irrigation_outcomes_new RENAME TO irrigation_outcomes;
      `);
    } else if (outcomeCols.length > 0) {
      const outcomeColsToAdd: Array<[string, string]> = [
        ['schedule_id', 'VARCHAR(64)'],
        ['execution_id', 'VARCHAR(64)'],
        ['irrigation_method', 'VARCHAR(64)'],
        ['actual_duration_minutes', 'REAL'],
        ['data_origin', "VARCHAR(32) NOT NULL DEFAULT 'FARMER_REPORTED'"],
        ['volume_source', 'VARCHAR(32)'],
        ['duration_source', 'VARCHAR(32)'],
        ['measurement_reference', 'VARCHAR(128)'],
        ['eligibility_status', "VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION'"],
        ['validation_notes', 'TEXT'],
        ['observed_moisture_before_pct', 'REAL'],
        ['observed_moisture_after_pct', 'REAL'],
        ['farmer_feedback', 'TEXT'],
        ['updated_at', 'VARCHAR(64)'],
      ];
      for (const [col, def] of outcomeColsToAdd) {
        if (!colNames.has(col)) {
          await db.exec(`ALTER TABLE irrigation_outcomes ADD COLUMN ${col} ${def}`);
        }
      }
    }

    await db.exec(`
      CREATE INDEX IF NOT EXISTS idx_executions_field_time ON irrigation_executions(field_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_executions_farmer ON irrigation_executions(farmer_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_unique_active_schedule
        ON irrigation_executions(schedule_id)
        WHERE execution_status <> 'CANCELLED';
      CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_field_time ON irrigation_outcomes(field_id, actual_irrigation_at);
      CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_review ON irrigation_outcomes(review_status, actual_irrigation_at);
      CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_schedule ON irrigation_outcomes(schedule_id);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_unique_execution
        ON irrigation_outcomes(execution_id)
        WHERE execution_id IS NOT NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED';
      CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_unique_schedule_no_exec
        ON irrigation_outcomes(schedule_id)
        WHERE schedule_id IS NOT NULL AND execution_id IS NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED';
    `);

    const execCols = await db.all<{ name: string }>('PRAGMA table_info(irrigation_executions)');
    if (execCols.length > 0 && !execCols.some((c) => c.name === 'measurement_reference')) {
      await db.exec('ALTER TABLE irrigation_executions ADD COLUMN measurement_reference VARCHAR(128)');
    }

    // Backfill legacy volume_source and enforce fail-closed LIVE_INGEST provenance on existing SQLite rows
    await db.exec(`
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
    `);
  }

  if (isPg) {
    for (const migrationName of [
      '003_pending_schedule_configuration.sql',
      '004_irrigation_methods_and_cycles.sql',
      '005_execution_and_outcomes.sql',
      '006_volume_provenance.sql',
      '007_multi_channel_notifications.sql',
      '008_nullable_field_preference_overrides.sql',
      '009_sensor_device_token_hardening.sql',
      '010_web_push_optout.sql',
      '011_sms_email_delivery_and_webhooks.sql',
      '012_notification_reconciliation_hardening.sql',
      '014_notification_templates.sql',
      '015_notification_template_name.sql',
      '016_notification_template_localization.sql',
      '017_farm_tasks.sql',
      '018_textbee_webhook_and_templates.sql',
    ]) {
      if (migrationName === '015_notification_template_name.sql') {
        const templateColumns = await db.all<{ name: string }>(
          "SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'notification_templates'"
        );
        if (templateColumns.some((column) => column.name === 'name')) {
          continue;
        }
      }
      const migrationSql = fs.readFileSync(
        path.resolve(process.cwd(), 'lib/db/migrations', migrationName),
        'utf8'
      );
      await db.exec(migrationSql);
    }
  } else {
    const scheduleColumns = await db.all<{ name: string; notnull: number }>(
      'PRAGMA table_info(irrigation_schedules)'
    );
    if (
      scheduleColumns.some(
        (column) =>
          ['scheduled_time', 'duration_minutes'].includes(column.name) && column.notnull === 1
      )
    ) {
      await db.transaction(async (transaction) => {
        await transaction.exec(`
          CREATE TABLE irrigation_schedules_pending_config (
            id VARCHAR(64) PRIMARY KEY,
            farmer_id VARCHAR(64) NOT NULL,
            field_id VARCHAR(64) NOT NULL,
            source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
            status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
            scheduled_time VARCHAR(64),
            duration_minutes INTEGER,
            water_depth_mm REAL NOT NULL,
            water_volume_liters REAL NOT NULL,
            reason TEXT,
            prediction_id VARCHAR(64),
            optimizer_slot_id VARCHAR(160),
            prediction_action VARCHAR(32),
            current_soil_moisture_pct REAL,
            predicted_soil_moisture_pct REAL,
            expected_rainfall_mm REAL,
            priority VARCHAR(16),
            data_origin VARCHAR(32) NOT NULL DEFAULT 'UNVERIFIED_LEGACY',
            requires_confirmation BOOLEAN NOT NULL DEFAULT FALSE,
            configuration_required BOOLEAN NOT NULL DEFAULT FALSE,
            flow_rate_snapshot_lpm REAL,
            water_available_liters REAL,
            irrigation_method VARCHAR(64),
            cycle_group_id VARCHAR(128),
            cycle_index INTEGER,
            total_cycles INTEGER,
            soak_interval_minutes INTEGER,
            explanation_json TEXT,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE,
            FOREIGN KEY (field_id) REFERENCES fields(id) ON DELETE CASCADE,
            FOREIGN KEY (prediction_id) REFERENCES irrigation_predictions(id) ON DELETE SET NULL
          );
          INSERT INTO irrigation_schedules_pending_config (
            id, farmer_id, field_id, source, status, scheduled_time, duration_minutes,
            water_depth_mm, water_volume_liters, reason, prediction_id, optimizer_slot_id,
            prediction_action, current_soil_moisture_pct, predicted_soil_moisture_pct,
            expected_rainfall_mm, priority, data_origin, requires_confirmation,
            configuration_required, flow_rate_snapshot_lpm, water_available_liters,
            irrigation_method, cycle_group_id, cycle_index, total_cycles,
            soak_interval_minutes, explanation_json, created_at, updated_at
          )
          SELECT
            id, farmer_id, field_id, source, status, scheduled_time, duration_minutes,
            water_depth_mm, water_volume_liters, reason, prediction_id, optimizer_slot_id,
            prediction_action, current_soil_moisture_pct, predicted_soil_moisture_pct,
            expected_rainfall_mm, priority, data_origin, requires_confirmation,
            configuration_required, flow_rate_snapshot_lpm, water_available_liters,
            irrigation_method, cycle_group_id, cycle_index, total_cycles,
            soak_interval_minutes, explanation_json, created_at, updated_at
          FROM irrigation_schedules;
          DROP TABLE irrigation_schedules;
          ALTER TABLE irrigation_schedules_pending_config RENAME TO irrigation_schedules;
        `);
      });
      await db.exec('CREATE INDEX IF NOT EXISTS idx_schedules_field ON irrigation_schedules(field_id, scheduled_time)');
      await db.exec('CREATE INDEX IF NOT EXISTS idx_schedules_farmer ON irrigation_schedules(farmer_id)');
    }

    // Phase 2E-1 SQLite migration: allow NULL inherited values on field-level notification_channel_preferences
    // while preserving all existing explicit true/false records verbatim.
    const prefCols = await db.all<{ name: string; notnull: number }>(
      'PRAGMA table_info(notification_channel_preferences)'
    );
    const pushPrefCol = prefCols.find((col) => col.name === 'push_enabled');
    if (pushPrefCol && pushPrefCol.notnull === 1) {
      await db.transaction(async (transaction) => {
        await transaction.exec(`
          DROP TABLE IF EXISTS notification_channel_preferences_v2;
          CREATE TABLE notification_channel_preferences_v2 (
            id VARCHAR(64) PRIMARY KEY,
            farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
            field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
            principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
            principal_id VARCHAR(64),
            scope_key VARCHAR(160) NOT NULL UNIQUE,
            push_enabled INTEGER,
            sms_enabled INTEGER,
            email_enabled INTEGER,
            minimum_severity VARCHAR(16),
            daily_summary_enabled INTEGER,
            quiet_hours_enabled INTEGER,
            quiet_hours_start VARCHAR(5),
            quiet_hours_end VARCHAR(5),
            timezone VARCHAR(64),
            sms_consent_at VARCHAR(64),
            email_consent_at VARCHAR(64),
            push_consent_at VARCHAR(64),
            sms_opted_out_at VARCHAR(64),
            email_opted_out_at VARCHAR(64),
            push_opted_out_at VARCHAR(64),
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT chk_notif_pref_min_severity CHECK (minimum_severity IS NULL OR minimum_severity IN ('INFO', 'WARNING', 'CRITICAL')),
            CONSTRAINT chk_notif_pref_principal CHECK (principal_type IN ('FARMER', 'TEAM_MEMBER'))
          );
          INSERT INTO notification_channel_preferences_v2 (
            id, farmer_id, field_id, principal_type, principal_id, scope_key,
            push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
            quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone,
            sms_consent_at, email_consent_at, push_consent_at, sms_opted_out_at, email_opted_out_at,
            push_opted_out_at,
            created_at, updated_at
          )
          SELECT
            id, farmer_id, field_id, principal_type, principal_id, scope_key,
            push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
            quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone,
            sms_consent_at, email_consent_at, push_consent_at, sms_opted_out_at, email_opted_out_at,
            NULL,
            created_at, updated_at
          FROM notification_channel_preferences;
          DROP TABLE notification_channel_preferences;
          ALTER TABLE notification_channel_preferences_v2 RENAME TO notification_channel_preferences;
        `);
      });
      await db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_account_unique
          ON notification_channel_preferences(farmer_id)
          WHERE farmer_id IS NOT NULL AND field_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_field_unique
          ON notification_channel_preferences(farmer_id, field_id)
          WHERE farmer_id IS NOT NULL AND field_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_notif_pref_field
          ON notification_channel_preferences(field_id);
      `);
    }

    // Phase 2E-3A additive SQLite migration: add push_opted_out_at without disturbing existing preference rows
    const latestPrefCols = await db.all<{ name: string }>(
      'PRAGMA table_info(notification_channel_preferences)'
    );
    if (latestPrefCols.length > 0 && !latestPrefCols.some((c) => c.name === 'push_opted_out_at')) {
      await db.exec('ALTER TABLE notification_channel_preferences ADD COLUMN push_opted_out_at VARCHAR(64)');
    }

    // Phase A4-4A / TextBee SQLite migration: widen notification_templates.language CHECK constraint to ('en', 'ta', 'hi', 'kn')
    const tmplSchemaRow = await db.get<{ sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_templates'"
    );
    if (tmplSchemaRow?.sql && !tmplSchemaRow.sql.includes("'kn'")) {
      await db.transaction(async (tx) => {
        await tx.exec(`
          CREATE TABLE notification_templates_v2 (
            id VARCHAR(64) PRIMARY KEY,
            name VARCHAR(96) NOT NULL DEFAULT 'Existing notification template'
              CHECK (length(trim(name)) BETWEEN 1 AND 96),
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
            language VARCHAR(16) NOT NULL CHECK (language IN ('en', 'ta', 'hi', 'kn')),
            subject_template TEXT,
            title_template TEXT,
            body_template TEXT NOT NULL CHECK (length(trim(body_template)) > 0),
            enabled INTEGER NOT NULL DEFAULT 1,
            created_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
            updated_by VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY (field_id, farmer_id) REFERENCES fields(id, farmer_id) ON DELETE CASCADE,
            CONSTRAINT chk_notification_template_channel_content CHECK (
              (channel = 'SMS' AND subject_template IS NULL AND title_template IS NULL)
              OR (channel = 'EMAIL' AND subject_template IS NOT NULL AND length(trim(subject_template)) > 0 AND title_template IS NULL)
              OR (channel = 'PUSH' AND subject_template IS NULL AND title_template IS NOT NULL AND length(trim(title_template)) > 0)
            )
          );
          INSERT INTO notification_templates_v2 (
            id, name, farmer_id, field_id, alert_type, channel, language,
            subject_template, title_template, body_template, enabled,
            created_by, updated_by, created_at, updated_at
          )
          SELECT
            id, name, farmer_id, field_id, alert_type, channel, language,
            subject_template, title_template, body_template, enabled,
            created_by, updated_by, created_at, updated_at
          FROM notification_templates;
          DROP TABLE notification_templates;
          ALTER TABLE notification_templates_v2 RENAME TO notification_templates;
        `);
      });
      await db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_templates_account_unique
          ON notification_templates(farmer_id, alert_type, channel, language)
          WHERE field_id IS NULL;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_notification_templates_field_unique
          ON notification_templates(farmer_id, field_id, alert_type, channel, language)
          WHERE field_id IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_notification_templates_lookup
          ON notification_templates(farmer_id, field_id, alert_type, channel, language, enabled);
      `);
    }

    // TextBee SQLite migration: widen notification_webhook_events.provider CHECK constraint to ('twilio', 'sendgrid', 'textbee')
    const webhookSchemaRow = await db.get<{ sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_webhook_events'"
    );
    if (webhookSchemaRow?.sql && !webhookSchemaRow.sql.includes("'textbee'")) {
      await db.transaction(async (tx) => {
        await tx.exec(`
          CREATE TABLE notification_webhook_events_v2 (
            id VARCHAR(64) PRIMARY KEY,
            provider VARCHAR(32) NOT NULL,
            event_key VARCHAR(255) NOT NULL,
            event_type VARCHAR(64) NOT NULL,
            provider_message_id VARCHAR(192),
            delivery_id VARCHAR(64) REFERENCES notification_deliveries(id) ON DELETE SET NULL,
            status_applied VARCHAR(32),
            received_at VARCHAR(64) NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT chk_notif_webhook_provider CHECK (provider IN ('twilio', 'sendgrid', 'textbee')),
            CONSTRAINT uq_notif_webhook_provider_event UNIQUE (provider, event_key)
          );
          INSERT INTO notification_webhook_events_v2 (
            id, provider, event_key, event_type, provider_message_id, delivery_id, status_applied, received_at, created_at
          )
          SELECT
            id, provider, event_key, event_type, provider_message_id, delivery_id, status_applied, received_at, created_at
          FROM notification_webhook_events;
          DROP TABLE notification_webhook_events;
          ALTER TABLE notification_webhook_events_v2 RENAME TO notification_webhook_events;
        `);
      });
      await db.exec(`
        CREATE INDEX IF NOT EXISTS idx_notif_webhook_msg
          ON notification_webhook_events(provider, provider_message_id);
      `);
    }

    // TextBee 018 SQLite parity: widen language CHECK constraints to ('en', 'ta', 'hi', 'kn')
    // on farmers, account_alert_configs, and notification_channel_preferences for pre-018 databases.
    const [farmersSchemaRow, acctAlertSchemaRow, notifPrefLangSchemaRow] = await Promise.all([
      db.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'farmers'"
      ),
      db.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'account_alert_configs'"
      ),
      db.get<{ sql: string | null }>(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_channel_preferences'"
      ),
    ]);

    const needsFarmersLangRebuild = Boolean(
      farmersSchemaRow?.sql &&
        (!farmersSchemaRow.sql.includes("'hi'") || !farmersSchemaRow.sql.includes("'kn'"))
    );
    const needsAcctAlertLangRebuild = Boolean(
      acctAlertSchemaRow?.sql &&
        (!acctAlertSchemaRow.sql.includes("'hi'") || !acctAlertSchemaRow.sql.includes("'kn'"))
    );
    const needsNotifPrefLangRebuild = Boolean(
      notifPrefLangSchemaRow?.sql &&
        (!notifPrefLangSchemaRow.sql.includes("'hi'") || !notifPrefLangSchemaRow.sql.includes("'kn'"))
    );

    if (needsFarmersLangRebuild || needsAcctAlertLangRebuild || needsNotifPrefLangRebuild) {
      // Must run on the primary connection because db.transaction() opens a new
      // connection and forces PRAGMA foreign_keys = ON, which would trigger ON DELETE CASCADE
      // when dropping/renaming farmers.
      await db.exec('PRAGMA foreign_keys = OFF;');
      try {
        if (needsFarmersLangRebuild) {
          await db.exec('BEGIN IMMEDIATE;');
          try {
            await db.exec(`
              DROP TABLE IF EXISTS farmers_v2;
              CREATE TABLE farmers_v2 (
                id VARCHAR(64) PRIMARY KEY,
                username VARCHAR(64) NOT NULL UNIQUE,
                phone VARCHAR(32) NOT NULL UNIQUE,
                email VARCHAR(128) NOT NULL UNIQUE,
                password_hash TEXT NOT NULL,
                name VARCHAR(128) NOT NULL,
                preferred_language VARCHAR(16) NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en', 'ta', 'hi', 'kn')),
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
              );
              INSERT INTO farmers_v2 (
                id, username, phone, email, password_hash, name, preferred_language, created_at, updated_at
              )
              SELECT
                id, username, phone, email, password_hash, name, COALESCE(preferred_language, 'en'), created_at, updated_at
              FROM farmers;
              DROP TABLE farmers;
              ALTER TABLE farmers_v2 RENAME TO farmers;
              COMMIT;
            `);
          } catch (rebuildErr) {
            await db.exec('ROLLBACK;').catch(() => {});
            throw rebuildErr;
          }
        }

        if (needsAcctAlertLangRebuild) {
          await db.exec('BEGIN IMMEDIATE;');
          try {
            await db.exec(`
              DROP TABLE IF EXISTS account_alert_configs_v2;
              CREATE TABLE account_alert_configs_v2 (
                id VARCHAR(64) PRIMARY KEY,
                farmer_id VARCHAR(64) NOT NULL UNIQUE REFERENCES farmers(id) ON DELETE CASCADE,
                enabled INTEGER NOT NULL DEFAULT 1,
                critical_moisture_threshold_pct REAL,
                warning_moisture_threshold_pct REAL,
                excessive_moisture_threshold_pct REAL,
                low_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
                excessive_moisture_consecutive_readings INTEGER NOT NULL DEFAULT 1,
                sensor_offline_minutes INTEGER NOT NULL DEFAULT 30,
                schedule_lead_minutes INTEGER NOT NULL DEFAULT 60,
                schedule_grace_minutes INTEGER NOT NULL DEFAULT 30,
                cooldown_minutes INTEGER NOT NULL DEFAULT 120,
                execution_interrupted_enabled INTEGER NOT NULL DEFAULT 1,
                default_notification_language VARCHAR(16) NOT NULL DEFAULT 'en' CHECK (default_notification_language IN ('en', 'ta', 'hi', 'kn')),
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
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
              INSERT INTO account_alert_configs_v2 (
                id, farmer_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct,
                excessive_moisture_threshold_pct, low_moisture_consecutive_readings,
                excessive_moisture_consecutive_readings, sensor_offline_minutes, schedule_lead_minutes,
                schedule_grace_minutes, cooldown_minutes, execution_interrupted_enabled,
                default_notification_language, created_at, updated_at, updated_by
              )
              SELECT
                id, farmer_id, enabled, critical_moisture_threshold_pct, warning_moisture_threshold_pct,
                excessive_moisture_threshold_pct, low_moisture_consecutive_readings,
                excessive_moisture_consecutive_readings, sensor_offline_minutes, schedule_lead_minutes,
                schedule_grace_minutes, cooldown_minutes, execution_interrupted_enabled,
                COALESCE(default_notification_language, 'en'), created_at, updated_at, updated_by
              FROM account_alert_configs;
              DROP TABLE account_alert_configs;
              ALTER TABLE account_alert_configs_v2 RENAME TO account_alert_configs;
              COMMIT;
            `);
          } catch (rebuildErr) {
            await db.exec('ROLLBACK;').catch(() => {});
            throw rebuildErr;
          }
        }

        if (needsNotifPrefLangRebuild) {
          await db.exec('BEGIN IMMEDIATE;');
          try {
            await db.exec(`
              DROP TABLE IF EXISTS notification_channel_preferences_v2;
              CREATE TABLE notification_channel_preferences_v2 (
                id VARCHAR(64) PRIMARY KEY,
                farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE CASCADE,
                field_id VARCHAR(64) REFERENCES fields(id) ON DELETE CASCADE,
                principal_type VARCHAR(32) NOT NULL DEFAULT 'FARMER',
                principal_id VARCHAR(64),
                scope_key VARCHAR(160) NOT NULL UNIQUE,
                push_enabled INTEGER,
                sms_enabled INTEGER,
                email_enabled INTEGER,
                minimum_severity VARCHAR(16),
                daily_summary_enabled INTEGER,
                quiet_hours_enabled INTEGER,
                quiet_hours_start VARCHAR(5),
                quiet_hours_end VARCHAR(5),
                timezone VARCHAR(64),
                sms_consent_at VARCHAR(64),
                email_consent_at VARCHAR(64),
                push_consent_at VARCHAR(64),
                sms_opted_out_at VARCHAR(64),
                email_opted_out_at VARCHAR(64),
                push_opted_out_at VARCHAR(64),
                preferred_language VARCHAR(16) CHECK (preferred_language IS NULL OR preferred_language IN ('en', 'ta', 'hi', 'kn')),
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT chk_notif_pref_min_severity CHECK (minimum_severity IS NULL OR minimum_severity IN ('INFO', 'WARNING', 'CRITICAL')),
                CONSTRAINT chk_notif_pref_principal CHECK (principal_type IN ('FARMER', 'TEAM_MEMBER'))
              );
              INSERT INTO notification_channel_preferences_v2 (
                id, farmer_id, field_id, principal_type, principal_id, scope_key,
                push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
                quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone,
                sms_consent_at, email_consent_at, push_consent_at,
                sms_opted_out_at, email_opted_out_at, push_opted_out_at,
                preferred_language, created_at, updated_at
              )
              SELECT
                id, farmer_id, field_id, principal_type, principal_id, scope_key,
                push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
                quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone,
                sms_consent_at, email_consent_at, push_consent_at,
                sms_opted_out_at, email_opted_out_at, push_opted_out_at,
                preferred_language, created_at, updated_at
              FROM notification_channel_preferences;
              DROP TABLE notification_channel_preferences;
              ALTER TABLE notification_channel_preferences_v2 RENAME TO notification_channel_preferences;
              CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_account_unique
                ON notification_channel_preferences(farmer_id)
                WHERE farmer_id IS NOT NULL AND field_id IS NULL;
              CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_pref_field_unique
                ON notification_channel_preferences(farmer_id, field_id)
                WHERE farmer_id IS NOT NULL AND field_id IS NOT NULL;
              CREATE INDEX IF NOT EXISTS idx_notif_pref_field
                ON notification_channel_preferences(field_id);
              COMMIT;
            `);
          } catch (rebuildErr) {
            await db.exec('ROLLBACK;').catch(() => {});
            throw rebuildErr;
          }
        }
      } finally {
        await db.exec('PRAGMA foreign_keys = ON;');
      }
    }

    // Phase 2E-4B SQLite migration: widen notification_deliveries & notification_delivery_attempts CHECK constraints for SUBMISSION_UNKNOWN
    const delivSchemaRow = await db.get<{ sql: string | null }>(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notification_deliveries'"
    );
    if (delivSchemaRow?.sql && !delivSchemaRow.sql.includes('SUBMISSION_UNKNOWN')) {
      await db.transaction(async (transaction) => {
        await transaction.exec(`
          DROP TABLE IF EXISTS notification_deliveries_v2;
          DROP TABLE IF EXISTS notification_delivery_attempts_backup;
          CREATE TABLE notification_deliveries_v2 (
            id VARCHAR(64) PRIMARY KEY,
            alert_id VARCHAR(64) REFERENCES alerts(id) ON DELETE CASCADE,
            field_id VARCHAR(64) NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
            recipient_principal_type VARCHAR(32) NOT NULL,
            recipient_principal_id VARCHAR(64) NOT NULL,
            recipient_farmer_id VARCHAR(64) REFERENCES farmers(id) ON DELETE SET NULL,
            recipient_membership_id VARCHAR(64) REFERENCES field_memberships(id) ON DELETE SET NULL,
            recipient_role VARCHAR(16) NOT NULL,
            channel VARCHAR(16) NOT NULL,
            status VARCHAR(24) NOT NULL DEFAULT 'QUEUED',
            idempotency_key VARCHAR(192) NOT NULL UNIQUE,
            attempt_count INTEGER NOT NULL DEFAULT 0,
            next_retry_at VARCHAR(64),
            provider_message_id VARCHAR(192),
            provider_status VARCHAR(64),
            last_error TEXT,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            sent_at VARCHAR(64),
            delivered_at VARCHAR(64),
            failed_at VARCHAR(64),
            CONSTRAINT chk_notif_deliv_principal CHECK (recipient_principal_type IN ('FARMER', 'TEAM_MEMBER')),
            CONSTRAINT chk_notif_deliv_role CHECK (recipient_role IN ('OWNER', 'MANAGER', 'VIEWER')),
            CONSTRAINT chk_notif_deliv_channel CHECK (channel IN ('PUSH', 'SMS', 'EMAIL')),
            CONSTRAINT chk_notif_deliv_status CHECK (status IN ('QUEUED', 'PROCESSING', 'SENT', 'DELIVERED', 'RETRY_PENDING', 'SUBMISSION_UNKNOWN', 'FAILED', 'CANCELLED'))
          );
          INSERT INTO notification_deliveries_v2 SELECT * FROM notification_deliveries;
          CREATE TABLE notification_delivery_attempts_backup AS SELECT * FROM notification_delivery_attempts;
          DROP TABLE notification_delivery_attempts;
          DROP TABLE notification_deliveries;
          ALTER TABLE notification_deliveries_v2 RENAME TO notification_deliveries;
          CREATE TABLE notification_delivery_attempts (
            id VARCHAR(64) PRIMARY KEY,
            delivery_id VARCHAR(64) NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE,
            attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
            provider VARCHAR(64) NOT NULL,
            provider_message_id VARCHAR(192),
            request_timestamp VARCHAR(64) NOT NULL,
            response_timestamp VARCHAR(64),
            response_status INTEGER,
            error_code VARCHAR(64),
            error_message TEXT,
            result VARCHAR(32) NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            CONSTRAINT chk_notif_attempt_result CHECK (
              result IN ('ACCEPTED', 'SENT', 'DELIVERED', 'RETRYABLE_FAILURE', 'PERMANENT_FAILURE', 'SUBMISSION_UNKNOWN', 'CANCELLED')
            ),
            CONSTRAINT uq_notif_delivery_attempt_num UNIQUE (delivery_id, attempt_number)
          );
          INSERT INTO notification_delivery_attempts SELECT * FROM notification_delivery_attempts_backup;
          DROP TABLE notification_delivery_attempts_backup;
        `);
      });
      await db.exec(`
        CREATE INDEX IF NOT EXISTS idx_notif_deliv_pending_retry
          ON notification_deliveries(status, next_retry_at)
          WHERE status IN ('QUEUED', 'RETRY_PENDING');
        CREATE INDEX IF NOT EXISTS idx_notif_deliv_alert_channel
          ON notification_deliveries(alert_id, channel);
        CREATE INDEX IF NOT EXISTS idx_notif_deliv_recipient
          ON notification_deliveries(recipient_principal_type, recipient_principal_id);
        CREATE INDEX IF NOT EXISTS idx_notif_deliv_provider_msg
          ON notification_deliveries(provider_message_id);
        CREATE INDEX IF NOT EXISTS idx_notif_attempts_delivery
          ON notification_delivery_attempts(delivery_id, attempt_number);
      `);
    }

    await db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_notif_deliv_sms_email_provider_msg_unique
         ON notification_deliveries(channel, provider_message_id)
         WHERE channel IN ('SMS', 'EMAIL') AND provider_message_id IS NOT NULL`
    );
  }

  // Phase 2E-2A: Safely migrate legacy plaintext sensors.device_token values to SHA-256 device_token_hash
  // without inventing credentials for sensors with NULL tokens.
  const legacyPlaintextSensors = await db.all<{ id: string; device_token: string }>(
    `SELECT id, device_token FROM sensors
     WHERE device_token IS NOT NULL AND TRIM(device_token) <> ''
       AND (device_token_hash IS NULL OR TRIM(device_token_hash) = '')`
  );
  if (legacyPlaintextSensors.length > 0) {
    const migratedAt = new Date().toISOString();
    for (const row of legacyPlaintextSensors) {
      const cleanToken = String(row.device_token).trim();
      const tokenHash = crypto.createHash('sha256').update(cleanToken, 'utf8').digest('hex');
      const tokenPrefix = cleanToken.slice(0, Math.min(16, cleanToken.length));
      await db.run(
        `UPDATE sensors
         SET device_token_hash = ?,
             device_token_prefix = COALESCE(device_token_prefix, ?),
             device_token_created_at = COALESCE(device_token_created_at, ?),
             device_token = NULL
         WHERE id = ?`,
        [tokenHash, tokenPrefix, migratedAt, row.id]
      );
    }
  }

  await db.exec('CREATE INDEX IF NOT EXISTS idx_schedules_prediction ON irrigation_schedules(prediction_id)');
  await db.exec('CREATE INDEX IF NOT EXISTS idx_schedules_cycle_group ON irrigation_schedules(cycle_group_id)');
  await db.exec(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_schedules_optimizer_slot_active
     ON irrigation_schedules(optimizer_slot_id)
     WHERE optimizer_slot_id IS NOT NULL AND status <> 'CANCELLED'`
  );
  await ensureColumn('current_reading', 'data_origin', "VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED'");
  await ensureColumn('telemetry_history', 'data_origin', "VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED'");
  await ensureColumn('weather_cache', 'data_origin', "VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED'");
  const irrigationDataSchema = fs.readFileSync(path.resolve(process.cwd(), 'ml', 'irrigation_data.sql'), 'utf8');
  await db.exec(irrigationDataSchema);
  await db.run(
    `UPDATE irrigation_schedules
     SET data_origin = 'DEMO',
         requires_confirmation = TRUE,
         status = CASE WHEN id = 'sched-dawn-opt' AND status = 'SCHEDULED' THEN 'CANCELLED' ELSE status END,
         updated_at = CURRENT_TIMESTAMP
     WHERE id IN ('sched-dawn-opt', 'sched-hist-opt-1', 'sched-hist-rain-1', 'sched-hist-manual-1')`
  );
  if (isPg) {
    const predictionForeignKey = await db.get<{ count: number }>(
      `SELECT count(*) AS count
       FROM information_schema.table_constraints
       WHERE table_schema = current_schema()
         AND table_name = 'irrigation_schedules'
         AND constraint_name = 'fk_schedules_prediction'`
    );
    if (!predictionForeignKey || Number(predictionForeignKey.count) === 0) {
      await db.exec(
        `ALTER TABLE irrigation_schedules
         ADD CONSTRAINT fk_schedules_prediction
         FOREIGN KEY (prediction_id) REFERENCES irrigation_predictions(id) ON DELETE SET NULL`
      );
    }
  }

  // Ensure farmers table has auth columns (auto-migration check)
  let colNames: string[] = [];
  if (isPg) {
    const columns = await db.all<{ name: string }>(
      "SELECT column_name as name FROM information_schema.columns WHERE table_name = 'farmers'"
    );
    colNames = columns.map((c) => c.name);
  } else {
    const columns = await db.all<{ name: string }>('PRAGMA table_info(farmers)');
    colNames = columns.map((c) => c.name);
  }

  if (colNames.length > 0) {
    if (!colNames.includes('username')) {
      await db.exec('ALTER TABLE farmers ADD COLUMN username TEXT;');
    }
    if (!colNames.includes('password_hash')) {
      await db.exec('ALTER TABLE farmers ADD COLUMN password_hash TEXT;');
    }
  }

  const legacyDemoFarmerId = 'farmer_sethu';
  const enableDemoAccount =
    process.env.NODE_ENV !== 'production' && process.env.ENABLE_DEMO_ACCOUNT !== 'false';
  let demoFarmer = await db.get<{ id: string }>(
    'SELECT id FROM farmers WHERE username = ?',
    ['farmer_sethu']
  );

  if (!demoFarmer && enableDemoAccount) {
    console.log('[DB] Seeding demo farmer account (farmer_sethu) (Section 1.4)...');
    const demoPasswordHash = await bcrypt.hash('DemoFarmer@123', 10);
    await db.run(
      `INSERT INTO farmers (id, username, phone, email, password_hash, name, created_at, updated_at) 
       VALUES (?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [legacyDemoFarmerId, 'farmer_sethu', '+919876543210', 'sethu@sasyam.ai', demoPasswordHash, 'Sethu Raman']
    );
    demoFarmer = { id: legacyDemoFarmerId };
  }

  const demoFarmerId = demoFarmer?.id || legacyDemoFarmerId;
  if (demoFarmer) {
    await db.run(
      `UPDATE fields
       SET farmer_id = ?
       WHERE farmer_id IN (?, ?)
         AND farmer_id <> ?
         AND NOT EXISTS (
           SELECT 1 FROM farmers AS existing_farmer
           WHERE existing_farmer.id = fields.farmer_id
         )`,
      [demoFarmerId, 'farmer_01', legacyDemoFarmerId, demoFarmerId]
    );
  }

  // 3. Check if fields already seeded
  const fieldCount = await db.get<{ count: number }>('SELECT count(*) as count FROM fields');
  if (fieldCount && Number(fieldCount.count) > 0) {
    global.__sasyam_db_initialized__ = true;
    return;
  }

  console.log('[DB] Seeding fields and telemetry for demo farmer...');

  const fields = [
    {
      id: 'field_01',
      name: 'Plot Alpha - Sugarcane',
      farmer_id: demoFarmerId,
      latitude: 16.8524,
      longitude: 74.5815,
      crop_type: 'Sugarcane',
      crop_stage: 'Mid-season',
      soil_type: 'Black Soil',
      area_acres: 12.5,
      sensor_id: 'SNS-F1-001',
    },
    {
      id: 'field_02',
      name: 'Plot Beta - Cotton',
      farmer_id: demoFarmerId,
      latitude: 21.1458,
      longitude: 79.0882,
      crop_type: 'Cotton',
      crop_stage: 'Development',
      soil_type: 'Sandy Loam',
      area_acres: 8.0,
      sensor_id: 'SNS-F2-002',
    },
    {
      id: 'field_03',
      name: 'Plot Gamma - Paddy',
      farmer_id: demoFarmerId,
      latitude: 12.9716,
      longitude: 77.5946,
      crop_type: 'Paddy',
      crop_stage: 'Mid-season',
      soil_type: 'Clay Loam',
      area_acres: 5.2,
      sensor_id: 'SNS-F3-003',
    },
  ];

  for (const f of fields) {
    const profile = SOIL_PROFILES[f.soil_type] || SOIL_PROFILES['Loamy'];
    await db.run(
      `INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        f.id,
        f.name,
        f.farmer_id,
        f.latitude,
        f.longitude,
        f.crop_type,
        f.crop_stage,
        f.soil_type,
        f.area_acres,
        f.sensor_id,
        profile.fieldCapacityPct,
        profile.wiltingPointPct,
      ]
    );

    // Seed corresponding sensor node
    await db.run(
      `INSERT INTO sensors (id, field_id, model, battery_pct, last_seen, status)
       VALUES (?, ?, 'Sasyam-Node-v2', 92.5, datetime('now'), 'ONLINE')`,
      [f.sensor_id, f.id]
    );

    // Seed current reading
    const currentMoisture = profile.optimalMoistureMinPct + (profile.optimalMoistureMaxPct - profile.optimalMoistureMinPct) * 0.65;
    await db.run(
      `INSERT INTO current_reading (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, age_minutes, is_stale, status, data_origin)
       VALUES (?, ?, datetime('now'), ?, 24.5, 92.5, 'OFF', 2.0, 0, 'FRESH', 'DEMO_SEED')`,
      [f.sensor_id, f.id, currentMoisture]
    );

    // Seed 7 days of historical hourly telemetry readings (168 data points)
    const now = Date.now();
    for (let h = 168; h >= 0; h--) {
      const ts = new Date(now - h * 3600 * 1000).toISOString();
      const dailySin = Math.sin((h % 24) / 24 * Math.PI * 2);
      const temp = 22.0 + dailySin * 6.0;
      
      let moisture = currentMoisture - (h * 0.08) % 8;
      let pumpState = 'OFF';
      if (h % 36 === 0) {
        moisture += 12.0;
        pumpState = 'ON';
      }
      moisture = Math.min(Math.max(moisture, profile.wiltingPointPct + 2), profile.fieldCapacityPct + 2);

      await db.run(
        `INSERT INTO telemetry_history (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, is_interpolated, data_origin)
         VALUES (?, ?, ?, ?, ?, 90.0, ?, 0, 'DEMO_SEED')`,
        [f.sensor_id, f.id, ts, Number(moisture.toFixed(2)), Number(temp.toFixed(1)), pumpState]
      );
    }
  }

  // 4. Seed initial event logs
  const initialLogs = [
    {
      source: 'REST',
      sensor_id: 'SNS-F1-001',
      field_id: 'field_01',
      status: 'ACCEPTED',
      reason_code: 'VALID_TELEMETRY',
      reason_detail: 'Soil moisture 31.2% within physical range [0, 100]',
      raw_payload: JSON.stringify({ sensorId: 'SNS-F1-001', fieldId: 'field_01', soilMoisturePct: 31.2, soilTempC: 25.1, batteryPct: 92.5 }),
    },
    {
      source: 'MQTT',
      sensor_id: 'SNS-F2-002',
      field_id: 'field_02',
      status: 'ACCEPTED',
      reason_code: 'VALID_TELEMETRY',
      reason_detail: 'QoS 1 telemetry packet committed to database',
      raw_payload: JSON.stringify({ sensorId: 'SNS-F2-002', fieldId: 'field_02', soilMoisturePct: 15.4, soilTempC: 28.0, batteryPct: 88.0 }),
    },
    {
      source: 'REST',
      sensor_id: 'SNS-F1-001',
      field_id: 'field_01',
      status: 'FLAGGED',
      reason_code: 'MOISTURE_SPIKE',
      reason_detail: 'Delta +22.4% > 20% spike threshold without pump activation',
      raw_payload: JSON.stringify({ sensorId: 'SNS-F1-001', fieldId: 'field_01', soilMoisturePct: 53.6, soilTempC: 24.8, batteryPct: 91.0 }),
    },
  ];

  for (const log of initialLogs) {
    await db.run(
      `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload)
       VALUES (datetime('now'), ?, ?, ?, ?, ?, ?, ?)`,
      [log.source, log.sensor_id, log.field_id, log.status, log.reason_code, log.reason_detail, log.raw_payload]
    );
  }

  await seedCropHealthIfEmpty(demoFarmerId);

  console.log('[DB] Database tables and demo data successfully seeded.');
  global.__sasyam_db_initialized__ = true;
}

async function seedCropHealthIfEmpty(farmerId: string): Promise<void> {
  try {
    const existing = await db.get<{ count: number }>('SELECT count(*) as count FROM crop_health_predictions');
    if (existing && Number(existing.count) > 0) return;

    const samplePredictions = [
      {
        id: 'pred-ch-01',
        farmer_id: farmerId,
        field_id: 'field_01',
        crop_type: 'Cotton',
        crop_stage: 'Flowering',
        symptoms: 'Mild leaf edge curling under high solar irradiance',
        risk_level: 'MODERATE',
        primary_risk: 'Early Moisture Stress & Sucking Pest Pressure',
        confidence_score: 0.74,
        advisory: 'Maintain diurnal 05:30 dawn irrigation to prevent stomatal closure; inspect leaf undersides for aphid colonies before spraying.',
        safety_disclaimer: 'Advisory only. Never apply chemical pesticides without physical leaf inspection and agronomist verification.',
        model_version: 'CropHealth-v1.0 (ICAR-Agronomic Risk Classifier)',
      },
      {
        id: 'pred-ch-02',
        farmer_id: farmerId,
        field_id: 'field_02',
        crop_type: 'Sugarcane',
        crop_stage: 'Tillering',
        symptoms: 'Optimal leaf turgidity, deep green canopy',
        risk_level: 'LOW',
        primary_risk: 'Healthy Canopy — Nominal Pest Incidence',
        confidence_score: 0.92,
        advisory: 'Canopy health optimal. No chemical intervention required. Continue scheduled drip fertigation.',
        safety_disclaimer: 'Advisory only. Regular scouting recommended every 7 days.',
        model_version: 'CropHealth-v1.0 (ICAR-Agronomic Risk Classifier)',
      },
    ];

    for (const p of samplePredictions) {
      await db.run(
        `INSERT INTO crop_health_predictions 
         (id, farmer_id, field_id, crop_type, crop_stage, symptoms, risk_level, primary_risk, confidence_score, advisory, safety_disclaimer, model_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [p.id, p.farmer_id, p.field_id, p.crop_type, p.crop_stage, p.symptoms, p.risk_level, p.primary_risk, p.confidence_score, p.advisory, p.safety_disclaimer, p.model_version]
      );
    }
  } catch (err) {
    console.warn('[DB] Warning seeding crop health predictions:', err);
  }
}

