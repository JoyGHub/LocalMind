from __future__ import annotations

import os
from pathlib import Path
import platform
import plistlib
import re
import shutil
import subprocess
from typing import Dict, List, Optional, Tuple

if __package__:
    from .base import SlicerInfo, SlicerProvider
else:
    from base import SlicerInfo, SlicerProvider  # type: ignore


SLICER_PRIORITY: Tuple[str, ...] = (
    "orcaslicer",
    "bambustudio",
    "prusaslicer",
    "crealityprint",
    "cura",
)

ALLOWED_FLATPAK_APP_IDS = frozenset({
    "com.orcaslicer.OrcaSlicer",
    "com.bambulab.BambuStudio",
    "com.prusa3d.PrusaSlicer",
})

DEFAULT_FLATPAK_IDS: Dict[str, str] = {
    "orcaslicer": "com.orcaslicer.OrcaSlicer",
    "bambustudio": "com.bambulab.BambuStudio",
    "prusaslicer": "com.prusa3d.PrusaSlicer",
}

_FORBIDDEN_PATH_CHARS = frozenset('"\r\n\x00&|;`$<>')
_FORBIDDEN_BINARY_STEMS = frozenset({
    "cmd", "command", "powershell", "pwsh", "bash", "sh", "zsh", "fish", "dash", "ksh",
    "python", "python2", "python3", "py", "node", "nodejs", "deno", "bun",
    "rundll32", "regsvr32", "mshta", "cscript", "wscript", "certutil", "bitsadmin",
    "curl", "wget", "explorer", "open", "xdg-open", "env", "sudo",
})
_DISALLOWED_EXTENSIONS = frozenset({
    ".sh", ".bash", ".zsh", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".js",
    ".mjs", ".cjs", ".py", ".pyw", ".pl", ".rb", ".dll", ".so", ".dylib",
    ".msi", ".dmg", ".pkg", ".deb", ".rpm", ".txt", ".json", ".ini", ".cfg",
})

# Strict case-insensitive allowlist matching known slicer binary names (including version/arch suffixes).
ALLOWED_SLICER_BINARY_RE = re.compile(
    r"^(?:"
    r"orca[-_]?slicer(?:[-_.][A-Za-z0-9.+-]+)*"
    r"|bambu[-_]?studio(?:[-_.][A-Za-z0-9.+-]+)*"
    r"|prusa[-_]?slicer(?:[-_]?console)?(?:[-_.][A-Za-z0-9.+-]+)*"
    r"|creality[-_]?print(?:[-_.][A-Za-z0-9.+-]+)*"
    r"|(?:ultimaker[-_]?)?cura(?:[-_.][A-Za-z0-9.+-]+)*"
    r")$",
    re.IGNORECASE,
)

_SLICER_ID_BY_PATTERN: Tuple[Tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"^orca[-_]?slicer", re.IGNORECASE), "orcaslicer"),
    (re.compile(r"^bambu[-_]?studio", re.IGNORECASE), "bambustudio"),
    (re.compile(r"^prusa[-_]?slicer", re.IGNORECASE), "prusaslicer"),
    (re.compile(r"^creality[-_]?print", re.IGNORECASE), "crealityprint"),
    (re.compile(r"^(?:ultimaker[-_]?)?cura", re.IGNORECASE), "cura"),
)

_VERSION_RE = re.compile(r"(?:^|[^0-9])v?(\d+\.\d+(?:\.\d+)?)(?:[^0-9]|$)", re.IGNORECASE)


def _is_unc_or_device_path(raw_path: str) -> bool:
    stripped = raw_path.lstrip()
    return stripped.startswith(("\\\\", "//", "\\\\?\\", "\\\\.\\"))


def _strip_allowed_binary_suffix(filename: str) -> Tuple[str, Optional[str]]:
    lower = filename.lower()
    for suffix in (".exe", ".appimage"):
        if lower.endswith(suffix):
            return filename[: -len(suffix)], suffix
    return filename, None


