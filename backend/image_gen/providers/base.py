from __future__ import annotations

import base64
import binascii
import math
import re
import threading
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Protocol, Tuple
from urllib.parse import urljoin

import httpx

from backend.core.network_security import PinnedIPTransport, resolve_and_validate_url

MAX_OUTPUT_IMAGE_BYTES = 25 * 1024 * 1024
MAX_REDIRECTS = 3
DEFAULT_HTTP_TIMEOUT = httpx.Timeout(120.0, connect=15.0)
QUICK_HTTP_TIMEOUT = httpx.Timeout(15.0, connect=10.0)
MODEL_ID_SAFE_RE = re.compile(r"^[A-Za-z0-9._-]+$")

ALLOWED_OUTPUT_MIMES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
}

EXT_TO_MIME = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".bmp": "image/bmp",
}


class GenerationCancelledError(RuntimeError):
    """Raised when an image generation request is cancelled."""


@dataclass
class ImageGenInput:
    prompt: str
    model_id: str
    negative_prompt: Optional[str] = None
    width: Optional[int] = None
    height: Optional[int] = None
    aspect_ratio: Optional[str] = None
    input_images: List[Tuple[bytes, str, Optional[Tuple[int, int]]]] = field(default_factory=list)
    strength: Optional[float] = None
    edit_mode: str = "auto"
    steps: Optional[int] = None
    cfg_scale: Optional[float] = None
    seed: Optional[int] = None
    extra: Dict[str, Any] = field(default_factory=dict)


@dataclass
class ImageGenOutput:
    image_bytes: bytes
    mime_type: str
    model_id: str
    model_name: str
    mode: str  # "txt2img" | "img2img" | "ref_edit"
    width: Optional[int] = None
    height: Optional[int] = None
    seed: Optional[int] = None
    steps: Optional[int] = None
    strength: Optional[float] = None
    cost_usd: Optional[float] = None


class ImageGenProvider(Protocol):
    id: str
    name: str
    is_local: bool
    supports_ref_edit: bool
    secret_key: Optional[str]
    default_model: str

    def generate(self, req: ImageGenInput, cancel_event: Optional[threading.Event] = None) -> ImageGenOutput: ...
    def list_models(self, refresh: bool = False) -> List[Dict[str, Any]]: ...
    def test_connection(self, api_key_override: Optional[str] = None) -> Dict[str, Any]: ...


def raise_if_cancelled(cancel_event: Optional[threading.Event]) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise GenerationCancelledError("Image generation was cancelled.")


def redact_secret(text: str, secret: Optional[str]) -> str:
    cleaned = text or ""
    if secret and len(secret) >= 4:
        cleaned = cleaned.replace(secret, "[REDACTED]")
    return cleaned


def extract_http_error(response: httpx.Response, secret: Optional[str] = None, max_len: int = 320) -> str:
    detail = ""
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict):
                detail = str(err.get("message") or err.get("error") or err.get("status") or "").strip()
            elif isinstance(err, str):
                detail = err.strip()
            if not detail:
                detail = str(payload.get("message") or "").strip()
    except Exception:
        pass
    if not detail:
        try:
            detail = response.text.strip()
        except Exception:
            detail = ""
    detail = redact_secret(detail, secret)
    if len(detail) > max_len:
        detail = detail[: max_len - 3].rstrip() + "..."
    if detail:
        return f"HTTP {response.status_code}: {detail}"
    return f"HTTP {response.status_code}"


def make_http_client(timeout: httpx.Timeout = DEFAULT_HTTP_TIMEOUT) -> httpx.Client:
    return httpx.Client(trust_env=False, follow_redirects=False, timeout=timeout)


def run_cancellable_http(
    request_fn: Callable[[httpx.Client], Any],
    *,
    cancel_event: Optional[threading.Event] = None,
    timeout: httpx.Timeout = DEFAULT_HTTP_TIMEOUT,
) -> Any:
    raise_if_cancelled(cancel_event)
    if cancel_event is None:
        with make_http_client(timeout=timeout) as client:
            return request_fn(client)

    client = make_http_client(timeout=timeout)
    done = threading.Event()
    outcome: Dict[str, Any] = {}

    def _worker() -> None:
        try:
            outcome["value"] = request_fn(client)
        except BaseException as exc:  # pragma: no cover - propagated to caller
            outcome["error"] = exc
        finally:
            try:
                client.close()
            except Exception:
                pass
            done.set()

    thread = threading.Thread(target=_worker, daemon=True)
    thread.start()

    cancelled = False
    while not done.is_set():
        if cancel_event.is_set():
            cancelled = True
            try:
                client.close()
            except Exception:
                pass
            break
        done.wait(timeout=0.05)

    thread.join(timeout=2.0)
    if cancelled or cancel_event.is_set():
        raise GenerationCancelledError("Image generation was cancelled.")
    if "error" in outcome:
        raise outcome["error"]
    return outcome.get("value")


