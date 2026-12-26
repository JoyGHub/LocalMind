from __future__ import annotations

import base64
import html as html_lib
import io
import mimetypes
from pathlib import Path
import re
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit
import uuid

import httpx
from PIL import Image
from pypdf import PdfReader

if __package__ and "." in __package__:
    from ..files import storage as files_storage
    from ..image_gen import storage as image_gen_storage
    from ..network_security import PinnedIPTransport, resolve_and_validate_url
    from ..upscaler import catalog as upscaler_catalog
    from .browser import detect_chromium_browser
    from .cdp import CdpError, render_html_to_pdf_bytes
elif __package__:
    from files import storage as files_storage
    from image_gen import storage as image_gen_storage
    from network_security import PinnedIPTransport, resolve_and_validate_url
    from upscaler import catalog as upscaler_catalog
    from .browser import detect_chromium_browser
    from .cdp import CdpError, render_html_to_pdf_bytes
else:
    from files import storage as files_storage
    from image_gen import storage as image_gen_storage
    from network_security import PinnedIPTransport, resolve_and_validate_url
    from upscaler import catalog as upscaler_catalog
    from browser import detect_chromium_browser
    from cdp import CdpError, render_html_to_pdf_bytes


class PdfGenerationError(ValueError):
    """Raised when PDF generation input is invalid or rendering fails."""


PAGE_SIZE_PRESETS_IN: Dict[str, Tuple[float, float]] = {
    "a4": (8.27, 11.69),
    "letter": (8.5, 11.0),
    "legal": (8.5, 14.0),
    "a3": (11.69, 16.54),
    "a5": (5.83, 8.27),
    "tabloid": (11.0, 17.0),
}

MAX_HTML_CHARS = 1_500_000
MAX_CSS_CHARS = 300_000
MAX_BLANK_PAGES = 100
MAX_EXTERNAL_IMAGES = 20
MAX_EXTERNAL_IMAGE_BYTES = 10 * 1024 * 1024
MAX_DATA_IMAGE_BYTES = 15 * 1024 * 1024
EXTERNAL_IMAGE_TIMEOUT_SECONDS = 10.0

LENGTH_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(mm|cm|in|px|pt)?\s*$", re.IGNORECASE)
IMG_SRC_RE = re.compile(r"""(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2""", re.IGNORECASE | re.DOTALL)
DANGEROUS_TAG_RE = re.compile(
    r"<\s*(script|iframe|object|embed|applet|base|meta|link)\b[^>]*>.*?<\s*/\s*\1\s*>|<\s*(script|iframe|object|embed|applet|base|meta|link)\b[^>]*\/?>",
    re.IGNORECASE | re.DOTALL,
)
EVENT_HANDLER_RE = re.compile(r"""\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)""", re.IGNORECASE)
JS_URL_RE = re.compile(r"""(\b(?:href|src)\s*=\s*["'])\s*javascript:[^"']*(["'])""", re.IGNORECASE)
CSS_IMPORT_RE = re.compile(r"@import\b[^;]*;?", re.IGNORECASE)
CSS_EXTERNAL_URL_RE = re.compile(r"url\(\s*(['\"]?)\s*(?:https?:|//|file:)[^)]*\)", re.IGNORECASE)

# Minimal structural-only helpers (zero opinionated visual theme or colors).
STRUCTURAL_HELPER_CSS = """
.lm-page-break { break-after: page; page-break-after: always; height: 0; }
.lm-blank-page { break-after: page; page-break-after: always; width: 100%; height: 1px; }
.lm-blank-page:last-child { break-after: auto; page-break-after: auto; }
.lm-columns { display: flex; gap: 16px; align-items: flex-start; }
.lm-columns > * { flex: 1 1 0; min-width: 0; }
.lm-callout { border-left: 3px solid currentColor; padding: 8px 12px; margin: 12px 0; break-inside: avoid; }
.lm-callout-title { font-weight: 700; text-transform: uppercase; font-size: 0.8em; letter-spacing: 0.05em; margin-bottom: 4px; }
img { max-width: 100%; height: auto; }
"""


