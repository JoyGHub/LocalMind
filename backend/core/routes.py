from __future__ import annotations

import os
from pathlib import Path
import platform
import subprocess

from flask import Blueprint, Flask, current_app, jsonify, request

from backend.core.http_security import enforce_flask_local_request
from backend.core.secrets_store import (
  delete_secret,
  get_secrets_status,
  get_storage_backend_name,
  set_secret,
)

core_blueprint = Blueprint("core", __name__)
core_blueprint.before_request(enforce_flask_local_request)

_EXPLORER_FORBIDDEN_CHARS = frozenset('"\r\n\x00&|;`$')
_EXPLORER_GENERIC_ERROR = "Path is not allowed or unavailable"
_PROJECT_ROOT = Path(__file__).resolve().parents[2]


@core_blueprint.route("/api/secrets", methods=["GET"])
def get_secrets_status_route():
  return jsonify({
    "backend": get_storage_backend_name(),
    "secrets": get_secrets_status(),
  })


@core_blueprint.route("/api/secrets", methods=["PUT"])
def update_secrets_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict) or not isinstance(data.get("secrets"), dict):
    return jsonify({"error": "A JSON object with a 'secrets' map is required."}), 400
  try:
    for key, value in data["secrets"].items():
      if value is not None and not isinstance(value, str):
        raise ValueError(f"Secret value for '{key}' must be a string or null.")
      set_secret(key, value)
    return jsonify({
      "backend": get_storage_backend_name(),
      "secrets": get_secrets_status(),
    })
  except ValueError as exc:
    return jsonify({"error": str(exc)}), 400
  except Exception as exc:
    return jsonify({"error": f"Failed to update secrets: {exc}"}), 500


@core_blueprint.route("/api/secrets/<secret_key>", methods=["DELETE"])
def delete_secret_route(secret_key: str):
  try:
    delete_secret(secret_key)
    return jsonify({
      "backend": get_storage_backend_name(),
      "secrets": get_secrets_status(),
    })
  except ValueError as exc:
    return jsonify({"error": str(exc)}), 400
  except Exception as exc:
    return jsonify({"error": f"Failed to delete secret: {exc}"}), 500


def _get_ollama_models_roots() -> list[Path]:
  roots: list[Path] = []
  env_dir = (os.environ.get("OLLAMA_MODELS") or "").strip()
  if env_dir:
    try:
      roots.append(Path(env_dir).expanduser().resolve())
    except OSError:
      pass
  try:
    roots.append((Path.home() / ".ollama" / "models").resolve())
  except OSError:
    pass
  return roots


def _get_allowed_explorer_roots() -> list[Path]:
  candidates: list[Path] = [
    *_get_ollama_models_roots(),
    _PROJECT_ROOT / "data",
    _PROJECT_ROOT / "models",
    _PROJECT_ROOT / "generated_images",
    _PROJECT_ROOT / "uploads",
  ]
  try:
    from backend.image_gen.storage import get_all_generated_images_dirs, get_models_dir as get_image_gen_models_dir
    candidates.extend(get_all_generated_images_dirs())
    candidates.append(get_image_gen_models_dir())
  except Exception:
    pass

  resolved: list[Path] = []
  seen: set[str] = set()
  for root in candidates:
    try:
      norm = root.resolve()
    except OSError:
      continue
    key = str(norm).lower() if os.name == "nt" else str(norm)
    if key not in seen:
      seen.add(key)
      resolved.append(norm)
  return resolved


def _is_unc_or_device_path(raw_path: str) -> bool:
  stripped = raw_path.lstrip()
  return stripped.startswith(("\\\\", "//", "\\\\?\\", "\\\\.\\"))


def _validate_explorer_target(raw_path: object, allowed_roots: list[Path]) -> Path | None:
  if not isinstance(raw_path, str):
    return None
  candidate = raw_path.strip()
  if not candidate or len(candidate) > 4096:
    return None
  if any(ch in _EXPLORER_FORBIDDEN_CHARS for ch in candidate):
    return None
  if any(ord(ch) < 32 for ch in candidate):
    return None
  if _is_unc_or_device_path(candidate):
    return None
  if os.name == "nt" and "," in candidate:
    return None

  try:
    target = Path(candidate).resolve(strict=True)
  except (OSError, RuntimeError, ValueError):
    return None

  target_str = str(target)
  if _is_unc_or_device_path(target_str) or any(ch in _EXPLORER_FORBIDDEN_CHARS for ch in target_str):
    return None
  if os.name == "nt" and "," in target_str:
    return None

  for root in allowed_roots:
    try:
      if target.is_relative_to(root):
        return target
    except ValueError:
      continue
  return None


def _reveal_path_in_explorer(target: Path) -> None:
  system = platform.system().lower()
  if system == "windows":
    subprocess.Popen(["explorer.exe", f"/select,{target}"], shell=False)
  elif system == "darwin":
    subprocess.Popen(["open", "-R", str(target)], shell=False)
  else:
    folder = target if target.is_dir() else target.parent
    subprocess.Popen(["xdg-open", str(folder)], shell=False)


@core_blueprint.route("/api/open-explorer", methods=["POST"])
def open_explorer():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  target = _validate_explorer_target(data.get("path"), _get_allowed_explorer_roots())
  if target is None:
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  try:
    _reveal_path_in_explorer(target)
    return jsonify({"status": "success"}), 200
  except Exception:
    current_app.logger.exception("Failed to open file explorer")
    return jsonify({"error": "Failed to open file explorer."}), 500


def register_core_routes(app: Flask) -> None:
  app.register_blueprint(core_blueprint)
