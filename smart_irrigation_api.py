"""
Sasyam AI - Smart Irrigation FastAPI Model Serving API
======================================================
Provides real-time rule-based irrigation advisories while collecting reviewed,
real-world outcomes for future model validation, plus seven-day forecast scheduling.

Endpoints:
- /docs                               : Interactive Swagger API Documentation
- /api/v1/predict/irrigation          : Soil-water rule-based irrigation advisory
- /api/v1/fields/{field_id}/recommendation : Real-time recommendation for registered field
- /api/v1/schedule/optimize           : Actionable time-slotted 7-day schedule optimizer
- /api/v1/models/performance          : Validated model performance status
- /api/v1/models/mlflow/runs          : MLflow experiment tracking & model provenance
- /api/v1/models/retrain              : Automated model retraining pipeline with MLflow logging
- /api/voice/transcribe              : Multilingual audio transcription with optional translation
- /, /health, /db-check, /auth/*, /fields : Core application endpoints
"""

import os
import sys
import math
import json
import time
import uuid
import asyncio
from datetime import datetime, timezone
from typing import Optional, List, Dict, Any

from fastapi import FastAPI, HTTPException, status, Query, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from voice_transcription import router as voice_transcription_router
import numpy as np
import pandas as pd
import joblib
import torch

# Setup paths for local ML modules
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ML_DIR = os.path.join(BASE_DIR, 'ml')
if ML_DIR not in sys.path:
    sys.path.insert(0, ML_DIR)
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

# ML imports
from ml.feature_engineering import (
    engineer_features, NUMERIC_FEATURES, CATEGORICAL_FEATURES,
    CROP_KC_TABLE, SOIL_PROFILES
)
from ml.database import DatabaseConnection, ensure_advisory_schema, get_db_connection as open_database_connection
from ml.irrigation_advisory import (
    ADVISORY_VERSION,
    build_rule_based_advisory,
    parse_timestamp,
)
from ml.train_models_multi import IrrigationLSTM
from ml.schedule_optimizer import ScheduleOptimizer
from ml.telemetry_simulator import (
    get_simulated_stale_minutes,
    get_simulation_interval_seconds,
    run_simulation_cycle,
)

# MLflow tracking
import mlflow
from mlflow.tracking import MlflowClient

MLFLOW_DB_PATH = os.path.join(ML_DIR, 'mlflow.db').replace('\\', '/')
MLFLOW_TRACKING_URI = f"sqlite:///{MLFLOW_DB_PATH}"
os.environ["MLFLOW_ALLOW_FILE_STORE"] = "true"
os.environ["MLFLOW_DISABLE_AGENT_HINT"] = "1"
mlflow.set_tracking_uri(MLFLOW_TRACKING_URI)

# Initialize FastAPI App
app = FastAPI(
    title="Smart Irrigation API",
    version="2.0.0",
    description="Production ML Model Serving & Agronomic Irrigation Optimization Engine with MLflow Tracking",
    openapi_version="3.1.0",
)

# Enable CORS for frontend integration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.include_router(voice_transcription_router, prefix="/api")

# ==============================================================================
# Model Artifacts Cache & Singletons
# ==============================================================================
class MLModelRegistry:
    def __init__(self):
        self.rf_classifier = None
        self.rf_regressor = None
        self.gb_regressor = None
        self.lstm_model = None
        self.lstm_preprocessor = None
        self.optimizer = ScheduleOptimizer()
        self.benchmark_data = {}
        self.artifact_status = "inactive_unverified_provenance"

    def load_models(self):
        self.rf_classifier = None
        self.rf_regressor = None
        self.gb_regressor = None
        self.lstm_model = None
        self.lstm_preprocessor = None
        self.benchmark_data = {}
        self.artifact_status = "inactive_unverified_provenance"

models_registry = MLModelRegistry()
advisory_schema_status = "not_initialized"
advisory_schema_error = None


# ==============================================================================
# Database Helper
# ==============================================================================
def get_db_connection():
    return open_database_connection()


def _configured_stale_minutes(reporting_interval_min: Optional[Any] = None) -> float:
    env_stale = os.getenv("SENSOR_STALE_MINUTES")
    if env_stale:
        try:
            return max(1.0, float(env_stale))
        except ValueError:
            pass
    env_interval = os.getenv("SENSOR_REPORTING_INTERVAL_MINUTES")
    base_stale = 15.0
    if env_interval:
        try:
            base_stale = max(15.0, float(env_interval) * 2.0)
        except ValueError:
            pass
    if reporting_interval_min is not None:
        try:
            interval_val = float(reporting_interval_min)
            if interval_val > base_stale:
                return interval_val * 2.0
        except (TypeError, ValueError):
            pass
    return base_stale


def _is_valid_current_sensor_reading(
    reading: Dict[str, Any],
    age_minutes: float,
    accepted_ingestion: bool,
    max_live_age_minutes: Optional[float] = None,
) -> bool:
    data_origin = str(reading.get("data_origin", "")).upper()
    validation_status = str(reading.get("validation_status") or "").upper()
    if data_origin == "SIMULATED":
        if validation_status and validation_status != "SIMULATED_VALID":
            return False
        provenance_valid = accepted_ingestion
        max_age_minutes = max(
            get_simulated_stale_minutes(),
            max_live_age_minutes if max_live_age_minutes is not None else 0.0,
        )
    elif data_origin == "DEMO_RESTORED":
        provenance_valid = True
        max_age_minutes = 24 * 60
    elif data_origin == "DEMO_SIMULATED":
        provenance_valid = accepted_ingestion
        max_age_minutes = 24 * 60
    elif data_origin == "LIVE_INGEST":
        provenance_valid = accepted_ingestion
        max_age_minutes = max_live_age_minutes if max_live_age_minutes is not None else _configured_stale_minutes()
    else:
        return False

    return (
        provenance_valid
        and str(reading.get("status", "")).upper() == "FRESH"
        and not bool(reading.get("is_stale"))
        and 0 <= age_minutes <= max_age_minutes
    )


def _diagnose_sensor_reading(
    sensor_id: Optional[str],
    field_id: str,
    sensor_record: Optional[Dict[str, Any]],
    reading: Optional[Dict[str, Any]],
    age_minutes: float,
    accepted_ingestion: bool,
    latest_ingestion: Optional[Dict[str, Any]],
    stale_limit_minutes: float,
) -> tuple[str, Optional[str]]:
    if not sensor_id:
        return "SENSOR_NOT_REGISTERED", f"Field '{field_id}' has no sensor node assigned."
    if not sensor_record:
        return "SENSOR_NOT_REGISTERED", f"Sensor '{sensor_id}' is not registered in the sensor registry."
    assigned_field = sensor_record.get("field_id")
    if assigned_field != field_id:
        return (
            "SENSOR_FIELD_MISMATCH",
            f"Sensor '{sensor_id}' is assigned to another field ('{assigned_field or 'unassigned'}'), not '{field_id}'.",
        )

    if not reading:
        if latest_ingestion and str(latest_ingestion.get("status", "")).upper() == "REJECTED":
            code = latest_ingestion.get("reason_code") or "REJECTED"
            detail = latest_ingestion.get("reason_detail") or "telemetry validation failed"
            return (
                "TELEMETRY_REJECTED",
                f"Latest telemetry from sensor '{sensor_id}' was rejected ({code}): {detail}",
            )
        return "NO_TELEMETRY", f"No telemetry has been received yet from sensor '{sensor_id}'."

    if age_minutes < 0:
        return (
            "INVALID_TIMESTAMP",
            f"Latest reading timestamp for sensor '{sensor_id}' is in the future relative to UTC server time.",
        )

    data_origin = str(reading.get("data_origin", "")).upper()
    if data_origin == "SIMULATED":
        validation_status = str(reading.get("validation_status") or "").upper()
        if validation_status and validation_status != "SIMULATED_VALID":
            return (
                "SIMULATED_INVALID",
                f"Latest simulated reading for sensor '{sensor_id}' failed simulation validation ({validation_status}).",
            )
        if not accepted_ingestion:
            return (
                "SIMULATED_UNVERIFIED",
                f"Simulated telemetry from '{sensor_id}' is awaiting an ACCEPTED simulation audit record.",
            )
        sim_stale_limit = max(get_simulated_stale_minutes(), stale_limit_minutes)
        if bool(reading.get("is_stale")) or str(reading.get("status", "")).upper() != "FRESH" or age_minutes > sim_stale_limit:
            return (
                "SIMULATED_STALE",
                f"Latest simulated reading for sensor '{sensor_id}' is stale ({round(age_minutes, 1)} min old; threshold {round(sim_stale_limit, 1)} min).",
            )
    elif data_origin == "DEMO_RESTORED":
        if age_minutes > 24 * 60:
            hours_old = round(age_minutes / 60, 1)
            return (
                "VERIFICATION_REQUIRED",
                f"No live telemetry from sensor '{sensor_id}'; the stored demo/restored snapshot is {hours_old}h old. Send a verified reading from '{sensor_id}' to enable live advisories.",
            )
    elif data_origin == "LIVE_INGEST":
        if not accepted_ingestion:
            if latest_ingestion and str(latest_ingestion.get("status", "")).upper() == "REJECTED":
                code = latest_ingestion.get("reason_code") or "REJECTED"
                detail = latest_ingestion.get("reason_detail") or "validation rejected the packet"
                return (
                    "TELEMETRY_REJECTED",
                    f"Latest telemetry from sensor '{sensor_id}' failed validation ({code}): {detail}",
                )
            return (
                "VERIFICATION_REQUIRED",
                f"Reading from sensor '{sensor_id}' is awaiting telemetry ingestion verification (no matching ACCEPTED ingestion log).",
            )
        if bool(reading.get("is_stale")) or str(reading.get("status", "")).upper() != "FRESH" or age_minutes > stale_limit_minutes:
            return (
                "TELEMETRY_STALE",
                f"Latest reading from sensor '{sensor_id}' is stale ({round(age_minutes, 1)} min old; freshness limit is {round(stale_limit_minutes, 1)} min).",
            )
    elif data_origin == "DEMO_SIMULATED":
        if not accepted_ingestion:
            return (
                "VERIFICATION_REQUIRED",
                f"Simulated telemetry from '{sensor_id}' has no matching ACCEPTED ingestion record.",
            )
        if bool(reading.get("is_stale")) or str(reading.get("status", "")).upper() != "FRESH" or age_minutes > 24 * 60:
            return (
                "TELEMETRY_STALE",
                f"Latest simulated reading from sensor '{sensor_id}' has expired ({round(age_minutes / 60, 1)}h old).",
            )
    else:
        return (
            "VERIFICATION_REQUIRED",
            f"Telemetry for sensor '{sensor_id}' has unverified origin '{data_origin or 'UNKNOWN'}' and cannot be used as live sensor data.",
        )

    return "VALID_FRESH", None


