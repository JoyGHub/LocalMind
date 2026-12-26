import base64
import binascii
import contextvars
import io
import math
import re
import select
import socket
import ssl
import subprocess
import tempfile
import threading
import time
import uuid
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional, Tuple
from urllib.parse import urlsplit

from PIL import Image, ImageOps

if __package__:
    from . import catalog, installer
    from .catalog import catalog_with_disk_status
else:
    import catalog
    import installer
    from catalog import catalog_with_disk_status


ALLOWED_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
ALLOWED_OUTPUT_FORMATS = {"png", "jpg", "webp"}
MAX_INPUT_IMAGE_BYTES = 25 * 1024 * 1024
MAX_INPUT_DIMENSION = 8192
MAX_INPUT_PIXELS = 25_000_000
MAX_OUTPUT_DIMENSION = 16384
MAX_OUTPUT_PIXELS = 144_000_000

Image.MAX_IMAGE_PIXELS = 150_000_000


def validate_input_image_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise ValueError("Input image has invalid dimensions.")
    if width > MAX_INPUT_DIMENSION or height > MAX_INPUT_DIMENSION or (width * height) > MAX_INPUT_PIXELS:
        raise ValueError(
            f"Input image dimensions ({width}x{height}) exceed the maximum allowed size "
            f"({MAX_INPUT_DIMENSION}px per side, {MAX_INPUT_PIXELS // 1_000_000} MP)."
        )


def validate_output_image_dimensions(width: int, height: int) -> None:
    if width <= 0 or height <= 0:
        raise ValueError("Target output dimensions are invalid.")
    if width > MAX_OUTPUT_DIMENSION or height > MAX_OUTPUT_DIMENSION or (width * height) > MAX_OUTPUT_PIXELS:
        raise ValueError(
            f"Upscaled output dimensions ({width}x{height}) exceed the maximum allowed size "
            f"({MAX_OUTPUT_DIMENSION}px per side, {MAX_OUTPUT_PIXELS // 1_000_000} MP). "
            "Use a smaller scale factor or input image."
        )
MIN_UPSCALE_FACTOR = 1.5
MAX_UPSCALE_FACTOR = 8.0
DEFAULT_UPSCALE_FACTOR = 2.0
DEFAULT_TILE_SIZE = 128
_CANCELLED_REQUEST_TTL_SECONDS = 60.0


class UpscaleCancelledError(RuntimeError):
    pass


@dataclass
class _UpscaleEntry:
    internal_id: str
    request_id: Optional[str]
    cancel_event: threading.Event
    client_socket: Any = None


_UPSCALE_LOCK = threading.Lock()
_ACTIVE_UPSCALES: Dict[str, _UpscaleEntry] = {}
_CANCELLED_REQUEST_IDS: Dict[str, float] = {}
_CURRENT_UPSCALE: contextvars.ContextVar[Optional[_UpscaleEntry]] = contextvars.ContextVar(
    "upscaler_current_request",
    default=None,
)


def _prune_cancelled_locked(now: float) -> None:
    expired = [
        req_id
        for req_id, cancelled_at in _CANCELLED_REQUEST_IDS.items()
        if now - cancelled_at > _CANCELLED_REQUEST_TTL_SECONDS
    ]
    for req_id in expired:
        _CANCELLED_REQUEST_IDS.pop(req_id, None)


@contextmanager
def upscale_request_scope(
    request_id: Optional[str] = None,
    client_socket: Any = None,
) -> Iterator[threading.Event]:
    cleaned_id = str(request_id).strip() if request_id is not None else None
    cleaned_id = cleaned_id or None
    internal_id = str(uuid.uuid4())
    cancel_event = threading.Event()
    now = time.monotonic()

    with _UPSCALE_LOCK:
        _prune_cancelled_locked(now)
        if cleaned_id and cleaned_id in _CANCELLED_REQUEST_IDS:
            _CANCELLED_REQUEST_IDS.pop(cleaned_id, None)
            cancel_event.set()
        entry = _UpscaleEntry(
            internal_id=internal_id,
            request_id=cleaned_id,
            cancel_event=cancel_event,
            client_socket=client_socket,
        )
        _ACTIVE_UPSCALES[internal_id] = entry

    token = _CURRENT_UPSCALE.set(entry)
    try:
        yield cancel_event
    finally:
        _CURRENT_UPSCALE.reset(token)
        with _UPSCALE_LOCK:
            _ACTIVE_UPSCALES.pop(internal_id, None)


