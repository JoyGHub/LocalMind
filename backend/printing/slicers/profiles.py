from __future__ import annotations

import configparser
from datetime import datetime, timezone
import hashlib
import json
import logging
import math
import os
from pathlib import Path
import re
import tempfile
from typing import Any, Dict, List, Optional, Tuple

if __package__:
    from .base import SlicerInfo
else:
    from base import SlicerInfo  # type: ignore

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1
MAX_INHERIT_DEPTH = 16
MAX_PROFILE_FILES_PER_ROOT = 12_000
MAX_PROFILE_FILE_BYTES = 2 * 1024 * 1024  # 2 MB

REPO_ROOT = Path(__file__).resolve().parents[3]
DEFAULT_PROFILE_CACHE_PATH = REPO_ROOT / "data" / "slicer_profiles_cache.json"

_BED_POINT_RE = re.compile(r"^\s*(-?\d+(?:\.\d+)?)\s*x\s*(-?\d+(?:\.\d+)?)\s*$", re.IGNORECASE)
_NOZZLE_IN_NAME_RE = re.compile(r"\b(0\.\d+|1\.\d+)\s*(?:mm\s*)?nozzle\b|\b(0\.\d+)\s*$", re.IGNORECASE)


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _as_float(value: Any) -> Optional[float]:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, list):
        return _as_float(value[0]) if value else None
    text = str(value).strip().rstrip("%").strip()
    if not text:
        return None
    try:
        parsed = float(text)
    except ValueError:
        return None
    return parsed if math.isfinite(parsed) else None


def _as_str_list(value: Any) -> List[str]:
    if value is None:
        return []
    if isinstance(value, list):
        return [str(v).strip() for v in value if str(v).strip()]
    text = str(value).strip()
    if not text:
        return []
    if ";" in text:
        return [part.strip() for part in text.split(";") if part.strip()]
    return [text]


def _parse_bed_volume(raw_area: Any, raw_height: Any) -> Optional[Dict[str, float]]:
    points_raw = raw_area if isinstance(raw_area, list) else (
        [p.strip() for p in str(raw_area).split(",") if p.strip()] if isinstance(raw_area, str) else []
    )
    xs: List[float] = []
    ys: List[float] = []
    for pt in points_raw:
        match = _BED_POINT_RE.match(str(pt))
        if match:
            xs.append(float(match.group(1)))
            ys.append(float(match.group(2)))
    if len(xs) < 2 or len(ys) < 2:
        return None
    width = round(max(xs) - min(xs), 1)
    depth = round(max(ys) - min(ys), 1)
    if width <= 0 or depth <= 0:
        return None
    height = _as_float(raw_height)
    height_val = round(height, 1) if (height is not None and height > 0) else 250.0
    return {"x": width, "y": depth, "z": height_val}


def _infer_brand(model_name: str, vendor_hint: str) -> str:
    cleaned_vendor = vendor_hint.strip()
    if cleaned_vendor and cleaned_vendor.lower() not in {"default", "system", "user", "vendor", "orcaslicer", "bambustudio", "orcafilamentlibrary", "profiles"}:
        return cleaned_vendor
    token = model_name.strip().split(" ", 1)[0].strip()
    return token or "Generic"


def _infer_nozzle_label(raw_nozzle: Any, profile_name: str) -> str:
    parsed = _as_float(raw_nozzle)
    if parsed is not None and 0.1 <= parsed <= 2.0:
        return f"{parsed:g}"
    match = _NOZZLE_IN_NAME_RE.search(profile_name)
    if match:
        val = match.group(1) or match.group(2)
        num = _as_float(val)
        if num is not None and 0.1 <= num <= 2.0:
            return f"{num:g}"
    return "0.4"


def _is_instantiable(raw: Dict[str, Any]) -> bool:
    inst = raw.get("instantiation")
    if isinstance(inst, bool):
        return inst
    if isinstance(inst, str):
        return inst.strip().lower() not in {"false", "0", "no"}
    return True


