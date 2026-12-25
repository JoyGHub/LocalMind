from __future__ import annotations

import os
import re
import uuid
from pathlib import Path
from typing import Any, Dict, Optional, Tuple


PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_FILES_DIR = PROJECT_ROOT / "data" / "files"
FILES_DIR = DEFAULT_FILES_DIR

SAFE_FILENAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")
FILES_ROUTE_PREFIX = "/api/files/"
LOCAL_ORIGIN_HOSTS = {"localhost", "127.0.0.1", "::1"}

MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
MAX_DATA_BYTES = 50 * 1024 * 1024
MAX_AUDIO_BYTES = 100 * 1024 * 1024
MAX_VIDEO_BYTES = 200 * 1024 * 1024
UPLOAD_CHUNK_BYTES = 1024 * 1024

TEXT_EXTENSIONS = frozenset({
    "txt", "md", "mdx", "csv", "tsv", "json", "jsonl", "ndjson", "xml",
    "yaml", "yml", "toml", "ini", "log", "env", "srt", "vtt",
    "ics", "vcf", "eml", "mbox", "ipynb",
})

CODE_EXTENSIONS = frozenset({
    "js", "ts", "jsx", "tsx", "py", "java", "c", "cpp", "cs",
    "go", "rs", "php", "rb", "sh", "bat", "ps1", "sql",
    "swift", "kt", "html", "htm", "css", "scss", "less",
    "svg", "vue", "svelte",
})

DOCUMENT_EXTENSIONS = frozenset({"pdf", "docx", "odt", "rtf"})
SPREADSHEET_EXTENSIONS = frozenset({"xlsx", "xlsm", "xls", "xlsb", "ods", "parquet", "sqlite", "sqlite3", "db"})
PRESENTATION_EXTENSIONS = frozenset({"pptx", "odp"})
EBOOK_EXTENSIONS = frozenset({"epub"})
ARCHIVE_EXTENSIONS = frozenset({"zip", "tar", "gz", "tgz"})
AUDIO_EXTENSIONS = frozenset({"mp3", "wav", "ogg", "m4a", "flac", "aac", "opus", "wma"})
VIDEO_EXTENSIONS = frozenset({"mp4", "webm", "mov", "mkv", "avi"})

ALLOWED_EXTENSIONS = (
    TEXT_EXTENSIONS
    | CODE_EXTENSIONS
    | DOCUMENT_EXTENSIONS
    | SPREADSHEET_EXTENSIONS
    | PRESENTATION_EXTENSIONS
    | EBOOK_EXTENSIONS
    | ARCHIVE_EXTENSIONS
    | AUDIO_EXTENSIONS
    | VIDEO_EXTENSIONS
)

EXTENSION_MIME_FALLBACKS: Dict[str, str] = {
    "txt": "text/plain",
    "md": "text/markdown",
    "mdx": "text/markdown",
    "csv": "text/csv",
    "tsv": "text/tab-separated-values",
    "json": "application/json",
    "jsonl": "application/x-ndjson",
    "ndjson": "application/x-ndjson",
    "xml": "application/xml",
    "yaml": "application/yaml",
    "yml": "application/yaml",
    "toml": "application/toml",
    "ini": "text/plain",
    "log": "text/plain",
    "env": "text/plain",
    "srt": "application/x-subrip",
    "vtt": "text/vtt",
    "ics": "text/calendar",
    "vcf": "text/vcard",
    "eml": "message/rfc822",
    "mbox": "application/mbox",
    "ipynb": "application/x-ipynb+json",
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "odt": "application/vnd.oasis.opendocument.text",
    "rtf": "application/rtf",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
    "xls": "application/vnd.ms-excel",
    "xlsb": "application/vnd.ms-excel.sheet.binary.macroEnabled.12",
    "ods": "application/vnd.oasis.opendocument.spreadsheet",
    "parquet": "application/vnd.apache.parquet",
    "sqlite": "application/vnd.sqlite3",
    "sqlite3": "application/vnd.sqlite3",
    "db": "application/vnd.sqlite3",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "odp": "application/vnd.oasis.opendocument.presentation",
    "epub": "application/epub+zip",
    "zip": "application/zip",
    "tar": "application/x-tar",
    "gz": "application/gzip",
    "tgz": "application/gzip",
    "mp3": "audio/mpeg",
    "wav": "audio/wav",
    "ogg": "audio/ogg",
    "m4a": "audio/mp4",
    "flac": "audio/flac",
    "aac": "audio/aac",
    "opus": "audio/opus",
    "wma": "audio/x-ms-wma",
    "mp4": "video/mp4",
    "webm": "video/webm",
    "mov": "video/quicktime",
    "mkv": "video/x-matroska",
    "avi": "video/x-msvideo",
    "html": "text/html",
    "htm": "text/html",
    "css": "text/css",
    "svg": "image/svg+xml",
    "js": "text/javascript",
    "ts": "text/typescript",
    "py": "text/x-python",
}


