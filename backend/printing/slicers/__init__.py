"""Brand-agnostic 3D slicer detection, profile indexing, CLI slicing, 3MF patching, and GUI handoff."""

from __future__ import annotations

import tempfile
from typing import Any, Dict, Optional

from backend.files import storage

from .base import (
    HeadlessDisplayUnavailableError,
    SlicerExecutionError,
    SlicerInfo,
    SlicerProvider,
    SliceResult,
    UNTRUSTED_3D_NOTE,
)
from .estimator import estimate_slice_metrics
from .launcher import open_file_in_slicer
from .profiles import (
    DEFAULT_PROFILE_CACHE_PATH,
    load_or_refresh_profiles,
)
from .registry import (
    ALLOWED_FLATPAK_APP_IDS,
    ALLOWED_SLICER_BINARY_RE,
    detect_all_slicers,
    is_allowed_slicer_filename,
    resolve_active_slicer,
    validate_custom_slicer_path,
    validate_flatpak_app_id,
)
from .threemf import (
    ORCA_BAMBU_PATCH_ALLOWLIST,
    PRUSA_PATCH_ALLOWLIST,
    inspect_3mf_metadata,
    patch_3mf_settings,
)


def slice_3d_model(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Slice a staged .stl/.3mf/.obj model with a detected CLI slicer, or fall back to geometric estimation."""
    if not isinstance(payload, dict):
        raise ValueError("A JSON request body is required.")
    file_ref = payload.get("file_ref") or payload.get("file_id")
    if not isinstance(file_ref, str) or not file_ref.strip():
        raise ValueError("file_ref (or file_id) is required.")

    model_path = storage.resolve_staged_file_path(file_ref)
    ext = storage.get_file_extension(model_path.name)
    if ext not in {"stl", "3mf", "obj"}:
        raise ValueError(f"Unsupported format for slicing: .{ext}. Supported: .stl, .3mf, .obj.")

    slicer_id = str(payload.get("slicer_id") or "").strip() or None
    custom_path = payload.get("custom_path")
    if custom_path is not None and not isinstance(custom_path, str):
        raise ValueError("custom_path must be a string.")
    flatpak_app_id = payload.get("flatpak_app_id")
    if flatpak_app_id is not None and not isinstance(flatpak_app_id, str):
        raise ValueError("flatpak_app_id must be a string.")

    allow_fallback = bool(payload.get("allow_fallback", True))
    timeout_raw = payload.get("timeout_s", 120)
    try:
        timeout_s = max(5, min(600, int(timeout_raw)))
    except (TypeError, ValueError):
        timeout_s = 120

    profile_selection = {
        "machine": payload.get("machine_profile") or payload.get("machine"),
        "filament": payload.get("filament_profile") or payload.get("filament"),
        "process": payload.get("process_profile") or payload.get("process"),
        "orient": bool(payload.get("orient", False)),
        "arrange": payload.get("arrange", True) is not False,
    }

    fallback_kwargs = {
        "layer_height_mm": payload.get("layer_height_mm"),
        "wall_loops": payload.get("wall_loops"),
        "infill_percent": payload.get("infill_percent"),
        "filament_density": payload.get("filament_density"),
        "filament_name": str(payload.get("filament_name") or "PLA").strip() or "PLA",
        "nozzle_diameter_mm": payload.get("nozzle_diameter_mm"),
    }

    provider, info = resolve_active_slicer(
        slicer_id=slicer_id,
        custom_path=custom_path,
        flatpak_app_id=flatpak_app_id,
        require_cli=True,
    )

    if provider is None or info is None or not info.available or not info.supports_cli_slice:
        if not allow_fallback:
            raise FileNotFoundError("No CLI-capable slicer (OrcaSlicer, Bambu Studio, or PrusaSlicer) is available.")
        reason: Optional[str] = None
        if info is not None and info.available and not info.supports_cli_slice:
            reason = f"{info.display_name} is configured for GUI handoff only; headless CLI slicing is unavailable."
        return estimate_slice_metrics(model_path, ext, reason=reason, **fallback_kwargs).to_dict()

    try:
        with tempfile.TemporaryDirectory(prefix="lm_slice_") as tmp_dir_str:
            from pathlib import Path

            result = provider.slice_model(
                info=info,
                model_path=model_path,
                profile_selection=profile_selection,
                work_dir=Path(tmp_dir_str),
                timeout_s=timeout_s,
            )
            return result.to_dict()
    except HeadlessDisplayUnavailableError as exc:
        if not allow_fallback:
            raise
        return estimate_slice_metrics(model_path, ext, reason=str(exc), **fallback_kwargs).to_dict()
    except SlicerExecutionError as exc:
        if not allow_fallback:
            raise
        return estimate_slice_metrics(
            model_path,
            ext,
            reason=f"{info.display_name} CLI slicing failed; fell back to geometric estimate ({exc}).",
            **fallback_kwargs,
        ).to_dict()


__all__ = [
    "ALLOWED_FLATPAK_APP_IDS",
    "ALLOWED_SLICER_BINARY_RE",
    "DEFAULT_PROFILE_CACHE_PATH",
    "HeadlessDisplayUnavailableError",
    "ORCA_BAMBU_PATCH_ALLOWLIST",
    "PRUSA_PATCH_ALLOWLIST",
    "SlicerExecutionError",
    "SlicerInfo",
    "SlicerProvider",
    "SliceResult",
    "UNTRUSTED_3D_NOTE",
    "detect_all_slicers",
    "estimate_slice_metrics",
    "inspect_3mf_metadata",
    "is_allowed_slicer_filename",
    "load_or_refresh_profiles",
    "open_file_in_slicer",
    "patch_3mf_settings",
    "resolve_active_slicer",
    "slice_3d_model",
    "validate_custom_slicer_path",
    "validate_flatpak_app_id",
]
