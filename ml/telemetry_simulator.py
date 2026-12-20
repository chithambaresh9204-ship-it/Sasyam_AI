"""
Sasyam AI - Software-Based Agricultural Telemetry & Weather Simulation Engine
===========================================================================
Generates continuous, physics-consistent simulated sensor and meteorological
telemetry for every registered agricultural field without requiring physical IoT
hardware or external sensor transmissions.
"""

import hashlib
import json
import logging
import math
import os
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

from ml.database import DatabaseConnection, get_db_connection
from ml.feature_engineering import (
    CROP_KC_TABLE,
    ROOT_DEPTH_METERS,
    SOIL_PROFILES,
    compute_vapor_pressure_deficit,
)
from ml.irrigation_advisory import parse_timestamp

logger = logging.getLogger(__name__)

SIMULATION_ADVISORY_LOCK_ID = 72792601
IST_OFFSET = timedelta(hours=5, minutes=30)
IST_TZ = timezone(IST_OFFSET)

VALID_SOIL_MOISTURE_RANGE = (0.0, 100.0)
VALID_SOIL_TEMP_RANGE = (-10.0, 65.0)
VALID_BATTERY_RANGE = (0.0, 100.0)
VALID_HUMIDITY_RANGE = (0.0, 100.0)
VALID_WIND_RANGE = (0.0, 150.0)
VALID_RAIN_RANGE = (0.0, 500.0)


def get_simulation_interval_seconds() -> int:
    try:
        val = int(os.getenv("SIMULATION_INTERVAL_SECONDS", "60"))
        return max(5, min(3600, val))
    except ValueError:
        return 60


def get_simulated_stale_minutes() -> float:
    env_val = os.getenv("SIMULATION_STALE_MINUTES") or os.getenv("SENSOR_STALE_MINUTES")
    if env_val:
        try:
            return max(1.0, float(env_val))
        except ValueError:
            pass
    interval_minutes = get_simulation_interval_seconds() / 60.0
    return max(15.0, interval_minutes * 3.0)


def _seed_fraction(seed_key: str) -> float:
    digest = hashlib.sha256(seed_key.encode("utf-8")).hexdigest()
    return int(digest[:8], 16) / 0xFFFFFFFF


def _clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def _bool_val(connection: DatabaseConnection, flag: bool) -> Any:
    return bool(flag) if connection.engine == "postgres" else (1 if flag else 0)


def _bucket_timestamp(now: datetime, interval_seconds: int) -> datetime:
    utc_now = now.astimezone(timezone.utc).replace(microsecond=0)
    epoch = int(utc_now.timestamp())
    bucket_epoch = epoch - (epoch % max(1, interval_seconds))
    return datetime.fromtimestamp(bucket_epoch, tz=timezone.utc)


def _resolve_soil_bounds(field: Dict[str, Any]) -> Tuple[float, float, float]:
    soil_type = str(field.get("soil_type") or "Black Soil")
    profile = SOIL_PROFILES.get(soil_type, SOIL_PROFILES["Black Soil"])
    try:
        fc = float(field.get("field_capacity_pct") or profile["fc"])
    except (TypeError, ValueError):
        fc = float(profile["fc"])
    try:
        pwp = float(field.get("wilting_point_pct") or profile["pwp"])
    except (TypeError, ValueError):
        pwp = float(profile["pwp"])
    if fc <= pwp:
        fc, pwp = float(profile["fc"]), float(profile["pwp"])
    ksat = float(profile["ksat_mm_hr"])
    return fc, pwp, ksat