def parse_length_to_inches(value: Any, *, default_unit: str = "mm", min_in: float = 0.0, max_in: float = 60.0) -> float:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        num = float(value)
        unit = default_unit.lower()
    elif isinstance(value, str):
        match = LENGTH_RE.match(value)
        if not match:
            raise PdfGenerationError(f"Invalid length value: {value!r}. Use numbers with mm, cm, in, pt, or px.")
        num = float(match.group(1))
        unit = (match.group(2) or default_unit).lower()
    else:
        raise PdfGenerationError(f"Invalid length value: {value!r}.")

    if unit == "mm":
        inches = num / 25.4
    elif unit == "cm":
        inches = num / 2.54
    elif unit == "in":
        inches = num
    elif unit == "pt":
        inches = num / 72.0
    elif unit == "px":
        inches = num / 96.0
    else:
        raise PdfGenerationError(f"Unsupported length unit: {unit!r}.")

    if inches < min_in or inches > max_in:
        raise PdfGenerationError(f"Length {value!r} is out of allowed bounds ({min_in}in to {max_in}in).")
    return round(inches, 4)


def resolve_page_dimensions(page_size: Any) -> Tuple[float, float]:
    if page_size is None or page_size == "":
        return PAGE_SIZE_PRESETS_IN["a4"]

    if isinstance(page_size, str):
        key = page_size.strip().lower()
        if key in PAGE_SIZE_PRESETS_IN:
            return PAGE_SIZE_PRESETS_IN[key]
        raise PdfGenerationError(
            f"Unknown page_size {page_size!r}. Supported presets: A4, Letter, Legal, A3, A5, Tabloid, or an object {{ width, height }}."
        )

    if isinstance(page_size, dict):
        width = parse_length_to_inches(page_size.get("width"), default_unit="mm", min_in=1.0, max_in=60.0)
        height = parse_length_to_inches(page_size.get("height"), default_unit="mm", min_in=1.0, max_in=60.0)
        return (width, height)

    raise PdfGenerationError("page_size must be a preset name or an object with width and height.")


def resolve_margins(margins: Any, *, default_mm: float = 16.0) -> Tuple[float, float, float, float]:
    default_in = round(default_mm / 25.4, 4)
    if margins is None or margins == "":
        return (default_in, default_in, default_in, default_in)

    if isinstance(margins, (int, float, str)):
        val = parse_length_to_inches(margins, default_unit="mm", min_in=0.0, max_in=10.0)
        return (val, val, val, val)

    if isinstance(margins, dict):
        top = parse_length_to_inches(margins.get("top", default_mm), default_unit="mm", min_in=0.0, max_in=10.0)
        right = parse_length_to_inches(margins.get("right", default_mm), default_unit="mm", min_in=0.0, max_in=10.0)
        bottom = parse_length_to_inches(margins.get("bottom", default_mm), default_unit="mm", min_in=0.0, max_in=10.0)
        left = parse_length_to_inches(margins.get("left", default_mm), default_unit="mm", min_in=0.0, max_in=10.0)
        return (top, right, bottom, left)

    raise PdfGenerationError("margins must be a length (e.g. '15mm', '0') or an object { top, right, bottom, left }.")


def sanitize_display_filename(raw_name: Optional[str]) -> str:
    cleaned = (raw_name or "").strip()
    if not cleaned:
        return "document.pdf"
    cleaned = Path(cleaned).name
    cleaned = re.sub(r"[^\w.\- ]+", "", cleaned).strip()
    cleaned = re.sub(r"\s+", "_", cleaned)
    if not cleaned:
        cleaned = "document"
    if not cleaned.lower().endswith(".pdf"):
        cleaned = f"{cleaned}.pdf"
    return cleaned[:120]


def sanitize_html_fragment(raw_html: str) -> str:
    cleaned = DANGEROUS_TAG_RE.sub("", raw_html)
    cleaned = EVENT_HANDLER_RE.sub("", cleaned)
    cleaned = JS_URL_RE.sub(r"\1#\2", cleaned)
    return cleaned


def sanitize_css(raw_css: str) -> str:
    cleaned = CSS_IMPORT_RE.sub("", raw_css)
    cleaned = CSS_EXTERNAL_URL_RE.sub("none", cleaned)
    cleaned = cleaned.replace("</style", "<\\/style")
    return cleaned


