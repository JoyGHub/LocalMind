import json
import os
import platform
import shutil
import subprocess
import zipfile
from datetime import datetime, timezone
from fnmatch import fnmatch
from pathlib import Path
from typing import Callable, Dict, Optional
from urllib.request import Request, urlopen

if __package__:
    from .storage import (
        DEFAULT_INSTALL_DIR,
        PROJECT_ROOT,
        _format_gb_label,
        _normalize_drive_id,
        _remove_empty_dirs,
        get_drive_disk_usage,
        get_install_dir,
        get_models_dir,
        get_selected_drive,
        get_storage_status,
        get_temp_dir,
        operation_guard,
        set_storage_drive,
    )
else:
    from storage import (
        DEFAULT_INSTALL_DIR,
        PROJECT_ROOT,
        _format_gb_label,
        _normalize_drive_id,
        _remove_empty_dirs,
        get_drive_disk_usage,
        get_install_dir,
        get_models_dir,
        get_selected_drive,
        get_storage_status,
        get_temp_dir,
        operation_guard,
        set_storage_drive,
    )


INSTALL_DIR = DEFAULT_INSTALL_DIR
META_FILE = INSTALL_DIR / "install_meta.json"
RELEASES_URL = "https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest"
REPO_URL = "https://github.com/leejet/stable-diffusion.cpp"


def _active_install_dir() -> Path:
    if INSTALL_DIR != DEFAULT_INSTALL_DIR:
        return INSTALL_DIR
    return get_install_dir()


def _active_meta_file() -> Path:
    if META_FILE != DEFAULT_INSTALL_DIR / "install_meta.json":
        return META_FILE
    return _active_install_dir() / "install_meta.json"


def _active_temp_dir() -> Path:
    if INSTALL_DIR != DEFAULT_INSTALL_DIR:
        return INSTALL_DIR.parent / "tmp"
    return get_temp_dir()


