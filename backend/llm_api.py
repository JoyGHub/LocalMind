from flask import Flask, request, jsonify, Response
from flask_cors import CORS
import ollama
from datetime import datetime, timezone
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import time
from urllib.parse import urlsplit
from urllib.request import urlopen

if __package__:
  from .background_jobs import JobRegistry
  from .cloud_account import CloudAccountError, get_cloud_balance, get_cloud_usage, resolve_ollama_api_key
  from .cloud_pricing import get_cloud_pricing
  from .code_execution import (
    clear_installed_code_packages,
    get_code_execution_status,
    install_code_module,
    is_sensitive_filename,
    normalize_code_execution_request,
    normalize_module_install_request,
    normalize_sandbox_mode,
    stream_code_execution,
  )
  from .geo_tools import DEFAULT_SEARCH_RADIUS_METERS, search_nearby_places, search_place_by_query, stream_tool_result
  from .http_security import (
    CORS_ALLOWED_HEADERS,
    CORS_ALLOWED_METHODS,
    LOCAL_ORIGIN_PATTERN,
    enforce_flask_local_request,
  )
  from .ollama_catalog import (
    CatalogCooldownError,
    CatalogError,
    CatalogValidationError,
    fetch_model_tags,
    is_valid_slug,
    load_catalog,
    refresh_catalog,
  )
  from .image_compression import compress_image
  from .ocr import extract_image_text
  from .reverse_image_search import SerpApiError, get_serpapi_account, search_image_with_serpapi
  from .secrets_store import delete_secret, get_secrets_status, get_storage_backend_name, set_secret
  from .system_info import normalize_system_info_request, stream_system_info
  from .web_fetch import fetch_web_page
  from .web_search import SearchProviderError, search_web
else:
  from background_jobs import JobRegistry
  from cloud_account import CloudAccountError, get_cloud_balance, get_cloud_usage, resolve_ollama_api_key
  from cloud_pricing import get_cloud_pricing
  from code_execution import (
    clear_installed_code_packages,
    get_code_execution_status,
    install_code_module,
    is_sensitive_filename,
    normalize_code_execution_request,
    normalize_module_install_request,
    normalize_sandbox_mode,
    stream_code_execution,
  )
  from geo_tools import DEFAULT_SEARCH_RADIUS_METERS, search_nearby_places, search_place_by_query, stream_tool_result
  from http_security import (
    CORS_ALLOWED_HEADERS,
    CORS_ALLOWED_METHODS,
    LOCAL_ORIGIN_PATTERN,
    enforce_flask_local_request,
  )
  from ollama_catalog import (
    CatalogCooldownError,
    CatalogError,
    CatalogValidationError,
    fetch_model_tags,
    is_valid_slug,
    load_catalog,
    refresh_catalog,
  )
  from image_compression import compress_image
  from ocr import extract_image_text
  from reverse_image_search import SerpApiError, get_serpapi_account, search_image_with_serpapi
  from secrets_store import delete_secret, get_secrets_status, get_storage_backend_name, set_secret
  from system_info import normalize_system_info_request, stream_system_info
  from web_fetch import fetch_web_page
  from web_search import SearchProviderError, search_web

if __package__:
  from .files.inspector import inspect_file
  from .files.media import extract_video_frames, transcribe_media
  from .files.readers import read_document
  from .files.routes import register_files_routes
  from .files.search import search_documents
  from .files.tabular import query_tabular_data
  from .image_gen.routes import register_image_gen_routes
  from .pdf_gen.routes import register_pdf_routes
  from .searxng.routes import register_searxng_routes
  from .upscaler.routes import register_upscaler_routes
else:
  from files.inspector import inspect_file
  from files.media import extract_video_frames, transcribe_media
  from files.readers import read_document
  from files.routes import register_files_routes
  from files.search import search_documents
  from files.tabular import query_tabular_data
  from image_gen.routes import register_image_gen_routes
  from pdf_gen.routes import register_pdf_routes
  from searxng.routes import register_searxng_routes
  from upscaler.routes import register_upscaler_routes

# TODO: Decide between Fask and FastAPI, or maybe another one.

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 210 * 1024 * 1024  # 210 MB cap across all Flask routes
CORS(
  app,
  resources={r"/api/*": {"origins": LOCAL_ORIGIN_PATTERN}},
  supports_credentials=False,
  methods=CORS_ALLOWED_METHODS,
  allow_headers=CORS_ALLOWED_HEADERS,
)
app.before_request(enforce_flask_local_request)
register_files_routes(app)
register_image_gen_routes(app)
register_pdf_routes(app)
register_searxng_routes(app)
register_upscaler_routes(app)


