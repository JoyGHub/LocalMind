"""Secure local secret storage backed by OS keyring with 0o600 file fallback.

Stores API keys server-side so raw secrets never need to be persisted in
browser localStorage or returned back to frontend JavaScript.
"""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import threading
from typing import Any, Dict, Optional

logger = logging.getLogger(__name__)

SERVICE_NAME = "LocalMind"
PROJECT_ROOT = Path(__file__).resolve().parents[2]
SECRETS_FILE = PROJECT_ROOT / "data" / "secrets.json"

ALLOWED_SECRET_KEYS = frozenset({
  "ollama_cloud_api_key",
  "serpapi_api_key",
  "web_search_tavily",
  "web_search_brave",
  "web_search_serper",
  "web_search_searxng",
  "image_gen_openrouter_api_key",
  "image_gen_openai_api_key",
  "image_gen_gemini_api_key",
  "printing_thingiverse_api_key",
})

_LOCK = threading.RLock()


def validate_secret_key(key: str) -> str:
  if not isinstance(key, str) or key not in ALLOWED_SECRET_KEYS:
    raise ValueError(f"Unknown secret key: {key!r}")
  return key


def mask_secret_status(value: Optional[str]) -> Dict[str, Any]:
  cleaned = value.strip() if isinstance(value, str) else ""
  if not cleaned:
    return {"configured": False, "last4": ""}
  last4 = cleaned[-4:] if len(cleaned) >= 4 else ""
  return {"configured": True, "last4": last4}


def _try_keyring():
  try:
    import keyring  # type: ignore
    from keyring.backends import fail as fail_backend  # type: ignore

    backend = keyring.get_keyring()
    if isinstance(backend, fail_backend.Keyring):
      return None
    return keyring
  except Exception:
    return None


def _ensure_data_gitignore() -> None:
  try:
    data_dir = SECRETS_FILE.parent
    data_dir.mkdir(parents=True, exist_ok=True)
    gitignore = data_dir / ".gitignore"
    if not gitignore.exists():
      gitignore.write_text(
        "# Local user data, secrets, generated/edited/upscaled images, and uploads must never be committed or pushed.\n*\n",
        encoding="utf-8",
      )
  except OSError:
    pass


def _read_fallback_file() -> Dict[str, str]:
  if not SECRETS_FILE.is_file():
    return {}
  try:
    raw = json.loads(SECRETS_FILE.read_text(encoding="utf-8"))
  except (OSError, json.JSONDecodeError):
    return {}
  if not isinstance(raw, dict):
    return {}
  return {
    k: v.strip()
    for k, v in raw.items()
    if k in ALLOWED_SECRET_KEYS and isinstance(v, str) and v.strip()
  }


def _write_fallback_file(secrets_map: Dict[str, str]) -> None:
  _ensure_data_gitignore()
  SECRETS_FILE.parent.mkdir(parents=True, exist_ok=True)
  tmp_path = SECRETS_FILE.with_name(SECRETS_FILE.name + ".tmp")
  serialized = json.dumps(secrets_map, indent=2, sort_keys=True).encode("utf-8")
  flags = os.O_WRONLY | os.O_CREAT | os.O_TRUNC
  fd = os.open(str(tmp_path), flags, 0o600)
  try:
    os.write(fd, serialized)
  finally:
    os.close(fd)
  if os.name != "nt":
    try:
      os.chmod(tmp_path, 0o600)
    except OSError:
      pass
  os.replace(tmp_path, SECRETS_FILE)
  if os.name != "nt":
    try:
      os.chmod(SECRETS_FILE, 0o600)
    except OSError:
      pass


def get_storage_backend_name() -> str:
  return "keyring" if _try_keyring() is not None else "file"


def get_secret(key: str) -> Optional[str]:
  validated = validate_secret_key(key)
  with _LOCK:
    kr = _try_keyring()
    if kr is not None:
      try:
        value = kr.get_password(SERVICE_NAME, validated)
        if isinstance(value, str) and value.strip():
          return value.strip()
      except Exception as exc:
        logger.warning("Keyring lookup failed for %s; falling back to local secrets file: %s", validated, exc)

    fallback = _read_fallback_file()
    value = fallback.get(validated)
    return value.strip() if isinstance(value, str) and value.strip() else None


def set_secret(key: str, value: Optional[str]) -> Dict[str, Any]:
  validated = validate_secret_key(key)
  cleaned = value.strip() if isinstance(value, str) else ""
  if not cleaned:
    return delete_secret(validated)

  with _LOCK:
    kr = _try_keyring()
    saved_to_keyring = False
    if kr is not None:
      try:
        kr.set_password(SERVICE_NAME, validated, cleaned)
        saved_to_keyring = True
      except Exception as exc:
        logger.warning("Keyring write failed for %s; falling back to 0o600 file: %s", validated, exc)

    if saved_to_keyring:
      # Remove any stale fallback copy so secrets live in one place.
      fallback = _read_fallback_file()
      if validated in fallback:
        fallback.pop(validated, None)
        _write_fallback_file(fallback)
    else:
      fallback = _read_fallback_file()
      fallback[validated] = cleaned
      _write_fallback_file(fallback)

    return mask_secret_status(cleaned)


def delete_secret(key: str) -> Dict[str, Any]:
  validated = validate_secret_key(key)
  with _LOCK:
    kr = _try_keyring()
    if kr is not None:
      try:
        kr.delete_password(SERVICE_NAME, validated)
      except Exception:
        pass

    fallback = _read_fallback_file()
    if validated in fallback:
      fallback.pop(validated, None)
      _write_fallback_file(fallback)

    return {"configured": False, "last4": ""}


def get_secrets_status() -> Dict[str, Dict[str, Any]]:
  with _LOCK:
    return {key: mask_secret_status(get_secret(key)) for key in sorted(ALLOWED_SECRET_KEYS)}
