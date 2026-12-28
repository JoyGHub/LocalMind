import hashlib
import hmac
import os
import re
import shutil
from pathlib import Path
from typing import Dict, Iterable, Optional, Tuple

if __package__ and "." in __package__:
    from ..archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from ..background_jobs import BackgroundJob, ConflictError, FileLockPool, JobRegistry
    from .catalog import CATALOG_MODELS, MODEL_EXTENSIONS, _active_models_dir
    from .storage import (
        _format_gb_label,
        _remove_empty_dirs,
        get_exclusive_operation,
        operation_guard,
        shared_operation,
    )
elif __package__:
    from archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from background_jobs import BackgroundJob, ConflictError, FileLockPool, JobRegistry
    from .catalog import CATALOG_MODELS, MODEL_EXTENSIONS, _active_models_dir
    from .storage import (
        _format_gb_label,
        _remove_empty_dirs,
        get_exclusive_operation,
        operation_guard,
        shared_operation,
    )
else:
    from archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from background_jobs import BackgroundJob, ConflictError, FileLockPool, JobRegistry
    from catalog import CATALOG_MODELS, MODEL_EXTENSIONS, _active_models_dir
    from storage import (
        _format_gb_label,
        _remove_empty_dirs,
        get_exclusive_operation,
        operation_guard,
        shared_operation,
    )

SAFE_CUSTOM_MODEL_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
_FILE_LOCKS = FileLockPool()
_MODEL_DOWNLOAD_JOBS = JobRegistry()


def find_catalog_model(model_id: str) -> Dict | None:
    return next((model for model in CATALOG_MODELS if model["id"] == model_id), None)


def download_progress(model_id: str, stage: str, file_index: int, total_files: int,
                      file_name: str, percent: int, downloaded_bytes: int,
                      total_bytes: int, message: str, error: str | None = None) -> Dict:
    event = {
        "modelId": model_id,
        "stage": stage,
        "fileIndex": file_index,
        "totalFiles": total_files,
        "fileName": file_name,
        "percent": max(0, min(100, percent)),
        "downloadedBytes": downloaded_bytes,
        "totalBytes": total_bytes,
        "message": message,
    }
    if error:
        event["error"] = error
    return event


def download_model(model_id: str) -> Iterable[Dict]:
    model = find_catalog_model(model_id)
    if not model:
        raise ValueError(f"Unknown image model: {model_id}")

    artifacts = model["files"]
    total_files = len(artifacts)

    with shared_operation(f"downloading {model_id}"):
        models_dir = _active_models_dir()
        models_dir.mkdir(parents=True, exist_ok=True)

        for file_index, artifact in enumerate(artifacts, start=1):
            subdir = artifact["subdir"]
            filename = artifact["filename"]
            url = artifact["url"]
            target_dir = models_dir / subdir
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / filename
            part = target.with_name(target.name + ".part")

            with _FILE_LOCKS.lock_path(target):
                if target.is_file() and target.stat().st_size > 0:
                    yield download_progress(
                        model_id, "downloading", file_index, total_files, filename, 100,
                        target.stat().st_size, target.stat().st_size,
                        f"{filename} already downloaded",
                    )
                    continue

                downloaded = 0
                total_bytes = 0
                try:
                    safe_url = validate_download_url(url)
                    raw_expected = artifact.get("sha256") or get_catalog_file_sha256(safe_url, filename)
                    expected_sha256 = normalize_sha256(raw_expected) if raw_expected else None
                    hasher = hashlib.sha256()
                    part.unlink(missing_ok=True)
                    with open_safe_url(safe_url, timeout=60) as response, part.open("wb") as handle:
                        content_length = response.headers.get("Content-Length")
                        if content_length:
                            try:
                                total_bytes = int(content_length)
                            except ValueError:
                                total_bytes = 0

                        if total_bytes > 0:
                            try:
                                free_bytes = shutil.disk_usage(target_dir).free
                                if free_bytes < total_bytes:
                                    raise RuntimeError(
                                        f"Not enough free disk space in {models_dir} for {filename} "
                                        f"(need {_format_gb_label(total_bytes)}, {_format_gb_label(free_bytes)} available)."
                                    )
                            except OSError:
                                pass

                        yield download_progress(
                            model_id, "downloading", file_index, total_files, filename, 0,
                            0, total_bytes, f"Downloading {filename}",
                        )

                        while True:
                            chunk = response.read(1024 * 1024)
                            if not chunk:
                                break
                            handle.write(chunk)
                            hasher.update(chunk)
                            downloaded += len(chunk)
                            percent = int((downloaded / total_bytes) * 100) if total_bytes else 0
                            yield download_progress(
                                model_id, "downloading", file_index, total_files, filename,
                                percent, downloaded, total_bytes, f"Downloading {filename}",
                            )

                    if downloaded <= 0:
                        raise RuntimeError(f"Downloaded file is empty: {filename}")
                    if expected_sha256 and not hmac.compare_digest(hasher.hexdigest().lower(), expected_sha256):
                        raise RuntimeError(f"SHA-256 verification failed for {filename}.")
                    os.replace(part, target)
                except Exception as error:
                    try:
                        part.unlink(missing_ok=True)
                    except OSError:
                        pass
                    detail = str(error).strip()
                    if not detail:
                        message = f"Failed to download {filename}"
                    elif filename in detail:
                        message = detail
                    else:
                        message = f"Failed to download {filename}: {detail}"
                    yield download_progress(
                        model_id, "error", file_index, total_files, filename, 100,
                        downloaded, total_bytes, message, message,
                    )
                    return

        yield download_progress(
            model_id, "completed", total_files, total_files, "",
            100, 0, 0, f"{model['name']} download completed",
        )


