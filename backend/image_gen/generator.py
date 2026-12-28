import base64
import binascii
import contextvars
import math
import re
import select
import socket
import ssl
import struct
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple
from urllib.request import Request, urlopen
from urllib.parse import urlsplit

from backend.image_gen.catalog import CATALOG_MODELS, _active_models_dir, _format_weight_ref, iter_weight_files, supports_ref_edit_name
from backend.image_gen.providers import get_provider
from backend.image_gen.providers.base import (
    ALLOWED_OUTPUT_MIMES,
    EXT_TO_MIME,
    GenerationCancelledError,
    ImageGenInput,
    ImageGenOutput,
)
from backend.image_gen.storage import (
    DEFAULT_GENERATED_IMAGES_DIR,
    DEFAULT_INSTALL_DIR,
    PROJECT_ROOT,
    ensure_data_gitignore,
    get_all_generated_images_dirs,
    get_generated_images_dir,
    get_install_dir,
    shared_operation,
)


INSTALL_DIR = DEFAULT_INSTALL_DIR
GENERATED_IMAGES_DIR = DEFAULT_GENERATED_IMAGES_DIR
GENERATED_IMAGE_SERVED_SUFFIXES = {".png", ".jpg", ".webp"}
MAX_INPUT_IMAGE_BYTES = 25 * 1024 * 1024
DEFAULT_IMG2IMG_STRENGTH = 0.65
ALLOWED_EDIT_MODES = {"auto", "img2img", "ref"}
_CANCELLED_REQUEST_TTL_SECONDS = 60.0
_ASPECT_RATIO_RE = re.compile(r"^\d{1,2}:\d{1,2}$")


@dataclass
class _GenerationEntry:
    internal_id: str
    request_id: Optional[str]
    cancel_event: threading.Event
    client_socket: Any = None


_GENERATIONS_LOCK = threading.Lock()
_ACTIVE_GENERATIONS: Dict[str, _GenerationEntry] = {}
_CANCELLED_REQUEST_IDS: Dict[str, float] = {}
_CURRENT_GENERATION: contextvars.ContextVar[Optional[_GenerationEntry]] = contextvars.ContextVar(
    "image_gen_current_generation",
    default=None,
)


def _prune_cancelled_requests_locked(now: float) -> None:
    expired = [
        req_id
        for req_id, cancelled_at in _CANCELLED_REQUEST_IDS.items()
        if now - cancelled_at > _CANCELLED_REQUEST_TTL_SECONDS
    ]
    for req_id in expired:
        _CANCELLED_REQUEST_IDS.pop(req_id, None)


@contextmanager
def generation_request_scope(
    request_id: Optional[str] = None,
    client_socket: Any = None,
) -> Iterator[threading.Event]:
    """Track an in-flight image generation request so it can be cancelled by ID or disconnect."""
    cleaned_id = str(request_id).strip() if request_id is not None else None
    cleaned_id = cleaned_id or None
    internal_id = str(uuid.uuid4())
    cancel_event = threading.Event()
    now = time.monotonic()

    with _GENERATIONS_LOCK:
        _prune_cancelled_requests_locked(now)
        if cleaned_id and cleaned_id in _CANCELLED_REQUEST_IDS:
            _CANCELLED_REQUEST_IDS.pop(cleaned_id, None)
            cancel_event.set()
        entry = _GenerationEntry(
            internal_id=internal_id,
            request_id=cleaned_id,
            cancel_event=cancel_event,
            client_socket=client_socket,
        )
        _ACTIVE_GENERATIONS[internal_id] = entry

    token = _CURRENT_GENERATION.set(entry)
    try:
        yield cancel_event
    finally:
        _CURRENT_GENERATION.reset(token)
        with _GENERATIONS_LOCK:
            _ACTIVE_GENERATIONS.pop(internal_id, None)


def cancel_generation_request(request_id: Optional[str] = None) -> bool:
    """Signal matching active image generation request(s) to stop, recording unknown IDs briefly."""
    cleaned_id = str(request_id).strip() if request_id is not None else None
    cleaned_id = cleaned_id or None
    now = time.monotonic()
    cancelled_any = False

    with _GENERATIONS_LOCK:
        _prune_cancelled_requests_locked(now)
        for entry in _ACTIVE_GENERATIONS.values():
            if cleaned_id is None or entry.request_id == cleaned_id:
                entry.cancel_event.set()
                cancelled_any = True
        if cleaned_id is not None and not cancelled_any:
            _CANCELLED_REQUEST_IDS[cleaned_id] = now

    return cancelled_any