@app.route("/api/secrets", methods=["GET"])
def get_secrets_status_route():
  return jsonify({
    "backend": get_storage_backend_name(),
    "secrets": get_secrets_status(),
  })


@app.route("/api/secrets", methods=["PUT"])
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


@app.route("/api/secrets/<secret_key>", methods=["DELETE"])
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

@app.route("/api/tools/code_execution/status", methods=["GET"])
def code_execution_status_route():
  try:
    return jsonify(get_code_execution_status())
  except Exception as error:
    app.logger.exception("Code execution status check failed")
    return jsonify({"error": f"Code execution status check failed: {error}"}), 500


@app.route("/api/tools/code_packages", methods=["DELETE"])
def clear_code_packages_route():
  try:
    return jsonify(clear_installed_code_packages())
  except Exception as error:
    app.logger.exception("Failed to clear code packages")
    return jsonify({"error": f"Failed to clear installed packages: {error}"}), 500


@app.route("/api/tools/install_code_module", methods=["POST"])
def install_code_module_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  if data.get("approved") is not True:
    return jsonify({"error": "Package installation requires explicit user approval."}), 403

  try:
    language, package = normalize_module_install_request(data.get("language"), data.get("package"))
    result = install_code_module(language, package, approved=True)
  except PermissionError as error:
    return jsonify({"error": str(error)}), 403
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Code module installation failed")
    return jsonify({"error": f"Code module installation failed: {error}"}), 500

  return jsonify(result)

@app.route("/api/tools/execute_code", methods=["POST"])
def execute_code_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    language, code, timeout = normalize_code_execution_request(
      data.get("language"), data.get("code"), data.get("timeout_seconds")
    )
    sandbox_mode = normalize_sandbox_mode(data.get("sandbox_mode"))
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Code execution request failed")
    return jsonify({"error": f"Code execution failed: {error}"}), 500

  allow_sensitive_files = data.get("allow_sensitive_files") is True
  raw_files = data.get("files")
  if raw_files is not None and not isinstance(raw_files, list):
    return jsonify({"error": "files must be a list."}), 400
  if isinstance(raw_files, list) and len(raw_files) > 5:
    return jsonify({"error": "At most 5 files can be mounted per execution."}), 400
  if raw_files:
    if __package__:
      from .files import storage as file_storage
    else:
      from files import storage as file_storage
    for item in raw_files:
      file_ref = item if isinstance(item, str) else (item.get("file_id") if isinstance(item, dict) else None)
      orig_name = "" if isinstance(item, str) else str(item.get("original_name") or "")
      if not isinstance(file_ref, str) or not file_ref.strip():
        return jsonify({"error": "Each entry in files must be a file_id string or object with file_id."}), 400
      if not allow_sensitive_files and (is_sensitive_filename(orig_name) or is_sensitive_filename(file_ref)):
        return jsonify({"error": f"Mounting sensitive file '{orig_name or file_ref}' is blocked by default."}), 400
      try:
        file_storage.resolve_staged_file_path(file_ref)
      except FileNotFoundError as error:
        return jsonify({"error": str(error)}), 404
      except ValueError as error:
        return jsonify({"error": str(error)}), 400

  return Response(
    (
      f"data: {json.dumps(event)}\n\n"
      for event in stream_code_execution(
        language,
        code,
        timeout,
        files=raw_files,
        sandbox_mode=sandbox_mode,
        allow_sensitive_files=allow_sensitive_files,
      )
    ),
    mimetype="text/event-stream",
    headers={"Cache-Control": "no-cache, no-transform"},
  )

@app.route("/api/tools/extract_image_text", methods=["POST"])
def extract_image_text_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    result = extract_image_text(data)
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("OCR extraction failed")
    return jsonify({"error": f"OCR extraction failed: {error}"}), 500

  return jsonify(result)


@app.route("/api/tools/compress_image", methods=["POST"])
def compress_image_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    result = compress_image(data)
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Image compression failed")
    return jsonify({"error": f"Image compression failed: {error}"}), 500

  return jsonify(result)

@app.route("/api/tools/inspect_file", methods=["POST"])
def inspect_file_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(inspect_file(data))
  except FileNotFoundError as error:
    return jsonify({"error": str(error)}), 404
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("File inspection failed")
    return jsonify({"error": f"File inspection failed: {error}"}), 500

@app.route("/api/tools/read_document", methods=["POST"])
def read_document_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(read_document(data))
  except FileNotFoundError as error:
    return jsonify({"error": str(error)}), 404
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Document reading failed")
    return jsonify({"error": f"Document reading failed: {error}"}), 500