def start_or_attach_model_download(model_id: str) -> Tuple[BackgroundJob, bool]:
    model = find_catalog_model(model_id)
    if not model:
        raise ValueError(f"Unknown image model: {model_id}")

    artifacts = model["files"]
    first_file = artifacts[0]["filename"] if artifacts else ""
    initial = download_progress(
        model_id,
        "downloading",
        1,
        len(artifacts),
        first_file,
        0,
        0,
        0,
        f"Starting download for {model['name']}...",
    )

    def conflict_check() -> Optional[str]:
        exclusive = get_exclusive_operation()
        if exclusive:
            return f"Cannot download {model_id} while {exclusive} is in progress."
        return None

    def worker(emit):
        for event in download_model(model_id):
            emit(event)

    def error_event(exc: Exception) -> Dict:
        msg = str(exc) or f"Failed to download {model['name']}"
        return download_progress(model_id, "error", 1, len(artifacts), first_file, 100, 0, 0, msg, msg)

    return _MODEL_DOWNLOAD_JOBS.start_or_attach(
        model_id,
        worker,
        initial_event=initial,
        error_event_fn=error_event,
        conflict_check=conflict_check,
    )


def get_active_model_download_job(model_id: str) -> Optional[BackgroundJob]:
    return _MODEL_DOWNLOAD_JOBS.get_active_job(model_id)


def get_active_model_downloads() -> Dict[str, Dict]:
    return _MODEL_DOWNLOAD_JOBS.get_active_states()


def _catalog_model_installed(model: Dict, models_dir: Path) -> bool:
    return all(
        (models_dir / artifact["subdir"] / artifact["filename"]).is_file()
        and (models_dir / artifact["subdir"] / artifact["filename"]).stat().st_size > 0
        for artifact in model["files"]
    )


def delete_model(model_id: str) -> bool:
    with operation_guard("deleting model"):
        models_dir = _active_models_dir()
        model = find_catalog_model(model_id)
        if model:
            preserved = set()
            for other in CATALOG_MODELS:
                if other["id"] == model_id or not _catalog_model_installed(other, models_dir):
                    continue
                for artifact in other["files"]:
                    preserved.add((artifact["subdir"], artifact["filename"]))

            for artifact in model["files"]:
                key = (artifact["subdir"], artifact["filename"])
                if key in preserved:
                    continue
                target = models_dir / artifact["subdir"] / artifact["filename"]
                if target.is_file():
                    target.unlink()
            return True

        if model_id.startswith("custom:"):
            filename = model_id[len("custom:"):]
            if (
                not filename
                or filename in {".", ".."}
                or not SAFE_CUSTOM_MODEL_FILENAME_RE.fullmatch(filename)
                or Path(filename).suffix.lower() not in MODEL_EXTENSIONS
            ):
                raise ValueError("Invalid custom model identifier.")

            models_root = models_dir.resolve()
            direct = models_dir / filename
            if direct.is_symlink():
                raise ValueError("Invalid custom model identifier.")
            target = direct.resolve()
            if target.parent == models_root and target.is_file():
                target.unlink()
                return True
            if models_dir.is_dir():
                for root, _, files in os.walk(models_dir, followlinks=False):
                    if filename not in files:
                        continue
                    candidate = Path(root) / filename
                    if candidate.is_symlink():
                        continue
                    resolved = candidate.resolve()
                    if resolved.is_file() and models_root in resolved.parents:
                        resolved.unlink()
                        return True
            return False

        return False


def delete_all_models() -> int:
    with operation_guard("deleting all models"):
        models_dir = _active_models_dir()
        if not models_dir.is_dir():
            return 0
        deleted_files = 0
        for path in list(models_dir.rglob("*")):
            if path.is_file():
                path.unlink()
                deleted_files += 1
        _remove_empty_dirs(models_dir, preserve_root=False)
        return deleted_files