def _encode_image_bytes(raw_bytes: bytes, mime_hint: Optional[str] = None) -> str:
    if len(raw_bytes) > MAX_DATA_IMAGE_BYTES:
        raise ValueError("Image exceeds maximum allowed size.")

    mime = (mime_hint or "").split(";", 1)[0].strip().lower()
    if mime == "image/svg+xml" or raw_bytes.lstrip().startswith((b"<svg", b"<?xml")):
        # Allow SVG images only as data URIs (scripts already blocked by CSP & CDP).
        b64 = base64.b64encode(raw_bytes).decode("ascii")
        return f"data:image/svg+xml;base64,{b64}"

    # Verify raster image via Pillow to ensure valid image bytes & accurate MIME type.
    try:
        with Image.open(io.BytesIO(raw_bytes)) as img:
            fmt = (img.format or "").upper()
    except Exception as exc:
        raise ValueError(f"Invalid image data: {exc}") from exc

    fmt_to_mime = {
        "PNG": "image/png",
        "JPEG": "image/jpeg",
        "JPG": "image/jpeg",
        "WEBP": "image/webp",
        "GIF": "image/gif",
        "BMP": "image/bmp",
    }
    resolved_mime = fmt_to_mime.get(fmt, mime if mime.startswith("image/") else "image/png")
    b64 = base64.b64encode(raw_bytes).decode("ascii")
    return f"data:{resolved_mime};base64,{b64}"


def _resolve_local_server_image(ref_path: str) -> Optional[Tuple[bytes, str]]:
    cleaned = ref_path.strip()
    if "://" in cleaned:
        parsed = urlsplit(cleaned)
        if (parsed.hostname or "").lower() not in {"localhost", "127.0.0.1", "::1"}:
            return None
        cleaned = parsed.path

    target: Optional[Path] = None
    if cleaned.startswith("/api/files/"):
        name = cleaned[len("/api/files/"):]
        if files_storage.SAFE_FILENAME_RE.fullmatch(name):
            base = files_storage.get_files_dir().resolve()
            candidate = (base / name).resolve()
            if candidate.parent == base and candidate.is_file():
                target = candidate
    elif cleaned.startswith(("/api/image-gen/images/", "/api/upscaler/images/", "/api/upscaler/uploads/")):
        name = cleaned.rsplit("/", 1)[-1]
        if files_storage.SAFE_FILENAME_RE.fullmatch(name):
            search_dirs = [
                upscaler_catalog._active_uploads_dir(),
                *image_gen_storage.get_all_generated_images_dirs(),
            ]
            for directory in search_dirs:
                if not directory.is_dir():
                    continue
                base = directory.resolve()
                candidate = (base / name).resolve()
                if candidate.parent == base and candidate.is_file():
                    target = candidate
                    break

    if target is None or not target.is_file():
        return None

    mime, _ = mimetypes.guess_type(str(target))
    return target.read_bytes(), (mime or "image/png")


def _fetch_external_image(url: str) -> Tuple[bytes, str]:
    current_url = url
    max_redirects = 3
    for _ in range(max_redirects + 1):
        target = resolve_and_validate_url(current_url, allow_private_lan=False, allow_loopback=False)
        transport = PinnedIPTransport(pinned_ip=target.pinned_ip, expected_host=target.hostname)
        with httpx.Client(
            transport=transport,
            timeout=EXTERNAL_IMAGE_TIMEOUT_SECONDS,
            follow_redirects=False,
            trust_env=False,
        ) as client:
            with client.stream(
                "GET",
                target.url,
                headers={"User-Agent": "LocalMind-PDF/1.0", "Accept": "image/*,*/*;q=0.8"},
            ) as response:
                if response.status_code in {301, 302, 303, 307, 308}:
                    location = response.headers.get("location")
                    if not location:
                        raise ValueError(f"Redirect without Location header (HTTP {response.status_code})")
                    current_url = str(httpx.URL(target.url).join(location))
                    continue
                if response.status_code >= 400:
                    raise ValueError(f"HTTP {response.status_code}")

                chunks: List[bytes] = []
                total = 0
                for chunk in response.iter_bytes():
                    total += len(chunk)
                    if total > MAX_EXTERNAL_IMAGE_BYTES:
                        raise ValueError("Image exceeds 10 MB limit")
                    chunks.append(chunk)
                content_type = response.headers.get("content-type", "")
                return b"".join(chunks), content_type
    raise ValueError("Too many redirects while fetching image")


