"""
Sasyam AI - Smart Irrigation Schedule Optimizer
================================================
Converts predictor outputs and verified meteorological forecasts into
confirmation-required irrigation recommendations per agricultural field.

Key Agronomic Optimization Logic:
1. Diurnal Efficiency Windows:
   - Dawn Slot: 05:30 - 10:30 (Minimal evaporation, low wind, max soil intake)
   - Dusk Slot: 16:30 - 21:30 (Sustained nocturnal root percolation)
   - Banned Slot: 11:00 - 15:30 (Peak solar VPD, 25-40% evaporative loss)
2. Soil Infiltration & Dose Splitting:
   - Enforces max single-dose threshold (mm) by soil texture to prevent runoff & hypoxia.
   - Automatically fragments large irrigations into split multi-shift intervals.
3. Rain-Credit & Smart Delay:
   - Automatically skips or offsets schedules when forecast rain >= 5mm with >= 60% probability.
4. 7-Day Soil Moisture Dynamic Trajectory Simulation:
   - Projects daily % VWC using FAO-56 daily water balance: θ_{t+1} = θ_t + (P_eff + I_net - ET_c)/Zr
5. Advisory Safety:
   - Does not dispatch pumps or assign valve zones; recommendations require farmer confirmation.
"""

import json
import math
import os
from datetime import datetime, timedelta
from typing import Dict, List, Any, Optional

from ml.cycle_planning import (
    DEFAULT_MAX_CYCLE_DURATION_MIN,
    DEFAULT_MAX_MEASURED_SOAK_MIN,
    DEFAULT_MIN_MEASURED_SOAK_MIN,
    DEFAULT_WIND_PENALTY_WEIGHT_HIGH,
    DEFAULT_WIND_PENALTY_WEIGHT_MODERATE,
    calculate_absorption_interval,
    compute_adaptive_cycles,
    select_best_scored_candidate,
)
from ml.feature_engineering import CROP_KC_TABLE, ROOT_DEPTH_METERS, SOIL_PROFILES
from ml.irrigation_calculations import calculate_pump_runtime_minutes, format_pump_runtime
from ml.irrigation_methods import get_irrigation_method_reference, is_valid_irrigation_method_id