def compute_profile_roots_fingerprint(info: SlicerInfo) -> str:
    hasher = hashlib.sha256()
    hasher.update(info.id.encode("utf-8", errors="ignore"))
    hasher.update(b"\0")
    hasher.update((info.executable_path or "").encode("utf-8", errors="ignore"))
    hasher.update(b"\0")
    hasher.update((info.flatpak_app_id or "").encode("utf-8", errors="ignore"))
    hasher.update(b"\0")

    for root_str in sorted(set(info.profile_roots)):
        root = Path(root_str)
        hasher.update(root_str.encode("utf-8", errors="ignore"))
        hasher.update(b"\0")
        count = 0
        max_mtime_ns = 0
        if root.is_dir():
            for dirpath, _dirnames, filenames in os.walk(root):
                for fname in filenames:
                    lower = fname.lower()
                    if not (lower.endswith(".json") or lower.endswith(".ini")):
                        continue
                    count += 1
                    if count > MAX_PROFILE_FILES_PER_ROOT:
                        break
                    fpath = Path(dirpath) / fname
                    try:
                        st = fpath.stat()
                        if st.st_mtime_ns > max_mtime_ns:
                            max_mtime_ns = st.st_mtime_ns
                    except OSError:
                        continue
                if count > MAX_PROFILE_FILES_PER_ROOT:
                    break
        hasher.update(f"{count}:{max_mtime_ns}\n".encode("ascii"))
    return hasher.hexdigest()


def _is_path_within_roots(target_path: Path, allowed_roots: List[str]) -> bool:
    try:
        resolved = target_path.resolve(strict=True)
    except (OSError, RuntimeError, ValueError):
        return False
    if not resolved.is_file():
        return False
    for root_str in allowed_roots:
        try:
            root = Path(root_str).resolve()
            if resolved == root or root in resolved.parents:
                return True
        except (OSError, ValueError):
            continue
    return False


def _read_json_file_safe(path: Path) -> Optional[Dict[str, Any]]:
    try:
        if path.stat().st_size > MAX_PROFILE_FILE_BYTES:
            return None
        data = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def _detect_json_profile_category(raw: Dict[str, Any], path: Path) -> Optional[str]:
    raw_type = str(raw.get("type") or "").strip().lower()
    if raw_type in {"machine_model", "machine", "filament", "process"}:
        return raw_type
    parts_lower = {p.lower() for p in path.parts}
    if "machine_model" in parts_lower:
        return "machine_model"
    if "machine" in parts_lower:
        return "machine"
    if "filament" in parts_lower:
        return "filament"
    if "process" in parts_lower:
        return "process"
    return None


def _resolve_json_inheritance(
    name: str,
    category: str,
    catalog_by_cat: Dict[str, Dict[str, Dict[str, Any]]],
    _depth: int = 0,
    _visiting: Optional[set[str]] = None,
) -> Dict[str, Any]:
    if _depth > MAX_INHERIT_DEPTH:
        return {}
    visiting = set() if _visiting is None else set(_visiting)
    key = f"{category}:{name}"
    if key in visiting:
        return {}
    cat_map = catalog_by_cat.get(category, {})
    entry = cat_map.get(name)
    if entry is None:
        return {}
    raw: Dict[str, Any] = entry["raw"]
    parent_name = str(raw.get("inherits") or "").strip()
    merged: Dict[str, Any] = {}
    if parent_name:
        visiting.add(key)
        # Try same category first, then machine_model for machine profiles.
        if parent_name in cat_map:
            merged.update(_resolve_json_inheritance(parent_name, category, catalog_by_cat, _depth + 1, visiting))
        elif category == "machine" and parent_name in catalog_by_cat.get("machine_model", {}):
            merged.update(_resolve_json_inheritance(parent_name, "machine_model", catalog_by_cat, _depth + 1, visiting))
    merged.update(raw)
    return merged


def _scan_orca_vendor_index(root: Path, vendor_names: Dict[str, str]) -> None:
    """Capture human-friendly vendor display names from top-level vendor index JSONs."""
    for child in root.iterdir():
        if not child.is_file() or child.suffix.lower() != ".json":
            continue
        data = _read_json_file_safe(child)
        if not data:
            continue
        vname = data.get("name")
        if isinstance(vname, str) and vname.strip():
            vendor_names[child.stem.lower()] = vname.strip()