def is_allowed_slicer_filename(filename: str) -> bool:
    cleaned = (filename or "").strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned or "\x00" in cleaned:
        return False

    lower = cleaned.lower()
    for bad_ext in _DISALLOWED_EXTENSIONS:
        if lower.endswith(bad_ext):
            return False

    stem, _ = _strip_allowed_binary_suffix(cleaned)
    if not stem:
        return False
    if stem.lower() in _FORBIDDEN_BINARY_STEMS:
        return False
    return bool(ALLOWED_SLICER_BINARY_RE.fullmatch(stem))


def infer_slicer_id_from_name(name: str) -> Optional[str]:
    stem, _ = _strip_allowed_binary_suffix(Path(name).name)
    for pattern, sid in _SLICER_ID_BY_PATTERN:
        if pattern.search(stem):
            return sid
    return None


def _resolve_macos_app_bundle(bundle_path: Path) -> Tuple[Path, Optional[Path]]:
    """Resolve a macOS .app bundle directory to Contents/MacOS/<slicer_binary>."""
    macos_dir = bundle_path / "Contents" / "MacOS"
    if not macos_dir.is_dir():
        raise ValueError(f"macOS app bundle is missing Contents/MacOS: {bundle_path}")

    candidates: List[Path] = []
    for entry in sorted(macos_dir.iterdir()):
        if entry.is_file() and is_allowed_slicer_filename(entry.name):
            candidates.append(entry)

    if not candidates:
        raise ValueError(f"No recognized slicer executable found inside {macos_dir}.")

    # Prefer non-console / primary name matching the bundle stem.
    bundle_stem = bundle_path.stem.lower()
    candidates.sort(key=lambda p: (0 if p.name.lower() == bundle_stem else 1, len(p.name)))
    return candidates[0], bundle_path


def _find_enclosing_app_bundle(exe_path: Path) -> Optional[str]:
    for parent in exe_path.parents:
        if parent.suffix.lower() == ".app" and (parent / "Contents" / "MacOS").is_dir():
            return str(parent)
    return None


def validate_custom_slicer_path(
    raw_path: Optional[str],
    expected_slicer_id: Optional[str] = None,
) -> Tuple[Optional[str], Optional[str]]:
    """Strictly validate a user-provided slicer executable path or macOS .app bundle.

    Returns (resolved_executable_path, app_bundle_path) or (None, None) when empty.
    Raises ValueError on any disallowed or invalid path.
    """
    if raw_path is None:
        return None, None
    if not isinstance(raw_path, str):
        raise ValueError("Slicer executable path must be a string.")

    cleaned = raw_path.strip().strip('"').strip("'")
    if not cleaned:
        return None, None
    if len(cleaned) > 4096:
        raise ValueError("Slicer executable path is too long.")
    if any(ch in _FORBIDDEN_PATH_CHARS for ch in cleaned) or any(ord(ch) < 32 for ch in cleaned):
        raise ValueError("Slicer executable path contains disallowed characters.")
    if _is_unc_or_device_path(cleaned):
        raise ValueError("UNC and device paths are not allowed for slicer executables.")

    expanded = Path(cleaned).expanduser()
    raw_name = expanded.name

    app_bundle: Optional[Path] = None
    candidate: Path = expanded

    if raw_name.lower().endswith(".app") and expanded.is_dir():
        candidate, app_bundle = _resolve_macos_app_bundle(expanded)
    elif not is_allowed_slicer_filename(raw_name):
        raise ValueError(
            f"Unsupported slicer executable name '{raw_name}'. "
            "Allowed names: OrcaSlicer, BambuStudio, PrusaSlicer, CrealityPrint, UltiMaker-Cura."
        )

    try:
        resolved = candidate.resolve(strict=True)
    except (OSError, RuntimeError, ValueError) as exc:
        raise ValueError(f"Slicer executable was not found: {cleaned}") from exc

    resolved_str = str(resolved)
    if _is_unc_or_device_path(resolved_str) or any(ch in _FORBIDDEN_PATH_CHARS for ch in resolved_str):
        raise ValueError("Resolved slicer executable path is unsafe.")
    if not resolved.is_file():
        raise ValueError("Slicer executable path must point to a regular file.")
    # Verify resolved target name as well to prevent symlink spoofing (e.g. orca-slicer -> /bin/sh).
    if not is_allowed_slicer_filename(resolved.name):
        raise ValueError(
            f"Resolved target '{resolved.name}' is not an allowed slicer binary."
        )

    if expected_slicer_id:
        inferred = infer_slicer_id_from_name(resolved.name)
        if inferred and inferred != expected_slicer_id:
            raise ValueError(
                f"Executable '{resolved.name}' appears to be {inferred}, not {expected_slicer_id}."
            )

    enclosing_bundle = str(app_bundle.resolve()) if app_bundle else _find_enclosing_app_bundle(resolved)
    return resolved_str, enclosing_bundle


