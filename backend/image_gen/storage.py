import ctypes
import json
import logging
import os
import platform
import shutil
import string
import tempfile
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Callable, Dict, Iterable, List, Optional, Tuple


PROJECT_ROOT = Path(__file__).resolve().parents[2]
CONFIG_FILE = PROJECT_ROOT / "data" / "image_gen_config.json"

DEFAULT_INSTALL_DIR = PROJECT_ROOT / "modules" / "image-gen" / "sdcpp"
DEFAULT_MODELS_DIR = PROJECT_ROOT / "models" / "image"
DEFAULT_GENERATED_IMAGES_DIR = PROJECT_ROOT / "data" / "generated_images"
DEFAULT_TEMP_DIR = PROJECT_ROOT / "modules" / "image-gen" / "tmp"

CUSTOM_SUBPATH = Path("LocalMind") / "image-gen"
MOVE_SAFETY_BUFFER_BYTES = 100 * 1024 * 1024  # 100 MB
LOW_DISK_SPACE_BYTES = 10 * 1024 ** 3  # 10 GB
_ACTIVE_OP_LOCK = threading.Lock()
_EXCLUSIVE_OPERATION: Optional[str] = None
_SHARED_OPERATIONS: Dict[str, int] = {}
_MOVE_STATE_LOCK = threading.Lock()
_MOVE_STATE: Optional[Dict] = None
logger = logging.getLogger(__name__)


def _set_move_state(state: Optional[Dict]) -> None:
    global _MOVE_STATE
    with _MOVE_STATE_LOCK:
        _MOVE_STATE = dict(state) if state is not None else None


def get_move_state() -> Optional[Dict]:
    with _MOVE_STATE_LOCK:
        return dict(_MOVE_STATE) if _MOVE_STATE is not None else None


def get_exclusive_operation() -> Optional[str]:
    with _ACTIVE_OP_LOCK:
        return _EXCLUSIVE_OPERATION


def _is_windows() -> bool:
    return platform.system().lower() == "windows"


_DISALLOWED_NON_WINDOWS_ROOTS = (Path("/tmp"), Path("/var/tmp"))


def _is_disallowed_non_windows_path(path: Path) -> bool:
    resolved = path.resolve()
    for disallowed in _DISALLOWED_NON_WINDOWS_ROOTS:
        try:
            disallowed_resolved = disallowed.resolve()
        except OSError:
            disallowed_resolved = disallowed
        if resolved == disallowed_resolved or disallowed_resolved in resolved.parents:
            return True
    return False


def _normalize_drive_id(raw_drive: str) -> str:
    cleaned = str(raw_drive or "").strip()
    if not cleaned:
        raise ValueError("Drive selection cannot be empty.")

    if _is_windows():
        if len(cleaned) == 1 and cleaned.isalpha():
            return f"{cleaned.upper()}:\\"
        if len(cleaned) == 2 and cleaned[0].isalpha() and cleaned[1] == ":":
            return f"{cleaned[0].upper()}:\\"
        if len(cleaned) >= 3 and cleaned[0].isalpha() and cleaned[1] == ":" and cleaned[2] in ("\\", "/"):
            return f"{cleaned[0].upper()}:\\"
        raise ValueError(f"Invalid drive identifier: {raw_drive}")

    raw_path = Path(cleaned)
    if "~" in cleaned:
        raise ValueError("Selected storage drive is not an allowed storage volume.")
    if not raw_path.is_absolute():
        raise ValueError(f"Invalid storage location: {raw_drive}")
    if ".." in raw_path.parts or raw_path.is_symlink():
        raise ValueError("Selected storage drive is not an allowed storage volume.")
    if _is_disallowed_non_windows_path(raw_path):
        raise ValueError("Selected storage drive is not an allowed storage volume.")

    resolved_str = str(raw_path.resolve())
    allowed_ids = {str(PROJECT_ROOT.resolve())}
    for entry in list_drives():
        entry_id = entry.get("id")
        if isinstance(entry_id, str) and entry_id.strip():
            allowed_ids.add(str(Path(entry_id).resolve()))

    if resolved_str not in allowed_ids:
        raise ValueError("Selected storage drive is not an allowed storage volume.")
    return resolved_str