def build_simulated_weather_for_field(
    field: Dict[str, Any],
    now: datetime,
    previous_weather: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Produces realistic, coordinate-aware diurnal weather conditions and a 7-day
    forecast marked strictly as SIMULATED whenever external provider data is
    unavailable or stale.
    """
    field_id = str(field["id"])
    lat = float(field.get("latitude") or 16.85)
    lon = float(field.get("longitude") or 74.58)
    local_now = now.astimezone(IST_TZ)
    hour_frac = local_now.hour + local_now.minute / 60.0
    day_of_year = local_now.timetuple().tm_yday

    # Regional baseline temperature adjusted gently by latitude and season
    seasonal_shift = 4.0 * math.sin((day_of_year - 80) * 2.0 * math.pi / 365.0)
    base_mean_temp = 27.5 - max(-4.0, min(4.0, (lat - 18.0) * 0.25)) + seasonal_shift
    diurnal_wave = 5.5 * math.sin(((hour_frac - 8.5) / 24.0) * 2.0 * math.pi)
    micro_jitter = (_seed_fraction(f"{field_id}:{local_now.strftime('%Y-%m-%d-%H')}") - 0.5) * 0.8
    ambient_temp_c = round(_clamp(base_mean_temp + diurnal_wave + micro_jitter, 12.0, 44.0), 1)

    # Humidity varies inversely with diurnal heating
    base_rh = 64.0 - 2.2 * diurnal_wave + (_seed_fraction(f"rh:{field_id}:{day_of_year}") - 0.5) * 10.0
    ambient_humidity_pct = round(_clamp(base_rh, 25.0, 96.0), 1)

    wind_base = 7.5 + 3.0 * math.sin(((hour_frac - 10.0) / 24.0) * 2.0 * math.pi)
    wind_variation = (_seed_fraction(f"wind:{field_id}:{local_now.strftime('%Y-%m-%d-%H')}") - 0.5) * 2.4
    wind_speed_kmh = round(_clamp(wind_base + wind_variation, 1.5, 28.0), 1)

    # Continuity on rainfall intensity (occasional light shower based on deterministic field+day seed)
    day_rain_seed = _seed_fraction(f"rain:{field_id}:{lat:.2f}:{lon:.2f}:{local_now.strftime('%Y-%m-%d')}")
    rain_today_total = round((day_rain_seed - 0.72) * 32.0, 1) if day_rain_seed > 0.72 else 0.0
    # Spread rain primarily into afternoon/evening hours
    if rain_today_total > 0 and 15.0 <= hour_frac <= 21.0:
        rainfall_mm_hr = round(rain_today_total / 6.0, 2)
    else:
        rainfall_mm_hr = 0.0

    forecast: List[Dict[str, Any]] = []
    for day_offset in range(7):
        day_dt = local_now + timedelta(days=day_offset)
        day_key = day_dt.strftime("%Y-%m-%d")
        f_seed = _seed_fraction(f"forecast:{field_id}:{lat:.2f}:{day_key}")
        day_mean = base_mean_temp + (f_seed - 0.5) * 2.6
        min_temp = round(_clamp(day_mean - 5.5, 10.0, 34.0), 1)
        max_temp = round(_clamp(day_mean + 5.8, min_temp + 3.0, 45.0), 1)
        rain_seed = _seed_fraction(f"rain:{field_id}:{lat:.2f}:{lon:.2f}:{day_key}")
        rain_mm = round((rain_seed - 0.72) * 32.0, 1) if rain_seed > 0.72 else 0.0
        rain_prob = int(round(_clamp((rain_seed - 0.40) * 145.0, 5.0, 90.0))) if rain_mm > 0 else int(round(rain_seed * 35.0))
        vpd = compute_vapor_pressure_deficit(day_mean, ambient_humidity_pct)
        et0 = round(_clamp(3.2 + 0.14 * max(0.0, max_temp - 22.0) + 0.55 * vpd - (0.8 if rain_mm >= 5.0 else 0.0), 2.0, 8.5), 2)
        condition = "Rain Showers" if rain_mm >= 4.0 else ("Partly Cloudy" if rain_prob >= 30 else "Clear Sky")
        forecast.append({
            "date": day_key,
            "tempC": round(day_mean, 1),
            "minTempC": min_temp,
            "maxTempC": max_temp,
            "rainMm": rain_mm,
            "rainProbabilityPct": rain_prob,
            "et0MmDay": et0,
            "conditions": condition,
        })

    return {
        "fieldId": field_id,
        "fetchedAt": now.astimezone(timezone.utc).isoformat(),
        "source": "simulated_weather",
        "dataOrigin": "SIMULATED",
        "isStale": False,
        "current": {
            "tempC": ambient_temp_c,
            "humidityPct": ambient_humidity_pct,
            "windSpeedKmh": wind_speed_kmh,
            "rainfall24hMm": rain_today_total,
            "rainfallRateMmHr": rainfall_mm_hr,
            "conditions": forecast[0]["conditions"],
        },
        "forecast": forecast,
    }


def _resolve_field_weather(
    connection: DatabaseConnection,
    field: Dict[str, Any],
    now: datetime,
) -> Dict[str, Any]:
    cursor = connection.cursor()
    cursor.execute("SELECT * FROM weather_cache WHERE field_id = ?", (field["id"],))
    cached_row = cursor.fetchone()
    now_utc = now.astimezone(timezone.utc)

    if cached_row:
        record = dict(cached_row)
        origin = str(record.get("data_origin") or "").upper()
        source = str(record.get("source") or "").lower()
        fetched_at = parse_timestamp(record.get("fetched_at"))
        expires_at = parse_timestamp(record.get("expires_at"))
        is_stale = bool(record.get("is_stale"))
        if (
            origin == "PROVIDER_API"
            and source in {"openweathermap", "tomorrow_io", "open_meteo"}
            and not is_stale
            and fetched_at
            and expires_at
            and expires_at >= now_utc
            and (now_utc - fetched_at).total_seconds() <= 6 * 3600
        ):
            try:
                current = json.loads(record.get("current_json") or "{}")
                forecast = json.loads(record.get("forecast_json") or "[]")
                if isinstance(forecast, list) and len(forecast) >= 2:
                    return {
                        "fieldId": field["id"],
                        "fetchedAt": record.get("fetched_at"),
                        "source": source,
                        "dataOrigin": "PROVIDER_API",
                        "current": current,
                        "forecast": forecast,
                    }
            except (TypeError, json.JSONDecodeError):
                pass

    # External provider unavailable/expired -> generate and persist SIMULATED weather for this field
    sim_weather = build_simulated_weather_for_field(field, now_utc)
    expires_iso = (now_utc + timedelta(minutes=30)).isoformat()
    cursor.execute(
        """INSERT INTO weather_cache
           (field_id, fetched_at, current_json, forecast_json, source, is_stale, data_origin, expires_at)
           VALUES (?, ?, ?, ?, ?, 0, 'SIMULATED', ?)
           ON CONFLICT(field_id) DO UPDATE SET
             fetched_at = excluded.fetched_at,
             current_json = excluded.current_json,
             forecast_json = excluded.forecast_json,
             source = excluded.source,
             is_stale = 0,
             data_origin = 'SIMULATED',
             expires_at = excluded.expires_at""",
        (
            field["id"],
            sim_weather["fetchedAt"],
            json.dumps(sim_weather["current"]),
            json.dumps(sim_weather["forecast"]),
            sim_weather["source"],
            expires_iso,
        ),
    )
    return sim_weather


def validate_simulated_payload(
    connection: DatabaseConnection,
    payload: Dict[str, Any],
) -> Tuple[bool, str, str]:
    """
    Simulation-aware validation workflow.
    Validates schema, field/sensor pairing, timezone-aware timestamp, ranges, and duplicate prevention.
    Returns (is_valid, validation_status, reason_detail).
    """
    required = (
        "sensor_id",
        "field_id",
        "timestamp",
        "soil_moisture_pct",
        "soil_temp_c",
        "battery_pct",
        "ambient_temp_c",
        "ambient_humidity_pct",
        "wind_speed_kmh",
        "rainfall_mm",
    )
    for key in required:
        if payload.get(key) is None:
            return False, "SIMULATED_INVALID", f"Missing required simulated metric '{key}'."

    parsed_ts = parse_timestamp(payload["timestamp"])
    if not parsed_ts:
        return False, "SIMULATED_INVALID", "Simulated reading has an unparseable timestamp."

    sensor_id = str(payload["sensor_id"]).strip().upper()
    field_id = str(payload["field_id"]).strip()

    cursor = connection.cursor()
    cursor.execute("SELECT id, field_id FROM sensors WHERE id = ?", (sensor_id,))
    sensor = cursor.fetchone()
    if not sensor or str(dict(sensor).get("field_id") or "") != field_id:
        return (
            False,
            "SIMULATED_INVALID",
            f"Simulated sensor '{sensor_id}' is not paired with field '{field_id}'.",
        )

    moisture = float(payload["soil_moisture_pct"])
    soil_temp = float(payload["soil_temp_c"])
    battery = float(payload["battery_pct"])
    humidity = float(payload["ambient_humidity_pct"])
    wind = float(payload["wind_speed_kmh"])
    rainfall = float(payload["rainfall_mm"])

    checks = (
        (moisture, VALID_SOIL_MOISTURE_RANGE, "soil_moisture_pct"),
        (soil_temp, VALID_SOIL_TEMP_RANGE, "soil_temp_c"),
        (battery, VALID_BATTERY_RANGE, "battery_pct"),
        (humidity, VALID_HUMIDITY_RANGE, "ambient_humidity_pct"),
        (wind, VALID_WIND_RANGE, "wind_speed_kmh"),
        (rainfall, VALID_RAIN_RANGE, "rainfall_mm"),
    )
    for val, (low, high), label in checks:
        if not math.isfinite(val) or val < low or val > high:
            return False, "SIMULATED_INVALID", f"Simulated {label}={val} is out of bounds [{low}, {high}]."

    iso_ts = parsed_ts.astimezone(timezone.utc).isoformat()
    window_start = (parsed_ts - timedelta(seconds=1)).astimezone(timezone.utc).isoformat()
    window_end = (parsed_ts + timedelta(seconds=1)).astimezone(timezone.utc).isoformat()
    cursor.execute(
        "SELECT id FROM telemetry_history WHERE sensor_id = ? AND timestamp >= ? AND timestamp <= ? LIMIT 1",
        (sensor_id, window_start, window_end),
    )
    if cursor.fetchone():
        return False, "SIMULATED_INVALID", f"Duplicate simulated timestamp '{iso_ts}' skipped for '{sensor_id}'."

    return True, "SIMULATED_VALID", "Simulated telemetry validated within software agricultural simulation model."


def _compute_next_field_reading(
    connection: DatabaseConnection,
    field: Dict[str, Any],
    weather: Dict[str, Any],
    tick_time: datetime,
    interval_seconds: int,
    force: bool = False,
) -> Optional[Dict[str, Any]]:
    field_id = str(field["id"])
    sensor_id = str(field.get("sensor_id") or "").strip().upper()
    if not sensor_id:
        return None

    cursor = connection.cursor()
    # Check previous reading continuity from current_reading or latest telemetry_history
    cursor.execute(
        "SELECT timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, data_origin, data_source "
        "FROM current_reading WHERE sensor_id = ? AND field_id = ?",
        (sensor_id, field_id),
    )
    prev_row = cursor.fetchone()
    if not prev_row:
        cursor.execute(
            "SELECT timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state, data_origin, data_source "
            "FROM telemetry_history WHERE sensor_id = ? AND field_id = ? ORDER BY timestamp DESC LIMIT 1",
            (sensor_id, field_id),
        )
        prev_row = cursor.fetchone()

    prev = dict(prev_row) if prev_row else None
    prev_ts = parse_timestamp(prev.get("timestamp")) if prev else None

    # Prevent duplicate ticks if another worker/restart already recorded within 80% of interval
    if not force and prev_ts and (tick_time - prev_ts).total_seconds() < max(3.0, interval_seconds * 0.8):
        return None

    fc, pwp, ksat_mm_hr = _resolve_soil_bounds(field)
    awc = fc - pwp
    crop_type = str(field.get("crop_type") or "Sugarcane")
    crop_stage = str(field.get("crop_stage") or "Mid-season")
    crop_kc = float(CROP_KC_TABLE.get(crop_type, {}).get(crop_stage, 1.0))
    root_depth_m = float(ROOT_DEPTH_METERS.get(crop_type, 0.8))

    if prev and prev.get("soil_moisture_pct") is not None:
        prev_moisture = float(prev["soil_moisture_pct"])
        prev_soil_temp = float(prev.get("soil_temp_c") or 25.0)
        prev_battery = float(prev.get("battery_pct") if prev.get("battery_pct") is not None else 92.0)
        prev_pump = str(prev.get("pump_state") or "OFF").upper()
    else:
        # Initial calibrated moisture slightly below trigger/mid-AWC so advisor is informative
        seed_offset = _seed_fraction(f"init:{field_id}:{sensor_id}")
        prev_moisture = round(pwp + (0.35 + 0.30 * seed_offset) * awc, 2)
        prev_soil_temp = round(float((weather.get("current") or {}).get("tempC") or 26.0) - 1.5, 2)
        prev_battery = round(84.0 + 12.0 * seed_offset, 1)
        prev_pump = "OFF"

    elapsed_hours = (
        min(6.0, max(interval_seconds / 3600.0, (tick_time - prev_ts).total_seconds() / 3600.0))
        if prev_ts
        else (interval_seconds / 3600.0)
    )

    current_weather = weather.get("current") or {}
    forecast_days = weather.get("forecast") or [{}]
    ambient_temp_c = float(current_weather.get("tempC") or forecast_days[0].get("tempC") or 27.0)
    ambient_humidity_pct = float(current_weather.get("humidityPct") or 58.0)
    wind_speed_kmh = float(current_weather.get("windSpeedKmh") or 8.0)
    et0_mm_day = float(forecast_days[0].get("et0MmDay") or 4.5)
    rain_rate_mm_hr = float(current_weather.get("rainfallRateMmHr") or 0.0)
    if rain_rate_mm_hr == 0.0 and forecast_days[0].get("rainMm"):
        # If external provider gives daily rainMm >= 2, treat light hourly fraction during wet hours
        daily_rain = float(forecast_days[0].get("rainMm") or 0.0)
        if daily_rain >= 2.0:
            rain_rate_mm_hr = round(daily_rain / 24.0, 2)
    rainfall_step_mm = round(rain_rate_mm_hr * elapsed_hours, 2)

    # Check active or recently completed irrigation schedules in elapsed window
    irrigation_mm = 0.0
    active_schedule_present = False
    cursor.execute(
        "SELECT status, scheduled_time, duration_minutes, water_depth_mm, updated_at "
        "FROM irrigation_schedules WHERE field_id = ? AND status IN ('ACTIVE', 'COMPLETED')",
        (field_id,),
    )
    for sched_row in cursor.fetchall():
        sched = dict(sched_row)
        status = str(sched.get("status") or "").upper()
        if status == "ACTIVE":
            active_schedule_present = True
            dur_min = max(15.0, float(sched.get("duration_minutes") or 60.0))
            depth = float(sched.get("water_depth_mm") or (4.5 * dur_min / 60.0))
            irrigation_mm += depth * (elapsed_hours * 60.0 / dur_min)
        elif status == "COMPLETED" and prev_ts:
            completed_ts = parse_timestamp(sched.get("updated_at") or sched.get("scheduled_time"))
            if completed_ts and prev_ts < completed_ts <= tick_time:
                irrigation_mm += min(float(sched.get("water_depth_mm") or 5.0), ksat_mm_hr * 2.0)

    # Hourly solar transpiration weighting (peak midday, low overnight)
    local_hour = tick_time.astimezone(IST_TZ).hour + tick_time.astimezone(IST_TZ).minute / 60.0
    solar_factor = max(0.15, math.sin(max(0.0, min(math.pi, (local_hour - 6.0) * math.pi / 12.0))) * 1.65)
    wind_factor = 1.0 + max(-0.08, min(0.35, (wind_speed_kmh - 8.0) * 0.02))
    temp_factor = 1.0 + max(-0.15, min(0.35, (ambient_temp_c - 26.0) * 0.025))
    rswc = _clamp((prev_moisture - pwp) / awc, 0.05, 1.2)
    stress_ks = 1.0 if rswc >= 0.5 else max(0.25, rswc / 0.5)

    et_c_mm = (et0_mm_day / 24.0) * crop_kc * solar_factor * wind_factor * temp_factor * stress_ks * elapsed_hours
    effective_rain_mm = min(rainfall_step_mm * 0.8, ksat_mm_hr * elapsed_hours)
    net_soil_water_mm = effective_rain_mm + irrigation_mm - et_c_mm

    # 1% VWC across root_depth_m equals 10 * root_depth_m mm of water
    delta_vwc = net_soil_water_mm / max(1.0, 10.0 * root_depth_m)
    new_moisture = round(_clamp(prev_moisture + delta_vwc, max(4.0, pwp * 0.65), min(58.0, fc * 1.15)), 2)

    # Thermal inertia for soil temperature
    evap_cooling = 1.8 if new_moisture >= pwp + 0.5 * awc else 0.4
    target_soil_temp = ambient_temp_c - evap_cooling + 0.6 * math.sin((local_hour - 10.0) * math.pi / 12.0)
    alpha = min(0.35, elapsed_hours * 0.45)
    new_soil_temp = round(_clamp(prev_soil_temp + alpha * (target_soil_temp - prev_soil_temp), 12.0, 42.0), 2)

    # Gradual battery continuity (solar trickle during bright hours, small quiescent drain)
    solar_charge = 0.04 if (9.0 <= local_hour <= 16.0 and rainfall_step_mm == 0.0) else -0.025
    new_battery = round(_clamp(prev_battery + solar_charge * max(0.25, elapsed_hours * 4.0), 22.0, 100.0), 1)

    pump_state = "ON" if (active_schedule_present or prev_pump == "ON") else "OFF"

    return {
        "sensor_id": sensor_id,
        "field_id": field_id,
        "timestamp": tick_time.astimezone(timezone.utc).isoformat(),
        "soil_moisture_pct": new_moisture,
        "soil_temp_c": new_soil_temp,
        "battery_pct": new_battery,
        "pump_state": pump_state,
        "ambient_temp_c": round(ambient_temp_c, 1),
        "ambient_humidity_pct": round(ambient_humidity_pct, 1),
        "wind_speed_kmh": round(wind_speed_kmh, 1),
        "rainfall_mm": rainfall_step_mm,
    }


def run_simulation_cycle(
    target_field_id: Optional[str] = None,
    now: Optional[datetime] = None,
    force: bool = False,
) -> Dict[str, Any]:
    """
    Executes one continuous simulation tick across all registered fields
    (or a single target field) and commits validated SIMULATED readings to PostgreSQL.
    Protected by PostgreSQL advisory lock & timestamp bucket deduplication.
    """
    interval_seconds = get_simulation_interval_seconds()
    tick_base = now or datetime.now(timezone.utc)
    tick_time = tick_base.astimezone(timezone.utc).replace(microsecond=0) if force else _bucket_timestamp(tick_base, interval_seconds)

    connection = get_db_connection()
    if not connection:
        return {"success": False, "generated": 0, "skipped": 0, "errors": ["Database unavailable"]}

    lock_acquired = True
    generated = 0
    skipped = 0
    errors: List[str] = []
    results: List[Dict[str, Any]] = []

    try:
        cursor = connection.cursor()
        if connection.engine == "postgres" and target_field_id is None:
            cursor.execute("SELECT pg_try_advisory_lock(?) AS locked", (SIMULATION_ADVISORY_LOCK_ID,))
            lock_row = cursor.fetchone()
            lock_acquired = bool(dict(lock_row).get("locked")) if lock_row else False
            if not lock_acquired:
                return {"success": True, "generated": 0, "skipped": 0, "reason": "lock_held_by_peer_worker"}

        if target_field_id:
            cursor.execute("SELECT * FROM fields WHERE id = ?", (target_field_id,))
        else:
            cursor.execute("SELECT * FROM fields ORDER BY created_at ASC")
        fields = [dict(r) for r in cursor.fetchall()]

        for field in fields:
            field_id = str(field["id"])
            sensor_id = str(field.get("sensor_id") or "").strip().upper()
            if not sensor_id:
                skipped += 1
                continue

            # Ensure sensor record exists cleanly in sensors table for registered field
            cursor.execute("SELECT * FROM sensors WHERE id = ?", (sensor_id,))
            sensor_row = cursor.fetchone()
            if not sensor_row:
                cursor.execute(
                    "INSERT INTO sensors (id, field_id, model, battery_pct, last_seen, status, data_source, created_at) "
                    "VALUES (?, ?, 'Sasyam-SimNode-v1', 92.0, NULL, 'SIMULATED_ACTIVE', 'SIMULATED', datetime('now'))",
                    (sensor_id, field_id),
                )
            else:
                sensor_dict = dict(sensor_row)
                if sensor_dict.get("simulation_enabled") is False or str(sensor_dict.get("data_source") or "").upper() == "HARDWARE":
                    skipped += 1
                    continue

            weather = _resolve_field_weather(connection, field, tick_time)
            candidate = _compute_next_field_reading(
                connection,
                field,
                weather,
                tick_time,
                interval_seconds,
                force=force,
            )
            if candidate is None:
                skipped += 1
                continue

            is_valid, validation_status, reason_detail = validate_simulated_payload(connection, candidate)
            if not is_valid:
                # Duplicate or validation rejection gets logged without overwriting valid data
                if "Duplicate" in reason_detail:
                    skipped += 1
                else:
                    errors.append(f"{field_id}/{sensor_id}: {reason_detail}")
                    cursor.execute(
                        "INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload, created_at) "
                        "VALUES (?, 'simulator', ?, ?, 'REJECTED', ?, ?, ?, datetime('now'))",
                        (
                            candidate["timestamp"],
                            sensor_id,
                            field_id,
                            validation_status,
                            reason_detail,
                            json.dumps(candidate),
                        ),
                    )
                continue

            # Persist 1: current_reading snapshot
            cursor.execute(
                """INSERT INTO current_reading
                   (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state,
                    age_minutes, is_stale, status, data_origin, data_source, validation_status, simulation_status,
                    ambient_temp_c, ambient_humidity_pct, wind_speed_kmh, rainfall_mm, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, 0.0, ?, 'FRESH', 'SIMULATED', 'SIMULATED', 'SIMULATED_VALID', 'ACTIVE',
                           ?, ?, ?, ?, datetime('now'))
                   ON CONFLICT(sensor_id) DO UPDATE SET
                     field_id = excluded.field_id,
                     timestamp = excluded.timestamp,
                     soil_moisture_pct = excluded.soil_moisture_pct,
                     soil_temp_c = excluded.soil_temp_c,
                     battery_pct = excluded.battery_pct,
                     pump_state = excluded.pump_state,
                     age_minutes = 0.0,
                     is_stale = excluded.is_stale,
                     status = 'FRESH',
                     data_origin = 'SIMULATED',
                     data_source = 'SIMULATED',
                     validation_status = 'SIMULATED_VALID',
                     simulation_status = 'ACTIVE',
                     ambient_temp_c = excluded.ambient_temp_c,
                     ambient_humidity_pct = excluded.ambient_humidity_pct,
                     wind_speed_kmh = excluded.wind_speed_kmh,
                     rainfall_mm = excluded.rainfall_mm,
                     updated_at = datetime('now')""",
                (
                    sensor_id,
                    field_id,
                    candidate["timestamp"],
                    candidate["soil_moisture_pct"],
                    candidate["soil_temp_c"],
                    candidate["battery_pct"],
                    candidate["pump_state"],
                    _bool_val(connection, False),
                    candidate["ambient_temp_c"],
                    candidate["ambient_humidity_pct"],
                    candidate["wind_speed_kmh"],
                    candidate["rainfall_mm"],
                ),
            )

            # Persist 2: telemetry_history time series
            cursor.execute(
                """INSERT INTO telemetry_history
                   (sensor_id, field_id, timestamp, soil_moisture_pct, soil_temp_c, battery_pct, pump_state,
                    is_interpolated, flagged_anomaly, anomaly_reason, data_origin, data_source, validation_status,
                    ambient_temp_c, ambient_humidity_pct, wind_speed_kmh, rainfall_mm, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'SIMULATED', 'SIMULATED', 'SIMULATED_VALID',
                           ?, ?, ?, ?, datetime('now'))""",
                (
                    sensor_id,
                    field_id,
                    candidate["timestamp"],
                    candidate["soil_moisture_pct"],
                    candidate["soil_temp_c"],
                    candidate["battery_pct"],
                    candidate["pump_state"],
                    _bool_val(connection, False),
                    _bool_val(connection, False),
                    candidate["ambient_temp_c"],
                    candidate["ambient_humidity_pct"],
                    candidate["wind_speed_kmh"],
                    candidate["rainfall_mm"],
                ),
            )

            # Persist 3: ingestion_log audit entry
            cursor.execute(
                """INSERT INTO ingestion_log
                   (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload, created_at)
                   VALUES (?, 'simulator', ?, ?, 'ACCEPTED', 'SIMULATED_VALID', ?, ?, datetime('now'))""",
                (
                    candidate["timestamp"],
                    sensor_id,
                    field_id,
                    reason_detail,
                    json.dumps(candidate),
                ),
            )

            # Persist 4: update sensor node metadata honestly as SIMULATED_ACTIVE
            cursor.execute(
                """UPDATE sensors
                   SET last_seen = ?, battery_pct = ?, status = 'SIMULATED_ACTIVE', data_source = 'SIMULATED'
                   WHERE id = ?""",
                (candidate["timestamp"], candidate["battery_pct"], sensor_id),
            )

            generated += 1
            results.append(candidate)

        connection.commit()
        return {
            "success": True,
            "timestamp": tick_time.isoformat(),
            "interval_seconds": interval_seconds,
            "generated": generated,
            "skipped": skipped,
            "errors": errors,
            "readings": results,
        }
    except Exception as exc:
        logger.exception("[TelemetrySimulator] Error during simulation cycle: %s", exc)
        return {
            "success": False,
            "generated": generated,
            "skipped": skipped,
            "errors": [str(exc)],
        }
    finally:
        if connection.engine == "postgres" and lock_acquired and target_field_id is None:
            try:
                connection.cursor().execute("SELECT pg_advisory_unlock(?)", (SIMULATION_ADVISORY_LOCK_ID,))
                connection.commit()
            except Exception:
                pass
        connection.close()