def validate_flatpak_app_id(raw_id: Optional[str]) -> Optional[str]:
    if raw_id is None:
        return None
    if not isinstance(raw_id, str):
        raise ValueError("flatpak_app_id must be a string.")
    cleaned = raw_id.strip()
    if not cleaned:
        return None
    if cleaned not in ALLOWED_FLATPAK_APP_IDS:
        allowed = ", ".join(sorted(ALLOWED_FLATPAK_APP_IDS))
        raise ValueError(f"Unsupported Flatpak app ID '{cleaned}'. Allowed: {allowed}.")
    return cleaned


def is_flatpak_app_installed(app_id: str) -> bool:
    if app_id not in ALLOWED_FLATPAK_APP_IDS:
        return False
    flatpak_bin = shutil.which("flatpak")
    if not flatpak_bin:
        return False
    try:
        completed = subprocess.run(
            [flatpak_bin, "info", app_id],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            timeout=5,
            check=False,
        )
        return completed.returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def _read_macos_bundle_version(app_bundle_path: Optional[str]) -> Optional[str]:
    if not app_bundle_path:
        return None
    plist_path = Path(app_bundle_path) / "Contents" / "Info.plist"
    if not plist_path.is_file():
        return None
    try:
        with plist_path.open("rb") as handle:
            data = plistlib.load(handle)
        if isinstance(data, dict):
            for key in ("CFBundleShortVersionString", "CFBundleVersion"):
                val = data.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
    except Exception:
        return None
    return None


def probe_slicer_version(
    executable_path: Optional[str],
    app_bundle_path: Optional[str] = None,
    slicer_id: Optional[str] = None,
) -> Optional[str]:
    if app_bundle_path:
        plist_ver = _read_macos_bundle_version(app_bundle_path)
        if plist_ver:
            return plist_ver

    if executable_path:
        match = _VERSION_RE.search(Path(executable_path).name)
        if match:
            return match.group(1)
        # Check parent folder name (e.g., ".../UltiMaker Cura 5.8.0/...")
        parent_match = _VERSION_RE.search(Path(executable_path).parent.name)
        if parent_match:
            return parent_match.group(1)

    if not executable_path:
        return None

    system_name = platform.system().lower()
    is_console_prusa = "prusa-slicer-console" in Path(executable_path).name.lower()
    # Avoid spawning GUI binaries on Windows just to sniff a version string during detection.
    if system_name == "windows" and not is_console_prusa:
        return None
    if slicer_id in {"crealityprint", "cura"}:
        return None

    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if system_name == "windows" else 0
    for flag in ("--version", "--help"):
        try:
            proc = subprocess.run(
                [executable_path, flag],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                errors="replace",
                shell=False,
                timeout=5,
                check=False,
                creationflags=creationflags,
            )
            output = (proc.stdout or "")[:2000]
            ver_match = _VERSION_RE.search(output)
            if ver_match:
                return ver_match.group(1)
        except (OSError, subprocess.TimeoutExpired):
            return None
    return None


def _existing_dirs(paths: List[Path]) -> List[str]:
    seen = set()
    out: List[str] = []
    for path in paths:
        try:
            if not path.is_dir():
                continue
            resolved = path.resolve()
        except OSError:
            continue
        norm = os.path.normcase(str(resolved))
        if norm not in seen:
            seen.add(norm)
            out.append(str(resolved))
    return out


