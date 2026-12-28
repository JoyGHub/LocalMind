from __future__ import annotations

import json

from flask import Blueprint, Flask, Response, current_app, jsonify, request

from backend.core.http_security import enforce_flask_local_request
from backend.files import storage as file_storage
from backend.files.inspector import inspect_file
from backend.files.media import extract_video_frames, transcribe_media
from backend.files.readers import read_document
from backend.files.search import search_documents
from backend.files.tabular import query_tabular_data
from backend.tools.code_execution import (
  clear_installed_code_packages,
  get_code_execution_status,
  install_code_module,
  is_sensitive_filename,
  normalize_code_execution_request,
  normalize_module_install_request,
  normalize_sandbox_mode,
  stream_code_execution,
)
from backend.tools.geo import (
  DEFAULT_SEARCH_RADIUS_METERS,
  search_nearby_places,
  search_place_by_query,
  stream_tool_result,
)
from backend.tools.image_compression import compress_image
from backend.tools.ocr import extract_image_text
from backend.tools.reverse_image_search import SerpApiError, get_serpapi_account, search_image_with_serpapi
from backend.tools.system_info import normalize_system_info_request, stream_system_info
from backend.tools.web_fetch import fetch_web_page
from backend.tools.web_search import SearchProviderError, search_web

tools_blueprint = Blueprint("tools", __name__, url_prefix="/api/tools")
tools_blueprint.before_request(enforce_flask_local_request)


@tools_blueprint.route("/code_execution/status", methods=["GET"])
def code_execution_status_route():
  try:
    return jsonify(get_code_execution_status())
  except Exception as error:
    current_app.logger.exception("Code execution status check failed")
    return jsonify({"error": f"Code execution status check failed: {error}"}), 500


@tools_blueprint.route("/code_packages", methods=["DELETE"])
def clear_code_packages_route():
  try:
    return jsonify(clear_installed_code_packages())
  except Exception as error:
    current_app.logger.exception("Failed to clear code packages")
    return jsonify({"error": f"Failed to clear installed packages: {error}"}), 500


@tools_blueprint.route("/install_code_module", methods=["POST"])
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
    current_app.logger.exception("Code module installation failed")
    return jsonify({"error": f"Code module installation failed: {error}"}), 500

  return jsonify(result)


@tools_blueprint.route("/execute_code", methods=["POST"])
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
    current_app.logger.exception("Code execution request failed")
    return jsonify({"error": f"Code execution failed: {error}"}), 500

  allow_sensitive_files = data.get("allow_sensitive_files") is True
  raw_files = data.get("files")
  if raw_files is not None and not isinstance(raw_files, list):
    return jsonify({"error": "files must be a list."}), 400
  if isinstance(raw_files, list) and len(raw_files) > 5:
    return jsonify({"error": "At most 5 files can be mounted per execution."}), 400
  if raw_files:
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


@tools_blueprint.route("/extract_image_text", methods=["POST"])
def extract_image_text_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    result = extract_image_text(data)
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    current_app.logger.exception("OCR extraction failed")
    return jsonify({"error": f"OCR extraction failed: {error}"}), 500

  return jsonify(result)


@tools_blueprint.route("/compress_image", methods=["POST"])
def compress_image_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    result = compress_image(data)
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    current_app.logger.exception("Image compression failed")
    return jsonify({"error": f"Image compression failed: {error}"}), 500

  return jsonify(result)


@tools_blueprint.route("/inspect_file", methods=["POST"])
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
    current_app.logger.exception("File inspection failed")
    return jsonify({"error": f"File inspection failed: {error}"}), 500


@tools_blueprint.route("/read_document", methods=["POST"])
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
    current_app.logger.exception("Document reading failed")
    return jsonify({"error": f"Document reading failed: {error}"}), 500


@tools_blueprint.route("/search_document", methods=["POST"])
def search_document_route():
  data = request.get_json(silent=True)
  if not isinstance(data, dict):
    return jsonify({"error": "A JSON request body is required"}), 400

  try:
    return jsonify(search_documents(data))
  except ValueError as error:
    return jsonify({"error": str(error)}), 400
  except Exception as error:
    current_app.logger.exception("Document search failed")
    return jsonify({"error": f"Document search failed: {error}"}), 500


@tools_blueprint.route("/query_tabular_data", methods=["POST"])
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
    current_app.logger.exception("Tabular query failed")
    return jsonify({"error": f"Tabular query failed: {error}"}), 500


@tools_blueprint.route("/transcribe_media", methods=["POST"])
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
    current_app.logger.exception("Media transcription failed")
    return jsonify({"error": f"Media transcription failed: {error}"}), 500


@tools_blueprint.route("/extract_video_frames", methods=["POST"])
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
    current_app.logger.exception("Video frame extraction failed")
    return jsonify({"error": f"Video frame extraction failed: {error}"}), 500


@tools_blueprint.route("/reverse_image_search", methods=["POST"])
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
    current_app.logger.exception("Reverse image search failed")
    return jsonify({"error": f"Reverse image search failed: {error}"}), 500


@tools_blueprint.route("/serpapi/account", methods=["POST"])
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
    current_app.logger.exception("SerpApi account check failed")
    return jsonify({"error": f"SerpApi account check failed: {error}"}), 500


@tools_blueprint.route("/get_system_info", methods=["POST"])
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
    current_app.logger.exception("System info request failed")
    return jsonify({"error": f"System info lookup failed: {error}"}), 500

  return Response(
    (
      f"data: {json.dumps(event)}\n\n"
      for event in stream_system_info(categories, include_software_versions)
    ),
    mimetype="text/event-stream",
    headers={"Cache-Control": "no-cache, no-transform"},
  )


@tools_blueprint.route("/fetch_web_page", methods=["POST"])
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


@tools_blueprint.route("/search_web", methods=["POST"])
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


@tools_blueprint.route("/search_nearby_places", methods=["POST"])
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


@tools_blueprint.route("/search_place_by_query", methods=["POST"])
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


def register_tools_routes(app: Flask) -> None:
  app.register_blueprint(tools_blueprint)
