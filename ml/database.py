import logging
import os
import re
import sqlite3
from pathlib import Path
from typing import Any, Optional
from urllib.parse import quote

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")

logger = logging.getLogger(__name__)


class _PostgresCursor:
    def __init__(self, cursor: Any):
        self._cursor = cursor

    def execute(self, query: str, params: tuple = ()) -> "_PostgresCursor":
        query = re.sub(r"datetime\(\s*'now'\s*\)", "CURRENT_TIMESTAMP", query, flags=re.IGNORECASE)
        query = query.replace("?", "%s")
        self._cursor.execute(query, params)
        return self

    def fetchone(self) -> Any:
        return self._cursor.fetchone()

    def fetchall(self) -> list:
        return self._cursor.fetchall()


class DatabaseConnection:
    def __init__(self, connection: Any, engine: str):
        self._connection = connection
        self.engine = engine

    def cursor(self) -> Any:
        if self.engine == "postgres":
            return _PostgresCursor(self._connection.cursor())
        return self._connection.cursor()

    def commit(self) -> None:
        self._connection.commit()

    def close(self) -> None:
        self._connection.close()


def _postgres_url() -> Optional[str]:
    url = os.getenv("DATABASE_URL")
    if url:
        return url

    host = os.getenv("PGHOST")
    if not host:
        return None

    user = quote(os.getenv("PGUSER", "postgres"), safe="")
    password = quote(os.getenv("PGPASSWORD", "postgres"), safe="")
    database = quote(os.getenv("PGDATABASE", "postgres"), safe="")
    port = os.getenv("PGPORT", "5432")
    return f"postgresql://{user}:{password}@{host}:{port}/{database}"


def _sqlite_path() -> Path:
    configured_path = Path(os.getenv("DATABASE_FILE", "sasyam_ai.db"))
    return configured_path if configured_path.is_absolute() else BASE_DIR / configured_path


def get_db_connection() -> Optional[DatabaseConnection]:
    connection_url = _postgres_url()
    if connection_url:
        try:
            import psycopg
            from psycopg.rows import dict_row

            connection = psycopg.connect(
                connection_url,
                connect_timeout=2,
                row_factory=dict_row,
            )
            return DatabaseConnection(connection, "postgres")
        except ImportError as error:
            raise RuntimeError(
                "PostgreSQL is configured but psycopg is not installed. Install requirements.txt."
            ) from error
        except Exception as error:
            sqlite_path = _sqlite_path()
            if not sqlite_path.exists():
                logger.error("PostgreSQL connection failed and no SQLite fallback database exists: %s", error)
                return None
            logger.error("PostgreSQL is configured but unavailable; refusing to switch to SQLite: %s", error)
            return None

    sqlite_path = _sqlite_path()
    if not sqlite_path.exists():
        return None

    connection = sqlite3.connect(str(sqlite_path))
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return DatabaseConnection(connection, "sqlite")


