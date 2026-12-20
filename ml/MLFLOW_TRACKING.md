# Sasyam AI - MLflow Model Tracking, Versioning & Governance

## 1. Executive Summary & Tracking Architecture
The Sasyam AI Machine Learning pipeline utilizes **MLflow 3.18.0** to version, evaluate, and track model artifacts across seasonal agricultural cycles. 

- **MLflow Tracking Backend:** Embedded SQLite Store (`sqlite:///ml/mlflow.db`)
- **Artifact Store:** Local directory (`ml/mlruns/`)
- **Active Experiment:** `Smart_Irrigation_ML_Pipeline`
- **Active Serving API:** FastAPI (`smart_irrigation_api.py`) exposing MLflow metadata at `GET /api/v1/models/mlflow/runs`.

```
                        ┌──────────────────────────────────────────────┐
                        │      Agronomic Telemetry & Forecasts         │
                        │    (Soil Moisture, Weather, Kc, Phenology)   │
                        └──────────────────────┬───────────────────────┘
                                               │
                                               ▼
                        ┌──────────────────────────────────────────────┐
                        │    Precision Feature Engineering Pipeline    │
                        │        (ml/feature_engineering.py)           │
                        └──────────────────────┬───────────────────────┘
                                               │
               ┌───────────────────────────────┼───────────────────────────────┐
               ▼                               ▼                               ▼
    ┌─────────────────────┐         ┌─────────────────────┐         ┌─────────────────────┐
    │    Random Forest    │         │  Gradient Boosting  │         │     PyTorch LSTM    │
    │ (Classifier & Reg)  │         │  (Sequential Trees) │         │ (Deep Recurrent Net)│
    └──────────┬──────────┘         └──────────┬──────────┘         └──────────┬──────────┘
               │                               │                               │
               └───────────────────────┬───────┴───────────────────────────────┘
                                       │
                                       ▼
                        ┌──────────────────────────────────────────────┐
                        │          MLflow Tracking & Logging           │
                        │     Runs, Parameters, Metrics & Models      │
                        │           (sqlite:///ml/mlflow.db)           │
                        └──────────────────────┬───────────────────────┘
                                               │
                                               ▼
                        ┌──────────────────────────────────────────────┐
                        │          FastAPI Model Serving API           │
                        │   Real-Time Ensemble + Schedule Optimizer    │
                        └──────────────────────────────────────────────┘
```

---

## 2. Multi-Model Benchmark Results

| Model Architecture | Model Role | Accuracy | F1-Score | MAE (mm) | RMSE (mm) | $R^2$ Score | Production Status |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| **Random Forest** | Dispatch Classifier & Regressor | **99.20%** | **99.19%** | 0.223 | 1.302 | **0.9885** | Production Ready (Classifier) |
| **Gradient Boosting** | High-Precision Regressor | — | — | **0.174** | **0.794** | **0.9957** | **Best Continuous Regressor** |
| **PyTorch LSTM** | 4-Step Sequence Recurrent Evaluator | — | — | 1.156 | 3.173 | **0.9314** | Production Ready (Sequence Model) |

### Ensemble Blending Weights
For real-time operational deployment, predictions are synthesized via an agronomic ensemble:
$$\text{Recommended Depth (mm)} = 0.55 \times \text{Depth}_{\text{GB}} + 0.35 \times \text{Depth}_{\text{RF}} + 0.10 \times \text{Depth}_{\text{LSTM}}$$
*(Zeroed out automatically whenever Random Forest Classifier predicts `NO_IRRIGATION`)*.

---

## 3. Logged MLflow Runs & Artifacts

All runs are recorded with hyperparameters, validation loss, convergence metrics, and serialised model binaries:

1. **`Random_Forest_Ensemble`**:
   - `model_type`: `"Random_Forest"`
   - `n_estimators`: `150`
   - `max_depth`: `16`
   - Metrics: `clf_accuracy: 0.992`, `clf_f1_weighted: 0.9919`, `reg_mae: 0.2226`, `reg_rmse: 1.3021`, `reg_r2: 0.9885`
   - Artifacts: `model_rf_classifier.joblib`, `model_rf_regressor.joblib`

2. **`Gradient_Boosting_Regressor`**:
   - `model_type`: `"Gradient_Boosting"`
   - `n_estimators`: `200`
   - `learning_rate`: `0.08`
   - `max_depth`: `5`
   - Metrics: `reg_mae: 0.1735`, `reg_rmse: 0.7941`, `reg_r2: 0.9957`
   - Artifact: `model_gb_regressor.joblib`

3. **`PyTorch_LSTM_Regressor`**:
   - `model_type`: `"PyTorch_LSTM"`
   - `seq_len`: `4`
   - `hidden_dim`: `64`
   - `num_layers`: `2`
   - `epochs`: `35`
   - Metrics: `reg_mae: 1.1556`, `reg_rmse: 3.1734`, `reg_r2: 0.9314`
   - Artifacts: `model_lstm_regressor.pt`, `lstm_preprocessor.joblib`

---

## 4. How to Launch the MLflow Web Dashboard

To launch and explore the visual MLflow UI with interactive metric loss curves, run comparisons, and model lineage:

```bash
# In your terminal or command prompt:
mlflow ui --backend-store-uri sqlite:///ml/mlflow.db --port 5000
```
Then navigate to: **`http://127.0.0.1:5000`** in your browser.

---

## 5. Automated Iterative Improvement & Retraining

As new seasonal telemetry arrives from IoT sensor nodes:

### Method A: REST API Trigger (Zero Downtime)
Invoke the asynchronous retraining endpoint on the FastAPI server:
```bash
curl -X POST http://127.0.0.1:8000/api/v1/models/retrain
```
*The endpoint spawns background retraining, compares test loss against the active baseline, logs the new run version in MLflow, and hot-swaps the model in memory.*

### Method B: CLI Pipeline Execution
```bash
python ml/train_models_multi.py
```
This re-computes features across the latest records in `ml/irrigation_ml_dataset.csv`, logs a new run in `sqlite:///ml/mlflow.db`, and regenerates `ml/multi_model_benchmark.json`.
