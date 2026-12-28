from __future__ import annotations

import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
from typing import Any, Dict, List, Optional, Tuple

if __package__:
    from .base import (
        SlicerExecutionError,
        SlicerInfo,
        SlicerProvider,
        SliceResult,
        UNTRUSTED_3D_NOTE,
        format_duration_short,
    )
    from . import profiles, registry
else:
    from base import (  # type: ignore
        SlicerExecutionError,
        SlicerInfo,
        SlicerProvider,
        SliceResult,
        UNTRUSTED_3D_NOTE,
        format_duration_short,
    )
    import profiles  # type: ignore
    import registry  # type: ignore


_TIME_LINE_RE = re.compile(
    r"^\s*;\s*(?:estimated printing time(?:\s*\([^)]*\))?|total estimated time)\s*[:=]\s*(.+?)\s*$",
    re.IGNORECASE | re.MULTILINE,
)
_FILAMENT_MM_RE = re.compile(
    r"^\s*;\s*filament used\s*\[mm\]\s*[:=]\s*([0-9.,\s]+)\s*$",
    re.IGNORECASE | re.MULTILINE,
)
_FILAMENT_G_RE = re.compile(
    r"^\s*;\s*(?:total\s+)?filament used\s*\[g\]\s*[:=]\s*([0-9.,\s]+)\s*$",
    re.IGNORECASE | re.MULTILINE,
)
_TOTAL_LAYERS_RE = re.compile(
    r"^\s*;\s*(?:total\s+layers?\s+count|total_layer_number|layer_count)\s*[:=]\s*(\d+)\s*$",
    re.IGNORECASE | re.MULTILINE,
)
_LAYER_MARKER_RE = re.compile(r"^\s*;\s*(?:LAYER_CHANGE|LAYER:\s*\d+)\b", re.IGNORECASE | re.MULTILINE)
_DURATION_TOKEN_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(d|day|days|h|hr|hrs|m|min|mins|s|sec|secs)\b", re.IGNORECASE)


def parse_gcode_duration_seconds(raw_text: str) -> Optional[float]:
    if not raw_text:
        return None
    total = 0.0
    matched = False
    for num_str, unit in _DURATION_TOKEN_RE.findall(raw_text):
        matched = True
        val = float(num_str)
        u = unit.lower()
        if u.startswith("d"):
            total += val * 86400.0
        elif u.startswith("h"):
            total += val * 3600.0
        elif u.startswith("m"):
            total += val * 60.0
        else:
            total += val
    if matched:
        return total
    colon_match = re.search(r"\b(\d+):(\d{2}):(\d{2})\b", raw_text)
    if colon_match:
        h, m, s = (int(colon_match.group(1)), int(colon_match.group(2)), int(colon_match.group(3)))
        return float(h * 3600 + m * 60 + s)
    return None


def _sum_csv_floats(raw_value: str) -> Optional[float]:
    vals: List[float] = []
    for part in raw_value.split(","):
        cleaned = part.strip()
        if not cleaned:
            continue
        try:
            vals.append(float(cleaned))
        except ValueError:
            continue
    return sum(vals) if vals else None


def parse_gcode_metrics(gcode_text: str) -> Dict[str, Any]:
    """Parse print time, layer count, and filament usage from Prusa/Orca/Bambu G-code comments."""
    if not gcode_text:
        return {}

    # Comments normally live in the header and footer; scan full text if modest, else head + tail.
    if len(gcode_text) > 2 * 1024 * 1024:
        sample = gcode_text[:512 * 1024] + "\n" + gcode_text[-512 * 1024:]
    else:
        sample = gcode_text

    result: Dict[str, Any] = {}

    time_matches = _TIME_LINE_RE.findall(sample)
    if time_matches:
        parsed_time = parse_gcode_duration_seconds(time_matches[-1])
        if parsed_time is not None:
            result["print_time_seconds"] = parsed_time

    mm_matches = _FILAMENT_MM_RE.findall(sample)
    if mm_matches:
        total_mm = _sum_csv_floats(mm_matches[-1])
        if total_mm is not None:
            result["filament_meters"] = total_mm / 1000.0

    g_matches = _FILAMENT_G_RE.findall(sample)
    if g_matches:
        total_g = _sum_csv_floats(g_matches[-1])
        if total_g is not None:
            result["filament_grams"] = total_g

    layer_matches = _TOTAL_LAYERS_RE.findall(sample)
    if layer_matches:
        result["layer_count"] = int(layer_matches[-1])
    else:
        marker_count = len(_LAYER_MARKER_RE.findall(gcode_text))
        if marker_count > 0:
            result["layer_count"] = marker_count

    return result


