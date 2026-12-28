import hashlib
import hmac
import os
import threading
from pathlib import Path
from typing import Dict, Iterable, Optional, Tuple

from piper import PiperVoice

if __package__ and "." in __package__:
    from ..archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from ..background_jobs import BackgroundJob, FileLockPool, JobRegistry
    from .catalog import CATALOG_VOICES, MODELS_DIR, ensure_models_dir, get_built_in_voice_id, is_safe_voice_id
elif __package__:
    from archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from background_jobs import BackgroundJob, FileLockPool, JobRegistry
    from .catalog import CATALOG_VOICES, MODELS_DIR, ensure_models_dir, get_built_in_voice_id, is_safe_voice_id
else:
    from archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from background_jobs import BackgroundJob, FileLockPool, JobRegistry
    from catalog import CATALOG_VOICES, MODELS_DIR, ensure_models_dir, get_built_in_voice_id, is_safe_voice_id


_voice_cache: Dict[str, PiperVoice] = {}
_voice_cache_lock = threading.Lock()
_FILE_LOCKS = FileLockPool()
_VOICE_DOWNLOAD_JOBS = JobRegistry()


def find_catalog_voice(voice_id: str) -> Dict | None:
    return next((voice for voice in CATALOG_VOICES if voice["id"] == voice_id), None)


def get_piper_voice(voice_id: str, model_path: Path) -> PiperVoice:
    """Return a cached PiperVoice instance, loading it from disk on first use."""
    with _voice_cache_lock:
        cached = _voice_cache.get(voice_id)
        if cached is not None:
            return cached

    loaded = PiperVoice.load(str(model_path))
    with _voice_cache_lock:
        existing = _voice_cache.get(voice_id)
        if existing is not None:
            return existing
        _voice_cache[voice_id] = loaded
        return loaded


def evict_cached_voice(voice_id: str) -> None:
    with _voice_cache_lock:
        _voice_cache.pop(voice_id, None)


def download_progress(
    voice_id: str,
    stage: str,
    file_index: int,
    total_files: int,
    file_name: str,
    percent: int,
    downloaded_bytes: int,
    total_bytes: int,
    message: str,
    error: str | None = None,
) -> Dict:
    event: Dict = {
        "voiceId": voice_id,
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


def download_voice(voice_id: str) -> Iterable[Dict]:
    voice = find_catalog_voice(voice_id)
    if not voice:
        raise ValueError(f"Unknown TTS voice: {voice_id}")

    artifacts = voice["files"]
    total_files = len(artifacts)
    ensure_models_dir()

    for file_index, artifact in enumerate(artifacts, start=1):
        filename = artifact["filename"]
        url = artifact["url"]
        target = MODELS_DIR / filename
        part = target.with_name(target.name + ".part")

        with _FILE_LOCKS.lock_path(target):
            if target.is_file() and target.stat().st_size > 0:
                size = target.stat().st_size
                yield download_progress(
                    voice_id,
                    "downloading",
                    file_index,
                    total_files,
                    filename,
                    100,
                    size,
                    size,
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

                    yield download_progress(
                        voice_id,
                        "downloading",
                        file_index,
                        total_files,
                        filename,
                        0,
                        0,
                        total_bytes,
                        f"Downloading {filename}",
                    )

                    while True:
                        chunk = response.read(256 * 1024)
                        if not chunk:
                            break
                        handle.write(chunk)
                        hasher.update(chunk)
                        downloaded += len(chunk)
                        percent = int((downloaded / total_bytes) * 100) if total_bytes else 0
                        yield download_progress(
                            voice_id,
                            "downloading",
                            file_index,
                            total_files,
                            filename,
                            percent,
                            downloaded,
                            total_bytes,
                            f"Downloading {filename}",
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
                message = str(error) or f"Failed to download {filename}"
                yield download_progress(
                    voice_id,
                    "error",
                    file_index,
                    total_files,
                    filename,
                    100,
                    downloaded,
                    total_bytes,
                    message,
                    message,
                )
                return

    yield download_progress(
        voice_id,
        "completed",
        total_files,
        total_files,
        "",
        100,
        0,
        0,
        f"{voice['name']} download completed",
    )


def start_or_attach_voice_download(voice_id: str) -> Tuple[BackgroundJob, bool]:
    voice = find_catalog_voice(voice_id)
    if not voice:
        raise ValueError(f"Unknown TTS voice: {voice_id}")

    artifacts = voice["files"]
    first_file = artifacts[0]["filename"] if artifacts else f"{voice_id}.onnx"
    initial = download_progress(
        voice_id,
        "downloading",
        1,
        len(artifacts),
        first_file,
        0,
        0,
        0,
        f"Starting download for {voice['name']}...",
    )

    def worker(emit):
        for event in download_voice(voice_id):
            emit(event)

    def error_event(exc: Exception) -> Dict:
        msg = str(exc) or f"Failed to download {voice['name']}"
        return download_progress(voice_id, "error", 1, len(artifacts), first_file, 100, 0, 0, msg, msg)

    return _VOICE_DOWNLOAD_JOBS.start_or_attach(
        voice_id,
        worker,
        initial_event=initial,
        error_event_fn=error_event,
    )


def get_active_voice_download_job(voice_id: str) -> Optional[BackgroundJob]:
    return _VOICE_DOWNLOAD_JOBS.get_active_job(voice_id)


def get_active_voice_downloads() -> Dict[str, Dict]:
    return _VOICE_DOWNLOAD_JOBS.get_active_states()


def is_voice_downloading(voice_id: str) -> bool:
    return _VOICE_DOWNLOAD_JOBS.is_active(voice_id)


def delete_voice(voice_id: str) -> bool:
    if voice_id == get_built_in_voice_id():
        raise ValueError("Built-in voice cannot be deleted.")

    if not isinstance(voice_id, str) or voice_id != voice_id.strip() or not is_safe_voice_id(voice_id):
        raise ValueError("Invalid voice ID.")
    if is_voice_downloading(voice_id):
        raise RuntimeError(f"Cannot delete {voice_id} while it is downloading.")

    ensure_models_dir()
    raw_onnx = MODELS_DIR / f"{voice_id}.onnx"
    raw_json = MODELS_DIR / f"{voice_id}.onnx.json"
    if raw_onnx.is_symlink() or raw_json.is_symlink():
        raise ValueError("Invalid voice path.")

    onnx_path = raw_onnx.resolve()
    json_path = raw_json.resolve()
    models_root = MODELS_DIR.resolve()

    if onnx_path.parent != models_root or json_path.parent != models_root:
        raise ValueError("Invalid voice path.")

    deleted_any = False
    for path in (onnx_path, json_path):
        if path.is_file():
            path.unlink()
            deleted_any = True

    evict_cached_voice(voice_id)
    return deleted_any