class ScheduleOptimizer:
    def __init__(
        self,
        priority_thresholds: Optional[Dict[str, float]] = None,
        scheduling_windows: Optional[Dict[str, tuple]] = None,
        max_cycle_duration_min: Optional[int] = None,
    ):
        self.priority_thresholds = priority_thresholds or {
            "critical": self._config_float("IRRIGATION_PRIORITY_CRITICAL_MAX_AWF", 0.20, 0, 1),
            "high": self._config_float("IRRIGATION_PRIORITY_HIGH_MAX_AWF", 0.35, 0, 1),
            "medium": self._config_float("IRRIGATION_PRIORITY_MEDIUM_MAX_AWF", 0.50, 0, 1),
        }
        thresholds = [
            self.priority_thresholds.get("critical"),
            self.priority_thresholds.get("high"),
            self.priority_thresholds.get("medium"),
        ]
        if any(value is None or not 0 <= float(value) <= 1 for value in thresholds):
            raise ValueError("Priority thresholds must be fractions between zero and one.")
        if not thresholds[0] < thresholds[1] < thresholds[2]:
            raise ValueError("Priority thresholds must be strictly increasing.")

        self.rain_credit_min_mm = self._config_float("IRRIGATION_RAIN_CREDIT_MIN_MM", 5.0, 0)
        self.rain_credit_min_probability_pct = self._config_float(
            "IRRIGATION_RAIN_CREDIT_MIN_PROBABILITY_PCT", 50.0, 0, 100
        )
        self.effective_rain_factor = self._config_float("IRRIGATION_EFFECTIVE_RAIN_FACTOR", 0.8, 0, 1)
        self.max_single_dose_factor = self._config_float("IRRIGATION_MAX_DOSE_KSAT_FACTOR", 2.2, 0.01)
        self.application_efficiency_pct = self._config_float(
            "IRRIGATION_APPLICATION_EFFICIENCY_PCT", 100.0, 1, 100
        )
        self.management_depletion_fraction = self._config_float(
            "IRRIGATION_MANAGEMENT_DEPLETION_FRACTION", 0.50, 0.01, 1
        )
        self.hot_temperature_c = self._config_float("IRRIGATION_HOT_TEMPERATURE_C", 34.0, -50, 70)
        self.hot_et_multiplier = self._config_float("IRRIGATION_HOT_ET_MULTIPLIER", 1.1, 1)
        fallback_cycle_min = float(max_cycle_duration_min or DEFAULT_MAX_CYCLE_DURATION_MIN)
        self.max_cycle_duration_min = int(
            self._config_float("IRRIGATION_MAX_CYCLE_DURATION_MIN", fallback_cycle_min, 1, 1440)
        )
        self.min_soak_interval_min = int(
            self._config_float("IRRIGATION_MIN_SOAK_MINUTES", float(DEFAULT_MIN_MEASURED_SOAK_MIN), 1, 240)
        )
        self.max_soak_interval_min = int(
            self._config_float("IRRIGATION_MAX_SOAK_MINUTES", float(DEFAULT_MAX_MEASURED_SOAK_MIN), 5, 1440)
        )
        if self.min_soak_interval_min > self.max_soak_interval_min:
            raise ValueError("Minimum soak interval cannot exceed maximum soak interval.")
        self.wind_penalty_weight_high = self._config_float(
            "IRRIGATION_WIND_PENALTY_WEIGHT_HIGH", DEFAULT_WIND_PENALTY_WEIGHT_HIGH, 0.0, 5.0
        )
        self.wind_penalty_weight_moderate = self._config_float(
            "IRRIGATION_WIND_PENALTY_WEIGHT_MODERATE", DEFAULT_WIND_PENALTY_WEIGHT_MODERATE, 0.0, 5.0
        )
        self.scheduling_windows = scheduling_windows or {
            "dawn": (
                self._config_minutes("IRRIGATION_DAWN_START", "05:30"),
                self._config_minutes("IRRIGATION_DAWN_END", "10:30"),
            ),
            "dusk": (
                self._config_minutes("IRRIGATION_DUSK_START", "16:30"),
                self._config_minutes("IRRIGATION_DUSK_END", "21:30"),
            ),
        }
        dawn = self.scheduling_windows["dawn"]
        dusk = self.scheduling_windows["dusk"]
        if not (0 <= dawn[0] < dawn[1] <= dusk[0] < dusk[1] <= 1440):
            raise ValueError("Dawn and dusk scheduling windows must be valid, ordered, and non-overlapping.")

    @staticmethod
    def _config_float(name: str, default: float, minimum: float, maximum: Optional[float] = None) -> float:
        raw_value = os.getenv(name)
        try:
            value = float(raw_value) if raw_value is not None else default
        except ValueError:
            raise ValueError(f"{name} must be a numeric configuration value.")
        if not math.isfinite(value) or value < minimum or (maximum is not None and value > maximum):
            raise ValueError(f"{name} is outside its valid configuration range.")
        return value

    @staticmethod
    def _config_minutes(name: str, default: str) -> int:
        raw_value = os.getenv(name, default)
        try:
            hour, minute = (int(part) for part in raw_value.split(":"))
        except (ValueError, TypeError):
            raise ValueError(f"{name} must use HH:MM format.")
        if not 0 <= hour <= 23 or not 0 <= minute <= 59:
            raise ValueError(f"{name} must use a valid time of day.")
        return hour * 60 + minute

    def optimize_field_schedule(
        self,
        field_info: Dict[str, Any],
        ml_prediction: Dict[str, Any],
        weather_forecast_7d: Optional[List[Dict[str, Any]]] = None,
        start_date: Optional[str] = None,
        horizon_hours: int = 168,
    ) -> Dict[str, Any]:
        """
        Generates a time-slotted irrigation plan for a registered agricultural field.
        """
        if horizon_hours not in (24, 48, 168):
            raise ValueError("The scheduling horizon must be 24, 48, or 168 hours.")
        required_fields = (
            "field_id", "field_name", "crop_type", "growth_stage", "soil_type",
            "area_acres", "field_capacity_pct", "wilting_point_pct", "soil_moisture_pct",
        )
        missing_fields = [key for key in required_fields if field_info.get(key) is None]
        if missing_fields:
            raise ValueError(f"Missing required field or flow-rate data: {', '.join(missing_fields)}")
        field_id = str(field_info["field_id"])
        field_name = str(field_info["field_name"])
        crop_type = str(field_info["crop_type"])
        growth_stage = str(field_info["growth_stage"])
        soil_type = str(field_info["soil_type"])
        area_acres = float(field_info["area_acres"])
        fc = float(field_info["field_capacity_pct"])
        wp = float(field_info["wilting_point_pct"])
        current_vwc = float(field_info["soil_moisture_pct"])
        flow_rate = None
        if str(field_info.get("flow_rate_origin") or "").upper() == "MEASURED":
            raw_flow_rate = field_info.get("flow_rate_liters_per_min")
            if raw_flow_rate is not None:
                flow_rate = self._finite_schedule_value(raw_flow_rate)
                if flow_rate is None or flow_rate <= 0:
                    raise ValueError("A measured flow rate must be a positive finite value.")
        efficiency_pct = self._finite_schedule_value(
            field_info.get("irrigation_efficiency_pct", self.application_efficiency_pct)
        )
        if area_acres <= 0 or fc <= wp or not 0 <= current_vwc <= 100:
            raise ValueError("Field water-balance values are outside valid ranges.")
        if efficiency_pct is None or not 1 <= efficiency_pct <= 100:
            raise ValueError("Irrigation application efficiency must be between 1 and 100 percent.")
        efficiency_fraction = efficiency_pct / 100.0
        soil_props = SOIL_PROFILES.get(soil_type)
        if not soil_props:
            raise ValueError(f"No validated infiltration profile is available for soil type '{soil_type}'.")
        root_depth = ROOT_DEPTH_METERS.get(crop_type)
        if not root_depth:
            raise ValueError(f"No root-depth profile is available for crop type '{crop_type}'.")
        crop_kc = CROP_KC_TABLE.get(crop_type, {}).get(growth_stage)
        if crop_kc is None:
            raise ValueError(f"No crop coefficient is available for {crop_type} at {growth_stage} stage.")

        # Predicted Immediate Requirements from ML model
        rec_action = ml_prediction.get("recommended_action")
        try:
            rec_depth_mm = float(ml_prediction["recommended_depth_mm"])
        except (KeyError, TypeError, ValueError):
            raise ValueError("A valid immediate irrigation advisory is required.")
        if not rec_action or not math.isfinite(rec_depth_mm) or rec_depth_mm < 0:
            raise ValueError("A valid immediate irrigation advisory is required.")
        recommended_volume_liters = self._finite_schedule_value(
            ml_prediction.get("recommended_volume_liters")
        )
        if recommended_volume_liters is not None and recommended_volume_liters < 0:
            raise ValueError("The immediate advisory water volume must not be negative.")

        # Date anchor
        if start_date:
            base_date = datetime.strptime(start_date, "%Y-%m-%d")
            horizon_days = min(7, math.ceil(horizon_hours / 24))
        else:
            base_date = datetime.now()
            if horizon_hours == 168:
                horizon_days = 7
            else:
                minutes_until_horizon = base_date.hour * 60 + base_date.minute + horizon_hours * 60
                horizon_days = math.ceil(minutes_until_horizon / (24 * 60))

        if not weather_forecast_7d or len(weather_forecast_7d) < horizon_days:
            if horizon_hours == 168:
                raise ValueError("A verified seven-day forecast is required to optimize a schedule.")
            raise ValueError(f"A verified {horizon_days}-day forecast is required to optimize a schedule.")
        required_forecast_keys = (
            "rainfall_mm", "rain_probability_pct", "temp_max_c", "temp_min_c", "et0_mm_day"
        )
        if any(
            any(day.get(key) is None for key in required_forecast_keys)
            for day in weather_forecast_7d[:horizon_days]
        ):
            raise ValueError(f"Rain, temperature, and ET0 are required for every day in the {horizon_days}-day forecast.")

        # Retrieve Soil Hydraulic Thresholds & Confirmed Method Metadata
        max_single_dose = float(soil_props["ksat_mm_hr"]) * self.max_single_dose_factor
        raw_method = field_info.get("irrigation_method")
        method_confirmed = bool(field_info.get("irrigation_method_confirmed"))
        confirmed_method = (
            str(raw_method).strip().lower()
            if method_confirmed and is_valid_irrigation_method_id(raw_method)
            else None
        )
        method_ref = get_irrigation_method_reference(confirmed_method) if confirmed_method else None

        raw_field_cycle_max = field_info.get("max_cycle_duration_min")
        if raw_field_cycle_max is not None:
            try:
                field_max_cycle_min = int(raw_field_cycle_max)
            except (TypeError, ValueError):
                raise ValueError("max_cycle_duration_min must be a valid integer between 1 and 1440.")
            if not 1 <= field_max_cycle_min <= 1440:
                raise ValueError("max_cycle_duration_min must be between 1 and 1440 minutes.")
        else:
            field_max_cycle_min = self.max_cycle_duration_min

        operating_windows = field_info.get("operating_windows")
        restricted_windows = field_info.get("restricted_windows")
        weather_hourly_by_date = self._index_hourly_by_date(
            weather_forecast_7d[:horizon_days],
            field_info.get("weather_hourly"),
        )
        hourly_weather_available = any(bool(v) for v in weather_hourly_by_date.values())

        # Build the selected horizon's simulation and time-slotted plan.
        scheduled_slots = []
        moisture_trajectory = []
        simulated_vwc = current_vwc
        total_scheduled_water_liters = 0
        total_required_water_liters = 0
        total_scheduled_depth_mm = 0.0
        total_rain_saved_liters = 0
        awc = max(1.0, fc - wp)

        for day_idx in range(horizon_days):
            day_date = base_date + timedelta(days=day_idx)
            date_str = day_date.strftime("%Y-%m-%d")
            day_name = day_date.strftime("%A")

            forecast = weather_forecast_7d[day_idx]
            rain_mm = float(forecast["rainfall_mm"])
            rain_prob = float(forecast["rain_probability_pct"])
            temp_max = float(forecast["temp_max_c"])
            temp_min = float(forecast["temp_min_c"])
            daily_etc_mm = float(forecast["et0_mm_day"]) * crop_kc
            if not all(math.isfinite(value) for value in (rain_mm, rain_prob, temp_max, temp_min, daily_etc_mm)):
                raise ValueError("Forecast contains a non-finite value.")
            if rain_mm < 0 or not 0 <= rain_prob <= 100 or daily_etc_mm < 0 or temp_min > temp_max:
                raise ValueError("Forecast values are outside valid ranges.")

            # Effective rain credit: Soil absorbs portion of precipitation
            effective_rain_mm = 0.0
            if (
                rain_mm >= self.rain_credit_min_mm
                and rain_prob >= self.rain_credit_min_probability_pct
            ):
                effective_rain_mm = self.effective_rain_factor * rain_mm * (rain_prob / 100.0)

            # Use the predictor's immediate dose, then forecast-driven depletion for later days.
            applied_irrigation_today_mm = 0.0
            available_water_fraction = max(0.0, min(1.0, (simulated_vwc - wp) / awc))
            if available_water_fraction <= self.priority_thresholds["critical"]:
                priority = "CRITICAL"
            elif available_water_fraction <= self.priority_thresholds["high"]:
                priority = "HIGH"
            elif available_water_fraction <= self.priority_thresholds["medium"]:
                priority = "MEDIUM"
            else:
                priority = "LOW"

            if day_idx == 0:
                required_depth_mm = rec_depth_mm if rec_action != "NO_IRRIGATION" else 0.0
            else:
                raw_threshold = wp + (awc * self.management_depletion_fraction)
                if simulated_vwc < raw_threshold:
                    deficit_to_fc = max(0.0, (fc - simulated_vwc) * 10.0 * root_depth)
                    required_depth_mm = min(max_single_dose * 2.0, deficit_to_fc)
                else:
                    required_depth_mm = 0.0

            rain_offset_mm = min(required_depth_mm, effective_rain_mm)
            need_depth = max(0.0, required_depth_mm - rain_offset_mm)
            total_rain_saved_liters += round(rain_offset_mm * area_acres * 4046.86)

            if required_depth_mm > 0 and need_depth <= 0.001:
                rain_skip_reason = f"Rain Forecast ({rain_mm:.1f}mm, {rain_prob:.0f}% prob) satisfies crop demand."
                scheduled_slots.append({
                    "slot_id": f"SLOT-{date_str}-RAIN-SKIP",
                    "date": date_str,
                    "day_name": day_name,
                    "shift": "All-Day Standby",
                    "window": "Rain Standby",
                    "status": "RAIN_SKIPPED",
                    "priority": priority,
                    "forecast_rainfall_mm": round(rain_mm, 1),
                    "rain_probability_pct": round(rain_prob, 1),
                    "target_depth_mm": 0.0,
                    "target_volume_liters": 0,
                    "runtime_hours": 0.0,
                    "runtime_formatted": "0m",
                    "rain_credit_mm": round(effective_rain_mm, 1),
                    "reason": rain_skip_reason
                })
                applied_irrigation_today_mm = 0.0
            elif need_depth > 0.0:
                cycle_group_id = f"cg-{field_id}-{date_str}"
                if confirmed_method:
                    gross_total_mm = need_depth / efficiency_fraction
                    if day_idx == 0 and recommended_volume_liters is not None and rec_depth_mm > 0:
                        net_day_vol = recommended_volume_liters * (need_depth / rec_depth_mm)
                        total_day_volume_liters = round(net_day_vol / efficiency_fraction)
                    else:
                        total_day_volume_liters = round(gross_total_mm * area_acres * 4046.86)

                    cycle_plan = compute_adaptive_cycles(
                        total_volume_liters=total_day_volume_liters,
                        total_net_depth_mm=need_depth,
                        efficiency_fraction=efficiency_fraction,
                        flow_rate_lpm=flow_rate,
                        confirmed_method=confirmed_method,
                        crop_type=crop_type,
                        soil_props=soil_props,
                        area_acres=area_acres,
                        max_single_dose_factor=self.max_single_dose_factor,
                        max_cycle_duration_min=field_max_cycle_min,
                    )

                    if flow_rate is None:
                        total_required_water_liters += total_day_volume_liters
                        explanation = self._build_slot_explanation(
                            confirmed_method=confirmed_method,
                            method_ref=method_ref,
                            cycle_group_id=cycle_group_id,
                            cycle_plan=cycle_plan,
                            cycle_info={"cycle_index": 1, "total_cycles": 1},
                            soak_info=None,
                            score_info=None,
                            alternatives=[],
                            hourly_available=bool(weather_hourly_by_date.get(date_str)),
                            restriction_note=None,
                            missing_data=self._collect_missing_data(
                                field_info, confirmed_method, hourly_weather_available, flow_rate
                            ),
                            forecast=forecast,
                        )
                        scheduled_slots.append({
                            "slot_id": f"SLOT-{date_str}-01",
                            "date": date_str,
                            "day_name": day_name,
                            "shift": "Awaiting Flow Measurement",
                            "status": "FLOW_RATE_REQUIRED",
                            "priority": priority,
                            "forecast_rainfall_mm": round(rain_mm, 1),
                            "rain_probability_pct": round(rain_prob, 1),
                            "requires_confirmation": False,
                            "target_depth_mm": round(gross_total_mm, 2),
                            "target_volume_liters": total_day_volume_liters,
                            "rain_credit_mm": round(effective_rain_mm, 1),
                            "irrigation_method": confirmed_method,
                            "irrigation_method_confirmed": True,
                            "cycle_group_id": cycle_group_id,
                            "cycle_index": 1,
                            "total_cycles": 1,
                            "soak_interval_minutes": None,
                            "explanation_json": json.dumps(explanation),
                            "explanation": explanation,
                            "reason": (
                                "Water requirement calculated; enter a measured field flow rate "
                                "to compute cycle durations and schedule this irrigation."
                            ),
                        })
                        applied_irrigation_today_mm += need_depth
                    else:
                        cycles = cycle_plan["cycles"]
                        day_occupied: List[tuple] = []
                        day_earliest = (
                            max(
                                base_date.replace(second=0, microsecond=0),
                                day_date.replace(hour=0, minute=0, second=0, microsecond=0),
                            )
                            if day_idx == 0
                            else day_date.replace(hour=0, minute=0, second=0, microsecond=0)
                        )
                        day_horizon_end = base_date + timedelta(hours=horizon_hours)
                        day_hourly = weather_hourly_by_date.get(date_str)
                        common_missing = self._collect_missing_data(
                            field_info, confirmed_method, bool(day_hourly), flow_rate
                        )

                        for idx_c, cyc in enumerate(cycles):
                            c_index = cyc["cycle_index"]
                            c_total = cyc["total_cycles"]
                            c_vol = cyc["volume_liters"]
                            c_dur = cyc["duration_minutes"]
                            c_gross_mm = cyc["gross_depth_mm"]
                            c_net_mm = cyc["net_depth_mm"]
                            total_required_water_liters += c_vol

                            if c_total > 1 and c_index < c_total:
                                soak_info = calculate_absorption_interval(
                                    confirmed_method=confirmed_method,
                                    soil_type=soil_type,
                                    soil_props=soil_props,
                                    crop_type=crop_type,
                                    growth_stage=growth_stage,
                                    cycle_depth_mm=c_net_mm,
                                    cycle_duration_min=c_dur,
                                    field_info=field_info,
                                    min_soak_min=self.min_soak_interval_min,
                                    max_soak_min=self.max_soak_interval_min,
                                )
                            else:
                                soak_info = {
                                    "minutes": None,
                                    "status": "NOT_NEEDED",
                                    "basis": "SINGLE_OR_FINAL_CYCLE",
                                    "is_estimate": False,
                                    "reason": "Final or single cycle requires no subsequent inter-cycle soak delay.",
                                    "limitations": [],
                                }

                            best_cand, alt_cands, restriction_note = select_best_scored_candidate(
                                day=day_date,
                                duration_minutes=c_dur,
                                occupied=day_occupied,
                                earliest_time=day_earliest,
                                horizon_end=day_horizon_end,
                                default_windows=self.scheduling_windows,
                                operating_windows=operating_windows,
                                restricted_windows=restricted_windows,
                                confirmed_method=confirmed_method,
                                crop_type=crop_type,
                                growth_stage=growth_stage,
                                priority=priority,
                                forecast_day=forecast,
                                current_wind_kmh=field_info.get("wind_speed_kmh"),
                                hot_temperature_c=self.hot_temperature_c,
                                day_hourly=day_hourly,
                                wind_weight_high=self.wind_penalty_weight_high,
                                wind_weight_moderate=self.wind_penalty_weight_moderate,
                            )

                            if best_cand is not None:
                                st_dt = best_cand["start"]
                                en_dt = best_cand["end"]
                                shift_name = best_cand["shift"]
                                start_time_str = st_dt.strftime("%H:%M")
                                end_time_str = en_dt.strftime("%H:%M")
                                window_str = f"{start_time_str} - {end_time_str}"
                                scheduled_iso = st_dt.isoformat()
                                day_occupied.append((st_dt, en_dt))
                                soak_mins = soak_info.get("minutes")
                                day_earliest = en_dt + timedelta(minutes=soak_mins or 0)
                            else:
                                default_s = self.scheduling_windows["dawn"][0]
                                start_time_str = f"{default_s // 60:02d}:{default_s % 60:02d}"
                                end_dt_fallback = day_date.replace(
                                    hour=default_s // 60, minute=default_s % 60, second=0, microsecond=0
                                ) + timedelta(minutes=c_dur)
                                end_time_str = end_dt_fallback.strftime("%H:%M")
                                shift_name = "Pending Permitted Window"
                                window_str = f"{start_time_str} - {end_time_str}"
                                scheduled_iso = None

                            runtime_fmt = format_pump_runtime(c_dur)
                            cycle_label = f"Cycle {c_index}/{c_total}" if c_total > 1 else "Single Cycle"
                            method_label = method_ref["display_name"] if method_ref else confirmed_method
                            soak_txt = (
                                f" Wait {soak_info['minutes']} min absorption before next cycle."
                                if soak_info.get("minutes") is not None
                                else (
                                    " Absorption interval unavailable."
                                    if soak_info.get("status") == "UNAVAILABLE"
                                    else ""
                                )
                            )
                            score_txt = f" Slot score {best_cand['total_score']}/100." if best_cand else ""
                            explanation = self._build_slot_explanation(
                                confirmed_method=confirmed_method,
                                method_ref=method_ref,
                                cycle_group_id=cycle_group_id,
                                cycle_plan=cycle_plan,
                                cycle_info=cyc,
                                soak_info=soak_info,
                                score_info=best_cand,
                                alternatives=alt_cands,
                                hourly_available=bool(day_hourly),
                                restriction_note=restriction_note,
                                missing_data=common_missing,
                                forecast=forecast,
                            )

                            scheduled_slots.append({
                                "slot_id": f"SLOT-{date_str}-{c_index:02d}",
                                "date": date_str,
                                "day_name": day_name,
                                "shift": shift_name,
                                "window": window_str,
                                "start_time": start_time_str,
                                "end_time": end_time_str,
                                "scheduled_time": scheduled_iso,
                                "duration_minutes": c_dur,
                                "status": "RECOMMENDED",
                                "priority": priority,
                                "forecast_rainfall_mm": round(rain_mm, 1),
                                "rain_probability_pct": round(rain_prob, 1),
                                "requires_confirmation": True,
                                "target_depth_mm": c_gross_mm,
                                "target_volume_liters": c_vol,
                                "runtime_hours": round(c_dur / 60.0, 2),
                                "runtime_formatted": runtime_fmt,
                                "rain_credit_mm": round(effective_rain_mm, 1),
                                "irrigation_method": confirmed_method,
                                "irrigation_method_confirmed": True,
                                "cycle_group_id": cycle_group_id,
                                "cycle_index": c_index,
                                "total_cycles": c_total,
                                "soak_interval_minutes": soak_info.get("minutes"),
                                "max_cycle_duration_min": field_max_cycle_min,
                                "slot_score": best_cand["total_score"] if best_cand else None,
                                "alternative_slots": explanation["alternative_slots"],
                                "explanation": explanation,
                                "explanation_json": json.dumps(explanation),
                                "forecast_day": forecast,
                                "reason": (
                                    f"{method_label} {cycle_label} ({c_dur}m, {c_vol:,} L): "
                                    f"{'Initial advisory' if day_idx == 0 else 'Projected water-balance need'}.{score_txt}{soak_txt}"
                                ),
                            })
                            total_scheduled_water_liters += c_vol
                            total_scheduled_depth_mm += c_gross_mm
                            applied_irrigation_today_mm += c_net_mm
                else:
                    # Preserve safe baseline scheduling when irrigation method is NOT confirmed yet
                    doses = [min(max_single_dose, need_depth)]
                    if need_depth > max_single_dose:
                        doses.append(min(max_single_dose, need_depth - doses[0]))
                    dawn_start = self.scheduling_windows["dawn"][0]
                    dusk_start = self.scheduling_windows["dusk"][0]
                    shifts = [
                        (
                            "Dawn Shift (Morning)",
                            f"{dawn_start // 60:02d}:{dawn_start % 60:02d}",
                            f"{dawn_start // 60:02d}:{dawn_start % 60:02d}",
                        ),
                        (
                            "Dusk Shift (Evening)",
                            f"{dusk_start // 60:02d}:{dusk_start % 60:02d}",
                            f"{dusk_start // 60:02d}:{dusk_start % 60:02d}",
                        ),
                    ]
                    unconfirmed_missing = self._collect_missing_data(
                        field_info, None, hourly_weather_available, flow_rate
                    )

                    for dose_idx, dose_mm in enumerate(doses):
                        shift_name, start_time_str, _ = shifts[dose_idx]
                        gross_dose_mm = dose_mm / efficiency_fraction
                        if day_idx == 0 and recommended_volume_liters is not None and rec_depth_mm > 0:
                            net_dose_volume = (
                                recommended_volume_liters
                                * (need_depth / rec_depth_mm)
                                * (dose_mm / need_depth)
                            )
                            slot_vol_liters = round(net_dose_volume / efficiency_fraction)
                        else:
                            slot_vol_liters = round(gross_dose_mm * area_acres * 4046.86)
                        total_required_water_liters += slot_vol_liters
                        unconfirmed_explanation = {
                            "mode": "BASELINE_METHOD_UNCONFIRMED",
                            "irrigation_method": None,
                            "irrigation_method_confirmed": False,
                            "method_confirmation_required": True,
                            "cycle_group_id": cycle_group_id,
                            "cycle_index": dose_idx + 1,
                            "total_cycles": len(doses),
                            "soak_interval_minutes": None,
                            "soak_status": "UNAVAILABLE",
                            "soak_reason": "Confirm field irrigation method before computing method-specific cycles and absorption intervals.",
                            "hourly_weather_available": hourly_weather_available,
                            "missing_data": unconfirmed_missing,
                            "limitations": [
                                "Field irrigation method is not confirmed; baseline Dawn/Dusk schedule used without assuming installed hardware."
                            ],
                        }
                        if flow_rate is None:
                            scheduled_slots.append({
                                "slot_id": f"SLOT-{date_str}-{dose_idx+1:02d}",
                                "date": date_str,
                                "day_name": day_name,
                                "shift": shift_name,
                                "status": "FLOW_RATE_REQUIRED",
                                "priority": priority,
                                "forecast_rainfall_mm": round(rain_mm, 1),
                                "rain_probability_pct": round(rain_prob, 1),
                                "requires_confirmation": False,
                                "target_depth_mm": gross_dose_mm,
                                "target_volume_liters": slot_vol_liters,
                                "rain_credit_mm": round(effective_rain_mm, 1),
                                "irrigation_method": None,
                                "irrigation_method_confirmed": False,
                                "cycle_group_id": cycle_group_id,
                                "cycle_index": dose_idx + 1,
                                "total_cycles": len(doses),
                                "soak_interval_minutes": None,
                                "explanation": unconfirmed_explanation,
                                "explanation_json": json.dumps(unconfirmed_explanation),
                                "reason": (
                                    "Water requirement calculated; enter a measured field flow rate "
                                    "to calculate runtime and schedule this irrigation."
                                ),
                            })
                            applied_irrigation_today_mm += dose_mm
                            continue

                        runtime_minutes = calculate_pump_runtime_minutes(slot_vol_liters, flow_rate)
                        if runtime_minutes is None:
                            raise ValueError("A measured flow rate is required to calculate pump runtime.")
                        total_mins = int(round(runtime_minutes))
                        runtime_hrs = total_mins / 60
                        runtime_fmt = format_pump_runtime(runtime_minutes)

                        st_hr, st_mn = map(int, start_time_str.split(":"))
                        end_dt = day_date.replace(hour=st_hr, minute=st_mn, second=0, microsecond=0) + timedelta(minutes=total_mins)
                        end_time_str = end_dt.strftime("%H:%M")

                        scheduled_slots.append({
                            "slot_id": f"SLOT-{date_str}-{dose_idx+1:02d}",
                            "date": date_str,
                            "day_name": day_name,
                            "shift": shift_name,
                            "window": f"{start_time_str} - {end_time_str}",
                            "start_time": start_time_str,
                            "end_time": end_time_str,
                            "status": "RECOMMENDED",
                            "priority": priority,
                            "forecast_rainfall_mm": round(rain_mm, 1),
                            "rain_probability_pct": round(rain_prob, 1),
                            "requires_confirmation": True,
                            "target_depth_mm": gross_dose_mm,
                            "target_volume_liters": slot_vol_liters,
                            "runtime_hours": round(runtime_hrs, 2),
                            "runtime_formatted": runtime_fmt,
                            "rain_credit_mm": round(effective_rain_mm, 1),
                            "irrigation_method": None,
                            "irrigation_method_confirmed": False,
                            "cycle_group_id": cycle_group_id,
                            "cycle_index": dose_idx + 1,
                            "total_cycles": len(doses),
                            "soak_interval_minutes": None,
                            "explanation": unconfirmed_explanation,
                            "explanation_json": json.dumps(unconfirmed_explanation),
                            "reason": f"{'Initial rule-based advisory' if day_idx == 0 else 'Mid-cycle soil-water balance trigger'} with off-peak timing (confirm irrigation method to enable adaptive cycle splitting)."
                        })
                        total_scheduled_water_liters += slot_vol_liters
                        total_scheduled_depth_mm += gross_dose_mm
                        applied_irrigation_today_mm += dose_mm
            else:
                scheduled_slots.append({
                    "slot_id": f"SLOT-{date_str}-STANDBY",
                    "date": date_str,
                    "day_name": day_name,
                    "shift": "Rest Period",
                    "window": "None Required",
                    "status": "ADEQUATE_MOISTURE",
                    "priority": "LOW",
                    "forecast_rainfall_mm": round(rain_mm, 1),
                    "rain_probability_pct": round(rain_prob, 1),
                    "target_depth_mm": 0.0,
                    "target_volume_liters": 0,
                    "runtime_hours": 0.0,
                    "runtime_formatted": "0m",
                    "rain_credit_mm": round(effective_rain_mm, 1),
                    "reason": "Root zone moisture is within safe vegetative buffer. No pumping required."
                })

            # Update dynamic soil moisture state for next day
            net_water_gain_mm = effective_rain_mm + applied_irrigation_today_mm
            daily_loss_mm = daily_etc_mm * (
                self.hot_et_multiplier if temp_max > self.hot_temperature_c else 1.0
            )
            vwc_delta = (net_water_gain_mm - daily_loss_mm) / (10.0 * root_depth)
            simulated_vwc = max(wp - 2.0, min(fc + 3.0, simulated_vwc + vwc_delta))

            moisture_trajectory.append({
                "date": date_str,
                "day_name": day_name,
                "projected_vwc_pct": round(simulated_vwc, 1),
                "etc_loss_mm": round(daily_loss_mm, 1),
                "irrigation_applied_mm": round(applied_irrigation_today_mm, 1),
                "rain_received_mm": round(rain_mm, 1),
                "soil_status": "Optimal" if simulated_vwc >= (wp + 0.4 * awc) else ("Moderate Stress" if simulated_vwc >= wp else "Wilting Risk")
            })

        # Calculate Water Efficiency & Energy Metrics
        pump_total_runtime_hours = sum(s["runtime_hours"] for s in scheduled_slots if s["status"] == "RECOMMENDED")
        power_rating_kw = field_info.get("pump_power_kw")
        tariff_inr_per_kwh = field_info.get("energy_tariff_inr_per_kwh")
        energy_kwh = pump_total_runtime_hours * float(power_rating_kw) if power_rating_kw else None
        energy_cost_inr = energy_kwh * float(tariff_inr_per_kwh) if energy_kwh is not None and tariff_inr_per_kwh else None

        return {
            "optimization_metadata": {
                "generated_at": datetime.now().isoformat(),
                "optimizer_version": "v2.5-VerifiedHorizon",
                "horizon_hours": horizon_hours,
                "field_id": field_id,
                "field_name": field_name,
                "crop_type": crop_type,
                "soil_type": soil_type,
                "area_acres": area_acres,
                "flow_rate_liters_per_min": flow_rate,
                "flow_rate_origin": field_info.get("flow_rate_origin"),
                "requires_measured_flow_rate": flow_rate is None,
                "irrigation_method": confirmed_method,
                "irrigation_method_confirmed": bool(confirmed_method),
                "irrigation_method_recommendation": field_info.get("irrigation_method_recommendation"),
                "method_confirmation_required": confirmed_method is None,
                "max_cycle_duration_min": field_max_cycle_min,
                "hourly_weather_available": hourly_weather_available,
                "missing_data": self._collect_missing_data(
                    field_info, confirmed_method, hourly_weather_available, flow_rate
                ),
                "irrigation_efficiency_pct": efficiency_pct,
                "forecast_source": field_info.get("forecast_source"),
                "data_origin": field_info.get("data_origin"),
                "weather_context": {
                    "humidity_pct": field_info.get("humidity_pct"),
                    "wind_speed_kmh": field_info.get("wind_speed_kmh"),
                    "past_24h_rainfall_mm": field_info.get("past_24h_rainfall_mm"),
                },
                "missing_weather_inputs": [
                    key for key in ("past_24h_rainfall_mm", "humidity_pct", "wind_speed_kmh")
                    if field_info.get(key) is None
                ],
                "priority_thresholds_available_water_fraction": {
                    "critical_max": self.priority_thresholds["critical"],
                    "high_max": self.priority_thresholds["high"],
                    "medium_max": self.priority_thresholds["medium"],
                },
                "configured_constraints": {
                    "rain_credit_min_mm": self.rain_credit_min_mm,
                    "rain_credit_min_probability_pct": self.rain_credit_min_probability_pct,
                    "effective_rain_factor": self.effective_rain_factor,
                    "max_single_dose_ksat_factor": self.max_single_dose_factor,
                    "application_efficiency_pct_default": self.application_efficiency_pct,
                    "management_depletion_fraction": self.management_depletion_fraction,
                    "hot_temperature_c": self.hot_temperature_c,
                    "hot_et_multiplier": self.hot_et_multiplier,
                    "max_cycle_duration_min": field_max_cycle_min,
                    "min_soak_interval_min": self.min_soak_interval_min,
                    "max_soak_interval_min": self.max_soak_interval_min,
                    "scheduling_windows": {
                        name: [
                            f"{minute // 60:02d}:{minute % 60:02d}"
                            for minute in window
                        ]
                        for name, window in self.scheduling_windows.items()
                    },
                },
                "irrigation_system": confirmed_method or field_info.get("irrigation_type"),
            },
            "summary_metrics": {
                "total_weekly_water_liters": total_scheduled_water_liters,
                "total_horizon_water_liters": total_scheduled_water_liters,
                "total_required_water_liters": total_required_water_liters,
                "total_weekly_depth_mm": round(total_scheduled_depth_mm, 1),
                "estimated_rain_offset_liters": total_rain_saved_liters,
                "total_pump_runtime_hours": round(pump_total_runtime_hours, 2),
                "total_pump_runtime_minutes": sum(
                    int(round(s.get("duration_minutes") or (s.get("runtime_hours", 0) * 60)))
                    for s in scheduled_slots
                    if s["status"] == "RECOMMENDED"
                ),
                "total_cycles": sum(1 for s in scheduled_slots if s["status"] == "RECOMMENDED"),
                "estimated_power_kwh": round(energy_kwh, 1) if energy_kwh is not None else None,
                "estimated_energy_cost_inr": round(energy_cost_inr, 2) if energy_cost_inr is not None else None,
                "evaporative_efficiency_score_pct": None,
                "evaporation_losses_avoided_pct": None,
            },
            "scheduled_slots": scheduled_slots,
            "soil_moisture_trajectory": moisture_trajectory,
            "soil_moisture_7day_trajectory": moisture_trajectory,
            "advisory_only": True,
            "requires_farmer_confirmation": True,
        }

    def optimize_field_schedules(
        self,
        candidates: List[Dict[str, Any]],
        horizon_hours: int,
        water_available_liters: Optional[float] = None,
        existing_schedules: Optional[List[Dict[str, Any]]] = None,
        allow_unbudgeted: bool = False,
    ) -> Dict[str, Any]:
        """Allocate independently calculated field plans against a shared pump and optional verified water budget."""
        water_budget: Optional[float] = None
        if water_available_liters is None:
            if not allow_unbudgeted:
                raise ValueError("A verified available-water quantity is required.")
        else:
            try:
                water_budget = float(water_available_liters)
            except (TypeError, ValueError):
                raise ValueError("A verified available-water quantity is required.")
            if not math.isfinite(water_budget) or water_budget <= 0:
                raise ValueError("Available water must be a positive finite quantity.")

        existing_schedules = existing_schedules or []
        plans = []
        slots = []
        blocked_fields = []
        candidate_context_by_field: Dict[str, Dict[str, Any]] = {}

        for candidate in candidates:
            field_info = candidate["field_info"]
            prediction = candidate["ml_prediction"]
            try:
                plan = self.optimize_field_schedule(
                    field_info=field_info,
                    ml_prediction=prediction,
                    weather_forecast_7d=candidate["weather_forecast"],
                    start_date=candidate.get("start_date"),
                    horizon_hours=horizon_hours,
                )
            except (KeyError, TypeError, ValueError) as error:
                blocked_fields.append({
                    "field_id": field_info.get("field_id"),
                    "field_name": field_info.get("field_name"),
                    "status": "BLOCKED",
                    "reason": str(error),
                })
                continue
            plan["immediate_advisory"] = candidate.get("immediate_advisory")
            plan["prediction_id"] = candidate.get("prediction_id")
            plan["data_origin"] = field_info.get("data_origin")
            projected_moisture_by_date = {
                item["date"]: item["projected_vwc_pct"]
                for item in plan["soil_moisture_trajectory"]
            }
            plans.append(plan)

            fid = str(field_info["field_id"])
            hourly_by_date = self._index_hourly_by_date(
                candidate["weather_forecast"],
                field_info.get("weather_hourly"),
            )
            rain_skipped_dates = {
                s["date"]
                for s in plan["scheduled_slots"]
                if s.get("status") == "RAIN_SKIPPED"
            }
            candidate_context_by_field[fid] = {
                "field_info": field_info,
                "hourly_by_date": hourly_by_date,
                "forecast_by_date": {
                    (day.get("date") or (datetime.strptime(candidate["start_date"], "%Y-%m-%d") + timedelta(days=i)).strftime("%Y-%m-%d") if candidate.get("start_date") else (datetime.now() + timedelta(days=i)).strftime("%Y-%m-%d")): day
                    for i, day in enumerate(candidate["weather_forecast"])
                },
                "rain_skipped_dates": rain_skipped_dates,
                "confirmed_method": plan["optimization_metadata"].get("irrigation_method"),
                "max_cycle_duration_min": plan["optimization_metadata"].get("max_cycle_duration_min"),
            }

            for slot in plan["scheduled_slots"]:
                slot.update({
                    "field_id": field_info["field_id"],
                    "field_name": field_info["field_name"],
                    "prediction_id": candidate.get("prediction_id"),
                    "prediction_action": candidate.get("prediction_action"),
                    "current_soil_moisture_pct": field_info["soil_moisture_pct"],
                    "predicted_soil_moisture_pct": projected_moisture_by_date.get(slot["date"]),
                    "expected_rainfall_mm": slot.get("forecast_rainfall_mm"),
                    "data_origin": field_info.get("data_origin"),
                    "configuration_required": slot.get("status") == "FLOW_RATE_REQUIRED",
                    "flow_rate_snapshot_lpm": (
                        field_info.get("flow_rate_liters_per_min")
                        if str(field_info.get("flow_rate_origin") or "").upper() == "MEASURED"
                        else None
                    ),
                })
                slots.append(slot)

        horizon_start = datetime.now()
        horizon_end = horizon_start + timedelta(hours=horizon_hours)
        occupied = []
        committed_water = 0.0
        for schedule in existing_schedules:
            if str(schedule.get("data_origin", "")).upper() == "DEMO":
                continue
            if str(schedule.get("status", "")).upper() not in {"SCHEDULED", "ACTIVE"}:
                continue
            start = self._parse_schedule_datetime(schedule.get("scheduled_time"))
            duration = self._finite_schedule_value(schedule.get("duration_minutes"))
            if start is None or duration is None or duration <= 0:
                continue
            end = start + timedelta(minutes=duration)
            if start < horizon_end and end > horizon_start:
                occupied.append((start, end))
                volume = self._finite_schedule_value(schedule.get("water_volume_liters"))
                if volume is not None and volume > 0:
                    committed_water += volume

        remaining_water: Optional[float] = (
            max(0.0, water_budget - committed_water) if water_budget is not None else None
        )
        priority_rank = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3}
        recommended_slots = [slot for slot in slots if slot.get("status") == "RECOMMENDED"]
        required_slots = [
            slot for slot in slots
            if slot.get("status") in {"RECOMMENDED", "FLOW_RATE_REQUIRED"}
        ]
        required_field_ids = {slot["field_id"] for slot in required_slots}
        critical_field_ids = {
            slot["field_id"] for slot in required_slots if slot.get("priority") == "CRITICAL"
        }
        recommended_slots.sort(key=lambda slot: (
            slot["date"],
            priority_rank.get(slot.get("priority", "LOW"), 3),
            slot["field_id"],
            int(slot.get("cycle_index") or 1),
            slot.get("slot_id", ""),
        ))

        unresolved_fields = set()
        group_next_earliest: Dict[str, datetime] = {}

        for slot in recommended_slots:
            if slot["field_id"] in unresolved_fields:
                slot["status"] = "DEPENDENCY_UNRESOLVED"
                slot["requires_confirmation"] = False
                slot["reason"] = (
                    f"{slot['reason']} Not allocated: an earlier irrigation for this field "
                    "was not allocated, so its projected moisture trajectory is no longer reliable."
                )
                continue

            volume = float(slot["target_volume_liters"])
            if remaining_water is not None and volume > remaining_water:
                slot["status"] = "WATER_LIMITED"
                slot["requires_confirmation"] = False
                unresolved_fields.add(slot["field_id"])
                slot["reason"] = (
                    f"{slot['reason']} Not allocated: only {remaining_water:.0f} L "
                    "remain in the configured water budget."
                )
                continue

            duration_minutes = int(round(float(slot.get("duration_minutes") or (float(slot["runtime_hours"]) * 60))))
            group_id = slot.get("cycle_group_id") or f"{slot['field_id']}:{slot['date']}"
            ctx = candidate_context_by_field.get(str(slot["field_id"]), {})
            confirmed_method = ctx.get("confirmed_method")
            earliest_for_slot = max(horizon_start, group_next_earliest.get(group_id, horizon_start))

            if confirmed_method:
                allocation_result = self._allocate_scored_cycle_slot(
                    slot=slot,
                    duration_minutes=duration_minutes,
                    occupied=occupied,
                    earliest_time=earliest_for_slot,
                    horizon_end=horizon_end,
                    field_ctx=ctx,
                )
                if allocation_result is None:
                    slot["status"] = "RESOURCE_CONFLICT"
                    slot["requires_confirmation"] = False
                    unresolved_fields.add(slot["field_id"])
                    slot["reason"] = (
                        f"{slot['reason']} No non-conflicting permitted window "
                        "can fit this cycle duration and absorption interval."
                    )
                    slot.pop("forecast_day", None)
                    continue

                best_cand, alt_cands, restriction_note = allocation_result
                start = best_cand["start"]
                end = best_cand["end"]
                shift = best_cand["shift"]
                slot["date"] = start.strftime("%Y-%m-%d")
                slot["day_name"] = start.strftime("%A")

                # Update explanation JSON & human summary with final allocated slot score and alternatives
                if isinstance(slot.get("explanation"), dict):
                    expl = dict(slot["explanation"])
                    expl["selected_slot_score"] = best_cand["total_score"]
                    expl["score_breakdown"] = best_cand["score_breakdown"]
                    expl["effective_temp_c"] = best_cand.get("effective_temp_c")
                    expl["effective_wind_kmh"] = best_cand.get("effective_wind_kmh")
                    expl["hourly_weather_available"] = bool(best_cand.get("hourly_weather_used"))
                    if restriction_note:
                        expl["operating_restriction_note"] = restriction_note
                    expl["alternative_slots"] = [
                        {
                            "start_time": alt["start"].strftime("%H:%M"),
                            "end_time": alt["end"].strftime("%H:%M"),
                            "date": alt["start"].strftime("%Y-%m-%d"),
                            "shift": alt["shift"],
                            "score": alt["total_score"],
                        }
                        for alt in alt_cands
                    ]
                    slot["explanation"] = expl
                    slot["alternative_slots"] = expl["alternative_slots"]
                    slot["slot_score"] = best_cand["total_score"]
                    slot["explanation_json"] = json.dumps(expl)
            else:
                legacy_alloc = self._allocate_slot(
                    slot, duration_minutes, occupied, earliest_for_slot, horizon_end
                )
                if legacy_alloc is None:
                    slot["status"] = "RESOURCE_CONFLICT"
                    slot["requires_confirmation"] = False
                    unresolved_fields.add(slot["field_id"])
                    slot["reason"] = (
                        f"{slot['reason']} No non-conflicting low-evaporation window "
                        "can fit this duration."
                    )
                    slot.pop("forecast_day", None)
                    continue
                start, end, shift = legacy_alloc

            slot.pop("forecast_day", None)
            occupied.append((start, end))
            soak_minutes = slot.get("soak_interval_minutes")
            group_next_earliest[group_id] = end + timedelta(
                minutes=int(soak_minutes) if isinstance(soak_minutes, (int, float)) and soak_minutes > 0 else 0
            )
            slot["start_time"] = start.strftime("%H:%M")
            slot["end_time"] = end.strftime("%H:%M")
            slot["window"] = f"{slot['start_time']} - {slot['end_time']}"
            slot["shift"] = shift
            slot["scheduled_time"] = start.isoformat()
            slot["duration_minutes"] = duration_minutes
            if remaining_water is not None:
                remaining_water -= volume

        for slot in slots:
            slot.pop("forecast_day", None)

        scheduled_slots = sorted(slots, key=lambda slot: (
            slot["date"],
            slot.get("start_time", "99:99"),
            slot["field_id"],
            int(slot.get("cycle_index") or 1),
            slot.get("slot_id", ""),
        ))
        planned_slots = [slot for slot in scheduled_slots if slot.get("status") == "RECOMMENDED"]
        configuration_required_fields = []
        method_confirmation_required_fields = []
        for plan in plans:
            meta = plan["optimization_metadata"]
            flow_rate_required_slots = [
                slot for slot in plan["scheduled_slots"]
                if slot.get("status") == "FLOW_RATE_REQUIRED"
            ]
            if flow_rate_required_slots:
                configuration_required_fields.append({
                    "field_id": meta["field_id"],
                    "field_name": meta["field_name"],
                    "status": "CONFIGURATION_REQUIRED",
                    "reason": (
                        f"{len(flow_rate_required_slots)} water requirement(s) were calculated, "
                        "but a measured field flow rate is needed to calculate runtimes or schedule them."
                    ),
                })
            if meta.get("method_confirmation_required"):
                method_confirmation_required_fields.append({
                    "field_id": meta["field_id"],
                    "field_name": meta["field_name"],
                    "status": "METHOD_CONFIRMATION_REQUIRED",
                    "recommended_method": meta.get("irrigation_method_recommendation"),
                    "reason": (
                        "Field irrigation method is not confirmed yet; baseline schedule was used "
                        "without assuming an irrigation system. Confirm method in My Fields to enable "
                        "method-aware adaptive cycle splitting and soak intervals."
                    ),
                })

        return {
            "horizon_hours": horizon_hours,
            "resource_allocation": "single_shared_pump",
            "water_budget_liters": round(water_budget, 1) if water_budget is not None else None,
            "water_budget_status": "VERIFIED" if water_budget is not None else "UNCONFIGURED",
            "committed_water_liters": round(committed_water, 1),
            "remaining_water_liters": round(remaining_water, 1) if remaining_water is not None else None,
            "total_fields_analyzed": len(plans) + len(blocked_fields),
            "fields_requiring_irrigation": len(required_field_ids),
            "critical_fields": len(critical_field_ids),
            "total_planned_water_liters": round(sum(
                float(slot["target_volume_liters"]) for slot in planned_slots
            ), 1),
            "total_required_water_liters": round(sum(
                float(plan["summary_metrics"]["total_required_water_liters"])
                for plan in plans
            ), 1),
            "plans": plans,
            "blocked_fields": blocked_fields,
            "configuration_required_fields": configuration_required_fields,
            "method_confirmation_required_fields": method_confirmation_required_fields,
            "scheduled_slots": scheduled_slots,
            "advisory_only": True,
            "requires_farmer_confirmation": True,
        }

    @staticmethod
    def _index_hourly_by_date(
        weather_forecast_7d: List[Dict[str, Any]],
        explicit_hourly: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, List[Dict[str, Any]]]:
        indexed: Dict[str, List[Dict[str, Any]]] = {}
        for day in weather_forecast_7d or []:
            day_date = day.get("date")
            day_hourly = day.get("hourly")
            if isinstance(day_date, str) and isinstance(day_hourly, list) and day_hourly:
                indexed[day_date] = day_hourly
        if isinstance(explicit_hourly, list):
            for point in explicit_hourly:
                ts = point.get("time") or point.get("timestamp")
                if isinstance(ts, str) and len(ts) >= 10:
                    indexed.setdefault(ts[:10], []).append(point)
        return indexed

    @staticmethod
    def _collect_missing_data(
        field_info: Dict[str, Any],
        confirmed_method: Optional[str],
        hourly_available: bool,
        flow_rate: Optional[float],
    ) -> List[str]:
        missing: List[str] = []
        if not confirmed_method:
            missing.append("Confirmed irrigation method not recorded for this field.")
        if flow_rate is None:
            missing.append("Measured pump discharge rate unavailable.")
        if (
            field_info.get("measured_infiltration_mm_hr") is None
            and field_info.get("configured_soak_interval_min") is None
        ):
            missing.append(
                "Site-measured soil infiltration rate unavailable; absorption interval marked UNAVAILABLE without heuristic texture fallback."
            )
        if not hourly_available:
            missing.append(
                "Hourly weather forecast unavailable; candidate windows evaluated from daily forecast and current weather."
            )
        if field_info.get("wind_speed_kmh") is None and not hourly_available:
            missing.append("Window wind speed unavailable; neutral wind weighting used.")
        return missing

    @staticmethod
    def _build_slot_explanation(
        confirmed_method: Optional[str],
        method_ref: Optional[Dict[str, Any]],
        cycle_group_id: str,
        cycle_plan: Dict[str, Any],
        cycle_info: Dict[str, Any],
        soak_info: Optional[Dict[str, Any]],
        score_info: Optional[Dict[str, Any]],
        alternatives: List[Dict[str, Any]],
        hourly_available: bool,
        restriction_note: Optional[str],
        missing_data: List[str],
        forecast: Dict[str, Any],
    ) -> Dict[str, Any]:
        eff_ref = (method_ref or {}).get("water_use_efficiency_reference") or {}
        limitations = [
            "Reference water-use efficiency (FAO Annex I) is NOT treated as measured field efficiency.",
        ]
        if soak_info and soak_info.get("limitations"):
            limitations.extend(soak_info["limitations"])
        if confirmed_method in ("sprinkler", "micro_sprinkler"):
            limitations.append(
                "Published wind cutoff speed (km/h) is unavailable in reference tables; qualitative wind sensitivity applied."
            )
        return {
            "mode": "ADAPTIVE_PHASE_2C",
            "irrigation_method": confirmed_method,
            "irrigation_method_label": (method_ref or {}).get("display_name") or confirmed_method,
            "irrigation_method_confirmed": bool(confirmed_method),
            "published_efficiency_reference_pct": eff_ref.get("indicative_value_pct"),
            "published_efficiency_note": (
                "Published FAO reference only (is_field_measurement=False); scheduling uses measured flow rate and predicted demand."
            ),
            "cycle_group_id": cycle_group_id,
            "cycle_index": cycle_info.get("cycle_index", 1),
            "total_cycles": cycle_info.get("total_cycles", 1),
            "max_cycle_duration_min": cycle_plan.get("max_cycle_duration_min"),
            "split_reason": cycle_plan.get("split_reason"),
            "absorption_interval": soak_info,
            "selected_slot_score": score_info["total_score"] if score_info else None,
            "score_breakdown": score_info["score_breakdown"] if score_info else None,
            "effective_temp_c": score_info.get("effective_temp_c") if score_info else None,
            "effective_wind_kmh": score_info.get("effective_wind_kmh") if score_info else None,
            "alternative_slots": [
                {
                    "start_time": alt["start"].strftime("%H:%M"),
                    "end_time": alt["end"].strftime("%H:%M"),
                    "date": alt["start"].strftime("%Y-%m-%d"),
                    "shift": alt["shift"],
                    "score": alt["total_score"],
                }
                for alt in alternatives
            ],
            "weather_considerations": {
                "hourly_weather_available": hourly_available,
                "daily_temp_min_c": forecast.get("temp_min_c"),
                "daily_temp_max_c": forecast.get("temp_max_c"),
                "daily_rainfall_mm": forecast.get("rainfall_mm"),
                "daily_rain_probability_pct": forecast.get("rain_probability_pct"),
                "et0_mm_day": forecast.get("et0_mm_day"),
            },
            "operating_restriction_note": restriction_note,
            "missing_data": missing_data,
            "limitations": list(dict.fromkeys(limitations)),
        }

    def _allocate_scored_cycle_slot(
        self,
        slot: Dict[str, Any],
        duration_minutes: int,
        occupied: List[tuple],
        earliest_time: datetime,
        horizon_end: datetime,
        field_ctx: Dict[str, Any],
    ) -> Optional[tuple]:
        if duration_minutes <= 0:
            return None
        field_info = field_ctx.get("field_info", {})
        confirmed_method = field_ctx.get("confirmed_method")
        hourly_by_date = field_ctx.get("hourly_by_date") or {}
        forecast_by_date = field_ctx.get("forecast_by_date") or {}
        rain_skipped_dates = field_ctx.get("rain_skipped_dates") or set()

        base_day = datetime.strptime(slot["date"], "%Y-%m-%d")
        day_cursor = max(base_day, earliest_time.replace(hour=0, minute=0, second=0, microsecond=0))
        end_date_limit = horizon_end.replace(hour=0, minute=0, second=0, microsecond=0)

        while day_cursor <= end_date_limit:
            day_str = day_cursor.strftime("%Y-%m-%d")
            if day_str not in rain_skipped_dates:
                forecast_day = (
                    forecast_by_date.get(day_str)
                    or slot.get("forecast_day")
                    or {
                        "rainfall_mm": slot.get("forecast_rainfall_mm", 0.0),
                        "rain_probability_pct": slot.get("rain_probability_pct", 0.0),
                        "temp_min_c": 20.0,
                        "temp_max_c": 32.0,
                    }
                )
                is_first_horizon_day = day_cursor.date() == earliest_time.date()
                day_earliest = earliest_time if is_first_horizon_day else day_cursor
                best_cand, alt_cands, restriction_note = select_best_scored_candidate(
                    day=day_cursor,
                    duration_minutes=duration_minutes,
                    occupied=occupied,
                    earliest_time=day_earliest,
                    horizon_end=horizon_end,
                    default_windows=self.scheduling_windows,
                    operating_windows=field_info.get("operating_windows"),
                    restricted_windows=field_info.get("restricted_windows"),
                    confirmed_method=confirmed_method,
                    crop_type=str(field_info.get("crop_type") or ""),
                    growth_stage=str(field_info.get("growth_stage") or ""),
                    priority=str(slot.get("priority") or "LOW"),
                    forecast_day=forecast_day,
                    current_wind_kmh=field_info.get("wind_speed_kmh"),
                    hot_temperature_c=self.hot_temperature_c,
                    day_hourly=hourly_by_date.get(day_str),
                    wind_weight_high=self.wind_penalty_weight_high,
                    wind_weight_moderate=self.wind_penalty_weight_moderate,
                )
                if best_cand is not None:
                    return best_cand, alt_cands, restriction_note
            day_cursor += timedelta(days=1)
        return None

    @staticmethod
    def _finite_schedule_value(value: Any) -> Optional[float]:
        try:
            result = float(value)
        except (TypeError, ValueError):
            return None
        return result if math.isfinite(result) else None

    @staticmethod
    def _parse_schedule_datetime(value: Any) -> Optional[datetime]:
        if not isinstance(value, str) or not value.strip():
            return None
        try:
            parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError:
            return None
        if parsed.tzinfo is not None:
            parsed = parsed.astimezone().replace(tzinfo=None)
        return parsed

    def _allocate_slot(
        self,
        slot: Dict[str, Any],
        duration_minutes: int,
        occupied: List[tuple],
        earliest_time: datetime,
        horizon_end: datetime,
    ) -> Optional[tuple]:
        if duration_minutes <= 0:
            return None
        day = datetime.strptime(slot["date"], "%Y-%m-%d")
        dawn_start, dawn_end = self.scheduling_windows["dawn"]
        dusk_start, dusk_end = self.scheduling_windows["dusk"]
        dawn = (
            day.replace(hour=dawn_start // 60, minute=dawn_start % 60),
            day.replace(hour=dawn_end // 60, minute=dawn_end % 60),
            "Dawn Shift (Morning)",
        )
        dusk = (
            day.replace(hour=dusk_start // 60, minute=dusk_start % 60),
            day.replace(hour=dusk_end // 60, minute=dusk_end % 60),
            "Dusk Shift (Evening)",
        )
        windows = [dawn, dusk] if "Dawn" in str(slot.get("shift")) else [dusk, dawn]

        for window_start, window_end, shift in windows:
            candidate_start = max(window_start, earliest_time) if day.date() == earliest_time.date() else window_start
            while candidate_start + timedelta(minutes=duration_minutes) <= min(window_end, horizon_end):
                candidate_end = candidate_start + timedelta(minutes=duration_minutes)
                conflicts = [
                    (start, end) for start, end in occupied
                    if candidate_start < end and candidate_end > start
                ]
                if not conflicts:
                    return candidate_start, candidate_end, shift
                candidate_start = max(end for _, end in conflicts)
        return None

if __name__ == '__main__':
    print("Run the FastAPI service to request a schedule using verified field and forecast data.")
