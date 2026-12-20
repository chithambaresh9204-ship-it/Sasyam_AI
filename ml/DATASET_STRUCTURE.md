# Sasyam AI — ML Irrigation Prediction Dataset Structure

This specification defines the supervised machine learning dataset schema for **Smart Irrigation Prediction** (both **irrigation trigger classification** and **optimal water-depth / pump-duration regression**). It aligns directly with the Sasyam AI PostgreSQL database (`Smart_Irrigation`) and agronomic constants in `lib/config.ts`.

---

## 1. Prediction Tasks & Model Targets

A single unified feature table supports **three downstream ML tasks**:

| Task Type | Target Column | Values / Unit | Recommended Models |
| :--- | :--- | :--- | :--- |
| **Binary Classification** | `irrigation_needed` | `0` (No / Skip), `1` (Irrigate) | XGBoost, LightGBM, Random Forest |
| **Multi-Class Classification** | `irrigation_action` | `SKIP_RAIN`, `HOLD_OPTIMAL`, `REDUCE_DOSE`, `IRRIGATE_FULL` | LightGBM, CatBoost, MLP |
| **Regression** | `recommended_water_mm` | Continuous (`0.0` – `60.0` mm) | XGBoost Regressor, Gradient Boosting |
| **Regression (Operational)** | `recommended_pump_duration_min` | Continuous (`0` – `480` min) | Derived or Direct Regressor |

---

## 2. Complete Data Dictionary (36 Columns)

### Group A — Identifiers & Temporal Metadata (Excluded from raw tree splits; used for grouping & time-series splits)

| Column Name | Data Type | Unit / Format | Description | Source |
| :--- | :--- | :--- | :--- | :--- |
| `record_id` | `STRING` | UUID / Seq | Unique training sample identifier | Pipeline |
| `field_id` | `STRING` | e.g. `field_01` | Registered agricultural plot ID (used for GroupKFold) | `fields.id` |
| `sensor_id` | `STRING` | e.g. `SNS-F1-001` | Bound IoT hardware node ID | `sensors.id` |
| `timestamp_utc` | `TIMESTAMP` | ISO-8601 UTC | Observation timestamp (normalized to UTC) | `telemetry_history.timestamp` |

### Group B — Real-Time & Rolling IoT Telemetry Features

| Column Name | Data Type | Valid Range | Unit | Engineering / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `soil_moisture_pct` | `FLOAT` | `0.0 – 100.0` | `% VWC` | Current volumetric water content from root-zone sensor |
| `soil_temp_c` | `FLOAT` | `-10.0 – 65.0` | `°C` | Root-zone soil temperature (affects root uptake & evaporation) |
| `moisture_delta_6h` | `FLOAT` | `-40.0 – +40.0` | `%` | `soil_moisture_pct(t) - soil_moisture_pct(t - 6h)` (depletion rate) |
| `moisture_rolling_24h_mean` | `FLOAT` | `0.0 – 100.0` | `% VWC` | 24-hour rolling average soil moisture |
| `moisture_deficit_pct` | `FLOAT` | `-20.0 – +50.0` | `%` | `field_capacity_pct - soil_moisture_pct` (water needed to reach FC) |
| `available_water_fraction` | `FLOAT` | `0.0 – 1.2` | Ratio | `(soil_moisture_pct - wilting_point_pct) / (field_capacity_pct - wilting_point_pct)` |
| `is_interpolated` | `INT (0/1)` | `0, 1` | Flag | `1` if missing telemetry tick was linearly interpolated |
| `sensor_age_minutes` | `FLOAT` | `0.0 – 1440.0` | `min` | Data freshness (`> 15` = STALE, `> 30` = OFFLINE) |

### Group C — Weather & Forecast Features (OpenWeatherMap / Open-Meteo / Tomorrow.io)

| Column Name | Data Type | Valid Range | Unit | Engineering / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `ambient_temp_c` | `FLOAT` | `-10.0 – 55.0` | `°C` | Current ambient air temperature |
| `ambient_humidity_pct` | `FLOAT` | `0.0 – 100.0` | `% RH` | Current relative humidity (drives vapor pressure deficit) |
| `wind_speed_kmh` | `FLOAT` | `0.0 – 120.0` | `km/h` | Wind speed at 2m height (drives evapotranspiration) |
| `et0_mm_day` | `FLOAT` | `0.5 – 12.0` | `mm/day` | FAO-56 Penman-Monteith reference evapotranspiration |
| `rain_past_24h_mm` | `FLOAT` | `0.0 – 300.0` | `mm` | Cumulative observed rainfall over the past 24 hours |
| `forecast_rain_24h_mm` | `FLOAT` | `0.0 – 300.0` | `mm` | Forecasted rainfall in the next 24 hours |
| `forecast_rain_48h_mm` | `FLOAT` | `0.0 – 500.0` | `mm` | Forecasted rainfall in the next 48 hours (Rain-Skip threshold: `>= 5.0 mm`) |
| `forecast_rain_prob_pct` | `FLOAT` | `0.0 – 100.0` | `%` | Peak precipitation probability in next 48 hours |

### Group D — Agronomic & Static Field Configuration Features