def _is_client_disconnected(client_socket: Any) -> bool:
    if client_socket is None:
        return False
    try:
        fd = client_socket.fileno()
    except (AttributeError, OSError, TypeError, ValueError):
        return False
    if not isinstance(fd, int) or fd < 0:
        return True

    try:
        readable, _, exceptional = select.select([client_socket], [], [client_socket], 0)
    except (OSError, TypeError, ValueError):
        return True

    if not readable and not exceptional:
        return False

    try:
        peeked = client_socket.recv(1, socket.MSG_PEEK)
        return peeked == b""
    except (BlockingIOError, InterruptedError, ssl.SSLWantReadError, ssl.SSLWantWriteError):
        return False
    except OSError:
        return True


def _is_cancelled(cancel_event: Optional[threading.Event], client_socket: Any = None) -> bool:
    if cancel_event is not None and cancel_event.is_set():
        return True
    if _is_client_disconnected(client_socket):
        if cancel_event is not None:
            cancel_event.set()
        return True
    return False


def _raise_if_cancelled(cancel_event: Optional[threading.Event], client_socket: Any = None) -> None:
    if _is_cancelled(cancel_event, client_socket):
        raise GenerationCancelledError("Image generation was cancelled.")


def _cleanup_partial_output(output_path: Path) -> None:
    try:
        output_path.unlink(missing_ok=True)
    except OSError:
        pass


def _terminate_process(process: subprocess.Popen) -> None:
    if process.poll() is not None:
        return
    try:
        process.terminate()
    except OSError:
        pass
    try:
        process.wait(timeout=1.5)
    except subprocess.TimeoutExpired:
        try:
            process.kill()
        except OSError:
            pass
        try:
            process.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            pass