def _get_app_drive_id() -> str:
    if _is_windows():
        drive = PROJECT_ROOT.drive
        if drive:
            return _normalize_drive_id(drive)
    return str(PROJECT_ROOT.resolve())


def _windows_volume_label(drive_root: str) -> str:
    try:
        volume_name_buf = ctypes.create_unicode_buffer(261)
        fs_name_buf = ctypes.create_unicode_buffer(261)
        res = ctypes.windll.kernel32.GetVolumeInformationW(
            ctypes.c_wchar_p(drive_root),
            volume_name_buf,
            len(volume_name_buf),
            None,
            None,
            None,
            fs_name_buf,
            len(fs_name_buf),
        )
        if res:
            return volume_name_buf.value.strip()
    except Exception:
        pass
    return ""


def _windows_drive_type_name(drive_type_code: int) -> Optional[str]:
    mapping = {
        2: "removable",
        3: "fixed",
        4: "network",
        6: "ramdisk",
    }
    return mapping.get(drive_type_code)


def _format_gb_label(size_bytes: int) -> str:
    gb = size_bytes / (1024 ** 3)
    if gb >= 1024:
        return f"{gb / 1024:.2f} TB"
    if gb >= 100:
        return f"{gb:.0f} GB"
    return f"{gb:.1f} GB"


def _get_windows_system_drive_id() -> Optional[str]:
    if not _is_windows():
        return None
    sys_drive = os.environ.get("SystemDrive") or os.environ.get("SYSTEMDRIVE") or "C:"
    try:
        return _normalize_drive_id(sys_drive)
    except ValueError:
        return "C:\\"


def _compute_drive_paths(drive_id: str) -> Dict[str, Path]:
    app_drive_id = _get_app_drive_id()
    if drive_id == app_drive_id:
        return {
            "storageMode": "default",
            "storageRoot": PROJECT_ROOT,
            "installDir": DEFAULT_INSTALL_DIR,
            "modelsDir": DEFAULT_MODELS_DIR,
            "generatedImagesDir": DEFAULT_GENERATED_IMAGES_DIR,
            "tempDir": DEFAULT_TEMP_DIR,
        }

    storage_root = Path(drive_id) / CUSTOM_SUBPATH
    sys_drive_id = _get_windows_system_drive_id()
    if _is_windows() and sys_drive_id and drive_id == sys_drive_id:
        local_app_data = os.environ.get("LOCALAPPDATA")
        base_dir = Path(local_app_data) if local_app_data else (Path.home() / "AppData" / "Local")
        try:
            if base_dir.drive and _normalize_drive_id(base_dir.drive) == drive_id:
                storage_root = base_dir / CUSTOM_SUBPATH
        except ValueError:
            pass

    return {
        "storageMode": "custom",
        "storageRoot": storage_root,
        "installDir": storage_root / "sdcpp",
        "modelsDir": storage_root / "models",
        "generatedImagesDir": storage_root / "generated_images",
        "tempDir": storage_root / "tmp",
    }