def get_files_dir() -> Path:
    return FILES_DIR


def ensure_files_dir() -> Path:
    directory = get_files_dir()
    directory.mkdir(parents=True, exist_ok=True)
    gitignore = directory / ".gitignore"
    if not gitignore.exists():
        try:
            gitignore.write_text(
                "# Local staged user files must never be committed or pushed to GitHub.\n*\n",
                encoding="utf-8",
            )
        except OSError:
            pass
    return directory


def get_file_extension(filename: str) -> str:
    cleaned = str(filename or "").strip()
    if "." not in cleaned:
        return ""
    return cleaned.rsplit(".", 1)[-1].strip().lower()


def get_file_category(extension: str) -> str:
    ext = extension.lower()
    if ext in DOCUMENT_EXTENSIONS:
        return "document"
    if ext in SPREADSHEET_EXTENSIONS:
        return "spreadsheet"
    if ext in PRESENTATION_EXTENSIONS:
        return "presentation"
    if ext in EBOOK_EXTENSIONS:
        return "ebook"
    if ext in ARCHIVE_EXTENSIONS:
        return "archive"
    if ext in AUDIO_EXTENSIONS:
        return "audio"
    if ext in VIDEO_EXTENSIONS:
        return "video"
    if ext in CODE_EXTENSIONS:
        return "code"
    return "text"


def get_max_bytes_for_extension(extension: str) -> int:
    ext = extension.lower()
    if ext in VIDEO_EXTENSIONS:
        return MAX_VIDEO_BYTES
    if ext in AUDIO_EXTENSIONS:
        return MAX_AUDIO_BYTES
    if ext in SPREADSHEET_EXTENSIONS or ext in ARCHIVE_EXTENSIONS:
        return MAX_DATA_BYTES
    return MAX_DOCUMENT_BYTES


def sanitize_original_name(raw_name: str, fallback_ext: str) -> str:
    cleaned = os.path.basename(str(raw_name or "").replace("\\", "/")).strip()
    cleaned = re.sub(r"[\x00-\x1f\x7f]+", "", cleaned)
    if not cleaned or cleaned in {".", ".."}:
        return f"file.{fallback_ext}" if fallback_ext else "file"
    return cleaned[:255]


def extract_safe_filename(raw_ref: str, allow_bare_prefix: bool = False) -> str:
    cleaned = str(raw_ref or "").strip()
    if not cleaned:
        raise ValueError("Invalid file reference.")

    if allow_bare_prefix and cleaned.startswith(FILES_ROUTE_PREFIX):
        cleaned = cleaned[len(FILES_ROUTE_PREFIX):]

    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError("Invalid file name.")
    if cleaned in {".", ".."} or not SAFE_FILENAME_RE.fullmatch(cleaned):
        raise ValueError("Invalid file name.")

    ext = get_file_extension(cleaned)
    if not ext or ext not in ALLOWED_EXTENSIONS:
        raise ValueError("Unsupported file type.")

    return cleaned


def resolve_staged_file_path(file_ref: str) -> Path:
    safe_name = extract_safe_filename(file_ref, allow_bare_prefix=True)
    base_dir = get_files_dir().resolve()
    target = (base_dir / safe_name).resolve()
    if target.parent != base_dir or not target.is_file():
        raise FileNotFoundError("Staged file not found.")
    return target


def _infer_mime_type(extension: str, provided_mime: Optional[str]) -> str:
    candidate = str(provided_mime or "").split(";", 1)[0].strip().lower()
    if candidate and "/" in candidate and candidate != "application/octet-stream":
        return candidate
    return EXTENSION_MIME_FALLBACKS.get(extension, "application/octet-stream")


