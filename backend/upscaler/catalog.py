import hashlib
import hmac
import os
import re
import shutil
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Tuple

if __package__ and "." in __package__:
    from ..archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from ..background_jobs import BackgroundJob, FileLockPool, JobRegistry
else:
    from archive_utils import get_catalog_file_sha256, normalize_sha256, open_safe_url, validate_download_url
    from background_jobs import BackgroundJob, FileLockPool, JobRegistry

_FILE_LOCKS = FileLockPool()
_MODEL_DOWNLOAD_JOBS = JobRegistry()


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_INSTALL_DIR = PROJECT_ROOT / "modules" / "upscaler" / "upscayl-ncnn"
DEFAULT_BUNDLED_MODELS_DIR = DEFAULT_INSTALL_DIR / "models"
DEFAULT_MODELS_DIR = PROJECT_ROOT / "models" / "upscale"
DEFAULT_UPLOADS_DIR = PROJECT_ROOT / "data" / "uploads"
DEFAULT_GENERATED_IMAGES_DIR = PROJECT_ROOT / "data" / "generated_images"

INSTALL_DIR = DEFAULT_INSTALL_DIR
BUNDLED_MODELS_DIR = DEFAULT_BUNDLED_MODELS_DIR
MODELS_DIR = DEFAULT_MODELS_DIR
UPLOADS_DIR = DEFAULT_UPLOADS_DIR
GENERATED_IMAGES_DIR = DEFAULT_GENERATED_IMAGES_DIR

UPSCAYL_MODELS_BASE_URL = "https://raw.githubusercontent.com/upscayl/upscayl/a00d55fee90e0f9435d5eaa86e76700df8199af8/resources/models"
UPSCAYL_CUSTOM_MODELS_BASE_URL = "https://raw.githubusercontent.com/upscayl/custom-models/4b6d2cfa59c7442af115dfc6e50fd8d7d40b96ef/models"

CATALOG_MODELS: List[Dict] = [
    {
        "id": "realesrgan-x4plus",
        "name": "Real-ESRGAN x4plus",
        "description": "All-around 4x upscaler for photos, screenshots, and general images.",
        "style": "general",
        "scale": 4,
        "bundled": True,
        "sizeLabel": "~33 MB",
        "estimatedSizeBytes": 33_540_549,
        "tags": ["General", "4x"],
        "files": [
            {
                "filename": "realesrgan-x4plus.param",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/upscayl-standard-4x.param",
            },
            {
                "filename": "realesrgan-x4plus.bin",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/upscayl-standard-4x.bin",
            },
        ],
    },
    {
        "id": "realesrgan-x4plus-anime",
        "name": "Real-ESRGAN x4plus Anime",
        "description": "Fast 4x upscaler tuned for anime, cartoons, and clean line art.",
        "style": "anime",
        "scale": 4,
        "bundled": True,
        "sizeLabel": "~9 MB",
        "estimatedSizeBytes": 8_973_790,
        "tags": ["Anime", "Fast", "4x"],
        "files": [
            {
                "filename": "realesrgan-x4plus-anime.param",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/digital-art-4x.param",
            },
            {
                "filename": "realesrgan-x4plus-anime.bin",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/digital-art-4x.bin",
            },
        ],
    },
    {
        "id": "4x-UltraSharp",
        "name": "4x-UltraSharp",
        "description": "High-clarity 4x upscaler ideal for illustrations, logos, UI, and AI-generated artwork.",
        "style": "artwork",
        "scale": 4,
        "bundled": False,
        "sizeLabel": "~33 MB",
        "estimatedSizeBytes": 33_540_549,
        "tags": ["Artwork", "4x"],
        "files": [
            {
                "filename": "4x-UltraSharp.param",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/ultrasharp-4x.param",
            },
            {
                "filename": "4x-UltraSharp.bin",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/ultrasharp-4x.bin",
            },
        ],
    },
    {
        "id": "high-fidelity-4x",
        "name": "High Fidelity 4x",
        "description": "Natural detail preservation without over-sharpening.",
        "style": "general",
        "scale": 4,
        "bundled": False,
        "sizeLabel": "~33 MB",
        "estimatedSizeBytes": 33_532_559,
        "tags": ["General", "4x"],
        "files": [
            {
                "filename": "high-fidelity-4x.param",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/high-fidelity-4x.param",
            },
            {
                "filename": "high-fidelity-4x.bin",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/high-fidelity-4x.bin",
            },
        ],
    },
    {
        "id": "upscayl-lite-4x",
        "name": "Upscayl Lite 4x",
        "description": "Lightweight, fast 4x model for lower-end GPUs.",
        "style": "general",
        "scale": 4,
        "bundled": False,
        "sizeLabel": "~2.4 MB",
        "estimatedSizeBytes": 2_440_291,
        "tags": ["General", "Fast", "4x"],
        "files": [
            {
                "filename": "upscayl-lite-4x.param",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/upscayl-lite-4x.param",
            },
            {
                "filename": "upscayl-lite-4x.bin",
                "url": f"{UPSCAYL_MODELS_BASE_URL}/upscayl-lite-4x.bin",
            },
        ],
    },
]


