import json
import os
import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from ml.cycle_planning import (
    calculate_absorption_interval,
    compute_adaptive_cycles,
)
from ml.schedule_optimizer import ScheduleOptimizer


class Phase2CAdaptiveSchedulingTests(unittest.TestCase):
    @staticmethod
    def confirmed_field(
        field_id="field-2c",
        method="drip",
        soil="Loamy",
        crop="Cotton",
        stage="Mid-season",
        flow_rate=100.0,
        flow_origin="MEASURED",
        max_cycle_min=60,
        area_acres=1.0,
    ):
        return {
            "field_id": field_id,
            "field_name": f"Plot {field_id}",
            "crop_type": crop,
            "growth_stage": stage,
            "soil_type": soil,
            "area_acres": area_acres,
            "field_capacity_pct": 28.0,
            "wilting_point_pct": 13.0,
            "soil_moisture_pct": 16.0,
            "flow_rate_liters_per_min": flow_rate,
            "flow_rate_origin": flow_origin,
            "data_origin": "LIVE_INGEST",
            "irrigation_method": method,
            "irrigation_method_confirmed": True,
            "max_cycle_duration_min": max_cycle_min,
        }

    @staticmethod
    def forecast_days(days=2, rain=0.0, prob=0.0, t_min=20.0, t_max=32.0, hourly=None):
        start = datetime.now() + timedelta(days=1)
        items = []
        for idx in range(days):
            d = (start + timedelta(days=idx)).strftime("%Y-%m-%d")
            day_obj = {
                "date": d,
                "rainfall_mm": rain,
                "rain_probability_pct": prob,
                "temp_max_c": t_max,
                "temp_min_c": t_min,
                "et0_mm_day": 0.0,
            }
            if hourly is not None:
                day_obj["hourly"] = hourly(d) if callable(hourly) else hourly
            items.append(day_obj)
        return items

    def test_small_requirement_not_split_unnecessarily(self):
        field = self.confirmed_field(flow_rate=200.0, max_cycle_min=60)
        # 1 mm over 1 acre = 4,047 L -> ~20 min (< 60 min) -> 1 cycle
        days = self.forecast_days(days=1)
        plan = ScheduleOptimizer().optimize_field_schedule(
            field_info=field,
            ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 1.0, "recommended_volume_liters": 4047},
            weather_forecast_7d=days,
            start_date=days[0]["date"],
            horizon_hours=24,
        )
        rec_slots = [s for s in plan["scheduled_slots"] if s["status"] == "RECOMMENDED"]
        self.assertEqual(len(rec_slots), 1)
        self.assertEqual(rec_slots[0]["total_cycles"], 1)
        self.assertIsNone(rec_slots[0]["soak_interval_minutes"])
        self.assertEqual(rec_slots[0]["target_volume_liters"], 4047)

    def test_large_requirement_splits_into_more_than_two_cycles_respecting_max_duration(self):
        field = self.confirmed_field(method="drip", flow_rate=100.0, max_cycle_min=60, area_acres=1.0)
        # 16,500 L at 100 L/min = 165 min -> must split into >= 3 cycles <= 60 min each!
        days = self.forecast_days(days=2)
        plan = ScheduleOptimizer().optimize_field_schedule(
            field_info=field,
            ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 4.08, "recommended_volume_liters": 16500},
            weather_forecast_7d=days,
            start_date=days[0]["date"],
            horizon_hours=48,
        )
        day0_cycles = [s for s in plan["scheduled_slots"] if s["date"] == days[0]["date"] and s["status"] == "RECOMMENDED"]
        self.assertGreaterEqual(len(day0_cycles), 3)
        self.assertTrue(all(s["duration_minutes"] <= 60 for s in day0_cycles))
        self.assertEqual([s["cycle_index"] for s in day0_cycles], list(range(1, len(day0_cycles) + 1)))
        self.assertTrue(all(s["total_cycles"] == len(day0_cycles) for s in day0_cycles))
        self.assertAlmostEqual(sum(s["target_volume_liters"] for s in day0_cycles), 16500, delta=1)

    def test_configurable_max_cycle_duration_via_env_and_field(self):
        with patch.dict(os.environ, {"IRRIGATION_MAX_CYCLE_DURATION_MIN": "30"}):
            opt = ScheduleOptimizer()
            self.assertEqual(opt.max_cycle_duration_min, 30)
            field = self.confirmed_field(flow_rate=100.0, max_cycle_min=None)
            days = self.forecast_days(days=2)
            plan = opt.optimize_field_schedule(
                field_info=field,
                ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 2.2, "recommended_volume_liters": 9000},
                weather_forecast_7d=days,
                start_date=days[0]["date"],
                horizon_hours=48,
            )
        day0_cycles = [s for s in plan["scheduled_slots"] if s["date"] == days[0]["date"] and s["status"] == "RECOMMENDED"]
        self.assertEqual(len(day0_cycles), 3)
        self.assertTrue(all(s["duration_minutes"] <= 30 for s in day0_cycles))

    def test_missing_flow_rate_never_fabricates_duration_for_confirmed_method(self):
        field = self.confirmed_field(method="sprinkler", flow_rate=None, flow_origin="DEMO_ESTIMATE")
        days = self.forecast_days(days=1)
        plan = ScheduleOptimizer().optimize_field_schedule(
            field_info=field,
            ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 4.0, "recommended_volume_liters": 16187},
            weather_forecast_7d=days,
            start_date=days[0]["date"],
            horizon_hours=24,
        )
        slot = plan["scheduled_slots"][0]
        self.assertEqual(slot["status"], "FLOW_RATE_REQUIRED")
        self.assertEqual(slot["irrigation_method"], "sprinkler")
        self.assertNotIn("duration_minutes", slot)
        self.assertEqual(plan["summary_metrics"]["total_required_water_liters"], 16187)

    def test_efficiency_reference_never_replaces_measured_field_efficiency(self):
        # Surface basin_flood has FAO reference 60%, which must NOT silently multiply predicted 10000L to 16667L!
        field = self.confirmed_field(method="basin_flood", crop="Paddy", soil="Clay", flow_rate=250.0, max_cycle_min=60)
        days = self.forecast_days(days=1)
        plan = ScheduleOptimizer().optimize_field_schedule(
            field_info=field,
            ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 2.5, "recommended_volume_liters": 10000},
            weather_forecast_7d=days,
            start_date=days[0]["date"],
            horizon_hours=24,
        )
        self.assertEqual(plan["summary_metrics"]["total_required_water_liters"], 10000)
        expl = json.loads(plan["scheduled_slots"][0]["explanation_json"])
        self.assertEqual(expl["published_efficiency_reference_pct"], 60)
        self.assertIn("NOT treated as measured field efficiency", " ".join(expl["limitations"]))

        # When operator explicitly sets field-measured irrigation_efficiency_pct = 80%,
        # depth cap converts dimensionally cleanly and cycles sum exactly to gross volume: 12,500 L.
        eff_field = self.confirmed_field(method="sprinkler", crop="Wheat", soil="Loamy", flow_rate=100.0, max_cycle_min=60)
        eff_field["irrigation_efficiency_pct"] = 80.0
        eff_plan = ScheduleOptimizer().optimize_field_schedule(
            field_info=eff_field,
            ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 2.471, "recommended_volume_liters": 10000},
            weather_forecast_7d=days,
            start_date=days[0]["date"],
            horizon_hours=24,
        )
        eff_cycles = [s for s in eff_plan["scheduled_slots"] if s["status"] == "RECOMMENDED"]
        self.assertEqual(eff_plan["summary_metrics"]["total_required_water_liters"], 12500)
        self.assertEqual(sum(s["target_volume_liters"] for s in eff_cycles), 12500)
        self.assertTrue(all(s["duration_minutes"] <= 60 for s in eff_cycles))

    def test_absorption_interval_honesty_measured_vs_unavailable(self):
        # Without site-measured infiltration or operator configuration, NEVER guess a numeric heuristic interval
        unmeasured = calculate_absorption_interval(
            confirmed_method="drip",
            soil_type="Clay",
            soil_props={"ksat_mm_hr": 2.5},
            crop_type="Cotton",
            growth_stage="Mid-season",
            cycle_depth_mm=5.0,
            cycle_duration_min=45,
            field_info={},
        )
        self.assertIsNone(unmeasured["minutes"])
        self.assertEqual(unmeasured["status"], "UNAVAILABLE")
        self.assertEqual(unmeasured["basis"], "SITE_INFILTRATION_REQUIRED")
        self.assertIsNone(unmeasured["is_estimate"])
        self.assertTrue(len(unmeasured["required_measurements"]) >= 1)

        # Operator-configured interval is respected cleanly
        configured = calculate_absorption_interval(
            confirmed_method="furrow",
            soil_type="Clay",
            soil_props={"ksat_mm_hr": 2.5},
            crop_type="Cotton",
            growth_stage="Mid-season",
            cycle_depth_mm=5.0,
            cycle_duration_min=45,
            field_info={"configured_soak_interval_min": 45},
        )
        self.assertEqual(configured["minutes"], 45)
        self.assertEqual(configured["status"], "CONFIGURED_FIELD_INTERVAL")
        self.assertFalse(configured["is_estimate"])

        # Site-measured infiltration computes physical (cycle_depth_mm / measured_infiltration_mm_hr) * 60
        measured = calculate_absorption_interval(
            confirmed_method="sprinkler",
            soil_type="Loamy",
            soil_props={"ksat_mm_hr": 10.0},
            crop_type="Wheat",
            growth_stage="Mid-season",
            cycle_depth_mm=6.0,
            cycle_duration_min=45,
            field_info={"measured_infiltration_mm_hr": 8.0},
        )
        self.assertFalse(measured["is_estimate"])
        self.assertEqual(measured["basis"], "SITE_MEASURED_INFILTRATION")
        self.assertEqual(measured["minutes"], 45)

    def test_hourly_weather_and_method_aware_wind_scoring(self):
        # Windy warm Dawn (06:00-10:00) vs calm cool Dusk (17:00-21:00)
        def make_hourly(d):
            rows = []
            for h in range(24):
                is_dawn = 5 <= h <= 10
                is_dusk = 16 <= h <= 21
                rows.append({
                    "time": f"{d}T{h:02d}:00:00",
                    "temp_c": 31.0 if is_dawn else (21.0 if is_dusk else 36.0),
                    "wind_speed_kmh": 26.0 if is_dawn else (4.0 if is_dusk else 18.0),
                    "rain_probability_pct": 10.0,
                    "solar_radiation_wm2": 450.0 if is_dawn else (40.0 if is_dusk else 800.0),
                })
            return rows

        days = self.forecast_days(days=2, hourly=make_hourly)
        sprinkler_field = self.confirmed_field(method="sprinkler", crop="Wheat", flow_rate=100.0, max_cycle_min=60)
        cand = {
            "field_info": sprinkler_field,
            "ml_prediction": {"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 1.0, "recommended_volume_liters": 4000},
            "weather_forecast": days,
            "start_date": days[0]["date"],
            "prediction_id": "pred-wind",
            "prediction_action": "IRRIGATE_FULL",
        }
        plan = ScheduleOptimizer().optimize_field_schedules([cand], horizon_hours=48, allow_unbudgeted=True)
        rec = [s for s in plan["scheduled_slots"] if s["status"] == "RECOMMENDED"][0]
        # Sprinkler should select calm Dusk over windy warm Dawn, with zero hardcoded cutoff thresholds
        self.assertIn("Dusk", rec["shift"])
        expl = json.loads(rec["explanation_json"])
        self.assertTrue(expl["hourly_weather_available"])
        self.assertGreaterEqual(len(expl["alternative_slots"]), 1)
        self.assertIn("no published cutoff", expl["score_breakdown"]["method_wind_sensitivity"]["detail"])

        # Verify drip has 0 wind penalty even when wind is 26 km/h
        drip_field = self.confirmed_field(method="drip", crop="Wheat", flow_rate=100.0, max_cycle_min=60)
        cand_drip = dict(cand, field_info=drip_field)
        drip_plan = ScheduleOptimizer().optimize_field_schedules([cand_drip], horizon_hours=48, allow_unbudgeted=True)
        drip_rec = [s for s in drip_plan["scheduled_slots"] if s["status"] == "RECOMMENDED"][0]
        drip_expl = json.loads(drip_rec["explanation_json"])
        self.assertEqual(drip_expl["score_breakdown"]["method_wind_sensitivity"]["score"], 25.0)

        # Verify configurable wind preference weights affect scoring cleanly
        with patch.dict(os.environ, {"IRRIGATION_WIND_PENALTY_WEIGHT_HIGH": "0.8"}):
            opt_cfg = ScheduleOptimizer()
            self.assertEqual(opt_cfg.wind_penalty_weight_high, 0.8)

    def test_missing_hourly_fallback_rain_skip_restrictions_and_sequential_cycles(self):
        days = self.forecast_days(days=2, rain=0.0, prob=0.0, hourly=None)
        field = self.confirmed_field(method="furrow", soil="Clay Loam", flow_rate=100.0, max_cycle_min=45)
        field["measured_infiltration_mm_hr"] = 4.0  # Physical measurement supplied -> verifiable soak interval
        field["restricted_windows"] = [{"start": "05:30", "end": "07:00"}]
        cand = {
            "field_info": field,
            "ml_prediction": {"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 3.0, "recommended_volume_liters": 12000},
            "weather_forecast": days,
            "start_date": days[0]["date"],
            "prediction_id": "pred-seq",
            "prediction_action": "IRRIGATE_FULL",
        }
        plan = ScheduleOptimizer().optimize_field_schedules([cand], horizon_hours=48, allow_unbudgeted=True)
        day0_group = f"cg-{field['field_id']}-{days[0]['date']}"
        cycles = sorted(
            [
                s for s in plan["scheduled_slots"]
                if s["status"] == "RECOMMENDED" and s.get("cycle_group_id") == day0_group
            ],
            key=lambda x: x["cycle_index"],
        )
        self.assertGreaterEqual(len(cycles), 3)
        first_start = datetime.fromisoformat(cycles[0]["scheduled_time"])
        self.assertGreaterEqual(first_start.hour, 7)

        for idx in range(len(cycles) - 1):
            curr = cycles[idx]
            nxt = cycles[idx + 1]
            curr_end = datetime.fromisoformat(curr["scheduled_time"]) + timedelta(minutes=curr["duration_minutes"])
            soak = curr["soak_interval_minutes"] or 0
            self.assertGreater(soak, 0)
            nxt_start = datetime.fromisoformat(nxt["scheduled_time"])
            self.assertGreaterEqual(nxt_start, curr_end + timedelta(minutes=soak))

        expl0 = json.loads(cycles[0]["explanation_json"])
        self.assertFalse(expl0["hourly_weather_available"])
        self.assertTrue(any("Hourly weather forecast unavailable" in m for m in expl0["missing_data"]))

        # When infiltration is missing, cycles still sequence sequentially without falling back to 0 or fake soak
        unmeasured_field = self.confirmed_field(method="furrow", soil="Clay Loam", flow_rate=100.0, max_cycle_min=45)
        cand_unmeasured = dict(cand, field_info=unmeasured_field)
        unm_plan = ScheduleOptimizer().optimize_field_schedules([cand_unmeasured], horizon_hours=48, allow_unbudgeted=True)
        unm_cycles = sorted(
            [s for s in unm_plan["scheduled_slots"] if s["status"] == "RECOMMENDED" and s.get("cycle_group_id") == day0_group],
            key=lambda x: x["cycle_index"],
        )
        self.assertGreaterEqual(len(unm_cycles), 3)
        self.assertIsNone(unm_cycles[0]["soak_interval_minutes"])
        self.assertEqual(json.loads(unm_cycles[0]["explanation_json"])["absorption_interval"]["status"], "UNAVAILABLE")

        # Rain skip still holds
        rain_days = self.forecast_days(days=1, rain=12.0, prob=90.0)
        rain_plan = ScheduleOptimizer().optimize_field_schedule(
            field_info=field,
            ml_prediction={"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 3.0, "recommended_volume_liters": 12000},
            weather_forecast_7d=rain_days,
            start_date=rain_days[0]["date"],
            horizon_hours=24,
        )
        self.assertEqual(rain_plan["scheduled_slots"][0]["status"], "RAIN_SKIPPED")

    def test_unconfirmed_method_never_assumes_hardware_and_flags_confirmation(self):
        days = self.forecast_days(days=2)
        unconfirmed = self.confirmed_field()
        unconfirmed["irrigation_method"] = None
        unconfirmed["irrigation_method_confirmed"] = False
        cand = {
            "field_info": unconfirmed,
            "ml_prediction": {"recommended_action": "IRRIGATE_FULL", "recommended_depth_mm": 2.0, "recommended_volume_liters": 8000},
            "weather_forecast": days,
            "start_date": days[0]["date"],
            "prediction_id": "pred-unconf",
            "prediction_action": "IRRIGATE_FULL",
        }
        plan = ScheduleOptimizer().optimize_field_schedules([cand], horizon_hours=48, allow_unbudgeted=True)
        self.assertEqual(len(plan["method_confirmation_required_fields"]), 1)
        self.assertIsNone(plan["scheduled_slots"][0]["irrigation_method"])
        expl = json.loads(plan["scheduled_slots"][0]["explanation_json"])
        self.assertTrue(expl["method_confirmation_required"])


if __name__ == "__main__":
    unittest.main()
