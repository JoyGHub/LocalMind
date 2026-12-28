from __future__ import annotations

import io
import json
import math
from pathlib import Path
import posixpath
import re
import stat
from typing import Any, Dict, List, Optional, Tuple
import zipfile

from defusedxml import ElementTree as DefusedET
import numpy as np

from backend.core.archive_utils import _validate_zip_member_path
from backend.files import storage

if __package__:
    from .base import UNTRUSTED_3D_NOTE
else:
    from base import UNTRUSTED_3D_NOTE  # type: ignore


MAX_3MF_ENTRIES = 500
MAX_3MF_UNCOMPRESSED_BYTES = 250 * 1024 * 1024  # 250 MB
MAX_3MF_COMPRESSION_RATIO = 100.0
MAX_3MF_XML_BYTES = 128 * 1024 * 1024  # 128 MB per XML part
MAX_3MF_RATIO_THRESHOLD_BYTES = 1024 * 1024  # 1 MB
MAX_3MF_SETTINGS_BYTES = 8 * 1024 * 1024  # 8 MB per metadata config

ORCA_BAMBU_PATCH_ALLOWLIST = frozenset({
    "layer_height",
    "initial_layer_print_height",
    "wall_loops",
    "top_shell_layers",
    "bottom_shell_layers",
    "sparse_infill_density",
    "sparse_infill_pattern",
    "enable_support",
    "support_type",
    "support_style",
    "support_threshold_angle",
    "brim_type",
    "brim_width",
    "skirt_loops",
    "outer_wall_speed",
    "inner_wall_speed",
    "sparse_infill_speed",
    "initial_layer_speed",
    "printer_model",
    "printer_settings_id",
    "nozzle_diameter",
    "curr_bed_type",
    "seam_position",
    "elefant_foot_compensation",
    "wall_generator",
    "detect_thin_wall",
    "ironing_type",
})

PRUSA_PATCH_ALLOWLIST = frozenset({
    "layer_height",
    "first_layer_height",
    "perimeters",
    "top_solid_layers",
    "bottom_solid_layers",
    "fill_density",
    "fill_pattern",
    "support_material",
    "support_material_auto",
    "support_material_threshold",
    "support_material_style",
    "brim_type",
    "brim_width",
    "skirts",
    "perimeter_speed",
    "external_perimeter_speed",
    "infill_speed",
    "first_layer_speed",
    "printer_model",
    "printer_settings_id",
    "nozzle_diameter",
    "seam_position",
    "elefant_foot_compensation",
    "perimeter_generator",
    "thin_walls",
    "ironing",
})

_SAFE_STEM_RE = re.compile(r"[^A-Za-z0-9._-]+")
_FORBIDDEN_KEY_SUBSTRINGS = ("gcode", "command", "script", "exec", "post_process")

_SUMMARY_SAFE_KEYS_ORCA = (
    "printer_model", "printer_settings_id", "print_settings_id", "nozzle_diameter",
    "layer_height", "initial_layer_print_height", "wall_loops", "top_shell_layers",
    "bottom_shell_layers", "sparse_infill_density", "sparse_infill_pattern",
    "enable_support", "support_type", "support_style", "support_threshold_angle",
    "brim_type", "brim_width", "skirt_loops", "filament_type", "curr_bed_type",
    "outer_wall_speed", "inner_wall_speed", "sparse_infill_speed", "detect_thin_wall",
    "wall_generator", "seam_position", "elefant_foot_compensation", "ironing_type",
)
_SUMMARY_SAFE_KEYS_PRUSA = (
    "printer_model", "printer_settings_id", "print_settings_id", "nozzle_diameter",
    "layer_height", "first_layer_height", "perimeters", "top_solid_layers",
    "bottom_solid_layers", "fill_density", "fill_pattern", "support_material",
    "support_material_auto", "support_material_threshold", "support_material_style",
    "brim_type", "brim_width", "skirts", "filament_type", "perimeter_speed",
    "external_perimeter_speed", "infill_speed", "thin_walls", "perimeter_generator",
    "seam_position", "elefant_foot_compensation", "ironing",
)