def _active_install_dir() -> Path:
    return INSTALL_DIR


def _active_bundled_models_dir() -> Path:
    if BUNDLED_MODELS_DIR != DEFAULT_BUNDLED_MODELS_DIR:
        return BUNDLED_MODELS_DIR
    return _active_install_dir() / "models"


def _active_models_dir() -> Path:
    return MODELS_DIR


def _active_uploads_dir() -> Path:
    return UPLOADS_DIR


def _active_generated_images_dir() -> Path:
    return GENERATED_IMAGES_DIR


def ensure_data_gitignore(path: Path) -> None:
    """Ensure local data/ has a defense-in-depth .gitignore so user images are never tracked."""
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


def get_all_generated_images_dirs() -> List[Path]:
    dirs: List[Path] = [_active_generated_images_dir()]
    if GENERATED_IMAGES_DIR == DEFAULT_GENERATED_IMAGES_DIR:
        try:
            if __package__:
                from ..image_gen.storage import get_all_generated_images_dirs as get_image_gen_dirs
            else:
                from image_gen.storage import get_all_generated_images_dirs as get_image_gen_dirs
            for candidate in get_image_gen_dirs():
                if candidate not in dirs:
                    dirs.append(candidate)
        except Exception:
            pass
    return dirs


def format_size(size_bytes: int) -> str:
    value = float(size_bytes)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024 or unit == "TB":
            return f"{value:.1f} {unit}".replace(".0 ", " ")
        value /= 1024
    return f"{size_bytes} B"


def _infer_style(model_id: str) -> str:
    lower = model_id.lower()
    if any(token in lower for token in ("anime", "cartoon", "manga", "lineart", "digital-art")):
        return "anime"
    if any(token in lower for token in ("ultrasharp", "artwork", "illustration", "remacri")):
        return "artwork"
    return "general"


def _infer_scale(model_id: str) -> int:
    match = re.search(r"(?:^|[-_])(?:x([2348])|([2348])x)(?:$|[-_])", model_id, re.IGNORECASE)
    if match:
        return int(match.group(1) or match.group(2))
    return 4


def _collect_bundled_search_dirs() -> List[Path]:
    dirs: List[Path] = []
    primary = _active_bundled_models_dir()
    dirs.append(primary)
    install_dir = _active_install_dir()
    if install_dir.is_dir():
        for path in sorted(install_dir.rglob("models")):
            if path.is_dir() and path not in dirs:
                dirs.append(path)
    return dirs


def scan_installed_pairs() -> Dict[str, Dict]:
    """Scan bundled and custom upscaler model folders for `.param` + `.bin` pairs."""
    pairs: Dict[str, Dict] = {}

    def scan_dir(directory: Path, source: str, recursive: bool) -> None:
        if not directory.is_dir():
            return
        iterator = directory.rglob("*.param") if recursive else directory.glob("*.param")
        for param_path in sorted(iterator):
            if not param_path.is_file() or param_path.stat().st_size <= 0:
                continue
            bin_path = param_path.with_suffix(".bin")
            if not bin_path.is_file() or bin_path.stat().st_size <= 0:
                continue
            model_id = param_path.stem
            # Custom models in models/upscale override same-named bundled entries if duplicated
            if model_id not in pairs or source == "custom":
                pairs[model_id] = {
                    "id": model_id,
                    "source": source,
                    "modelsDir": param_path.parent,
                    "paramPath": param_path,
                    "binPath": bin_path,
                    "sizeBytes": param_path.stat().st_size + bin_path.stat().st_size,
                }

    for bundled_dir in _collect_bundled_search_dirs():
        scan_dir(bundled_dir, source="bundled", recursive=False)
    scan_dir(_active_models_dir(), source="custom", recursive=True)
    return pairs


def find_catalog_model(model_id: str) -> Optional[Dict]:
    return next((model for model in CATALOG_MODELS if model["id"] == model_id), None)


def catalog_with_disk_status(create_dirs: bool = False) -> List[Dict]:
    models_dir = _active_models_dir()
    if create_dirs:
        models_dir.mkdir(parents=True, exist_ok=True)

    installed_pairs = scan_installed_pairs()
    installed_by_lower = {key.lower(): value for key, value in installed_pairs.items()}
    entries: List[Dict] = []

    for catalog_model in CATALOG_MODELS:
        model_id = catalog_model["id"]
        disk_info = installed_by_lower.get(model_id.lower())
        entries.append({
            **catalog_model,
            "installed": disk_info is not None,
            "isCustom": False,
            "source": disk_info["source"] if disk_info else ("bundled" if catalog_model["bundled"] else "catalog"),
            "modelsDir": str(disk_info["modelsDir"]) if disk_info else str(models_dir),
        })

    catalog_ids_lower = {model["id"].lower() for model in CATALOG_MODELS}
    for model_id, disk_info in installed_pairs.items():
        if model_id.lower() in catalog_ids_lower:
            continue
        style = _infer_style(model_id)
        scale = _infer_scale(model_id)
        entries.append({
            "id": model_id,
            "name": model_id,
            "description": "Custom local NCNN upscaler model (.param + .bin).",
            "style": style,
            "scale": scale,
            "bundled": False,
            "sizeLabel": format_size(disk_info["sizeBytes"]),
            "estimatedSizeBytes": disk_info["sizeBytes"],
            "tags": ["Custom", style.capitalize(), f"{scale}x"],
            "files": [],
            "installed": True,
            "isCustom": True,
            "source": disk_info["source"],
            "modelsDir": str(disk_info["modelsDir"]),
        })

    return entries


