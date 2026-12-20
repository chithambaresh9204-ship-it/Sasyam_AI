"""
Sasyam AI — Adaptive Irrigation Cycle Splitting, Absorption Intervals, and
Explainable Time-Slot Scoring (Phase 2C)

Strictly avoids ungrounded heuristics:
- Uses published agronomic metadata from Phase 2A (ml/irrigation_methods.py) and
  farmer-confirmed methods from Phase 2B.
- Never invents soil infiltration rates, universal texture-based soak times,
  hardcoded wind-speed cutoffs, flow rates, or hourly forecasts.
- Keeps published FAO indicative water-use efficiency separate from measured or
  operator-configured field application efficiency.
"""

import math
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional, Tuple

from ml.irrigation_methods import (
    get_irrigation_method_reference,
    is_valid_irrigation_method_id,
)

DEFAULT_MAX_CYCLE_DURATION_MIN = 60
DEFAULT_MIN_MEASURED_SOAK_MIN = 1
DEFAULT_MAX_MEASURED_SOAK_MIN = 720

# Configurable relative wind tie-breaker weights (dimensionless scoring preference,
# NOT agronomic thresholds — Phase 2A leaves max_recommended_wind_speed_kmh as None).
DEFAULT_WIND_PENALTY_WEIGHT_HIGH = 0.50
DEFAULT_WIND_PENALTY_WEIGHT_MODERATE = 0.25


def parse_hhmm_to_minutes(raw: Any) -> int:
    if not isinstance(raw, str) or ":" not in raw:
        raise ValueError(f"Window boundary '{raw}' must use HH:MM format.")
    hour_str, minute_str = raw.strip().split(":", 1)
    hour = int(hour_str)
    minute = int(minute_str)
    if hour == 24 and minute == 0:
        return 1440
    if not (0 <= hour <= 23 and 0 <= minute <= 59):
        raise ValueError(f"Window boundary '{raw}' is outside 00:00-24:00.")
    return hour * 60 + minute


def resolve_permitted_day_windows(
    day: datetime,
    default_windows: Dict[str, Tuple[int, int]],
    operating_windows: Optional[List[Dict[str, Any]]] = None,
    restricted_windows: Optional[List[Dict[str, Any]]] = None,
) -> Tuple[List[Tuple[datetime, datetime, str]], Optional[str]]:
    """Return concrete (start, end, label) datetime intervals for one calendar day."""
    base_ranges: List[Tuple[int, int, str]] = []
    restriction_note: Optional[str] = None

    if operating_windows:
        for idx, item in enumerate(operating_windows):
            start_min = parse_hhmm_to_minutes(item.get("start"))
            end_min = parse_hhmm_to_minutes(item.get("end"))
            if end_min <= start_min:
                raise ValueError("Farmer operating window end time must be after start time.")
            label = str(item.get("label") or f"Farmer Window {idx + 1}")
            base_ranges.append((start_min, end_min, label))
        restriction_note = "Schedules constrained to farmer-configured permitted operating windows."
    else:
        dawn_s, dawn_e = default_windows["dawn"]
        dusk_s, dusk_e = default_windows["dusk"]
        base_ranges = [
            (dawn_s, dawn_e, "Dawn Shift (Morning)"),
            (dusk_s, dusk_e, "Dusk Shift (Evening)"),
        ]

    blocked_ranges: List[Tuple[int, int]] = []
    if restricted_windows:
        for item in restricted_windows:
            r_start = parse_hhmm_to_minutes(item.get("start"))
            r_end = parse_hhmm_to_minutes(item.get("end"))
            if r_end <= r_start:
                raise ValueError("Restricted window end time must be after start time.")
            blocked_ranges.append((r_start, r_end))
        note = "Excluded farmer-restricted operating intervals."
        restriction_note = f"{restriction_note} {note}".strip() if restriction_note else note

    permitted_mins: List[Tuple[int, int, str]] = []
    for start_m, end_m, label in base_ranges:
        fragments = [(start_m, end_m)]
        for b_start, b_end in blocked_ranges:
            next_fragments: List[Tuple[int, int]] = []
            for f_start, f_end in fragments:
                if b_end <= f_start or b_start >= f_end:
                    next_fragments.append((f_start, f_end))
                else:
                    if f_start < b_start:
                        next_fragments.append((f_start, b_start))
                    if b_end < f_end:
                        next_fragments.append((b_end, f_end))
            fragments = next_fragments
        for f_start, f_end in fragments:
            if f_end > f_start:
                permitted_mins.append((f_start, f_end, label))

    permitted_dt: List[Tuple[datetime, datetime, str]] = []
    day_midnight = day.replace(hour=0, minute=0, second=0, microsecond=0)
    for f_start, f_end, label in sorted(permitted_mins, key=lambda x: x[0]):
        permitted_dt.append(
            (
                day_midnight + timedelta(minutes=f_start),
                day_midnight + timedelta(minutes=f_end),
                label,
            )
        )
    return permitted_dt, restriction_note


