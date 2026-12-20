import math
from typing import Optional


def calculate_required_water_volume_liters(
    water_depth_mm: float,
    field_area_m2: float,
    irrigation_efficiency: float = 1.0,
) -> float:
    """Compute required irrigation water volume in liters using decimal irrigation efficiency."""
    if (
        not math.isfinite(water_depth_mm)
        or water_depth_mm < 0
        or not math.isfinite(field_area_m2)
        or field_area_m2 <= 0
        or not math.isfinite(irrigation_efficiency)
        or not 0 < irrigation_efficiency <= 1.0
    ):
        raise ValueError("Water depth, field area, and decimal irrigation efficiency must be valid.")
    return (water_depth_mm * field_area_m2) / irrigation_efficiency


def calculate_pump_runtime_minutes(
    volume_liters: float,
    flow_rate_liters_per_min: Optional[float],
) -> Optional[float]:
    if flow_rate_liters_per_min is None:
        return None
    if (
        not math.isfinite(volume_liters)
        or volume_liters < 0
        or not math.isfinite(flow_rate_liters_per_min)
        or flow_rate_liters_per_min <= 0
    ):
        raise ValueError("Water volume and measured flow rate must be finite and valid.")
    return volume_liters / flow_rate_liters_per_min


def format_pump_runtime(runtime_minutes: Optional[float]) -> str:
    """Format pump operating duration in hours and minutes without minute overflow."""
    if runtime_minutes is None:
        return "Unavailable: configure field flow rate"
    if not math.isfinite(runtime_minutes) or runtime_minutes < 0:
        raise ValueError("Pump runtime must be a non-negative finite duration.")
    total_mins = int(round(runtime_minutes))
    hrs = total_mins // 60
    mins = total_mins % 60
    return f"{hrs}h {mins}m" if hrs > 0 else f"{mins}m"
