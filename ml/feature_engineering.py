"""
Sasyam AI - Precision Agronomic Feature Engineering Pipeline
Combines soil moisture physics, weather forecast matrices, crop phenology,
and historical irrigation consumption patterns into ML-ready feature vectors.
"""

import numpy as np
import pandas as pd
from typing import Dict, List, Tuple, Union

# Agronomic Constants
CROP_KC_TABLE = {
    'Sugarcane': {'Initial': 0.40, 'Development': 0.85, 'Mid-season': 1.25, 'Late-season': 0.75},
    'Cotton':    {'Initial': 0.35, 'Development': 0.75, 'Mid-season': 1.15, 'Late-season': 0.60},
    'Paddy':     {'Initial': 1.05, 'Development': 1.10, 'Mid-season': 1.20, 'Late-season': 0.90},
    'Wheat':     {'Initial': 0.30, 'Development': 0.75, 'Mid-season': 1.15, 'Late-season': 0.40},
    'Maize':     {'Initial': 0.30, 'Development': 0.75, 'Mid-season': 1.20, 'Late-season': 0.50},
    'Groundnut': {'Initial': 0.40, 'Development': 0.75, 'Mid-season': 1.15, 'Late-season': 0.60},
    'Soybean':   {'Initial': 0.40, 'Development': 0.80, 'Mid-season': 1.15, 'Late-season': 0.50},
    'Tomato':    {'Initial': 0.60, 'Development': 0.85, 'Mid-season': 1.15, 'Late-season': 0.80},
}

SOIL_PROFILES = {
    'Sandy':      {'fc': 14.0, 'pwp': 5.0,  'ksat_mm_hr': 30.0},
    'Sandy Loam': {'fc': 20.0, 'pwp': 9.0,  'ksat_mm_hr': 18.0},
    'Loamy':      {'fc': 28.0, 'pwp': 13.0, 'ksat_mm_hr': 10.0},
    'Clay Loam':  {'fc': 34.0, 'pwp': 19.0, 'ksat_mm_hr': 6.0},
    'Clay':       {'fc': 40.0, 'pwp': 24.0, 'ksat_mm_hr': 2.5},
    'Black Soil': {'fc': 38.0, 'pwp': 22.0, 'ksat_mm_hr': 4.0},
}

ROOT_DEPTH_METERS = {
    'Sugarcane': 1.20,
    'Cotton':    0.90,
    'Paddy':     0.45,
    'Wheat':     0.80,
    'Maize':     0.85,
    'Groundnut': 0.60,
    'Soybean':   0.65,
    'Tomato':    0.60,
}

PUMP_RATE_MM_PER_HR = 4.5
LITERS_PER_ACRE_MM = 4046.86


def compute_vapor_pressure_deficit(temp_c: float, humidity_pct: float) -> float:
    """Computes Vapor Pressure Deficit (VPD in kPa) using Tetens equation."""
    t = float(temp_c)
    rh = max(5.0, min(100.0, float(humidity_pct)))
    es = 0.61078 * np.exp((17.27 * t) / (t + 237.3))
    ea = es * (rh / 100.0)
    return round(float(max(0.0, es - ea)), 3)


