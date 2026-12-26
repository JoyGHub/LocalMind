"""Proxy helpers for Ollama Cloud account endpoints (/api/balance and /api/usage).

Respects Ollama's 10 req/min rate limit on /api/balance using a 60-second
in-memory TTL cache keyed by the SHA-256 hash of the API key (raw keys are
never stored in the cache or logged).
"""

from __future__ import annotations

import hashlib
import threading
import time
from typing import Any

import httpx

OLLAMA_BALANCE_URL = "https://ollama.com/api/balance"
OLLAMA_USAGE_URL = "https://ollama.com/api/usage"

VALID_USAGE_RANGES = {"24h", "7d", "30d"}
VALID_USAGE_SCOPES = {"self", "team"}

ACCOUNT_CACHE_TTL_SECONDS = 60
HTTP_TIMEOUT_SECONDS = 10.0

_cache_lock = threading.Lock()
_balance_cache: dict[str, tuple[float, dict[str, Any]]] = {}
_usage_cache: dict[str, tuple[float, dict[str, Any]]] = {}


class CloudAccountError(Exception):
  """Raised when an Ollama Cloud account request fails."""

  def __init__(self, message: str, status_code: int = 502):
    super().__init__(message)
    self.status_code = status_code


def _key_hash(api_key: str) -> str:
  return hashlib.sha256(api_key.encode("utf-8")).hexdigest()


def resolve_ollama_api_key(header_key: str | None = None) -> str | None:
  """Return the API key from the X-Ollama-Api-Key request header or backend secret store."""
  if isinstance(header_key, str) and header_key.strip():
    return header_key.strip()
  try:
    if __package__:
      from .secrets_store import get_secret
    else:
      from secrets_store import get_secret
    return get_secret("ollama_cloud_api_key")
  except Exception:
    return None


def clear_account_caches() -> None:
  with _cache_lock:
    _balance_cache.clear()
    _usage_cache.clear()


def _handle_upstream_error(response: httpx.Response, endpoint_name: str) -> None:
  if response.status_code == 401 or response.status_code == 403:
    raise CloudAccountError("Invalid or unauthorized Ollama API key.", status_code=401)
  if response.status_code == 429:
    raise CloudAccountError(
      f"Ollama Cloud {endpoint_name} rate limit reached. Please wait a moment and try again.",
      status_code=429,
    )
  if response.status_code >= 400:
    raise CloudAccountError(
      f"Ollama Cloud {endpoint_name} returned HTTP {response.status_code}.",
      status_code=502,
    )


def get_cloud_balance(
  api_key: str | None,
  force_refresh: bool = False,
  cache_ttl_seconds: int = ACCOUNT_CACHE_TTL_SECONDS,
) -> dict[str, Any]:
  """Fetch account credit balance from https://ollama.com/api/balance."""
  if not api_key or not api_key.strip():
    return {"configured": False, "balance": None, "cacheHit": False}

  key = api_key.strip()
  cache_key = _key_hash(key)
  now = time.time()

  with _cache_lock:
    cached = _balance_cache.get(cache_key)
    if cached and not force_refresh and (now - cached[0]) < cache_ttl_seconds:
      return {"configured": True, "balance": cached[1], "cacheHit": True, "fetchedAtEpoch": cached[0]}

  try:
    with httpx.Client(headers={"User-Agent": "LocalMind/1.0"}) as client:
      response = client.get(
        OLLAMA_BALANCE_URL,
        headers={"Authorization": f"Bearer {key}"},
        timeout=HTTP_TIMEOUT_SECONDS,
      )
  except httpx.HTTPError as error:
    raise CloudAccountError(f"Could not reach Ollama Cloud balance API: {error}", status_code=502) from error

  _handle_upstream_error(response, "balance")

  try:
    data = response.json()
  except ValueError as error:
    raise CloudAccountError("Invalid JSON received from Ollama Cloud balance API.", status_code=502) from error

  if not isinstance(data, dict):
    raise CloudAccountError("Unexpected response shape from Ollama Cloud balance API.", status_code=502)

  fetched_at = time.time()
  with _cache_lock:
    _balance_cache[cache_key] = (fetched_at, data)

  return {"configured": True, "balance": data, "cacheHit": False, "fetchedAtEpoch": fetched_at}


def get_cloud_usage(
  api_key: str | None,
  range_value: str = "24h",
  scope: str = "self",
  force_refresh: bool = False,
  cache_ttl_seconds: int = ACCOUNT_CACHE_TTL_SECONDS,
) -> dict[str, Any]:
  """Fetch account usage breakdown from https://ollama.com/api/usage."""
  if not api_key or not api_key.strip():
    return {"configured": False, "usage": None, "cacheHit": False}

  norm_range = range_value if range_value in VALID_USAGE_RANGES else "24h"
  norm_scope = scope if scope in VALID_USAGE_SCOPES else "self"

  key = api_key.strip()
  cache_key = f"{_key_hash(key)}:{norm_range}:{norm_scope}"
  now = time.time()

  with _cache_lock:
    cached = _usage_cache.get(cache_key)
    if cached and not force_refresh and (now - cached[0]) < cache_ttl_seconds:
      return {"configured": True, "usage": cached[1], "cacheHit": True, "fetchedAtEpoch": cached[0]}

  params: dict[str, str] = {"range": norm_range}
  if norm_scope == "team":
    params["scope"] = "team"

  try:
    with httpx.Client(headers={"User-Agent": "LocalMind/1.0"}) as client:
      response = client.get(
        OLLAMA_USAGE_URL,
        params=params,
        headers={"Authorization": f"Bearer {key}"},
        timeout=HTTP_TIMEOUT_SECONDS,
      )
  except httpx.HTTPError as error:
    raise CloudAccountError(f"Could not reach Ollama Cloud usage API: {error}", status_code=502) from error

  _handle_upstream_error(response, "usage")

  try:
    data = response.json()
  except ValueError as error:
    raise CloudAccountError("Invalid JSON received from Ollama Cloud usage API.", status_code=502) from error

  if not isinstance(data, dict):
    raise CloudAccountError("Unexpected response shape from Ollama Cloud usage API.", status_code=502)

  fetched_at = time.time()
  with _cache_lock:
    _usage_cache[cache_key] = (fetched_at, data)

  return {"configured": True, "usage": data, "cacheHit": False, "fetchedAtEpoch": fetched_at}