@app.route("/api/tools/search_document", methods=["POST"])
def search_document_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(search_documents(data))
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Document search failed")
    return jsonify({"error": f"Document search failed: {error}"}), 500

@app.route("/api/tools/query_tabular_data", methods=["POST"])
def query_tabular_data_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(query_tabular_data(data))
  except FileNotFoundError as error:
    return jsonify({"error": str(error)}), 404
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Tabular query failed")
    return jsonify({"error": f"Tabular query failed: {error}"}), 500

@app.route("/api/tools/transcribe_media", methods=["POST"])
def transcribe_media_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(transcribe_media(data))
  except FileNotFoundError as error:
    return jsonify({"error": str(error)}), 404
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except RuntimeError as error:
    return jsonify({"error": str(error)}), 502
  except Exception as error:
    app.logger.exception("Media transcription failed")
    return jsonify({"error": f"Media transcription failed: {error}"}), 500

@app.route("/api/tools/extract_video_frames", methods=["POST"])
def extract_video_frames_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(extract_video_frames(data))
  except FileNotFoundError as error:
    return jsonify({"error": str(error)}), 404
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("Video frame extraction failed")
    return jsonify({"error": f"Video frame extraction failed: {error}"}), 500

@app.route("/api/tools/reverse_image_search", methods=["POST"])
def reverse_image_search_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(search_image_with_serpapi(data))
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except SerpApiError as error:
    return jsonify({"error": str(error)}), 502
  except Exception as error:
    app.logger.exception("Reverse image search failed")
    return jsonify({"error": f"Reverse image search failed: {error}"}), 500

@app.route("/api/tools/serpapi/account", methods=["POST"])
def serpapi_account_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(get_serpapi_account(data.get("api_key")))
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except SerpApiError as error:
    return jsonify({"error": str(error)}), 502
  except Exception as error:
    app.logger.exception("SerpApi account check failed")
    return jsonify({"error": f"SerpApi account check failed: {error}"}), 500

@app.route("/api/tools/get_system_info", methods=["POST"])
def get_system_info_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    categories, include_software_versions = normalize_system_info_request(
      data.get("categories"), data.get("include_software_versions")
    )
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.exception("System info request failed")
    return jsonify({"error": f"System info lookup failed: {error}"}), 500

  return Response(
    (
      f"data: {json.dumps(event)}\n\n"
      for event in stream_system_info(categories, include_software_versions)
    ),
    mimetype="text/event-stream",
    headers={"Cache-Control": "no-cache, no-transform"},
  )

@app.route("/api/tools/fetch_web_page", methods=["POST"])
def fetch_web_page_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  url = data.get("url")
  if not isinstance(url, str):
    return jsonify({"error": "url must be a string"}), 400

  result = fetch_web_page(
    url=url,
    output_format=data.get("format", "markdown"),
    max_length=data.get("max_length", 12000),
    start_index=data.get("start_index", 0),
  )
  return jsonify(result)

@app.route("/api/tools/search_web", methods=["POST"])
def search_web_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(search_web(data))
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except SearchProviderError as error:
    return jsonify({"error": str(error)}), 502

OLLAMA_CLOUD_HOST = "https://ollama.com"

def _is_cloud_model_name(model: str) -> bool:
  normalized = (model or "").strip().lower()
  return normalized.endswith(":cloud") or normalized.endswith("-cloud")

def _normalize_cloud_model_name(model: str) -> str:
  cleaned = (model or "").strip()
  lower = cleaned.lower()
  if lower.endswith(":cloud"):
    return cleaned[:-len(":cloud")]
  if lower.endswith("-cloud"):
    return cleaned[:-len("-cloud")]
  return cleaned

def _is_ollama_cloud_host(host: str) -> bool:
  try:
    parsed = urlsplit(host)
    hostname = (parsed.hostname or "").lower()
    return parsed.scheme == "https" and (hostname == "ollama.com" or hostname.endswith(".ollama.com"))
  except ValueError:
    return False

def _resolve_chat_client_and_model(
  model: str,
  api_key: str | None = None,
  is_cloud: bool = False,
  remote_host: str | None = None,
  remote_model: str | None = None,
):
  use_cloud = bool(is_cloud or remote_host or remote_model or _is_cloud_model_name(model))
  if use_cloud and api_key:
    candidate_host = (remote_host or "").strip()
    target_host = candidate_host if candidate_host and _is_ollama_cloud_host(candidate_host) else OLLAMA_CLOUD_HOST
    target_model = (remote_model or _normalize_cloud_model_name(model)).strip()
    client = ollama.Client(
      host=target_host,
      headers={"Authorization": f"Bearer {api_key}"},
    )
    return client, target_model
  return ollama, model