def discover_profile_roots(
    slicer_id: str,
    executable_path: Optional[str] = None,
    flatpak_app_id: Optional[str] = None,
    app_bundle_path: Optional[str] = None,
) -> Tuple[List[str], List[str]]:
    """Return (system_profile_roots, user_profile_roots) that exist on disk."""
    system_name = platform.system().lower()
    home = Path.home()
    appdata = os.environ.get("APPDATA")
    xdg_config = Path(os.environ.get("XDG_CONFIG_HOME") or (home / ".config"))
    xdg_data = Path(os.environ.get("XDG_DATA_HOME") or (home / ".local" / "share"))

    system_candidates: List[Path] = []
    user_candidates: List[Path] = []

    exe_dir = Path(executable_path).resolve().parent if executable_path else None
    bundle_resources = Path(app_bundle_path) / "Contents" / "Resources" if app_bundle_path else None

    if slicer_id == "orcaslicer":
        if system_name == "windows" and appdata:
            cfg = Path(appdata) / "OrcaSlicer"
            system_candidates.append(cfg / "system")
            user_candidates.append(cfg / "user")
        elif system_name == "darwin":
            cfg = home / "Library" / "Application Support" / "OrcaSlicer"
            system_candidates.append(cfg / "system")
            user_candidates.append(cfg / "user")
        else:
            if flatpak_app_id:
                cfg = home / ".var" / "app" / flatpak_app_id / "config" / "OrcaSlicer"
                system_candidates.append(cfg / "system")
                user_candidates.append(cfg / "user")
            cfg = xdg_config / "OrcaSlicer"
            system_candidates.append(cfg / "system")
            user_candidates.append(cfg / "user")
        if exe_dir:
            system_candidates.extend([exe_dir / "resources" / "profiles", exe_dir / "system"])
            user_candidates.append(exe_dir / "user")
        if bundle_resources:
            system_candidates.append(bundle_resources / "profiles")

    elif slicer_id == "bambustudio":
        if system_name == "windows" and appdata:
            cfg = Path(appdata) / "BambuStudio"
            system_candidates.append(cfg / "system")
            user_candidates.append(cfg / "user")
        elif system_name == "darwin":
            cfg = home / "Library" / "Application Support" / "BambuStudio"
            system_candidates.append(cfg / "system")
            user_candidates.append(cfg / "user")
        else:
            if flatpak_app_id:
                cfg = home / ".var" / "app" / flatpak_app_id / "config" / "BambuStudio"
                system_candidates.append(cfg / "system")
                user_candidates.append(cfg / "user")
            cfg = xdg_config / "BambuStudio"
            system_candidates.append(cfg / "system")
            user_candidates.append(cfg / "user")
        if exe_dir:
            system_candidates.extend([exe_dir / "resources" / "profiles", exe_dir / "system"])
            user_candidates.append(exe_dir / "user")
        if bundle_resources:
            system_candidates.append(bundle_resources / "profiles")

    elif slicer_id == "prusaslicer":
        if system_name == "windows" and appdata:
            cfg = Path(appdata) / "PrusaSlicer"
            system_candidates.append(cfg / "vendor")
            user_candidates.append(cfg)
        elif system_name == "darwin":
            cfg = home / "Library" / "Application Support" / "PrusaSlicer"
            system_candidates.append(cfg / "vendor")
            user_candidates.append(cfg)
        else:
            if flatpak_app_id:
                cfg = home / ".var" / "app" / flatpak_app_id / "config" / "PrusaSlicer"
                system_candidates.append(cfg / "vendor")
                user_candidates.append(cfg)
            cfg = xdg_config / "PrusaSlicer"
            system_candidates.append(cfg / "vendor")
            user_candidates.append(cfg)
        if exe_dir:
            system_candidates.append(exe_dir / "resources" / "profiles")
        if bundle_resources:
            system_candidates.append(bundle_resources / "profiles")

    elif slicer_id == "crealityprint":
        if system_name == "windows" and appdata:
            base = Path(appdata) / "Creality" / "CrealityPrint"
            if base.is_dir():
                for child in sorted(base.iterdir(), reverse=True):
                    if child.is_dir():
                        user_candidates.append(child / "user")
                        system_candidates.append(child / "system")
        elif system_name == "darwin":
            base = home / "Library" / "Application Support" / "Creality" / "CrealityPrint"
            user_candidates.append(base)
        else:
            user_candidates.append(xdg_config / "Creality" / "CrealityPrint")
        if exe_dir:
            system_candidates.append(exe_dir / "resources" / "profiles")

    elif slicer_id == "cura":
        if system_name == "windows" and appdata:
            user_candidates.append(Path(appdata) / "cura")
        elif system_name == "darwin":
            user_candidates.append(home / "Library" / "Application Support" / "cura")
        else:
            user_candidates.append(xdg_data / "cura")

    return _existing_dirs(system_candidates), _existing_dirs(user_candidates)


