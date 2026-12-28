from __future__ import annotations

import json
import math
import os
from pathlib import Path
import platform
import shutil
import subprocess
from typing import Any, Dict, List, Optional, Tuple
import zipfile

from defusedxml import ElementTree as DefusedET

if __package__:
    from .base import (
        HeadlessDisplayUnavailableError,
        SlicerExecutionError,
        SlicerInfo,
        SlicerProvider,
        SliceResult,
        UNTRUSTED_3D_NOTE,
        format_duration_short,
    )
    from . import profiles, prusa, registry, threemf
else:
    from base import (  # type: ignore
        HeadlessDisplayUnavailableError,
        SlicerExecutionError,
        SlicerInfo,
        SlicerProvider,
        SliceResult,
        UNTRUSTED_3D_NOTE,
        format_duration_short,
    )
    import profiles  # type: ignore
    import prusa  # type: ignore
    import registry  # type: ignore
    import threemf  # type: ignore


_CRASH_EXIT_CODES = frozenset({139, -11, 3221225477, -1073741819})


def _to_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _to_int(val: Any) -> Optional[int]:
    num = _to_float(val)
    if num is None:
        return None
    return int(round(num))


def parse_statistics_json(raw_bytes: bytes) -> Dict[str, Any]:
    """Parse OrcaSlicer >= 2.5.0 Metadata/plate_N.statistics.json content."""
    data = json.loads(raw_bytes.decode("utf-8", errors="replace"))
    if not isinstance(data, dict):
        return {}

    time_s: Optional[float] = None
    for key in ("total_time_s", "estimated_time_seconds", "print_time_s", "prediction", "total_time", "time"):
        if key in data:
            time_s = _to_float(data.get(key))
            if time_s is not None:
                break

    layers: Optional[int] = None
    for key in ("total_layers", "layer_count", "total_layer_count", "layers"):
        if key in data:
            layers = _to_int(data.get(key))
            if layers is not None:
                break

    grams: Optional[float] = None
    for key in ("filament_used_g", "total_filament_g", "filament_weight_g", "weight_g", "weight"):
        if key in data:
            val = data.get(key)
            if isinstance(val, list):
                nums = [_to_float(x) for x in val]
                valid = [n for n in nums if n is not None]
                grams = sum(valid) if valid else None
            else:
                grams = _to_float(val)
            if grams is not None:
                break

    meters: Optional[float] = None
    for key in ("filament_used_m", "total_filament_m", "used_m"):
        if key in data:
            val = data.get(key)
            if isinstance(val, list):
                nums = [_to_float(x) for x in val]
                valid = [n for n in nums if n is not None]
                meters = sum(valid) if valid else None
            else:
                meters = _to_float(val)
            if meters is not None:
                break
    if meters is None:
        mm_val = data.get("filament_used_mm") or data.get("total_filament_mm")
        if isinstance(mm_val, list):
            valid_mm = [n for n in (_to_float(x) for x in mm_val) if n is not None]
            meters = sum(valid_mm) / 1000.0 if valid_mm else None
        else:
            parsed_mm = _to_float(mm_val)
            if parsed_mm is not None:
                meters = parsed_mm / 1000.0

    # Also inspect nested filament lists if top-level totals are absent.
    filaments = data.get("filaments")
    if isinstance(filaments, list):
        if grams is None:
            g_vals = [_to_float(f.get("used_g") or f.get("weight_g") or f.get("grams")) for f in filaments if isinstance(f, dict)]
            valid_g = [n for n in g_vals if n is not None]
            if valid_g:
                grams = sum(valid_g)
        if meters is None:
            m_vals = [_to_float(f.get("used_m") or f.get("meters")) for f in filaments if isinstance(f, dict)]
            valid_m = [n for n in m_vals if n is not None]
            if valid_m:
                meters = sum(valid_m)

    return {
        "print_time_seconds": time_s,
        "layer_count": layers,
        "filament_grams": grams,
        "filament_meters": meters,
    }


