import unittest
from datetime import datetime, timedelta
from unittest.mock import patch

from ml.schedule_optimizer import ScheduleOptimizer


class ScheduleOptimizerTests(unittest.TestCase):
    @staticmethod
    def field(field_id, moisture=22):
        return {
            "field_id": field_id,
            "field_name": field_id,
            "crop_type": "Cotton",
            "growth_stage": "Development",
            "soil_type": "Clay Loam",
            "area_acres": 1,
            "field_capacity_pct": 34,
            "wilting_point_pct": 18,
            "soil_moisture_pct": moisture,
            "flow_rate_liters_per_min": 50,
            "flow_rate_origin": "MEASURED",
            "data_origin": "LIVE_INGEST",
        }

    @staticmethod
    def forecast(rain=0, probability=0):
        return [{
            "rainfall_mm": rain,
            "rain_probability_pct": probability,
            "temp_max_c": 32,
            "temp_min_c": 20,
            "et0_mm_day": 0,
        }]

    def candidate(self, field_id):
        field = self.field(field_id)
        return {
            "field_info": field,
            "ml_prediction": {"recommended_action": "IRRIGATE", "recommended_depth_mm": 2},
            "weather_forecast": self.forecast(),
            "prediction_id": f"prediction-{field_id}",
            "prediction_action": "IRRIGATE_FULL",
        }

    def test_horizon_priority_and_prediction_link_are_preserved(self):
        field = self.field("field-a")
        plan = ScheduleOptimizer().optimize_field_schedule(
            field,
            {"recommended_action": "IRRIGATE", "recommended_depth_mm": 2},
            self.forecast() * 2,
            start_date=(datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d"),
            horizon_hours=48,
        )

        self.assertEqual(plan["optimization_metadata"]["horizon_hours"], 48)
        self.assertEqual(len(plan["soil_moisture_7day_trajectory"]), 2)
        self.assertEqual(plan["scheduled_slots"][0]["priority"], "HIGH")

    def test_24_hour_horizon_uses_all_forecast_dates(self):
        class FixedDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                return cls(2025, 1, 1, 21, 0)

        with patch("ml.schedule_optimizer.datetime", FixedDateTime):
            with self.assertRaisesRegex(ValueError, "2-day forecast"):
                ScheduleOptimizer().optimize_field_schedule(
                    self.field("field-short-forecast"),
                    {"recommended_action": "IRRIGATE", "recommended_depth_mm": 2},
                    self.forecast(),
                    horizon_hours=24,
                )

            plan = ScheduleOptimizer().optimize_field_schedule(
                self.field("field-full-forecast"),
                {"recommended_action": "IRRIGATE", "recommended_depth_mm": 2},
                self.forecast() * 2,
                horizon_hours=24,
            )

        self.assertEqual(len(plan["soil_moisture_trajectory"]), 2)

    def test_shared_pump_serializes_fields_without_overlapping_windows(self):
        start_date = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d")
        candidates = [self.candidate(f"field-{index}") for index in range(3)]
        for candidate in candidates:
            candidate["start_date"] = start_date
            candidate["weather_forecast"] = self.forecast() * 2

        plan = ScheduleOptimizer().optimize_field_schedules(
            candidates=candidates,
            horizon_hours=48,
            water_available_liters=100000,
        )

        recommended = [slot for slot in plan["scheduled_slots"] if slot["status"] == "RECOMMENDED"]
        blocked = [slot for slot in plan["scheduled_slots"] if slot["status"] == "RESOURCE_CONFLICT"]
        self.assertEqual(len(recommended), 2)
        self.assertGreaterEqual(len(blocked), 1)
        intervals = sorted(
            (
                datetime.fromisoformat(slot["scheduled_time"]),
                datetime.fromisoformat(slot["scheduled_time"]) + timedelta(minutes=slot["duration_minutes"]),
            )
            for slot in recommended
        )
        self.assertLessEqual(intervals[0][1], intervals[1][0])

    def test_water_budget_blocks_unfunded_recommendation(self):
        candidate = self.candidate("field-water")
        candidate["start_date"] = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d")

        plan = ScheduleOptimizer().optimize_field_schedules(
            candidates=[candidate],
            horizon_hours=24,
            water_available_liters=100,
        )

        self.assertEqual(plan["scheduled_slots"][0]["status"], "WATER_LIMITED")
        self.assertEqual(plan["total_planned_water_liters"], 0)

    def test_demo_schedule_does_not_reserve_shared_pump_or_water(self):
        start_date = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d")
        candidate = self.candidate("field-demo-conflict")
        candidate["start_date"] = start_date
        candidate["weather_forecast"] = self.forecast() * 2
        existing_demo_schedule = {
            "scheduled_time": f"{start_date}T05:30:00",
            "duration_minutes": 240,
            "water_volume_liters": 720000,
            "status": "SCHEDULED",
            "data_origin": "DEMO",
        }

        plan = ScheduleOptimizer().optimize_field_schedules(
            candidates=[candidate],
            horizon_hours=48,
            water_available_liters=100000,
            existing_schedules=[existing_demo_schedule],
        )

        self.assertEqual(plan["committed_water_liters"], 0)
        self.assertTrue(any(slot["status"] == "RECOMMENDED" for slot in plan["scheduled_slots"]))

    def test_priority_thresholds_are_configurable(self):
        plan = ScheduleOptimizer(
            priority_thresholds={"critical": 0.1, "high": 0.2, "medium": 0.3}
        ).optimize_field_schedule(
            self.field("field-configured"),
            {"recommended_action": "IRRIGATE", "recommended_depth_mm": 2},
            self.forecast(),
            start_date=(datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d"),
            horizon_hours=24,
        )

        self.assertEqual(plan["scheduled_slots"][0]["priority"], "MEDIUM")
        self.assertEqual(
            plan["optimization_metadata"]["priority_thresholds_available_water_fraction"]["medium_max"],
            0.3,
        )

    def test_rain_credit_suppresses_irrigation_when_it_meets_threshold(self):
        plan = ScheduleOptimizer().optimize_field_schedule(
            self.field("field-rain"),
            {"recommended_action": "IRRIGATE", "recommended_depth_mm": 2},
            self.forecast(rain=10, probability=100),
            start_date=(datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d"),
            horizon_hours=24,
        )

        self.assertEqual(plan["scheduled_slots"][0]["status"], "RAIN_SKIPPED")
        self.assertEqual(plan["summary_metrics"]["total_weekly_water_liters"], 0)

    def test_optimizer_reports_water_need_without_using_unmeasured_flow(self):
        field = self.field("field-missing-flow")
        field["flow_rate_liters_per_min"] = 600
        field["flow_rate_origin"] = "DEMO_ESTIMATE"
        plan = ScheduleOptimizer().optimize_field_schedule(
            field,
            {
                "recommended_action": "IRRIGATE",
                "recommended_depth_mm": 2,
                "recommended_volume_liters": 8100,
            },
            self.forecast(),
            start_date=(datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d"),
            horizon_hours=24,
        )

        slot = plan["scheduled_slots"][0]
        self.assertEqual(slot["status"], "FLOW_RATE_REQUIRED")
        self.assertEqual(slot["target_volume_liters"], 8100)
        self.assertNotIn("duration_minutes", slot)
        self.assertNotIn("scheduled_time", slot)
        self.assertEqual(plan["summary_metrics"]["total_pump_runtime_hours"], 0)
        self.assertEqual(plan["summary_metrics"]["total_required_water_liters"], slot["target_volume_liters"])
        self.assertIsNone(plan["optimization_metadata"]["flow_rate_liters_per_min"])

        with self.assertRaisesRegex(ValueError, "available-water quantity"):
            ScheduleOptimizer().optimize_field_schedules([], 24, None)

    def test_unbudgeted_on_demand_scheduling_does_not_invent_water_budget(self):
        candidate = self.candidate("field-on-demand")
        candidate["start_date"] = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%d")
        candidate["weather_forecast"] = self.forecast() * 2

        plan = ScheduleOptimizer().optimize_field_schedules(
            candidates=[candidate],
            horizon_hours=48,
            water_available_liters=None,
            allow_unbudgeted=True,
        )

        self.assertIsNone(plan["water_budget_liters"])
        self.assertIsNone(plan["remaining_water_liters"])
        self.assertEqual(plan["water_budget_status"], "UNCONFIGURED")
        recommended = [slot for slot in plan["scheduled_slots"] if slot["status"] == "RECOMMENDED"]
        self.assertEqual(len(recommended), 1)
        self.assertGreater(recommended[0]["duration_minutes"], 0)


if __name__ == "__main__":
    unittest.main()