def _collect_orca_raw_profiles(
    info: SlicerInfo,
) -> Tuple[Dict[str, Dict[str, Dict[str, Any]]], Dict[str, str]]:
    """Load all raw JSON profiles across system + user roots (including OrcaFilamentLibrary)."""
    catalog_by_cat: Dict[str, Dict[str, Dict[str, Any]]] = {
        "machine_model": {},
        "machine": {},
        "filament": {},
        "process": {},
    }
    vendor_names: Dict[str, str] = {}

    # Scan system roots first so user presets override identical names.
    ordered_roots: List[Tuple[str, str]] = [
        *((r, "system") for r in info.system_profile_roots),
        *((r, "user") for r in info.user_profile_roots),
    ]
    seen_roots = set()
    files_seen = 0

    for root_str, source_label in ordered_roots:
        root = Path(root_str)
        norm = os.path.normcase(str(root))
        if norm in seen_roots or not root.is_dir():
            continue
        seen_roots.add(norm)

        if source_label == "system":
            try:
                _scan_orca_vendor_index(root, vendor_names)
            except OSError:
                pass

        for dirpath, _dirnames, filenames in os.walk(root):
            cur_dir = Path(dirpath)
            rel_parts = cur_dir.relative_to(root).parts
            raw_vendor = rel_parts[0] if rel_parts else ""
            if raw_vendor.lower() in {"default", "machine", "machine_model", "filament", "process"}:
                vendor_label = ""
            else:
                vendor_label = vendor_names.get(raw_vendor.lower(), raw_vendor)

            for fname in sorted(filenames):
                if not fname.lower().endswith(".json"):
                    continue
                files_seen += 1
                if files_seen > MAX_PROFILE_FILES_PER_ROOT * 2:
                    break
                fpath = cur_dir / fname
                raw = _read_json_file_safe(fpath)
                if not raw:
                    continue
                cat = _detect_json_profile_category(raw, fpath)
                if not cat:
                    continue
                # Skip pure vendor index files that only contain *_list arrays.
                if any(k in raw for k in ("machine_model_list", "machine_list", "filament_list", "process_list")) and "inherits" not in raw and "type" not in raw:
                    continue

                profile_name = str(raw.get("name") or fpath.stem).strip()
                if not profile_name:
                    continue
                entry = {
                    "name": profile_name,
                    "stem": fpath.stem,
                    "path": str(fpath.resolve()),
                    "source": source_label,
                    "vendor": vendor_label,
                    "raw": raw,
                }
                catalog_by_cat[cat][profile_name] = entry
                if fpath.stem != profile_name and fpath.stem not in catalog_by_cat[cat]:
                    catalog_by_cat[cat][fpath.stem] = entry

    return catalog_by_cat, vendor_names