def parse_slice_info_config(raw_bytes: bytes) -> Dict[str, Any]:
    """Parse OrcaSlicer/Bambu Studio Metadata/slice_info.config XML via defusedxml."""
    root = DefusedET.fromstring(raw_bytes)
    plates: List[Dict[str, Any]] = []
    total_time = 0.0
    has_time = False
    total_grams = 0.0
    has_grams = False
    total_meters = 0.0
    has_meters = False
    max_layers: Optional[int] = None

    for elem in root.iter():
        tag = elem.tag.rsplit("}", 1)[-1].lower()
        if tag != "plate":
            continue
        plate_index: Optional[int] = None
        plate_time: Optional[float] = None
        meta_grams: Optional[float] = None
        fil_grams_sum = 0.0
        has_fil_grams = False
        plate_meters: Optional[float] = None
        plate_layers: Optional[int] = None

        for child in elem:
            ctag = child.tag.rsplit("}", 1)[-1].lower()
            if ctag == "metadata":
                key = (child.attrib.get("key") or "").strip().lower()
                val = child.attrib.get("value")
                if key == "index":
                    plate_index = _to_int(val)
                elif key == "prediction":
                    plate_time = _to_float(val)
                elif key == "weight":
                    meta_grams = _to_float(val)
                elif key in {"total_layer_number", "layer_count", "total_layers"}:
                    plate_layers = _to_int(val)
            elif ctag == "filament":
                fg = _to_float(child.attrib.get("used_g"))
                fm = _to_float(child.attrib.get("used_m"))
                if fg is not None:
                    fil_grams_sum += fg
                    has_fil_grams = True
                if fm is not None:
                    plate_meters = (plate_meters or 0.0) + fm

        plate_grams = meta_grams if meta_grams is not None else (fil_grams_sum if has_fil_grams else None)

        if plate_time is not None:
            total_time += plate_time
            has_time = True
        if plate_grams is not None:
            total_grams += plate_grams
            has_grams = True
        if plate_meters is not None:
            total_meters += plate_meters
            has_meters = True
        if plate_layers is not None:
            max_layers = plate_layers if max_layers is None else max(max_layers, plate_layers)

        plates.append({
            "index": plate_index if plate_index is not None else len(plates) + 1,
            "printTimeSeconds": round(plate_time, 1) if plate_time is not None else None,
            "layerCount": plate_layers,
            "filamentGrams": round(plate_grams, 2) if plate_grams is not None else None,
            "filamentMeters": round(plate_meters, 3) if plate_meters is not None else None,
        })

    return {
        "print_time_seconds": total_time if has_time else None,
        "layer_count": max_layers,
        "filament_grams": total_grams if has_grams else None,
        "filament_meters": total_meters if has_meters else None,
        "plates": plates,
    }


