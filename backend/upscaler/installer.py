import json
import os
import platform
import re
import shutil
import subprocess
import threading
from datetime import datetime, timezone
from fnmatch import fnmatch
from pathlib import Path
from typing import Callable, Dict, List, Optional, Tuple

if __package__ and "." in __package__:
    from ..archive_utils import (
        download_verified_file,
        get_expected_asset_sha256,
        load_checksums_manifest,
        open_safe_url,
        safe_extract_zip,
        validate_asset_filename,
        validate_download_url,
    )
    from ..background_jobs import BackgroundJob, JobRegistry
    from . import catalog
    from .catalog import (
        CATALOG_MODELS,
        DEFAULT_INSTALL_DIR,
        PROJECT_ROOT,
        _active_bundled_models_dir,
        _active_install_dir,
        download_model,
        scan_installed_pairs,
    )
elif __package__:
    from archive_utils import (
        download_verified_file,
        get_expected_asset_sha256,
        load_checksums_manifest,
        open_safe_url,
        safe_extract_zip,
        validate_asset_filename,
        validate_download_url,
    )
    from background_jobs import BackgroundJob, JobRegistry
    from . import catalog
    from .catalog import (
        CATALOG_MODELS,
        DEFAULT_INSTALL_DIR,
        PROJECT_ROOT,
        _active_bundled_models_dir,
        _active_install_dir,
        download_model,
        scan_installed_pairs,
    )
else:
    from archive_utils import (
        download_verified_file,
        get_expected_asset_sha256,
        load_checksums_manifest,
        open_safe_url,
        safe_extract_zip,
        validate_asset_filename,
        validate_download_url,
    )
    from background_jobs import BackgroundJob, JobRegistry
    import catalog
    from catalog import (
        CATALOG_MODELS,
        DEFAULT_INSTALL_DIR,
        PROJECT_ROOT,
        _active_bundled_models_dir,
        _active_install_dir,
        download_model,
        scan_installed_pairs,
    )


PINNED_RELEASE_TAG = str(load_checksums_manifest()["upscayl_ncnn"]["tag"])
RELEASES_URL = f"https://api.github.com/repos/upscayl/upscayl-ncnn/releases/tags/{PINNED_RELEASE_TAG}"
REPO_URL = "https://github.com/upscayl/upscayl-ncnn"

_INSTALL_LOCK = threading.Lock()
_INSTALL_JOBS = JobRegistry()
_INSTALL_STATE: Dict = {
    "status": "idle",
    "stage": "idle",
    "percent": 0,
    "message": "",
    "error": None,
}


def _set_install_state(state: Dict) -> Dict:
    global _INSTALL_STATE
    _INSTALL_STATE = dict(state)
    return dict(_INSTALL_STATE)


def _active_meta_file() -> Path:
    return _active_install_dir() / "install_meta.json"


def _active_temp_dir() -> Path:
    return _active_install_dir().parent / "tmp"


def detect_platform() -> str:
    system = platform.system().lower()
    if system == "windows":
        return "windows"
    if system == "darwin":
        return "macos"
    return "linux"


def find_binary() -> Optional[Path]:
    install_dir = _active_install_dir()
    if not install_dir.is_dir():
        return None
    binary_name = "upscayl-bin.exe" if detect_platform() == "windows" else "upscayl-bin"
    for path in install_dir.rglob(binary_name):
        if path.is_file():
            return path
    return None


def read_meta() -> Optional[Dict]:
    meta_file = _active_meta_file()
    if not meta_file.is_file():
        return None
    try:
        with meta_file.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except (OSError, json.JSONDecodeError):
        return None


def _format_rel_path(path: Path) -> str:
    try:
        return str(path.relative_to(PROJECT_ROOT).as_posix())
    except ValueError:
        return str(path.as_posix())