def resolve_and_embed_images(
    html_fragment: str,
    image_map: Optional[Dict[str, str]] = None,
) -> Tuple[str, List[str]]:
    """Replace local image refs and public https:// image URLs with embedded data URIs."""
    warnings: List[str] = []
    lookup: Dict[str, str] = {}
    if isinstance(image_map, dict):
        for k, v in image_map.items():
            if isinstance(k, str) and isinstance(v, str) and k.strip() and v.strip():
                lookup[k.strip()] = v.strip()
                lookup[k.strip().lower()] = v.strip()

    external_count = 0

    def _replace(match: re.Match[str]) -> str:
        nonlocal external_count
        prefix, quote, raw_src = match.group(1), match.group(2), match.group(3)
        src = html_lib.unescape(raw_src).strip()
        if not src:
            return match.group(0)

        # Already a data URI
        if src.lower().startswith("data:image/"):
            return match.group(0)

        # Map conversation image ID (e.g. img_1, file_1) to its source
        mapped = lookup.get(src) or lookup.get(src.lower())
        effective_src = mapped if mapped else src

        if effective_src.lower().startswith("data:image/"):
            return f"{prefix}{quote}{effective_src}{quote}"

        # Local backend image/file reference
        if effective_src.startswith(("/api/image-gen/images/", "/api/upscaler/images/", "/api/files/")) or (
            "://" in effective_src and (urlsplit(effective_src).hostname or "").lower() in {"localhost", "127.0.0.1", "::1"}
        ):
            try:
                loaded = _resolve_local_server_image(effective_src)
                if loaded is None:
                    warnings.append(f"Local image not found: {src}")
                    return f"{prefix}{quote}{quote}"
                data_uri = _encode_image_bytes(loaded[0], loaded[1])
                return f"{prefix}{quote}{data_uri}{quote}"
            except Exception as exc:
                warnings.append(f"Failed to embed local image '{src}': {exc}")
                return f"{prefix}{quote}{quote}"

        # Public external http(s) image URL -> SSRF-checked backend fetch
        if effective_src.lower().startswith(("https://", "http://")):
            if external_count >= MAX_EXTERNAL_IMAGES:
                warnings.append(f"Skipped external image '{src}': max {MAX_EXTERNAL_IMAGES} external images reached.")
                return f"{prefix}{quote}{quote}"
            external_count += 1
            try:
                raw_bytes, mime = _fetch_external_image(effective_src)
                data_uri = _encode_image_bytes(raw_bytes, mime)
                return f"{prefix}{quote}{data_uri}{quote}"
            except Exception as exc:
                warnings.append(f"Failed to fetch external image '{src}': {exc}")
                return f"{prefix}{quote}{quote}"

        warnings.append(f"Unsupported image source skipped: {src}")
        return f"{prefix}{quote}{quote}"

    rewritten = IMG_SRC_RE.sub(_replace, html_fragment)
    return rewritten, warnings


def build_html_document(
    *,
    mode: str,
    body_html: str = "",
    css: str = "",
    blank_pages: int = 1,
) -> str:
    if mode == "blank":
        pages = max(1, min(MAX_BLANK_PAGES, int(blank_pages)))
        divs = "".join('<div class="lm-blank-page"></div>' for _ in range(pages))
        body = divs
        user_css = sanitize_css(css) if css else ""
    else:
        body = sanitize_html_fragment(body_html)
        user_css = sanitize_css(css) if css else ""

    csp = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src local: data:;"
    style_blocks = f"<style>{STRUCTURAL_HELPER_CSS}</style>"
    if user_css:
        style_blocks += f"\n<style>{user_css}</style>"

    return (
        "<!DOCTYPE html>\n"
        "<html>\n"
        "<head>\n"
        '  <meta charset="utf-8">\n'
        f'  <meta http-equiv="Content-Security-Policy" content="{csp}">\n'
        f"  {style_blocks}\n"
        "</head>\n"
        "<body>\n"
        f"{body}\n"
        "</body>\n"
        "</html>\n"
    )


