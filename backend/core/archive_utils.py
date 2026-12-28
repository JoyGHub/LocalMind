from __future__ import annotations

import hashlib
import hmac
import json
import os
import platform
import re
import stat
import urllib.request
import zipfile
from pathlib import Path
from typing import Any, Callable, Dict, Optional
from urllib.parse import urlsplit

CHECKSUMS_PATH = Path(__file__).resolve().parent / "checksums.json"

ALLOWED_DOWNLOAD_EXACT_HOSTS = frozenset({
    "github.com",
    "api.github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "raw.githubusercontent.com",
    "huggingface.co",
    "cdn-lfs.hf.co",
    "cdn-lfs-us-1.hf.co",
    "cdn-lfs-eu-1.hf.co",
})

ALLOWED_DOWNLOAD_HOST_SUFFIXES = (
    ".githubusercontent.com",
    ".huggingface.co",
    ".hf.co",
)

SAFE_ASSET_FILENAME_PATTERN = re.compile(r"[A-Za-z0-9._-]+")
WINDOWS_DRIVE_PREFIX_PATTERN = re.compile(r"^[A-Za-z]:")

DEFAULT_MAX_ZIP_ENTRIES = 2000
DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024  # 2 GB
DEFAULT_MAX_ZIP_COMPRESSION_RATIO = 100.0
COMPRESSION_RATIO_CHECK_THRESHOLD_BYTES = 1024 * 1024  # 1 MB


def load_checksums_manifest() -> Dict[str, Any]:
    with CHECKSUMS_PATH.open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    if not isinstance(data, dict):
        raise RuntimeError("Invalid checksums.json manifest.")
    return data


def get_expected_asset_sha256(section: str, asset_name: str) -> Optional[str]:
    manifest = load_checksums_manifest()
    sec = manifest.get(section)
    if not isinstance(sec, dict):
        return None
    assets = sec.get("assets")
    if not isinstance(assets, dict):
        return None
    digest = assets.get(asset_name)
    return normalize_sha256(digest) if isinstance(digest, str) else None


def get_catalog_file_sha256(url: str, filename: str = "") -> Optional[str]:
    manifest = load_checksums_manifest()
    files = manifest.get("catalog_files")
    if not isinstance(files, dict):
        return None
    for key in (url, filename):
        if key and isinstance(files.get(key), str):
            return normalize_sha256(files[key])
    return None


def normalize_sha256(raw_digest: str) -> str:
    cleaned = raw_digest.strip().lower()
    if cleaned.startswith("sha256:"):
        cleaned = cleaned[len("sha256:"):]
    if not re.fullmatch(r"[0-9a-f]{64}", cleaned):
        raise ValueError(f"Invalid SHA-256 digest format: {raw_digest!r}")
    return cleaned


def validate_asset_filename(filename: Any) -> str:
    if not isinstance(filename, str):
        raise ValueError("Invalid asset filename.")
    cleaned = filename.strip()
    if (
        not cleaned
        or cleaned in {".", ".."}
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or not SAFE_ASSET_FILENAME_PATTERN.fullmatch(cleaned)
    ):
        raise ValueError(f"Unsafe asset filename: {filename!r}")
    return cleaned


def is_allowed_download_host(hostname: Optional[str]) -> bool:
    if not hostname:
        return False
    host = hostname.strip().lower()
    if host in ALLOWED_DOWNLOAD_EXACT_HOSTS:
        return True
    return any(host.endswith(suffix) and len(host) > len(suffix) for suffix in ALLOWED_DOWNLOAD_HOST_SUFFIXES)