def parse_version_tuple(version: Optional[str]) -> Tuple[int, ...]:
    if not version:
        return ()
    parts: List[int] = []
    for token in re.findall(r"\d+", version)[:4]:
        parts.append(int(token))
    return tuple(parts)


def install_hint_for_slicer(slicer_id: str) -> str:
    hints = {
        "orcaslicer": "Install OrcaSlicer (recommended) or configure a custom OrcaSlicer executable path in Settings -> 3D Printing.",
        "bambustudio": "Install Bambu Studio or configure a custom Bambu Studio executable path in Settings -> 3D Printing.",
        "prusaslicer": "Install PrusaSlicer or configure a custom PrusaSlicer executable path in Settings -> 3D Printing.",
        "crealityprint": "Install Creality Print or configure its executable path in Settings -> 3D Printing (GUI handoff only).",
        "cura": "Install UltiMaker Cura or configure its executable path in Settings -> 3D Printing (GUI handoff only).",
    }
    return hints.get(slicer_id, "Install a desktop slicer (OrcaSlicer, Bambu Studio, or PrusaSlicer) or set a custom path in Settings -> 3D Printing.")


def find_first_existing_candidate(candidates: List[str]) -> Optional[Tuple[str, Optional[str]]]:
    seen = set()
    for raw in candidates:
        if not raw:
            continue
        norm = os.path.normcase(os.path.abspath(raw))
        if norm in seen:
            continue
        seen.add(norm)
        path_obj = Path(raw)
        if path_obj.suffix.lower() == ".app" and path_obj.is_dir():
            try:
                exe, bundle = _resolve_macos_app_bundle(path_obj)
                if exe.is_file() and is_allowed_slicer_filename(exe.resolve(strict=True).name):
                    return str(exe.resolve()), str(bundle.resolve())
            except (OSError, ValueError):
                continue
        elif path_obj.is_file():
            try:
                resolved = path_obj.resolve(strict=True)
                if is_allowed_slicer_filename(resolved.name):
                    return str(resolved), _find_enclosing_app_bundle(resolved)
            except (OSError, RuntimeError, ValueError):
                continue
    return None


def get_slicer_providers() -> Dict[str, SlicerProvider]:
    if __package__:
        from .gui_only import create_creality_provider, create_cura_provider
        from .orca_family import create_bambu_provider, create_orca_provider
        from .prusa import PrusaSlicerProvider
    else:
        from gui_only import create_creality_provider, create_cura_provider  # type: ignore
        from orca_family import create_bambu_provider, create_orca_provider  # type: ignore
        from prusa import PrusaSlicerProvider  # type: ignore

    return {
        "orcaslicer": create_orca_provider(),
        "bambustudio": create_bambu_provider(),
        "prusaslicer": PrusaSlicerProvider(),
        "crealityprint": create_creality_provider(),
        "cura": create_cura_provider(),
    }


