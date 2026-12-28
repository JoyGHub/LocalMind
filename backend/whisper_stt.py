import gc
import importlib.util
import logging
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

if __package__:
    from .background_jobs import BackgroundJob, JobRegistry
else:
    from background_jobs import BackgroundJob, JobRegistry

logger = logging.getLogger(__name__)

_DLL_DIR_HANDLES: List[Any] = []
_CUDA_ENV_INITIALIZED = False


def register_cuda_dll_directories() -> List[str]:
    """Register nvidia.cublas / nvidia.cudnn bin/lib directories before importing faster_whisper."""
    global _CUDA_ENV_INITIALIZED
    if _CUDA_ENV_INITIALIZED:
        return []
    _CUDA_ENV_INITIALIZED = True

    registered: List[str] = []
    sub_dir_name = "bin" if os.name == "nt" else "lib"

    for pkg_name in ("nvidia.cublas", "nvidia.cudnn"):
        try:
            spec = importlib.util.find_spec(pkg_name)
        except Exception:
            spec = None
        if not spec or not spec.submodule_search_locations:
            continue

        for location in spec.submodule_search_locations:
            candidate = Path(location) / sub_dir_name
            if not candidate.is_dir():
                continue
            candidate_str = str(candidate)
            if os.name == "nt" and hasattr(os, "add_dll_directory"):
                try:
                    handle = os.add_dll_directory(candidate_str)
                    _DLL_DIR_HANDLES.append(handle)
                except OSError as exc:
                    logger.warning("Failed to add DLL directory %s: %s", candidate_str, exc)

            current_path = os.environ.get("PATH", "")
            path_parts = current_path.split(os.pathsep) if current_path else []
            if candidate_str not in path_parts:
                os.environ["PATH"] = candidate_str + (os.pathsep + current_path if current_path else "")

            if os.name != "nt":
                ld_path = os.environ.get("LD_LIBRARY_PATH", "")
                ld_parts = ld_path.split(os.pathsep) if ld_path else []
                if candidate_str not in ld_parts:
                    os.environ["LD_LIBRARY_PATH"] = candidate_str + (os.pathsep + ld_path if ld_path else "")

            registered.append(candidate_str)

    if registered:
        logger.info("Registered CUDA runtime library directories: %s", registered)
    return registered


# Must run before importing ctranslate2 / faster_whisper
register_cuda_dll_directories()

import ctranslate2  # noqa: E402
from faster_whisper import WhisperModel, download_model  # noqa: E402
from huggingface_hub.constants import HF_HUB_CACHE  # noqa: E402


DEFAULT_WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "small")

WHISPER_MODELS: List[Dict[str, Any]] = [
    {
        "id": "tiny",
        "repoId": "Systran/faster-whisper-tiny",
        "name": "Tiny",
        "description": "Fastest response time for quick commands and short notes.",
        "sizeLabel": "~75 MB",
        "vramLabel": "~0.4 GB VRAM",
        "speedTier": "Instant",
        "languages": "Multilingual",
        "recommended": False,
    },
    {
        "id": "base",
        "repoId": "Systran/faster-whisper-base",
        "name": "Base",
        "description": "Ultra-fast transcription with solid everyday accuracy.",
        "sizeLabel": "~145 MB",
        "vramLabel": "~0.5 GB VRAM",
        "speedTier": "Ultra-Fast",
        "languages": "Multilingual",
        "recommended": False,
    },
    {
        "id": "small",
        "repoId": "Systran/faster-whisper-small",
        "name": "Small",
        "description": "Best balance of sub-second GPU speed, accuracy, and low VRAM.",
        "sizeLabel": "~480 MB",
        "vramLabel": "~0.8 GB VRAM",
        "speedTier": "Fast",
        "languages": "Multilingual",
        "recommended": True,
    },
    {
        "id": "distil-large-v3",
        "repoId": "Systran/faster-distil-whisper-large-v3",
        "name": "Distil Large v3",
        "description": "Near large-v3 English accuracy at a fraction of the latency.",
        "sizeLabel": "~1.5 GB",
        "vramLabel": "~1.8 GB VRAM",
        "speedTier": "Very Fast",
        "languages": "English Only",
        "recommended": False,
    },
    {
        "id": "medium",
        "repoId": "Systran/faster-whisper-medium",
        "name": "Medium",
        "description": "High multilingual accuracy for technical terms and accents.",
        "sizeLabel": "~1.5 GB",
        "vramLabel": "~1.8 GB VRAM",
        "speedTier": "High Accuracy",
        "languages": "Multilingual",
        "recommended": False,
    },
    {
        "id": "large-v3-turbo",
        "repoId": "dropbox-dash/faster-whisper-large-v3-turbo",
        "name": "Large v3 Turbo",
        "description": "Maximum multilingual accuracy with pruned decoder layers.",
        "sizeLabel": "~1.6 GB",
        "vramLabel": "~2.0 GB VRAM",
        "speedTier": "Max Accuracy",
        "languages": "Multilingual",
        "recommended": False,
    },
]