@app.route("/api/chat", methods=["POST"])
def chat():
  data = request.get_json(silent=True) or {}
  
  model = data.get("model", "gemma4:26b")
  messages = data.get("messages")
  think = data.get("think", False)
  tools = data.get("tools")
  options = data.get("options")
  is_cloud = bool(data.get("isCloud", False))
  remote_host = data.get("remoteHost") if isinstance(data.get("remoteHost"), str) else None
  remote_model = data.get("remoteModel") if isinstance(data.get("remoteModel"), str) else None
  api_key = resolve_ollama_api_key(request.headers.get("X-Ollama-Api-Key"))

  # Fallback structure logic to support your legacy prompt + history components cleanly
  if not messages:
    prompt = data.get("prompt")
    if not prompt:
      return jsonify({"error": "No messages or prompt provided"}), 400
    messages = format_messages(data.get("history", []), prompt)

  return Response(
    stream_ollama_response(
      model,
      messages,
      think,
      tools,
      options,
      api_key=api_key,
      is_cloud=is_cloud,
      remote_host=remote_host,
      remote_model=remote_model,
    ),
    mimetype="text/event-stream"
  )

@app.route("/api/tools/search_nearby_places", methods=["POST"])
def search_nearby_places_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400
  return Response(
    stream_tool_result(search_nearby_places(
      data.get("latitude"),
      data.get("longitude"),
      data.get("category"),
      data.get("radius", DEFAULT_SEARCH_RADIUS_METERS),
      data.get("limit", 10),
      data.get("offset", 0),
      data.get("sort_by", "distance"),
      data.get("include_details", False),
    )),
    mimetype="text/event-stream",
    headers={"Cache-Control": "no-cache"},
  )

@app.route("/api/tools/search_place_by_query", methods=["POST"])
def search_place_by_query_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400
  return Response(
    stream_tool_result(search_place_by_query(
      data.get("query"),
      data.get("latitude"),
      data.get("longitude"),
      data.get("limit", 5),
      data.get("offset", 0),
      data.get("sort_by"),
      data.get("include_details", False),
      radius=data.get("radius", DEFAULT_SEARCH_RADIUS_METERS),
    )),
    mimetype="text/event-stream",
    headers={"Cache-Control": "no-cache"},
  )

def format_messages(history, prompt):
  messages = [
    {"role": msg["role"], "content": msg["content"]}
    for msg in history if "role" in msg and "content" in msg
  ]
  messages.append({"role": "user", "content": prompt})
  return messages

def stream_ollama_response(
  model,
  messages,
  think,
  tools=None,
  options=None,
  api_key=None,
  is_cloud=False,
  remote_host=None,
  remote_model=None,
):
  try:
    use_cloud = bool(is_cloud or remote_host or remote_model or _is_cloud_model_name(model))
    request_options = options
    if use_cloud and isinstance(options, dict) and "num_predict" in options:
      num_predict = options.get("num_predict")
      if isinstance(num_predict, (int, float)) and not isinstance(num_predict, bool) and num_predict < 1:
        request_options = {k: v for k, v in options.items() if k != "num_predict"}

    client, target_model = _resolve_chat_client_and_model(
      model,
      api_key=api_key,
      is_cloud=is_cloud,
      remote_host=remote_host,
      remote_model=remote_model,
    )
    stream = client.chat(
      model=target_model,
      messages=messages,
      think=think,
      tools=tools,
      options=request_options,
      stream=True,
    )
    for chunk in stream:
      # Use object attribute access since the ollama python library returns classes
      message_obj = getattr(chunk, 'message', None)

      event = {}
      model_extra = getattr(chunk, 'model_extra', None)
      for field in (
        'model',
        'total_duration',
        'prompt_eval_count',
        'prompt_eval_cached_count',
        'prompt_eval_duration',
        'eval_count',
        'eval_duration',
      ):
        value = getattr(chunk, field, None)
        if value is None and isinstance(model_extra, dict):
          value = model_extra.get(field)
        if value is not None:
          event[field] = value

      if message_obj:
        # Convert the Pydantic/Class model directly to a clean dictionary
        # This properly formats complex structures like tool_calls into standard JSON
        if hasattr(message_obj, 'model_dump'):
          serialized_msg = message_obj.model_dump()
        else:
          serialized_msg = dict(message_obj)
          
        # Ensure empty tool calls aren't included as an empty list if not present
        if 'tool_calls' in serialized_msg and not serialized_msg['tool_calls']:
          del serialized_msg['tool_calls']

        event['message'] = serialized_msg

      done = getattr(chunk, 'done', None)
      done_reason = getattr(chunk, 'done_reason', None)
      if done is not None:
        event['done'] = done
      if done_reason is not None:
        event['done_reason'] = done_reason

      if event:
        yield f"data: {json.dumps(event)}\n\n"
  except Exception as e:
    yield f"data: {json.dumps({'error': str(e)})}\n\n"

