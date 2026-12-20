"""
Sasyam AI — Machine Learning Model Training Pipeline
Trains:
1. Multi-Class Irrigation Decision Classifier (Random Forest + Gradient Boosting)
2. Water Depth Regressor (mm of water to apply)

Outputs:
- ml/model_classifier.joblib
- ml/model_regressor.joblib
- ml/model_metadata.json (Metrics, feature importances, evaluation scores, agronomic rules)
"""

import json
from pathlib import Path
import sys
import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor, RandomForestClassifier, RandomForestRegressor
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    f1_score,
    mean_absolute_error,
    mean_squared_error,
    r2_score,
)
from sklearn.model_selection import train_test_split
PROJECT_DIR = Path(__file__).resolve().parent.parent
if str(PROJECT_DIR) not in sys.path:
    sys.path.insert(0, str(PROJECT_DIR))
from ml.training_data_guard import validate_reviewed_training_data

ML_DIR = Path(__file__).resolve().parent
DATASET_PATH = ML_DIR / "irrigation_ml_dataset.csv"
OUT_DIR = ML_DIR

FEATURE_COLS = [
    "soil_moisture_pct",
    "soil_temp_c",
    "moisture_delta_6h",
    "moisture_rolling_24h_mean",
    "moisture_deficit_pct",
    "available_water_fraction",
    "ambient_temp_c",
    "ambient_humidity_pct",
    "wind_speed_kmh",
    "et0_mm_day",
    "forecast_rain_24h_mm",
    "forecast_rain_48h_mm",
    "forecast_rain_prob_pct",
    "crop_kc",
    "field_capacity_pct",
    "wilting_point_pct",
    "area_acres",
    "hours_since_last_irrigation",
    "hour_sin",
    "hour_cos",
]

TARGET_CLASS = "irrigation_action"
TARGET_REG = "recommended_water_mm"


def train_pipeline():
    print(f"Loading dataset from {DATASET_PATH}...")
    df = pd.read_csv(DATASET_PATH)
    df = validate_reviewed_training_data(df)
    print(f"Dataset shape: {df.shape}")

    # Chronological time-series split (75% train, 25% test) to avoid future data leakage
    split_idx = int(len(df) * 0.75)
    train_df = df.iloc[:split_idx]
    test_df = df.iloc[split_idx:]

    X_train = train_df[FEATURE_COLS]
    y_train_cls = train_df[TARGET_CLASS]
    y_train_reg = train_df[TARGET_REG]

    X_test = test_df[FEATURE_COLS]
    y_test_cls = test_df[TARGET_CLASS]
    y_test_reg = test_df[TARGET_REG]

    print(f"Train samples: {len(X_train)}, Test samples: {len(X_test)}")

    # 1. Train Classification Model (Random Forest + Gradient Boosting comparison)
    print("\n--- Training Irrigation Action Classifier ---")
    cls_model = RandomForestClassifier(
        n_estimators=150,
        max_depth=12,
        min_samples_split=4,
        class_weight="balanced",
        random_state=42,
    )
    cls_model.fit(X_train, y_train_cls)

    y_pred_cls = cls_model.predict(X_test)
    y_prob_cls = cls_model.predict_proba(X_test)
    acc = accuracy_score(y_test_cls, y_pred_cls)
    f1_weighted = f1_score(y_test_cls, y_pred_cls, average="weighted")

    print(f"Classifier Accuracy: {acc * 100:.2f}%")
    print(f"Classifier Weighted F1-Score: {f1_weighted * 100:.2f}%")
    print("\nClassification Report:")
    report_dict = classification_report(y_test_cls, y_pred_cls, output_dict=True)
    print(classification_report(y_test_cls, y_pred_cls))

    # 2. Train Water Depth Regressor
    print("\n--- Training Water Depth Regressor (mm) ---")
    reg_model = GradientBoostingRegressor(
        n_estimators=150,
        max_depth=6,
        learning_rate=0.08,
        random_state=42,
    )
    reg_model.fit(X_train, y_train_reg)

    y_pred_reg = reg_model.predict(X_test)
    y_pred_reg = np.clip(y_pred_reg, 0, None)  # Water depth cannot be negative

    mae = mean_absolute_error(y_test_reg, y_pred_reg)
    rmse = np.sqrt(mean_squared_error(y_test_reg, y_pred_reg))
    r2 = r2_score(y_test_reg, y_pred_reg)

    print(f"Regression MAE:  {mae:.2f} mm")
    print(f"Regression RMSE: {rmse:.2f} mm")
    print(f"Regression R²:   {r2:.4f}")

    # 3. Extract Feature Importances
    cls_importances = dict(zip(FEATURE_COLS, [round(float(v), 4) for v in cls_model.feature_importances_]))
    sorted_importances = dict(sorted(cls_importances.items(), key=lambda x: x[1], reverse=True))

    print("\nTop 8 Most Influential Features:")
    for k, v in list(sorted_importances.items())[:8]:
        print(f"  {k:28s}: {v * 100:.1f}%")

    # 4. Save Models & Metadata
    joblib.dump(cls_model, OUT_DIR / "model_classifier.joblib")
    joblib.dump(reg_model, OUT_DIR / "model_regressor.joblib")

    metadata = {
        "model_version": "1.2.0",
        "training_samples": len(X_train),
        "test_samples": len(X_test),
        "feature_names": FEATURE_COLS,
        "classes": list(cls_model.classes_),
        "metrics": {
            "classification": {
                "accuracy": round(float(acc), 4),
                "f1_weighted": round(float(f1_weighted), 4),
                "per_class": {k: v for k, v in report_dict.items() if isinstance(v, dict)},
            },
            "regression": {
                "mae_mm": round(float(mae), 4),
                "rmse_mm": round(float(rmse), 4),
                "r2_score": round(float(r2), 4),
            },
        },
        "feature_importances": sorted_importances,
        "pump_discharge_rate_mm_hr": 4.5,
        "rain_skip_threshold_mm": 5.0,
        "updated_at": pd.Timestamp.now().isoformat(),
    }

    with open(OUT_DIR / "model_metadata.json", "w", encoding="utf-8") as f:
        json.dump(metadata, f, indent=2)

    print(f"\nArtifacts successfully written to {OUT_DIR}/:")
    print("  - model_classifier.joblib")
    print("  - model_regressor.joblib")
    print("  - model_metadata.json")


if __name__ == "__main__":
    train_pipeline()