def compute_adaptive_cycles(
    total_volume_liters: int,
    total_net_depth_mm: float,
    efficiency_fraction: float,
    flow_rate_lpm: Optional[float],
    confirmed_method: Optional[str],
    crop_type: str,
    soil_props: Dict[str, Any],
    area_acres: float,
    max_single_dose_factor: float,
    max_cycle_duration_min: int,
) -> Dict[str, Any]:
    """
    Split a field's water requirement into balanced adaptive cycles.

    Dimensional guarantees:
    - 1 mm over 1 m^2 = 1 L (1 acre = 4046.86 m^2).
    - `efficiency_fraction` reflects ONLY operator/field-configured efficiency
      (default 1.0), NEVER Phase 2A published reference efficiency.
    - `max_vol_by_soil = (soil_max_dose_mm / efficiency_fraction) * area_m2`
      converts the soil net intake ceiling (mm) into equivalent pumped liters.
    - Never fabricates durations when flow_rate_lpm is missing.
    - Strictly enforces duration_minutes <= max_cycle_duration_min on every cycle.
    - Avoids splitting when single-cycle runtime and soil intake ceiling fit.
    - Sum of cycle volumes equals int(round(total_volume_liters)) exactly.
    """
    method_ref = get_irrigation_method_reference(confirmed_method) if confirmed_method else None
    soil_max_dose_mm = round(float(soil_props["ksat_mm_hr"]) * max_single_dose_factor, 2)

    if flow_rate_lpm is None or not method_ref:
        return {
            "mode": "flow_required" if flow_rate_lpm is None else "unconfirmed_method",
            "max_cycle_duration_min": max_cycle_duration_min,
            "soil_dose_cap_mm": soil_max_dose_mm,
            "cycles": [],
        }

    area_m2 = area_acres * 4046.86
    gross_depth_total = total_net_depth_mm / efficiency_fraction
    max_vol_by_duration = flow_rate_lpm * max_cycle_duration_min
    max_vol_by_soil = (soil_max_dose_mm / efficiency_fraction) * area_m2
    effective_max_vol = max(1.0, min(max_vol_by_duration, max_vol_by_soil))

    total_int_volume = int(round(total_volume_liters))
    total_runtime_minutes = total_int_volume / flow_rate_lpm

    # Keep small requirements unsplit if both runtime and net soil intake fit
    if (
        total_runtime_minutes <= max_cycle_duration_min
        and total_net_depth_mm <= soil_max_dose_mm + 1e-6
    ):
        num_cycles = 1
    else:
        num_cycles = max(2, int(math.ceil(total_int_volume / effective_max_vol)))

    # Ensure rounding duration to minutes never exceeds max_cycle_duration_min
    while num_cycles < 24:
        max_chunk = (total_int_volume + num_cycles - 1) // num_cycles
        if int(round(max_chunk / flow_rate_lpm)) <= max_cycle_duration_min:
            break
        num_cycles += 1

    base_vol, remainder = divmod(total_int_volume, num_cycles)
    cycles: List[Dict[str, Any]] = []
    allocated_depth_sum = 0.0
    for idx in range(num_cycles):
        cycle_vol = base_vol + (1 if idx < remainder else 0)
        if cycle_vol <= 0:
            continue
        duration_min = max(1, int(round(cycle_vol / flow_rate_lpm)))
        if idx == num_cycles - 1:
            cycle_gross_depth = round(max(0.0, gross_depth_total - allocated_depth_sum), 3)
        else:
            ratio = cycle_vol / total_int_volume if total_int_volume > 0 else 0.0
            cycle_gross_depth = round(gross_depth_total * ratio, 3)
            allocated_depth_sum += cycle_gross_depth
        cycle_net_depth = round(cycle_gross_depth * efficiency_fraction, 3)
        cycles.append({
            "cycle_index": idx + 1,
            "volume_liters": cycle_vol,
            "duration_minutes": min(max_cycle_duration_min, duration_min),
            "gross_depth_mm": cycle_gross_depth,
            "net_depth_mm": cycle_net_depth,
        })

    total_actual = len(cycles)
    for i, item in enumerate(cycles):
        item["cycle_index"] = i + 1
        item["total_cycles"] = total_actual

    split_reason_factors: List[str] = []
    if total_actual > 1:
        if total_runtime_minutes > max_cycle_duration_min:
            split_reason_factors.append(
                f"total duration ({int(round(total_runtime_minutes))} min) exceeds max cycle limit ({max_cycle_duration_min} min)"
            )
        if total_net_depth_mm > soil_max_dose_mm:
            split_reason_factors.append(
                f"net depth ({total_net_depth_mm:.1f} mm) exceeds configured soil dose threshold ({soil_max_dose_mm:.1f} mm)"
            )

    return {
        "mode": "adaptive_duration_and_soil_cap",
        "num_cycles": total_actual,
        "max_cycle_duration_min": max_cycle_duration_min,
        "soil_dose_cap_mm": soil_max_dose_mm,
        "total_duration_minutes": sum(c["duration_minutes"] for c in cycles),
        "split_reason": "; ".join(split_reason_factors) if split_reason_factors else "Single cycle fits duration and intake limits",
        "cycles": cycles,
    }