def validate_download_url(url: Any) -> str:
    if not isinstance(url, str) or not url.strip():
        raise ValueError("Download URL must be a non-empty string.")
    cleaned = url.strip()
    parsed = urlsplit(cleaned)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"Download URL must use HTTPS: {cleaned!r}")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Download URL must not embed credentials.")
    if not is_allowed_download_host(parsed.hostname):
        raise ValueError(f"Download host is not in the trusted allowlist: {parsed.hostname!r}")
    return cleaned


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_download_url(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def open_safe_url(url: str, headers: Optional[Dict[str, str]] = None, timeout: int = 60):
    safe_url = validate_download_url(url)
    req_headers = {"User-Agent": "LocalMind"}
    if headers:
        req_headers.update(headers)
    request = urllib.request.Request(safe_url, headers=req_headers)
    opener = urllib.request.build_opener(_SafeRedirectHandler())
    return opener.open(request, timeout=timeout)


def download_verified_file(
    url: str,
    target_path: Path,
    *,
    expected_sha256: Optional[str] = None,
    require_sha256: bool = False,
    chunk_size: int = 1024 * 256,
    timeout: int = 60,
    headers: Optional[Dict[str, str]] = None,
    on_chunk: Optional[Callable[[int, int], None]] = None,
    open_fn: Optional[Callable[..., Any]] = None,
) -> Path:
    """Download a remote file to a `.part` file, verifying SHA-256 before moving into place."""
    safe_url = validate_download_url(url)
    expected = normalize_sha256(expected_sha256) if expected_sha256 else None
    if require_sha256 and not expected:
        raise RuntimeError(f"Missing pinned SHA-256 checksum for {target_path.name}.")

    target_path.parent.mkdir(parents=True, exist_ok=True)
    part_path = target_path.with_name(target_path.name + ".part")
    part_path.unlink(missing_ok=True)

    hasher = hashlib.sha256()
    downloaded = 0
    total_bytes = 0

    try:
        if open_fn is not None:
            req_headers = {"User-Agent": "LocalMind"}
            if headers:
                req_headers.update(headers)
            response_cm = open_fn(urllib.request.Request(safe_url, headers=req_headers), timeout=timeout)
        else:
            response_cm = open_safe_url(safe_url, headers=headers, timeout=timeout)

        with response_cm as response, part_path.open("wb") as handle:
            resp_url = getattr(response, "geturl", lambda: None)()
            if isinstance(resp_url, str) and resp_url:
                validate_download_url(resp_url)

            content_length = response.headers.get("Content-Length") if hasattr(response, "headers") and response.headers else None
            if content_length:
                try:
                    total_bytes = int(content_length)
                except ValueError:
                    total_bytes = 0

            while True:
                chunk = response.read(chunk_size)
                if not chunk:
                    break
                handle.write(chunk)
                hasher.update(chunk)
                downloaded += len(chunk)
                if on_chunk is not None:
                    on_chunk(downloaded, total_bytes)

        if downloaded <= 0:
            raise RuntimeError(f"Downloaded file is empty: {target_path.name}")

        actual_digest = hasher.hexdigest().lower()
        if expected and not hmac.compare_digest(actual_digest, expected):
            raise RuntimeError(
                f"SHA-256 verification failed for {target_path.name}: "
                f"expected {expected}, got {actual_digest}."
            )

        os.replace(part_path, target_path)
        return target_path
    except Exception:
        try:
            part_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def _validate_zip_member_path(member_name: str, destination_resolved: Path) -> Path:
    if not member_name or "\x00" in member_name:
        raise RuntimeError("Release archive contains an invalid file path.")

    normalized = member_name.replace("\\", "/")
    if normalized.startswith("/") or WINDOWS_DRIVE_PREFIX_PATTERN.match(normalized):
        raise RuntimeError("Release archive contains an absolute or drive-prefixed file path.")

    parts = [part for part in normalized.split("/") if part not in {"", "."}]
    if any(part == ".." for part in parts):
        raise RuntimeError("Release archive contains a path traversal segment.")

    target = (destination_resolved / Path(*parts)).resolve() if parts else destination_resolved
    if target != destination_resolved and destination_resolved not in target.parents:
        raise RuntimeError("Release archive contains an unsafe file path.")
    return target


def safe_extract_zip(
    zip_path: Path,
    destination: Path,
    *,
    max_entries: int = DEFAULT_MAX_ZIP_ENTRIES,
    max_uncompressed_bytes: int = DEFAULT_MAX_ZIP_UNCOMPRESSED_BYTES,
    max_compression_ratio: float = DEFAULT_MAX_ZIP_COMPRESSION_RATIO,
) -> None:
    """Safely extract a zip archive with zip-slip, symlink, and zip-bomb protections."""
    destination.mkdir(parents=True, exist_ok=True)
    destination_resolved = destination.resolve()
    is_posix = platform.system().lower() in {"darwin", "linux"}

    with zipfile.ZipFile(zip_path, "r") as archive:
        members = archive.infolist()
        if len(members) > max_entries:
            raise RuntimeError(
                f"Release archive contains too many entries ({len(members)} > {max_entries})."
            )

        declared_total = 0
        for member in members:
            unix_mode = member.external_attr >> 16
            if stat.S_ISLNK(unix_mode):
                raise RuntimeError(f"Release archive contains a disallowed symbolic link: {member.filename}")
            if unix_mode and not member.is_dir():
                file_type = stat.S_IFMT(unix_mode)
                if file_type not in {0, stat.S_IFREG}:
                    raise RuntimeError(f"Release archive contains a disallowed special file: {member.filename}")

            _validate_zip_member_path(member.filename, destination_resolved)

            if not member.is_dir():
                if member.file_size < 0:
                    raise RuntimeError("Release archive contains a negative file size.")
                declared_total += member.file_size
                if declared_total > max_uncompressed_bytes:
                    raise RuntimeError("Release archive exceeds maximum allowed uncompressed size.")
                if member.file_size > COMPRESSION_RATIO_CHECK_THRESHOLD_BYTES:
                    compressed = max(1, member.compress_size)
                    ratio = member.file_size / compressed
                    if ratio > max_compression_ratio:
                        raise RuntimeError(
                            f"Release archive failed zip-bomb ratio check for {member.filename} ({ratio:.1f}:1)."
                        )

        extracted_total = 0
        for member in members:
            target = _validate_zip_member_path(member.filename, destination_resolved)
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue

            target.parent.mkdir(parents=True, exist_ok=True)
            # Re-verify parent chain does not traverse through any symlink
            for parent in [target.parent, *target.parent.parents]:
                if parent == destination_resolved:
                    break
                if parent.is_symlink():
                    raise RuntimeError("Release archive attempted to extract through a symlink directory.")
            if target.exists() and target.is_symlink():
                raise RuntimeError("Release archive attempted to overwrite a symlink.")

            member_written = 0
            with archive.open(member, "r") as src, target.open("wb") as dst:
                while True:
                    chunk = src.read(65536)
                    if not chunk:
                        break
                    extracted_total += len(chunk)
                    member_written += len(chunk)
                    if extracted_total > max_uncompressed_bytes:
                        raise RuntimeError("Release archive exceeded maximum uncompressed extraction limit.")
                    if member_written > COMPRESSION_RATIO_CHECK_THRESHOLD_BYTES:
                        compressed = max(1, member.compress_size)
                        if (member_written / compressed) > max_compression_ratio:
                            raise RuntimeError(f"Release archive failed streaming zip-bomb ratio check for {member.filename}.")
                    dst.write(chunk)

            if is_posix:
                unix_mode = (member.external_attr >> 16) & 0o777
                safe_mode = 0o755 if (unix_mode & 0o111) else 0o644
                try:
                    os.chmod(target, safe_mode)
                except OSError:
                    pass