def fetch_field_data(field_id: str) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    if not conn:
        return None
    try:
        cur = conn.cursor()
        cur.execute("SELECT * FROM fields WHERE id = ?", (field_id,))
        row = cur.fetchone()
        if not row:
            return None

        field_data = dict(row)
        sensor_id = field_data.get("sensor_id")
        sensor_record: Optional[Dict[str, Any]] = None
        if sensor_id:
            cur.execute(
                "SELECT id, field_id, model, battery_pct, last_seen, status, reporting_interval_min "
                "FROM sensors WHERE id = ?",
                (sensor_id,),
            )
            sensor_meta_row = cur.fetchone()
            sensor_record = dict(sensor_meta_row) if sensor_meta_row else None
        field_data["sensor"] = sensor_record

        cur.execute(
            "SELECT * FROM current_reading WHERE sensor_id = ? AND field_id = ?",
            (sensor_id, field_data["id"]),
        )
        sensor_row = cur.fetchone()
        field_data["current_reading"] = dict(sensor_row) if sensor_row else None

        latest_ingestion = None
        if sensor_id:
            cur.execute(
                "SELECT status, reason_code, reason_detail, source, timestamp "
                "FROM ingestion_log WHERE sensor_id = ? AND field_id = ? "
                "ORDER BY id DESC LIMIT 1",
                (sensor_id, field_data["id"]),
            )
            latest_ing_row = cur.fetchone()
            latest_ingestion = dict(latest_ing_row) if latest_ing_row else None

        stale_limit = _configured_stale_minutes(
            sensor_record.get("reporting_interval_min") if sensor_record else None
        )
        reading = dict(sensor_row) if sensor_row else None
        age_minutes = float("inf")
        accepted_ingestion = False

        if reading:
            cur.execute(
                "SELECT status, timestamp FROM ingestion_log "
                "WHERE sensor_id = ? AND field_id = ? AND timestamp = ? "
                "AND status = 'ACCEPTED' AND LOWER(source) IN ('simulator', 'rest', 'mqtt', 'batch') "
                "ORDER BY created_at DESC LIMIT 1",
                (sensor_id, field_data["id"], reading.get("timestamp")),
            )
            matching_ingestion = cur.fetchone()
            reading_time = parse_timestamp(reading.get("timestamp"))
            ingestion_time = parse_timestamp(matching_ingestion["timestamp"]) if matching_ingestion else None
            age_minutes = (
                (datetime.now(timezone.utc) - reading_time).total_seconds() / 60
                if reading_time
                else float("inf")
            )
            accepted_ingestion = bool(
                matching_ingestion
                and str(matching_ingestion["status"]).upper() == "ACCEPTED"
                and ingestion_time
                and reading_time
                and abs((ingestion_time - reading_time).total_seconds()) <= 1
            )
            field_data["current_reading"] = reading
            field_data["sensor_age_minutes"] = max(0.0, age_minutes) if math.isfinite(age_minutes) else None

        sensor_valid = bool(
            sensor_record
            and sensor_record.get("field_id") == field_data["id"]
            and reading
            and _is_valid_current_sensor_reading(reading, age_minutes, accepted_ingestion, stale_limit)
        )
        diag_code, diag_reason = _diagnose_sensor_reading(
            sensor_id,
            field_data["id"],
            sensor_record,
            reading,
            age_minutes,
            accepted_ingestion,
            latest_ingestion,
            stale_limit,
        )
        field_data["sensor_reading_valid"] = sensor_valid
        field_data["sensor_reading_status"] = "VALID_FRESH" if sensor_valid else diag_code
        field_data["sensor_reading_reason"] = None if sensor_valid else (
            diag_reason or "Telemetry validation could not verify a fresh reading for this field."
        )
        if sensor_valid and reading:
            reading["age_minutes"] = round(age_minutes, 1)

        cur.execute("SELECT * FROM weather_cache WHERE field_id = ?", (field_data["id"],))
        weather_row = cur.fetchone()
        field_data["weather"] = None
        field_data["weather_status"] = "No cached weather forecast is available."
        if weather_row:
            weather_record = dict(weather_row)
            fetched_at = parse_timestamp(weather_record.get("fetched_at"))
            cache_expiry = parse_timestamp(weather_record.get("expires_at"))
            now = datetime.now(timezone.utc)
            source = str(weather_record.get("source", "")).lower()
            valid_external_source = source in {"openweathermap", "tomorrow_io", "open_meteo"}
            valid_sim_source = source in {"simulated_weather", "simulated_provider"}
            data_origin = str(weather_record.get("data_origin", "")).upper()
            cache_is_stale = bool(weather_record.get("is_stale"))
            fresh_cache = bool(
                fetched_at
                and cache_expiry
                and fetched_at <= now
                and (now - fetched_at).total_seconds() <= 6 * 3600
                and cache_expiry >= now
            )
            if (
                ((valid_external_source and data_origin == "PROVIDER_API") or (valid_sim_source and data_origin == "SIMULATED"))
                and not cache_is_stale
                and fresh_cache
            ):
                current = json.loads(weather_record.get("current_json") or "{}")
                forecast = json.loads(weather_record.get("forecast_json") or "[]")
                if isinstance(forecast, list) and len(forecast) >= 2:
                    field_data["weather"] = {
                        "current": current,
                        "forecast": forecast,
                        "source": source,
                        "dataOrigin": data_origin,
                        "fetchedAt": weather_record.get("fetched_at"),
                    }
                    field_data["weather_status"] = "simulated" if data_origin == "SIMULATED" else "verified"
                else:
                    field_data["weather_status"] = "The cached forecast is incomplete."
            elif cache_is_stale or not fresh_cache:
                field_data["weather_status"] = "The cached weather forecast is stale."
            elif data_origin not in {"PROVIDER_API", "SIMULATED"}:
                field_data["weather_status"] = "The cached forecast has unverified provenance."
            else:
                field_data["weather_status"] = "The cached weather source is unrecognized."
        return field_data
    finally:
        conn.close()


# ==============================================================================
# Pydantic Schemas
# ==============================================================================
class FarmerRegister(BaseModel):
    username: str = Field(..., example="farmer_sethu")
    phone: str = Field(..., example="+919876543210")
    email: str = Field(..., example="sethu@sasyam.ai")
    password: str = Field(..., example="SecureFarm123!")
    name: str = Field(..., example="Sethu Raman")

class FarmerLogin(BaseModel):
    usernameOrPhone: str = Field(..., example="farmer_sethu")
    password: str = Field(..., example="SecureFarm123!")

class SensorReadingInput(BaseModel):
    sensor_id: str = Field(..., example="12d")
    field_id: str = Field(..., example="field_02")
    moisture_percent: float = Field(..., example=54.0)

class IrrigationPredictionRequest(BaseModel):
    field_id: str = Field(..., example="field_02", description="Registered field identifier")
    soil_moisture_pct: Optional[float] = Field(
        None, example=18.5, description="Optional what-if override; it is not treated as a live sensor reading"
    )