def extract_metrics_from_orca_output(out_dir: Path, exported_3mf: Path) -> Tuple[Dict[str, Any], str]:
    """Read statistics from exported .gcode.3mf or out_dir in priority order."""
    # 1. Check standalone plate_N.statistics.json files in out_dir first.
    standalone_stats = sorted(out_dir.glob("*statistics*.json"))
    if standalone_stats:
        total_time = 0.0
        has_time = False
        total_grams = 0.0
        has_grams = False
        total_meters = 0.0
        has_meters = False
        max_layers: Optional[int] = None
        plates: List[Dict[str, Any]] = []
        for idx, stat_path in enumerate(standalone_stats, start=1):
            parsed = parse_statistics_json(stat_path.read_bytes())
            if parsed.get("print_time_seconds") is not None:
                total_time += parsed["print_time_seconds"]
                has_time = True
            if parsed.get("filament_grams") is not None:
                total_grams += parsed["filament_grams"]
                has_grams = True
            if parsed.get("filament_meters") is not None:
                total_meters += parsed["filament_meters"]
                has_meters = True
            if parsed.get("layer_count") is not None:
                max_layers = parsed["layer_count"] if max_layers is None else max(max_layers, parsed["layer_count"])
            plates.append({
                "index": idx,
                "printTimeSeconds": round(parsed["print_time_seconds"], 1) if parsed.get("print_time_seconds") is not None else None,
                "layerCount": parsed.get("layer_count"),
                "filamentGrams": round(parsed["filament_grams"], 2) if parsed.get("filament_grams") is not None else None,
                "filamentMeters": round(parsed["filament_meters"], 3) if parsed.get("filament_meters") is not None else None,
            })
        if has_time or has_grams or has_meters or max_layers is not None:
            return {
                "print_time_seconds": total_time if has_time else None,
                "layer_count": max_layers,
                "filament_grams": total_grams if has_grams else None,
                "filament_meters": total_meters if has_meters else None,
                "plates": plates,
            }, "statistics_json"

    # 2. Inspect exported .gcode.3mf archive safely.
    candidate_3mfs = [exported_3mf] if exported_3mf.is_file() else sorted(out_dir.glob("*.3mf"))
    for archive_path in candidate_3mfs:
        with threemf.validate_3mf_archive(archive_path) as archive:
            members: Dict[str, zipfile.ZipInfo] = {}
            for member in archive.infolist():
                if not member.is_dir():
                    members[threemf.normalize_zip_part_name(member.filename).lower()] = member

            # 2a. Metadata/plate_N.statistics.json
            stat_keys = sorted(k for k in members if k.startswith("metadata/") and k.endswith(".statistics.json"))
            if stat_keys:
                total_time = 0.0
                has_time = False
                total_grams = 0.0
                has_grams = False
                total_meters = 0.0
                has_meters = False
                max_layers = None
                plates = []
                for idx, skey in enumerate(stat_keys, start=1):
                    raw = threemf.read_zip_member_limited(archive, members[skey], max_bytes=8 * 1024 * 1024)
                    parsed = parse_statistics_json(raw)
                    if parsed.get("print_time_seconds") is not None:
                        total_time += parsed["print_time_seconds"]
                        has_time = True
                    if parsed.get("filament_grams") is not None:
                        total_grams += parsed["filament_grams"]
                        has_grams = True
                    if parsed.get("filament_meters") is not None:
                        total_meters += parsed["filament_meters"]
                        has_meters = True
                    if parsed.get("layer_count") is not None:
                        max_layers = parsed["layer_count"] if max_layers is None else max(max_layers, parsed["layer_count"])
                    plates.append({
                        "index": idx,
                        "printTimeSeconds": round(parsed["print_time_seconds"], 1) if parsed.get("print_time_seconds") is not None else None,
                        "layerCount": parsed.get("layer_count"),
                        "filamentGrams": round(parsed["filament_grams"], 2) if parsed.get("filament_grams") is not None else None,
                        "filamentMeters": round(parsed["filament_meters"], 3) if parsed.get("filament_meters") is not None else None,
                    })
                if has_time or has_grams or has_meters or max_layers is not None:
                    return {
                        "print_time_seconds": total_time if has_time else None,
                        "layer_count": max_layers,
                        "filament_grams": total_grams if has_grams else None,
                        "filament_meters": total_meters if has_meters else None,
                        "plates": plates,
                    }, "statistics_json"

            # 2b. Metadata/slice_info.config
            slice_info_member = members.get("metadata/slice_info.config")
            if slice_info_member is not None:
                raw = threemf.read_zip_member_limited(archive, slice_info_member, max_bytes=8 * 1024 * 1024)
                parsed_info = parse_slice_info_config(raw)
                if (
                    parsed_info.get("print_time_seconds") is not None
                    or parsed_info.get("filament_grams") is not None
                    or parsed_info.get("layer_count") is not None
                ):
                    return parsed_info, "slice_info_config"

            # 2c. Metadata/plate_1.gcode fallback
            gcode_keys = sorted(k for k in members if k.startswith("metadata/") and k.endswith(".gcode"))
            if gcode_keys:
                raw = threemf.read_zip_member_limited(archive, members[gcode_keys[0]], max_bytes=64 * 1024 * 1024)
                parsed_gc = prusa.parse_gcode_metrics(raw.decode("utf-8", errors="replace"))
                if parsed_gc:
                    return parsed_gc, "gcode_comments"

    # 3. Standalone .gcode file in out_dir
    standalone_gcodes = sorted(out_dir.glob("*.gcode"))
    if standalone_gcodes:
        text = standalone_gcodes[0].read_text(encoding="utf-8", errors="replace")
        parsed_gc = prusa.parse_gcode_metrics(text)
        if parsed_gc:
            return parsed_gc, "gcode_comments"

    return {}, "slice_info_config"