def index_orca_family_profiles(info: SlicerInfo) -> Dict[str, Any]:
    catalog_by_cat, _ = _collect_orca_raw_profiles(info)

    model_meta: Dict[str, Dict[str, Any]] = {}
    for _key, entry in catalog_by_cat["machine_model"].items():
        if entry["name"] != _key:
            continue
        resolved = _resolve_json_inheritance(entry["name"], "machine_model", catalog_by_cat)
        mname = str(resolved.get("name") or entry["name"]).strip()
        brand = _infer_brand(mname, entry["vendor"])
        nozzles = _as_str_list(resolved.get("nozzle_diameter"))
        bed_vol = _parse_bed_volume(resolved.get("printable_area"), resolved.get("printable_height"))
        model_meta[mname] = {
            "brand": brand,
            "nozzles": nozzles,
            "buildVolumeMm": bed_vol,
        }

    brands: Dict[str, Dict[str, Any]] = {}

    def ensure_model(brand_name: str, model_name: str) -> Dict[str, Any]:
        brand_obj = brands.setdefault(brand_name, {"models": {}})
        return brand_obj["models"].setdefault(
            model_name,
            {"nozzles": [], "buildVolumeMm": None, "machines": []},
        )

    for _key, entry in sorted(catalog_by_cat["machine"].items()):
        if entry["name"] != _key:
            continue
        if not _is_instantiable(entry["raw"]):
            continue
        resolved = _resolve_json_inheritance(entry["name"], "machine", catalog_by_cat)
        model_name = str(resolved.get("printer_model") or entry["name"].split(" ")[0]).strip()
        meta = model_meta.get(model_name, {})
        brand_name = meta.get("brand") or _infer_brand(model_name, entry["vendor"])
        nozzle_label = _infer_nozzle_label(resolved.get("nozzle_diameter"), entry["name"])
        bed_vol = _parse_bed_volume(resolved.get("printable_area"), resolved.get("printable_height")) or meta.get("buildVolumeMm")

        model_entry = ensure_model(brand_name, model_name)
        if nozzle_label not in model_entry["nozzles"]:
            model_entry["nozzles"].append(nozzle_label)
        if bed_vol and not model_entry["buildVolumeMm"]:
            model_entry["buildVolumeMm"] = bed_vol
        model_entry["machines"].append({
            "name": entry["name"],
            "nozzle": nozzle_label,
            "path": entry["path"],
            "source": entry["source"],
        })

    for brand_obj in brands.values():
        for model_entry in brand_obj["models"].values():
            model_entry["nozzles"].sort(key=lambda n: (_as_float(n) or 99.0, n))
            model_entry["machines"].sort(key=lambda m: (0 if m["source"] == "user" else 1, m["name"]))

    filaments: List[Dict[str, Any]] = []
    for _key, entry in sorted(catalog_by_cat["filament"].items()):
        if entry["name"] != _key:
            continue
        if not _is_instantiable(entry["raw"]):
            continue
        resolved = _resolve_json_inheritance(entry["name"], "filament", catalog_by_cat)
        ftype_list = _as_str_list(resolved.get("filament_type"))
        material = ftype_list[0] if ftype_list else "PLA"
        density = _as_float(resolved.get("filament_density"))
        compat = _as_str_list(resolved.get("compatible_printers"))
        filaments.append({
            "name": entry["name"],
            "material": material,
            "density": round(density, 3) if density is not None else 1.24,
            "compatiblePrinters": compat[:24],
            "path": entry["path"],
            "source": entry["source"],
        })

    processes: List[Dict[str, Any]] = []
    for _key, entry in sorted(catalog_by_cat["process"].items()):
        if entry["name"] != _key:
            continue
        if not _is_instantiable(entry["raw"]):
            continue
        resolved = _resolve_json_inheritance(entry["name"], "process", catalog_by_cat)
        layer_h = _as_float(resolved.get("layer_height"))
        compat = _as_str_list(resolved.get("compatible_printers"))
        processes.append({
            "name": entry["name"],
            "layerHeight": round(layer_h, 3) if layer_h is not None else 0.2,
            "compatiblePrinters": compat[:24],
            "path": entry["path"],
            "source": entry["source"],
        })

    filaments.sort(key=lambda f: (0 if f["source"] == "user" else 1, f["material"], f["name"]))
    processes.sort(key=lambda p: (0 if p["source"] == "user" else 1, p["layerHeight"], p["name"]))

    machine_count = sum(len(m["machines"]) for b in brands.values() for m in b["models"].values())
    return {
        "schemaVersion": SCHEMA_VERSION,
        "slicerId": info.id,
        "slicerName": info.display_name,
        "executablePath": info.executable_path,
        "indexedAt": _utc_now_iso(),
        "fingerprint": compute_profile_roots_fingerprint(info),
        "brands": brands,
        "filaments": filaments,
        "processes": processes,
        "counts": {
            "brands": len(brands),
            "machines": machine_count,
            "filaments": len(filaments),
            "processes": len(processes),
        },
    }