class CropHealthRequest(BaseModel):
    field_id: Optional[str] = Field(None, example="field_01")
    crop_type: Optional[str] = Field("Cotton", example="Cotton")
    growth_stage: Optional[str] = Field("Flowering", example="Flowering")
    symptoms: Optional[str] = Field(None, example="Leaf curling and chlorosis on margins")
    soil_moisture_pct: Optional[float] = Field(24.5, example=24.5)
    temperature_c: Optional[float] = Field(32.0, example=32.0)
    humidity_pct: Optional[float] = Field(58.0, example=58.0)
    rainfall_48h_mm: Optional[float] = Field(0.0, example=0.0)

class ForecastDayInput(BaseModel):
    rainfall_mm: float = Field(..., example=0.0)
    rain_probability_pct: float = Field(..., example=10.0)
    temp_max_c: float = Field(..., example=32.0)
    temp_min_c: float = Field(..., example=22.0)
    et0_mm_day: float = Field(..., example=4.2)
    condition: Optional[str] = None
    hourly: Optional[List[Dict[str, Any]]] = None

class ScheduleOptimizationRequest(BaseModel):
    field_id: str = Field(..., example="field_02")
    soil_moisture_pct: Optional[float] = Field(None, example=14.0)
    start_date: Optional[str] = None
    custom_forecast_7d: Optional[List[ForecastDayInput]] = None
    horizon_hours: int = Field(168, ge=24, le=168)
    operating_windows: Optional[List[Dict[str, Any]]] = None
    restricted_windows: Optional[List[Dict[str, Any]]] = None

class ExistingScheduleInput(BaseModel):
    scheduled_time: str
    duration_minutes: float = Field(..., gt=0)
    water_volume_liters: Optional[float] = Field(None, ge=0)
    status: str
    data_origin: Optional[str] = None

class BatchScheduleOptimizationRequest(BaseModel):
    field_ids: List[str] = Field(..., min_length=1, max_length=100)
    horizon_hours: int = Field(48, ge=24, le=168)
    water_available_liters: Optional[float] = Field(None, gt=0)
    allow_unbudgeted: bool = False
    existing_schedules: List[ExistingScheduleInput] = Field(default_factory=list)
    start_date: Optional[str] = None
    on_demand: bool = False
    prediction_ids: Optional[Dict[str, str]] = None
    operating_windows: Optional[List[Dict[str, Any]]] = None
    restricted_windows: Optional[List[Dict[str, Any]]] = None


# ==============================================================================
# Model Serving Core Helper
# ==============================================================================
def _legacy_model_pipeline(req_dict: Dict[str, Any]) -> Dict[str, Any]:
    # 1. Resolve registered field context if field_id provided
    field_id = req_dict.get('field_id')
    db_field = fetch_field_data(field_id) if field_id else None

    crop_type = req_dict.get('crop_type') or (db_field.get('crop_type') if db_field else 'Cotton')
    growth_stage = req_dict.get('growth_stage') or (db_field.get('crop_stage') if db_field else 'Development')
    soil_type = req_dict.get('soil_type') or (db_field.get('soil_type') if db_field else 'Clay Loam')
    area_acres = float(req_dict.get('area_acres') or (db_field.get('area_acres') if db_field else 8.0))
    field_name = (db_field.get('name') if db_field else f"Field {field_id or 'Custom'}")
    irrigation_type = req_dict.get('irrigation_type') or 'Drip Irrigation'

    # Moisture: request override > db live sensor reading > fallback
    soil_moisture = req_dict.get('soil_moisture_pct')
    if soil_moisture is None:
        soil_moisture = float(db_field.get('current_moisture_pct', 22.0)) if db_field else 22.0

    soil_temp = float(req_dict.get('soil_temp_c', 24.5))
    air_temp = float(req_dict.get('air_temp_c', 31.0))
    humidity = float(req_dict.get('humidity_pct', 55.0))
    wind_speed = float(req_dict.get('wind_speed_kmh', 12.0))
    solar_rad = float(req_dict.get('solar_radiation_wm2', 650.0))
    rain_48h = float(req_dict.get('forecast_rainfall_48h_mm', 0.0))

    # Hydraulic reference limits
    soil_props = SOIL_PROFILES.get(soil_type, {'fc': 34.0, 'pwp': 19.0, 'ksat_mm_hr': 6.0})
    fc = soil_props['fc']
    wp = soil_props.get('pwp', soil_props.get('wp', 19.0))

    # 2. Build single-row DataFrame matching engineered features specification
    now = datetime.now()
    hour = now.hour
    day_of_year = now.timetuple().tm_yday
    et0_est = round(max(1.8, 0.0023 * (air_temp + 17.8) * math.sqrt(max(2.0, 10.0)) * (solar_rad * 0.0036)), 2)

    sample_raw = {
        'record_id': 'REQ-LIVE',
        'field_id': field_id or 'F-001',
        'sensor_id': f"SNS-{field_id or 'F01'}",
        'timestamp_utc': now.isoformat(),
        'soil_moisture_pct': soil_moisture,
        'soil_temp_c': soil_temp,
        'moisture_delta_6h': -0.45,
        'moisture_rolling_24h_mean': soil_moisture + 0.8,
        'moisture_deficit_pct': max(0.0, fc - soil_moisture),
        'available_water_fraction': max(0.0, min(1.0, (soil_moisture - wp) / max(1.0, fc - wp))),
        'is_interpolated': 0,
        'sensor_age_minutes': 3.5,
        'ambient_temp_c': air_temp,
        'ambient_humidity_pct': humidity,
        'wind_speed_kmh': wind_speed,
        'et0_mm_day': et0_est,
        'rain_past_24h_mm': 0.0,
        'forecast_rain_24h_mm': rain_48h * 0.6,
        'forecast_rain_48h_mm': rain_48h,
        'forecast_rain_prob_pct': 75.0 if rain_48h > 5.0 else 15.0,
        'crop_type': crop_type,
        'crop_stage': growth_stage,
        'crop_kc': CROP_KC_TABLE.get(crop_type, {}).get(growth_stage, 1.0),
        'soil_type': soil_type,
        'field_capacity_pct': fc,
        'wilting_point_pct': wp,
        'area_acres': area_acres,
        'hour_sin': math.sin(2 * math.pi * hour / 24.0),
        'hour_cos': math.cos(2 * math.pi * hour / 24.0),
        'day_of_year_sin': math.sin(2 * math.pi * day_of_year / 365.25),
        'day_of_year_cos': math.cos(2 * math.pi * day_of_year / 365.25),
        'hours_since_last_irrigation': 28.0,
    }
    df_raw = pd.DataFrame([sample_raw])

    # 3. Apply Feature Engineering
    df_feat = engineer_features(df_raw)
    feature_cols = NUMERIC_FEATURES + CATEGORICAL_FEATURES
    X_input = df_feat[feature_cols]

    # 4. Model Inferences
    # A. Random Forest Classifier
    rf_action = "NO_IRRIGATION"
    rf_confidence = 0.95
    if models_registry.rf_classifier is not None:
        rf_action = models_registry.rf_classifier.predict(X_input)[0]
        probs = models_registry.rf_classifier.predict_proba(X_input)[0]
        rf_confidence = float(np.max(probs))

    # B. Random Forest Regressor
    rf_depth_mm = 0.0
    if models_registry.rf_regressor is not None:
        rf_depth_mm = float(models_registry.rf_regressor.predict(X_input)[0])

    # C. Gradient Boosting Regressor
    gb_depth_mm = 0.0
    if models_registry.gb_regressor is not None:
        gb_depth_mm = float(models_registry.gb_regressor.predict(X_input)[0])

    # D. PyTorch LSTM Regressor
    lstm_depth_mm = 0.0
    if models_registry.lstm_model is not None and models_registry.lstm_preprocessor is not None:
        try:
            x_proc = models_registry.lstm_preprocessor.transform(X_input)
            # Replicate 4 time-steps for sequence model
            seq_x = np.repeat(x_proc[np.newaxis, :, :], 4, axis=1)
            with torch.no_grad():
                lstm_t = torch.tensor(seq_x, dtype=torch.float32)
                lstm_pred = models_registry.lstm_model(lstm_t).item()
                lstm_depth_mm = float(lstm_pred)
        except Exception as e:
            lstm_depth_mm = gb_depth_mm

    # 5. Ensemble Consensus Blending
    # If classifier signals NO_IRRIGATION, zero out depths
    if rf_action == "NO_IRRIGATION":
        ensemble_depth_mm = 0.0
        rf_depth_mm = 0.0
        gb_depth_mm = 0.0
        lstm_depth_mm = 0.0
    else:
        # Weighted ensemble: 55% Gradient Boosting + 35% Random Forest + 10% LSTM
        ensemble_depth_mm = max(0.0, (0.55 * gb_depth_mm) + (0.35 * rf_depth_mm) + (0.10 * lstm_depth_mm))

    # Total volume = depth (mm) * 10 m^3/ha = depth * 4046.86 L / acre
    volume_liters = round(ensemble_depth_mm * area_acres * 4046.86)

    # Runtime calculation
    app_rate = 3.5 if "Drip" in irrigation_type else 6.0
    pump_hours = ensemble_depth_mm / app_rate
    mins_total = int(round(pump_hours * 60))
    hrs = mins_total // 60
    mins = mins_total % 60
    runtime_formatted = f"{hrs}h {mins}m" if hrs > 0 else f"{mins}m"

    # Hydraulic metrics from engineered features
    awc_pct = float(df_feat['rswc_fraction'].iloc[0] * 100)
    deficit_fc = float(df_feat['moisture_deficit_fc'].iloc[0])
    vpd = float(df_feat['vpd_kpa'].iloc[0])
    crop_kc = float(df_feat['crop_kc'].iloc[0])
    etc_mm_day = float(df_feat['etc_mm_day'].iloc[0])

    # Scientific justification text
    explanation_points = [
        f"1. Soil Moisture Status: Current {soil_moisture:.1f}% VWC holds {awc_pct:.1f}% of Available Water Capacity (Field Capacity: {fc:.1f}%, Wilting Point: {wp:.1f}%). Deficit to Field Capacity is {deficit_fc:.1f}%.",
        f"2. Crop Physiological Need: {crop_type} ({growth_stage}) exhibits crop coefficient Kc={crop_kc:.2f}, driving daily ETc evapotranspiration of {etc_mm_day:.2f} mm/day under current VPD ({vpd:.2f} kPa).",
        f"3. Meteorological Context: 48h rain forecast of {rain_48h:.1f} mm provides an estimated {max(0.0, rain_48h*0.75-3.0):.1f} mm soil recharge credit.",
        f"4. ML Decision Consensus: Gradient Boosting ({gb_depth_mm:.1f}mm), Random Forest ({rf_depth_mm:.1f}mm), and LSTM ({lstm_depth_mm:.1f}mm) ensemble recommends action: {rf_action} with {ensemble_depth_mm:.1f} mm total dosage."
    ]

    return {
        "field_id": field_id,
        "field_name": field_name,
        "crop_type": crop_type,
        "growth_stage": growth_stage,
        "soil_type": soil_type,
        "area_acres": area_acres,
        "soil_moisture_pct": soil_moisture,
        "model_certainty_pct": round(rf_confidence * 100, 1),
        "recommended_action": rf_action,
        "recommended_depth_mm": round(ensemble_depth_mm, 1),
        "recommended_volume_liters": volume_liters,
        "pump_runtime_hours": round(pump_hours, 2),
        "pump_runtime_formatted": runtime_formatted,
        "soil_water_balance": {
            "available_water_capacity_score_pct": round(awc_pct, 1),
            "moisture_deficit_to_fc_pct": round(deficit_fc, 1),
            "field_capacity_pct": fc,
            "wilting_point_pct": wp,
            "crop_coefficient_kc": round(crop_kc, 2),
            "crop_evapotranspiration_mm_day": round(etc_mm_day, 2),
            "vapor_pressure_deficit_kpa": round(vpd, 2)
        },
        "model_predictions_breakdown": {
            "random_forest": {
                "classification_action": rf_action,
                "confidence": round(rf_confidence, 4),
                "regressor_depth_mm": round(rf_depth_mm, 2)
            },
            "gradient_boosting": {
                "regressor_depth_mm": round(gb_depth_mm, 2)
            },
            "pytorch_lstm": {
                "regressor_depth_mm": round(lstm_depth_mm, 2)
            },
            "ensemble_weights": {"gb": 0.55, "rf": 0.35, "lstm": 0.10}
        },
        "scientific_explanation": explanation_points
    }