def _read_config() -> Dict:
    if not CONFIG_FILE.is_file():
        return {}
    try:
        with CONFIG_FILE.open("r", encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else {}
    except (OSError, json.JSONDecodeError):
        return {}


def ensure_data_gitignore(path: Path) -> None:
    """Ensure local data/ has a defense-in-depth .gitignore so generated images are never tracked."""
    try:
        resolved_target = path.resolve()
        data_dir = (PROJECT_ROOT / "data").resolve()
        if resolved_target == data_dir or data_dir in resolved_target.parents:
            data_dir.mkdir(parents=True, exist_ok=True)
            gitignore_path = data_dir / ".gitignore"
            if not gitignore_path.exists():
                gitignore_path.write_text(
                    "# Local user data, generated/edited/upscaled images, and uploads must never be committed or pushed to GitHub.\n*\n",
                    encoding="utf-8",
                )
    except OSError:
        pass


def _write_config(config: Dict) -> None:
    CONFIG_FILE.parent.mkdir(parents=True, exist_ok=True)
    ensure_data_gitignore(CONFIG_FILE)
    tmp_path = CONFIG_FILE.with_name(CONFIG_FILE.name + ".tmp")
    with tmp_path.open("w", encoding="utf-8") as handle:
        json.dump(config, handle, indent=2)
    os.replace(tmp_path, CONFIG_FILE)


def get_selected_drive() -> str:
    config = _read_config()
    raw_drive = config.get("drive")
    if isinstance(raw_drive, str) and raw_drive.strip():
        try:
            return _normalize_drive_id(raw_drive)
        except ValueError:
            pass
    return _get_app_drive_id()


def get_active_paths() -> Dict[str, Path]:
    drive_id = get_selected_drive()
    return _compute_drive_paths(drive_id)


def get_install_dir() -> Path:
    return get_active_paths()["installDir"]


def get_models_dir() -> Path:
    return get_active_paths()["modelsDir"]


def get_generated_images_dir() -> Path:
    return get_active_paths()["generatedImagesDir"]


def get_temp_dir() -> Path:
    return get_active_paths()["tempDir"]


def get_meta_file() -> Path:
    return get_install_dir() / "install_meta.json"


def _is_allowed_generated_images_dir(candidate: Path) -> bool:
    try:
        if candidate.is_symlink():
            return False
        resolved_candidate = candidate.resolve()
    except OSError:
        return False

    allowed_dirs: set[Path] = {DEFAULT_GENERATED_IMAGES_DIR.resolve(), get_generated_images_dir().resolve()}
    for entry in list_drives():
        drive_id = entry.get("id")
        if not isinstance(drive_id, str) or not drive_id.strip():
            continue
        try:
            computed = _compute_drive_paths(drive_id)["generatedImagesDir"]
            allowed_dirs.add(computed.resolve())
        except Exception:
            continue

    if _is_windows():
        candidate_key = str(resolved_candidate).lower()
        return any(str(allowed).lower() == candidate_key for allowed in allowed_dirs)
    return resolved_candidate in allowed_dirs


def get_all_generated_images_dirs() -> List[Path]:
    dirs: List[Path] = []
    seen: set[str] = set()

    def add_dir(path: Path) -> None:
        key = str(path.resolve()) if path.exists() else str(path)
        lower_key = key.lower() if _is_windows() else key
        if lower_key not in seen:
            seen.add(lower_key)
            dirs.append(path)

    add_dir(get_generated_images_dir())
    config = _read_config()
    for raw in config.get("knownGeneratedImageDirs") or []:
        if isinstance(raw, str) and raw.strip():
            candidate = Path(raw)
            if _is_allowed_generated_images_dir(candidate):
                add_dir(candidate)
    add_dir(DEFAULT_GENERATED_IMAGES_DIR)
    return dirs


def list_drives() -> List[Dict]:
    app_drive_id = _get_app_drive_id()
    drives: List[Dict] = []

    if _is_windows():
        try:
            bitmask = ctypes.windll.kernel32.GetLogicalDrives()
        except Exception:
            bitmask = 0

        for idx, letter in enumerate(string.ascii_uppercase):
            if not (bitmask & (1 << idx)):
                continue
            drive_root = f"{letter}:\\"
            try:
                drive_type_code = ctypes.windll.kernel32.GetDriveTypeW(ctypes.c_wchar_p(drive_root))
            except Exception:
                drive_type_code = 3
            drive_type = _windows_drive_type_name(drive_type_code)
            if not drive_type:
                continue
            try:
                usage = shutil.disk_usage(drive_root)
            except OSError:
                continue

            volume_name = _windows_volume_label(drive_root)
            is_app_drive = drive_root == app_drive_id
            paths = _compute_drive_paths(drive_root)
            writable = is_path_writable(paths["storageRoot"])

            name_part = "App Folder" if is_app_drive else (volume_name or ("Removable" if drive_type == "removable" else "Local Disk"))
            if not writable:
                suffix = "No write access"
            elif usage.free < LOW_DISK_SPACE_BYTES:
                suffix = f"{_format_gb_label(usage.free)} free · Low space"
            else:
                suffix = f"{_format_gb_label(usage.free)} free"
            label = f"{drive_root} — {name_part} ({suffix})"
            drives.append({
                "id": drive_root,
                "label": label,
                "volumeName": volume_name,
                "driveType": drive_type,
                "isAppDrive": is_app_drive,
                "writable": writable,
                "storageRoot": str(paths["storageRoot"]),
                "freeBytes": int(usage.free),
                "totalBytes": int(usage.total),
            })
        return drives

    # Non-Windows fallback (macOS / Linux)
    candidates: List[Tuple[str, str, bool]] = [(str(PROJECT_ROOT.resolve()), "App Folder", True)]
    for root_name in ("/Volumes", "/mnt", "/media"):
        root_path = Path(root_name)
        if root_path.is_dir():
            for child in sorted(root_path.iterdir()):
                if child.is_dir() and not child.is_symlink():
                    candidates.append((str(child.resolve()), child.name, False))

    seen_ids: set[str] = set()
    for path_str, name, is_app in candidates:
        if path_str in seen_ids:
            continue
        seen_ids.add(path_str)
        try:
            usage = shutil.disk_usage(path_str)
        except OSError:
            continue
        paths = _compute_drive_paths(path_str)
        writable = is_path_writable(paths["storageRoot"])
        drives.append({
            "id": path_str,
            "label": f"{name} ({_format_gb_label(usage.free)} free)" if writable else f"{name} (No write access)",
            "volumeName": name,
            "driveType": "fixed",
            "isAppDrive": is_app,
            "writable": writable,
            "storageRoot": str(paths["storageRoot"]),
            "freeBytes": int(usage.free),
            "totalBytes": int(usage.total),
        })
    return drives


def calculate_dir_size(directory: Path, ignore_suffixes: Tuple[str, ...] = ()) -> int:
    if not directory.is_dir():
        return 0
    total = 0
    stack = [directory]
    while stack:
        current = stack.pop()
        try:
            with os.scandir(current) as entries:
                for entry in entries:
                    try:
                        if entry.is_dir(follow_symlinks=False):
                            stack.append(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            if ignore_suffixes and entry.name.endswith(ignore_suffixes):
                                continue
                            total += entry.stat(follow_symlinks=False).st_size
                    except OSError:
                        continue
        except OSError:
            continue
    return total


def get_drive_disk_usage(drive_id: str) -> Tuple[int, int]:
    try:
        usage = shutil.disk_usage(drive_id)
        return int(usage.free), int(usage.total)
    except OSError:
        return 0, 0


def _deepest_existing_dir(path: Path) -> Path:
    current = path
    while not current.exists() and current != current.parent:
        current = current.parent
    return current


def is_path_writable(path: Path) -> bool:
    try:
        probe_parent = _deepest_existing_dir(path)
        if not probe_parent.is_dir():
            return False
        with tempfile.TemporaryFile(dir=probe_parent) as handle:
            handle.write(b"ok")
        return True
    except OSError:
        return False


def _check_drive_writable(path: Path) -> None:
    drive_root = Path(_normalize_drive_id(path.drive or str(path))) if _is_windows() else path
    if _is_windows() and not drive_root.exists():
        raise ValueError(f"Drive {drive_root} is not available.")
    probe_parent = _deepest_existing_dir(path)
    try:
        with tempfile.TemporaryFile(dir=probe_parent) as handle:
            handle.write(b"ok")
    except OSError as error:
        raise ValueError(f"Target drive is not writable ({path}): {error}") from error


def get_storage_status(
    engine_installed: Optional[bool] = None,
    installed_model_count: Optional[int] = None,
) -> Dict:
    selected_drive = get_selected_drive()
    paths = get_active_paths()
    install_dir = paths["installDir"]
    models_dir = paths["modelsDir"]
    generated_dir = paths["generatedImagesDir"]
    storage_root = paths["storageRoot"]

    free_bytes, total_bytes = get_drive_disk_usage(selected_drive)
    drive_available = total_bytes > 0

    engine_size = calculate_dir_size(install_dir)
    models_size = calculate_dir_size(models_dir, ignore_suffixes=(".part",))
    generated_size = calculate_dir_size(generated_dir)

    if engine_installed is None:
        binary_name = "sd-server.exe" if _is_windows() else "sd-server"
        engine_installed = install_dir.is_dir() and any(
            p.is_file() for p in install_dir.rglob(binary_name)
        )

    if installed_model_count is None:
        if __package__:
            from .catalog import catalog_with_disk_status
        else:
            from catalog import catalog_with_disk_status
        installed_model_count = sum(
            1 for entry in catalog_with_disk_status(create_dirs=False)
            if entry.get("installed")
        )

    has_installed_data = bool(engine_installed) or models_size > 0

    return {
        "selectedDrive": selected_drive,
        "storageMode": str(paths["storageMode"]),
        "storageRoot": str(storage_root),
        "installDir": str(install_dir),
        "modelsDir": str(models_dir),
        "generatedImagesDir": str(generated_dir),
        "driveAvailable": drive_available,
        "driveFreeBytes": free_bytes,
        "driveTotalBytes": total_bytes,
        "engineSizeBytes": engine_size,
        "modelsSizeBytes": models_size,
        "generatedImagesSizeBytes": generated_size,
        "totalUsedBytes": engine_size + models_size + generated_size,
        "installedModelCount": installed_model_count,
        "hasInstalledData": has_installed_data,
        "drives": list_drives(),
    }


@contextmanager
def operation_guard(name: str):
    global _EXCLUSIVE_OPERATION
    with _ACTIVE_OP_LOCK:
        if _EXCLUSIVE_OPERATION is not None:
            raise RuntimeError(
                f"Another image generation storage task ({_EXCLUSIVE_OPERATION}) is currently in progress."
            )
        active_shared = [op for op, count in _SHARED_OPERATIONS.items() if count > 0]
        if active_shared:
            raise RuntimeError(
                f"Cannot start {name} while {', '.join(active_shared)} is in progress."
            )
        _EXCLUSIVE_OPERATION = name
    try:
        yield
    finally:
        with _ACTIVE_OP_LOCK:
            _EXCLUSIVE_OPERATION = None


@contextmanager
def shared_operation(name: str):
    with _ACTIVE_OP_LOCK:
        if _EXCLUSIVE_OPERATION is not None:
            raise RuntimeError(
                f"Cannot {name} while {_EXCLUSIVE_OPERATION} is in progress."
            )
        _SHARED_OPERATIONS[name] = _SHARED_OPERATIONS.get(name, 0) + 1
    try:
        yield
    finally:
        with _ACTIVE_OP_LOCK:
            remaining = _SHARED_OPERATIONS.get(name, 1) - 1
            if remaining <= 0:
                _SHARED_OPERATIONS.pop(name, None)
            else:
                _SHARED_OPERATIONS[name] = remaining


def get_active_operation() -> Optional[str]:
    with _ACTIVE_OP_LOCK:
        if _EXCLUSIVE_OPERATION is not None:
            return _EXCLUSIVE_OPERATION
        active_shared = [op for op, count in _SHARED_OPERATIONS.items() if count > 0]
        return active_shared[0] if active_shared else None


def set_storage_drive(raw_drive: str) -> Dict:
    drive_id = _normalize_drive_id(raw_drive)
    current_drive = get_selected_drive()
    if drive_id == current_drive:
        return get_storage_status()

    current_status = get_storage_status()
    if current_status["hasInstalledData"]:
        raise RuntimeError(
            f"Image generation engine or models are currently installed on {current_drive}. "
            "Move them to the new drive or uninstall them first."
        )

    target_paths = _compute_drive_paths(drive_id)
    _check_drive_writable(target_paths["storageRoot"])

    existing_config = _read_config()
    known_dirs = list(existing_config.get("knownGeneratedImageDirs") or [])
    current_gen_dir = str(current_status["generatedImagesDir"])
    if current_gen_dir not in known_dirs and Path(current_gen_dir).is_dir():
        known_dirs.append(current_gen_dir)

    new_config = {
        "storageMode": str(target_paths["storageMode"]),
        "drive": drive_id,
        "storageRoot": str(target_paths["storageRoot"]),
        "knownGeneratedImageDirs": known_dirs,
    }
    _write_config(new_config)
    return get_storage_status()


def _iter_files_for_move(src_root: Path, dst_root: Path) -> Iterable[Tuple[Path, Path, int]]:
    if not src_root.is_dir():
        return
    for root, _, files in os.walk(src_root):
        root_path = Path(root)
        rel = root_path.relative_to(src_root)
        for name in files:
            if name.endswith(".part"):
                continue
            src_file = root_path / name
            dst_file = dst_root / rel / name
            try:
                size = src_file.stat().st_size
            except OSError:
                continue
            yield src_file, dst_file, size


def _remove_empty_dirs(root: Path, preserve_root: bool = False) -> None:
    if not root.is_dir():
        return
    for current, dirs, files in os.walk(root, topdown=False):
        curr_path = Path(current)
        if preserve_root and curr_path == root:
            continue
        try:
            if not any(curr_path.iterdir()):
                curr_path.rmdir()
        except OSError:
            pass


def _update_moved_meta(dst_install_dir: Path) -> None:
    meta_path = dst_install_dir / "install_meta.json"
    if not meta_path.is_file():
        return
    binary_name = "sd-server.exe" if _is_windows() else "sd-server"
    binary = next((p for p in dst_install_dir.rglob(binary_name) if p.is_file()), None)
    if not binary:
        return
    try:
        with meta_path.open("r", encoding="utf-8") as handle:
            meta = json.load(handle)
        if isinstance(meta, dict):
            try:
                meta["binaryPath"] = str(binary.relative_to(PROJECT_ROOT).as_posix())
            except ValueError:
                meta["binaryPath"] = str(binary.as_posix())
            with meta_path.open("w", encoding="utf-8") as handle:
                json.dump(meta, handle, indent=2)
    except (OSError, json.JSONDecodeError):
        pass


def move_storage(raw_drive: str, callback: Callable[[Dict], None]) -> Dict:
    target_drive = _normalize_drive_id(raw_drive)
    current_drive = get_selected_drive()
    if target_drive == current_drive:
        raise ValueError(f"Image generation files are already on {target_drive}.")

    def emit(state: Dict) -> None:
        if state.get("status") == "moving":
            _set_move_state(state)
        else:
            _set_move_state(None)
        callback(state)

    try:
        with operation_guard("moving storage"):
            src_paths = get_active_paths()
            dst_paths = _compute_drive_paths(target_drive)

            _check_drive_writable(dst_paths["storageRoot"])

            file_pairs: List[Tuple[Path, Path, int]] = []
            for key in ("installDir", "modelsDir", "generatedImagesDir"):
                file_pairs.extend(_iter_files_for_move(src_paths[key], dst_paths[key]))

            total_bytes = sum(size for _, _, size in file_pairs)
            free_bytes, total_drive_bytes = get_drive_disk_usage(target_drive)
            if total_drive_bytes <= 0:
                raise ValueError(f"Target drive {target_drive} is not accessible.")
            required_bytes = total_bytes + MOVE_SAFETY_BUFFER_BYTES
            if total_bytes > 0 and free_bytes < required_bytes:
                raise ValueError(
                    f"Not enough free disk space on {target_drive}. "
                    f"Need {_format_gb_label(required_bytes)}, only {_format_gb_label(free_bytes)} available."
                )

            emit({
                "status": "moving",
                "stage": "preparing",
                "percent": 2,
                "currentItem": "",
                "copiedBytes": 0,
                "totalBytes": total_bytes,
                "message": f"Preparing to move {len(file_pairs)} file(s) to {target_drive}",
                "error": None,
            })

            copied_bytes = 0
            created_dest_files: List[Path] = []
            created_part_files: List[Path] = []
            committed = False

            try:
                for src_file, dst_file, file_size in file_pairs:
                    dst_file.parent.mkdir(parents=True, exist_ok=True)
                    part_file = dst_file.with_name(dst_file.name + ".part")
                    created_part_files.append(part_file)

                    with src_file.open("rb") as src_handle, part_file.open("wb") as dst_handle:
                        while True:
                            chunk = src_handle.read(4 * 1024 * 1024)
                            if not chunk:
                                break
                            dst_handle.write(chunk)
                            copied_bytes += len(chunk)
                            percent = 5 + (int((copied_bytes / total_bytes) * 85) if total_bytes else 85)
                            emit({
                                "status": "moving",
                                "stage": "copying",
                                "percent": min(90, percent),
                                "currentItem": src_file.name,
                                "copiedBytes": copied_bytes,
                                "totalBytes": total_bytes,
                                "message": f"Moving {src_file.name}",
                                "error": None,
                            })

                    if part_file.stat().st_size != file_size:
                        raise RuntimeError(f"Size verification failed after copying {src_file.name}.")
                    shutil.copymode(src_file, part_file)
                    existed_before = dst_file.exists()
                    os.replace(part_file, dst_file)
                    created_part_files.remove(part_file)
                    if not existed_before:
                        created_dest_files.append(dst_file)

                emit({
                    "status": "moving",
                    "stage": "verifying",
                    "percent": 92,
                    "currentItem": "",
                    "copiedBytes": copied_bytes,
                    "totalBytes": total_bytes,
                    "message": "Updating storage configuration",
                    "error": None,
                })

                _update_moved_meta(dst_paths["installDir"])

                existing_config = _read_config()
                known_dirs = list(existing_config.get("knownGeneratedImageDirs") or [])
                new_gen_dir_str = str(dst_paths["generatedImagesDir"])
                old_gen_dir_str = str(src_paths["generatedImagesDir"])
                if old_gen_dir_str not in known_dirs and src_paths["generatedImagesDir"].is_dir():
                    known_dirs.append(old_gen_dir_str)
                known_dirs = [d for d in known_dirs if d != new_gen_dir_str]

                _write_config({
                    "storageMode": str(dst_paths["storageMode"]),
                    "drive": target_drive,
                    "storageRoot": str(dst_paths["storageRoot"]),
                    "knownGeneratedImageDirs": known_dirs,
                })
                committed = True

            except Exception:
                if not committed:
                    for part_file in created_part_files:
                        try:
                            part_file.unlink(missing_ok=True)
                        except OSError:
                            pass
                    for dst_file in created_dest_files:
                        try:
                            dst_file.unlink(missing_ok=True)
                        except OSError:
                            pass
                    _remove_empty_dirs(dst_paths["storageRoot"], preserve_root=False)
                raise

            # Post-commit cleanup is non-destructive: destination files and config
            # are already committed, so cleanup failures must never roll them back.
            emit({
                "status": "moving",
                "stage": "cleaning_up",
                "percent": 96,
                "currentItem": "",
                "copiedBytes": total_bytes,
                "totalBytes": total_bytes,
                "message": f"Cleaning up files on {current_drive}",
                "error": None,
            })

            for src_file, _, _ in file_pairs:
                try:
                    src_file.unlink(missing_ok=True)
                except OSError as exc:
                    logger.warning("Failed to remove moved source file %s: %s", src_file, exc)

            try:
                for key in ("installDir", "modelsDir", "generatedImagesDir", "tempDir"):
                    preserve_root = key == "generatedImagesDir" and src_paths[key] == DEFAULT_GENERATED_IMAGES_DIR
                    _remove_empty_dirs(src_paths[key], preserve_root=preserve_root)

                if src_paths["storageMode"] == "custom":
                    _remove_empty_dirs(src_paths["storageRoot"], preserve_root=False)
                else:
                    _remove_empty_dirs(PROJECT_ROOT / "modules" / "image-gen", preserve_root=False)
            except OSError as exc:
                logger.warning("Failed to remove empty source directories during storage move: %s", exc)

            try:
                if not src_paths["generatedImagesDir"].is_dir() or not any(src_paths["generatedImagesDir"].iterdir()):
                    pruned_known = [d for d in known_dirs if d != old_gen_dir_str and Path(d).is_dir()]
                    if pruned_known != known_dirs:
                        _write_config({
                            "storageMode": str(dst_paths["storageMode"]),
                            "drive": target_drive,
                            "storageRoot": str(dst_paths["storageRoot"]),
                            "knownGeneratedImageDirs": pruned_known,
                        })
            except OSError as exc:
                logger.warning("Failed to prune knownGeneratedImageDirs after storage move: %s", exc)

        emit({
            "status": "completed",
            "stage": "completed",
            "percent": 100,
            "currentItem": "",
            "copiedBytes": total_bytes,
            "totalBytes": total_bytes,
            "message": f"Moved image generation files to {target_drive}",
            "error": None,
        })
        return get_storage_status()
    finally:
        _set_move_state(None)