def ensure_advisory_schema(connection: DatabaseConnection) -> None:
    if connection.engine == "postgres":
        migration_dir = BASE_DIR / "lib" / "db" / "migrations"
        for migration_name in (
            "001_field_ids_to_text.sql",
            "002_telemetry_history_compat.sql",
        ):
            migration_path = migration_dir / migration_name
            connection.cursor().execute(migration_path.read_text(encoding="utf-8"))

    if connection.engine == "postgres":
        cursor = connection.cursor()
        cursor.execute(
            "SELECT table_name AS name FROM information_schema.tables "
            "WHERE table_schema = current_schema()"
        )
    else:
        cursor = connection.cursor()
        cursor.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
    existing_tables = {row["name"] for row in cursor.fetchall()}

    columns_to_add = {
        "fields": {
            "flow_rate_liters_per_min": "REAL",
            "flow_rate_origin": "VARCHAR(20)",
            "irrigation_method_recommendation": "VARCHAR(64)",
            "irrigation_method": "VARCHAR(64)",
            "irrigation_method_confirmed": (
                "BOOLEAN NOT NULL DEFAULT FALSE"
                if connection.engine == "postgres"
                else "INTEGER NOT NULL DEFAULT 0"
            ),
            "irrigation_method_source": "VARCHAR(32)",
            "irrigation_method_updated_at": (
                "TIMESTAMP WITH TIME ZONE"
                if connection.engine == "postgres"
                else "TIMESTAMP"
            ),
            "max_cycle_duration_min": "INTEGER DEFAULT 60",
        },
        "irrigation_schedules": {
            "irrigation_method": "VARCHAR(64)",
            "cycle_group_id": "VARCHAR(128)",
            "cycle_index": "INTEGER",
            "total_cycles": "INTEGER",
            "soak_interval_minutes": "INTEGER",
            "explanation_json": "TEXT",
        },
        "irrigation_executions": {
            "measurement_reference": "VARCHAR(128)",
        },
        "irrigation_outcomes": {
            "schedule_id": "VARCHAR(64)",
            "execution_id": "VARCHAR(64)",
            "irrigation_method": "VARCHAR(64)",
            "actual_duration_minutes": "REAL",
            "data_origin": "VARCHAR(32) NOT NULL DEFAULT 'FARMER_REPORTED'",
            "volume_source": "VARCHAR(32)",
            "duration_source": "VARCHAR(32)",
            "measurement_reference": "VARCHAR(128)",
            "eligibility_status": "VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION'",
            "validation_notes": "TEXT",
            "observed_moisture_before_pct": "REAL",
            "observed_moisture_after_pct": "REAL",
            "farmer_feedback": "TEXT",
            "updated_at": "VARCHAR(64)",
        },
        "sensors": {
            "data_source": "VARCHAR(32) NOT NULL DEFAULT 'SIMULATED'",
            "simulation_enabled": "BOOLEAN NOT NULL DEFAULT TRUE" if connection.engine == "postgres" else "INTEGER NOT NULL DEFAULT 1",
        },
        "current_reading": {
            "data_origin": "VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED'",
            "data_source": "VARCHAR(32) NOT NULL DEFAULT 'SIMULATED'",
            "validation_status": "VARCHAR(48) NOT NULL DEFAULT 'SIMULATED_VALID'",
            "simulation_status": "VARCHAR(32) NOT NULL DEFAULT 'ACTIVE'",
            "ambient_temp_c": "REAL",
            "ambient_humidity_pct": "REAL",
            "wind_speed_kmh": "REAL",
            "rainfall_mm": "REAL",
        },
        "telemetry_history": {
            "data_origin": "VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED'",
            "data_source": "VARCHAR(32) NOT NULL DEFAULT 'SIMULATED'",
            "validation_status": "VARCHAR(48) NOT NULL DEFAULT 'SIMULATED_VALID'",
            "ambient_temp_c": "REAL",
            "ambient_humidity_pct": "REAL",
            "wind_speed_kmh": "REAL",
            "rainfall_mm": "REAL",
        },
        "weather_cache": {
            "data_origin": "VARCHAR(32) NOT NULL DEFAULT 'LEGACY_UNVERIFIED'",
        },
    }

    for table, columns in columns_to_add.items():
        if table not in existing_tables:
            continue
        if connection.engine == "postgres":
            cursor = connection.cursor()
            cursor.execute(
                "SELECT column_name AS name FROM information_schema.columns "
                "WHERE table_schema = current_schema() AND table_name = ?",
                (table,),
            )
            existing_columns = {row["name"] for row in cursor.fetchall()}
        else:
            cursor = connection.cursor()
            cursor.execute(f"PRAGMA table_info({table})")
            existing_columns = {row["name"] for row in cursor.fetchall()}

        for column, definition in columns.items():
            if column not in existing_columns:
                cursor.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")

    migration_path = BASE_DIR / "ml" / "irrigation_data.sql"
    migration_sql = migration_path.read_text(encoding="utf-8")
    for statement in migration_sql.split(";"):
        if statement.strip():
            connection.cursor().execute(statement)
    if "telemetry_history" in existing_tables:
        connection.cursor().execute(
            "CREATE INDEX IF NOT EXISTS idx_telemetry_history_field_ts ON telemetry_history(field_id, timestamp DESC)"
        )
    if "irrigation_schedules" in existing_tables:
        connection.cursor().execute(
            "CREATE INDEX IF NOT EXISTS idx_schedules_cycle_group ON irrigation_schedules(cycle_group_id)"
        )
    if connection.engine == "sqlite" and "irrigation_outcomes" in existing_tables:
        cur = connection.cursor()
        cur.execute("PRAGMA table_info(irrigation_outcomes)")
        outcome_cols = cur.fetchall()
        col_names = {row[1] for row in outcome_cols}
        vol_not_null = any(row[1] == "actual_volume_liters" and row[3] == 1 for row in outcome_cols)
        if vol_not_null:
            def _sel(col: str, fallback: str) -> str:
                return col if col in col_names else fallback
            cur.execute("DROP TABLE IF EXISTS irrigation_outcomes_new")
            cur.execute(
                """
                CREATE TABLE irrigation_outcomes_new (
                    id VARCHAR(64) PRIMARY KEY,
                    prediction_id VARCHAR(64),
                    schedule_id VARCHAR(64) REFERENCES irrigation_schedules(id) ON DELETE SET NULL,
                    execution_id VARCHAR(64) REFERENCES irrigation_executions(id) ON DELETE SET NULL,
                    field_id VARCHAR(64) NOT NULL,
                    farmer_id VARCHAR(64) NOT NULL,
                    irrigation_method VARCHAR(64),
                    actual_irrigation_at VARCHAR(64) NOT NULL,
                    actual_volume_liters REAL,
                    actual_duration_minutes REAL,
                    source VARCHAR(32) NOT NULL,
                    data_origin VARCHAR(32) NOT NULL DEFAULT 'FARMER_REPORTED',
                    volume_source VARCHAR(32),
                    duration_source VARCHAR(32),
                    measurement_reference VARCHAR(128),
                    review_status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
                    eligibility_status VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION',
                    validation_notes TEXT,
                    observed_moisture_before_pct REAL,
                    observed_moisture_after_pct REAL,
                    farmer_feedback TEXT,
                    notes TEXT,
                    reviewed_by VARCHAR(64),
                    reviewed_at VARCHAR(64),
                    created_at VARCHAR(64) NOT NULL,
                    updated_at VARCHAR(64)
                )
                """
            )
            cur.execute(
                f"""
                INSERT INTO irrigation_outcomes_new (
                    id, prediction_id, schedule_id, execution_id, field_id, farmer_id,
                    irrigation_method, actual_irrigation_at, actual_volume_liters,
                    actual_duration_minutes, source, data_origin, volume_source, duration_source, measurement_reference,
                    review_status, eligibility_status, validation_notes,
                    observed_moisture_before_pct, observed_moisture_after_pct,
                    farmer_feedback, notes, reviewed_by, reviewed_at, created_at, updated_at
                )
                SELECT
                    id,
                    prediction_id,
                    {_sel("schedule_id", "NULL")},
                    {_sel("execution_id", "NULL")},
                    field_id,
                    farmer_id,
                    {_sel("irrigation_method", "NULL")},
                    actual_irrigation_at,
                    actual_volume_liters,
                    {_sel("actual_duration_minutes", "NULL")},
                    source,
                    {_sel("data_origin", "COALESCE(source, 'FARMER_REPORTED')")},
                    {_sel("volume_source", "CASE WHEN actual_volume_liters IS NOT NULL THEN CASE WHEN UPPER(COALESCE(source, '')) = 'SIMULATED' THEN 'SIMULATED' WHEN UPPER(COALESCE(source, '')) IN ('FARMER_REPORTED', 'OPERATOR_ENTERED', 'SENSOR_MEASURED') THEN UPPER(source) ELSE 'UNVERIFIED_LEGACY' END ELSE NULL END")},
                    {_sel("duration_source", "NULL")},
                    {_sel("measurement_reference", "NULL")},
                    review_status,
                    {_sel("eligibility_status", "CASE WHEN UPPER(COALESCE(source, '')) = 'SIMULATED' THEN 'NOT_ELIGIBLE' WHEN review_status = 'REJECTED' THEN 'REJECTED' WHEN review_status = 'APPROVED' AND actual_volume_liters > 0 THEN 'VALIDATED' ELSE 'PENDING_VALIDATION' END")},
                    {_sel("validation_notes", "NULL")},
                    {_sel("observed_moisture_before_pct", "NULL")},
                    {_sel("observed_moisture_after_pct", "NULL")},
                    {_sel("farmer_feedback", "NULL")},
                    {_sel("notes", "NULL")},
                    {_sel("reviewed_by", "NULL")},
                    {_sel("reviewed_at", "NULL")},
                    {_sel("created_at", "''")},
                    {_sel("updated_at", "NULL")}
                FROM irrigation_outcomes
                """
            )
            cur.execute("DROP TABLE irrigation_outcomes")
            cur.execute("ALTER TABLE irrigation_outcomes_new RENAME TO irrigation_outcomes")
    if connection.engine == "sqlite":
        cur = connection.cursor()
        for idx_sql in (
            "CREATE INDEX IF NOT EXISTS idx_executions_field_time ON irrigation_executions(field_id, created_at)",
            "CREATE INDEX IF NOT EXISTS idx_executions_farmer ON irrigation_executions(farmer_id)",
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_executions_unique_active_schedule ON irrigation_executions(schedule_id) WHERE execution_status <> 'CANCELLED'",
            "CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_field_time ON irrigation_outcomes(field_id, actual_irrigation_at)",
            "CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_review ON irrigation_outcomes(review_status, actual_irrigation_at)",
            "CREATE INDEX IF NOT EXISTS idx_irrigation_outcomes_schedule ON irrigation_outcomes(schedule_id)",
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_unique_execution ON irrigation_outcomes(execution_id) WHERE execution_id IS NOT NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED'",
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_outcomes_unique_schedule_no_exec ON irrigation_outcomes(schedule_id) WHERE schedule_id IS NOT NULL AND execution_id IS NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED'",
        ):
            cur.execute(idx_sql)
        cur.execute(
            """
            UPDATE irrigation_outcomes
               SET volume_source = CASE
                     WHEN UPPER(COALESCE(data_origin, '')) = 'SIMULATED'
                       OR UPPER(COALESCE(source, '')) = 'SIMULATED'
                       THEN 'SIMULATED'
                     WHEN UPPER(COALESCE(data_origin, '')) IN ('FARMER_REPORTED', 'OPERATOR_ENTERED', 'SENSOR_MEASURED')
                       THEN UPPER(data_origin)
                     ELSE 'UNVERIFIED_LEGACY'
                   END
             WHERE actual_volume_liters IS NOT NULL
               AND (volume_source IS NULL OR TRIM(volume_source) = '' OR UPPER(volume_source) = 'LIVE_INGEST')
            """
        )
        cur.execute(
            """
            UPDATE irrigation_outcomes
               SET data_origin = CASE
                     WHEN UPPER(COALESCE(source, '')) = 'SIMULATED' THEN 'SIMULATED'
                     ELSE 'FARMER_REPORTED'
                   END,
                   eligibility_status = CASE
                     WHEN review_status = 'REJECTED' THEN 'REJECTED'
                     ELSE 'NOT_ELIGIBLE'
                   END
             WHERE (
                 UPPER(COALESCE(data_origin, '')) = 'LIVE_INGEST'
                 OR UPPER(COALESCE(source, '')) = 'LIVE_INGEST'
               )
               AND (
                 UPPER(COALESCE(volume_source, '')) <> 'VERIFIED_FLOW_METER'
                 OR measurement_reference IS NULL
                 OR TRIM(measurement_reference) = ''
               )
            """
        )
    if connection.engine == "postgres":
        phase2a_migration = BASE_DIR / "lib" / "db" / "migrations" / "004_irrigation_methods_and_cycles.sql"
        if phase2a_migration.exists():
            connection.cursor().execute(phase2a_migration.read_text(encoding="utf-8"))
        phase2d_migration = BASE_DIR / "lib" / "db" / "migrations" / "005_execution_and_outcomes.sql"
        if phase2d_migration.exists():
            connection.cursor().execute(phase2d_migration.read_text(encoding="utf-8"))
        phase2d_vol_migration = BASE_DIR / "lib" / "db" / "migrations" / "006_volume_provenance.sql"
        if phase2d_vol_migration.exists():
            connection.cursor().execute(phase2d_vol_migration.read_text(encoding="utf-8"))
    connection.commit()