_MODELS_BY_ID: Dict[str, Dict[str, Any]] = {m["id"]: m for m in WHISPER_MODELS}
ALLOWED_WHISPER_DEVICES = frozenset({"auto", "cpu", "cuda"})
ALLOWED_WHISPER_COMPUTE_TYPES = frozenset({"auto", "int8", "int8_float16", "float16", "int8_float32", "float32"})

if DEFAULT_WHISPER_MODEL not in _MODELS_BY_ID:
    logger.warning(
        "Ignoring unsupported WHISPER_MODEL override %r; defaulting to 'small'.",
        DEFAULT_WHISPER_MODEL,
    )
    DEFAULT_WHISPER_MODEL = "small"


def validate_model_id(model_id: str) -> str:
    if not isinstance(model_id, str):
        raise ValueError(f"Unknown Whisper model: {model_id}")
    cleaned = model_id.strip()
    if cleaned not in _MODELS_BY_ID:
        raise ValueError(f"Unknown Whisper model: {model_id}")
    return cleaned


def validate_runtime_options(device: Optional[str], compute_type: Optional[str]) -> Tuple[str, str]:
    norm_device = (device or "auto").strip().lower()
    if norm_device not in ALLOWED_WHISPER_DEVICES:
        raise ValueError(f"Invalid Whisper device: {device}. Allowed: auto, cpu, cuda.")
    norm_compute = (compute_type or "auto").strip().lower()
    if norm_compute not in ALLOWED_WHISPER_COMPUTE_TYPES:
        raise ValueError(
            f"Invalid Whisper compute type: {compute_type}. "
            "Allowed: auto, int8, int8_float16, float16, int8_float32, float32."
        )
    return norm_device, norm_compute


def resolve_repo_id(model_id: str) -> str:
    validated = validate_model_id(model_id)
    return _MODELS_BY_ID[validated]["repoId"]


def is_model_installed(model_id: str) -> bool:
    repo_id = resolve_repo_id(model_id)
    try:
        local_path = download_model(repo_id, local_files_only=True)
        return Path(local_path).joinpath("model.bin").is_file()
    except Exception:
        return False


def get_hf_cache_dir_for_model(model_id: str) -> Path:
    repo_id = resolve_repo_id(model_id)
    folder_name = f"models--{repo_id.replace('/', '--')}"
    return Path(HF_HUB_CACHE) / folder_name