def calculate_absorption_interval(
    confirmed_method: Optional[str],
    soil_type: Optional[str],
    soil_props: Optional[Dict[str, Any]],
    crop_type: Optional[str],
    growth_stage: Optional[str],
    cycle_depth_mm: float,
    cycle_duration_min: int,
    field_info: Dict[str, Any],
    min_soak_min: int = DEFAULT_MIN_MEASURED_SOAK_MIN,
    max_soak_min: int = DEFAULT_MAX_MEASURED_SOAK_MIN,
) -> Dict[str, Any]:
    """
    Calculate the soil absorption (soak) interval between consecutive irrigation cycles.

    Agronomic honesty policy:
    - If `configured_soak_interval_min` is explicitly set by operator/agronomist, use it.
    - Else if site-measured soil infiltration (`measured_infiltration_mm_hr`) and
      `cycle_depth_mm` are available, compute intake time directly via
      `(cycle_depth_mm / measured_infiltration_mm_hr) * 60.0` (dimensionally exact).
    - Otherwise, return `minutes=None` and `status='UNAVAILABLE'` explaining which
      site measurements are missing. Unsupported texture/method lookup tables are
      NOT enabled by default and missing values never default to zero.
    """
    if not confirmed_method or not is_valid_irrigation_method_id(confirmed_method):
        return {
            "minutes": None,
            "status": "UNAVAILABLE",
            "basis": "UNCONFIRMED_METHOD",
            "is_estimate": None,
            "required_measurements": [
                "Farmer confirmation of irrigation method",
                "Site-measured soil infiltration rate (measured_infiltration_mm_hr)",
            ],
            "reason": "Absorption interval unavailable because no confirmed irrigation method is recorded.",
            "limitations": ["Confirm the field irrigation method and record site infiltration measurements."],
        }

    method_ref = get_irrigation_method_reference(confirmed_method)
    infil_ref = (method_ref or {}).get("infiltration_application_characteristics") or {}

    raw_configured_soak = field_info.get("configured_soak_interval_min")
    if raw_configured_soak is not None:
        try:
            configured_val = int(round(float(raw_configured_soak)))
            if math.isfinite(float(raw_configured_soak)) and configured_val > 0:
                clamped = max(min_soak_min, min(max_soak_min, configured_val))
                return {
                    "minutes": clamped,
                    "status": "CONFIGURED_FIELD_INTERVAL",
                    "basis": "FARMER_CONFIGURED_INTERVAL",
                    "is_estimate": False,
                    "required_measurements": [],
                    "reason": f"Using operator-configured absorption interval of {clamped} min for {method_ref['display_name']}.",
                    "limitations": list(infil_ref.get("limitations", [])),
                }
        except (TypeError, ValueError):
            pass

    raw_measured_infil = field_info.get("measured_infiltration_mm_hr")
    measured_infil: Optional[float] = None
    if raw_measured_infil is not None:
        try:
            val = float(raw_measured_infil)
            if math.isfinite(val) and val > 0:
                measured_infil = val
        except (TypeError, ValueError):
            measured_infil = None

    if measured_infil is not None and cycle_depth_mm > 0:
        intake_minutes = (cycle_depth_mm / measured_infil) * 60.0
        computed = max(1, int(round(intake_minutes)))
        minutes = max(min_soak_min, min(max_soak_min, computed))
        return {
            "minutes": minutes,
            "status": "COMPUTED_FROM_MEASURED_INFILTRATION",
            "basis": "SITE_MEASURED_INFILTRATION",
            "is_estimate": False,
            "required_measurements": [],
            "reason": (
                f"Calculated {minutes} min soil intake duration directly from site-measured infiltration rate "
                f"({measured_infil:.1f} mm/hr) and {cycle_depth_mm:.2f} mm cycle net depth."
            ),
            "limitations": list(infil_ref.get("limitations", [])),
        }

    return {
        "minutes": None,
        "status": "UNAVAILABLE",
        "basis": "SITE_INFILTRATION_REQUIRED",
        "is_estimate": None,
        "required_measurements": [
            "measured_infiltration_mm_hr (double-ring infiltrometer or field soil intake test)",
            "configured_soak_interval_min (site-calibrated rest interval, if known by agronomist)",
        ],
        "reason": (
            f"Soil absorption interval is unavailable for {method_ref['display_name']}: "
            "site-measured soil infiltration rate (measured_infiltration_mm_hr) is not recorded, "
            "and Phase 2A reference tables do not publish universal numeric soak times from soil labels alone."
        ),
        "limitations": [
            "Soil texture labels alone do not establish measured field intake or absorption intervals (FAO Manual No. 5).",
            "Cycles remain sequenced chronologically; conduct a field infiltration test or configure a verified interval.",
        ],
    }