def _prusa_candidates() -> List[str]:
    system_name = platform.system().lower()
    candidates: List[str] = []
    if system_name == "windows":
        for cmd in ("prusa-slicer-console", "prusa-slicer"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
        for env_key in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
            root = os.environ.get(env_key)
            if not root:
                continue
            candidates.extend([
                str(Path(root) / "Prusa3D" / "PrusaSlicer" / "prusa-slicer-console.exe"),
                str(Path(root) / "Prusa3D" / "PrusaSlicer" / "prusa-slicer.exe"),
            ])
    elif system_name == "darwin":
        candidates.extend([
            "/Applications/Original Prusa Drivers/PrusaSlicer.app",
            "/Applications/PrusaSlicer.app",
            str(Path.home() / "Applications" / "PrusaSlicer.app"),
        ])
        for cmd in ("prusa-slicer", "PrusaSlicer"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
    else:
        for cmd in ("prusa-slicer", "prusaslicer"):
            found = shutil.which(cmd)
            if found:
                candidates.append(found)
        candidates.extend([
            "/usr/bin/prusa-slicer",
            "/usr/local/bin/prusa-slicer",
            "/opt/prusa-slicer/prusa-slicer",
        ])
        home_apps = Path.home() / "Applications"
        if home_apps.is_dir():
            for entry in sorted(home_apps.glob("*PrusaSlicer*.AppImage"), reverse=True):
                candidates.append(str(entry))
    return candidates


def _resolve_windows_console_sibling(exe_path: str) -> str:
    """On Windows, prefer prusa-slicer-console.exe next to prusa-slicer.exe for reliable CLI stdout/exit codes."""
    if platform.system().lower() != "windows":
        return exe_path
    path_obj = Path(exe_path)
    if path_obj.name.lower() == "prusa-slicer.exe":
        sibling = path_obj.with_name("prusa-slicer-console.exe")
        if sibling.is_file():
            try:
                resolved = sibling.resolve(strict=True)
                if registry.is_allowed_slicer_filename(resolved.name):
                    return str(resolved)
            except (OSError, ValueError):
                pass
    return exe_path


class PrusaSlicerProvider(SlicerProvider):
    slicer_id = "prusaslicer"
    display_name = "PrusaSlicer"
    dialect = "prusa"
    supports_cli_slice = True
    supports_profile_index = True
    default_flatpak_app_id = "com.prusa3d.PrusaSlicer"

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

        found = registry.find_first_existing_candidate(_prusa_candidates())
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
        return profiles.index_prusa_profiles(info)

    def _build_argv(
        self,
        info: SlicerInfo,
        out_gcode: Path,
        model_path: Path,
        merged_ini_path: Optional[Path],
    ) -> List[str]:
        if info.flatpak_app_id and not info.executable_path:
            flatpak_bin = shutil.which("flatpak") or "flatpak"
            cmd = [flatpak_bin, "run", info.flatpak_app_id]
        else:
            if not info.executable_path:
                raise SlicerExecutionError("PrusaSlicer executable path is missing.")
            cli_bin = _resolve_windows_console_sibling(info.executable_path)
            cmd = [cli_bin]

        cmd.extend(["--export-gcode", "--output", str(out_gcode)])
        if merged_ini_path is not None:
            cmd.extend(["--load", str(merged_ini_path)])
        cmd.append(str(model_path))
        return cmd

    def slice_model(
        self,
        info: SlicerInfo,
        model_path: Path,
        profile_selection: Dict[str, Any],
        work_dir: Path,
        timeout_s: int = 120,
    ) -> SliceResult:
        out_gcode = work_dir / "output.gcode"
        ini_text, used_profiles = profiles.resolve_merged_prusa_ini(
            info,
            machine_name=profile_selection.get("machine"),
            filament_name=profile_selection.get("filament"),
            process_name=profile_selection.get("process"),
        )
        merged_ini_path: Optional[Path] = None
        if ini_text:
            merged_ini_path = work_dir / "merged_profile.ini"
            merged_ini_path.write_text(ini_text, encoding="utf-8")

        argv = self._build_argv(info, out_gcode, model_path, merged_ini_path)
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
            _stdout, stderr = proc.communicate(timeout=max(5, int(timeout_s)))
        except subprocess.TimeoutExpired as exc:
            proc.kill()
            proc.communicate()
            raise SlicerExecutionError(f"PrusaSlicer timed out after {timeout_s}s.") from exc

        if proc.returncode != 0:
            snippet = (stderr or "").strip()[:400]
            raise SlicerExecutionError(
                f"PrusaSlicer exited with code {proc.returncode}" + (f": {snippet}" if snippet else ".")
            )

        if not out_gcode.is_file():
            raise SlicerExecutionError("PrusaSlicer completed without producing a G-code output file.")

        gcode_text = out_gcode.read_text(encoding="utf-8", errors="replace")
        metrics = parse_gcode_metrics(gcode_text)
        print_time = metrics.get("print_time_seconds")
        layers = metrics.get("layer_count")
        grams = metrics.get("filament_grams")
        meters = metrics.get("filament_meters")

        warnings: List[str] = []
        if print_time is None and grams is None:
            warnings.append("G-code was generated, but PrusaSlicer summary comments were missing or unrecognized.")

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
            stats_source="gcode_comments",
            warnings=warnings,
            profile_used=used_profiles,
            plates=[{
                "index": 1,
                "printTimeSeconds": round(print_time, 1) if print_time is not None else None,
                "layerCount": layers,
                "filamentGrams": round(grams, 2) if grams is not None else None,
                "filamentMeters": round(meters, 3) if meters is not None else None,
            }],
            summary=", ".join(parts) + ".",
            note=UNTRUSTED_3D_NOTE,
        )
