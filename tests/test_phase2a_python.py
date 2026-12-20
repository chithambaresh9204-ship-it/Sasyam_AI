import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

from ml.database import DatabaseConnection, ensure_advisory_schema
from ml.irrigation_methods import (
    IRRIGATION_METHOD_IDS,
    IRRIGATION_METHODS_REFERENCE,
    get_irrigation_method_reference,
    is_valid_irrigation_method_id,
    list_irrigation_method_references,
)


class AgronomicReferenceTests(unittest.TestCase):
    def test_all_six_methods_present_with_provenance(self):
        expected = (
            "drip",
            "subsurface_drip",
            "sprinkler",
            "micro_sprinkler",
            "furrow",
            "basin_flood",
        )
        self.assertEqual(IRRIGATION_METHOD_IDS, expected)
        methods = list_irrigation_method_references()
        self.assertEqual(len(methods), 6)

        for method in methods:
            eff = method["water_use_efficiency_reference"]
            has_num = any(
                eff[k] is not None
                for k in ("indicative_value_pct", "range_min_pct", "range_max_pct")
            )
            self.assertTrue(has_num)
            self.assertTrue(eff["is_published_reference"])
            self.assertFalse(eff["is_field_measurement"])
            self.assertEqual(eff["unit"], "%")
            self.assertTrue(eff["source_name"])
            self.assertTrue(eff["source_url"])
            self.assertGreater(len(eff["assumptions"]), 0)
            self.assertGreater(len(eff["limitations"]), 0)

            wind = method["wind_sensitivity"]
            self.assertIsNone(wind["max_recommended_wind_speed_kmh"])
            self.assertIn(wind["status"], ("unavailable", "not_applicable"))

            infiltration = method["infiltration_application_characteristics"]
            self.assertIsNone(infiltration["published_application_rate_mm_hr"])
            self.assertEqual(infiltration["status"], "unavailable")
            self.assertTrue(infiltration["requires_site_infiltration_measurement"])

            self.assertTrue(method["suitable_soil_conditions"]["soil_type_is_not_measured_infiltration"])
            self.assertGreaterEqual(len(method["provenance"]), 2)

    def test_safe_lookup_and_validation(self):
        self.assertTrue(is_valid_irrigation_method_id("drip"))
        self.assertTrue(is_valid_irrigation_method_id(" SUBSURFACE_DRIP "))
        self.assertFalse(is_valid_irrigation_method_id("flood_only"))
        self.assertFalse(is_valid_irrigation_method_id(None))
        self.assertEqual(get_irrigation_method_reference("Furrow")["id"], "furrow")
        self.assertIsNone(get_irrigation_method_reference("nonexistent"))
        self.assertIsNone(get_irrigation_method_reference(None))


