"""
Sasyam AI — ML Irrigation Prediction Dataset Generator & Validator
Generates a physics-grounded, FAO-56 soil-water balance dataset matching
ml/dataset_schema.json and lib/config.ts agronomic constants.

Usage:
    python ml/generate_dataset.py --rows 500 --output ml/irrigation_ml_dataset.csv
"""

import argparse
import csv
import math
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

# Agronomic soil profiles matching lib/config.ts
SOIL_PROFILES = {
    "Sandy":      {"fc": 14.0, "pwp": 5.0},
    "Sandy Loam": {"fc": 20.0, "pwp": 9.0},
    "Loamy":      {"fc": 28.0, "pwp": 13.0},
    "Clay Loam":  {"fc": 34.0, "pwp": 19.0},
    "Clay":       {"fc": 40.0, "pwp": 24.0},
    "Black Soil": {"fc": 38.0, "pwp": 22.0},
}

# FAO-56 Crop Coefficients (Kc) by (crop, growth_stage)
CROP_KC_TABLE = {
    "Sugarcane": {"Initial": 0.40, "Development": 0.85, "Mid-season": 1.25, "Late-season": 0.75},
    "Cotton":    {"Initial": 0.35, "Development": 0.75, "Mid-season": 1.15, "Late-season": 0.60},
    "Paddy":     {"Initial": 1.05, "Development": 1.10, "Mid-season": 1.20, "Late-season": 0.90},
    "Wheat":     {"Initial": 0.30, "Development": 0.75, "Mid-season": 1.15, "Late-season": 0.40},
    "Maize":     {"Initial": 0.30, "Development": 0.75, "Mid-season": 1.20, "Late-season": 0.50},
    "Groundnut": {"Initial": 0.40, "Development": 0.75, "Mid-season": 1.15, "Late-season": 0.60},
    "Soybean":   {"Initial": 0.40, "Development": 0.80, "Mid-season": 1.15, "Late-season": 0.50},
    "Tomato":    {"Initial": 0.60, "Development": 0.85, "Mid-season": 1.15, "Late-season": 0.80},
}

FIELDS = [
    {"field_id": "field_01", "sensor_id": "SNS-F1-001", "crop_type": "Sugarcane", "soil_type": "Black Soil", "area_acres": 10.0},
    {"field_id": "field_02", "sensor_id": "SNS-F2-002", "crop_type": "Cotton",    "soil_type": "Clay Loam",  "area_acres": 8.5},
    {"field_id": "field_03", "sensor_id": "SNS-F3-003", "crop_type": "Paddy",     "soil_type": "Clay",       "area_acres": 6.0},
    {"field_id": "field_04", "sensor_id": "SNS-F4-004", "crop_type": "Wheat",     "soil_type": "Loamy",      "area_acres": 12.0},
    {"field_id": "field_05", "sensor_id": "SNS-F5-005", "crop_type": "Groundnut", "soil_type": "Sandy Loam", "area_acres": 5.5},
    {"field_id": "field_06", "sensor_id": "SNS-F6-006", "crop_type": "Tomato",    "soil_type": "Sandy",      "area_acres": 3.2},
    {"field_id": "field_07", "sensor_id": "SNS-F7-007", "crop_type": "Maize",     "soil_type": "Loamy",      "area_acres": 7.5},
    {"field_id": "field_08", "sensor_id": "SNS-F8-008", "crop_type": "Soybean",   "soil_type": "Black Soil", "area_acres": 9.0},
]

STAGES = ["Initial", "Development", "Mid-season", "Late-season"]

COLUMNS = [
    "record_id",
    "field_id",
    "sensor_id",
    "timestamp_utc",
    "soil_moisture_pct",
    "soil_temp_c",
    "moisture_delta_6h",
    "moisture_rolling_24h_mean",
    "moisture_deficit_pct",
    "available_water_fraction",
    "is_interpolated",
    "sensor_age_minutes",
    "ambient_temp_c",
    "ambient_humidity_pct",
    "wind_speed_kmh",
    "et0_mm_day",
    "rain_past_24h_mm",
    "forecast_rain_24h_mm",
    "forecast_rain_48h_mm",
    "forecast_rain_prob_pct",
    "crop_type",
    "crop_stage",
    "crop_kc",
    "soil_type",
    "field_capacity_pct",
    "wilting_point_pct",
    "area_acres",
    "hour_sin",
    "hour_cos",
    "day_of_year_sin",
    "day_of_year_cos",
    "hours_since_last_irrigation",
    "irrigation_needed",
    "irrigation_action",
    "recommended_water_mm",
    "recommended_pump_duration_min",
]

PUMP_RATE_MM_PER_HOUR = 4.5
RAIN_SKIP_THRESHOLD_MM = 5.0


