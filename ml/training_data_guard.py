from typing import Any


REQUIRED_TRAINING_PROVENANCE = {
    "outcome_id",
    "actual_irrigation_at",
    "data_origin",
    "review_status",
    "eligibility_status",
    "actual_volume_liters",
    "volume_source",
    "measurement_reference",
}


def validate_reviewed_training_data(dataframe: Any) -> Any:
    import numpy as np
    import pandas as pd

    missing = REQUIRED_TRAINING_PROVENANCE.difference(dataframe.columns)
    if missing:
        raise ValueError(
            "Training is blocked: dataset lacks verified irrigation-outcome provenance "
            f"columns: {', '.join(sorted(missing))}."
        )

    if len(dataframe) == 0:
        raise ValueError("Training is blocked: no verified training outcomes available.")

    outcome_ids = dataframe["outcome_id"]
    if outcome_ids.isna().any() or outcome_ids.astype(str).str.strip().eq("").any():
        raise ValueError("Training is blocked: outcome IDs must be present and non-empty.")
    if outcome_ids.astype(str).str.strip().duplicated().any():
        raise ValueError("Training is blocked: outcome IDs must be unique.")

    origins = dataframe["data_origin"].astype(str).str.strip().str.upper()
    reviews = dataframe["review_status"].astype(str).str.strip().str.upper()
    eligibilities = dataframe["eligibility_status"].astype(str).str.strip().str.upper()
    volume_sources = dataframe["volume_source"].astype(str).str.strip().str.upper()
    refs = dataframe["measurement_reference"]

    if not origins.eq("LIVE_INGEST").all():
        raise ValueError("Training is blocked: every sample must have data_origin='LIVE_INGEST'.")
    if not reviews.eq("APPROVED").all():
        raise ValueError("Training is blocked: every outcome must be reviewed and APPROVED.")
    if not eligibilities.eq("VALIDATED").all():
        raise ValueError("Training is blocked: every outcome must have eligibility_status='VALIDATED'.")
    if not volume_sources.eq("VERIFIED_FLOW_METER").all():
        raise ValueError(
            "Training is blocked: every sample must have volume_source='VERIFIED_FLOW_METER'."
        )
    if refs.isna().any() or refs.astype(str).str.strip().eq("").any():
        raise ValueError(
            "Training is blocked: every sample must carry a non-empty measurement_reference."
        )

    raw_volumes = dataframe["actual_volume_liters"]
    if raw_volumes.map(lambda value: isinstance(value, (bool, np.bool_))).any():
        raise ValueError(
            "Training is blocked: every sample must have a positive, finite, non-null actual_volume_liters."
        )

    volumes = pd.to_numeric(raw_volumes, errors="coerce")
    if volumes.isna().any():
        raise ValueError(
            "Training is blocked: every sample must have a positive, finite, non-null actual_volume_liters."
        )

    volumes_float = volumes.to_numpy(dtype=float)
    if not np.isfinite(volumes_float).all() or (volumes_float <= 0).any():
        raise ValueError(
            "Training is blocked: every sample must have a positive, finite, non-null actual_volume_liters."
        )

    timestamps = pd.to_datetime(dataframe["actual_irrigation_at"], errors="coerce", utc=True)
    if timestamps.isna().any():
        raise ValueError("Training is blocked: every approved outcome needs a valid timestamp.")

    return (
        dataframe.assign(_training_timestamp=timestamps)
        .sort_values("_training_timestamp", kind="stable")
        .drop(columns=["_training_timestamp"])
        .reset_index(drop=True)
    )
