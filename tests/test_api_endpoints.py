import os
import sys
import unittest
import json
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import Mock, patch

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT_DIR not in sys.path:
    sys.path.insert(0, ROOT_DIR)

import smart_irrigation_api as api


class AdvisoryApiTests(unittest.TestCase):
    def test_on_demand_prediction_must_match_field_owner_and_current_sensor_snapshot(self):
        prediction_id = "irrigation-pred-saved"
        timestamp = "2026-03-01T10:00:00+00:00"
        recommendation = {
            "action": "IRRIGATE_FULL",
            "advisoryMetadata": {"predictionId": prediction_id, "sensorSource": "LIVE_INGEST"},
        }
        cursor = Mock()
        cursor.fetchone.return_value = {
            "id": prediction_id,
            "field_id": "field-test",
            "farmer_id": "farmer-test",
            "sensor_timestamp": timestamp,
            "sensor_source": "LIVE_INGEST",
            "recommendation_json": json.dumps(recommendation),
        }
        connection = Mock()
        connection.cursor.return_value = cursor
        field_data = {
            "id": "field-test",
            "farmer_id": "farmer-test",
            "current_reading": {
                "timestamp": timestamp,
                "data_origin": "LIVE_INGEST",
            },
        }

        with patch.object(api, "get_db_connection", return_value=connection):
            saved = api._load_saved_prediction(prediction_id, field_data)
            field_data["current_reading"]["timestamp"] = "2026-03-01T10:05:00+00:00"
            with self.assertRaisesRegex(LookupError, "no longer matches"):
                api._load_saved_prediction(prediction_id, field_data)

        self.assertEqual(saved, recommendation)
        self.assertEqual(cursor.execute.call_count, 2)
        self.assertEqual(connection.close.call_count, 2)

    def test_advisory_cache_is_invalidated_when_measured_flow_changes(self):
        timestamp = "2026-03-01T10:00:00+00:00"
        cached_recommendation = {
            "field": {"flowRateLitersPerMin": None, "flowRateOrigin": None},
        }
        cursor = Mock()
        cursor.fetchone.return_value = {
            "created_at": datetime.now(timezone.utc).isoformat(),
            "sensor_timestamp": timestamp,
            "weather_fetched_at": None,
            "recommendation_json": json.dumps(cached_recommendation),
        }
        connection = Mock()
        connection.cursor.return_value = cursor
        field_data = {
            "flow_rate_origin": "MEASURED",
            "flow_rate_liters_per_min": 42.5,
        }

        with patch.object(api, "get_db_connection", return_value=connection):
            cached = api._get_cached_advisory(
                "field-test",
                timestamp,
                None,
                field_data,
            )

        self.assertIsNone(cached)
        connection.close.assert_called_once()

    def test_demo_restored_reading_is_valid_without_live_ingestion(self):
        reading = {
            "data_origin": "DEMO_RESTORED",
            "status": "FRESH",
            "is_stale": False,
        }

        self.assertTrue(api._is_valid_current_sensor_reading(reading, 30, False))
        self.assertFalse(api._is_valid_current_sensor_reading(reading, 24 * 60 + 1, False))

    def test_live_reading_still_requires_accepted_ingestion(self):
        reading = {
            "data_origin": "LIVE_INGEST",
            "status": "FRESH",
            "is_stale": False,
        }

        self.assertFalse(api._is_valid_current_sensor_reading(reading, 5, False))
        self.assertTrue(api._is_valid_current_sensor_reading(reading, 5, True))
        self.assertFalse(api._is_valid_current_sensor_reading(reading, -1, True))

    def test_simulated_reading_requires_an_accepted_ingestion_record(self):
        reading = {
            "data_origin": "DEMO_SIMULATED",
            "status": "FRESH",
            "is_stale": False,
        }

        self.assertFalse(api._is_valid_current_sensor_reading(reading, 5, False))
        self.assertTrue(api._is_valid_current_sensor_reading(reading, 5, True))

    def test_field_and_sensor_list_endpoints_do_not_return_mock_fallbacks(self):
        with patch.object(api, "get_db_connection", return_value=None):
            with self.assertRaises(api.HTTPException) as fields_error:
                api.get_fields()
            with self.assertRaises(api.HTTPException) as readings_error:
                api.get_sensor_readings()

        self.assertEqual(fields_error.exception.status_code, 503)
        self.assertEqual(readings_error.exception.status_code, 503)

    def test_single_field_optimizer_reports_water_need_without_demo_runtime(self):
        forecast = [
            {
                "rainMm": 0,
                "rainProbabilityPct": 0,
                "maxTempC": 31,
                "minTempC": 20,
                "et0MmDay": 4.2,
            }
            for _ in range(7)
        ]
        field = {
            "id": "field-demo",
            "name": "Demo field",
            "crop_type": "Cotton",
            "crop_stage": "Development",
            "soil_type": "Clay Loam",
            "area_acres": 1,
            "field_capacity_pct": 34,
            "wilting_point_pct": 18,
            "current_reading": {
                "soil_moisture_pct": 22,
                "data_origin": "DEMO_RESTORED",
            },
            "sensor_reading_valid": True,
            "weather": {"forecast": forecast, "source": "open_meteo", "current": {}},
            "flow_rate_liters_per_min": 600,
            "flow_rate_origin": "DEMO_ESTIMATE",
        }
        request = SimpleNamespace(
            field_id="field-demo",
            soil_moisture_pct=None,
            custom_forecast_7d=None,
            start_date="2027-01-02",
            horizon_hours=24,
        )
        prediction = {
            "action": "IRRIGATE_FULL",
            "recommendedWaterMm": 2,
            "recommendedVolumeLiters": 8100,
        }

        with patch.object(api, "fetch_field_data", return_value=field), patch.object(
            api, "run_model_pipeline", return_value=prediction
        ):
            response = api.optimize_schedule(request)

        slots = response["optimized_7day_plan"]["scheduled_slots"]
        self.assertEqual(slots[0]["status"], "FLOW_RATE_REQUIRED")
        self.assertEqual(slots[0]["target_volume_liters"], 8100)
        self.assertNotIn("duration_minutes", slots[0])
        self.assertNotIn("scheduled_time", slots[0])

    def test_batch_optimizer_blocks_missing_verified_forecast_without_prediction(self):
        connection = Mock()
        field = {
            "id": "field-demo",
            "name": "Demo field",
            "sensor_reading_valid": True,
            "current_reading": {"soil_moisture_pct": 29.6, "data_origin": "DEMO_RESTORED"},
            "flow_rate_liters_per_min": 600,
            "flow_rate_origin": "DEMO_ESTIMATE",
        }
        request = api.BatchScheduleOptimizationRequest(
            field_ids=["field-demo"],
            horizon_hours=48,
            water_available_liters=10000,
        )

        with patch.object(api, "get_db_connection", return_value=connection), patch.object(
            api, "fetch_field_data", return_value=field
        ), patch.object(api, "run_model_pipeline") as prediction:
            response = api.optimize_schedule_batch(request)

        self.assertEqual(response["status"], "blocked")
        self.assertEqual(response["blocked_fields"][0]["field_id"], "field-demo")
        self.assertIn("verified", response["blocked_fields"][0]["reason"])
        prediction.assert_not_called()
        connection.close.assert_called_once()

    def test_on_demand_batch_reuses_saved_prediction_instead_of_running_a_new_one(self):
        connection = Mock()
        forecast = [
            {
                "rainMm": 0,
                "rainProbabilityPct": 0,
                "maxTempC": 31,
                "minTempC": 20,
                "et0MmDay": 4.2,
            }
            for _ in range(3)
        ]
        field = {
            "id": "field-test",
            "farmer_id": "farmer-test",
            "name": "Test field",
            "crop_type": "Cotton",
            "crop_stage": "Development",
            "soil_type": "Clay Loam",
            "area_acres": 1,
            "field_capacity_pct": 34,
            "wilting_point_pct": 18,
            "sensor_reading_valid": True,
            "current_reading": {
                "soil_moisture_pct": 22,
                "data_origin": "LIVE_INGEST",
            },
            "weather": {"forecast": forecast, "source": "open_meteo", "current": {}},
            "flow_rate_liters_per_min": None,
            "flow_rate_origin": None,
        }
        prediction_id = "irrigation-pred-saved"
        saved_prediction = {
            "success": True,
            "action": "IRRIGATE_FULL",
            "recommendedWaterMm": 4.2,
            "recommendedVolumeLiters": 17000,
            "field": {
                "id": "field-test",
                "cropType": "Cotton",
                "cropStage": "Development",
                "soilType": "Clay Loam",
                "areaAcres": 1,
                "fieldCapacityPct": 34,
                "wiltingPointPct": 18,
            },
            "advisoryMetadata": {"predictionId": prediction_id},
        }
        request = api.BatchScheduleOptimizationRequest(
            field_ids=["field-test"],
            horizon_hours=48,
            water_available_liters=1000,
            on_demand=True,
            prediction_ids={"field-test": prediction_id},
        )
        optimized_plan = {
            "plans": [],
            "scheduled_slots": [],
            "configuration_required_fields": [],
            "blocked_fields": [],
        }

        with patch.object(api, "get_db_connection", return_value=connection), patch.object(
            api, "fetch_field_data", return_value=field
        ), patch.object(api, "_load_saved_prediction", return_value=saved_prediction) as load_saved, patch.object(
            api.models_registry.optimizer,
            "optimize_field_schedules",
            return_value=optimized_plan,
        ), patch.object(api, "run_model_pipeline") as prediction:
            response = api.optimize_schedule_batch(request)

        self.assertEqual(response["optimized_plan"]["total_fields_analyzed"], 1)
        load_saved.assert_called_once_with(prediction_id, field)
        prediction.assert_not_called()
        connection.close.assert_called_once()

    def test_health_requires_database_and_advisory_schema(self):
        connection = Mock(engine="sqlite")
        with patch.object(api, "get_db_connection", return_value=connection), patch.object(
            api, "advisory_schema_status", "failed"
        ):
            response = api.health()

        self.assertEqual(response["status"], "degraded")
        self.assertEqual(response["database"]["status"], "connected")
        self.assertEqual(response["advisory_schema"]["status"], "failed")
        connection.close.assert_called_once()


    def test_benchmark_withholds_metrics_until_reviewed_outcomes_are_available(self):
        cursor = Mock()
        cursor.fetchone.return_value = {"count": 0}
        connection = Mock()
        connection.cursor.return_value = cursor

        with patch.object(api, "get_db_connection", return_value=connection):
            response = api.get_model_benchmark()

        self.assertEqual(response["status"], "not_trained")
        self.assertFalse(response["evaluation_ready"])
        self.assertEqual(response["eligible_outcome_count"], 0)
        self.assertIsNone(response["metrics"])
        connection.close.assert_called_once()

    def test_benchmark_and_sql_view_reject_non_finite_or_non_positive_volumes(self):
        import sqlite3
        from pathlib import Path

        conn = sqlite3.connect(":memory:")
        conn.row_factory = sqlite3.Row
        conn.execute(
            """
            CREATE TABLE irrigation_outcomes (
                id TEXT PRIMARY KEY,
                review_status TEXT,
                eligibility_status TEXT,
                data_origin TEXT,
                volume_source TEXT,
                actual_volume_liters REAL,
                measurement_reference TEXT
            )
            """
        )
        rows = [
            ("ok-finite", 4200.0),
            ("bad-pos-inf", float("inf")),
            ("bad-neg-inf", float("-inf")),
            ("bad-nan", float("nan")),
            ("bad-zero", 0.0),
            ("bad-neg", -25.0),
            ("bad-null", None),
            ("bad-str-inf", "Infinity"),
        ]
        for row_id, volume in rows:
            conn.execute(
                """
                INSERT INTO irrigation_outcomes VALUES (
                    ?, 'APPROVED', 'VALIDATED', 'LIVE_INGEST', 'VERIFIED_FLOW_METER', ?, 'meter-ref-1'
                )
                """,
                (row_id, volume),
            )
        conn.commit()

        with patch.object(api, "get_db_connection", return_value=conn):
            response = api.get_model_benchmark()

        self.assertEqual(response["status"], "not_trained")
        self.assertFalse(response["evaluation_ready"])
        self.assertEqual(response["eligible_outcome_count"], 1)
        self.assertIsNone(response["metrics"])

        sql_path = Path(__file__).resolve().parent.parent / "ml" / "extract_ml_dataset.sql"
        sql_text = sql_path.read_text(encoding="utf-8")
        pg_filter = api._verified_outcome_volume_filter_sql("postgres")
        self.assertIn("CAST(actual_volume_liters AS DOUBLE PRECISION) < 'Infinity'::double precision", pg_filter)
        self.assertIn("CAST(actual_volume_liters AS DOUBLE PRECISION) <> 'NaN'::double precision", pg_filter)
        self.assertIn("CAST(actual_volume_liters AS DOUBLE PRECISION) < 'Infinity'::double precision", sql_text)
        self.assertIn("CAST(actual_volume_liters AS DOUBLE PRECISION) <> 'NaN'::double precision", sql_text)


    def test_manual_scenario_is_rule_based_and_has_no_confidence_claim(self):
        field = {
            "id": "field-test",
            "name": "Test field",
            "crop_type": "Cotton",
            "crop_stage": "Development",
            "soil_type": "Clay Loam",
            "area_acres": 1,
            "field_capacity_pct": 34,
            "wilting_point_pct": 18,
            "flow_rate_liters_per_min": None,
            "weather": None,
        }

        with patch.object(api, "fetch_field_data", return_value=field), patch.object(
            api, "_load_field_history", return_value=[]
        ):
            response = api.run_model_pipeline(
                {"field_id": "field-test", "soil_moisture_pct": 22},
                persist=False,
            )

        self.assertTrue(response["success"])
        self.assertEqual(response["advisoryMetadata"]["mode"], "RULE_BASED")
        self.assertEqual(response["advisoryMetadata"]["sensorSource"], "MANUAL_SCENARIO")
        self.assertIsNone(response["confidenceScore"])
        self.assertIsNone(response["recommendedPumpDurationMin"])


    def test_retraining_endpoint_stays_blocked(self):
        from fastapi import BackgroundTasks, HTTPException

        with self.assertRaises(HTTPException) as raised:
            api.retrain_models(BackgroundTasks())
        self.assertEqual(raised.exception.status_code, 409)
        self.assertIn("reviewed, real irrigation outcomes", raised.exception.detail)

    def test_on_demand_batch_accepts_unconfigured_water_budget_without_substituting_volume(self):
        connection = Mock()
        forecast = [
            {
                "rainMm": 0,
                "rainProbabilityPct": 0,
                "maxTempC": 31,
                "minTempC": 20,
                "et0MmDay": 4.2,
            }
            for _ in range(3)
        ]
        field = {
            "id": "field-test",
            "farmer_id": "farmer-test",
            "name": "Test field",
            "crop_type": "Cotton",
            "crop_stage": "Development",
            "soil_type": "Clay Loam",
            "area_acres": 1,
            "field_capacity_pct": 34,
            "wilting_point_pct": 18,
            "sensor_reading_valid": True,
            "current_reading": {
                "soil_moisture_pct": 22,
                "data_origin": "LIVE_INGEST",
            },
            "weather": {"forecast": forecast, "source": "open_meteo", "current": {}},
            "flow_rate_liters_per_min": 500,
            "flow_rate_origin": "MEASURED",
        }
        prediction_id = "irrigation-pred-unbudgeted"
        saved_prediction = {
            "success": True,
            "action": "IRRIGATE_FULL",
            "recommendedWaterMm": 4.2,
            "recommendedVolumeLiters": 17000,
            "field": {
                "id": "field-test",
                "cropType": "Cotton",
                "cropStage": "Development",
                "soilType": "Clay Loam",
                "areaAcres": 1,
                "fieldCapacityPct": 34,
                "wiltingPointPct": 18,
            },
            "advisoryMetadata": {"predictionId": prediction_id},
        }
        request = api.BatchScheduleOptimizationRequest(
            field_ids=["field-test"],
            horizon_hours=48,
            water_available_liters=None,
            allow_unbudgeted=True,
            on_demand=True,
            prediction_ids={"field-test": prediction_id},
        )

        class FixedDateTime(datetime):
            @classmethod
            def now(cls, tz=None):
                base = cls(2026, 12, 3, 4, 0, 0)
                return base.replace(tzinfo=tz) if tz else base

        with patch.object(api, "get_db_connection", return_value=connection), patch.object(
            api, "fetch_field_data", return_value=field
        ), patch.object(api, "_load_saved_prediction", return_value=saved_prediction), patch(
            "ml.schedule_optimizer.datetime", FixedDateTime
        ), patch.object(api, "datetime", FixedDateTime):
            response = api.optimize_schedule_batch(request)

        self.assertEqual(response["status"], "success")
        self.assertIsNone(response["optimized_plan"]["water_budget_liters"])
        self.assertEqual(response["optimized_plan"]["water_budget_status"], "UNCONFIGURED")
        recommended = [s for s in response["optimized_plan"]["scheduled_slots"] if s["status"] == "RECOMMENDED"]
        self.assertGreaterEqual(len(recommended), 1)
        self.assertEqual(recommended[0]["target_volume_liters"], 17000)
        self.assertEqual(recommended[0]["duration_minutes"], 34)
        connection.close.assert_called_once()

    def test_simulated_origin_validation_uses_simulation_path_without_faking_hardware(self):
        valid_sim = {
            "data_origin": "SIMULATED",
            "data_source": "SIMULATED",
            "validation_status": "SIMULATED_VALID",
            "status": "FRESH",
            "is_stale": False,
        }
        invalid_sim = {
            "data_origin": "SIMULATED",
            "data_source": "SIMULATED",
            "validation_status": "SIMULATED_INVALID",
            "status": "FRESH",
            "is_stale": False,
        }

        self.assertFalse(api._is_valid_current_sensor_reading(valid_sim, 2.0, False))
        self.assertTrue(api._is_valid_current_sensor_reading(valid_sim, 2.0, True))
        self.assertFalse(api._is_valid_current_sensor_reading(invalid_sim, 2.0, True))
        self.assertFalse(api._is_valid_current_sensor_reading(valid_sim, 60.0, True, 15.0))

    def test_simulated_weather_model_produces_complete_coordinate_forecast(self):
        from ml.telemetry_simulator import build_simulated_weather_for_field

        weather = build_simulated_weather_for_field(
            {
                "id": "field-sim-weather",
                "latitude": 16.8524,
                "longitude": 74.5815,
            },
            datetime(2026, 12, 2, 8, 30, tzinfo=timezone.utc),
        )

        self.assertEqual(weather["source"], "simulated_weather")
        self.assertEqual(weather["dataOrigin"], "SIMULATED")
        self.assertEqual(len(weather["forecast"]), 7)
        self.assertIn("tempC", weather["current"])
        self.assertIn("humidityPct", weather["current"])
        self.assertIn("windSpeedKmh", weather["current"])
        self.assertGreaterEqual(weather["forecast"][0]["et0MmDay"], 2.0)