OLLAMA_DEFAULT_HOST = "http://127.0.0.1:11434"
OLLAMA_DEBUG_ENV_KEYS = (
  "OLLAMA_HOST",
  "OLLAMA_MODELS",
  "OLLAMA_KEEP_ALIVE",
  "OLLAMA_NUM_PARALLEL",
  "OLLAMA_MAX_LOADED_MODELS",
)

def _resolve_ollama_host() -> tuple[str, str]:
  raw_host = (os.environ.get("OLLAMA_HOST") or "").strip()
  if not raw_host:
    return OLLAMA_DEFAULT_HOST, "default"
  host = raw_host if raw_host.startswith(("http://", "https://")) else f"http://{raw_host}"
  return host.rstrip("/"), "OLLAMA_HOST"

def _dump_model_entry(entry):
  if isinstance(entry, dict):
    data = dict(entry)
  elif hasattr(entry, "model_dump"):
    data = entry.model_dump(mode="json")
  else:
    data = dict(entry)
  if "details" in data and data["details"] is not None and not isinstance(data["details"], dict):
    data["details"] = dict(data["details"])
  return data

def _collect_ollama_status() -> dict:
  host, host_source = _resolve_ollama_host()
  checked_at = datetime.now(timezone.utc).isoformat()
  ollama_bin = shutil.which("ollama")
  cli_version = None
  if ollama_bin:
    try:
      proc = subprocess.run(
        [ollama_bin, "--version"],
        capture_output=True,
        text=True,
        timeout=2.0,
        check=False,
      )
      combined = (proc.stdout or proc.stderr or "").strip()
      if combined:
        cli_version = combined.splitlines()[0].strip()
    except (OSError, subprocess.SubprocessError):
      cli_version = None

  try:
    sdk_version = importlib.metadata.version("ollama")
  except importlib.metadata.PackageNotFoundError:
    sdk_version = None

  env_values = {}
  for key in OLLAMA_DEBUG_ENV_KEYS:
    value = os.environ.get(key)
    if value is not None and value.strip():
      env_values[key] = value.strip()

  status = {
    "checkedAt": checked_at,
    "running": False,
    "host": host,
    "hostSource": host_source,
    "latencyMs": None,
    "version": None,
    "installedBinary": bool(ollama_bin),
    "cliVersion": cli_version,
    "installedModelsCount": None,
    "localModelsCount": None,
    "cloudModelsCount": None,
    "totalModelsSizeBytes": None,
    "runningModelsCount": 0,
    "totalLoadedSizeBytes": 0,
    "totalVramBytes": 0,
    "runningModels": [],
    "error": None,
    "warnings": [],
    "debug": {
      "ollamaSdkVersion": sdk_version,
      "env": env_values,
    },
  }

  started = time.perf_counter()
  try:
    with urlopen(f"{host}/api/version", timeout=2.5) as response:
      payload = json.loads(response.read().decode("utf-8"))
    status["latencyMs"] = round((time.perf_counter() - started) * 1000, 1)
    status["running"] = True
    if isinstance(payload, dict) and isinstance(payload.get("version"), str):
      status["version"] = payload["version"]
  except Exception as error:
    status["latencyMs"] = round((time.perf_counter() - started) * 1000, 1)
    status["error"] = str(error)
    return status

  try:
    list_res = ollama.list()
    raw_models = list_res.get("models", []) if isinstance(list_res, dict) else getattr(list_res, "models", [])
    total_size = 0
    local_count = 0
    cloud_count = 0
    for item in raw_models or []:
      model_dict = _dump_model_entry(item)
      model_name = model_dict.get("model") or model_dict.get("name") or ""
      if _is_cloud_model_name(model_name) or model_dict.get("remote_host"):
        cloud_count += 1
      else:
        local_count += 1
      size_val = model_dict.get("size")
      if isinstance(size_val, (int, float)) and size_val > 0:
        total_size += int(size_val)
    status["installedModelsCount"] = local_count + cloud_count
    status["localModelsCount"] = local_count
    status["cloudModelsCount"] = cloud_count
    status["totalModelsSizeBytes"] = total_size
  except Exception as error:
    status["warnings"].append(f"Failed to list installed models: {error}")

  try:
    ps_res = ollama.ps()
    raw_running = ps_res.get("models", []) if isinstance(ps_res, dict) else getattr(ps_res, "models", [])
    running_models = []
    total_loaded = 0
    total_vram = 0
    for item in raw_running or []:
      entry = _dump_model_entry(item)
      size_val = int(entry["size"]) if isinstance(entry.get("size"), (int, float)) else 0
      vram_val = int(entry["size_vram"]) if isinstance(entry.get("size_vram"), (int, float)) else 0
      total_loaded += max(0, size_val)
      total_vram += max(0, vram_val)
      details = entry.get("details") if isinstance(entry.get("details"), dict) else {}
      running_models.append({
        "name": entry.get("name") or entry.get("model") or "unknown",
        "model": entry.get("model") or entry.get("name") or "unknown",
        "size": size_val,
        "sizeVram": vram_val,
        "contextLength": entry.get("context_length") if isinstance(entry.get("context_length"), int) else None,
        "expiresAt": entry.get("expires_at") if isinstance(entry.get("expires_at"), str) else None,
        "family": details.get("family") if isinstance(details.get("family"), str) else None,
        "parameterSize": details.get("parameter_size") if isinstance(details.get("parameter_size"), str) else None,
        "quantizationLevel": details.get("quantization_level") if isinstance(details.get("quantization_level"), str) else None,
      })
    status["runningModels"] = running_models
    status["runningModelsCount"] = len(running_models)
    status["totalLoadedSizeBytes"] = total_loaded
    status["totalVramBytes"] = total_vram
  except Exception as error:
    status["warnings"].append(f"Failed to inspect running models: {error}")

  return status