_VULKAN_DEVICE_TYPES = {
    "PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU": "integrated",
    "PHYSICAL_DEVICE_TYPE_DISCRETE_GPU": "discrete",
    "PHYSICAL_DEVICE_TYPE_VIRTUAL_GPU": "virtual",
    "PHYSICAL_DEVICE_TYPE_CPU": "cpu",
    "PHYSICAL_DEVICE_TYPE_OTHER": "other",
}


def parse_vulkan_gpus(output: str) -> List[Dict]:
    """Parse GPU indices, names, and types from `vulkaninfo --summary` output."""
    gpus: List[Dict] = []
    in_devices = False
    current: Optional[Dict] = None

    def flush() -> None:
        if current is not None and current.get("id") is not None:
            gpus.append({
                "id": str(current["id"]),
                "name": current.get("name") or f"GPU {current['id']}",
                "type": current.get("type") or "other",
            })

    for raw_line in (output or "").splitlines():
        line = raw_line.strip()
        if not in_devices:
            if line == "Devices:":
                in_devices = True
            continue

        header_match = re.fullmatch(r"GPU(\d+):", line)
        if header_match:
            flush()
            current = {"id": header_match.group(1), "name": "", "type": "other"}
            continue

        if current is None:
            continue

        if not raw_line.startswith((" ", "\t")) and line and not set(line) <= {"="}:
            flush()
            current = None
            break

        name_match = re.match(r"deviceName\s*=\s*(.+)", line)
        if name_match:
            current["name"] = name_match.group(1).strip()
            continue

        type_match = re.match(r"deviceType\s*=\s*(\S+)", line)
        if type_match:
            current["type"] = _VULKAN_DEVICE_TYPES.get(type_match.group(1).strip(), "other")

    flush()
    return gpus


def detect_vulkan_gpus() -> List[Dict]:
    """Return Vulkan physical devices reported by `vulkaninfo --summary`."""
    vulkaninfo = shutil.which("vulkaninfo")
    if not vulkaninfo:
        return []
    try:
        creationflags = subprocess.CREATE_NO_WINDOW if detect_platform() == "windows" else 0
        proc = subprocess.run(
            [vulkaninfo, "--summary"],
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5.0,
            check=False,
            creationflags=creationflags,
        )
        return parse_vulkan_gpus(proc.stdout or "")
    except Exception:
        return []


def get_status() -> Dict:
    install_dir = _active_install_dir()
    binary = find_binary()
    meta = read_meta()
    installed = binary is not None
    active_meta = meta if installed else None

    return {
        "backendOnline": True,
        "installed": installed,
        "version": active_meta.get("version") if active_meta else None,
        "binaryPath": str(binary) if binary else (active_meta.get("binaryPath") if active_meta else None),
        "installPath": str(install_dir),
        "repoUrl": REPO_URL,
        "platform": detect_platform(),
        "modelsDir": str(catalog._active_models_dir()),
        "gpus": detect_vulkan_gpus(),
        "installState": dict(_INSTALL_STATE),
        "activeDownloads": catalog.get_active_model_downloads(),
    }


def progress(
    status: str,
    stage: str,
    percent: int,
    message: str,
    downloaded: int = 0,
    total: int = 0,
) -> Dict:
    return _set_install_state({
        "status": status,
        "stage": stage,
        "percent": max(0, min(100, percent)),
        "message": message,
        "downloadedBytes": downloaded,
        "totalBytes": total,
        "error": None if status != "error" else message,
    })


def fetch_latest_release() -> Dict:
    with open_safe_url(
        RELEASES_URL,
        headers={"Accept": "application/vnd.github+json"},
        timeout=60,
    ) as response:
        return json.load(response)


def select_release_asset(release: Dict) -> Dict:
    current_os = detect_platform()
    pattern = {
        "windows": "*win*.zip",
        "macos": "*macos*.zip",
        "linux": "*linux*.zip",
    }[current_os]

    assets = release.get("assets", [])
    for asset in assets:
        name = asset.get("name")
        if isinstance(name, str) and fnmatch(name.lower(), pattern):
            return asset

    raise RuntimeError(f"Could not find an upscayl-ncnn release asset for {current_os}.")