def detect_hardware() -> Dict:
    system = platform.system().lower()
    machine = platform.machine().lower()

    if system == "windows":
        try:
            result = subprocess.run(
                ["nvidia-smi"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
                timeout=3,
            )
            detected = "cuda" if result.returncode == 0 else "vulkan"
        except (FileNotFoundError, subprocess.TimeoutExpired):
            detected = "vulkan"
        return {
            "detectedBackend": detected,
            "availableBackends": ["auto", "cuda", "vulkan", "cpu"],
            "platform": "windows",
        }

    if system == "darwin":
        detected = "metal" if ("arm" in machine or "aarch64" in machine) else "cpu"
        return {
            "detectedBackend": detected,
            "availableBackends": ["auto", "metal", "cpu"],
            "platform": "macos",
        }

    return {
        "detectedBackend": "vulkan",
        "availableBackends": ["auto", "cuda", "vulkan", "cpu"],
        "platform": "linux",
    }


def read_meta() -> Optional[Dict]:
    meta_file = _active_meta_file()
    if not meta_file.is_file():
        return None
    try:
        with meta_file.open("r", encoding="utf-8") as handle:
            return json.load(handle)
    except (json.JSONDecodeError, OSError):
        return None


def find_cli_binary() -> Optional[Path]:
    install_dir = _active_install_dir()
    if not install_dir.is_dir():
        return None
    binary_name = "sd-cli.exe" if platform.system().lower() == "windows" else "sd-cli"
    for path in install_dir.rglob(binary_name):
        if path.is_file():
            return path
    return None


def find_binary() -> Optional[Path]:
    install_dir = _active_install_dir()
    if not install_dir.is_dir():
        return None
    binary_name = "sd-server.exe" if platform.system().lower() == "windows" else "sd-server"
    for path in install_dir.rglob(binary_name):
        if path.is_file():
            return path
    return None


def get_status() -> Dict:
    hardware = detect_hardware()
    install_dir = _active_install_dir()
    binary = find_cli_binary() or find_binary()
    meta = read_meta()
    installed = binary is not None
    active_meta = meta if installed else None
    storage = get_storage_status(engine_installed=installed)

    return {
        "backendOnline": True,
        "installed": installed,
        "version": active_meta.get("version") if active_meta else None,
        "backend": active_meta.get("backend") if active_meta else None,
        "detectedBackend": hardware["detectedBackend"],
        "availableBackends": hardware["availableBackends"],
        "platform": hardware["platform"],
        "installPath": str(install_dir),
        "repoUrl": REPO_URL,
        "storage": storage,
        "installState": {
            "status": "idle",
            "stage": "idle",
            "percent": 0,
            "message": "",
            "error": None,
        },
    }


def _remove_install_and_temp_dirs() -> None:
    install_dir = _active_install_dir()
    temp_dir = _active_temp_dir()
    if install_dir.exists():
        shutil.rmtree(install_dir)
    if temp_dir.exists():
        shutil.rmtree(temp_dir, ignore_errors=True)


def uninstall(include_models: bool = False) -> Dict:
    with operation_guard("uninstalling"):
        _remove_install_and_temp_dirs()
        if include_models:
            models_dir = get_models_dir()
            if models_dir.exists():
                shutil.rmtree(models_dir)
        storage_status = get_storage_status(engine_installed=False)
        if storage_status["storageMode"] == "custom":
            _remove_empty_dirs(Path(storage_status["storageRoot"]), preserve_root=False)
        else:
            _remove_empty_dirs(PROJECT_ROOT / "modules" / "image-gen", preserve_root=False)
    return get_status()


def progress(status: str, stage: str, percent: int, message: str,
             downloaded: int = 0, total: int = 0) -> Dict:
    return {
        "status": status,
        "stage": stage,
        "percent": percent,
        "message": message,
        "downloadedBytes": downloaded,
        "totalBytes": total,
        "error": None if status != "error" else message,
    }


def fetch_release_assets() -> Dict:
    request = Request(RELEASES_URL, headers={
        "Accept": "application/vnd.github+json",
        "User-Agent": "LocalMind",
    })
    with urlopen(request, timeout=60) as response:
        return json.load(response)


def select_assets(release: Dict, requested_backend: str) -> tuple[str, Optional[str]]:
    hardware = detect_hardware()
    backend = requested_backend if requested_backend != "auto" else hardware["detectedBackend"]

    assets = release.get("assets", [])
    names = [asset["name"] for asset in assets if isinstance(asset.get("name"), str)]

    def find(pattern: str) -> Optional[str]:
        for name in names:
            if fnmatch(name.lower(), pattern.lower()):
                return name
        return None

    if hardware["platform"] == "windows":
        if backend == "cuda":
            main_asset = find("*bin-win-cuda12-x64.zip")
            runtime_asset = find("cudart-sd-bin-win-cu12-x64.zip")
            if not main_asset or not runtime_asset:
                raise RuntimeError("Could not find the Windows CUDA stable-diffusion.cpp release assets.")
            return main_asset, runtime_asset
        if backend == "cpu":
            asset = find("*bin-win-cpu-x64.zip")
        else:
            asset = find("*bin-win-vulkan-x64.zip")
    elif hardware["platform"] == "macos":
        if backend == "cpu":
            asset = None
            for name in names:
                lower = name.lower()
                if fnmatch(lower, "*bin-darwin-macos-*-arm64.zip"):
                    asset = name
                    break
        else:
            asset = None
            for name in names:
                lower = name.lower()
                if fnmatch(lower, "*bin-darwin-macos-*-arm64.zip"):
                    asset = name
                    break
    else:
        if backend == "cpu":
            candidates = [
                name for name in names
                if fnmatch(name.lower(), "*bin-linux-*.zip")
                and "-rocm-" not in name.lower()
                and "-vulkan" not in name.lower()
            ]
            asset = candidates[0] if candidates else None
        else:
            asset = find("*bin-linux-*-vulkan.zip")

    if not asset:
        raise RuntimeError(f"Could not find a stable-diffusion.cpp release asset for {backend}.")
    return asset, None


def safe_extract(zip_path: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    is_posix = platform.system().lower() in {"darwin", "linux"}
    with zipfile.ZipFile(zip_path) as archive:
        destination_resolved = destination.resolve()
        members = archive.infolist()
        for member in members:
            target = (destination / member.filename).resolve()
            if destination_resolved != target and destination_resolved not in target.parents:
                raise RuntimeError("Release archive contains an unsafe file path.")
        archive.extractall(destination)
        if is_posix:
            for member in members:
                if member.is_dir():
                    continue
                unix_mode = (member.external_attr >> 16) & 0o777
                if unix_mode:
                    target = destination / member.filename
                    if target.is_file():
                        try:
                            os.chmod(target, unix_mode)
                        except OSError:
                            pass


def download_asset(asset_name: str, release: Dict, callback: Callable[[Dict], None],
                   base_percent: int, span: int) -> Path:
    asset = next(
        (item for item in release.get("assets", []) if item.get("name") == asset_name),
        None,
    )
    if not asset:
        raise RuntimeError(f"Release asset not found: {asset_name}")

    total_bytes = int(asset.get("size") or 0)
    download_url = asset.get("browser_download_url")
    if not download_url:
        raise RuntimeError(f"Release asset has no download URL: {asset_name}")

    install_dir = _active_install_dir()
    temp_dir = _active_temp_dir()
    install_dir.mkdir(parents=True, exist_ok=True)
    temp_dir.mkdir(parents=True, exist_ok=True)

    if total_bytes > 0:
        free_bytes, _ = get_drive_disk_usage(get_selected_drive())
        if free_bytes > 0 and free_bytes < total_bytes:
            raise RuntimeError(
                f"Not enough free disk space on {get_selected_drive()} to download {asset_name} "
                f"(need {_format_gb_label(total_bytes)}, {_format_gb_label(free_bytes)} available)."
            )

    archive_path = temp_dir / asset_name
    downloaded = 0
    request = Request(download_url, headers={"User-Agent": "LocalMind"})

    with urlopen(request, timeout=60) as response, archive_path.open("wb") as handle:
        while True:
            chunk = response.read(1024 * 1024)
            if not chunk:
                break
            handle.write(chunk)
            downloaded += len(chunk)
            percent = base_percent + (
                int((downloaded / total_bytes) * span) if total_bytes else 0
            )
            callback(progress(
                "installing",
                "downloading",
                min(base_percent + span, percent),
                f"Downloading {asset_name}",
                downloaded,
                total_bytes,
            ))
    return archive_path


def install(
    requested_backend: str,
    callback: Callable[[Dict], None],
    target_drive: Optional[str] = None,
) -> Dict:
    with operation_guard("installing"):
        if target_drive and str(target_drive).strip():
            normalized_target = _normalize_drive_id(target_drive)
            if normalized_target != get_selected_drive():
                set_storage_drive(normalized_target)

        hardware = detect_hardware()
        callback(progress("installing", "fetching_release", 5, "Fetching latest stable-diffusion.cpp release"))

        release = fetch_release_assets()
        main_asset, runtime_asset = select_assets(release, requested_backend)
        if requested_backend == "auto":
            resolved_backend = hardware["detectedBackend"]
        else:
            resolved_backend = requested_backend

        install_dir = _active_install_dir()
        temp_dir = _active_temp_dir()
        meta_file = _active_meta_file()

        _remove_install_and_temp_dirs()
        install_dir.mkdir(parents=True, exist_ok=True)

        main_zip: Optional[Path] = None
        runtime_zip: Optional[Path] = None
        try:
            callback(progress("installing", "downloading", 10, f"Downloading {main_asset}", 0, 0))
            main_zip = download_asset(main_asset, release, callback, 10, 55)

            if runtime_asset:
                callback(progress("installing", "downloading", 65, f"Downloading {runtime_asset}", 0, 0))
                runtime_zip = download_asset(runtime_asset, release, callback, 65, 15)

            callback(progress("installing", "extracting", 82, "Extracting stable-diffusion.cpp"))
            safe_extract(main_zip, install_dir)
            if runtime_zip:
                safe_extract(runtime_zip, install_dir)
        finally:
            for archive in (main_zip, runtime_zip):
                if archive:
                    try:
                        archive.unlink(missing_ok=True)
                    except OSError:
                        pass
            if temp_dir.exists():
                shutil.rmtree(temp_dir, ignore_errors=True)

        cli_binary = find_cli_binary()
        server_binary = find_binary()
        if not cli_binary:
            raise RuntimeError("Installation completed but sd-cli binary was not found.")

        if platform.system().lower() in {"darwin", "linux"}:
            for bin_path in (cli_binary, server_binary):
                if bin_path is not None and bin_path.is_file():
                    os.chmod(bin_path, bin_path.stat().st_mode | 0o111)

        try:
            binary_path_str = str(cli_binary.relative_to(PROJECT_ROOT).as_posix())
        except ValueError:
            binary_path_str = str(cli_binary.as_posix())

        version = str(release.get("tag_name") or release.get("name") or "unknown")
        meta = {
            "version": version,
            "backend": resolved_backend,
            "assetName": main_asset,
            "installedAt": datetime.now(timezone.utc).isoformat(),
            "binaryPath": binary_path_str,
        }
        with meta_file.open("w", encoding="utf-8") as handle:
            json.dump(meta, handle, indent=2)

        callback(progress("idle", "completed", 100, "Installation completed"))
        return get_status()