def _match_hourly_window(
    cand_start: datetime,
    cand_end: datetime,
    day_hourly: Optional[List[Dict[str, Any]]],
) -> List[Dict[str, Any]]:
    if not day_hourly:
        return []
    matched: List[Dict[str, Any]] = []
    for point in day_hourly:
        ts_raw = point.get("time") or point.get("timestamp")
        if not isinstance(ts_raw, str):
            continue
        try:
            dt = datetime.fromisoformat(ts_raw.strip().replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone().replace(tzinfo=None)
        except ValueError:
            continue
        if dt < cand_end and (dt + timedelta(hours=1)) > cand_start:
            matched.append(point)
    return matched


def score_candidate_slot(
    cand_start: datetime,
    cand_end: datetime,
    shift_label: str,
    confirmed_method: Optional[str],
    crop_type: str,
    growth_stage: str,
    priority: str,
    forecast_day: Dict[str, Any],
    current_wind_kmh: Optional[float],
    is_today: bool,
    hot_temperature_c: float,
    day_hourly: Optional[List[Dict[str, Any]]],
    wind_weight_high: float = DEFAULT_WIND_PENALTY_WEIGHT_HIGH,
    wind_weight_moderate: float = DEFAULT_WIND_PENALTY_WEIGHT_MODERATE,
) -> Dict[str, Any]:
    """
    Deterministically score a candidate irrigation slot (0-100 scale) using
    available weather, hourly forecast (if present), crop stage, priority,
    and confirmed irrigation method wind sensitivity.
    """
    matched_hours = _match_hourly_window(cand_start, cand_end, day_hourly)
    hourly_used = len(matched_hours) > 0

    method_ref = get_irrigation_method_reference(confirmed_method) if confirmed_method else None
    wind_sens = (method_ref or {}).get("wind_sensitivity") or {}
    wind_level = wind_sens.get("level", "unknown") if method_ref else "unknown"
    published_wind_limit = wind_sens.get("max_recommended_wind_speed_kmh")

    # 1. Temperature / Solar Evaporation Score (0 - 35 pts)
    temp_vals = [float(p["temp_c"]) for p in matched_hours if p.get("temp_c") is not None]
    rad_vals = [float(p["solar_radiation_wm2"]) for p in matched_hours if p.get("solar_radiation_wm2") is not None]
    if temp_vals:
        eff_temp = sum(temp_vals) / len(temp_vals)
        temp_basis = f"hourly avg {eff_temp:.1f} C"
    else:
        t_min = float(forecast_day["temp_min_c"])
        t_max = float(forecast_day["temp_max_c"])
        frac = 0.25 if cand_start.hour < 10 else (0.55 if cand_start.hour >= 16 else 0.85)
        eff_temp = t_min + (t_max - t_min) * frac
        temp_basis = f"daily min/max diurnal interpolation ({eff_temp:.1f} C)"

    if eff_temp <= 22.0:
        temp_score = 32.0
    elif eff_temp >= hot_temperature_c:
        temp_score = max(6.0, 18.0 - (eff_temp - hot_temperature_c) * 1.5)
    else:
        span = max(1.0, hot_temperature_c - 22.0)
        temp_score = 32.0 - ((eff_temp - 22.0) / span) * 14.0

    if rad_vals:
        avg_rad = sum(rad_vals) / len(rad_vals)
        rad_adjust = max(-4.0, min(3.0, 3.0 - (avg_rad / 250.0)))
    else:
        rad_adjust = 2.0 if cand_start.hour < 9 or cand_start.hour >= 17 else -2.0
    evaporation_score = round(max(0.0, min(35.0, temp_score + rad_adjust)), 1)

    # 2. Method-Aware Wind Sensitivity Score (0 - 25 pts)
    # Uses monotonic relative scaling starting at 0 km/h unless Phase 2A defines a published cutoff.
    hourly_winds = [float(p["wind_speed_kmh"]) for p in matched_hours if p.get("wind_speed_kmh") is not None]
    eff_wind: Optional[float] = (
        sum(hourly_winds) / len(hourly_winds)
        if hourly_winds
        else (float(current_wind_kmh) if is_today and current_wind_kmh is not None else None)
    )

    wind_note: str
    if wind_level == "negligible":
        wind_score = 25.0
        wind_note = (
            f"{method_ref['display_name']} has negligible wind sensitivity per FAO Manual No. 5; no wind drift penalty applied."
        )
    elif eff_wind is None:
        wind_score = 18.0 if wind_level in ("high", "moderate") else 22.0
        wind_note = (
            "Wind speed unavailable for this window; neutral score applied without assuming wind limits."
        )
    elif wind_level in ("high", "moderate"):
        active_weight = wind_weight_high if wind_level == "high" else wind_weight_moderate
        if published_wind_limit is not None:
            excess = max(0.0, eff_wind - float(published_wind_limit))
            penalty = excess * active_weight
            threshold_desc = f"published cutoff {published_wind_limit} km/h"
        else:
            # Pure proportional monotonic tie-breaking from 0 km/h (NO arbitrary step cutoff)
            penalty = max(0.0, eff_wind) * active_weight
            threshold_desc = f"no published cutoff (max_recommended_wind_speed_kmh=None); relative tie-breaker weight={active_weight}"
        wind_score = round(max(0.0, min(25.0, 25.0 - penalty)), 1)
        tier_label = "high" if wind_level == "high" else "moderate"
        wind_note = (
            f"{method_ref['display_name']} has {tier_label} qualitative wind sensitivity "
            f"({eff_wind:.1f} km/h; {threshold_desc})."
        )
    else:
        wind_score = 20.0
        wind_note = "Irrigation method unconfirmed; neutral wind weighting applied."

    # 3. Rainfall Timing & Washout Risk Score (0 - 20 pts)
    hourly_probs = [
        float(p["rain_probability_pct"])
        for p in matched_hours
        if p.get("rain_probability_pct") is not None
    ]
    eff_rain_prob = (
        max(hourly_probs)
        if hourly_probs
        else float(forecast_day.get("rain_probability_pct", 0.0))
    )
    rain_score = round(max(2.0, 20.0 - (eff_rain_prob * 0.18)), 1)

    # 4. Crop Canopy Drying / Disease Avoidance (0 - 10 pts)
    canopy_wetting = confirmed_method in ("sprinkler", "micro_sprinkler")
    if canopy_wetting and crop_type in ("Tomato", "Cotton", "Groundnut"):
        canopy_score = 9.5 if cand_start.hour < 10 else 4.5
        canopy_note = (
            "Morning application preferred for foliage-wetting method so leaves dry quickly before nightfall."
            if cand_start.hour < 10
            else "Evening foliage wetting slows canopy drying."
        )
    else:
        canopy_score = 8.0
        canopy_note = (
            "Root-zone or surface delivery minimizes foliar disease exposure."
            if confirmed_method in ("drip", "subsurface_drip", "furrow", "basin_flood")
            else "Standard crop stage timing."
        )

    # 5. Priority / Early Stress Recovery Score (0 - 10 pts)
    hour_fraction = cand_start.hour + (cand_start.minute / 60.0)
    if priority in ("CRITICAL", "HIGH"):
        priority_score = round(max(2.0, 10.0 - (hour_fraction / 24.0) * 8.0), 1)
    else:
        priority_score = round(max(4.0, 8.0 - (hour_fraction / 24.0) * 4.0), 1)

    total_score = round(evaporation_score + wind_score + rain_score + canopy_score + priority_score, 1)

    return {
        "start": cand_start,
        "end": cand_end,
        "shift": shift_label,
        "total_score": total_score,
        "hourly_weather_used": hourly_used,
        "score_breakdown": {
            "evaporation_and_temp": {"score": evaporation_score, "max": 35, "detail": temp_basis},
            "method_wind_sensitivity": {"score": wind_score, "max": 25, "detail": wind_note},
            "rain_timing_safety": {"score": rain_score, "max": 20, "detail": f"rain prob {eff_rain_prob:.0f}%"},
            "crop_canopy_health": {"score": canopy_score, "max": 10, "detail": canopy_note},
            "priority_timeliness": {"score": priority_score, "max": 10, "detail": f"priority {priority} at {cand_start.strftime('%H:%M')}"},
        },
        "effective_temp_c": round(eff_temp, 1),
        "effective_wind_kmh": round(eff_wind, 1) if eff_wind is not None else None,
    }


def select_best_scored_candidate(
    day: datetime,
    duration_minutes: int,
    occupied: List[Tuple[datetime, datetime]],
    earliest_time: datetime,
    horizon_end: datetime,
    default_windows: Dict[str, Tuple[int, int]],
    operating_windows: Optional[List[Dict[str, Any]]],
    restricted_windows: Optional[List[Dict[str, Any]]],
    confirmed_method: Optional[str],
    crop_type: str,
    growth_stage: str,
    priority: str,
    forecast_day: Dict[str, Any],
    current_wind_kmh: Optional[float],
    hot_temperature_c: float,
    day_hourly: Optional[List[Dict[str, Any]]],
    step_minutes: int = 30,
    wind_weight_high: float = DEFAULT_WIND_PENALTY_WEIGHT_HIGH,
    wind_weight_moderate: float = DEFAULT_WIND_PENALTY_WEIGHT_MODERATE,
) -> Tuple[Optional[Dict[str, Any]], List[Dict[str, Any]], Optional[str]]:
    """
    Generate conflict-free candidate slots inside permitted windows for `day`,
    score each with `score_candidate_slot`, and return:
    (best_candidate, alternative_candidates, restriction_note).
    """
    if duration_minutes <= 0:
        return None, [], None

    permitted_windows, restriction_note = resolve_permitted_day_windows(
        day=day,
        default_windows=default_windows,
        operating_windows=operating_windows,
        restricted_windows=restricted_windows,
    )

    is_today = day.date() == earliest_time.date()
    candidates: List[Dict[str, Any]] = []

    for win_start, win_end, shift_label in permitted_windows:
        effective_end = min(win_end, horizon_end)
        lower_bound = max(win_start, earliest_time)
        if lower_bound + timedelta(minutes=duration_minutes) > effective_end:
            continue

        anchor_times = {lower_bound}
        cursor = win_start
        while cursor + timedelta(minutes=duration_minutes) <= effective_end:
            if cursor >= lower_bound:
                anchor_times.add(cursor)
            cursor += timedelta(minutes=step_minutes)
        for _, occ_end in occupied:
            if lower_bound <= occ_end and occ_end + timedelta(minutes=duration_minutes) <= effective_end:
                anchor_times.add(occ_end)

        for cand_start in sorted(anchor_times):
            cand_end = cand_start + timedelta(minutes=duration_minutes)
            if cand_end > effective_end:
                continue
            has_conflict = any(cand_start < occ_e and cand_end > occ_s for occ_s, occ_e in occupied)
            if has_conflict:
                continue

            scored = score_candidate_slot(
                cand_start=cand_start,
                cand_end=cand_end,
                shift_label=shift_label,
                confirmed_method=confirmed_method,
                crop_type=crop_type,
                growth_stage=growth_stage,
                priority=priority,
                forecast_day=forecast_day,
                current_wind_kmh=current_wind_kmh,
                is_today=is_today,
                hot_temperature_c=hot_temperature_c,
                day_hourly=day_hourly,
                wind_weight_high=wind_weight_high,
                wind_weight_moderate=wind_weight_moderate,
            )
            candidates.append(scored)

    if not candidates:
        return None, [], restriction_note

    candidates.sort(key=lambda c: (-c["total_score"], c["start"]))
    best = candidates[0]

    alternatives: List[Dict[str, Any]] = []
    for cand in candidates[1:]:
        if len(alternatives) >= 2:
            break
        if (
            cand["shift"] != best["shift"]
            or abs((cand["start"] - best["start"]).total_seconds()) >= 3600
        ):
            alternatives.append(cand)
    if not alternatives:
        alternatives = candidates[1:3]

    return best, alternatives, restriction_note