@app.route("/api/ollama/status", methods=["GET"])
def get_ollama_status_route():
  return jsonify(_collect_ollama_status())

@app.route("/api/models", methods=["GET"])
def list_models():
  try:
    res = ollama.list()
    models = []
    
    # Handle both dictionary (older SDKs) and object (newer SDKs) responses
    raw_models = res.get("models", []) if isinstance(res, dict) else res.models
    
    for m in raw_models:
      if isinstance(m, dict):
        models.append(m)
      else:
        # Preserve extra metadata fields (e.g., remote_host / remote_model for cloud models)
        if hasattr(m, 'model_dump'):
          model_dict = m.model_dump(mode='json')
        else:
          model_dict = dict(m)
        # Check for the nested 'details' object and convert it too
        if 'details' in model_dict and not isinstance(model_dict['details'], dict):
            model_dict['details'] = dict(model_dict['details'])
        models.append(model_dict)
        
    return jsonify({"models": models})
  except Exception as e:
    return jsonify({"error": str(e)}), 500

_OLLAMA_PULL_JOBS = JobRegistry()


def _sse_response_from_pull_job(job, include_initial: bool = True):
  def events():
    for chunk in job.iter_events(include_initial=include_initial):
      yield f"data: {json.dumps(chunk)}\n\n"

  return Response(
    events(),
    mimetype="text/event-stream",
    headers={"Cache-Control": "no-cache, no-transform"},
  )


def _start_or_attach_ollama_pull(model: str):
  model_name = model.strip()

  def worker(emit):
    latest_progress = 0.0
    stream = ollama.pull(model_name, stream=True)
    for chunk in stream:
      payload = dict(chunk)
      total = payload.get("total")
      completed = payload.get("completed")
      status = str(payload.get("status") or "")
      if isinstance(total, (int, float)) and total > 0 and isinstance(completed, (int, float)):
        latest_progress = min(100.0, max(0.0, (float(completed) / float(total)) * 100.0))
      if status.lower() == "success":
        latest_progress = 100.0
      payload["model"] = model_name
      payload["progress"] = latest_progress
      emit(payload)

  def error_event(exc: Exception):
    return {"model": model_name, "error": str(exc) or f"Failed to pull {model_name}"}

  return _OLLAMA_PULL_JOBS.start_or_attach(
    model_name,
    worker,
    initial_event={"model": model_name, "status": "Starting download...", "progress": 0.0},
    error_event_fn=error_event,
  )


@app.route("/api/models/pulls", methods=["GET"])
def active_model_pulls():
  return jsonify({"activePulls": _OLLAMA_PULL_JOBS.get_active_states()})


@app.route("/api/models/pull", methods=["POST"])
def pull_model():
  data = request.get_json(silent=True) or {}
  model = str(data.get("model") or "").strip()

  if not model:
    return jsonify({"error": "No model provided"}), 400

  job, created = _start_or_attach_ollama_pull(model)
  return _sse_response_from_pull_job(job, include_initial=not created)