def cancel_upscale_request(request_id: Optional[str] = None) -> bool:
    cleaned_id = str(request_id).strip() if request_id is not None else None
    cleaned_id = cleaned_id or None
    now = time.monotonic()
    cancelled_any = False

    with _UPSCALE_LOCK:
        _prune_cancelled_locked(now)
        for entry in _ACTIVE_UPSCALES.values():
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
        raise UpscaleCancelledError("Image upscaling was cancelled.")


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
                raise UpscaleCancelledError("Image upscaling was cancelled.")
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


def decode_base64_image(raw_value: str) -> bytes:
    cleaned = str(raw_value or "").strip()
    if not cleaned:
        raise ValueError("image_base64 cannot be empty.")

    if cleaned.startswith("data:"):
        header, sep, b64_part = cleaned.partition(",")
        if not sep or ";base64" not in header.lower():
            raise ValueError("Input image data URI must be base64-encoded.")
        mime = header[5:].split(";", 1)[0].strip().lower()
        if not mime.startswith("image/"):
            raise ValueError("Input data URI must have an image/* MIME type.")
        if mime == "image/svg+xml":
            raise ValueError("SVG images cannot be upscaled. Use PNG, JPEG, or WebP.")
        b64_payload = b64_part
    else:
        b64_payload = cleaned

    compact = re.sub(r"\s+", "", b64_payload)
    if not compact:
        raise ValueError("image_base64 payload is empty.")
    if len(compact) > (MAX_INPUT_IMAGE_BYTES * 4 // 3) + 16:
        raise ValueError("Input image exceeds the 25 MB size limit.")

    try:
        raw = base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError(f"Invalid base64 image payload: {error}") from error

    if not raw or len(raw) > MAX_INPUT_IMAGE_BYTES:
        raise ValueError("Input image is empty or exceeds the 25 MB size limit.")
    return raw


def _normalize_and_save_png(raw_bytes: bytes, target_path: Path) -> Tuple[int, int]:
    if not raw_bytes or len(raw_bytes) > MAX_INPUT_IMAGE_BYTES:
        raise ValueError("Uploaded image is empty or exceeds the 25 MB size limit.")

    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            raw_width, raw_height = img.size
            validate_input_image_dimensions(raw_width, raw_height)
            transposed = ImageOps.exif_transpose(img)
            if transposed.mode in ("RGBA", "LA", "PA"):
                normalized = transposed.convert("RGBA")
            elif transposed.mode == "P" and "transparency" in transposed.info:
                normalized = transposed.convert("RGBA")
            else:
                normalized = transposed.convert("RGB")
            width, height = normalized.size
            validate_input_image_dimensions(width, height)

            target_path.parent.mkdir(parents=True, exist_ok=True)
            normalized.save(target_path, format="PNG")
            return width, height
    except ValueError:
        raise
    except Image.DecompressionBombError as error:
        raise ValueError("Uploaded image exceeds maximum safe pixel dimensions.") from error
    except Exception as error:
        raise ValueError(f"Invalid or unsupported image file: {error}") from error


def save_uploaded_image_bytes(raw_bytes: bytes) -> Dict:
    uploads_dir = catalog._active_uploads_dir()
    uploads_dir.mkdir(parents=True, exist_ok=True)
    catalog.ensure_data_gitignore(uploads_dir)
    image_id = str(uuid.uuid4())
    file_name = f"{image_id}.png"
    target_path = uploads_dir / file_name
    width, height = _normalize_and_save_png(raw_bytes, target_path)

    return {
        "imageId": image_id,
        "fileName": file_name,
        "imageUrl": f"/api/upscale/uploads/{file_name}",
        "width": width,
        "height": height,
    }


def _extract_safe_image_ref(source: str) -> str:
    cleaned = str(source or "").strip()
    if not cleaned:
        raise ValueError("source_image_id cannot be empty.")

    local_prefixes = (
        "/api/upscale/uploads/",
        "/api/upscale/images/",
        "/api/image-gen/images/",
    )

    if "://" in cleaned:
        parsed = urlsplit(cleaned)
        if (parsed.hostname or "").lower() not in {"localhost", "127.0.0.1", "::1"}:
            raise ValueError("Only local image references are supported.")
        cleaned = parsed.path

    for prefix in local_prefixes:
        if cleaned.startswith(prefix):
            cleaned = cleaned[len(prefix):]
            break

    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError("Invalid source_image_id.")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", cleaned) or cleaned in {".", ".."}:
        raise ValueError("Invalid source_image_id.")

    return cleaned


def _resolve_source_image_path(source_image_id: str) -> Path:
    ref = _extract_safe_image_ref(source_image_id)
    search_dirs = [catalog._active_uploads_dir(), *catalog.get_all_generated_images_dirs()]

    has_suffix = Path(ref).suffix.lower() in ALLOWED_IMAGE_SUFFIXES
    candidate_names = [ref] if has_suffix else [f"{ref}.png", f"{ref}.jpg", f"{ref}.jpeg", f"{ref}.webp"]

    for directory in search_dirs:
        if not directory.is_dir():
            continue
        base = directory.resolve()
        for name in candidate_names:
            candidate = (base / name).resolve()
            if candidate.parent == base and candidate.is_file():
                if candidate.suffix.lower() not in ALLOWED_IMAGE_SUFFIXES:
                    raise ValueError("Unsupported image file extension.")
                if candidate.stat().st_size > MAX_INPUT_IMAGE_BYTES:
                    raise ValueError("Input image exceeds the 25 MB size limit.")
                return candidate

    raise ValueError(f"Source image '{source_image_id}' was not found.")


def _resolve_input_image(payload: Dict, tmp_dir: Optional[Path] = None) -> Path:
    source_image_id = payload.get("source_image_id")
    if isinstance(source_image_id, str) and source_image_id.strip():
        return _resolve_source_image_path(source_image_id)

    image_base64 = payload.get("image_base64")
    if isinstance(image_base64, str) and image_base64.strip():
        raw = decode_base64_image(image_base64)
        if tmp_dir is not None:
            temp_input_path = tmp_dir / "decoded_input.png"
            _normalize_and_save_png(raw, temp_input_path)
            return temp_input_path
        uploaded = save_uploaded_image_bytes(raw)
        return catalog._active_uploads_dir() / uploaded["fileName"]

    raise ValueError("Either source_image_id or image_base64 is required.")


def _resolve_model(
    model_id: Optional[str],
    style: Optional[str],
    default_model_id: Optional[str],
) -> Dict:
    entries = catalog_with_disk_status(create_dirs=False)
    installed = [entry for entry in entries if entry.get("installed")]
    if not installed:
        raise RuntimeError(
            "No NCNN upscaler models are installed. Install upscayl-ncnn or download a model in Settings → Image Upscaler."
        )

    def find_installed(target_id: Optional[str]) -> Optional[Dict]:
        if not target_id or not str(target_id).strip():
            return None
        needle = str(target_id).strip().lower()
        return next((entry for entry in installed if entry["id"].lower() == needle), None)

    if model_id and str(model_id).strip():
        matched = find_installed(model_id)
        if matched:
            return matched
        raise ValueError(f"Requested upscaler model '{model_id}' is not installed.")

    cleaned_style = str(style or "").strip().lower()
    default_match = find_installed(default_model_id)

    if cleaned_style in {"general", "artwork", "anime"}:
        if default_match and default_match["id"] != "realesrgan-x4plus":
            if cleaned_style == "anime" and default_match.get("style") != "anime":
                anime_matches = [entry for entry in installed if entry.get("style") == "anime"]
                if anime_matches:
                    return anime_matches[0]
            return default_match
        if cleaned_style == "general" and default_match:
            return default_match
        style_matches = [entry for entry in installed if entry.get("style") == cleaned_style]
        if style_matches:
            return style_matches[0]

    if default_match:
        return default_match

    fallback = find_installed("realesrgan-x4plus")
    if fallback:
        return fallback
    return installed[0]


def _normalize_scale(raw_scale: Any) -> float | int:
    if raw_scale is None:
        return int(DEFAULT_UPSCALE_FACTOR)
    try:
        parsed = float(raw_scale)
    except (TypeError, ValueError) as error:
        raise ValueError("scale must be a valid number.") from error
    if not math.isfinite(parsed):
        raise ValueError("scale must be a finite number.")
    clamped = max(MIN_UPSCALE_FACTOR, min(MAX_UPSCALE_FACTOR, parsed))
    return int(clamped) if clamped.is_integer() else round(clamped, 2)


def _normalize_tile_size(raw_tile_size: Any) -> int:
    if raw_tile_size is None:
        return DEFAULT_TILE_SIZE
    try:
        parsed = int(raw_tile_size)
    except (TypeError, ValueError) as error:
        raise ValueError("tile_size must be an integer.") from error
    if parsed == 0:
        return 0
    if parsed < 32:
        raise ValueError("tile_size must be 0 (auto) or at least 32.")
    return parsed


def _normalize_output_format(raw_format: Any) -> str:
    cleaned = str(raw_format or "png").strip().lower()
    if cleaned == "jpeg":
        cleaned = "jpg"
    if cleaned not in ALLOWED_OUTPUT_FORMATS:
        raise ValueError("output_format must be 'png', 'jpg', or 'webp'.")
    return cleaned


def _save_final_image(image: Image.Image, target_path: Path, output_format: str) -> None:
    if output_format == "jpg":
        if image.mode in ("RGBA", "LA") or (image.mode == "P" and "transparency" in image.info):
            rgba = image.convert("RGBA")
            background = Image.new("RGB", rgba.size, (255, 255, 255))
            background.paste(rgba, mask=rgba.split()[3])
            to_save = background
        else:
            to_save = image.convert("RGB")
        to_save.save(target_path, format="JPEG", quality=95)
    elif output_format == "webp":
        to_save = image.convert("RGBA") if image.mode in ("RGBA", "LA", "P") else image.convert("RGB")
        to_save.save(target_path, format="WEBP", quality=95)
    else:
        image.save(target_path, format="PNG")


def run_upscale(payload: Dict, cancel_event: Optional[threading.Event] = None) -> Dict:
    current_entry = _CURRENT_UPSCALE.get()
    if current_entry is None and cancel_event is None and payload.get("request_id"):
        with upscale_request_scope(request_id=str(payload["request_id"])) as scoped_cancel_event:
            return _run_upscale_impl(payload, scoped_cancel_event, None)
    effective_cancel = cancel_event if cancel_event is not None else (current_entry.cancel_event if current_entry else None)
    client_socket = current_entry.client_socket if current_entry else None
    return _run_upscale_impl(payload, effective_cancel, client_socket)


def _run_upscale_impl(
    payload: Dict,
    cancel_event: Optional[threading.Event],
    client_socket: Any,
) -> Dict:
    _raise_if_cancelled(cancel_event, client_socket)

    auto_install = bool(payload.get("auto_install", False))
    binary = installer.find_binary()
    if binary is None:
        if not auto_install:
            raise RuntimeError(
                "upscayl-ncnn is not installed. Install it in Settings → Image Upscaler or enable Auto-Install."
            )
        installer.ensure_installed()
        binary = installer.find_binary()
        if binary is None:
            raise RuntimeError("upscayl-ncnn auto-installation failed to produce upscayl-bin.")

    _raise_if_cancelled(cancel_event, client_socket)

    scale = _normalize_scale(payload.get("scale"))
    tile_size = _normalize_tile_size(payload.get("tile_size"))
    gpu_id = str(payload.get("gpu_id") if payload.get("gpu_id") is not None else "auto").strip() or "auto"
    if gpu_id.lower() != "auto" and not re.fullmatch(r"\d+(?:,\d+)*", gpu_id):
        raise ValueError("gpu_id must be 'auto' or a numeric GPU index (e.g., '0').")
    output_format = _normalize_output_format(payload.get("output_format"))

    resolved_model = _resolve_model(
        model_id=payload.get("model_id"),
        style=payload.get("style"),
        default_model_id=payload.get("default_model_id"),
    )
    model_name = str(resolved_model["id"])
    models_dir = Path(resolved_model["modelsDir"])
    ncnn_scale = int(resolved_model.get("scale") or 4)

    with tempfile.TemporaryDirectory() as tmp_dir_str:
        tmp_dir = Path(tmp_dir_str)
        input_path = _resolve_input_image(payload, tmp_dir=tmp_dir)

        try:
            with Image.open(input_path) as src_img:
                raw_w, raw_h = src_img.size
                validate_input_image_dimensions(raw_w, raw_h)
                transposed = ImageOps.exif_transpose(src_img)
                orig_width, orig_height = transposed.size
                validate_input_image_dimensions(orig_width, orig_height)
                needs_temp_input = input_path.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp"} or transposed is not src_img

                target_width = max(1, round(orig_width * scale))
                target_height = max(1, round(orig_height * scale))
                validate_output_image_dimensions(target_width, target_height)
                validate_output_image_dimensions(orig_width * ncnn_scale, orig_height * ncnn_scale)
        except Image.DecompressionBombError as error:
            raise ValueError("Input image exceeds maximum safe pixel dimensions.") from error

        with Image.open(input_path) as src_img:
            transposed = ImageOps.exif_transpose(src_img)

            output_dir = catalog._active_generated_images_dir()
            output_dir.mkdir(parents=True, exist_ok=True)
            catalog.ensure_data_gitignore(output_dir)
            image_id = str(uuid.uuid4())
            file_name = f"{image_id}.{output_format}"
            final_output_path = output_dir / file_name

            if needs_temp_input:
                work_input_path = tmp_dir / "work_input.png"
                if transposed.mode in ("RGBA", "LA", "PA") or (transposed.mode == "P" and "transparency" in transposed.info):
                    transposed.convert("RGBA").save(work_input_path, format="PNG")
                else:
                    transposed.convert("RGB").save(work_input_path, format="PNG")
            else:
                work_input_path = input_path

        raw_output_path = tmp_dir / "upscaled.png"
        cmd = [
            str(binary),
            "-i", str(work_input_path),
            "-o", str(raw_output_path),
            "-s", str(ncnn_scale),
            "-m", str(models_dir),
            "-n", model_name,
            "-t", str(tile_size),
            "-f", "png",
        ]
        if gpu_id.lower() != "auto":
            cmd.extend(["-g", gpu_id])

        _raise_if_cancelled(cancel_event, client_socket)
        try:
            returncode, stdout_bytes, stderr_bytes = _run_cancellable_command(
                cmd,
                binary.parent,
                cancel_event=cancel_event,
                client_socket=client_socket,
            )
        except UpscaleCancelledError:
            raise
        except (subprocess.SubprocessError, OSError) as error:
            raise RuntimeError(f"upscayl-bin execution failed: {error}") from error

        if _is_cancelled(cancel_event, client_socket):
            raise UpscaleCancelledError("Image upscaling was cancelled.")

        if returncode != 0:
            detail = (stderr_bytes or stdout_bytes).decode("utf-8", errors="replace").strip()
            raise RuntimeError(detail or f"upscayl-bin exited with code {returncode}")

        if not raw_output_path.is_file() or raw_output_path.stat().st_size <= 0:
            raise RuntimeError("upscayl-bin completed but produced no output image.")

        try:
            with Image.open(raw_output_path) as out_img:
                final_img = out_img
                if out_img.size != (target_width, target_height):
                    final_img = out_img.resize((target_width, target_height), Image.Resampling.LANCZOS)
                _save_final_image(final_img, final_output_path, output_format)
        except BaseException:
            final_output_path.unlink(missing_ok=True)
            raise

    return {
        "imageId": image_id,
        "fileName": file_name,
        "imageUrl": f"/api/upscale/images/{file_name}",
        "modelName": model_name,
        "originalWidth": orig_width,
        "originalHeight": orig_height,
        "width": target_width,
        "height": target_height,
        "scale": scale,
    }