def _orca_candidates(slicer_id: str) -> List[str]:
    system_name = platform.system().lower()
    candidates: List[str] = []

    if slicer_id == "orcaslicer":
        if system_name == "windows":
            for cmd in ("orca-slicer", "OrcaSlicer"):
                found = shutil.which(cmd)
                if found:
                    candidates.append(found)
            for env_key in ("PROGRAMFILES", "PROGRAMFILES(X86)"):
                root = os.environ.get(env_key)
                if root:
                    candidates.append(str(Path(root) / "OrcaSlicer" / "orca-slicer.exe"))
            local = os.environ.get("LOCALAPPDATA")
            if local:
                candidates.append(str(Path(local) / "Programs" / "OrcaSlicer" / "orca-slicer.exe"))
        elif system_name == "darwin":
            candidates.extend([
                "/Applications/OrcaSlicer.app",
                str(Path.home() / "Applications" / "OrcaSlicer.app"),
            ])
            found = shutil.which("orca-slicer")
            if found:
                candidates.append(found)
        else:
            for cmd in ("orca-slicer", "orcaslicer"):
                found = shutil.which(cmd)
                if found:
                    candidates.append(found)
            candidates.extend([
                "/usr/bin/orca-slicer",
                "/usr/local/bin/orca-slicer",
                "/opt/orcaslicer/orca-slicer",
            ])
            home_apps = Path.home() / "Applications"
            if home_apps.is_dir():
                for entry in sorted(home_apps.glob("*OrcaSlicer*.AppImage"), reverse=True):
                    candidates.append(str(entry))
    else:  # bambustudio
        if system_name == "windows":
            for cmd in ("bambu-studio", "BambuStudio"):
                found = shutil.which(cmd)
                if found:
                    candidates.append(found)
            for env_key in ("PROGRAMFILES", "PROGRAMFILES(X86)"):
                root = os.environ.get(env_key)
                if root:
                    candidates.append(str(Path(root) / "Bambu Studio" / "bambu-studio.exe"))
            local = os.environ.get("LOCALAPPDATA")
            if local:
                candidates.append(str(Path(local) / "Programs" / "Bambu Studio" / "bambu-studio.exe"))
        elif system_name == "darwin":
            candidates.extend([
                "/Applications/BambuStudio.app",
                "/Applications/Bambu Studio.app",
                str(Path.home() / "Applications" / "BambuStudio.app"),
            ])
            found = shutil.which("bambu-studio")
            if found:
                candidates.append(found)
        else:
            for cmd in ("bambu-studio", "bambustudio"):
                found = shutil.which(cmd)
                if found:
                    candidates.append(found)
            candidates.extend([
                "/usr/bin/bambu-studio",
                "/usr/local/bin/bambu-studio",
            ])
            home_apps = Path.home() / "Applications"
            if home_apps.is_dir():
                for entry in sorted(home_apps.glob("*Bambu*Studio*.AppImage"), reverse=True):
                    candidates.append(str(entry))

    return candidates