@app.route("/api/models/pull/stream", methods=["GET"])
def stream_active_pull():
  model = str(request.args.get("model") or "").strip()
  if not model:
    return jsonify({"error": "No model provided"}), 400

  job = _OLLAMA_PULL_JOBS.get_active_job(model)
  if job is None:
    return "", 204
  return _sse_response_from_pull_job(job)


def stream_ollama_pull(model):
  job, _ = _start_or_attach_ollama_pull(model)
  for chunk in job.iter_events():
    yield f"data: {json.dumps(chunk)}\n\n"

@app.route("/api/models", methods=["DELETE"])
def delete_model():
  data = request.get_json(silent=True) or {}
  model = str(data.get("model") or "").strip()

  if not model:
    return jsonify({"error": "No model provided"}), 400

  if _OLLAMA_PULL_JOBS.is_active(model):
    return jsonify({"error": f"Cannot delete '{model}' while it is downloading."}), 409

  try:
    ollama.delete(model)
    return jsonify({"success": True})
  except Exception as e:
    return jsonify({"error": str(e)}), 500

@app.route("/api/show", methods=["POST"])
def show_model():
    data = request.get_json(silent=True) or {}
    model = data.get("model")

    if not model:
        return jsonify({"error": "No model provided"}), 400

    try:
        res = ollama.show(model=model)
        return jsonify(res.model_dump())
    except Exception as e:
        return jsonify({"error": str(e)}), 500

def _get_catalog_cloud_tags(slug: str) -> list[str]:
  catalog = load_catalog()
  for model in catalog.get("models", []):
    if model.get("slug") == slug:
      cloud_tags = model.get("cloudTags")
      if isinstance(cloud_tags, list):
        return [tag.strip() for tag in cloud_tags if isinstance(tag, str) and tag.strip()]
      return []
  return []

def _is_synthesized_fallback_tags(tags: list[dict], known_cloud_tags: list[str]) -> bool:
  if not tags or not known_cloud_tags:
    return False
  known_set = set(known_cloud_tags)
  return all(
    isinstance(tag, dict)
    and tag.get("name") in known_set
    and tag.get("isCloud") is True
    and not tag.get("sizeLabel")
    and tag.get("sizeBytes") is None
    and not tag.get("contextLength")
    and not tag.get("updatedLabel")
    for tag in tags
  )

@app.route("/api/models/catalog", methods=["GET"])
def get_model_catalog_route():
  try:
    result = load_catalog()
    return jsonify({
      "models": result.get("models", []),
      "source": result.get("source", "bundled"),
      "updatedAt": result.get("updatedAt"),
      "count": result.get("count", 0),
    })
  except Exception as error:
    app.logger.exception("Failed to load Ollama model catalog")
    return jsonify({"error": f"Failed to load model catalog: {error}"}), 500

@app.route("/api/models/catalog/refresh", methods=["POST"])
def refresh_model_catalog_route():
  try:
    result = refresh_catalog()
    return jsonify({
      "models": result.get("models", []),
      "source": result.get("source", "cache"),
      "updatedAt": result.get("updatedAt"),
      "count": result.get("count", 0),
    })
  except CatalogCooldownError as error:
    return jsonify({
      "error": str(error),
      "retryAfter": error.remaining_seconds,
    }), 429
  except (CatalogValidationError, CatalogError, ValueError, OSError) as error:
    return jsonify({"error": str(error)}), 502
  except Exception as error:
    app.logger.exception("Failed to refresh Ollama model catalog")
    return jsonify({"error": f"Failed to refresh model catalog: {error}"}), 502

@app.route("/api/models/catalog/<path:slug>/tags", methods=["GET"])
def get_catalog_model_tags_route(slug: str):
  cleaned_slug = (slug or "").strip()
  if not is_valid_slug(cleaned_slug):
    return jsonify({"error": f"Invalid model slug: {slug!r}"}), 400

  known_cloud_tags = _get_catalog_cloud_tags(cleaned_slug)
  try:
    tags = fetch_model_tags(cleaned_slug)
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    app.logger.warning("Failed to fetch tags for %s: %s", cleaned_slug, error)
    if known_cloud_tags:
      fallback_tags = [
        {
          "name": cloud_id,
          "tag": cloud_id.split(":", 1)[1].strip() if ":" in cloud_id else "",
          "sizeLabel": "",
          "sizeBytes": None,
          "contextLength": "",
          "updatedLabel": "",
          "isCloud": True,
        }
        for cloud_id in known_cloud_tags
      ]
      return jsonify({
        "slug": cleaned_slug,
        "tags": fallback_tags,
        "source": "fallback",
        "warning": "Could not reach ollama.com; showing cached cloud tags.",
      })
    return jsonify({"error": f"Failed to fetch tags for '{cleaned_slug}': {error}"}), 502

  if not tags:
    return jsonify({
      "error": f"Failed to fetch tags for '{cleaned_slug}' from ollama.com and no fallback tags are available.",
    }), 502

  if _is_synthesized_fallback_tags(tags, known_cloud_tags):
    return jsonify({
      "slug": cleaned_slug,
      "tags": tags,
      "source": "fallback",
      "warning": "Could not fetch live tags from ollama.com; showing cached cloud tags.",
    })

  return jsonify({
    "slug": cleaned_slug,
    "tags": tags,
    "source": "live",
  })