def engineer_features(df: pd.DataFrame) -> pd.DataFrame:
    """
    Transforms raw telemetry, weather, crop, and soil records into
    high-dimensional engineered feature vectors for ML models.
    """
    df = df.copy()

    # 1. Soil Moisture Physics Features
    # Available Water Capacity (AWC) range
    df['awc_range'] = df['field_capacity_pct'] - df['wilting_point_pct']
    df['awc_range'] = df['awc_range'].clip(lower=1.0)

    # Relative Soil Water Content (fraction 0 to 1 between PWP and FC)
    df['rswc_fraction'] = (df['soil_moisture_pct'] - df['wilting_point_pct']) / df['awc_range']
    df['rswc_fraction'] = df['rswc_fraction'].clip(lower=-0.2, upper=1.5)

    # Moisture deficit to Field Capacity (FC)
    df['moisture_deficit_fc'] = (df['field_capacity_pct'] - df['soil_moisture_pct']).clip(lower=0.0)

    # Moisture deficit to Saturation (~1.25x Field Capacity)
    df['moisture_deficit_sat'] = (df['field_capacity_pct'] * 1.25 - df['soil_moisture_pct']).clip(lower=0.0)

    # Wilting Danger Index (distance to PWP, negative indicates lethal stress)
    df['wilting_danger_margin'] = df['soil_moisture_pct'] - df['wilting_point_pct']

    # 2. Weather & Atmospheric Demand Features
    # Vapor Pressure Deficit (VPD)
    df['vpd_kpa'] = [
        compute_vapor_pressure_deficit(t, h)
        for t, h in zip(df['ambient_temp_c'], df['ambient_humidity_pct'])
    ]

    # Effective Rainfall Infiltration (FAO-56 80% discounted infiltration)
    df['effective_rain_48h_mm'] = np.where(
        df['forecast_rain_48h_mm'] >= 2.0,
        0.80 * df['forecast_rain_48h_mm'] * (df['forecast_rain_prob_pct'] / 100.0),
        0.0
    )

    # Net Atmospheric Water Balance (Potential Rain - ET0)
    df['net_atmospheric_balance_mm'] = df['effective_rain_48h_mm'] - (df['et0_mm_day'] * 2.0)

    # 3. Crop Growth Stage & Phenology Features
    # Resolve Kc from stage if missing
    if 'crop_kc' not in df.columns or df['crop_kc'].isnull().any():
        df['crop_kc'] = [
            CROP_KC_TABLE.get(c, {}).get(s, 1.0)
            for c, s in zip(df['crop_type'], df['crop_stage'])
        ]

    # Actual Crop Evapotranspiration (ETc = Kc * ET0)
    df['etc_mm_day'] = (df['et0_mm_day'] * df['crop_kc']).round(2)

    # Effective Root Depth (Zr)
    df['root_depth_m'] = [ROOT_DEPTH_METERS.get(c, 0.75) for c in df['crop_type']]

    # Total Available Water in Root Zone (TAW = 1000 * (FC - PWP) * Zr)
    df['root_zone_taw_mm'] = 10.0 * df['awc_range'] * df['root_depth_m']

    # Readily Available Water (RAW = 0.50 * TAW under MAD 50%)
    df['root_zone_raw_mm'] = 0.50 * df['root_zone_taw_mm']

    # Water Stress Factor (Ks: 1.0 = unstressed, <1.0 = transpiration curtailed)
    df['water_stress_factor_ks'] = np.where(
        df['rswc_fraction'] >= 0.50,
        1.0,
        np.clip(df['rswc_fraction'] / 0.50, 0.0, 1.0)
    )

    # 4. Historical Usage & Pumping Dynamics
    # Time since last irrigation scaled (saturation proxy)
    df['drought_stress_index'] = (
        (df['hours_since_last_irrigation'].clip(upper=168.0) / 168.0) * (1.0 - df['rswc_fraction'])
    ).round(4)

    # Hydraulic infiltration rate from soil profile
    df['soil_ksat_mm_hr'] = [
        SOIL_PROFILES.get(s, {}).get('ksat_mm_hr', 10.0) for s in df['soil_type']
    ]

    # Theoretical maximum continuous application depth before ponding (depth = ksat * 2.5 hr)
    df['max_safe_single_dose_mm'] = (df['soil_ksat_mm_hr'] * 2.2).clip(lower=12.0, upper=80.0)

    # Total volume in liters required per acre for full FC recharge
    df['recharge_liters_per_acre'] = (
        df['moisture_deficit_fc'] * 2.8 * LITERS_PER_ACRE_MM
    ).round(0)

    return df


# Explicit Feature Sets for Models
NUMERIC_FEATURES = [
    'soil_moisture_pct',
    'soil_temp_c',
    'moisture_delta_6h',
    'moisture_rolling_24h_mean',
    'moisture_deficit_fc',
    'rswc_fraction',
    'awc_range',
    'wilting_danger_margin',
    'ambient_temp_c',
    'ambient_humidity_pct',
    'wind_speed_kmh',
    'vpd_kpa',
    'et0_mm_day',
    'etc_mm_day',
    'forecast_rain_24h_mm',
    'forecast_rain_48h_mm',
    'forecast_rain_prob_pct',
    'effective_rain_48h_mm',
    'net_atmospheric_balance_mm',
    'crop_kc',
    'root_depth_m',
    'root_zone_taw_mm',
    'root_zone_raw_mm',
    'water_stress_factor_ks',
    'hours_since_last_irrigation',
    'drought_stress_index',
    'soil_ksat_mm_hr',
    'max_safe_single_dose_mm',
    'area_acres',
    'hour_sin',
    'hour_cos',
    'day_of_year_sin',
    'day_of_year_cos',
]

CATEGORICAL_FEATURES = ['crop_type', 'crop_stage', 'soil_type']

TARGET_CLASSIFICATION = 'irrigation_action'
TARGET_REGRESSION_VOLUME = 'recommended_water_mm'