def safe_extract(zip_path: Path, destination: Path) -> None:
    safe_extract_zip(zip_path, destination)


def _download_archive(
    asset: Dict,
    temp_dir: Path,
    callback: Optional[Callable[[Dict], None]],
    base_percent: int,
    span: int,
) -> Path:
    asset_name = validate_asset_filename(asset.get("name"))
    download_url = validate_download_url(asset.get("browser_download_url"))
    expected_sha256 = get_expected_asset_sha256("upscayl_ncnn", asset_name)
    if not expected_sha256:
        raise RuntimeError(f"No pinned SHA-256 checksum found for release asset: {asset_name}")

    total_bytes = int(asset.get("size") or 0)
    temp_dir.mkdir(parents=True, exist_ok=True)
    archive_path = temp_dir / asset_name

    def on_chunk(downloaded: int, header_total: int) -> None:
        effective_total = total_bytes or header_total
        percent = base_percent + (int((downloaded / effective_total) * span) if effective_total else 0)
        state = progress(
            "installing",
            "downloading",
            min(base_percent + span, percent),
            f"Downloading {asset_name}",
            downloaded,
            effective_total,
        )
        if callback:
            callback(state)

    return download_verified_file(
        download_url,
        archive_path,
        expected_sha256=expected_sha256,
        require_sha256=True,
        chunk_size=1024 * 256,
        timeout=60,
        on_chunk=on_chunk,
    )


def ensure_bundled_models(callback: Optional[Callable[[Dict], None]] = None) -> None:
    """Ensure default bundled NCNN models exist under `modules/upscaler/upscayl-ncnn/models/`."""
    bundled_dir = _active_bundled_models_dir()
    bundled_dir.mkdir(parents=True, exist_ok=True)
    bundled_models = [model for model in CATALOG_MODELS if model.get("bundled")]
    installed_pairs = scan_installed_pairs()

    missing = [model for model in bundled_models if model["id"] not in installed_pairs]
    if not missing:
        return

    total_missing = len(missing)
    for idx, model in enumerate(missing):
        base_pct = 65 + int((idx / total_missing) * 30)
        span = max(1, int(30 / total_missing))
        for event in download_model(model["id"], target_dir=bundled_dir):
            if event.get("stage") == "error":
                raise RuntimeError(event.get("error") or event.get("message") or f"Failed to download {model['id']}")
            file_idx = max(1, int(event.get("fileIndex") or 1))
            total_files = max(1, int(event.get("totalFiles") or 1))
            sub_frac = ((file_idx - 1) + (int(event.get("percent") or 0) / 100.0)) / total_files
            pct = min(96, base_pct + int(sub_frac * span))
            state = progress(
                "installing",
                "downloading_models",
                pct,
                event.get("message") or f"Downloading {model['name']}",
                int(event.get("downloadedBytes") or 0),
                int(event.get("totalBytes") or 0),
            )
            if callback:
                callback(state)


