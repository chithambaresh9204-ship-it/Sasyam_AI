import unittest
from datetime import datetime, timedelta, timezone

from ml.irrigation_advisory import build_rule_based_advisory, estimate_next_irrigation_hours
from ml.schedule_optimizer import ScheduleOptimizer


class IrrigationAdvisoryTests(unittest.TestCase):
    def test_advisory_uses_verified_inputs_without_invented_confidence_or_flow(self):
        result = build_rule_based_advisory(
            field={
                "id": "field-test",
                "name": "Test field",
                "crop_type": "Cotton",
                "crop_stage": "Development",
                "soil_type": "Clay Loam",
                "area_acres": 1,
                "field_capacity_pct": 34,
                "wilting_point_pct": 18,
                "flow_rate_liters_per_min": None,
            },
            reading={
                "soil_moisture_pct": 22,
                "timestamp": "2026-03-01T10:00:00+00:00",
                "age_minutes": 1,
                "data_origin": "LIVE_INGEST",
            },
            weather=None,
            now=datetime(2026, 3, 1, 10, tzinfo=timezone.utc),
        )

        self.assertTrue(result["success"])
        self.assertIsNone(result["confidenceScore"])
        self.assertIsNone(result["recommendedPumpDurationMin"])
        self.assertEqual(result["advisoryMetadata"]["mode"], "RULE_BASED")
        self.assertTrue(result["advisoryMetadata"]["noAutomaticActuation"])
        self.assertEqual(result["weatherSummary"]["forecastRain48hMm"], None)

    def test_next_irrigation_estimate_ignores_demo_and_flagged_history(self):
        now = datetime(2026, 3, 1, 12, tzinfo=timezone.utc)
        untrusted_history = [
            {
                "timestamp": (now - timedelta(hours=5 - index)).isoformat(),
                "soil_moisture_pct": 40 - index,
                "pump_state": "OFF",
                "data_origin": "DEMO_SEED",
                "flagged_anomaly": 0,
                "is_interpolated": 0,
            }
            for index in range(5)
        ]

        estimate, status = estimate_next_irrigation_hours(
            untrusted_history,
            current_moisture=35,
            trigger_moisture=25,
            now=now,
        )

        self.assertIsNone(estimate)
        self.assertEqual(status, "insufficient_clean_sensor_history")

    def test_demo_flow_rate_is_not_used_to_calculate_runtime(self):
        result = build_rule_based_advisory(
            field={
                "id": "field-demo",
                "name": "Demo field",
                "crop_type": "Sugarcane",
                "crop_stage": "Mid-season",
                "soil_type": "Black Soil",
                "area_acres": 10,
                "field_capacity_pct": 38,
                "wilting_point_pct": 22,
                "flow_rate_liters_per_min": 600,
                "flow_rate_origin": "DEMO_ESTIMATE",
            },
            reading={
                "soil_moisture_pct": 29.6,
                "timestamp": "2026-03-01T10:00:00+00:00",
                "age_minutes": 1,
                "data_origin": "DEMO_RESTORED",
            },
            weather=None,
            now=datetime(2026, 3, 1, 10, tzinfo=timezone.utc),
        )

        self.assertEqual(result["field"]["flowRateOrigin"], "DEMO_ESTIMATE")
        self.assertIsNone(result["field"]["flowRateLitersPerMin"])
        self.assertIsNone(result["recommendedPumpDurationMin"])
        self.assertEqual(result["pumpDurationFormatted"], "Unavailable: configure field flow rate")
        self.assertTrue(result["advisoryMetadata"]["noAutomaticActuation"])

    def test_measured_flow_rate_produces_a_pump_runtime(self):
        field = {
            "id": "field-measured",
            "name": "Measured field",
            "crop_type": "Sugarcane",
            "crop_stage": "Mid-season",
            "soil_type": "Black Soil",
            "area_acres": 10,
            "field_capacity_pct": 38,
            "wilting_point_pct": 22,
            "flow_rate_liters_per_min": 600,
            "flow_rate_origin": "MEASURED",
        }
        result = build_rule_based_advisory(
            field=field,
            reading={
                "soil_moisture_pct": 29.6,
                "timestamp": "2026-03-01T10:00:00+00:00",
                "age_minutes": 1,
                "data_origin": "LIVE_INGEST",
            },
            weather=None,
            now=datetime(2026, 3, 1, 10, tzinfo=timezone.utc),
        )

        self.assertEqual(
            result["recommendedPumpDurationMin"],
            round(result["recommendedVolumeLiters"] / 600, 1),
        )

    def test_schedule_optimizer_rejects_missing_verified_forecast(self):
        field = {
            "field_id": "field-test",
            "field_name": "Test field",
            "crop_type": "Cotton",
            "growth_stage": "Development",
            "soil_type": "Clay Loam",
            "area_acres": 1,
            "field_capacity_pct": 34,
            "wilting_point_pct": 18,
            "soil_moisture_pct": 22,
            "flow_rate_liters_per_min": 10,
        }

        with self.assertRaisesRegex(ValueError, "verified seven-day forecast"):
            ScheduleOptimizer().optimize_field_schedule(
                field_info=field,
                ml_prediction={"recommended_action": "IRRIGATE", "recommended_depth_mm": 1},
            )


if __name__ == "__main__":
    unittest.main()