class PythonDatabaseSchemaMigrationTests(unittest.TestCase):
    def test_ensure_advisory_schema_migrates_legacy_sqlite_idempotently(self):
        with tempfile.TemporaryDirectory() as tmp_dir:
            db_path = Path(tmp_dir) / "legacy_py.db"
            raw_conn = sqlite3.connect(str(db_path))
            raw_conn.row_factory = sqlite3.Row
            raw_conn.executescript(
                """
                CREATE TABLE fields (
                  id VARCHAR(64) PRIMARY KEY,
                  name VARCHAR(128) NOT NULL,
                  farmer_id VARCHAR(64) NOT NULL,
                  latitude REAL NOT NULL,
                  longitude REAL NOT NULL,
                  crop_type VARCHAR(64) NOT NULL,
                  crop_stage VARCHAR(64) NOT NULL,
                  soil_type VARCHAR(64) NOT NULL,
                  area_acres REAL NOT NULL,
                  sensor_id VARCHAR(64) NOT NULL UNIQUE,
                  field_capacity_pct REAL NOT NULL,
                  wilting_point_pct REAL NOT NULL,
                  flow_rate_liters_per_min REAL
                );
                CREATE TABLE irrigation_schedules (
                  id VARCHAR(64) PRIMARY KEY,
                  farmer_id VARCHAR(64) NOT NULL,
                  field_id VARCHAR(64) NOT NULL,
                  source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
                  status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
                  scheduled_time VARCHAR(64),
                  duration_minutes INTEGER,
                  water_depth_mm REAL NOT NULL,
                  water_volume_liters REAL NOT NULL,
                  prediction_id VARCHAR(64),
                  optimizer_slot_id VARCHAR(160)
                );
                INSERT INTO fields (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct)
                VALUES ('f_leg', 'Legacy Plot', 'farmer_1', 16.5, 74.5, 'Wheat', 'Initial', 'Loamy', 4.0, 'SNS-PY-1', 28.0, 13.0);
                INSERT INTO irrigation_schedules (id, farmer_id, field_id, water_depth_mm, water_volume_liters, optimizer_slot_id)
                VALUES ('s_leg', 'farmer_1', 'f_leg', 10.0, 161874, 'opt:f_leg:slot1');
                """
            )
            conn = DatabaseConnection(raw_conn, "sqlite")
            try:
                ensure_advisory_schema(conn)
                ensure_advisory_schema(conn)

                cur = conn.cursor()
                cur.execute("PRAGMA table_info(fields)")
                field_cols = {row["name"] for row in cur.fetchall()}
                for expected_col in (
                    "flow_rate_origin",
                    "irrigation_method_recommendation",
                    "irrigation_method",
                    "irrigation_method_confirmed",
                    "irrigation_method_source",
                    "irrigation_method_updated_at",
                    "max_cycle_duration_min",
                ):
                    self.assertIn(expected_col, field_cols)

                cur.execute("PRAGMA table_info(irrigation_schedules)")
                sched_cols = {row["name"] for row in cur.fetchall()}
                for expected_col in (
                    "irrigation_method",
                    "cycle_group_id",
                    "cycle_index",
                    "total_cycles",
                    "soak_interval_minutes",
                    "explanation_json",
                ):
                    self.assertIn(expected_col, sched_cols)

                cur.execute("SELECT * FROM fields WHERE id = ?", ("f_leg",))
                field_row = dict(cur.fetchone())
                self.assertFalse(bool(field_row["irrigation_method_confirmed"]))
                self.assertEqual(field_row["max_cycle_duration_min"], 60)
                self.assertIsNone(field_row["flow_rate_liters_per_min"])

                cur.execute("SELECT * FROM irrigation_schedules WHERE id = ?", ("s_leg",))
                sched_row = dict(cur.fetchone())
                self.assertIsNone(sched_row["cycle_group_id"])
                self.assertIsNone(sched_row["explanation_json"])
            finally:
                conn.close()

    def test_ensure_advisory_schema_migrates_postgres_idempotently(self):
        env_path = Path(__file__).resolve().parent.parent / ".env"
        if env_path.exists():
            for line in env_path.read_text(encoding="utf-8").splitlines():
                stripped = line.strip()
                if not stripped or stripped.startswith("#") or "=" not in stripped:
                    continue
                k, v = stripped.split("=", 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))

        database_url = os.getenv("DATABASE_URL")
        if not database_url:
            self.skipTest("PostgreSQL DATABASE_URL not configured")

        try:
            import psycopg
            from psycopg.rows import dict_row
        except ImportError:
            self.skipTest("psycopg not installed")

        schema_name = f"test_py_p2a_{os.getpid()}"
        try:
            admin_conn = psycopg.connect(database_url, connect_timeout=3, autocommit=True)
        except Exception as exc:
            self.skipTest(f"PostgreSQL unreachable: {exc}")

        try:
            with admin_conn.cursor() as cur:
                cur.execute(f'CREATE SCHEMA "{schema_name}"')

            raw_conn = psycopg.connect(
                database_url,
                connect_timeout=3,
                row_factory=dict_row,
                options=f"-c search_path={schema_name}",
            )
            with raw_conn.cursor() as cur:
                cur.execute(
                    """
                    CREATE TABLE fields (
                      id VARCHAR(64) PRIMARY KEY,
                      name VARCHAR(128) NOT NULL,
                      farmer_id VARCHAR(64) NOT NULL,
                      latitude REAL NOT NULL,
                      longitude REAL NOT NULL,
                      crop_type VARCHAR(64) NOT NULL,
                      crop_stage VARCHAR(64) NOT NULL,
                      soil_type VARCHAR(64) NOT NULL,
                      area_acres REAL NOT NULL,
                      sensor_id VARCHAR(64) NOT NULL UNIQUE,
                      field_capacity_pct REAL NOT NULL,
                      wilting_point_pct REAL NOT NULL,
                      flow_rate_liters_per_min REAL
                    );
                    CREATE TABLE irrigation_schedules (
                      id VARCHAR(64) PRIMARY KEY,
                      farmer_id VARCHAR(64) NOT NULL,
                      field_id VARCHAR(64) NOT NULL,
                      source VARCHAR(32) NOT NULL DEFAULT 'MANUAL',
                      status VARCHAR(32) NOT NULL DEFAULT 'SCHEDULED',
                      scheduled_time VARCHAR(64),
                      duration_minutes INTEGER,
                      water_depth_mm REAL NOT NULL,
                      water_volume_liters REAL NOT NULL,
                      prediction_id VARCHAR(64),
                      optimizer_slot_id VARCHAR(160)
                    );
                    """
                )
            raw_conn.commit()

            db_conn = DatabaseConnection(raw_conn, "postgres")
            try:
                ensure_advisory_schema(db_conn)
                ensure_advisory_schema(db_conn)
                cur = db_conn.cursor()
                cur.execute(
                    "SELECT column_name FROM information_schema.columns "
                    "WHERE table_schema = current_schema() AND table_name = 'fields'"
                )
                fcols = {row["column_name"] for row in cur.fetchall()}
                for col in (
                    "irrigation_method_recommendation",
                    "irrigation_method",
                    "irrigation_method_confirmed",
                    "irrigation_method_source",
                    "irrigation_method_updated_at",
                    "max_cycle_duration_min",
                ):
                    self.assertIn(col, fcols)
            finally:
                db_conn.close()
        finally:
            with admin_conn.cursor() as cur:
                cur.execute(f'DROP SCHEMA IF EXISTS "{schema_name}" CASCADE')
            admin_conn.close()


if __name__ == "__main__":
    unittest.main()