def _install_unlocked(callback: Optional[Callable[[Dict], None]] = None) -> Dict:
    install_dir = _active_install_dir()
    temp_dir = _active_temp_dir()

    def emit(state: Dict) -> None:
        if callback:
            callback(state)

    try:
        emit(progress("installing", "fetching_release", 5, f"Fetching upscayl-ncnn {PINNED_RELEASE_TAG}"))
        release = fetch_latest_release()
        asset = select_release_asset(release)
        asset_name = validate_asset_filename(asset.get("name"))

        if temp_dir.exists():
            shutil.rmtree(temp_dir, ignore_errors=True)

        archive_path: Optional[Path] = None
        try:
            emit(progress("installing", "downloading", 10, f"Downloading {asset_name}", 0, int(asset.get("size") or 0)))
            archive_path = _download_archive(asset, temp_dir, callback, 10, 45)
            emit(progress("installing", "extracting", 60, "Extracting upscayl-ncnn"))
            if install_dir.exists():
                shutil.rmtree(install_dir)
            install_dir.mkdir(parents=True, exist_ok=True)
            safe_extract(archive_path, install_dir)
        finally:
            if archive_path:
                try:
                    archive_path.unlink(missing_ok=True)
                except OSError:
                    pass
            if temp_dir.exists():
                shutil.rmtree(temp_dir, ignore_errors=True)

        binary = find_binary()
        if not binary:
            raise RuntimeError("Installation completed but upscayl-bin binary was not found.")

        if detect_platform() in {"macos", "linux"}:
            os.chmod(binary, binary.stat().st_mode | 0o111)

        ensure_bundled_models(callback)

        models_dir = _active_bundled_models_dir()
        version = str(release.get("tag_name") or release.get("name") or "unknown")
        meta = {
            "version": version,
            "assetName": asset_name,
            "installedAt": datetime.now(timezone.utc).isoformat(),
            "binaryPath": _format_rel_path(binary),
            "modelsDir": _format_rel_path(models_dir),
        }
        with _active_meta_file().open("w", encoding="utf-8") as handle:
            json.dump(meta, handle, indent=2)

        emit(progress("idle", "completed", 100, "upscayl-ncnn installation completed"))
        return get_status()
    except Exception as error:
        progress("error", "error", 100, str(error))
        raise


def install(callback: Optional[Callable[[Dict], None]] = None) -> Dict:
    with _INSTALL_LOCK:
        return _install_unlocked(callback)


def start_or_attach_install() -> Tuple[BackgroundJob, bool]:
    def worker(emit):
        install(emit)

    def error_event(exc: Exception) -> Dict:
        msg = str(exc) or "upscayl-ncnn installation failed."
        return {
            "status": "error",
            "stage": "error",
            "percent": 100,
            "message": msg,
            "downloadedBytes": 0,
            "totalBytes": 0,
            "error": msg,
        }

    return _INSTALL_JOBS.start_or_attach(
        "engine",
        worker,
        initial_event={
            "status": "installing",
            "stage": "fetching_release",
            "percent": 0,
            "message": "Preparing upscayl-ncnn installation...",
            "downloadedBytes": 0,
            "totalBytes": 0,
            "error": None,
        },
        error_event_fn=error_event,
    )


def get_active_install_job() -> Optional[BackgroundJob]:
    return _INSTALL_JOBS.get_active_job("engine")


def ensure_installed() -> Dict:
    """Thread-safe auto-bootstrap of upscayl-ncnn binary and default bundled models."""
    with _INSTALL_LOCK:
        binary = find_binary()
        if binary is None:
            return _install_unlocked()
        if not scan_installed_pairs():
            ensure_bundled_models()
        return get_status()


def uninstall() -> Dict:
    if catalog.has_active_model_downloads():
        raise RuntimeError("Cannot uninstall upscayl-ncnn while model downloads are in progress.")
    if not _INSTALL_LOCK.acquire(blocking=False):
        raise RuntimeError("Cannot uninstall while upscayl-ncnn installation is in progress.")
    try:
        install_dir = _active_install_dir()
        temp_dir = _active_temp_dir()
        if install_dir.exists():
            shutil.rmtree(install_dir)
        if temp_dir.exists():
            shutil.rmtree(temp_dir, ignore_errors=True)
        if install_dir.parent.is_dir() and not any(install_dir.parent.iterdir()):
            try:
                install_dir.parent.rmdir()
            except OSError:
                pass
        _set_install_state({
            "status": "idle",
            "stage": "idle",
            "percent": 0,
            "message": "",
            "error": None,
        })
        return get_status()
    finally:
        _INSTALL_LOCK.release()