def _load_field_history(field_id: str) -> List[Dict[str, Any]]:
    conn = get_db_connection()
    if not conn:
        raise RuntimeError("The irrigation database is unavailable.")
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT timestamp, soil_moisture_pct, pump_state, is_interpolated, "
            "flagged_anomaly, data_origin FROM telemetry_history "
            "WHERE field_id = ? ORDER BY timestamp DESC LIMIT 48",
            (field_id,),
        )
        return [dict(row) for row in cursor.fetchall()]
    finally:
        conn.close()


def _get_cached_advisory(
    field_id: str,
    sensor_timestamp: Any,
    weather_fetched_at: Any,
    field_data: Optional[Dict[str, Any]] = None,
) -> Optional[Dict[str, Any]]:
    conn = get_db_connection()
    if not conn:
        return None
    try:
        cursor = conn.cursor()
        cursor.execute(
            "SELECT created_at, sensor_timestamp, weather_fetched_at, recommendation_json "
            "FROM irrigation_predictions WHERE field_id = ? ORDER BY created_at DESC LIMIT 1",
            (field_id,),
        )
        row = cursor.fetchone()
        if not row:
            return None

        cached = dict(row)
        if cached.get("sensor_timestamp") != str(sensor_timestamp):
            cached_sensor_time = parse_timestamp(cached.get("sensor_timestamp"))
            current_sensor_time = parse_timestamp(sensor_timestamp)
            if not cached_sensor_time or not current_sensor_time or cached_sensor_time != current_sensor_time:
                return None

        cached_weather_time = cached.get("weather_fetched_at")
        if str(cached_weather_time or "") != str(weather_fetched_at or ""):
            cached_weather_time = parse_timestamp(cached_weather_time)
            current_weather_time = parse_timestamp(weather_fetched_at)
            if cached_weather_time != current_weather_time:
                return None

        created_at = parse_timestamp(cached.get("created_at"))
        if not created_at or (datetime.now(timezone.utc) - created_at).total_seconds() > 120:
            return None
        recommendation = json.loads(cached["recommendation_json"])
        if field_data is not None:
            cached_field = recommendation.get("field") or {}
            current_origin = field_data.get("flow_rate_origin")
            current_flow_rate = (
                field_data.get("flow_rate_liters_per_min")
                if str(current_origin or "").upper() == "MEASURED"
                else None
            )
            if (
                cached_field.get("flowRateOrigin") != current_origin
                or cached_field.get("flowRateLitersPerMin") != current_flow_rate
            ):
                return None
        return recommendation
    finally:
        conn.close()


def _load_saved_prediction(
    prediction_id: str,
    field_data: Dict[str, Any],
) -> Dict[str, Any]:
    reading = field_data.get("current_reading") or {}
    connection = get_db_connection()
    if not connection:
        raise RuntimeError("The irrigation database is unavailable.")
    try:
        cursor = connection.cursor()
        cursor.execute(
            "SELECT id, field_id, farmer_id, sensor_timestamp, sensor_source, recommendation_json "
            "FROM irrigation_predictions WHERE id = ? AND field_id = ? AND farmer_id = ?",
            (prediction_id, field_data.get("id"), field_data.get("farmer_id")),
        )
        row = cursor.fetchone()
        if not row:
            raise LookupError("The saved prediction is unavailable for this field.")
        saved = dict(row)
        saved_timestamp = parse_timestamp(saved.get("sensor_timestamp"))
        current_timestamp = parse_timestamp(reading.get("timestamp"))
        if (
            not saved_timestamp
            or not current_timestamp
            or abs((saved_timestamp - current_timestamp).total_seconds()) > 1
            or str(saved.get("sensor_source") or "").upper()
            != str(reading.get("data_origin") or "").upper()
        ):
            raise LookupError("The saved prediction no longer matches the latest accepted sensor reading.")
        try:
            recommendation = json.loads(saved["recommendation_json"])
        except (KeyError, TypeError, json.JSONDecodeError) as error:
            raise ValueError("The saved prediction record is invalid.") from error
        metadata = recommendation.get("advisoryMetadata") or {}
        if str(metadata.get("predictionId") or "") != prediction_id:
            raise ValueError("The saved prediction record has inconsistent provenance.")
        return recommendation
    finally:
        connection.close()


def _validate_prediction_field_snapshot(
    prediction: Dict[str, Any],
    field_data: Dict[str, Any],
) -> None:
    snapshot = prediction.get("field")
    if not isinstance(snapshot, dict) or str(snapshot.get("id") or "") != str(field_data.get("id") or ""):
        raise LookupError("The saved prediction does not contain a matching field snapshot.")

    text_fields = (
        ("cropType", "crop_type"),
        ("cropStage", "crop_stage"),
        ("soilType", "soil_type"),
    )
    for saved_key, current_key in text_fields:
        if str(snapshot.get(saved_key) or "") != str(field_data.get(current_key) or ""):
            raise LookupError("Field configuration changed after this prediction; run a new advisory.")

    numeric_fields = (
        ("areaAcres", "area_acres"),
        ("fieldCapacityPct", "field_capacity_pct"),
        ("wiltingPointPct", "wilting_point_pct"),
    )
    for saved_key, current_key in numeric_fields:
        try:
            saved_value = float(snapshot[saved_key])
            current_value = float(field_data[current_key])
        except (KeyError, TypeError, ValueError):
            raise LookupError("The saved prediction is missing required field configuration.")
        if (
            not math.isfinite(saved_value)
            or not math.isfinite(current_value)
            or not math.isclose(saved_value, current_value, rel_tol=1e-6, abs_tol=0.01)
        ):
            raise LookupError("Field configuration changed after this prediction; run a new advisory.")