| Column Name | Data Type | Valid Values / Range | Unit | Engineering / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `crop_type` | `CATEGORY` | `Sugarcane`, `Cotton`, `Paddy`, `Wheat`, `Maize`, `Groundnut`, `Soybean`, `Tomato` | Enum | One-hot or native categorical encoding |
| `crop_stage` | `CATEGORY` | `Initial`, `Development`, `Mid-season`, `Late-season` | FAO Enum | Ordinal (`0–3`) or one-hot encoded |
| `crop_kc` | `FLOAT` | `0.30 – 1.25` | Coeff | FAO-56 Crop Coefficient ($K_c$) mapped from `(crop_type, crop_stage)` |
| `soil_type` | `CATEGORY` | `Sandy`, `Sandy Loam`, `Loamy`, `Clay Loam`, `Clay`, `Black Soil` | Enum | Defines water retention curve |
| `field_capacity_pct` | `FLOAT` | `14.0 – 40.0` | `% VWC` | Upper limit of soil moisture retention |
| `wilting_point_pct` | `FLOAT` | `5.0 – 24.0` | `% VWC` | Permanent wilting point (crop stress threshold) |
| `area_acres` | `FLOAT` | `0.01 – 50000.0` | `acres` | Used to convert depth (`mm`) to total water volume (`liters`) |

### Group E — Temporal & Operational History Features

| Column Name | Data Type | Valid Range | Unit | Engineering / Notes |
| :--- | :--- | :--- | :--- | :--- |
| `hour_sin` / `hour_cos` | `FLOAT` | `-1.0 – +1.0` | Cyclical | $\sin(2\pi \cdot \text{hour}/24)$, $\cos(2\pi \cdot \text{hour}/24)$ (captures dawn/dusk evaporation) |
| `day_of_year_sin` / `day_of_year_cos` | `FLOAT` | `-1.0 – +1.0` | Cyclical | Captures Kharif / Rabi / Zaid seasonal shifts |
| `hours_since_last_irrigation` | `FLOAT` | `0.0 – 720.0` | `hours` | Prevents pump short-cycling and root waterlogging |

### Group F — Ground-Truth Target Labels

| Column Name | Data Type | Values / Range | Description |
| :--- | :--- | :--- | :--- |
| `irrigation_needed` | `INT (0/1)` | `0` or `1` | Binary trigger for automated solenoid valve / pump |
| `irrigation_action` | `CATEGORY` | `SKIP_RAIN`, `HOLD_OPTIMAL`, `REDUCE_DOSE`, `IRRIGATE_FULL` | Explainable agronomic advisory label |
| `recommended_water_mm` | `FLOAT` | `0.0 – 60.0` | Net irrigation depth required: $\max(0, \text{Deficit}_{mm} + ET_c - \text{EffectiveRain}_{48h})$ |
| `recommended_pump_duration_min` | `INT` | `0 – 480` | Operational pump run-time assuming `4.5 mm/hr` drip discharge rate |

---

## 3. Agronomic Labeling Physics (FAO-56 Water Balance)

To ensure ML labels are scientifically valid and prevent data leakage:

1. **Crop Evapotranspiration ($ET_c$):**
   $$ET_c = ET_0 \times K_c$$
2. **Available Water Capacity ($AWC$) & Depletion ($RAW$):**
   $$\text{AWC} = \text{FC} - \text{PWP}, \qquad \text{Available Fraction} = \frac{\theta_{\text{current}} - \text{PWP}}{\text{FC} - \text{PWP}}$$
3. **Effective Forecast Rainfall:**
   $$P_{\text{eff}} = 0.80 \times \text{forecast\_rain\_48h\_mm} \times \frac{\text{forecast\_rain\_prob\_pct}}{100}$$
4. **Net Irrigation Depth (assuming 300 mm active root depth):**
   $$D_{\text{net}} = \max\!\left(0,\; (\text{FC} - \theta_{\text{current}}) \times 3.0 + ET_c - P_{\text{eff}}\right)$$
5. **Action Policy Mapping:**
   - `SKIP_RAIN` (`irrigation_needed = 0`): `forecast_rain_48h_mm >= 5.0` AND `soil_moisture_pct > wilting_point_pct + 1.5`
   - `HOLD_OPTIMAL` (`irrigation_needed = 0`): `available_water_fraction >= 0.55`
   - `REDUCE_DOSE` (`irrigation_needed = 1`): `available_water_fraction < 0.55` AND `2.0 <= forecast_rain_48h_mm < 5.0`
   - `IRRIGATE_FULL` (`irrigation_needed = 1`): `available_water_fraction < 0.55` AND `forecast_rain_48h_mm < 2.0` (or emergency wilting override when `soil_moisture_pct <= wilting_point_pct + 1.5`)

---

## 4. Data Cleaning, Splitting & Anti-Leakage Rules

1. **Outlier Filtering**: Exclude rows where `is_spike_flagged = TRUE` (moisture jump `> 20%` in 1 tick while `pump_state = 'OFF'`) or where physical bounds (`0–100%` moisture, `-10 to 65°C` temp) are violated.
2. **Missing Value Imputation**:
   - Short telemetry gaps (`<= 3` ticks / 45 min): linear interpolation (`is_interpolated = 1`).
   - Prolonged offline periods (`> 30 min`): drop from training set (`sensor_age_minutes > 30`).
   - Weather API outage: fall back to cached 48h forecast or regional seasonal median, flag `weather_stale`.
3. **Train / Validation / Test Split (CRITICAL — Never Random Split Time-Series!)**:
   - **Temporal Split**: First `70%` chronological timestamps → Train, next `15%` → Validation, final `15%` → Test.
   - **Spatial Generalization Check**: Hold out at least 1 unseen `field_id` (`GroupKFold`) to verify the model generalizes across new farms and soil profiles.
4. **Class Imbalance Handling**: Irrigation events typically make up `15–30%` of hourly rows. Use `class_weight='balanced'` or `scale_pos_weight` in XGBoost/LightGBM and evaluate with **PR-AUC / F1-Score** (classification) and **MAE / RMSE in mm** (regression), plus **Water Saved (%)** vs fixed-schedule baseline.