def resolve_flattened_orca_profile(
    info: SlicerInfo,
    category: str,
    name_or_path: str,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """Resolve and flatten a JSON profile (including all inherits chains) for headless CLI."""
    if not name_or_path or not name_or_path.strip():
        return None, None
    target = name_or_path.strip()
    catalog_by_cat, _ = _collect_orca_raw_profiles(info)
    cat_map = catalog_by_cat.get(category, {})

    matched_name: Optional[str] = None
    if target in cat_map:
        matched_name = cat_map[target]["name"]
    else:
        target_path = Path(target)
        if _is_path_within_roots(target_path, info.profile_roots):
            resolved_target = str(target_path.resolve())
            for entry in cat_map.values():
                if entry["path"] == resolved_target:
                    matched_name = entry["name"]
                    break
            if matched_name is None:
                raw = _read_json_file_safe(target_path)
                if raw:
                    flattened = dict(raw)
                    flattened["type"] = category
                    flattened.pop("inherits", None)
                    return flattened, str(raw.get("name") or target_path.stem)

    if matched_name is None:
        return None, None

    flattened = _resolve_json_inheritance(matched_name, category, catalog_by_cat)
    if not flattened:
        return None, None

    # Ensure required fields exist so OrcaSlicer/Bambu CLI does not reject or crash on partial JSON.
    flattened["type"] = category
    flattened["name"] = matched_name
    flattened.setdefault("from", "User")
    flattened.pop("inherits", None)
    return flattened, matched_name


def _parse_prusa_ini_sections(path: Path, default_category: Optional[str] = None) -> List[Tuple[str, str, Dict[str, str]]]:
    """Parse a PrusaSlicer .ini file (single preset or multi-section vendor bundle)."""
    try:
        if path.stat().st_size > MAX_PROFILE_FILE_BYTES:
            return []
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return []

    parser = configparser.ConfigParser(interpolation=None)
    parser.optionxform = str  # preserve case
    has_section = bool(re.search(r"^\s*\[[^\]]+\]\s*$", text, re.MULTILINE))
    if not has_section:
        cat = default_category or "print"
        wrapped = f"[{cat}:{path.stem}]\n{text}"
    else:
        wrapped = text

    try:
        parser.read_string(wrapped)
    except configparser.Error:
        return []

    items: List[Tuple[str, str, Dict[str, str]]] = []
    for section in parser.sections():
        if ":" in section:
            sec_cat, sec_name = section.split(":", 1)
            sec_cat = sec_cat.strip().lower()
            sec_name = sec_name.strip()
        else:
            sec_cat = default_category or "print"
            sec_name = section.strip()
        if sec_cat == "printer":
            sec_cat = "machine"
        elif sec_cat == "print":
            sec_cat = "process"
        if sec_cat not in {"machine", "machine_model", "filament", "process"}:
            continue
        items.append((sec_cat, sec_name, dict(parser.items(section))))
    return items


def _resolve_prusa_inheritance(
    name: str,
    category: str,
    catalog_by_cat: Dict[str, Dict[str, Dict[str, Any]]],
    _depth: int = 0,
    _visiting: Optional[set[str]] = None,
) -> Dict[str, str]:
    if _depth > MAX_INHERIT_DEPTH:
        return {}
    visiting = set() if _visiting is None else set(_visiting)
    key = f"{category}:{name}"
    if key in visiting:
        return {}
    cat_map = catalog_by_cat.get(category, {})
    entry = cat_map.get(name)
    if entry is None:
        return {}
    raw: Dict[str, str] = entry["raw"]
    merged: Dict[str, str] = {}
    inherits_raw = raw.get("inherits", "").strip()
    if inherits_raw:
        visiting.add(key)
        for parent_name in _as_str_list(inherits_raw):
            merged.update(_resolve_prusa_inheritance(parent_name, category, catalog_by_cat, _depth + 1, visiting))
    merged.update(raw)
    return merged


def _collect_prusa_raw_profiles(info: SlicerInfo) -> Dict[str, Dict[str, Dict[str, Any]]]:
    catalog_by_cat: Dict[str, Dict[str, Dict[str, Any]]] = {
        "machine_model": {},
        "machine": {},
        "filament": {},
        "process": {},
    }
    ordered_roots: List[Tuple[str, str]] = [
        *((r, "system") for r in info.system_profile_roots),
        *((r, "user") for r in info.user_profile_roots),
    ]
    folder_to_cat = {"printer": "machine", "filament": "filament", "print": "process"}
    seen_files = set()

    for root_str, source_label in ordered_roots:
        root = Path(root_str)
        if not root.is_dir():
            continue
        for dirpath, _dirnames, filenames in os.walk(root):
            cur_dir = Path(dirpath)
            dir_name = cur_dir.name.lower()
            default_cat = folder_to_cat.get(dir_name)
            for fname in sorted(filenames):
                if not fname.lower().endswith(".ini"):
                    continue
                if fname.lower() in {"prusaslicer.ini", "prusaslicergcodeviewer.ini"}:
                    continue
                fpath = cur_dir / fname
                norm_f = os.path.normcase(str(fpath.resolve()))
                if norm_f in seen_files:
                    continue
                seen_files.add(norm_f)
                for cat, name, raw_dict in _parse_prusa_ini_sections(fpath, default_category=default_cat):
                    catalog_by_cat[cat][name] = {
                        "name": name,
                        "path": str(fpath.resolve()),
                        "source": source_label,
                        "vendor": fpath.stem if source_label == "system" else "",
                        "raw": raw_dict,
                    }
    return catalog_by_cat


def index_prusa_profiles(info: SlicerInfo) -> Dict[str, Any]:
    catalog_by_cat = _collect_prusa_raw_profiles(info)
    brands: Dict[str, Dict[str, Any]] = {}

    for name, entry in sorted(catalog_by_cat["machine"].items()):
        if name.startswith("*"):
            continue
        resolved = _resolve_prusa_inheritance(name, "machine", catalog_by_cat)
        model_name = (resolved.get("printer_model") or name.split(" ")[0]).strip()
        brand_name = _infer_brand(model_name, entry["vendor"])
        nozzle_label = _infer_nozzle_label(resolved.get("nozzle_diameter"), name)
        bed_vol = _parse_bed_volume(resolved.get("bed_shape"), resolved.get("max_print_height"))

        brand_obj = brands.setdefault(brand_name, {"models": {}})
        model_entry = brand_obj["models"].setdefault(
            model_name,
            {"nozzles": [], "buildVolumeMm": None, "machines": []},
        )
        if nozzle_label not in model_entry["nozzles"]:
            model_entry["nozzles"].append(nozzle_label)
        if bed_vol and not model_entry["buildVolumeMm"]:
            model_entry["buildVolumeMm"] = bed_vol
        model_entry["machines"].append({
            "name": name,
            "nozzle": nozzle_label,
            "path": entry["path"],
            "source": entry["source"],
        })

    filaments: List[Dict[str, Any]] = []
    for name, entry in sorted(catalog_by_cat["filament"].items()):
        if name.startswith("*"):
            continue
        resolved = _resolve_prusa_inheritance(name, "filament", catalog_by_cat)
        ftype_list = _as_str_list(resolved.get("filament_type"))
        material = ftype_list[0] if ftype_list else "PLA"
        density = _as_float(resolved.get("filament_density"))
        compat = _as_str_list(resolved.get("compatible_printers"))
        filaments.append({
            "name": name,
            "material": material,
            "density": round(density, 3) if density is not None else 1.24,
            "compatiblePrinters": compat[:24],
            "path": entry["path"],
            "source": entry["source"],
        })

    processes: List[Dict[str, Any]] = []
    for name, entry in sorted(catalog_by_cat["process"].items()):
        if name.startswith("*"):
            continue
        resolved = _resolve_prusa_inheritance(name, "process", catalog_by_cat)
        layer_h = _as_float(resolved.get("layer_height"))
        compat = _as_str_list(resolved.get("compatible_printers"))
        processes.append({
            "name": name,
            "layerHeight": round(layer_h, 3) if layer_h is not None else 0.2,
            "compatiblePrinters": compat[:24],
            "path": entry["path"],
            "source": entry["source"],
        })

    machine_count = sum(len(m["machines"]) for b in brands.values() for m in b["models"].values())
    return {
        "schemaVersion": SCHEMA_VERSION,
        "slicerId": info.id,
        "slicerName": info.display_name,
        "executablePath": info.executable_path,
        "indexedAt": _utc_now_iso(),
        "fingerprint": compute_profile_roots_fingerprint(info),
        "brands": brands,
        "filaments": filaments,
        "processes": processes,
        "counts": {
            "brands": len(brands),
            "machines": machine_count,
            "filaments": len(filaments),
            "processes": len(processes),
        },
    }


def resolve_merged_prusa_ini(
    info: SlicerInfo,
    machine_name: Optional[str] = None,
    filament_name: Optional[str] = None,
    process_name: Optional[str] = None,
) -> Tuple[Optional[str], Dict[str, Optional[str]]]:
    catalog_by_cat = _collect_prusa_raw_profiles(info)
    merged: Dict[str, str] = {}
    used: Dict[str, Optional[str]] = {"machine": None, "filament": None, "process": None}

    for cat, requested in (("machine", machine_name), ("filament", filament_name), ("process", process_name)):
        if not requested or not requested.strip():
            continue
        req = requested.strip()
        resolved = _resolve_prusa_inheritance(req, cat, catalog_by_cat)
        if resolved:
            resolved.pop("inherits", None)
            merged.update(resolved)
            used[cat] = req

    if not merged:
        return None, used

    lines = [f"{k} = {v}" for k, v in sorted(merged.items()) if "\n" not in str(v) and "\r" not in str(v)]
    return "\n".join(lines) + "\n", used


def validate_profile_cache_payload(payload: Any) -> Dict[str, Any]:
    if not isinstance(payload, dict):
        raise ValueError("Profile cache payload must be a JSON object.")
    if not isinstance(payload.get("slicerId"), str) or not payload["slicerId"].strip():
        raise ValueError("Profile cache missing slicerId.")
    if not isinstance(payload.get("brands"), dict):
        raise ValueError("Profile cache 'brands' must be a dict.")
    if not isinstance(payload.get("filaments"), list):
        raise ValueError("Profile cache 'filaments' must be a list.")
    if not isinstance(payload.get("processes"), list):
        raise ValueError("Profile cache 'processes' must be a list.")
    return payload


def atomic_write_profile_cache(payload: Dict[str, Any], cache_path: Optional[Path] = None) -> None:
    target = Path(cache_path) if cache_path is not None else DEFAULT_PROFILE_CACHE_PATH
    validated = validate_profile_cache_payload(payload)
    target.parent.mkdir(parents=True, exist_ok=True)
    serialized = json.dumps(validated, indent=2, ensure_ascii=False) + "\n"

    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target.name}.",
        suffix=".tmp",
        dir=str(target.parent),
    )
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(serialized)
            handle.flush()
            os.fsync(handle.fileno())
        with open(tmp_name, "r", encoding="utf-8") as verify_handle:
            validate_profile_cache_payload(json.load(verify_handle))
        os.replace(tmp_name, target)
    except Exception:
        try:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
        except OSError:
            pass
        raise


def load_or_refresh_profiles(
    provider: Any,
    info: SlicerInfo,
    *,
    force_refresh: bool = False,
    cache_path: Optional[Path] = None,
) -> Dict[str, Any]:
    target = Path(cache_path) if cache_path is not None else DEFAULT_PROFILE_CACHE_PATH
    current_fingerprint = compute_profile_roots_fingerprint(info)

    if not force_refresh and target.is_file():
        try:
            cached = validate_profile_cache_payload(json.loads(target.read_text(encoding="utf-8")))
            if cached.get("slicerId") == info.id and cached.get("fingerprint") == current_fingerprint:
                return {**cached, "cacheSource": "cache"}
        except Exception as exc:
            logger.warning("Ignoring invalid slicer profile cache %s: %s", target, exc)

    fresh = provider.index_profiles(info)
    fresh["fingerprint"] = current_fingerprint
    atomic_write_profile_cache(fresh, cache_path=target)
    return {**fresh, "cacheSource": "indexed"}