def detect_all_slicers(
    custom_path: Optional[str] = None,
    preferred_slicer_id: Optional[str] = None,
    flatpak_app_id: Optional[str] = None,
) -> Dict[str, object]:
    providers = get_slicer_providers()
    preferred = (preferred_slicer_id or "").strip().lower()
    if preferred == "auto":
        preferred = ""

    validated_custom_error: Optional[str] = None
    cleaned_custom = (custom_path or "").strip()
    custom_target_id: Optional[str] = preferred or None
    if cleaned_custom:
        try:
            resolved_exe, _ = validate_custom_slicer_path(cleaned_custom)
            if resolved_exe and not custom_target_id:
                custom_target_id = infer_slicer_id_from_name(resolved_exe)
        except ValueError as exc:
            validated_custom_error = str(exc)

    validated_flatpak: Optional[str] = None
    flatpak_error: Optional[str] = None
    if flatpak_app_id and flatpak_app_id.strip():
        try:
            validated_flatpak = validate_flatpak_app_id(flatpak_app_id)
        except ValueError as exc:
            flatpak_error = str(exc)

    results: List[Dict[str, object]] = []
    infos: Dict[str, SlicerInfo] = {}

    for sid in SLICER_PRIORITY:
        provider = providers[sid]
        use_custom = cleaned_custom if (cleaned_custom and sid == custom_target_id and not validated_custom_error) else None
        use_flatpak = (
            validated_flatpak
            if (validated_flatpak and DEFAULT_FLATPAK_IDS.get(sid) == validated_flatpak)
            else None
        )
        try:
            info = provider.detect(custom_path=use_custom, flatpak_app_id=use_flatpak)
        except ValueError as exc:
            info = SlicerInfo(
                id=sid,
                display_name=provider.display_name,
                available=False,
                executable_path=None,
                version=None,
                source="custom",
                dialect=provider.dialect,
                supports_cli_slice=provider.supports_cli_slice,
                supports_profile_index=provider.supports_profile_index,
                error=str(exc),
                install_hint=install_hint_for_slicer(sid),
            )
        infos[sid] = info
        results.append(info.to_dict())

    active_id: Optional[str] = None
    if preferred and preferred in infos and infos[preferred].available:
        active_id = preferred
    elif custom_target_id and custom_target_id in infos and infos[custom_target_id].available:
        active_id = custom_target_id
    else:
        for sid in SLICER_PRIORITY:
            if infos[sid].available:
                active_id = sid
                break

    payload: Dict[str, object] = {
        "slicers": results,
        "activeSlicerId": active_id,
        "hasAvailableSlicer": active_id is not None,
        "hasCliSlicer": any(infos[sid].available and infos[sid].supports_cli_slice for sid in SLICER_PRIORITY),
    }
    if validated_custom_error:
        payload["customPathError"] = validated_custom_error
    if flatpak_error:
        payload["flatpakError"] = flatpak_error
    return payload


def resolve_active_slicer(
    slicer_id: Optional[str] = None,
    custom_path: Optional[str] = None,
    flatpak_app_id: Optional[str] = None,
    require_cli: bool = False,
) -> Tuple[Optional[SlicerProvider], Optional[SlicerInfo]]:
    """Resolve the requested (or best auto-detected) slicer provider and info.

    Raises ValueError immediately if custom_path or flatpak_app_id is provided and invalid.
    """
    providers = get_slicer_providers()
    cleaned_id = (slicer_id or "").strip().lower()
    if cleaned_id == "auto":
        cleaned_id = ""

    if cleaned_id and cleaned_id not in providers:
        raise ValueError(f"Unsupported slicer '{cleaned_id}'.")

    cleaned_custom = (custom_path or "").strip()
    validated_flatpak = validate_flatpak_app_id(flatpak_app_id) if (flatpak_app_id and flatpak_app_id.strip()) else None

    if cleaned_custom:
        resolved_exe, _ = validate_custom_slicer_path(cleaned_custom, expected_slicer_id=cleaned_id or None)
        target_id = cleaned_id or (infer_slicer_id_from_name(resolved_exe) if resolved_exe else None)
        if target_id and target_id in providers:
            provider = providers[target_id]
            info = provider.detect(custom_path=cleaned_custom, flatpak_app_id=validated_flatpak)
            if require_cli and not info.supports_cli_slice:
                return provider, info
            return provider, info
        raise ValueError("Could not match custom slicer executable to a supported slicer provider.")

    if cleaned_id:
        provider = providers[cleaned_id]
        use_fp = validated_flatpak if (validated_flatpak and DEFAULT_FLATPAK_IDS.get(cleaned_id) == validated_flatpak) else None
        info = provider.detect(flatpak_app_id=use_fp)
        if info.available:
            return provider, info
        return provider, info

    for sid in SLICER_PRIORITY:
        provider = providers[sid]
        if require_cli and not provider.supports_cli_slice:
            continue
        use_fp = validated_flatpak if (validated_flatpak and DEFAULT_FLATPAK_IDS.get(sid) == validated_flatpak) else None
        info = provider.detect(flatpak_app_id=use_fp)
        if info.available:
            return provider, info

    return None, None