def _count_text_lines(raw_bytes: bytes) -> int:
    if not raw_bytes:
        return 0
    return raw_bytes.count(b"\n") + (0 if raw_bytes.endswith(b"\n") else 1)


def validate_upload_metadata(original_name: str) -> Tuple[str, str, int]:
    safe_original = sanitize_original_name(original_name, "")
    ext = get_file_extension(safe_original)
    if not ext or ext not in ALLOWED_EXTENSIONS:
        shown = f".{ext}" if ext else "files without an extension"
        raise ValueError(f"Unsupported file type: {shown}.")
    return safe_original, ext, get_max_bytes_for_extension(ext)


def save_staged_file_stream(
    stream: Any,
    original_name: str,
    mime_type: Optional[str] = None,
) -> Dict[str, Any]:
    safe_original, ext, max_bytes = validate_upload_metadata(original_name)
    directory = ensure_files_dir()
    file_id = uuid.uuid4().hex
    stored_name = f"{file_id}.{ext}"
    tmp_path = directory / f".{stored_name}.tmp"
    final_path = directory / stored_name

    size_bytes = 0
    category = get_file_category(ext)
    newline_count = 0
    last_byte = b""

    try:
        with tmp_path.open("wb") as handle:
            while True:
                chunk = stream.read(UPLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                size_bytes += len(chunk)
                if size_bytes > max_bytes:
                    max_mb = max_bytes // (1024 * 1024)
                    raise ValueError(f'"{safe_original}" exceeds the {max_mb} MB size limit.')
                handle.write(chunk)
                if category in {"text", "code"}:
                    newline_count += chunk.count(b"\n")
                    last_byte = chunk[-1:]
        if size_bytes == 0:
            raise ValueError(f'"{safe_original}" is empty and cannot be uploaded.')
        os.replace(tmp_path, final_path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass

    result: Dict[str, Any] = {
        "fileId": file_id,
        "fileName": stored_name,
        "originalName": safe_original,
        "fileUrl": f"{FILES_ROUTE_PREFIX}{stored_name}",
        "extension": ext,
        "mimeType": _infer_mime_type(ext, mime_type),
        "category": category,
        "sizeBytes": size_bytes,
    }
    if category in {"text", "code"}:
        result["lineCount"] = newline_count + (0 if last_byte == b"\n" else 1)
    return result


def save_staged_file_bytes(
    raw_bytes: bytes,
    original_name: str,
    mime_type: Optional[str] = None,
) -> Dict[str, Any]:
    safe_original, ext, max_bytes = validate_upload_metadata(original_name)
    if not raw_bytes:
        raise ValueError(f'"{safe_original}" is empty and cannot be uploaded.')
    if len(raw_bytes) > max_bytes:
        max_mb = max_bytes // (1024 * 1024)
        raise ValueError(f'"{safe_original}" exceeds the {max_mb} MB size limit.')

    directory = ensure_files_dir()
    file_id = uuid.uuid4().hex
    stored_name = f"{file_id}.{ext}"
    tmp_path = directory / f".{stored_name}.tmp"
    final_path = directory / stored_name

    try:
        tmp_path.write_bytes(raw_bytes)
        os.replace(tmp_path, final_path)
    finally:
        if tmp_path.exists():
            try:
                tmp_path.unlink()
            except OSError:
                pass

    category = get_file_category(ext)
    result: Dict[str, Any] = {
        "fileId": file_id,
        "fileName": stored_name,
        "originalName": safe_original,
        "fileUrl": f"{FILES_ROUTE_PREFIX}{stored_name}",
        "extension": ext,
        "mimeType": _infer_mime_type(ext, mime_type),
        "category": category,
        "sizeBytes": len(raw_bytes),
    }
    if category in {"text", "code"}:
        result["lineCount"] = _count_text_lines(raw_bytes)
    return result


def delete_staged_file(file_ref: str) -> bool:
    safe_name = extract_safe_filename(file_ref, allow_bare_prefix=True)
    directory = get_files_dir()
    if not directory.is_dir():
        return False
    base_dir = directory.resolve()
    target = (base_dir / safe_name).resolve()
    if target.parent == base_dir and target.is_file():
        target.unlink()
        return True
    return False
