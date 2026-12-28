from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional

if __package__:
    from .base import SliceResult, UNTRUSTED_3D_NOTE, format_duration_short
    from .. import mesh_utils
else:
    from base import SliceResult, UNTRUSTED_3D_NOTE, format_duration_short  # type: ignore
    import mesh_utils  # type: ignore


DEFAULT_LAYER_HEIGHT_MM = 0.2
DEFAULT_WALL_LOOPS = 2
DEFAULT_INFILL_PERCENT = 15.0
DEFAULT_NOZZLE_DIAMETER_MM = 0.4
DEFAULT_FILAMENT_DENSITY = 1.24
DEFAULT_FILAMENT_DIAMETER_MM = 1.75
DEFAULT_VOLUMETRIC_FLOW_MM3_S = 10.0


def _bounded_float(value: Any, fallback: float, min_val: float, max_val: float) -> float:
    if value is None or isinstance(value, bool):
        return fallback
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return fallback
    if not math.isfinite(parsed):
        return fallback
    return max(min_val, min(max_val, parsed))


def estimate_slice_metrics(
    model_path: Path,
    extension: str,
    *,
    layer_height_mm: Optional[float] = None,
    wall_loops: Optional[int] = None,
    infill_percent: Optional[float] = None,
    filament_density: Optional[float] = None,
    filament_name: str = "PLA",
    nozzle_diameter_mm: Optional[float] = None,
    filament_diameter_mm: float = DEFAULT_FILAMENT_DIAMETER_MM,
    volumetric_flow_mm3_s: float = DEFAULT_VOLUMETRIC_FLOW_MM3_S,
    reason: Optional[str] = None,
    profile_used: Optional[Dict[str, Optional[str]]] = None,
) -> SliceResult:
    """Compute a clearly labeled approximate geometric slicing estimate without a slicer binary."""
    lh = _bounded_float(layer_height_mm, DEFAULT_LAYER_HEIGHT_MM, 0.04, 1.2)
    nozzle = _bounded_float(nozzle_diameter_mm, DEFAULT_NOZZLE_DIAMETER_MM, 0.1, 2.0)
    infill_pct = _bounded_float(infill_percent, DEFAULT_INFILL_PERCENT, 0.0, 100.0)
    density = _bounded_float(filament_density, DEFAULT_FILAMENT_DENSITY, 0.1, 25.0)
    loops = max(1, min(20, int(wall_loops) if isinstance(wall_loops, (int, float)) and not isinstance(wall_loops, bool) else DEFAULT_WALL_LOOPS))

    mesh, _ = mesh_utils.load_3d_mesh(model_path, extension)
    extents = mesh.extents
    dim_x = float(extents[0]) if len(extents) > 0 and math.isfinite(extents[0]) else 0.0
    dim_y = float(extents[1]) if len(extents) > 1 and math.isfinite(extents[1]) else 0.0
    dim_z = float(extents[2]) if len(extents) > 2 and math.isfinite(extents[2]) else 0.0

    warnings: List[str] = [
        "Approximate geometric estimate — install OrcaSlicer, Bambu Studio, or PrusaSlicer for exact slicing."
    ]
    if reason:
        warnings.append(reason)

    is_watertight = bool(mesh.is_watertight)
    raw_volume_mm3 = abs(float(mesh.volume)) if len(mesh.faces) > 0 and math.isfinite(float(mesh.volume)) else 0.0
    if not is_watertight or raw_volume_mm3 <= 0.0:
        bbox_mm3 = max(0.0, dim_x * dim_y * dim_z)
        if raw_volume_mm3 <= 0.0:
            raw_volume_mm3 = bbox_mm3 * 0.35
        warnings.append("Mesh is not watertight; volume heuristic accuracy is reduced.")

    surface_area_mm2 = float(mesh.area) if math.isfinite(float(mesh.area)) else 0.0
    line_width_mm = nozzle * 1.05
    # Heuristic shell thickness combining perimeters and top/bottom skin without over-counting thin features.
    shell_volume_mm3 = min(raw_volume_mm3, surface_area_mm2 * loops * line_width_mm * 0.65)
    interior_mm3 = max(0.0, raw_volume_mm3 - shell_volume_mm3)
    extruded_mm3 = shell_volume_mm3 + interior_mm3 * (infill_pct / 100.0)

    layer_count = max(1, int(math.ceil(dim_z / lh))) if dim_z > 0 else 1
    filament_cm3 = extruded_mm3 / 1000.0
    filament_grams = filament_cm3 * density
    filament_area_mm2 = math.pi * ((filament_diameter_mm / 2.0) ** 2)
    filament_meters = (extruded_mm3 / filament_area_mm2) / 1000.0 if filament_area_mm2 > 0 else 0.0

    flow = max(1.0, volumetric_flow_mm3_s)
    # 1.45x factor covers travel moves, retractions, and acceleration; 2.5s/layer covers layer changes.
    print_time_seconds = (extruded_mm3 / flow) * 1.45 + (layer_count * 2.5)

    clean_filament = (filament_name or "PLA").strip()[:40] or "PLA"
    duration_label = format_duration_short(print_time_seconds)
    summary = (
        f"Approximate geometric estimate (no slicer used): ~{duration_label}, "
        f"{layer_count} layers ({lh:g} mm), ~{filament_grams:.1f} g / {filament_meters:.2f} m {clean_filament}."
    )

    return SliceResult(
        estimated=True,
        slicer_id="geometric_estimator",
        slicer_name="Approximate Geometric Estimator",
        print_time_seconds=print_time_seconds,
        layer_count=layer_count,
        filament_grams=filament_grams,
        filament_meters=filament_meters,
        stats_source="geometric_estimate",
        warnings=warnings,
        profile_used=profile_used or {"machine": None, "filament": clean_filament, "process": f"{lh:g}mm"},
        plates=[{
            "index": 1,
            "printTimeSeconds": round(print_time_seconds, 1),
            "layerCount": layer_count,
            "filamentGrams": round(filament_grams, 2),
            "filamentMeters": round(filament_meters, 3),
        }],
        summary=summary,
        note=UNTRUSTED_3D_NOTE,
    )
