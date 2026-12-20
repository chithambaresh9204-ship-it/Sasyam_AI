import unittest

import pandas as pd

from ml.training_data_guard import validate_reviewed_training_data


def _valid_row(**overrides):
    base = {
        "outcome_id": "out-1",
        "actual_irrigation_at": "2026-03-01T10:00:00Z",
        "data_origin": "LIVE_INGEST",
        "review_status": "APPROVED",
        "eligibility_status": "VALIDATED",
        "actual_volume_liters": 4200.0,
        "volume_source": "VERIFIED_FLOW_METER",
        "measurement_reference": "flow-meter-node-1-seq-42",
    }
    base.update(overrides)
    return base


class TrainingDataGuardTests(unittest.TestCase):
    def test_requires_verified_flow_meter_live_outcomes_and_sorts_chronologically(self):
        dataframe = pd.DataFrame(
            [
                _valid_row(outcome_id="later", actual_irrigation_at="2026-03-02T10:00:00Z"),
                _valid_row(outcome_id="earlier", actual_irrigation_at="2026-03-01T10:00:00Z"),
            ]
        )

        result = validate_reviewed_training_data(dataframe)

        self.assertEqual(result["outcome_id"].tolist(), ["earlier", "later"])
        self.assertNotIn("_training_timestamp", result.columns)

    def test_rejects_missing_or_non_finite_or_non_positive_volume(self):
        invalid_volumes = [
            None,
            0.0,
            -10.0,
            float("nan"),
            float("inf"),
            float("-inf"),
            "not-a-number",
            "inf",
            "-inf",
            True,
        ]
        for bad_vol in invalid_volumes:
            with self.subTest(bad_vol=bad_vol):
                df = pd.DataFrame([_valid_row(actual_volume_liters=bad_vol)])
                with self.assertRaisesRegex(ValueError, "actual_volume_liters"):
                    validate_reviewed_training_data(df)

    def test_rejects_duplicate_outcome_ids(self):
        df = pd.DataFrame(
            [
                _valid_row(outcome_id="dup-1", actual_irrigation_at="2026-03-01T10:00:00Z"),
                _valid_row(outcome_id="dup-1", actual_irrigation_at="2026-03-02T10:00:00Z"),
            ]
        )
        with self.assertRaisesRegex(ValueError, "unique"):
            validate_reviewed_training_data(df)

    def test_rejects_missing_or_non_flow_meter_volume_source(self):
        missing_col = pd.DataFrame([_valid_row()]).drop(columns=["volume_source"])
        with self.assertRaisesRegex(ValueError, "volume_source"):
            validate_reviewed_training_data(missing_col)

        farmer_vol = pd.DataFrame([_valid_row(volume_source="FARMER_REPORTED")])
        with self.assertRaisesRegex(ValueError, "VERIFIED_FLOW_METER"):
            validate_reviewed_training_data(farmer_vol)

        soil_vol = pd.DataFrame([_valid_row(volume_source="SENSOR_MEASURED")])
        with self.assertRaisesRegex(ValueError, "VERIFIED_FLOW_METER"):
            validate_reviewed_training_data(soil_vol)

    def test_rejects_missing_measurement_reference(self):
        no_ref = pd.DataFrame([_valid_row(measurement_reference="")])
        with self.assertRaisesRegex(ValueError, "measurement_reference"):
            validate_reviewed_training_data(no_ref)

    def test_rejects_non_validated_or_unapproved_or_non_live_outcomes(self):
        for kwargs, msg in [
            ({"data_origin": "FARMER_REPORTED"}, "LIVE_INGEST"),
            ({"data_origin": "OPERATOR_ENTERED"}, "LIVE_INGEST"),
            ({"data_origin": "SIMULATED"}, "LIVE_INGEST"),
            ({"data_origin": "UNVERIFIED_LEGACY"}, "LIVE_INGEST"),
            ({"review_status": "PENDING"}, "APPROVED"),
            ({"review_status": "REJECTED"}, "APPROVED"),
            ({"eligibility_status": "NOT_ELIGIBLE"}, "VALIDATED"),
        ]:
            df = pd.DataFrame([_valid_row(**kwargs)])
            with self.assertRaisesRegex(ValueError, msg):
                validate_reviewed_training_data(df)


if __name__ == "__main__":
    unittest.main()
