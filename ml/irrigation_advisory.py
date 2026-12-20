from datetime import datetime, timezone
from math import isfinite
from typing import Any, Dict, List, Optional, Tuple

from ml.feature_engineering import CROP_KC_TABLE, ROOT_DEPTH_METERS, SOIL_PROFILES
from ml.irrigation_calculations import calculate_pump_runtime_minutes, format_pump_runtime

LITERS_PER_ACRE_MM = 4046.86
ADVISORY_VERSION = "soil-water-rule-v1"


def parse_timestamp(value: Any) -> Optional[datetime]:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str) and value.strip():
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
    else:
        return None

    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def _finite_number(value: Any, label: str, minimum: Optional[float] = None) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{label} is unavailable or invalid")
    if not isfinite(number) or (minimum is not None and number < minimum):
        raise ValueError(f"{label} is unavailable or invalid")
    return number


def estimate_next_irrigation_hours(
    history: List[Dict[str, Any]],
    current_moisture: float,
    trigger_moisture: float,
    now: Optional[datetime] = None,
) -> Tuple[Optional[float], str]:
    if current_moisture <= trigger_moisture:
        return 0.0, "threshold_reached"

    now = now or datetime.now(timezone.utc)
    samples = []
    for row in history:
        if row.get("data_origin") not in {"LIVE_INGEST", "SIMULATED"}:
            continue
        if bool(row.get("flagged_anomaly")) or bool(row.get("is_interpolated")):
            continue
        if str(row.get("pump_state", "OFF")).upper() != "OFF":
            continue

        timestamp = parse_timestamp(row.get("timestamp"))
        if not timestamp or (now - timestamp).total_seconds() > 48 * 3600:
            continue
        try:
            moisture = float(row["soil_moisture_pct"])
        except (KeyError, TypeError, ValueError):
            continue
        if isfinite(moisture):
            samples.append((timestamp, moisture))

    if len(samples) < 4:
        return None, "insufficient_clean_sensor_history"

    samples.sort(key=lambda item: item[0])
    start = samples[0][0]
    elapsed_hours = [(timestamp - start).total_seconds() / 3600 for timestamp, _ in samples]
    span_hours = elapsed_hours[-1]
    if span_hours < 3:
        return None, "insufficient_clean_sensor_history"

    moisture_values = [value for _, value in samples]
    mean_time = sum(elapsed_hours) / len(elapsed_hours)
    mean_moisture = sum(moisture_values) / len(moisture_values)
    denominator = sum((hour - mean_time) ** 2 for hour in elapsed_hours)
    if denominator <= 0:
        return None, "insufficient_clean_sensor_history"

    slope = sum(
        (hour - mean_time) * (moisture - mean_moisture)
        for hour, moisture in zip(elapsed_hours, moisture_values)
    ) / denominator
    if slope >= -0.005:
        return None, "no_measurable_depletion"

    hours = (current_moisture - trigger_moisture) / -slope
    if not isfinite(hours):
        return None, "trend_unavailable"
    return round(max(0.0, hours), 1), "estimated_from_live_sensor_trend"