def download_progress(
    model_id: str,
    stage: str,
    file_index: int,
    total_files: int,
    file_name: str,
    percent: int,
    downloaded_bytes: int,
    total_bytes: int,
    message: str,
    error: Optional[str] = None,
) -> Dict:
    event: Dict = {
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


def download_model(model_id: str, target_dir: Optional[Path] = None) -> Iterable[Dict]:
    model = find_catalog_model(model_id)
    if not model:
        raise ValueError(f"Unknown upscaler model: {model_id}")

    artifacts = model["files"]
    total_files = len(artifacts)
    destination_dir = target_dir if target_dir is not None else _active_models_dir()
    destination_dir.mkdir(parents=True, exist_ok=True)

    for file_index, artifact in enumerate(artifacts, start=1):
        filename = artifact["filename"]
        url = artifact["url"]
        target = destination_dir / filename
        part = target.with_name(target.name + ".part")

        with _FILE_LOCKS.lock_path(target):
            if target.is_file() and target.stat().st_size > 0:
                size = target.stat().st_size
                yield download_progress(
                    model_id,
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

                    if total_bytes > 0:
                        try:
                            free_bytes = shutil.disk_usage(destination_dir).free
                            if free_bytes < total_bytes:
                                raise RuntimeError(
                                    f"Not enough free disk space in {destination_dir} for {filename}."
                                )
                        except OSError:
                            pass

                    yield download_progress(
                        model_id,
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
                        chunk = response.read(1024 * 256)
                        if not chunk:
                            break
                        handle.write(chunk)
                        hasher.update(chunk)
                        downloaded += len(chunk)
                        percent = int((downloaded / total_bytes) * 100) if total_bytes else 0
                        yield download_progress(
                            model_id,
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
                detail = str(error).strip()
                message = detail if filename in detail else f"Failed to download {filename}: {detail}"
                yield download_progress(
                    model_id,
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
        model_id,
        "completed",
        total_files,
        total_files,
        "",
        100,
        0,
        0,
        f"{model['name']} download completed",
    )


def start_or_attach_model_download(model_id: str) -> Tuple[BackgroundJob, bool]:
    model = find_catalog_model(model_id)
    if not model:
        raise ValueError(f"Unknown upscaler model: {model_id}")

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
    )


def get_active_model_download_job(model_id: str) -> Optional[BackgroundJob]:
    return _MODEL_DOWNLOAD_JOBS.get_active_job(model_id)


def get_active_model_downloads() -> Dict[str, Dict]:
    return _MODEL_DOWNLOAD_JOBS.get_active_states()


def is_model_downloading(model_id: str) -> bool:
    return _MODEL_DOWNLOAD_JOBS.is_active(model_id)


def has_active_model_downloads() -> bool:
    return _MODEL_DOWNLOAD_JOBS.has_any_active()


def delete_model(model_id: str) -> bool:
    cleaned = str(model_id or "").strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError("Invalid upscaler model identifier.")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", cleaned) or cleaned in {".", ".."}:
        raise ValueError("Invalid upscaler model identifier.")
    if is_model_downloading(cleaned):
        raise RuntimeError(f"Cannot delete {cleaned} while it is downloading.")

    models_dir = _active_models_dir()
    models_root = models_dir.resolve()
    deleted_any = False

    if models_dir.is_dir():
        for ext in (".param", ".bin"):
            candidate = (models_dir / f"{cleaned}{ext}").resolve()
            if candidate.parent == models_root and candidate.is_file():
                candidate.unlink()
                deleted_any = True

        if not deleted_any:
            for ext in (".param", ".bin"):
                for match in models_dir.rglob(f"{cleaned}{ext}"):
                    resolved = match.resolve()
                    if resolved.is_file() and models_root in resolved.parents:
                        resolved.unlink()
                        deleted_any = True

    if deleted_any:
        return True

    catalog_entry = find_catalog_model(cleaned)
    if catalog_entry and catalog_entry.get("bundled"):
        installed = scan_installed_pairs()
        if cleaned in installed:
            raise ValueError("Bundled models cannot be deleted individually; uninstall the engine to remove them.")

    return False