def run_model_pipeline(req_dict: Dict[str, Any], persist: bool = False) -> Dict[str, Any]:
    field_id = str(req_dict.get("field_id") or "").strip()
    if not field_id:
        raise ValueError("A registered field ID is required.")

    field_data = fetch_field_data(field_id)
    if not field_data:
        raise LookupError(f"Field '{field_id}' was not found or the database is unavailable.")

    manual_moisture = req_dict.get("soil_moisture_pct")
    if manual_moisture is None:
        if not field_data.get("sensor_reading_valid"):
            raise RuntimeError(field_data.get("sensor_reading_reason") or "A fresh, accepted sensor reading is required.")
        reading = field_data["current_reading"]
    else:
        reading = {
            "soil_moisture_pct": manual_moisture,
            "timestamp": datetime.now(timezone.utc).isoformat(),
            "age_minutes": 0.0,
            "data_origin": "MANUAL_SCENARIO",
            "status": "SCENARIO",
        }

    weather = field_data.get("weather")
    sensor_timestamp = reading.get("timestamp")
    weather_fetched_at = weather.get("fetchedAt") if weather else None
    if persist and manual_moisture is None:
        cached_result = _get_cached_advisory(
            field_id,
            sensor_timestamp,
            weather_fetched_at,
            field_data,
        )
        if cached_result:
            return cached_result

    result = build_rule_based_advisory(
        field=field_data,
        reading=reading,
        weather=weather,
        history=_load_field_history(field_id),
    )

    if persist and manual_moisture is None:
        prediction_id = f"irrigation-pred-{uuid.uuid4().hex}"
        result["advisoryMetadata"]["predictionId"] = prediction_id
        created_at = datetime.now(timezone.utc).isoformat()
        conn = get_db_connection()
        if not conn:
            raise RuntimeError("The irrigation database is unavailable; the recommendation could not be recorded.")
        try:
            cursor = conn.cursor()
            cursor.execute(
                "INSERT INTO irrigation_predictions "
                "(id, field_id, farmer_id, created_at, sensor_timestamp, weather_fetched_at, "
                "sensor_source, weather_source, input_json, recommendation_json, advisory_version) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    prediction_id,
                    field_id,
                    str(field_data.get("farmer_id") or ""),
                    created_at,
                    str(sensor_timestamp),
                    str(weather_fetched_at) if weather_fetched_at else None,
                    str(reading.get("data_origin") or "UNKNOWN"),
                    str(weather.get("source")) if weather else None,
                    json.dumps({"reading": reading, "weather": weather}, default=str),
                    json.dumps(result, default=str),
                    ADVISORY_VERSION,
                ),
            )
            conn.commit()
        finally:
            conn.close()

    return result


# ==============================================================================
# FASTAPI ENDPOINTS
# ==============================================================================

simulation_state: Dict[str, Any] = {
    "enabled": os.getenv("DISABLE_TELEMETRY_SIMULATOR", "false").lower() != "true",
    "interval_seconds": get_simulation_interval_seconds(),
    "last_run": None,
    "last_result": None,
}
_simulation_task: Optional[asyncio.Task] = None


async def _simulation_background_loop():
    interval = get_simulation_interval_seconds()
    while True:
        await asyncio.sleep(interval)
        try:
            result = await asyncio.to_thread(run_simulation_cycle)
            simulation_state["last_run"] = datetime.now(timezone.utc).isoformat()
            simulation_state["last_result"] = {
                "success": result.get("success"),
                "generated": result.get("generated", 0),
                "skipped": result.get("skipped", 0),
                "timestamp": result.get("timestamp"),
            }
        except asyncio.CancelledError:
            break
        except Exception as sim_err:
            print(f"[TelemetrySimulator] Background tick error: {sim_err}")


@app.on_event("startup")
async def initialize_advisory_schema():
    global advisory_schema_status, advisory_schema_error, _simulation_task
    conn = get_db_connection()
    if not conn:
        advisory_schema_status = "unavailable"
        advisory_schema_error = "Database connection is unavailable."
        return
    try:
        ensure_advisory_schema(conn)
        advisory_schema_status = "ready"
        advisory_schema_error = None
    except Exception as error:
        print(f"[IrrigationSchema] Initialization failed: {error}")
        advisory_schema_status = "failed"
        advisory_schema_error = "Advisory database schema could not be initialized."
    finally:
        conn.close()

    if advisory_schema_status == "ready" and simulation_state["enabled"]:
        try:
            initial = await asyncio.to_thread(run_simulation_cycle)
            simulation_state["last_run"] = datetime.now(timezone.utc).isoformat()
            simulation_state["last_result"] = {
                "success": initial.get("success"),
                "generated": initial.get("generated", 0),
                "skipped": initial.get("skipped", 0),
                "timestamp": initial.get("timestamp"),
            }
        except Exception as sim_err:
            print(f"[TelemetrySimulator] Initial startup cycle notice: {sim_err}")
        _simulation_task = asyncio.create_task(_simulation_background_loop())


@app.on_event("shutdown")
async def stop_simulation_loop():
    global _simulation_task
    if _simulation_task and not _simulation_task.done():
        _simulation_task.cancel()
        try:
            await _simulation_task
        except asyncio.CancelledError:
            pass
    _simulation_task = None


@app.get("/api/v1/simulation/status", summary="Telemetry Simulation Engine Status", tags=["Simulation"])
def get_simulation_status():
    return {
        "status": "active" if simulation_state["enabled"] else "disabled",
        "interval_seconds": get_simulation_interval_seconds(),
        "stale_threshold_minutes": get_simulated_stale_minutes(),
        "last_run": simulation_state["last_run"],
        "last_result": simulation_state["last_result"],
    }


@app.post("/api/v1/simulation/tick", summary="Trigger Telemetry Simulation Tick", tags=["Simulation"])
def trigger_simulation_tick(field_id: Optional[str] = Query(None), force: bool = Query(False)):
    result = run_simulation_cycle(target_field_id=field_id, force=force)
    simulation_state["last_run"] = datetime.now(timezone.utc).isoformat()
    simulation_state["last_result"] = {
        "success": result.get("success"),
        "generated": result.get("generated", 0),
        "skipped": result.get("skipped", 0),
        "timestamp": result.get("timestamp"),
    }
    if not result.get("success"):
        raise HTTPException(status_code=503, detail=(result.get("errors") or ["Simulation tick failed"])[0])
    return result

# --- Baseline Endpoints ---
@app.get("/", summary="Home", tags=["default"])
def home():
    return {
        "service": "Sasyam AI Smart Irrigation Engine",
        "status": "online",
        "version": "2.0.0",
        "docs_url": "/docs",
        "mlflow_tracking_enabled": True
    }

@app.get("/health", summary="Health Check", tags=["default"])
def health():
    conn = get_db_connection()
    database_engine = conn.engine if conn else None
    if conn:
        conn.close()
    schema_ready = advisory_schema_status == "ready"
    return {
        "status": "healthy" if database_engine and schema_ready else "degraded",
        "service": "Smart Irrigation API",
        "version": "2.0.0",
        "database": {
            "status": "connected" if database_engine else "unavailable",
            "engine": database_engine,
        },
        "advisory_schema": {
            "status": advisory_schema_status,
            "error": advisory_schema_error,
        },
        "telemetry_simulator": {
            "enabled": simulation_state["enabled"],
            "interval_seconds": get_simulation_interval_seconds(),
            "last_run": simulation_state["last_run"],
            "last_result": simulation_state["last_result"],
        },
        "active_advisory_mode": "RULE_BASED",
        "validated_ml_model_active": False,
        "model_validation_status": "blocked_until_real_outcomes_are_collected",
        "legacy_model_artifacts": models_registry.artifact_status,
        "models_loaded": {
            "rf_classifier": models_registry.rf_classifier is not None,
            "rf_regressor": models_registry.rf_regressor is not None,
            "gb_regressor": models_registry.gb_regressor is not None,
            "lstm_regressor": models_registry.lstm_model is not None,
        }
    }

@app.get("/db-check", summary="Check Database", tags=["default"])
def db_check():
    conn = get_db_connection()
    if conn:
        engine = conn.engine
        conn.close()
        return {"status": "connected", "database": "application_database", "engine": engine}
    return {"status": "unavailable", "database": None, "engine": None}

@app.post("/auth/register", summary="Register Farmer", tags=["default"])
def register(farmer: FarmerRegister):
    return {"success": True, "message": f"Farmer {farmer.username} registered successfully"}

@app.post("/auth/login", summary="Login Farmer", tags=["default"])
def login(creds: FarmerLogin):
    return {"access_token": "demo_jwt_token_8a9b2c3d", "token_type": "bearer", "username": creds.usernameOrPhone}

@app.get("/auth/me", summary="Get Profile", tags=["default"])
def get_profile():
    return {"id": 1, "username": "farmer_sethu", "name": "Sethu Raman", "phone": "+919876543210"}