def decode_base64_image(raw_value: str) -> Tuple[bytes, str]:
    cleaned = str(raw_value or "").strip()
    if not cleaned:
        raise ValueError("Provider returned empty image data.")

    mime_hint = "image/png"
    b64_payload = cleaned
    if cleaned.startswith("data:"):
        header, sep, data_part = cleaned.partition(",")
        if not sep or ";base64" not in header.lower():
            raise ValueError("Provider returned an unsupported image data URI.")
        parsed_mime = header[5:].split(";", 1)[0].strip().lower()
        if parsed_mime.startswith("image/"):
            mime_hint = parsed_mime
        b64_payload = data_part

    compact = re.sub(r"\s+", "", b64_payload)
    if not compact:
        raise ValueError("Provider returned empty base64 image data.")
    if len(compact) > (MAX_OUTPUT_IMAGE_BYTES * 4 // 3) + 32:
        raise ValueError("Generated image exceeds the 25 MB size limit.")

    try:
        raw_bytes = base64.b64decode(compact, validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError(f"Provider returned invalid base64 image data: {exc}") from exc

    if not raw_bytes or len(raw_bytes) > MAX_OUTPUT_IMAGE_BYTES:
        raise ValueError("Generated image is empty or exceeds the 25 MB size limit.")

    detected_mime = detect_image_mime(raw_bytes) or mime_hint
    if detected_mime == "image/jpg":
        detected_mime = "image/jpeg"
    if detected_mime not in ALLOWED_OUTPUT_MIMES:
        detected_mime = "image/png"
    return raw_bytes, detected_mime


def detect_image_mime(raw: bytes) -> Optional[str]:
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8"):
        return "image/jpeg"
    if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP":
        return "image/webp"
    if raw.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif"
    if raw.startswith(b"BM"):
        return "image/bmp"
    return None


def download_safe_image_url(
    url: str,
    *,
    max_bytes: int = MAX_OUTPUT_IMAGE_BYTES,
    cancel_event: Optional[threading.Event] = None,
) -> Tuple[bytes, str]:
    """Download a remote image URL with SSRF protection, pinned DNS, and size capping."""
    current_url = str(url or "").strip()
    if not current_url:
        raise ValueError("Provider returned an empty image URL.")

    for _hop in range(MAX_REDIRECTS + 1):
        raise_if_cancelled(cancel_event)
        target = resolve_and_validate_url(
            current_url,
            allow_private_lan=False,
            allow_loopback=False,
        )
        transport = PinnedIPTransport(pinned_ip=target.pinned_ip, expected_host=target.hostname, verify=True)

        def _fetch() -> Tuple[Optional[str], Optional[bytes], str]:
            with httpx.Client(
                transport=transport,
                follow_redirects=False,
                trust_env=False,
                timeout=DEFAULT_HTTP_TIMEOUT,
            ) as client:
                with client.stream(
                    "GET",
                    target.url,
                    headers={"Accept": "image/*"},
                ) as response:
                    if response.status_code in (301, 302, 303, 307, 308):
                        location = response.headers.get("location")
                        if not location:
                            raise RuntimeError("Image URL redirect missing Location header.")
                        return urljoin(target.url, location), None, ""
                    if response.status_code >= 400:
                        raise RuntimeError(f"Failed to download generated image ({extract_http_error(response)}).")
                    chunks: List[bytes] = []
                    total = 0
                    for chunk in response.iter_bytes(chunk_size=65536):
                        raise_if_cancelled(cancel_event)
                        total += len(chunk)
                        if total > max_bytes:
                            raise ValueError("Downloaded generated image exceeds the 25 MB size limit.")
                        chunks.append(chunk)
                    content_type = (response.headers.get("content-type") or "").split(";", 1)[0].strip().lower()
                    return None, b"".join(chunks), content_type

        redirect_url, raw_bytes, content_type = _fetch()
        if redirect_url is not None:
            current_url = redirect_url
            continue
        if not raw_bytes:
            raise RuntimeError("Downloaded generated image was empty.")
        mime = detect_image_mime(raw_bytes) or (content_type if content_type in ALLOWED_OUTPUT_MIMES else "image/png")
        return raw_bytes, mime

    raise RuntimeError("Image URL exceeded maximum redirect limit.")


def parse_positive_cost_usd(raw: Any) -> Optional[float]:
    if raw is None or isinstance(raw, bool):
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(val) or val < 0:
        return None
    return val


def normalize_aspect_ratio(
    explicit_ratio: Optional[str],
    width: Optional[int],
    height: Optional[int],
    *,
    allowed: Tuple[str, ...],
) -> Optional[str]:
    if explicit_ratio:
        cleaned = str(explicit_ratio).strip()
        if cleaned in allowed:
            return cleaned
    if width and height and width > 0 and height > 0:
        ratio = width / height
        best_label: Optional[str] = None
        best_diff = float("inf")
        for candidate in allowed:
            if ":" not in candidate:
                continue
            parts = candidate.split(":", 1)
            try:
                cand_ratio = float(parts[0]) / float(parts[1])
            except (ValueError, ZeroDivisionError):
                continue
            diff = abs(ratio - cand_ratio)
            if diff < best_diff:
                best_diff = diff
                best_label = candidate
        if best_label and best_diff <= 0.12:
            return best_label
    return None