class WhisperSTTManager:
    """Thread-safe manager for faster-whisper model lifecycle, CUDA fallback, and inference."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._model: Optional[WhisperModel] = None
        self._active_model: str = DEFAULT_WHISPER_MODEL
        self._device_pref: str = "auto"
        self._compute_pref: str = "auto"
        self._actual_device: Optional[str] = None
        self._actual_compute_type: Optional[str] = None
        self._fallback_reason: Optional[str] = None
        self._gpu_name_checked: bool = False
        self._gpu_name: Optional[str] = None
        self._download_jobs = JobRegistry()

    def detect_gpu_name(self) -> Optional[str]:
        if self._gpu_name_checked:
            return self._gpu_name
        self._gpu_name_checked = True
        try:
            result = subprocess.run(
                ["nvidia-smi", "--query-gpu=name", "--format=csv,noheader"],
                capture_output=True,
                text=True,
                timeout=2,
                check=False,
            )
            if result.returncode == 0 and result.stdout.strip():
                self._gpu_name = result.stdout.strip().splitlines()[0].strip()
        except Exception:
            self._gpu_name = None
        return self._gpu_name

    def _cuda_available(self) -> Tuple[bool, Optional[str]]:
        try:
            device_count = ctranslate2.get_cuda_device_count()
            if device_count <= 0:
                return False, "No CUDA-capable GPU detected by CTranslate2."
            supported = ctranslate2.get_supported_compute_types("cuda")
            if not supported:
                return False, "CTranslate2 reported no supported CUDA compute types."
            return True, None
        except Exception as exc:
            return False, f"CUDA detection failed: {exc}"

    def _resolve_target_runtime(
        self, device_pref: str, compute_pref: str
    ) -> Tuple[str, str, Optional[str]]:
        norm_device = (device_pref or "auto").strip().lower()
        norm_compute = (compute_pref or "auto").strip().lower()

        if norm_device == "cpu":
            target_compute = norm_compute if norm_compute in ("int8", "float32", "int8_float32") else "int8"
            return "cpu", target_compute, None

        cuda_ok, cuda_err = self._cuda_available()
        if cuda_ok:
            target_compute = (
                norm_compute
                if norm_compute in ("int8_float16", "float16", "int8", "int8_float32", "float32")
                else "int8_float16"
            )
            return "cuda", target_compute, None

        reason = cuda_err or "CUDA unavailable"
        if norm_device == "cuda":
            reason = f"CUDA requested but unavailable: {reason}"
        return "cpu", "int8", reason

    def _unload_unlocked(self) -> None:
        if self._model is not None:
            del self._model
            self._model = None
            gc.collect()

    def unload(self) -> Dict[str, Any]:
        with self._lock:
            self._unload_unlocked()
            return self.get_status()

    def load_model(
        self,
        model_id: Optional[str] = None,
        device: Optional[str] = None,
        compute_type: Optional[str] = None,
    ) -> WhisperModel:
        with self._lock:
            raw_model = model_id if model_id is not None and str(model_id).strip() else (self._active_model or DEFAULT_WHISPER_MODEL)
            req_model = validate_model_id(raw_model)
            req_device, req_compute = validate_runtime_options(
                device if device is not None and str(device).strip() else self._device_pref,
                compute_type if compute_type is not None and str(compute_type).strip() else self._compute_pref,
            )

            if (
                self._model is not None
                and self._active_model == req_model
                and self._device_pref == req_device
                and self._compute_pref == req_compute
            ):
                return self._model

            self._unload_unlocked()

            target_device, target_compute, detect_reason = self._resolve_target_runtime(
                req_device, req_compute
            )
            repo_or_size = resolve_repo_id(req_model)
            fallback_reason = detect_reason

            logger.info(
                "Loading Whisper model %s (%s) on %s (%s)",
                req_model,
                repo_or_size,
                target_device,
                target_compute,
            )

            try:
                loaded = WhisperModel(
                    repo_or_size,
                    device=target_device,
                    compute_type=target_compute,
                )
            except Exception as exc:
                if target_device == "cuda":
                    fallback_reason = f"CUDA initialization failed ({exc}); fell back to CPU."
                    logger.warning(fallback_reason)
                    target_device = "cpu"
                    target_compute = "int8"
                    loaded = WhisperModel(
                        repo_or_size,
                        device=target_device,
                        compute_type=target_compute,
                    )
                else:
                    raise

            self._model = loaded
            self._active_model = req_model
            self._device_pref = req_device
            self._compute_pref = req_compute
            self._actual_device = target_device
            self._actual_compute_type = target_compute
            self._fallback_reason = fallback_reason
            return self._model

    def preload(
        self,
        model_id: Optional[str] = None,
        device: Optional[str] = None,
        compute_type: Optional[str] = None,
    ) -> Dict[str, Any]:
        self.load_model(model_id=model_id, device=device, compute_type=compute_type)
        return self.get_status()

    def transcribe_file(
        self,
        audio_path: str,
        model_id: Optional[str] = None,
        language: Optional[str] = None,
        device: Optional[str] = None,
        compute_type: Optional[str] = None,
        include_timestamps: bool = False,
    ) -> Dict[str, Any]:
        with self._lock:
            start = time.perf_counter()
            whisper = self.load_model(model_id=model_id, device=device, compute_type=compute_type)

            lang_arg: Optional[str] = None
            if language and language.strip().lower() not in ("", "auto"):
                lang_arg = language.strip().lower()

            transcribe_kwargs: Dict[str, Any] = {
                "beam_size": 1,
                "best_of": 1,
                "temperature": 0.0,
                "without_timestamps": not include_timestamps,
                "condition_on_previous_text": False,
                "vad_filter": True,
                "vad_parameters": {"min_silence_duration_ms": 300},
            }
            if lang_arg:
                transcribe_kwargs["language"] = lang_arg

            def _collect(model_instance: WhisperModel) -> Tuple[str, List[Dict[str, Any]], Any]:
                segments, info = model_instance.transcribe(audio_path, **transcribe_kwargs)
                seg_list: List[Dict[str, Any]] = []
                texts: List[str] = []
                for seg in segments:
                    cleaned = seg.text.strip()
                    if not cleaned:
                        continue
                    texts.append(cleaned)
                    if include_timestamps:
                        seg_list.append({
                            "start": round(float(seg.start), 2),
                            "end": round(float(seg.end), 2),
                            "text": cleaned,
                        })
                return " ".join(texts), seg_list, info

            try:
                text, seg_list, info = _collect(whisper)
            except Exception as exc:
                if self._actual_device == "cuda":
                    self._fallback_reason = f"CUDA inference failed ({exc}); fell back to CPU."
                    logger.warning(self._fallback_reason)
                    self._unload_unlocked()
                    repo_or_size = resolve_repo_id(self._active_model)
                    self._model = WhisperModel(repo_or_size, device="cpu", compute_type="int8")
                    self._actual_device = "cpu"
                    self._actual_compute_type = "int8"
                    text, seg_list, info = _collect(self._model)
                else:
                    raise

            duration_ms = int((time.perf_counter() - start) * 1000)
            result: Dict[str, Any] = {
                "text": text,
                "durationMs": duration_ms,
                "device": self._actual_device or "cpu",
                "model": self._active_model,
            }
            if include_timestamps:
                result["segments"] = seg_list
                if info is not None:
                    detected_lang = getattr(info, "language", None)
                    lang_prob = getattr(info, "language_probability", None)
                    audio_duration = getattr(info, "duration", None)
                    if detected_lang:
                        result["language"] = detected_lang
                    if isinstance(lang_prob, (int, float)):
                        result["languageProbability"] = round(float(lang_prob), 3)
                    if isinstance(audio_duration, (int, float)):
                        result["audioDurationSeconds"] = round(float(audio_duration), 2)
            return result

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            actual_device = self._actual_device
            compute_type = self._actual_compute_type
            fallback_reason = self._fallback_reason

            if actual_device is None:
                target_device, target_compute, detect_reason = self._resolve_target_runtime(
                    self._device_pref, self._compute_pref
                )
                actual_device = target_device
                compute_type = target_compute
                fallback_reason = detect_reason

            gpu_name = self.detect_gpu_name()
            return {
                "backendOnline": True,
                "activeModel": self._active_model,
                "actualDevice": actual_device,
                "gpuName": gpu_name,
                "computeType": compute_type,
                "fallbackReason": fallback_reason,
                "isLoaded": self._model is not None,
                "activeDownloads": self.get_active_downloads(),
            }

    def get_models(self) -> List[Dict[str, Any]]:
        active_downloads = self.get_active_downloads()
        models: List[Dict[str, Any]] = []
        for entry in WHISPER_MODELS:
            models.append(
                {
                    **entry,
                    "installed": is_model_installed(entry["id"]),
                    "downloading": entry["id"] in active_downloads,
                }
            )
        return models

    def get_active_downloads(self) -> Dict[str, Dict[str, Any]]:
        return self._download_jobs.get_active_states()

    def get_active_download_job(self, model_id: str) -> Optional[BackgroundJob]:
        return self._download_jobs.get_active_job(model_id)

    def start_or_attach_download(self, model_id: str) -> Tuple[BackgroundJob, bool]:
        if model_id not in _MODELS_BY_ID:
            raise ValueError(f"Unknown Whisper model: {model_id}")
        repo_id = resolve_repo_id(model_id)

        def worker(emit):
            logger.info("Downloading Whisper model %s (%s)", model_id, repo_id)
            emit({
                "modelId": model_id,
                "stage": "downloading",
                "message": f"Downloading {model_id}...",
            })
            download_model(repo_id)
            emit({
                "modelId": model_id,
                "stage": "completed",
                "message": f"Downloaded {model_id}",
            })
            return self.get_status()

        def error_event(exc: Exception) -> Dict[str, Any]:
            msg = str(exc) or f"Failed to download Whisper model {model_id}"
            return {
                "modelId": model_id,
                "stage": "error",
                "message": msg,
                "error": msg,
            }

        return self._download_jobs.start_or_attach(
            model_id,
            worker,
            initial_event={
                "modelId": model_id,
                "stage": "downloading",
                "message": f"Downloading {model_id}...",
            },
            error_event_fn=error_event,
        )

    def download_model_by_id(self, model_id: str) -> Dict[str, Any]:
        job, _ = self.start_or_attach_download(model_id)
        job.wait()
        if job.error:
            raise RuntimeError(job.error)
        return self.get_status()

    def delete_model_by_id(self, model_id: str) -> Dict[str, Any]:
        if model_id not in _MODELS_BY_ID:
            raise ValueError(f"Unknown Whisper model: {model_id}")
        if self._download_jobs.is_active(model_id):
            raise RuntimeError(f"Cannot delete Whisper model '{model_id}' while it is downloading.")
        with self._lock:
            if self._model is not None and self._active_model == model_id:
                self._unload_unlocked()

        cache_dir = get_hf_cache_dir_for_model(model_id)
        if cache_dir.exists():
            shutil.rmtree(cache_dir)
        return {"deleted": True, "modelId": model_id}


whisper_manager = WhisperSTTManager()