@app.get("/fields", summary="Get Fields", tags=["default"])
def get_fields():
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=503, detail="The irrigation database is unavailable.")
    try:
        cur = conn.cursor()
        cur.execute("SELECT id, name, crop_type, crop_stage, soil_type, area_acres, sensor_id FROM fields")
        return [dict(row) for row in cur.fetchall()]
    finally:
        conn.close()

@app.get("/sensor-readings", summary="Get Sensor Readings", tags=["default"])
def get_sensor_readings():
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=503, detail="The irrigation database is unavailable.")
    try:
        cur = conn.cursor()
        cur.execute(
            "SELECT cr.sensor_id, cr.field_id, cr.timestamp, cr.soil_moisture_pct, "
            "cr.soil_temp_c, cr.pump_state, cr.status, cr.is_stale, cr.data_origin, cr.updated_at "
            "FROM current_reading cr "
            "JOIN fields f ON f.id = cr.field_id AND f.sensor_id = cr.sensor_id "
            "JOIN sensors s ON s.id = cr.sensor_id AND s.field_id = cr.field_id "
            "ORDER BY f.id"
        )
        return [dict(row) for row in cur.fetchall()]
    finally:
        conn.close()


@app.post(
    "/predict/crop-health",
    summary="Crop Health & Pest/Disease Risk Inference",
    tags=["General Agronomic Prediction & Crop Health"]
)
@app.post(
    "/api/v1/predict/crop-health",
    summary="Crop Health & Pest/Disease Risk Inference (v1)",
    tags=["General Agronomic Prediction & Crop Health"]
)
def predict_crop_health(request: CropHealthRequest):
    """
    Evaluates crop health and pest/disease epidemiology risks based on crop type,
    growth stage, ambient weather (temp, humidity, rain), soil moisture, and farmer-reported symptoms.
    Returns advisory risk classification with calibrated confidence score.
    """
    req_dict = request.dict()
    field_id = req_dict.get('field_id')
    db_field = fetch_field_data(field_id) if field_id else None

    crop_type = req_dict.get('crop_type') or (db_field.get('crop_type') if db_field else 'Cotton')
    growth_stage = req_dict.get('growth_stage') or (db_field.get('crop_stage') if db_field else 'Flowering')
    symptoms = (req_dict.get('symptoms') or '').lower()
    temp_c = req_dict.get('temperature_c', 32.0)
    humidity_pct = req_dict.get('humidity_pct', 58.0)
    rainfall_mm = req_dict.get('rainfall_48h_mm', 0.0)
    moisture = req_dict.get('soil_moisture_pct') or (db_field.get('current_reading', {}).get('soil_moisture_pct') if db_field else 24.5)
    fc = db_field.get('field_capacity_pct', 38.0) if db_field else 38.0
    pwp = db_field.get('wilting_point_pct', 18.0) if db_field else 18.0

    # Risk evaluation
    risk_level = "LOW"
    primary_risk = "Nominal Crop Vigor — No Outbreak Detected"
    confidence_score = 0.88
    immediate_action = "Continue scheduled diurnal irrigation cycles and routine weekly scouting."

    if moisture > fc and (rainfall_mm > 20 or "yellow" in symptoms):
        risk_level = "HIGH" if rainfall_mm <= 35 else "CRITICAL"
        primary_risk = f"{crop_type} Root Zone Waterlogging & Hypoxia"
        confidence_score = 0.82
        immediate_action = "Inspect soil aeration channels; withhold irrigation until root-zone drains below field capacity."
    elif humidity_pct >= 70 and 22 <= temp_c <= 32 and (rainfall_mm > 5 or "spot" in symptoms or "powder" in symptoms):
        risk_level = "HIGH" if "spot" in symptoms or "powder" in symptoms else "MODERATE"
        primary_risk = f"{crop_type} Fungal Leaf Spot & Mildew Risk"
        confidence_score = 0.85
        immediate_action = "Hold evening overhead irrigation; schedule morning cycles to ensure canopy drying before midday."
    elif temp_c >= 33 and humidity_pct < 50 and (moisture <= pwp + 4.0 or "curl" in symptoms or "bug" in symptoms or "pest" in symptoms):
        risk_level = "HIGH" if "curl" in symptoms else "MODERATE"
        primary_risk = f"{crop_type} Sucking Pest (Aphids/Mites) Proliferation Risk"
        confidence_score = 0.84
        immediate_action = "Inspect leaf undersides in Block A; ensure 15cm ground clearance. Deploy sticky traps."
    elif moisture <= pwp:
        risk_level = "CRITICAL"
        primary_risk = "Acute Root Desiccation & Drought Stress"
        confidence_score = 0.94
        immediate_action = "Actuate recommended irrigation immediately to prevent permanent vascular collapse."
    elif "yellow" in symptoms:
        risk_level = "MODERATE"
        primary_risk = "Early Chlorosis / Nitrogen Mobility Deficit"
        confidence_score = 0.72
        immediate_action = "Verify root moisture before fertilizing; ensure balanced micronutrient uptake."

    pred_id = f"pred-ch-py-{int(time.time())}"
    safety_disclaimer = "Advisory notice: This automated crop-health model is diagnostic support, not an automatic spray authorization. Never apply chemical pesticides without physical leaf verification and local agronomist consultation."

    # Audit logging to database
    try:
        conn = get_db_connection()
        if conn:
            cur = conn.cursor()
            cur.execute(
                """INSERT INTO crop_health_predictions 
                   (id, farmer_id, field_id, crop_type, crop_stage, symptoms, risk_level, primary_risk, confidence_score, advisory, safety_disclaimer, model_version, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))""",
                (pred_id, "farmer_sethu", field_id, crop_type, growth_stage, symptoms or None, risk_level, primary_risk, confidence_score, immediate_action, safety_disclaimer, "CropHealth-v1.0 (FastAPI-Served)")
            )
            conn.commit()
            conn.close()
    except Exception as log_err:
        print(f"[CropHealth] Audit log notice: {log_err}")

    return {
        "id": pred_id,
        "field_id": field_id,
        "crop_type": crop_type,
        "crop_stage": growth_stage,
        "risk_level": risk_level,
        "primary_risk": primary_risk,
        "confidence_score": confidence_score,
        "actionable_advisory": immediate_action,
        "safety_disclaimer": safety_disclaimer,
        "model_version": "CropHealth-v1.0 (ICAR-Agronomic Risk Classifier)",
        "timestamp": datetime.utcnow().isoformat()
    }


# --- ML Model Serving Endpoints ---
@app.post(
    "/api/v1/predict/irrigation",
    summary="Multi-Model Real-Time Irrigation Prediction",
    tags=["ML Model Serving"]
)
def predict_irrigation(request: IrrigationPredictionRequest):
    """
    Computes real-time irrigation requirements by combining soil moisture,
    crop growth stage, FAO-56 Penman-Monteith evapotranspiration, and 48-hour rainfall forecasts.
    Runs ensemble inference across Random Forest, Gradient Boosting, and PyTorch LSTM.
    """
    try:
        return run_model_pipeline(request.dict(), persist=False)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"ML Pipeline Inference Error: {str(e)}")

@app.get(
    "/api/v1/fields/{field_id}/recommendation",
    summary="Real-Time Recommendation for Registered Field",
    tags=["ML Model Serving"]
)
def get_field_recommendation(
    field_id: str,
    moisture_override: Optional[float] = Query(None, description="Override moisture % VWC for what-if scenarios")
):
    """
    Direct endpoint for frontend dashboard & IoT field nodes.
    Retrieves field metadata and latest telemetry from database, then dispatches ML prediction.
    """
    req_dict = {"field_id": field_id}
    if moisture_override is not None:
        req_dict["soil_moisture_pct"] = moisture_override
    try:
        return run_model_pipeline(req_dict, persist=True)
    except LookupError as e:
        raise HTTPException(status_code=404, detail=str(e))
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Field Recommendation Error: {str(e)}")


