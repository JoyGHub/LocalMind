from __future__ import annotations

import hmac
import os
import re
from typing import Mapping, Optional, Tuple
from urllib.parse import urlsplit

LOCAL_ORIGIN_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})
LOCAL_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$"
LOCAL_ORIGIN_PATTERN = re.compile(LOCAL_ORIGIN_REGEX, re.IGNORECASE)

TOKEN_HEADER_NAME = "X-LocalMind-Token"
TOKEN_ENV_VAR = "LOCALMIND_API_TOKEN"

MUTATING_METHODS = frozenset({"POST", "PUT", "DELETE", "PATCH"})
CORS_ALLOWED_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"]
CORS_ALLOWED_HEADERS = ["Content-Type", "X-LocalMind-Token", "X-Ollama-Api-Key"]

# GET routes that may be loaded directly by browser <img>/<audio>/health probes without custom headers.
# They are still protected by Host, Sec-Fetch-Site, Origin, and Referer checks.
_TOKEN_EXEMPT_LOCAL_GET_EXACT = frozenset({"/health"})
_TOKEN_EXEMPT_LOCAL_GET_PREFIXES = (
    "/api/image-gen/images/",
    "/api/upscale/images/",
    "/api/upscale/uploads/",
    "/api/files/",
)


def _get_header(headers: Mapping[str, str], name: str) -> Optional[str]:
    if not headers:
        return None
    direct = headers.get(name)
    if direct is not None:
        return direct
    target = name.lower()
    for key, value in headers.items():
        if isinstance(key, str) and key.lower() == target:
            return value
    return None


def extract_host_hostname(host_header: Optional[str]) -> Optional[str]:
    if not isinstance(host_header, str):
        return None
    raw = host_header.strip()
    if not raw:
        return None
    if any(ch in raw for ch in (" ", "\t", "\r", "\n", "/", "\\", "?", "#", "@")):
        return None
    if raw == "::1":
        return "::1"
    try:
        parsed = urlsplit(f"//{raw}")
    except ValueError:
        return None
    if parsed.path or parsed.query or parsed.fragment or parsed.username is not None or parsed.password is not None:
        return None
    try:
        _ = parsed.port
    except ValueError:
        return None
    hostname = (parsed.hostname or "").lower()
    return hostname or None


def is_allowed_local_origin(origin: Optional[str]) -> bool:
    if not isinstance(origin, str):
        return False
    cleaned = origin.strip()
    if not cleaned or not LOCAL_ORIGIN_PATTERN.fullmatch(cleaned):
        return False
    try:
        parsed = urlsplit(cleaned)
    except ValueError:
        return False
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    if parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        return False
    hostname = (parsed.hostname or "").lower()
    return hostname in LOCAL_ORIGIN_HOSTS


def is_allowed_local_url(url_value: Optional[str]) -> bool:
    if not isinstance(url_value, str):
        return False
    cleaned = url_value.strip()
    if not cleaned:
        return False
    try:
        parsed = urlsplit(cleaned)
    except ValueError:
        return False
    if parsed.scheme.lower() not in {"http", "https"}:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    hostname = (parsed.hostname or "").lower()
    return hostname in LOCAL_ORIGIN_HOSTS


def get_configured_api_token() -> Optional[str]:
    token = os.environ.get(TOKEN_ENV_VAR, "").strip()
    return token or None


def _is_token_exempt_local_get(method: str, path: str) -> bool:
    if method != "GET":
        return False
    normalized = path or ""
    if normalized in _TOKEN_EXEMPT_LOCAL_GET_EXACT:
        return True
    return any(normalized.startswith(prefix) for prefix in _TOKEN_EXEMPT_LOCAL_GET_PREFIXES)


def validate_local_request(
    method: str,
    headers: Mapping[str, str],
    host: Optional[str] = None,
    path: str = "",
) -> Tuple[bool, Optional[str]]:
    """Validate that an HTTP request originates from the local LocalMind app."""
    upper_method = (method or "GET").upper()

    # 1. Host header check (prevents DNS rebinding)
    effective_host = host if host is not None else _get_header(headers, "Host")
    hostname = extract_host_hostname(effective_host)
    if hostname not in LOCAL_ORIGIN_HOSTS:
        return False, "Requests must target a local loopback host."

    # 2. Sec-Fetch-Site check
    sec_fetch_site = (_get_header(headers, "Sec-Fetch-Site") or "").strip().lower()
    if sec_fetch_site == "cross-site":
        return False, "Cross-site requests are not allowed."

    # 3. Origin check (if present, must be a valid local http/https origin)
    origin = _get_header(headers, "Origin")
    has_valid_origin = False
    if origin is not None:
        if not is_allowed_local_origin(origin):
            return False, "Requests are available only to the local application."
        has_valid_origin = True

    # 4. Referer check (if present, must point to a valid local http/https URL)
    referer = _get_header(headers, "Referer")
    if referer is not None and not is_allowed_local_url(referer):
        return False, "Cross-origin referer is not allowed."

    # 5. Allow CORS preflight after Host / Sec-Fetch-Site / Origin checks pass
    if upper_method == "OPTIONS":
        return True, None

    # 6. Optional per-session token check (active whenever LOCALMIND_API_TOKEN is configured)
    configured_token = get_configured_api_token()
    provided_token = (_get_header(headers, TOKEN_HEADER_NAME) or "").strip()
    has_valid_token = bool(configured_token and provided_token and hmac.compare_digest(provided_token, configured_token))

    if configured_token:
        if _is_token_exempt_local_get(upper_method, path):
            if provided_token and not has_valid_token:
                return False, "Invalid session token."
        else:
            if not has_valid_token:
                return False, "Missing or invalid LocalMind session token."

    # 7. Browser-initiated mutating requests must provide a valid local Origin or valid session token
    if upper_method in MUTATING_METHODS:
        sec_fetch_mode = (_get_header(headers, "Sec-Fetch-Mode") or "").strip()
        if sec_fetch_mode and not has_valid_origin and not has_valid_token:
            return False, "A valid local Origin header is required for state-changing requests."

    return True, None


def enforce_flask_local_request():
    """Flask before_request hook enforcing centralized local HTTP security."""
    from flask import jsonify, request

    allowed, reason = validate_local_request(
        method=request.method,
        headers=request.headers,
        host=request.headers.get("Host") or request.host,
        path=request.path,
    )
    if not allowed:
        return jsonify({"error": reason or "Request forbidden."}), 403
    return None