def build_rule_based_advisory(
    field: Dict[str, Any],
    reading: Dict[str, Any],
    weather: Optional[Dict[str, Any]],
    history: Optional[List[Dict[str, Any]]] = None,
    now: Optional[datetime] = None,
) -> Dict[str, Any]:
    field_capacity = _finite_number(field.get("field_capacity_pct"), "Field capacity", 0)
    wilting_point = _finite_number(field.get("wilting_point_pct"), "Wilting point", 0)
    area_acres = _finite_number(field.get("area_acres"), "Field area", 0.0001)
    moisture = _finite_number(reading.get("soil_moisture_pct"), "Soil moisture", 0)
    if moisture > 100:
        raise ValueError("Soil moisture must be between 0 and 100 percent")
    if field_capacity <= wilting_point:
        raise ValueError("Field capacity must be greater than the wilting point")

    crop_type = str(field.get("crop_type") or "")
    crop_stage = str(field.get("crop_stage") or "")
    soil_type = str(field.get("soil_type") or "")
    crop_kc = CROP_KC_TABLE.get(crop_type, {}).get(crop_stage)
    root_depth = ROOT_DEPTH_METERS.get(crop_type)
    soil_profile = SOIL_PROFILES.get(soil_type)
    awc = field_capacity - wilting_point
    awc_score = max(0.0, min(100.0, ((moisture - wilting_point) / awc) * 100.0))
    moisture_deficit = max(0.0, field_capacity - moisture)
    trigger_moisture = wilting_point + (0.5 * awc)

    forecast_rain_mm: Optional[float] = None
    forecast_rain_probability: Optional[float] = None
    ambient_temp: Optional[float] = None
    et0_mm_day: Optional[float] = None
    weather_source = None
    weather_origin = None
    weather_fetched_at = None
    if weather:
        current = weather.get("current") or {}
        forecast = weather.get("forecast") or []
        ambient_temp = current.get("tempC")
        rain_days = forecast[:2]
        if len(rain_days) >= 2:
            forecast_rain_mm = sum(_finite_number(day.get("rainMm"), "Forecast rainfall", 0) for day in rain_days)
            forecast_rain_probability = max(
                _finite_number(day.get("rainProbabilityPct"), "Forecast rain probability", 0)
                for day in rain_days
            )
        et0_values = [day.get("et0MmDay") for day in forecast[:2] if day.get("et0MmDay") is not None]
        if et0_values:
            et0_mm_day = sum(_finite_number(value, "Forecast ET0", 0) for value in et0_values) / len(et0_values)
        weather_source = weather.get("source")
        weather_origin = str(
            weather.get("dataOrigin")
            or ("SIMULATED" if str(weather_source or "").startswith("simulated") else "PROVIDER_API")
        ).upper()
        weather_fetched_at = weather.get("fetchedAt")

    action = "HOLD_OPTIMAL"
    recommended_depth_mm = 0.0
    split_recommended = False
    effective_rain_mm = 0.0
    if forecast_rain_mm is not None and forecast_rain_probability is not None:
        effective_rain_mm = (
            0.8 * forecast_rain_mm * forecast_rain_probability / 100.0
            if forecast_rain_mm >= 2.0
            else 0.0
        )

    if (
        forecast_rain_mm is not None
        and forecast_rain_probability is not None
        and forecast_rain_mm >= 5.0
        and forecast_rain_probability >= 60.0
        and moisture > wilting_point + (0.2 * awc)
    ):
        action = "SKIP_RAIN"
    elif moisture <= trigger_moisture:
        action = "REDUCE_DOSE" if effective_rain_mm >= 2.0 else "IRRIGATE_FULL"
        target_moisture = min(field_capacity, wilting_point + (0.8 * awc))
        root_zone_deficit_mm = max(0.0, target_moisture - moisture) * 10.0 * (root_depth or 0.0)
        net_depth = max(0.0, root_zone_deficit_mm - effective_rain_mm)
        max_single_dose = (soil_profile or {}).get("ksat_mm_hr")
        if max_single_dose is not None:
            max_single_dose *= 2.2
            split_recommended = net_depth > max_single_dose
            recommended_depth_mm = min(net_depth, max_single_dose)
        else:
            recommended_depth_mm = net_depth
        if recommended_depth_mm <= 0:
            action = "HOLD_OPTIMAL"

    recommended_depth_mm = round(recommended_depth_mm, 1)
    volume_liters = round(recommended_depth_mm * area_acres * LITERS_PER_ACRE_MM)
    flow_rate = None
    if str(field.get("flow_rate_origin") or "").upper() == "MEASURED":
        raw_flow_rate = field.get("flow_rate_liters_per_min")
        if raw_flow_rate is not None:
            flow_rate = _finite_number(raw_flow_rate, "Measured flow rate", 0.0001)
    runtime = calculate_pump_runtime_minutes(volume_liters, flow_rate)
    duration_minutes = round(runtime, 1) if runtime is not None else None
    duration_label = format_pump_runtime(runtime)

    next_irrigation_hours, next_irrigation_status = estimate_next_irrigation_hours(
        history or [], moisture, trigger_moisture, now
    )
    sensor_timestamp = reading.get("timestamp")
    sensor_age_minutes = reading.get("age_minutes")

    if action == "SKIP_RAIN":
        action_label = "Delay irrigation: verified rain is forecast"
    elif action == "IRRIGATE_FULL":
        action_label = "Irrigation is indicated by the soil-water threshold"
    elif action == "REDUCE_DOSE":
        action_label = "A reduced dose is indicated after forecast rain credit"
    else:
        action_label = "Soil-water threshold has not been reached"

    if forecast_rain_mm is None:
        weather_impact = "No weather forecast is available; rainfall was not used in this recommendation."
    elif weather_origin == "SIMULATED":
        weather_impact = (
            f"Simulated weather model ({weather_source}): {forecast_rain_mm:.1f} mm rain "
            f"({forecast_rain_probability:.0f}% maximum probability over 48 hours)."
        )
    else:
        weather_impact = (
            f"Verified {weather_source} forecast: {forecast_rain_mm:.1f} mm rain "
            f"({forecast_rain_probability:.0f}% maximum probability over 48 hours)."
        )

    return {
        "success": True,
        "field": {
            "id": field.get("id"),
            "name": field.get("name"),
            "cropType": crop_type,
            "cropStage": crop_stage,
            "soilType": soil_type,
            "areaAcres": area_acres,
            "sensorId": field.get("sensor_id"),
            "fieldCapacityPct": field_capacity,
            "wiltingPointPct": wilting_point,
            "flowRateLitersPerMin": flow_rate,
            "flowRateOrigin": field.get("flow_rate_origin"),
        },
        "inputMoisturePct": moisture,
        "awcScorePct": round(awc_score),
        "moistureDeficitPct": round(moisture_deficit, 1),
        "action": action,
        "actionLabel": action_label,
        "recommendedWaterMm": recommended_depth_mm,
        "recommendedVolumeLiters": volume_liters,
        "recommendedPumpDurationMin": duration_minutes,
        "pumpDurationFormatted": duration_label,
        "confidenceScore": None,
        "weatherSummary": {
            "ambientTempC": ambient_temp,
            "et0MmDay": et0_mm_day,
            "etcMmDay": round(et0_mm_day * crop_kc, 2) if et0_mm_day is not None and crop_kc is not None else None,
            "forecastRain48hMm": forecast_rain_mm,
            "forecastRainProbPct": forecast_rain_probability,
            "cropKc": crop_kc,
        },
        "reasoning": {
            "summary": action_label,
            "soilAnalysis": (
                f"Measured soil moisture is {moisture:.1f}% VWC; the management trigger is "
                f"{trigger_moisture:.1f}% VWC."
            ),
            "cropDemand": (
                f"Crop coefficient Kc is {crop_kc:.2f}."
                if crop_kc is not None
                else "Crop-stage coefficient is unavailable for this field."
            ),
            "weatherImpact": weather_impact,
            "actionJustification": (
                f"Rule-based advisory only. Suggested single dose is capped at "
                f"{recommended_depth_mm:.1f} mm; additional irrigation should wait for a new sensor reading."
            ),
        },
        "advisoryMetadata": {
            "mode": "RULE_BASED",
            "version": ADVISORY_VERSION,
            "predictionId": None,
            "sensorSource": reading.get("data_origin"),
            "dataSource": reading.get("data_source") or reading.get("data_origin"),
            "validationStatus": reading.get("validation_status") or ("SIMULATED_VALID" if reading.get("data_origin") == "SIMULATED" else None),
            "isSimulated": str(reading.get("data_origin") or "").upper() in {"SIMULATED", "DEMO_SIMULATED", "DEMO_RESTORED"},
            "sensorTimestamp": sensor_timestamp,
            "sensorAgeMinutes": sensor_age_minutes,
            "weatherSource": weather_source,
            "weatherOrigin": weather_origin,
            "weatherFetchedAt": weather_fetched_at,
            "weatherStatus": (
                "unavailable"
                if forecast_rain_mm is None
                else ("simulated" if weather_origin == "SIMULATED" else "verified")
            ),
            "splitRecommended": split_recommended,
            "nextIrrigationHours": next_irrigation_hours,
            "nextIrrigationStatus": next_irrigation_status,
            "noAutomaticActuation": True,
        },
    }