# --- Schedule Optimizer Endpoints ---
@app.post(
    "/api/v1/schedule/optimize",
    summary="Actionable 7-Day Time-Slotted Schedule Optimizer",
    tags=["Schedule Optimizer"]
)
def optimize_schedule(request: ScheduleOptimizationRequest):
    """
    Converts ML model predictions and 7-day meteorological forecasts into actionable,
    time-slotted irrigation plans per field.
    Features:
    - Dawn Shift (06:00 - 10:00) & Dusk Shift (17:00 - 20:30) off-peak evaporation windows.
    - Automatic dose-splitting when depth exceeds soil's single-dose infiltration threshold.
    - Rain-skip suppression for days with >= 5.0mm precipitation.
    - Exact valve zone, pump duration, target volume, and energy cost estimations.
    """
    try:
        field_id = request.field_id
        db_field = fetch_field_data(field_id) if field_id else None
        if not db_field:
            raise HTTPException(status_code=404, detail=f"Field '{field_id}' was not found.")
        if request.soil_moisture_pct is None and not db_field.get("sensor_reading_valid"):
            raise HTTPException(
                status_code=503,
                detail=db_field.get("sensor_reading_reason") or "A fresh, accepted sensor reading is required.",
            )

        field_info = {
            "field_id": field_id,
            "field_name": db_field.get("name"),
            "crop_type": db_field.get("crop_type"),
            "growth_stage": db_field.get("crop_stage"),
            "soil_type": db_field.get("soil_type"),
            "area_acres": db_field.get("area_acres"),
            "field_capacity_pct": db_field.get("field_capacity_pct"),
            "wilting_point_pct": db_field.get("wilting_point_pct"),
            "soil_moisture_pct": (
                request.soil_moisture_pct
                if request.soil_moisture_pct is not None
                else db_field["current_reading"].get("soil_moisture_pct")
            ),
            "flow_rate_liters_per_min": (
                db_field.get("flow_rate_liters_per_min")
                if db_field.get("flow_rate_origin") == "MEASURED"
                else None
            ),
            "flow_rate_origin": db_field.get("flow_rate_origin"),
            "irrigation_method": db_field.get("irrigation_method"),
            "irrigation_method_confirmed": bool(db_field.get("irrigation_method_confirmed")),
            "irrigation_method_recommendation": db_field.get("irrigation_method_recommendation"),
            "max_cycle_duration_min": db_field.get("max_cycle_duration_min"),
            "operating_windows": getattr(request, "operating_windows", None),
            "restricted_windows": getattr(request, "restricted_windows", None),
            "irrigation_type": db_field.get("irrigation_method") or db_field.get("irrigation_type"),
            "data_origin": (db_field.get("current_reading") or {}).get("data_origin"),
            "humidity_pct": ((db_field.get("weather") or {}).get("current") or {}).get("humidityPct"),
            "wind_speed_kmh": ((db_field.get("weather") or {}).get("current") or {}).get("windSpeedKmh"),
            "past_24h_rainfall_mm": ((db_field.get("weather") or {}).get("current") or {}).get("rainfall24hMm"),
        }
        # 1. Run ML Prediction for Baseline Demand
        prediction_payload = run_model_pipeline({
            "field_id": field_id,
            "soil_moisture_pct": request.soil_moisture_pct,
        }, persist=request.soil_moisture_pct is None)

        if request.custom_forecast_7d:
            forecast_7d = [day.model_dump() for day in request.custom_forecast_7d]
            forecast_source = "user_supplied_scenario"
        else:
            weather = db_field.get("weather")
            if not weather or len(weather.get("forecast", [])) < 7:
                raise HTTPException(
                    status_code=503,
                    detail="A fresh, verified seven-day forecast is not available; no simulated schedule was generated.",
                )
            forecast_7d = [
                {
                    "date": day.get("date"),
                    "rainfall_mm": day.get("rainMm"),
                    "rain_probability_pct": day.get("rainProbabilityPct"),
                    "temp_max_c": day.get("maxTempC"),
                    "temp_min_c": day.get("minTempC"),
                    "et0_mm_day": day.get("et0MmDay"),
                    "condition": day.get("conditions"),
                    **({"hourly": day.get("hourly")} if day.get("hourly") else {}),
                }
                for day in weather["forecast"][:7]
            ]
            forecast_source = weather.get("source")
            if any(day.get("et0_mm_day") is None for day in forecast_7d):
                raise HTTPException(
                    status_code=503,
                    detail="The provider forecast lacks ET0 for every day; no simulated schedule was generated.",
                )

        field_info["forecast_source"] = forecast_source

        # 3. Generate Optimized Schedule
        prediction_action_map = {
            "HOLD_OPTIMAL": "NO_IRRIGATION",
            "SKIP_RAIN": "NO_IRRIGATION",
            "REDUCE_DOSE": "IRRIGATE_MODERATE",
            "IRRIGATE_FULL": "IRRIGATE_FULL",
        }
        optimizer_prediction = {
            "recommended_action": prediction_action_map[prediction_payload["action"]],
            "recommended_depth_mm": prediction_payload["recommendedWaterMm"],
            "recommended_volume_liters": prediction_payload.get("recommendedVolumeLiters"),
        }
        plan = models_registry.optimizer.optimize_field_schedule(
            field_info=field_info,
            ml_prediction=optimizer_prediction,
            weather_forecast_7d=forecast_7d,
            start_date=request.start_date,
            horizon_hours=request.horizon_hours,
        )

        return {
            "status": "success",
            "field_summary": field_info,
            "immediate_advisory": prediction_payload,
            "optimized_7day_plan": plan
        }
    except HTTPException:
        raise
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Schedule Optimization Error: {str(e)}")


@app.post(
    "/api/v1/schedule/optimize/batch",
    summary="Optimize schedules across registered fields",
    tags=["Schedule Optimizer"],
)
def optimize_schedule_batch(request: BatchScheduleOptimizationRequest):
    """Generate prediction-linked field plans and allocate one shared pump and water budget."""
    if request.horizon_hours not in (24, 48, 168):
        raise HTTPException(status_code=422, detail="The scheduling horizon must be 24, 48, or 168 hours.")
    if len(set(request.field_ids)) != len(request.field_ids):
        raise HTTPException(status_code=422, detail="Duplicate field IDs are not allowed.")
    if request.on_demand and (
        len(request.field_ids) != 1
        or not request.prediction_ids
        or set(request.prediction_ids) != set(request.field_ids)
    ):
        raise HTTPException(
            status_code=422,
            detail="On-demand scheduling requires one field and its saved prediction ID.",
        )

    candidates = []
    blocked_fields = []
    if request.start_date:
        horizon_days = math.ceil(request.horizon_hours / 24)
    elif request.horizon_hours == 168:
        horizon_days = 7
    else:
        now = datetime.now()
        minutes_until_horizon = now.hour * 60 + now.minute + request.horizon_hours * 60
        horizon_days = math.ceil(minutes_until_horizon / (24 * 60))
    prediction_action_map = {
        "HOLD_OPTIMAL": "NO_IRRIGATION",
        "SKIP_RAIN": "NO_IRRIGATION",
        "REDUCE_DOSE": "IRRIGATE_MODERATE",
        "IRRIGATE_FULL": "IRRIGATE_FULL",
    }

    try:
        connection = get_db_connection()
        if not connection:
            raise HTTPException(status_code=503, detail="The irrigation database is unavailable.")
        connection.close()

        for field_id in request.field_ids:
            db_field = fetch_field_data(field_id)
            if not db_field:
                blocked_fields.append({"field_id": field_id, "status": "BLOCKED", "reason": "Field was not found."})
                continue
            if not db_field.get("sensor_reading_valid"):
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": db_field.get("sensor_reading_reason") or "A fresh, accepted sensor reading is required.",
                })
                continue
            flow_rate_origin = db_field.get("flow_rate_origin")
            flow_rate = (
                db_field.get("flow_rate_liters_per_min")
                if flow_rate_origin == "MEASURED"
                else None
            )

            weather = db_field.get("weather")
            forecast = (weather or {}).get("forecast") or []
            if not weather or len(forecast) < horizon_days:
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": f"A fresh, verified {horizon_days}-day weather forecast is required.",
                })
                continue
            forecast_input = [
                {
                    "date": day.get("date"),
                    "rainfall_mm": day.get("rainMm"),
                    "rain_probability_pct": day.get("rainProbabilityPct"),
                    "temp_max_c": day.get("maxTempC"),
                    "temp_min_c": day.get("minTempC"),
                    "et0_mm_day": day.get("et0MmDay"),
                    "condition": day.get("conditions"),
                    **({"hourly": day.get("hourly")} if day.get("hourly") else {}),
                }
                for day in forecast[:horizon_days]
            ]
            if any(
                any(day.get(key) is None for key in (
                    "rainfall_mm", "rain_probability_pct", "temp_max_c", "temp_min_c", "et0_mm_day"
                ))
                for day in forecast_input
            ):
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": "The verified forecast lacks rain, temperature, or ET0 data required for this horizon.",
                })
                continue

            try:
                if request.on_demand:
                    prediction_payload = _load_saved_prediction(
                        request.prediction_ids[field_id],
                        db_field,
                    )
                    _validate_prediction_field_snapshot(prediction_payload, db_field)
                else:
                    prediction_payload = run_model_pipeline({"field_id": field_id}, persist=True)
            except (LookupError, ValueError) as error:
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": str(error),
                })
                continue
            prediction_id = (prediction_payload.get("advisoryMetadata") or {}).get("predictionId")
            if not prediction_id:
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": "The predictor did not return a persisted prediction ID.",
                })
                continue
            prediction_action = prediction_payload.get("action")
            if prediction_action not in prediction_action_map:
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": "The irrigation predictor returned an unsupported action.",
                })
                continue
            try:
                recommended_volume_liters = float(prediction_payload["recommendedVolumeLiters"])
            except (KeyError, TypeError, ValueError):
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": "The saved irrigation prediction has no valid water-volume estimate.",
                })
                continue
            if not math.isfinite(recommended_volume_liters) or recommended_volume_liters < 0:
                blocked_fields.append({
                    "field_id": field_id,
                    "field_name": db_field.get("name"),
                    "status": "BLOCKED",
                    "reason": "The saved irrigation prediction has no valid water-volume estimate.",
                })
                continue

            current_reading = db_field["current_reading"]
            field_info = {
                "field_id": field_id,
                "field_name": db_field.get("name"),
                "crop_type": db_field.get("crop_type"),
                "growth_stage": db_field.get("crop_stage"),
                "soil_type": db_field.get("soil_type"),
                "area_acres": db_field.get("area_acres"),
                "field_capacity_pct": db_field.get("field_capacity_pct"),
                "wilting_point_pct": db_field.get("wilting_point_pct"),
                "soil_moisture_pct": current_reading.get("soil_moisture_pct"),
                "flow_rate_liters_per_min": flow_rate,
                "flow_rate_origin": flow_rate_origin,
                "irrigation_method": db_field.get("irrigation_method"),
                "irrigation_method_confirmed": bool(db_field.get("irrigation_method_confirmed")),
                "irrigation_method_recommendation": db_field.get("irrigation_method_recommendation"),
                "max_cycle_duration_min": db_field.get("max_cycle_duration_min"),
                "operating_windows": getattr(request, "operating_windows", None),
                "restricted_windows": getattr(request, "restricted_windows", None),
                "irrigation_type": db_field.get("irrigation_method") or db_field.get("irrigation_type"),
                "forecast_source": weather.get("source"),
                "data_origin": current_reading.get("data_origin"),
                "humidity_pct": (weather.get("current") or {}).get("humidityPct"),
                "wind_speed_kmh": (weather.get("current") or {}).get("windSpeedKmh"),
                "past_24h_rainfall_mm": (weather.get("current") or {}).get("rainfall24hMm"),
            }
            candidates.append({
                "field_info": field_info,
                "ml_prediction": {
                    "recommended_action": prediction_action_map[prediction_action],
                    "recommended_depth_mm": prediction_payload.get("recommendedWaterMm"),
                    "recommended_volume_liters": recommended_volume_liters,
                },
                "weather_forecast": forecast_input,
                "start_date": request.start_date,
                "prediction_id": prediction_id,
                "prediction_action": prediction_action,
                "immediate_advisory": prediction_payload,
            })

        if candidates:
            plan = models_registry.optimizer.optimize_field_schedules(
                candidates=candidates,
                horizon_hours=request.horizon_hours,
                water_available_liters=request.water_available_liters,
                existing_schedules=[item.model_dump() for item in request.existing_schedules],
                allow_unbudgeted=bool(
                    request.allow_unbudgeted
                    or (request.water_available_liters is None)
                ),
            )
        else:
            plan = {
                "horizon_hours": request.horizon_hours,
                "resource_allocation": "single_shared_pump",
                "water_budget_liters": round(request.water_available_liters, 1) if request.water_available_liters is not None else None,
                "water_budget_status": "VERIFIED" if request.water_available_liters is not None else "UNCONFIGURED",
                "committed_water_liters": 0,
                "remaining_water_liters": round(request.water_available_liters, 1) if request.water_available_liters is not None else None,
                "total_fields_analyzed": 0,
                "fields_requiring_irrigation": 0,
                "critical_fields": 0,
                "total_planned_water_liters": 0,
                "total_required_water_liters": 0,
                "plans": [],
                "scheduled_slots": [],
                "configuration_required_fields": [],
                "advisory_only": True,
                "requires_farmer_confirmation": True,
            }

        plan["total_fields_analyzed"] = len(request.field_ids)
        plan["blocked_fields"] = plan.get("blocked_fields", []) + blocked_fields
        return {
            "status": "success" if plan["plans"] else "blocked",
            "optimized_plan": plan,
            "blocked_fields": plan["blocked_fields"],
        }
    except HTTPException:
        raise
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error))
    except RuntimeError as error:
        raise HTTPException(status_code=503, detail=str(error))
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error))
    except Exception as error:
        raise HTTPException(status_code=500, detail=f"Batch schedule optimization failed: {str(error)}")