class OrcaFamilyProvider(SlicerProvider):
    dialect = "orca_bambu"
    supports_cli_slice = True
    supports_profile_index = True

    def __init__(
        self,
        slicer_id: str,
        display_name: str,
        default_flatpak_app_id: str,
        supports_statistics_flag: bool = False,
    ) -> None:
        self.slicer_id = slicer_id
        self.display_name = display_name
        self.default_flatpak_app_id = default_flatpak_app_id
        self.supports_statistics_flag = supports_statistics_flag

    def detect(
        self,
        custom_path: Optional[str] = None,
        flatpak_app_id: Optional[str] = None,
    ) -> SlicerInfo:
        hint = registry.install_hint_for_slicer(self.slicer_id)
        if custom_path and custom_path.strip():
            resolved_exe, bundle = registry.validate_custom_slicer_path(
                custom_path, expected_slicer_id=self.slicer_id
            )
            if resolved_exe:
                sys_roots, user_roots = registry.discover_profile_roots(
                    self.slicer_id, executable_path=resolved_exe, app_bundle_path=bundle
                )
                return SlicerInfo(
                    id=self.slicer_id,
                    display_name=self.display_name,
                    available=True,
                    executable_path=resolved_exe,
                    version=registry.probe_slicer_version(resolved_exe, bundle, self.slicer_id),
                    source="custom",
                    dialect=self.dialect,
                    supports_cli_slice=True,
                    supports_profile_index=True,
                    profile_roots=[*sys_roots, *user_roots],
                    system_profile_roots=sys_roots,
                    user_profile_roots=user_roots,
                    app_bundle_path=bundle,
                )

        if flatpak_app_id:
            validated_fp = registry.validate_flatpak_app_id(flatpak_app_id)
            if validated_fp and registry.is_flatpak_app_installed(validated_fp):
                sys_roots, user_roots = registry.discover_profile_roots(
                    self.slicer_id, flatpak_app_id=validated_fp
                )
                return SlicerInfo(
                    id=self.slicer_id,
                    display_name=self.display_name,
                    available=True,
                    executable_path=None,
                    version=None,
                    source="flatpak",
                    dialect=self.dialect,
                    supports_cli_slice=True,
                    supports_profile_index=True,
                    profile_roots=[*sys_roots, *user_roots],
                    system_profile_roots=sys_roots,
                    user_profile_roots=user_roots,
                    flatpak_app_id=validated_fp,
                )

        found = registry.find_first_existing_candidate(_orca_candidates(self.slicer_id))
        if found:
            resolved_exe, bundle = found
            sys_roots, user_roots = registry.discover_profile_roots(
                self.slicer_id, executable_path=resolved_exe, app_bundle_path=bundle
            )
            return SlicerInfo(
                id=self.slicer_id,
                display_name=self.display_name,
                available=True,
                executable_path=resolved_exe,
                version=registry.probe_slicer_version(resolved_exe, bundle, self.slicer_id),
                source="auto",
                dialect=self.dialect,
                supports_cli_slice=True,
                supports_profile_index=True,
                profile_roots=[*sys_roots, *user_roots],
                system_profile_roots=sys_roots,
                user_profile_roots=user_roots,
                app_bundle_path=bundle,
            )

        if platform.system().lower() == "linux" and self.default_flatpak_app_id:
            if registry.is_flatpak_app_installed(self.default_flatpak_app_id):
                sys_roots, user_roots = registry.discover_profile_roots(
                    self.slicer_id, flatpak_app_id=self.default_flatpak_app_id
                )
                return SlicerInfo(
                    id=self.slicer_id,
                    display_name=self.display_name,
                    available=True,
                    executable_path=None,
                    version=None,
                    source="flatpak",
                    dialect=self.dialect,
                    supports_cli_slice=True,
                    supports_profile_index=True,
                    profile_roots=[*sys_roots, *user_roots],
                    system_profile_roots=sys_roots,
                    user_profile_roots=user_roots,
                    flatpak_app_id=self.default_flatpak_app_id,
                )

        return SlicerInfo(
            id=self.slicer_id,
            display_name=self.display_name,
            available=False,
            executable_path=None,
            version=None,
            source="none",
            dialect=self.dialect,
            supports_cli_slice=True,
            supports_profile_index=True,
            install_hint=hint,
        )

    def index_profiles(self, info: SlicerInfo) -> Dict[str, Any]:
        return profiles.index_orca_family_profiles(info)

    def _should_use_export_statistics(self, info: SlicerInfo) -> bool:
        if not self.supports_statistics_flag:
            return False
        ver_tuple = registry.parse_version_tuple(info.version)
        if not ver_tuple:
            return True  # Try flag on OrcaSlicer; retry cleanly without if unsupported.
        return ver_tuple >= (2, 5, 0)

    def _build_prefix_argv(self, info: SlicerInfo) -> List[str]:
        prefix: List[str] = []
        if platform.system().lower() == "linux":
            has_display = bool(os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY"))
            if not has_display:
                xvfb_bin = shutil.which("xvfb-run")
                if not xvfb_bin:
                    raise HeadlessDisplayUnavailableError(
                        f"Linux headless slicing with {self.display_name} requires a display server or `xvfb-run` on PATH."
                    )
                prefix = [xvfb_bin, "-a"]

        if info.flatpak_app_id and not info.executable_path:
            flatpak_bin = shutil.which("flatpak") or "flatpak"
            return [*prefix, flatpak_bin, "run", info.flatpak_app_id]
        if not info.executable_path:
            raise SlicerExecutionError(f"{self.display_name} executable path is missing.")
        return [*prefix, info.executable_path]

    def _run_cli(self, argv: List[str], timeout_s: int) -> Tuple[int, str, str]:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if platform.system().lower() == "windows" else 0
        proc = subprocess.Popen(
            argv,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            errors="replace",
            shell=False,
            creationflags=creationflags,
        )
        try:
            stdout, stderr = proc.communicate(timeout=max(5, int(timeout_s)))
        except subprocess.TimeoutExpired as exc:
            proc.kill()
            proc.communicate()
            raise SlicerExecutionError(f"{self.display_name} timed out after {timeout_s}s.") from exc
        return proc.returncode, stdout or "", stderr or ""

    def slice_model(
        self,
        info: SlicerInfo,
        model_path: Path,
        profile_selection: Dict[str, Any],
        work_dir: Path,
        timeout_s: int = 120,
    ) -> SliceResult:
        out_dir = work_dir / "out"
        out_dir.mkdir(parents=True, exist_ok=True)
        exported_3mf = out_dir / "sliced.gcode.3mf"

        used_profiles: Dict[str, Optional[str]] = {"machine": None, "filament": None, "process": None}
        settings_files: List[str] = []
        filament_files: List[str] = []
        warnings: List[str] = []

        for category, filename in (("machine", "machine.json"), ("process", "process.json")):
            req = profile_selection.get(category)
            if isinstance(req, str) and req.strip():
                flattened, matched_name = profiles.resolve_flattened_orca_profile(info, category, req)
                if flattened is not None:
                    dest = work_dir / filename
                    dest.write_text(json.dumps(flattened, indent=2, ensure_ascii=False), encoding="utf-8")
                    settings_files.append(str(dest))
                    used_profiles[category] = matched_name
                else:
                    warnings.append(f"Requested {category} profile '{req.strip()}' was not found; using slicer default.")

        req_fil = profile_selection.get("filament")
        if isinstance(req_fil, str) and req_fil.strip():
            flattened_fil, matched_fil = profiles.resolve_flattened_orca_profile(info, "filament", req_fil)
            if flattened_fil is not None:
                dest = work_dir / "filament.json"
                dest.write_text(json.dumps(flattened_fil, indent=2, ensure_ascii=False), encoding="utf-8")
                filament_files.append(str(dest))
                used_profiles["filament"] = matched_fil
            else:
                warnings.append(f"Requested filament profile '{req_fil.strip()}' was not found; using slicer default.")

        orient_flag = "1" if profile_selection.get("orient") else "0"
        arrange_flag = "0" if profile_selection.get("arrange") is False else "1"

        def build_args(include_stats_flag: bool) -> List[str]:
            cmd = self._build_prefix_argv(info)
            if settings_files:
                cmd.extend(["--load-settings", ";".join(settings_files)])
            if filament_files:
                cmd.extend(["--load-filaments", ";".join(filament_files)])
            cmd.extend([
                "--arrange", arrange_flag,
                "--orient", orient_flag,
                "--allow-newer-file",
                "--slice", "0",
                "--min-save",
                "--outputdir", str(out_dir),
                "--export-3mf", exported_3mf.name,
            ])
            if include_stats_flag:
                cmd.append("--export-statistics")
            cmd.append(str(model_path))
            return cmd

        use_stats = self._should_use_export_statistics(info)
        returncode, stdout, stderr = self._run_cli(build_args(use_stats), timeout_s=timeout_s)
        combined_err = f"{stdout}\n{stderr}".strip()

        if (
            use_stats
            and returncode != 0
            and "export-statistics" in combined_err.lower()
            and any(tok in combined_err.lower() for tok in ("unknown", "unrecognized", "invalid option"))
        ):
            returncode, stdout, stderr = self._run_cli(build_args(False), timeout_s=timeout_s)
            combined_err = f"{stdout}\n{stderr}".strip()

        if returncode != 0:
            if returncode in _CRASH_EXIT_CODES:
                raise SlicerExecutionError(
                    f"{self.display_name} crashed (exit code {returncode}). "
                    "This can happen with multi-color painted .3mf files combined with --load-filaments or sparse profiles."
                )
            snippet = combined_err[:400]
            hint = ""
            if info.flatpak_app_id and not info.executable_path:
                hint = " (Flatpak sandboxing may restrict access to temporary directories.)"
            raise SlicerExecutionError(
                f"{self.display_name} exited with code {returncode}"
                + (f": {snippet}" if snippet else ".")
                + hint
            )

        metrics, stats_source = extract_metrics_from_orca_output(out_dir, exported_3mf)
        print_time = metrics.get("print_time_seconds")
        layers = metrics.get("layer_count")
        grams = metrics.get("filament_grams")
        meters = metrics.get("filament_meters")
        plates = metrics.get("plates") or []

        if print_time is None and grams is None:
            warnings.append(f"{self.display_name} finished, but no slice statistics were found in its output.")

        parts = [f"Sliced with {self.display_name}: {format_duration_short(print_time)}"]
        if layers is not None:
            parts.append(f"{layers} layers")
        if grams is not None or meters is not None:
            usage_bits = []
            if grams is not None:
                usage_bits.append(f"{grams:.1f} g")
            if meters is not None:
                usage_bits.append(f"{meters:.2f} m")
            parts.append(" / ".join(usage_bits))

        return SliceResult(
            estimated=False,
            slicer_id=self.slicer_id,
            slicer_name=self.display_name,
            print_time_seconds=print_time,
            layer_count=layers,
            filament_grams=grams,
            filament_meters=meters,
            stats_source=stats_source,
            warnings=warnings,
            profile_used=used_profiles,
            plates=plates,
            summary=", ".join(parts) + ".",
            note=UNTRUSTED_3D_NOTE,
        )


def create_orca_provider() -> OrcaFamilyProvider:
    return OrcaFamilyProvider(
        slicer_id="orcaslicer",
        display_name="OrcaSlicer",
        default_flatpak_app_id="com.orcaslicer.OrcaSlicer",
        supports_statistics_flag=True,
    )


def create_bambu_provider() -> OrcaFamilyProvider:
    return OrcaFamilyProvider(
        slicer_id="bambustudio",
        display_name="Bambu Studio",
        default_flatpak_app_id="com.bambulab.BambuStudio",
        supports_statistics_flag=False,
    )