def generate_rows(num_rows: int, seed: int = 42):
    rng = random.Random(seed)
    start_time = datetime(2026, 9, 1, 6, 0, tzinfo=timezone.utc)
    rows = []

    # Track per-field rolling moisture state for realistic temporal continuity
    state = {}
    for f in FIELDS:
        sp = SOIL_PROFILES[f["soil_type"]]
        init_m = rng.uniform(sp["pwp"] + 2.0, sp["fc"] - 1.0)
        state[f["field_id"]] = {
            "moisture": init_m,
            "history": [init_m] * 4,
            "hours_since_irr": rng.uniform(6.0, 48.0),
            "stage_idx": rng.randint(0, 3),
        }

    for i in range(num_rows):
        field = FIELDS[i % len(FIELDS)]
        fid = field["field_id"]
        st = state[fid]
        sp = SOIL_PROFILES[field["soil_type"]]
        fc, pwp = sp["fc"], sp["pwp"]
        awc = fc - pwp

        # Step time chronologically (every 6 hours per field cycle)
        step_idx = i // len(FIELDS)
        ts = start_time + timedelta(hours=step_idx * 6)
        hour = ts.hour
        doy = ts.timetuple().tm_yday

        # Progress crop stage slowly across time
        stage = STAGES[(st["stage_idx"] + step_idx // 30) % len(STAGES)]
        kc = CROP_KC_TABLE[field["crop_type"]][stage]

        # Diurnal weather simulation
        diurnal = math.sin(2 * math.pi * (hour - 6) / 24.0)
        ambient_temp = round(max(14.0, min(44.0, 27.5 + 6.5 * diurnal + rng.gauss(0, 2.2))), 2)
        ambient_humidity = round(max(18.0, min(96.0, 62.0 - 16.0 * diurnal + rng.gauss(0, 7.0))), 2)
        wind_speed = round(max(1.0, rng.gauss(9.5, 4.0)), 2)

        # Reference evapotranspiration (ET0 mm/day) correlated with temp, wind & dry air
        et0 = round(
            max(1.2, min(9.8, 0.14 * ambient_temp + 0.06 * wind_speed - 0.025 * ambient_humidity + 1.8)),
            2,
        )

        # Rain patterns (~30% wet/moderate episodes for strong rain-skip learning)
        rain_regime = rng.random()
        if rain_regime < 0.22:
            rain_24h = round(rng.uniform(4.0, 24.0), 2)
            rain_48h = round(rain_24h + rng.uniform(2.0, 18.0), 2)
            rain_prob = round(rng.uniform(65.0, 95.0), 1)
        elif rain_regime < 0.42:
            rain_24h = round(rng.uniform(1.5, 3.2), 2)
            rain_48h = round(min(4.8, rain_24h + rng.uniform(0.6, 1.5)), 2)
            rain_prob = round(rng.uniform(35.0, 65.0), 1)
        else:
            rain_24h = round(rng.uniform(0.0, 0.7), 2) if rng.random() < 0.2 else 0.0
            rain_48h = round(rain_24h + (rng.uniform(0.0, 1.0) if rng.random() < 0.25 else 0.0), 2)
            rain_prob = round(rng.uniform(0.0, 25.0), 1)

        rain_past_24h = round(rng.uniform(0.0, 14.0), 2) if rng.random() < 0.14 else 0.0

        # Update soil moisture based on ETc depletion and past rainfall
        etc = et0 * kc
        depletion_6h = (etc / 4.0) * 1.15 + rng.uniform(0.5, 1.8)
        rain_recharge = rain_past_24h * 0.12
        new_moisture = st["moisture"] - depletion_6h + rain_recharge + rng.gauss(0, 0.45)
        new_moisture = round(max(pwp - 1.5, min(fc + 2.0, new_moisture)), 2)

        prev_6h = st["history"][-1]
        moisture_delta_6h = round(new_moisture - prev_6h, 2)
        st["history"].append(new_moisture)
        if len(st["history"]) > 4:
            st["history"].pop(0)
        rolling_24h = round(sum(st["history"]) / len(st["history"]), 2)

        soil_temp = round(max(12.0, min(42.0, ambient_temp - 2.4 + rng.gauss(0, 0.8))), 2)
        moisture_deficit = round(fc - new_moisture, 2)
        avail_frac = round((new_moisture - pwp) / awc, 3)

        is_interpolated = 1 if rng.random() < 0.06 else 0
        sensor_age_min = round(rng.uniform(0.5, 14.5), 1)

        # FAO-56 Ground-Truth Labeling Policy
        eff_rain_48h = 0.80 * rain_48h * (rain_prob / 100.0)
        raw_water_mm = max(0.0, moisture_deficit * 3.0 + etc - eff_rain_48h)
        emergency_wilting = new_moisture <= (pwp + 1.5)

        if emergency_wilting:
            action = "IRRIGATE_FULL"
            needed = 1
            rec_mm = round(max(8.0, min(55.0, moisture_deficit * 3.2 + etc)), 2)
        elif rain_48h >= RAIN_SKIP_THRESHOLD_MM and avail_frac < 0.60:
            action = "SKIP_RAIN"
            needed = 0
            rec_mm = 0.0
        elif avail_frac >= 0.55:
            action = "HOLD_OPTIMAL"
            needed = 0
            rec_mm = 0.0
        elif 2.0 <= rain_48h < RAIN_SKIP_THRESHOLD_MM:
            action = "REDUCE_DOSE"
            needed = 1
            rec_mm = round(max(3.0, min(35.0, raw_water_mm * 0.65)), 2)
        else:
            action = "IRRIGATE_FULL"
            needed = 1
            rec_mm = round(max(5.0, min(55.0, raw_water_mm)), 2)

        pump_min = int(round((rec_mm / PUMP_RATE_MM_PER_HOUR) * 60)) if needed == 1 else 0

        # Cyclical time encoding
        hour_sin = round(math.sin(2 * math.pi * hour / 24.0), 4)
        hour_cos = round(math.cos(2 * math.pi * hour / 24.0), 4)
        doy_sin = round(math.sin(2 * math.pi * doy / 365.25), 4)
        doy_cos = round(math.cos(2 * math.pi * doy / 365.25), 4)

        row = {
            "record_id": f"ML-{i + 1:05d}",
            "field_id": fid,
            "sensor_id": field["sensor_id"],
            "timestamp_utc": ts.strftime("%Y-%m-%dT%H:%M:%SZ"),
            "soil_moisture_pct": new_moisture,
            "soil_temp_c": soil_temp,
            "moisture_delta_6h": moisture_delta_6h,
            "moisture_rolling_24h_mean": rolling_24h,
            "moisture_deficit_pct": moisture_deficit,
            "available_water_fraction": avail_frac,
            "is_interpolated": is_interpolated,
            "sensor_age_minutes": sensor_age_min,
            "ambient_temp_c": ambient_temp,
            "ambient_humidity_pct": ambient_humidity,
            "wind_speed_kmh": wind_speed,
            "et0_mm_day": et0,
            "rain_past_24h_mm": rain_past_24h,
            "forecast_rain_24h_mm": rain_24h,
            "forecast_rain_48h_mm": rain_48h,
            "forecast_rain_prob_pct": rain_prob,
            "crop_type": field["crop_type"],
            "crop_stage": stage,
            "crop_kc": kc,
            "soil_type": field["soil_type"],
            "field_capacity_pct": fc,
            "wilting_point_pct": pwp,
            "area_acres": field["area_acres"],
            "hour_sin": hour_sin,
            "hour_cos": hour_cos,
            "day_of_year_sin": doy_sin,
            "day_of_year_cos": doy_cos,
            "hours_since_last_irrigation": round(st["hours_since_irr"], 1),
            "irrigation_needed": needed,
            "irrigation_action": action,
            "recommended_water_mm": rec_mm,
            "recommended_pump_duration_min": pump_min,
        }
        rows.append(row)

        # Simulate field response after irrigation decision
        if needed == 1:
            st["moisture"] = min(fc, new_moisture + (rec_mm / 3.0) * 0.85)
            st["hours_since_irr"] = 6.0
        else:
            st["moisture"] = new_moisture
            st["hours_since_irr"] = min(360.0, st["hours_since_irr"] + 6.0)

    return rows


def main():
    parser = argparse.ArgumentParser(description="Generate Sasyam AI ML Irrigation Dataset")
    parser.add_argument("--rows", type=int, default=500, help="Number of training records to generate")
    parser.add_argument("--seed", type=int, default=42, help="Random seed for reproducibility")
    parser.add_argument("--output", type=str, default="ml/irrigation_ml_dataset.csv", help="Output CSV path")
    args = parser.parse_args()

    out_path = Path(args.output)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    rows = generate_rows(args.rows, seed=args.seed)

    with out_path.open("w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(rows)

    # Print summary distribution
    counts = {}
    for r in rows:
        act = r["irrigation_action"]
        counts[act] = counts.get(act, 0) + 1

    print(f"Generated {len(rows)} rows -> {out_path}")
    print("Label distribution (irrigation_action):")
    for k, v in sorted(counts.items()):
        print(f"  {k:15s}: {v:4d} ({v / len(rows) * 100:.1f}%)")


if __name__ == "__main__":
    main()
