-- ====================================================================
-- Sasyam AI — PostgreSQL ML Dataset Table & Feature Extraction View
-- Target Database: Smart_Irrigation (PostgreSQL 18)
-- ====================================================================

-- 1. Persistent ML Feature Store Table (for versioning & batch training)
CREATE TABLE IF NOT EXISTS ml_irrigation_dataset (
    record_id VARCHAR(64) PRIMARY KEY,
    field_id VARCHAR(64) NOT NULL,
    sensor_id VARCHAR(64) NOT NULL,
    timestamp_utc TIMESTAMP WITH TIME ZONE NOT NULL,

    -- Telemetry Features
    soil_moisture_pct DOUBLE PRECISION NOT NULL CHECK (soil_moisture_pct BETWEEN 0 AND 100),
    soil_temp_c DOUBLE PRECISION NOT NULL CHECK (soil_temp_c BETWEEN -10 AND 65),
    moisture_delta_6h DOUBLE PRECISION NOT NULL,
    moisture_rolling_24h_mean DOUBLE PRECISION NOT NULL,
    moisture_deficit_pct DOUBLE PRECISION NOT NULL,
    available_water_fraction DOUBLE PRECISION NOT NULL,
    is_interpolated SMALLINT NOT NULL DEFAULT 0 CHECK (is_interpolated IN (0, 1)),
    sensor_age_minutes DOUBLE PRECISION NOT NULL DEFAULT 0.0,

    -- Weather & Evapotranspiration Features
    ambient_temp_c DOUBLE PRECISION NOT NULL,
    ambient_humidity_pct DOUBLE PRECISION NOT NULL CHECK (ambient_humidity_pct BETWEEN 0 AND 100),
    wind_speed_kmh DOUBLE PRECISION NOT NULL DEFAULT 8.0,
    et0_mm_day DOUBLE PRECISION NOT NULL,
    rain_past_24h_mm DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    forecast_rain_24h_mm DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    forecast_rain_48h_mm DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    forecast_rain_prob_pct DOUBLE PRECISION NOT NULL DEFAULT 0.0 CHECK (forecast_rain_prob_pct BETWEEN 0 AND 100),

    -- Agronomic & Soil Profile Features
    crop_type VARCHAR(50) NOT NULL,
    crop_stage VARCHAR(30) NOT NULL,
    crop_kc DOUBLE PRECISION NOT NULL,
    soil_type VARCHAR(50) NOT NULL,
    field_capacity_pct DOUBLE PRECISION NOT NULL,
    wilting_point_pct DOUBLE PRECISION NOT NULL,
    area_acres DOUBLE PRECISION NOT NULL,

    -- Cyclical Temporal & Operational Features
    hour_sin DOUBLE PRECISION NOT NULL,
    hour_cos DOUBLE PRECISION NOT NULL,
    day_of_year_sin DOUBLE PRECISION NOT NULL,
    day_of_year_cos DOUBLE PRECISION NOT NULL,
    hours_since_last_irrigation DOUBLE PRECISION NOT NULL,

    -- Ground-Truth Supervised Labels
    irrigation_needed SMALLINT NOT NULL CHECK (irrigation_needed IN (0, 1)),
    irrigation_action VARCHAR(30) NOT NULL CHECK (
        irrigation_action IN ('SKIP_RAIN', 'HOLD_OPTIMAL', 'REDUCE_DOSE', 'IRRIGATE_FULL')
    ),
    recommended_water_mm DOUBLE PRECISION NOT NULL CHECK (recommended_water_mm >= 0),
    recommended_pump_duration_min INTEGER NOT NULL CHECK (recommended_pump_duration_min >= 0),

    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for fast time-series splits and field-grouped cross-validation
CREATE INDEX IF NOT EXISTS idx_ml_dataset_timestamp ON ml_irrigation_dataset (timestamp_utc);
CREATE INDEX IF NOT EXISTS idx_ml_dataset_field_time ON ml_irrigation_dataset (field_id, timestamp_utc);
CREATE INDEX IF NOT EXISTS idx_ml_dataset_action ON ml_irrigation_dataset (irrigation_action);

-- 2. Live Feature Engineering View from Raw Telemetry History
-- Joins telemetry_history with rolling window aggregations (6h delta & 24h moving average)
CREATE OR REPLACE VIEW v_ml_live_telemetry_features AS
WITH ordered_telemetry AS (
    SELECT
        th.id,
        th.field_id,
        th.sensor_id,
        th.timestamp AS timestamp_utc,
        th.soil_moisture_pct::DOUBLE PRECISION AS soil_moisture_pct,
        th.soil_temp_c::DOUBLE PRECISION AS soil_temp_c,
        CASE WHEN th.is_interpolated THEN 1 ELSE 0 END AS is_interpolated,
        th.is_spike_flagged,
        LAG(th.soil_moisture_pct::DOUBLE PRECISION, 6) OVER (
            PARTITION BY th.sensor_id ORDER BY th.timestamp
        ) AS moisture_6h_ago,
        AVG(th.soil_moisture_pct::DOUBLE PRECISION) OVER (
            PARTITION BY th.sensor_id
            ORDER BY th.timestamp
            ROWS BETWEEN 23 PRECEDING AND CURRENT ROW
        ) AS moisture_rolling_24h_mean
    FROM telemetry_history th
    WHERE th.is_spike_flagged = FALSE
      AND th.soil_moisture_pct BETWEEN 0 AND 100
      AND th.soil_temp_c BETWEEN -10 AND 65
)
SELECT
    ot.field_id,
    ot.sensor_id,
    ot.timestamp_utc,
    ot.soil_moisture_pct,
    ot.soil_temp_c,
    ROUND((ot.soil_moisture_pct - COALESCE(ot.moisture_6h_ago, ot.soil_moisture_pct))::NUMERIC, 3) AS moisture_delta_6h,
    ROUND(ot.moisture_rolling_24h_mean::NUMERIC, 3) AS moisture_rolling_24h_mean,
    ot.is_interpolated,
    ROUND(SIN(2 * PI() * EXTRACT(HOUR FROM ot.timestamp_utc) / 24.0)::NUMERIC, 4) AS hour_sin,
    ROUND(COS(2 * PI() * EXTRACT(HOUR FROM ot.timestamp_utc) / 24.0)::NUMERIC, 4) AS hour_cos,
    ROUND(SIN(2 * PI() * EXTRACT(DOY FROM ot.timestamp_utc) / 365.25)::NUMERIC, 4) AS day_of_year_sin,
    ROUND(COS(2 * PI() * EXTRACT(DOY FROM ot.timestamp_utc) / 365.25)::NUMERIC, 4) AS day_of_year_cos
FROM ordered_telemetry ot;

-- 3. Example Export Command for psql (CSV export for scikit-learn / XGBoost)
-- \copy (SELECT * FROM ml_irrigation_dataset ORDER BY timestamp_utc ASC) TO 'irrigation_ml_dataset.csv' WITH CSV HEADER;

-- 4. Verified Real-World Training Outcomes View (Fail-Closed Provenance)
CREATE OR REPLACE VIEW v_ml_verified_training_outcomes AS
SELECT
    id AS outcome_id,
    field_id,
    farmer_id,
    prediction_id,
    schedule_id,
    execution_id,
    irrigation_method,
    actual_irrigation_at,
    actual_volume_liters,
    actual_duration_minutes,
    data_origin,
    volume_source,
    measurement_reference,
    review_status,
    eligibility_status,
    observed_moisture_before_pct,
    observed_moisture_after_pct,
    created_at
FROM irrigation_outcomes
WHERE review_status = 'APPROVED'
  AND eligibility_status = 'VALIDATED'
  AND data_origin = 'LIVE_INGEST'
  AND volume_source = 'VERIFIED_FLOW_METER'
  AND actual_volume_liters IS NOT NULL
  AND actual_volume_liters > 0
  AND CAST(actual_volume_liters AS DOUBLE PRECISION) < 'Infinity'::double precision
  AND CAST(actual_volume_liters AS DOUBLE PRECISION) <> 'NaN'::double precision
  AND measurement_reference IS NOT NULL
  AND TRIM(measurement_reference) <> ''
ORDER BY actual_irrigation_at ASC;