def normalize_zip_part_name(raw_name: str) -> str:
    cleaned = raw_name.replace("\\", "/").lstrip("/")
    normalized = posixpath.normpath(cleaned)
    if normalized in {"", "."} or normalized.startswith("../") or "/../" in normalized or normalized == "..":
        raise ValueError("3MF archive contains an invalid internal part path.")
    return normalized


def validate_3mf_archive(zip_path: Path) -> zipfile.ZipFile:
    """Open and validate a 3MF archive against zip-slip, symlink, and zip-bomb attacks."""
    archive = zipfile.ZipFile(zip_path, "r")
    try:
        members = archive.infolist()
        if len(members) > MAX_3MF_ENTRIES:
            raise ValueError(f"3MF archive contains too many entries ({len(members)} > {MAX_3MF_ENTRIES}).")

        sandbox_root = Path("__3mf_sandbox__").resolve()
        declared_total = 0
        for member in members:
            unix_mode = member.external_attr >> 16
            if stat.S_ISLNK(unix_mode):
                raise ValueError(f"3MF archive contains a disallowed symbolic link: {member.filename}")
            if unix_mode and not member.is_dir():
                file_type = stat.S_IFMT(unix_mode)
                if file_type not in {0, stat.S_IFREG}:
                    raise ValueError(f"3MF archive contains a disallowed special file: {member.filename}")

            try:
                _validate_zip_member_path(member.filename, sandbox_root)
            except RuntimeError as exc:
                raise ValueError(str(exc).replace("Release archive", "3MF archive")) from exc

            if member.is_dir():
                continue
            if member.file_size < 0:
                raise ValueError("3MF archive contains a negative file size.")
            declared_total += member.file_size
            if declared_total > MAX_3MF_UNCOMPRESSED_BYTES:
                raise ValueError("3MF archive exceeds maximum allowed uncompressed size (250 MB).")
            if member.file_size > MAX_3MF_RATIO_THRESHOLD_BYTES:
                compressed = max(1, member.compress_size)
                ratio = member.file_size / compressed
                if ratio > MAX_3MF_COMPRESSION_RATIO:
                    raise ValueError(
                        f"3MF archive failed zip-bomb ratio check for {member.filename} ({ratio:.1f}:1)."
                    )
        return archive
    except Exception:
        archive.close()
        raise


def read_zip_member_limited(
    archive: zipfile.ZipFile,
    info: zipfile.ZipInfo,
    max_bytes: int = MAX_3MF_XML_BYTES,
) -> bytes:
    chunks: List[bytes] = []
    total = 0
    compressed = max(1, info.compress_size)
    with archive.open(info, "r") as handle:
        while True:
            chunk = handle.read(65536)
            if not chunk:
                break
            total += len(chunk)
            if total > max_bytes:
                raise ValueError(f"3MF part '{info.filename}' exceeds maximum allowed size.")
            if total > MAX_3MF_RATIO_THRESHOLD_BYTES and (total / compressed) > MAX_3MF_COMPRESSION_RATIO:
                raise ValueError(f"3MF part '{info.filename}' failed streaming zip-bomb ratio check.")
            chunks.append(chunk)
    return b"".join(chunks)


def _as_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    if isinstance(val, list):
        return _as_float(val[0]) if val else None
    text = str(val).strip().rstrip("%").strip()
    if not text:
        return None
    try:
        parsed = float(text)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def _as_scalar_str(val: Any) -> str:
    if isinstance(val, list):
        return str(val[0]).strip() if val else ""
    if val is None:
        return ""
    return str(val).strip()