def _save_generated_pdf(pdf_bytes: bytes) -> Tuple[str, str]:
    files_storage.ensure_files_dir()
    stored_name = f"pdf_{uuid.uuid4().hex}.pdf"
    target = (files_storage.FILES_DIR / stored_name).resolve()
    if target.parent != files_storage.FILES_DIR.resolve():
        raise PdfGenerationError("Invalid output storage path.")
    target.write_bytes(pdf_bytes)
    return stored_name, f"{files_storage.FILES_ROUTE_PREFIX}{stored_name}"


def generate_pdf(
    *,
    mode: str = "html",
    html: str = "",
    css: str = "",
    pages: int = 1,
    filename: Optional[str] = None,
    page_size: Any = "A4",
    orientation: str = "portrait",
    margins: Any = None,
    print_background: bool = True,
    image_map: Optional[Dict[str, str]] = None,
    browser_path: Optional[str] = None,
    timeout_seconds: float = 30.0,
) -> Dict[str, Any]:
    normalized_mode = (mode or "html").strip().lower()
    if normalized_mode not in {"blank", "html", "markdown"}:
        raise PdfGenerationError(f"Unsupported mode {mode!r}. Expected 'blank', 'markdown', or 'html'.")

    if normalized_mode != "blank":
        if len(html) > MAX_HTML_CHARS:
            raise PdfGenerationError(f"HTML content is too large ({len(html)} chars; max {MAX_HTML_CHARS}).")
    if len(css) > MAX_CSS_CHARS:
        raise PdfGenerationError(f"CSS is too large ({len(css)} chars; max {MAX_CSS_CHARS}).")

    if normalized_mode == "blank":
        try:
            page_count_req = int(pages)
        except (TypeError, ValueError) as exc:
            raise PdfGenerationError("pages must be an integer between 1 and 100.") from exc
        if page_count_req < 1 or page_count_req > MAX_BLANK_PAGES:
            raise PdfGenerationError(f"pages must be between 1 and {MAX_BLANK_PAGES}.")
    else:
        page_count_req = 1

    norm_orientation = (orientation or "portrait").strip().lower()
    if norm_orientation not in {"portrait", "landscape"}:
        raise PdfGenerationError("orientation must be 'portrait' or 'landscape'.")

    paper_w, paper_h = resolve_page_dimensions(page_size)
    default_margin_mm = 0.0 if normalized_mode == "blank" else 16.0
    m_top, m_right, m_bottom, m_left = resolve_margins(margins, default_mm=default_margin_mm)

    browser = detect_chromium_browser(custom_path=browser_path)
    if not browser.available or not browser.executable_path:
        detail = browser.error or "No Chromium browser found."
        hint = f" {browser.install_hint}" if browser.install_hint else ""
        raise PdfGenerationError(f"{detail}{hint}")

    warnings: List[str] = []
    body_html = html
    if normalized_mode != "blank" and body_html:
        body_html, warnings = resolve_and_embed_images(body_html, image_map=image_map)

    full_html = build_html_document(
        mode=normalized_mode,
        body_html=body_html,
        css=css,
        blank_pages=page_count_req,
    )

    try:
        pdf_bytes = render_html_to_pdf_bytes(
            browser.executable_path,
            full_html,
            paper_width_in=paper_w,
            paper_height_in=paper_h,
            landscape=(norm_orientation == "landscape"),
            margin_top_in=m_top,
            margin_bottom_in=m_bottom,
            margin_left_in=m_left,
            margin_right_in=m_right,
            print_background=bool(print_background),
            timeout_seconds=timeout_seconds,
        )
    except CdpError as exc:
        raise PdfGenerationError(str(exc)) from exc

    # Verify PDF validity and extract exact page count via pypdf
    try:
        reader = PdfReader(io.BytesIO(pdf_bytes))
        actual_pages = len(reader.pages)
    except Exception as exc:
        raise PdfGenerationError(f"Generated PDF failed validation: {exc}") from exc

    display_name = sanitize_display_filename(filename)
    stored_name, file_url = _save_generated_pdf(pdf_bytes)

    return {
        "status": "success",
        "fileName": display_name,
        "storedFileName": stored_name,
        "url": file_url,
        "sizeBytes": len(pdf_bytes),
        "pageCount": actual_pages,
        "warnings": warnings,
    }