def _run_cancellable_command(
    args: List[str],
    cwd: Path,
    cancel_event: Optional[threading.Event] = None,
    client_socket: Any = None,
) -> Tuple[int, bytes, bytes]:
    _raise_if_cancelled(cancel_event, client_socket)
    wait_event = cancel_event if cancel_event is not None else threading.Event()
    process = subprocess.Popen(
        args,
        cwd=str(cwd),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    stdout_chunks: List[bytes] = []
    stderr_chunks: List[bytes] = []

    def _drain_pipe(pipe: Any, sink: List[bytes]) -> None:
        if pipe is None:
            return
        try:
            data = pipe.read()
            if isinstance(data, (bytes, bytearray)):
                sink.append(bytes(data))
        except (OSError, ValueError):
            pass

    reader_threads = [
        threading.Thread(target=_drain_pipe, args=(process.stdout, stdout_chunks), daemon=True),
        threading.Thread(target=_drain_pipe, args=(process.stderr, stderr_chunks), daemon=True),
    ]
    for thread in reader_threads:
        thread.start()

    try:
        while True:
            if _is_cancelled(cancel_event, client_socket):
                _terminate_process(process)
                raise GenerationCancelledError("Image generation was cancelled.")
            returncode = process.poll()
            if returncode is not None:
                break
            wait_event.wait(timeout=0.05)
    except BaseException:
        _terminate_process(process)
        raise
    finally:
        for thread in reader_threads:
            thread.join(timeout=1.0)
        for pipe in (process.stdout, process.stderr):
            if pipe is not None:
                try:
                    pipe.close()
                except (OSError, ValueError):
                    pass
        for thread in reader_threads:
            if thread.is_alive():
                thread.join(timeout=0.5)

    return returncode, b"".join(stdout_chunks), b"".join(stderr_chunks)


def _get_install_dir() -> Path:
    if INSTALL_DIR != DEFAULT_INSTALL_DIR:
        return INSTALL_DIR
    return get_install_dir()


def _get_generated_images_dir() -> Path:
    if GENERATED_IMAGES_DIR != DEFAULT_GENERATED_IMAGES_DIR:
        return GENERATED_IMAGES_DIR
    return get_generated_images_dir()


def _get_generated_image_search_dirs() -> List[Path]:
    if GENERATED_IMAGES_DIR != DEFAULT_GENERATED_IMAGES_DIR:
        return [GENERATED_IMAGES_DIR]
    return get_all_generated_images_dirs()


def _find_binary() -> Optional[Path]:
    install_dir = _get_install_dir()
    if not install_dir.is_dir():
        return None
    for name in ("sd-cli.exe", "sd-cli"):
        for path in install_dir.rglob(name):
            if path.is_file():
                return path
    return None


def _unload_ollama(model_name: Optional[str]) -> None:
    if not model_name:
        return
    try:
        request = Request(
            "http://localhost:11434/api/generate",
            data=__import__("json").dumps({"model": model_name, "keep_alive": 0}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        urlopen(request, timeout=5).read()
    except Exception:
        pass


def _installed_catalog_model(model_id: Optional[str]) -> Optional[Dict]:
    models_dir = _active_models_dir()
    if model_id:
        model = next((item for item in CATALOG_MODELS if item["id"].lower() == model_id.lower()), None)
        if model:
            artifacts = model["files"]
            if all((models_dir / item["subdir"] / item["filename"]).is_file()
                   and (models_dir / item["subdir"] / item["filename"]).stat().st_size > 0
                   for item in artifacts):
                return model

    for model in CATALOG_MODELS:
        if all((models_dir / item["subdir"] / item["filename"]).is_file()
               and (models_dir / item["subdir"] / item["filename"]).stat().st_size > 0
               for item in model["files"]):
            return model
    return None


def _parse_jpeg_size(raw: bytes) -> Optional[Tuple[int, int]]:
    offset = 2
    length = len(raw)
    sof_markers = {
        0xC0, 0xC1, 0xC2, 0xC3,
        0xC5, 0xC6, 0xC7,
        0xC9, 0xCA, 0xCB,
        0xCD, 0xCE, 0xCF,
    }
    while offset + 3 < length:
        if raw[offset] != 0xFF:
            offset += 1
            continue
        while offset < length and raw[offset] == 0xFF:
            offset += 1
        if offset >= length:
            break
        marker = raw[offset]
        offset += 1
        if marker in (0xD8, 0xD9, 0x00) or 0xD0 <= marker <= 0xD7:
            continue
        if offset + 2 > length:
            break
        segment_len = struct.unpack(">H", raw[offset:offset + 2])[0]
        if segment_len < 2 or offset + segment_len > length:
            break
        if marker in sof_markers and offset + 7 <= length:
            height, width = struct.unpack(">HH", raw[offset + 3:offset + 7])
            if width > 0 and height > 0:
                return (width, height)
            return None
        offset += segment_len
    return None


def _parse_webp_size(raw: bytes) -> Optional[Tuple[int, int]]:
    if len(raw) < 30:
        return None
    chunk = raw[12:16]
    if chunk == b"VP8 " and raw[23:26] == b"\x9d\x01\x2a":
        width = struct.unpack("<H", raw[26:28])[0] & 0x3FFF
        height = struct.unpack("<H", raw[28:30])[0] & 0x3FFF
        return (width, height) if width > 0 and height > 0 else None
    if chunk == b"VP8L" and raw[20] == 0x2F:
        bits = struct.unpack("<I", raw[21:25])[0]
        width = (bits & 0x3FFF) + 1
        height = ((bits >> 14) & 0x3FFF) + 1
        return (width, height)
    if chunk == b"VP8X":
        width = int.from_bytes(raw[24:27], "little") + 1
        height = int.from_bytes(raw[27:30], "little") + 1
        return (width, height)
    return None


def _inspect_image_bytes(raw: bytes) -> Tuple[str, Optional[Tuple[int, int]]]:
    if raw.startswith(b"\x89PNG\r\n\x1a\n") and len(raw) >= 24:
        width, height = struct.unpack(">II", raw[16:24])
        return (".png", (width, height) if width > 0 and height > 0 else None)
    if raw.startswith(b"\xff\xd8"):
        return (".jpg", _parse_jpeg_size(raw))
    if raw.startswith((b"GIF87a", b"GIF89a")) and len(raw) >= 10:
        width, height = struct.unpack("<HH", raw[6:10])
        return (".gif", (width, height) if width > 0 and height > 0 else None)
    if raw.startswith(b"BM") and len(raw) >= 26:
        width, height = struct.unpack("<Ii", raw[18:26])
        return (".bmp", (width, abs(height)) if width > 0 and height != 0 else None)
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return (".webp", _parse_webp_size(raw))
    raise ValueError("Unsupported or invalid input image format. Supported formats: PNG, JPEG, WebP, BMP, GIF.")


def _resolve_generated_image_filename(source: str) -> Optional[str]:
    if source.startswith("/api/image-gen/images/"):
        return source[len("/api/image-gen/images/"):]
    if "://" in source:
        parsed = urlsplit(source)
        if parsed.path.startswith("/api/image-gen/images/"):
            return parsed.path[len("/api/image-gen/images/"):]
        raise ValueError("Only local generated image URLs or base64 image data are supported as input_image.")
    if len(source) <= 128 and "/" not in source and "\\" not in source and Path(source).suffix.lower() in GENERATED_IMAGE_SERVED_SUFFIXES:
        return source
    return None


def _resolve_input_image(source: str, tmp_dir: Path, index: int) -> Tuple[Path, Optional[Tuple[int, int]]]:
    cleaned = source.strip()
    if not cleaned:
        raise ValueError("Input image cannot be empty.")

    if cleaned.startswith("data:"):
        header, sep, b64_part = cleaned.partition(",")
        if not sep or ";base64" not in header.lower():
            raise ValueError("Input image data URI must be base64-encoded.")
        mime = header[5:].split(";", 1)[0].strip().lower()
        if not mime.startswith("image/"):
            raise ValueError("Input data URI must have an image/* MIME type.")
        if mime == "image/svg+xml":
            raise ValueError("SVG images are not supported for image-to-image generation. Use PNG, JPEG, or WebP.")
        b64_payload = b64_part
    else:
        generated_name = _resolve_generated_image_filename(cleaned)
        if generated_name is not None:
            if not generated_name or "/" in generated_name or "\\" in generated_name or ".." in generated_name:
                raise ValueError("Invalid generated input image filename.")
            if Path(generated_name).suffix.lower() not in GENERATED_IMAGE_SERVED_SUFFIXES:
                raise ValueError("Invalid generated input image file type.")
            target: Optional[Path] = None
            for search_dir in _get_generated_image_search_dirs():
                output_dir = search_dir.resolve()
                candidate = (output_dir / generated_name).resolve()
                if candidate.parent == output_dir and candidate.is_file():
                    target = candidate
                    break
            if target is None:
                raise ValueError(f"Input image '{generated_name}' was not found.")
            if target.stat().st_size > MAX_INPUT_IMAGE_BYTES:
                raise ValueError("Input image exceeds the 25 MB size limit.")
            _, size = _inspect_image_bytes(target.read_bytes())
            return (target, size)
        if ("/" in cleaned or "\\" in cleaned) and len(cleaned) <= 256 and not re.fullmatch(r"[A-Za-z0-9+/=\s]+", cleaned):
            raise ValueError("Invalid input_image reference.")
        b64_payload = cleaned

    compact_b64 = re.sub(r"\s+", "", b64_payload)
    if not compact_b64:
        raise ValueError("Input image base64 data is empty.")
    if len(compact_b64) > (MAX_INPUT_IMAGE_BYTES * 4 // 3) + 16:
        raise ValueError("Input image exceeds the 25 MB size limit.")

    try:
        raw = base64.b64decode(compact_b64, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError(f"Invalid base64 input image: {error}") from error

    if not raw or len(raw) > MAX_INPUT_IMAGE_BYTES:
        raise ValueError("Input image is empty or exceeds the 25 MB size limit.")

    ext, size = _inspect_image_bytes(raw)
    image_path = tmp_dir / f"input_{index}{ext}"
    image_path.write_bytes(raw)
    return (image_path, size)


MIN_GEN_DIMENSION = 64
MAX_GEN_DIMENSION = 4096
MAX_GEN_PIXELS = 16_777_216
MIN_GEN_STEPS = 1
MAX_GEN_STEPS = 150
MIN_CFG_SCALE = 0.0
MAX_CFG_SCALE = 30.0


def _parse_strict_int(raw: Any, field_name: str) -> int:
    if isinstance(raw, bool):
        raise ValueError(f"{field_name} must be an integer.")
    if isinstance(raw, int):
        return raw
    if isinstance(raw, float):
        if not math.isfinite(raw) or not raw.is_integer():
            raise ValueError(f"{field_name} must be an integer.")
        return int(raw)
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            raise ValueError(f"{field_name} must be an integer.")
        try:
            return int(stripped)
        except ValueError as exc:
            raise ValueError(f"{field_name} must be an integer.") from exc
    raise ValueError(f"{field_name} must be an integer.")


def _parse_strict_float(raw: Any, field_name: str) -> float:
    if isinstance(raw, bool):
        raise ValueError(f"{field_name} must be a finite number.")
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{field_name} must be a finite number.") from exc
    if not math.isfinite(value):
        raise ValueError(f"{field_name} must be a finite number.")
    return value


def _round_dim(value: float, minimum: int = 256, maximum: int = 1536) -> int:
    rounded = int(round(value / 64.0) * 64)
    return max(minimum, min(maximum, rounded))


def _resolve_dimensions(
    payload: Dict,
    default_width: int,
    default_height: int,
    source_size: Optional[Tuple[int, int]],
) -> Tuple[int, int]:
    raw_width = payload.get("width")
    raw_height = payload.get("height")

    explicit_width = _parse_strict_int(raw_width, "width") if raw_width is not None else None
    explicit_height = _parse_strict_int(raw_height, "height") if raw_height is not None else None
    if explicit_width is not None and not (MIN_GEN_DIMENSION <= explicit_width <= MAX_GEN_DIMENSION):
        raise ValueError(f"width must be between {MIN_GEN_DIMENSION} and {MAX_GEN_DIMENSION}.")
    if explicit_height is not None and not (MIN_GEN_DIMENSION <= explicit_height <= MAX_GEN_DIMENSION):
        raise ValueError(f"height must be between {MIN_GEN_DIMENSION} and {MAX_GEN_DIMENSION}.")

    if explicit_width is not None and explicit_height is not None:
        resolved_w, resolved_h = explicit_width, explicit_height
    elif source_size and source_size[0] > 0 and source_size[1] > 0:
        orig_w, orig_h = source_size
        if explicit_width is not None:
            resolved_w, resolved_h = (explicit_width, _round_dim(explicit_width * (orig_h / orig_w), minimum=64, maximum=MAX_GEN_DIMENSION))
        elif explicit_height is not None:
            resolved_w, resolved_h = (_round_dim(explicit_height * (orig_w / orig_h), minimum=64, maximum=MAX_GEN_DIMENSION), explicit_height)
        else:
            target_area = default_width * default_height
            scale = math.sqrt(target_area / (orig_w * orig_h))
            resolved_w, resolved_h = (_round_dim(orig_w * scale), _round_dim(orig_h * scale))
    else:
        resolved_w = explicit_width or default_width
        resolved_h = explicit_height or default_height

    if resolved_w * resolved_h > MAX_GEN_PIXELS:
        raise ValueError(f"Image dimensions ({resolved_w}x{resolved_h}) exceed the {MAX_GEN_PIXELS // 1_000_000} MP limit.")

    return (resolved_w, resolved_h)


def _collect_raw_inputs(payload: Dict) -> List[str]:
    raw_inputs: List[str] = []
    primary = payload.get("input_image")
    if primary is not None:
        primary_str = str(primary).strip()
        if primary_str:
            raw_inputs.append(primary_str)

    extra_refs = payload.get("reference_images")
    if extra_refs is not None:
        if not isinstance(extra_refs, list):
            raise ValueError("reference_images must be a list of image strings.")
        for item in extra_refs:
            item_str = str(item or "").strip()
            if item_str:
                raw_inputs.append(item_str)

    return raw_inputs


def generate_image(payload: Dict, cancel_event: Optional[threading.Event] = None) -> Dict:
    current_entry = _CURRENT_GENERATION.get()
    if current_entry is None and cancel_event is None and payload.get("request_id"):
        with generation_request_scope(request_id=str(payload["request_id"])) as scoped_cancel_event:
            return _generate_image_impl(payload, scoped_cancel_event, None)
    effective_cancel = cancel_event if cancel_event is not None else (current_entry.cancel_event if current_entry else None)
    client_socket = current_entry.client_socket if current_entry else None
    return _generate_image_impl(payload, effective_cancel, client_socket)


def _save_generated_image_bytes(
    image_bytes: bytes,
    mime_type: str,
    *,
    prompt: str,
    provider_id: str,
    output: ImageGenOutput,
    fallback_width: Optional[int] = None,
    fallback_height: Optional[int] = None,
) -> Dict[str, Any]:
    inspected_ext = ".png"
    inspected_size: Optional[Tuple[int, int]] = None
    try:
        raw_ext, inspected_size = _inspect_image_bytes(image_bytes)
        if raw_ext in GENERATED_IMAGE_SERVED_SUFFIXES:
            inspected_ext = raw_ext
    except ValueError:
        inspected_ext = ALLOWED_OUTPUT_MIMES.get(mime_type, ".png")

    output_dir = _get_generated_images_dir()
    output_dir.mkdir(parents=True, exist_ok=True)
    ensure_data_gitignore(output_dir)
    image_id = str(uuid.uuid4())
    file_name = f"{image_id}{inspected_ext}"
    output_path = output_dir / file_name
    tmp_path = output_path.with_name(output_path.name + ".tmp")
    try:
        tmp_path.write_bytes(image_bytes)
        if tmp_path.stat().st_size <= 0:
            raise RuntimeError("Generated image output was empty.")
        tmp_path.replace(output_path)
    except BaseException:
        _cleanup_partial_output(tmp_path)
        _cleanup_partial_output(output_path)
        raise

    resolved_w = output.width or (inspected_size[0] if inspected_size else None) or fallback_width
    resolved_h = output.height or (inspected_size[1] if inspected_size else None) or fallback_height

    response: Dict[str, Any] = {
        "imageId": image_id,
        "fileName": file_name,
        "imageUrl": f"/api/image-gen/images/{file_name}",
        "prompt": prompt,
        "modelId": output.model_id,
        "modelName": output.model_name,
        "provider": provider_id,
        "width": resolved_w,
        "height": resolved_h,
        "mode": output.mode,
    }
    if output.seed is not None:
        response["seed"] = output.seed
    if output.steps is not None:
        response["steps"] = output.steps
    if output.strength is not None:
        response["strength"] = output.strength
    if output.cost_usd is not None:
        response["costUsd"] = output.cost_usd
    return response


def _generate_with_cloud_provider(
    provider: Any,
    payload: Dict,
    prompt: str,
    cancel_event: Optional[threading.Event],
    client_socket: Any,
) -> Dict[str, Any]:
    raw_inputs = _collect_raw_inputs(payload)
    raw_aspect = payload.get("aspect_ratio")
    aspect_ratio: Optional[str] = None
    if raw_aspect is not None and str(raw_aspect).strip():
        cleaned_ratio = str(raw_aspect).strip()
        if not _ASPECT_RATIO_RE.fullmatch(cleaned_ratio):
            raise ValueError("aspect_ratio must be formatted like '1:1' or '16:9'.")
        aspect_ratio = cleaned_ratio

    raw_width = payload.get("width")
    raw_height = payload.get("height")
    explicit_width = _parse_strict_int(raw_width, "width") if raw_width is not None else None
    explicit_height = _parse_strict_int(raw_height, "height") if raw_height is not None else None
    if explicit_width is not None and not (MIN_GEN_DIMENSION <= explicit_width <= MAX_GEN_DIMENSION):
        raise ValueError(f"width must be between {MIN_GEN_DIMENSION} and {MAX_GEN_DIMENSION}.")
    if explicit_height is not None and not (MIN_GEN_DIMENSION <= explicit_height <= MAX_GEN_DIMENSION):
        raise ValueError(f"height must be between {MIN_GEN_DIMENSION} and {MAX_GEN_DIMENSION}.")

    raw_strength = payload.get("strength")
    strength: Optional[float] = None
    if raw_strength is not None:
        strength = _parse_strict_float(raw_strength, "strength")
        if strength <= 0.0 or strength > 1.0:
            raise ValueError("strength must be greater than 0 and at most 1.0.")

    model_id = str(payload.get("model_id") or getattr(provider, "default_model", "") or "").strip()
    negative_prompt = str(payload.get("negative_prompt") or "").strip() or None

    input_images: List[Tuple[bytes, str, Optional[Tuple[int, int]]]] = []
    with tempfile.TemporaryDirectory() as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        for idx, raw_input in enumerate(raw_inputs):
            _raise_if_cancelled(cancel_event, client_socket)
            input_path, size = _resolve_input_image(raw_input, tmp_dir, idx)
            raw_bytes = input_path.read_bytes()
            mime = EXT_TO_MIME.get(input_path.suffix.lower(), "image/png")
            input_images.append((raw_bytes, mime, size))

    _raise_if_cancelled(cancel_event, client_socket)
    req = ImageGenInput(
        prompt=prompt,
        model_id=model_id,
        negative_prompt=negative_prompt,
        width=explicit_width,
        height=explicit_height,
        aspect_ratio=aspect_ratio,
        input_images=input_images,
        strength=strength,
        edit_mode=str(payload.get("edit_mode") or "auto").strip().lower(),
    )

    # Cloud generation never unloads local Ollama VRAM and skips sdcpp binary checks.
    output = provider.generate(req, cancel_event=cancel_event)
    _raise_if_cancelled(cancel_event, client_socket)

    return _save_generated_image_bytes(
        output.image_bytes,
        output.mime_type,
        prompt=prompt,
        provider_id=str(provider.id),
        output=output,
        fallback_width=explicit_width,
        fallback_height=explicit_height,
    )


def _generate_image_impl(
    payload: Dict,
    cancel_event: Optional[threading.Event],
    client_socket: Any,
) -> Dict:
    _raise_if_cancelled(cancel_event, client_socket)

    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        raise ValueError("Prompt is required")

    provider_id = str(payload.get("provider") or "local_sdcpp").strip().lower()
    provider = get_provider(provider_id)
    if not provider.is_local:
        return _generate_with_cloud_provider(provider, payload, prompt, cancel_event, client_socket)

    return _generate_local_sdcpp(payload, prompt, cancel_event, client_socket)


def _generate_local_sdcpp(
    payload: Dict,
    prompt: str,
    cancel_event: Optional[threading.Event],
    client_socket: Any,
) -> Dict:
    model_id = str(payload.get("model_id") or "").strip()
    model = _installed_catalog_model(model_id)

    custom_path: Optional[Path] = None
    if model_id.startswith("custom:"):
        filename = model_id[len("custom:"):].replace("/", "_").replace("\\", "_")
        custom_path = next((path for path in iter_weight_files(create_dirs=False)
                            if path.name == filename or path.name == model_id[len("custom:"):]), None)
        if custom_path is not None:
            model = {
                "id": model_id,
                "name": custom_path.stem,
                "supportsImg2Img": True,
                "supportsRefEdit": supports_ref_edit_name(custom_path.stem),
                "defaultSteps": 20,
                "defaultCfg": 7.0,
                "defaultResolution": "1024x1024",
                "files": [_format_weight_ref(custom_path)],
            }

    if model is None:
        if custom_path is None:
            custom_weight = next(iter_weight_files(create_dirs=False), None)
            if custom_weight is not None:
                model = {
                    "id": f"custom:{custom_weight.name}",
                    "name": custom_weight.stem,
                    "supportsImg2Img": True,
                    "supportsRefEdit": supports_ref_edit_name(custom_weight.stem),
                    "defaultSteps": 20,
                    "defaultCfg": 7.0,
                    "defaultResolution": "1024x1024",
                    "files": [_format_weight_ref(custom_weight)],
                }
    if model is None:
        raise RuntimeError(
            "No image generation model is installed. Download a model in Settings \u2192 Image Generation."
        )

    binary = _find_binary()
    if binary is None:
        raise RuntimeError(
            "stable-diffusion.cpp is not installed. Install the image engine in Settings \u2192 Image Generation."
        )

    raw_inputs = _collect_raw_inputs(payload)
    edit_mode_req = str(payload.get("edit_mode") or "auto").strip().lower()
    if edit_mode_req not in ALLOWED_EDIT_MODES:
        raise ValueError("edit_mode must be 'auto', 'img2img', or 'ref'.")

    _raise_if_cancelled(cancel_event, client_socket)
    if payload.get("unload_ollama") is True:
        _unload_ollama(payload.get("ollama_model"))
        _raise_if_cancelled(cancel_event, client_socket)

    resolution = str(model.get("defaultResolution") or "1024x1024")
    default_width, default_height = (
        (int(resolution.split("x")[0]), int(resolution.split("x")[1]))
        if "x" in resolution else (1024, 1024)
    )
    default_steps = int(model.get("defaultSteps") or 20)
    explicit_steps = payload.get("steps")
    if explicit_steps is not None:
        steps = _parse_strict_int(explicit_steps, "steps")
        if not (MIN_GEN_STEPS <= steps <= MAX_GEN_STEPS):
            raise ValueError(f"steps must be between {MIN_GEN_STEPS} and {MAX_GEN_STEPS}.")
    else:
        steps = default_steps

    raw_cfg = payload.get("cfg_scale")
    if raw_cfg is not None:
        cfg_scale = _parse_strict_float(raw_cfg, "cfg_scale")
        if not (MIN_CFG_SCALE <= cfg_scale <= MAX_CFG_SCALE):
            raise ValueError(f"cfg_scale must be between {MIN_CFG_SCALE} and {MAX_CFG_SCALE}.")
    else:
        cfg_scale = float(model.get("defaultCfg") or 7.0)

    raw_seed = payload.get("seed")
    seed = _parse_strict_int(raw_seed, "seed") if raw_seed is not None else -1

    output_dir = _get_generated_images_dir()
    output_dir.mkdir(parents=True, exist_ok=True)
    ensure_data_gitignore(output_dir)
    image_id = str(uuid.uuid4())
    output_path = output_dir / f"{image_id}.png"

    models_dir = _active_models_dir()
    args = [str(binary)]
    model_files = model.get("files") or []
    for item in model_files:
        if isinstance(item, str):
            item_path = Path(item)
            weight_path = item_path.resolve() if item_path.is_absolute() else (PROJECT_ROOT / item).resolve()
            if weight_path.is_file():
                args.extend(["-m", str(weight_path)])
            continue

        subdir = str(item.get("subdir") or "")
        filename = str(item.get("filename") or "")
        weight_path = models_dir / subdir / filename
        if not weight_path.is_file() or weight_path.stat().st_size <= 0:
            continue
        weight_path = weight_path.resolve()
        lower_name = filename.lower()
        if subdir == "checkpoints":
            args.extend(["-m", str(weight_path)])
        elif subdir == "diffusion_models":
            args.extend(["--diffusion-model", str(weight_path)])
        elif subdir == "vae":
            args.extend(["--vae", str(weight_path)])
        elif subdir == "text_encoders":
            if "qwen" in lower_name:
                args.extend(["--llm", str(weight_path)])
            if "clip_l" in lower_name:
                args.extend(["--clip_l", str(weight_path)])
            if "t5xxl" in lower_name:
                args.extend(["--t5xxl", str(weight_path)])

    generation_mode = "txt2img"
    strength_used: Optional[float] = None

    with tempfile.TemporaryDirectory() as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        resolved_inputs: List[Tuple[Path, Optional[Tuple[int, int]]]] = []
        for idx, raw_input in enumerate(raw_inputs):
            _raise_if_cancelled(cancel_event, client_socket)
            resolved_inputs.append(_resolve_input_image(raw_input, tmp_dir, idx))
        primary_size = resolved_inputs[0][1] if resolved_inputs else None
        width, height = _resolve_dimensions(payload, default_width, default_height, primary_size)

        if resolved_inputs:
            supports_ref = bool(model.get("supportsRefEdit"))
            resolved_mode = ("ref" if supports_ref else "img2img") if edit_mode_req == "auto" else edit_mode_req

            if resolved_mode == "ref":
                generation_mode = "ref_edit"
                for input_path, _ in resolved_inputs:
                    args.extend(["-r", str(input_path)])
            else:
                generation_mode = "img2img"
                raw_strength = payload.get("strength")
                try:
                    strength_used = DEFAULT_IMG2IMG_STRENGTH if raw_strength is None else float(raw_strength)
                except (TypeError, ValueError) as error:
                    raise ValueError("strength must be a number between 0 (exclusive) and 1.0.") from error
                if not math.isfinite(strength_used) or strength_used <= 0.0 or strength_used > 1.0:
                    raise ValueError("strength must be greater than 0 and at most 1.0.")

                if explicit_steps is None and strength_used < 1.0:
                    steps = max(default_steps, min(50, math.ceil(default_steps / max(strength_used, 0.25))))

                args.extend([
                    "-i",
                    str(resolved_inputs[0][0]),
                    "--strength",
                    f"{strength_used:.4f}".rstrip("0").rstrip("."),
                ])
                if len(resolved_inputs) > 1 and supports_ref:
                    for extra_path, _ in resolved_inputs[1:]:
                        args.extend(["-r", str(extra_path)])

        args.extend([
            "-p", prompt,
            "-o", str(output_path),
            "-W", str(width),
            "-H", str(height),
            "--steps", str(steps),
            "--cfg-scale", str(cfg_scale),
            "-s", str(seed),
        ])
        negative_prompt = str(payload.get("negative_prompt") or "").strip()
        if negative_prompt:
            args.extend(["-n", negative_prompt])

        _raise_if_cancelled(cancel_event, client_socket)
        try:
            with shared_operation("generating image"):
                returncode, stdout_bytes, stderr_bytes = _run_cancellable_command(
                    args,
                    binary.parent,
                    cancel_event=cancel_event,
                    client_socket=client_socket,
                )
        except GenerationCancelledError:
            _cleanup_partial_output(output_path)
            raise
        except (subprocess.SubprocessError, OSError) as error:
            _cleanup_partial_output(output_path)
            raise RuntimeError(f"Image generation failed: {error}") from error

    if _is_cancelled(cancel_event, client_socket):
        _cleanup_partial_output(output_path)
        raise GenerationCancelledError("Image generation was cancelled.")

    if returncode != 0:
        _cleanup_partial_output(output_path)
        detail = (stderr_bytes or stdout_bytes).decode("utf-8", errors="replace").strip()
        raise RuntimeError(detail or f"stable-diffusion.cpp exited with code {returncode}")
    if not output_path.is_file() or output_path.stat().st_size <= 0:
        _cleanup_partial_output(output_path)
        raise RuntimeError("Image generation completed but no PNG output was created.")

    response = {
        "imageId": image_id,
        "fileName": f"{image_id}.png",
        "imageUrl": f"/api/image-gen/images/{image_id}.png",
        "prompt": prompt,
        "modelId": str(model["id"]),
        "modelName": str(model["name"]),
        "provider": "local_sdcpp",
        "width": width,
        "height": height,
        "steps": steps,
        "seed": seed,
        "mode": generation_mode,
    }
    if strength_used is not None:
        response["strength"] = strength_used
    return response