def _parse_prusa_kv_text(text: str) -> Tuple[Dict[str, str], List[str]]:
    values: Dict[str, str] = {}
    key_order: List[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or stripped.startswith(";"):
            continue
        if "=" not in stripped:
            continue
        key, val = stripped.split("=", 1)
        k = key.strip()
        if not k:
            continue
        if k not in values:
            key_order.append(k)
        values[k] = val.strip()
    return values, key_order


def _update_prusa_kv_text(text: str, updates: Dict[str, str]) -> str:
    remaining = dict(updates)
    out_lines: List[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if stripped and not stripped.startswith(("#", ";")) and "=" in stripped:
            key, _ = stripped.split("=", 1)
            k = key.strip()
            if k in remaining:
                out_lines.append(f"{k} = {remaining.pop(k)}")
                continue
        out_lines.append(line)
    for k, v in remaining.items():
        out_lines.append(f"{k} = {v}")
    return "\n".join(out_lines) + "\n"


def _detect_dialect(member_map: Dict[str, zipfile.ZipInfo]) -> str:
    if "metadata/project_settings.config" in member_map or "metadata/model_settings.config" in member_map:
        return "orca_bambu"
    if "metadata/slic3r_pe.config" in member_map or "metadata/slic3r_pe_model.config" in member_map:
        return "prusa"
    if any(k.startswith("cura/") for k in member_map):
        return "cura"
    return "generic"


def _extract_model_metadata_summary(
    archive: zipfile.ZipFile,
    member_map: Dict[str, zipfile.ZipInfo],
    dialect: str,
) -> Tuple[int, List[str]]:
    plate_count = 0
    object_names: List[str] = []
    target_key = "metadata/model_settings.config" if dialect == "orca_bambu" else (
        "metadata/slic3r_pe_model.config" if dialect == "prusa" else None
    )
    if not target_key or target_key not in member_map:
        return 0, []
    try:
        raw = read_zip_member_limited(archive, member_map[target_key], max_bytes=MAX_3MF_SETTINGS_BYTES)
        root = DefusedET.fromstring(raw)
        for elem in root.iter():
            tag = elem.tag.rsplit("}", 1)[-1].lower()
            if tag == "plate":
                plate_count += 1
            elif tag == "metadata":
                key = (elem.attrib.get("key") or "").strip().lower()
                if key == "name":
                    val = (elem.attrib.get("value") or "").strip()
                    if val and len(object_names) < 20:
                        object_names.append(val[:80])
    except Exception:
        pass
    return plate_count, object_names


def _compute_overhang_ratio(mesh: Any) -> float:
    """Estimate fraction of surface area with steep downward-facing overhangs (>45 deg) above the bed."""
    if len(mesh.faces) == 0:
        return 0.0
    try:
        min_z = float(mesh.bounds[0][2])
        normals_z = mesh.face_normals[:, 2]
        areas = mesh.area_faces
        centroids_z = mesh.triangles_center[:, 2]
        total_area = float(np.sum(areas))
        if total_area <= 1e-6:
            return 0.0
        # Faces pointing down (>45 deg overhang) and elevated >1mm above build plate.
        overhang_mask = (normals_z < -0.707) & (centroids_z > (min_z + 1.0))
        return float(np.sum(areas[overhang_mask]) / total_area)
    except Exception:
        return 0.0


def _build_diagnostics(
    dialect: str,
    settings: Dict[str, Any],
    mesh_dims: Tuple[float, float, float],
    overhang_ratio: float,
    expected_printer_model: Optional[str],
    expected_nozzle_mm: Optional[float],
    build_volume_mm: Tuple[float, float, float],
) -> List[Dict[str, str]]:
    issues: List[Dict[str, str]] = []
    dim_x, dim_y, dim_z = mesh_dims
    bx, by, bz = build_volume_mm

    # 1. Build volume overflow
    if dim_x > bx + 1e-6 or dim_y > by + 1e-6 or dim_z > bz + 1e-6:
        fits_rot = (dim_y <= bx + 1e-6) and (dim_x <= by + 1e-6) and (dim_z <= bz + 1e-6)
        msg = (
            f"Model ({dim_x:.1f} × {dim_y:.1f} × {dim_z:.1f} mm) fits only if rotated 90° on Z."
            if fits_rot
            else f"Model ({dim_x:.1f} × {dim_y:.1f} × {dim_z:.1f} mm) exceeds configured build volume ({bx:.0f} × {by:.0f} × {bz:.0f} mm)."
        )
        issues.append({"code": "build_volume_overflow", "severity": "warning" if fits_rot else "error", "message": msg})

    # 2. printer_model mismatch
    embedded_model = _as_scalar_str(settings.get("printer_model"))
    if expected_printer_model and embedded_model:
        if embedded_model.lower() != expected_printer_model.strip().lower():
            issues.append({
                "code": "printer_model_mismatch",
                "severity": "warning",
                "message": f"3MF targets printer '{embedded_model}', but your configured printer is '{expected_printer_model.strip()}'.",
            })

    # 3. Nozzle mismatch & layer height / wall sanity
    embedded_nozzle = _as_float(settings.get("nozzle_diameter"))
    if expected_nozzle_mm is not None and embedded_nozzle is not None:
        if abs(embedded_nozzle - expected_nozzle_mm) > 0.02:
            issues.append({
                "code": "nozzle_mismatch",
                "severity": "warning",
                "message": f"3MF uses a {embedded_nozzle:g} mm nozzle, while your configured nozzle is {expected_nozzle_mm:g} mm.",
            })

    active_nozzle = embedded_nozzle or expected_nozzle_mm or 0.4
    layer_h = _as_float(settings.get("layer_height"))
    if layer_h is not None and layer_h > active_nozzle * 0.75 + 1e-6:
        issues.append({
            "code": "layer_height_too_tall",
            "severity": "warning",
            "message": f"Layer height ({layer_h:g} mm) exceeds 75% of the {active_nozzle:g} mm nozzle diameter.",
        })

    wall_count = _as_float(settings.get("wall_loops") if dialect == "orca_bambu" else settings.get("perimeters"))
    if wall_count is not None and wall_count < 2:
        issues.append({
            "code": "thin_wall_risk",
            "severity": "warning",
            "message": f"Only {int(wall_count)} wall loop(s) configured; consider at least 2 walls for structural strength.",
        })

    # 4. Missing brim on tall/narrow footprint
    min_xy = max(0.1, min(dim_x, dim_y))
    brim_type = _as_scalar_str(settings.get("brim_type")).lower()
    brim_width = _as_float(settings.get("brim_width"))
    brim_disabled = brim_type in {"no_brim", "none", ""} and (brim_width is None or brim_width <= 0.0)
    if dim_z > 10.0 and (dim_z / min_xy) > 3.5 and brim_disabled:
        issues.append({
            "code": "missing_brim_tall_part",
            "severity": "warning",
            "message": f"Tall, narrow part (aspect {dim_z / min_xy:.1f}:1) has no brim enabled; consider adding an outer brim.",
        })

    # 5. Missing supports when overhangs exist
    raw_support = settings.get("enable_support") if dialect == "orca_bambu" else settings.get("support_material")
    support_enabled = _as_scalar_str(raw_support).lower() in {"1", "true", "yes"}
    if overhang_ratio > 0.08 and not support_enabled:
        issues.append({
            "code": "missing_supports",
            "severity": "info",
            "message": f"~{overhang_ratio * 100:.0f}% of surface area is downward overhang (>45°) with supports disabled.",
        })

    return issues


def _get_allowlist_for_dialect(dialect: str) -> frozenset[str]:
    if dialect == "prusa":
        return PRUSA_PATCH_ALLOWLIST
    return ORCA_BAMBU_PATCH_ALLOWLIST


def inspect_3mf_metadata(payload: Dict[str, Any]) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("A JSON request body is required.")
    file_ref = payload.get("file_ref") or payload.get("file_id")
    if not isinstance(file_ref, str) or not file_ref.strip():
        raise ValueError("file_ref (or file_id) is required.")

    path = storage.resolve_staged_file_path(file_ref)
    if storage.get_file_extension(path.name) != "3mf":
        raise ValueError("inspect_3mf only supports .3mf archive files.")

    if __package__:
        from .. import mesh_utils
        from . import orca_family
    else:
        import mesh_utils  # type: ignore
        import orca_family  # type: ignore

    bx, by, bz = mesh_utils._parse_build_volume(payload.get("build_volume_mm"))
    expected_nozzle = _as_float(payload.get("nozzle_diameter_mm"))
    expected_printer_model = str(payload.get("printer_model") or "").strip() or None

    raw_settings: Dict[str, Any] = {}
    has_slice_info = False
    embedded_slice_stats: Optional[Dict[str, Any]] = None

    with validate_3mf_archive(path) as archive:
        member_map: Dict[str, zipfile.ZipInfo] = {}
        for info in archive.infolist():
            if not info.is_dir():
                member_map[normalize_zip_part_name(info.filename).lower()] = info

        dialect = _detect_dialect(member_map)
        if dialect == "orca_bambu" and "metadata/project_settings.config" in member_map:
            raw_bytes = read_zip_member_limited(
                archive, member_map["metadata/project_settings.config"], max_bytes=MAX_3MF_SETTINGS_BYTES
            )
            parsed = json.loads(raw_bytes.decode("utf-8", errors="replace"))
            if isinstance(parsed, dict):
                raw_settings = parsed
        elif dialect == "prusa" and "metadata/slic3r_pe.config" in member_map:
            raw_bytes = read_zip_member_limited(
                archive, member_map["metadata/slic3r_pe.config"], max_bytes=MAX_3MF_SETTINGS_BYTES
            )
            raw_settings, _ = _parse_prusa_kv_text(raw_bytes.decode("utf-8", errors="replace"))

        plate_count, object_names = _extract_model_metadata_summary(archive, member_map, dialect)

        if "metadata/slice_info.config" in member_map:
            has_slice_info = True
            try:
                si_bytes = read_zip_member_limited(
                    archive, member_map["metadata/slice_info.config"], max_bytes=MAX_3MF_SETTINGS_BYTES
                )
                embedded_slice_stats = orca_family.parse_slice_info_config(si_bytes)
            except Exception:
                embedded_slice_stats = None

    # Filter returned settings strictly to safe summary keys (never expose raw *_gcode blocks).
    safe_keys = _SUMMARY_SAFE_KEYS_PRUSA if dialect == "prusa" else _SUMMARY_SAFE_KEYS_ORCA
    summary_settings: Dict[str, Any] = {}
    for key in safe_keys:
        if key in raw_settings and not any(bad in key.lower() for bad in _FORBIDDEN_KEY_SUBSTRINGS):
            val = raw_settings[key]
            if isinstance(val, str):
                summary_settings[key] = val[:120]
            elif isinstance(val, list):
                summary_settings[key] = [str(x)[:80] if isinstance(x, str) else x for x in val[:8]]
            else:
                summary_settings[key] = val

    mesh, _ = mesh_utils.load_3d_mesh(path, "3mf")
    extents = mesh.extents
    dims = (
        float(extents[0]) if len(extents) > 0 and math.isfinite(extents[0]) else 0.0,
        float(extents[1]) if len(extents) > 1 and math.isfinite(extents[1]) else 0.0,
        float(extents[2]) if len(extents) > 2 and math.isfinite(extents[2]) else 0.0,
    )
    overhang_ratio = _compute_overhang_ratio(mesh)
    diagnostics = _build_diagnostics(
        dialect=dialect,
        settings=raw_settings,
        mesh_dims=dims,
        overhang_ratio=overhang_ratio,
        expected_printer_model=expected_printer_model,
        expected_nozzle_mm=expected_nozzle,
        build_volume_mm=(bx, by, bz),
    )

    display_name = str(payload.get("original_name") or path.name).strip()[:255] or path.name
    allowlist = sorted(_get_allowlist_for_dialect(dialect))
    issue_summary = (
        f"{len(diagnostics)} issue(s) found"
        if diagnostics
        else "no obvious setting issues detected"
    )

    return {
        "status": "success",
        "fileName": path.name,
        "originalName": display_name,
        "dialect": dialect,
        "plateCount": plate_count,
        "objectNames": object_names,
        "hasSliceInfo": has_slice_info,
        "embeddedSliceStats": embedded_slice_stats,
        "settingsKeyCount": len(raw_settings),
        "settings": summary_settings,
        "dimensionsMm": {"x": round(dims[0], 2), "y": round(dims[1], 2), "z": round(dims[2], 2)},
        "overhangRatio": round(overhang_ratio, 3),
        "diagnostics": diagnostics,
        "allowlistedPatchKeys": allowlist,
        "summary": f"Inspected {display_name} ({dialect} dialect, {len(raw_settings)} setting keys): {issue_summary}.",
        "note": UNTRUSTED_3D_NOTE,
    }


def _validate_patch_value(key: str, value: Any) -> Any:
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, (int, float)):
        if not math.isfinite(float(value)):
            raise ValueError(f"Setting '{key}' must be a finite number.")
        return value
    if isinstance(value, str):
        if len(value) > 120 or any(ord(ch) < 32 for ch in value):
            raise ValueError(f"Setting '{key}' contains invalid characters or exceeds 120 characters.")
        return value.strip()
    if isinstance(value, list) and len(value) <= 8:
        return [_validate_patch_value(key, item) for item in value]
    raise ValueError(f"Unsupported value type for setting '{key}'.")


def _coerce_orca_value(existing_value: Any, new_value: Any) -> Any:
    if isinstance(existing_value, list):
        if isinstance(new_value, list):
            return [str(v) for v in new_value]
        return [str(new_value)]
    if isinstance(new_value, list):
        return new_value
    if isinstance(existing_value, str) or existing_value is None:
        return str(new_value)
    return new_value


def _make_fixed_filename(original_name: str) -> str:
    stem = Path(original_name.replace("\\", "/")).name
    if stem.lower().endswith(".3mf"):
        stem = stem[:-4]
    stem = _SAFE_STEM_RE.sub("_", stem).strip("._-") or "model"
    if not stem.lower().endswith("_fixed"):
        stem = f"{stem[:74]}_fixed"
    return f"{stem}.3mf"


def patch_3mf_settings(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Safely rewrite allowlisted settings into a new <stem>_fixed.3mf staged copy."""
    if not isinstance(payload, dict):
        raise ValueError("A JSON request body is required.")
    file_ref = payload.get("file_ref") or payload.get("file_id")
    if not isinstance(file_ref, str) or not file_ref.strip():
        raise ValueError("file_ref (or file_id) is required.")
    raw_updates = payload.get("updates") or payload.get("settings")
    if not isinstance(raw_updates, dict) or len(raw_updates) == 0:
        raise ValueError("updates must be a non-empty JSON object of allowlisted setting keys.")

    path = storage.resolve_staged_file_path(file_ref)
    if storage.get_file_extension(path.name) != "3mf":
        raise ValueError("patch_3mf_settings only supports .3mf archive files.")

    original_name = str(payload.get("original_name") or path.name).strip()[:255] or path.name
    requested_dialect = str(payload.get("dialect") or "").strip().lower() or None

    applied_changes: List[Dict[str, Any]] = []
    out_buf = io.BytesIO()

    with validate_3mf_archive(path) as src_archive:
        members = src_archive.infolist()
        member_map: Dict[str, zipfile.ZipInfo] = {}
        for info in members:
            if not info.is_dir():
                member_map[normalize_zip_part_name(info.filename).lower()] = info

        dialect = _detect_dialect(member_map)
        target_dialect = dialect
        if dialect == "generic" and requested_dialect in {"orca_bambu", "prusa"}:
            target_dialect = requested_dialect
        elif dialect == "generic":
            target_dialect = "orca_bambu"
        if target_dialect == "cura":
            raise ValueError("Patching Cura .3mf project metadata is not supported; open in UltiMaker Cura to edit settings.")

        allowlist = _get_allowlist_for_dialect(target_dialect)
        disallowed = [
            key for key in raw_updates
            if not isinstance(key, str)
            or key not in allowlist
            or any(bad in key.lower() for bad in _FORBIDDEN_KEY_SUBSTRINGS)
        ]
        if disallowed:
            raise ValueError(
                f"Disallowed or unsupported setting key(s) for {target_dialect} patching: {', '.join(map(str, disallowed))}."
            )

        validated_updates = {k: _validate_patch_value(k, v) for k, v in raw_updates.items()}

        config_member_key: Optional[str] = None
        new_config_bytes: Optional[bytes] = None
        new_config_arcname: Optional[str] = None

        if target_dialect == "orca_bambu":
            config_member_key = "metadata/project_settings.config"
            if config_member_key in member_map:
                old_raw = read_zip_member_limited(
                    src_archive, member_map[config_member_key], max_bytes=MAX_3MF_SETTINGS_BYTES
                )
                config_obj = json.loads(old_raw.decode("utf-8", errors="replace"))
                if not isinstance(config_obj, dict):
                    raise ValueError("Embedded Metadata/project_settings.config is not a valid JSON object.")
                new_config_arcname = member_map[config_member_key].filename
            else:
                config_obj = {"from": "User", "type": "project"}
                new_config_arcname = "Metadata/project_settings.config"

            for key, new_val in validated_updates.items():
                old_val = config_obj.get(key)
                coerced = _coerce_orca_value(old_val, new_val)
                if old_val != coerced:
                    applied_changes.append({"key": key, "oldValue": old_val, "newValue": coerced})
                config_obj[key] = coerced
            new_config_bytes = (json.dumps(config_obj, indent=4, ensure_ascii=False) + "\n").encode("utf-8")

        else:  # prusa
            config_member_key = "metadata/slic3r_pe.config"
            if config_member_key in member_map:
                old_raw = read_zip_member_limited(
                    src_archive, member_map[config_member_key], max_bytes=MAX_3MF_SETTINGS_BYTES
                )
                old_text = old_raw.decode("utf-8", errors="replace")
                new_config_arcname = member_map[config_member_key].filename
            else:
                old_text = ""
                new_config_arcname = "Metadata/Slic3r_PE.config"

            old_kv, _ = _parse_prusa_kv_text(old_text)
            str_updates: Dict[str, str] = {}
            for key, new_val in validated_updates.items():
                str_val = ",".join(str(x) for x in new_val) if isinstance(new_val, list) else str(new_val)
                old_val = old_kv.get(key)
                if old_val != str_val:
                    applied_changes.append({"key": key, "oldValue": old_val, "newValue": str_val})
                str_updates[key] = str_val
            new_config_bytes = _update_prusa_kv_text(old_text, str_updates).encode("utf-8")

        max_archive_bytes = storage.get_max_bytes_for_extension("3mf")
        total_written = 0
        wrote_config = False

        with zipfile.ZipFile(out_buf, "w", compression=zipfile.ZIP_DEFLATED) as dst_archive:
            for member in members:
                if member.is_dir():
                    continue
                norm_key = normalize_zip_part_name(member.filename).lower()
                if norm_key == config_member_key and new_config_bytes is not None:
                    data = new_config_bytes
                    wrote_config = True
                else:
                    data = read_zip_member_limited(src_archive, member, max_bytes=MAX_3MF_UNCOMPRESSED_BYTES)

                total_written += len(data)
                if total_written > MAX_3MF_UNCOMPRESSED_BYTES:
                    raise ValueError("Patched 3MF archive exceeds maximum allowed uncompressed size (250 MB).")

                # Copy with clean regular-file external_attr (no symlinks / special bits).
                out_info = zipfile.ZipInfo(filename=member.filename, date_time=member.date_time)
                out_info.compress_type = zipfile.ZIP_DEFLATED
                out_info.external_attr = 0o644 << 16
                dst_archive.writestr(out_info, data)

            if not wrote_config and new_config_arcname and new_config_bytes is not None:
                total_written += len(new_config_bytes)
                if total_written > MAX_3MF_UNCOMPRESSED_BYTES:
                    raise ValueError("Patched 3MF archive exceeds maximum allowed uncompressed size (250 MB).")
                out_info = zipfile.ZipInfo(filename=new_config_arcname)
                out_info.compress_type = zipfile.ZIP_DEFLATED
                out_info.external_attr = 0o644 << 16
                dst_archive.writestr(out_info, new_config_bytes)

    out_bytes = out_buf.getvalue()
    if len(out_bytes) > max_archive_bytes:
        raise ValueError(f"Patched 3MF exceeds the {max_archive_bytes // (1024 * 1024)} MB staged file limit.")

    fixed_name = _make_fixed_filename(original_name)
    staged = storage.save_staged_file_bytes(out_bytes, original_name=fixed_name, mime_type="model/3mf")

    changed_keys = [c["key"] for c in applied_changes]
    return {
        "status": "success",
        "sourceFileName": path.name,
        "fileId": staged["fileId"],
        "fileName": staged["fileName"],
        "originalName": staged["originalName"],
        "fileUrl": staged["fileUrl"],
        "extension": "3mf",
        "sizeBytes": staged["sizeBytes"],
        "dialect": target_dialect,
        "appliedChanges": applied_changes,
        "summary": (
            f"Saved patched copy {staged['originalName']} ({target_dialect} dialect) with {len(applied_changes)} change(s)"
            + (f": {', '.join(changed_keys)}." if changed_keys else ".")
        ),
        "note": UNTRUSTED_3D_NOTE,
    }