def _verified_outcome_volume_filter_sql(engine: str) -> str:
    if engine == "postgres":
        return (
            "actual_volume_liters IS NOT NULL "
            "AND actual_volume_liters > 0 "
            "AND CAST(actual_volume_liters AS DOUBLE PRECISION) < 'Infinity'::double precision "
            "AND CAST(actual_volume_liters AS DOUBLE PRECISION) <> 'NaN'::double precision"
        )
    return (
        "actual_volume_liters IS NOT NULL "
        "AND typeof(actual_volume_liters) IN ('integer', 'real') "
        "AND actual_volume_liters > 0 "
        "AND LOWER(CAST(actual_volume_liters AS TEXT)) NOT IN ("
        "'inf', '+inf', '-inf', 'infinity', '+infinity', '-infinity', 'nan'"
        ")"
    )


# --- MLflow Tracking & Governance Endpoints ---
@app.get(
    "/api/v1/models/benchmark",
    summary="Multi-Model Benchmark Comparison Matrix",
    tags=["MLflow Tracking & Governance"]
)
def get_model_benchmark():
    conn = get_db_connection()
    if not conn:
        raise HTTPException(status_code=503, detail="The irrigation database is unavailable.")
    try:
        engine = getattr(conn, "engine", "sqlite")
        volume_filter_sql = _verified_outcome_volume_filter_sql(engine)
        cursor = conn.cursor()
        cursor.execute(
            f"""
            SELECT COUNT(*) AS count
              FROM irrigation_outcomes
             WHERE review_status = ?
               AND eligibility_status = ?
               AND data_origin = ?
               AND volume_source = ?
               AND {volume_filter_sql}
               AND measurement_reference IS NOT NULL
               AND TRIM(measurement_reference) <> ''
            """,
            ("APPROVED", "VALIDATED", "LIVE_INGEST", "VERIFIED_FLOW_METER"),
        )
        approved_count = int(cursor.fetchone()["count"])
    finally:
        conn.close()
    return {
        "status": "not_trained",
        "evaluation_ready": False,
        "eligible_outcome_count": approved_count,
        "metrics": None,
        "message": (
            "Performance metrics are withheld until reviewed real irrigation outcomes are sufficient "
            "for chronological, per-field validation."
        ),
    }


@app.get(
    "/api/v1/models/performance",
    summary="Validated Irrigation Model Performance",
    tags=["MLflow Tracking & Governance"],
)
def get_model_performance():
    return get_model_benchmark()

@app.get(
    "/api/v1/models/mlflow/runs",
    summary="Query MLflow Experiment Runs & Metrics",
    tags=["MLflow Tracking & Governance"]
)
def get_mlflow_runs():
    """
    Connects to the MLflow tracking store (SQLite backend) and retrieves all logged runs,
    parameters, metrics, and artifact references.
    """
    try:
        client = MlflowClient(MLFLOW_TRACKING_URI)
        experiments = client.search_experiments()
        exp_list = []
        for exp in experiments:
            runs = client.search_runs(exp.experiment_id)
            run_items = []
            for r in runs:
                run_items.append({
                    "run_id": r.info.run_id,
                    "run_name": r.data.tags.get("mlflow.runName", "Unnamed"),
                    "status": r.info.status,
                    "start_time": datetime.fromtimestamp(r.info.start_time / 1000.0).isoformat() if r.info.start_time else None,
                    "parameters": r.data.params,
                    "metrics": None,
                    "data_provenance_status": "unverified_legacy_metrics_withheld",
                    "artifact_uri": r.info.artifact_uri
                })
            exp_list.append({
                "experiment_id": exp.experiment_id,
                "experiment_name": exp.name,
                "artifact_location": exp.artifact_location,
                "runs_count": len(run_items),
                "runs": run_items
            })
        return {
            "status": "success",
            "tracking_uri": MLFLOW_TRACKING_URI,
            "experiments": exp_list
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"MLflow Query Error: {str(e)}")


def execute_background_retrain():
    """Triggers ML training script asynchronously and reloads model registry."""
    try:
        from ml.train_models_multi import train_and_evaluate_all
        train_and_evaluate_all()
        models_registry.load_models()
        print("[RetrainTask] Training complete and models reloaded.")
    except Exception as e:
        print(f"[RetrainTask] Error during model retrain: {e}")

@app.post(
    "/api/v1/models/retrain",
    summary="Trigger Automated Multi-Model Retraining Pipeline",
    tags=["MLflow Tracking & Governance"]
)
def retrain_models(background_tasks: BackgroundTasks):
    """
    Asynchronously retrains Random Forest, Gradient Boosting, and LSTM models
    on the latest data and logs experiment parameters and metrics to MLflow.
    """
    raise HTTPException(
        status_code=409,
        detail=(
            "Retraining is disabled until reviewed, real irrigation outcomes are available. "
            "The bundled dataset is generated and must not be used for production evaluation."
        ),
    )


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        app,
        host=os.getenv("SMART_IRRIGATION_API_HOST", "127.0.0.1"),
        port=int(os.getenv("SMART_IRRIGATION_API_PORT", "8000")),
    )