@app.route("/api/cloud/pricing", methods=["GET"])
def cloud_pricing_route():
  refresh = request.args.get("refresh", "0").strip().lower() in {"1", "true", "yes"}
  models_param = request.args.get("models", "")
  requested_models = [item.strip() for item in models_param.split(",") if item.strip()] if models_param else None
  try:
    return jsonify(get_cloud_pricing(models=requested_models, force_refresh=refresh))
  except Exception as error:
    app.logger.exception("Cloud pricing lookup failed")
    return jsonify({"error": f"Cloud pricing lookup failed: {error}"}), 500

@app.route("/api/cloud/balance", methods=["GET"])
def cloud_balance_route():
  refresh = request.args.get("refresh", "0").strip().lower() in {"1", "true", "yes"}
  api_key = resolve_ollama_api_key(request.headers.get("X-Ollama-Api-Key"))
  try:
    return jsonify(get_cloud_balance(api_key=api_key, force_refresh=refresh))
  except CloudAccountError as error:
    return jsonify({"error": str(error)}), error.status_code

@app.route("/api/cloud/usage", methods=["GET"])
def cloud_usage_route():
  range_value = request.args.get("range", "24h").strip().lower()
  scope = request.args.get("scope", "self").strip().lower()
  refresh = request.args.get("refresh", "0").strip().lower() in {"1", "true", "yes"}
  api_key = resolve_ollama_api_key(request.headers.get("X-Ollama-Api-Key"))
  try:
    return jsonify(get_cloud_usage(api_key=api_key, range_value=range_value, scope=scope, force_refresh=refresh))
  except CloudAccountError as error:
    return jsonify({"error": str(error)}), error.status_code

_EXPLORER_FORBIDDEN_CHARS = frozenset('"\r\n\x00&|;`$')
_EXPLORER_GENERIC_ERROR = "Path is not allowed or unavailable"
_PROJECT_ROOT = Path(__file__).resolve().parent.parent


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
    if __package__:
      from .image_gen.storage import get_all_generated_images_dirs, get_models_dir as get_image_gen_models_dir
    else:
      from image_gen.storage import get_all_generated_images_dirs, get_models_dir as get_image_gen_models_dir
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


def _extract_modelfile_blob_path(modelfile: str) -> str | None:
  for line in (modelfile or "").splitlines():
    match = re.match(r"^\s*FROM\s+(.+?)\s*$", line, re.IGNORECASE)
    if not match:
      continue
    value = match.group(1).strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
      value = value[1:-1].strip()
    if re.match(r"^[A-Za-z]:\\", value) or value.startswith("/"):
      return value
  return None


@app.route("/api/models/reveal", methods=["POST"])
def reveal_model_file():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  model = data.get("model")
  if not isinstance(model, str) or not model.strip() or len(model) > 256:
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400
  if any(ord(ch) < 32 for ch in model):
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  try:
    res = ollama.show(model=model.strip())
    info = res.model_dump() if hasattr(res, "model_dump") else dict(res)
  except Exception:
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  modelfile = info.get("modelfile") if isinstance(info, dict) else None
  if not isinstance(modelfile, str):
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  blob_path = _extract_modelfile_blob_path(modelfile)
  target = _validate_explorer_target(blob_path, _get_ollama_models_roots())
  if target is None:
    return jsonify({"error": _EXPLORER_GENERIC_ERROR}), 400

  try:
    _reveal_path_in_explorer(target)
    return jsonify({"status": "success"}), 200
  except Exception:
    app.logger.exception("Failed to reveal model file")
    return jsonify({"error": "Failed to open file explorer."}), 500


@app.route('/api/open-explorer', methods=['POST'])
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
    app.logger.exception("Failed to open file explorer")
    return jsonify({"error": "Failed to open file explorer."}), 500
  
if __name__ == "__main__":
  app.run(host="127.0.0.1", port=5000)