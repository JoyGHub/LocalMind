import json
import queue
import re
import threading
from pathlib import Path
from urllib.parse import urlsplit
from flask import Blueprint, Response, jsonify, request, send_from_directory

if __package__:
    from . import generator as image_generator
    from . import installer
    from .catalog import CATALOG_MODELS, catalog_with_disk_status, ensure_model_dirs
    from .model_manager import delete_all_models, delete_model, download_model
    from .storage import (
        MOVE_SAFETY_BUFFER_BYTES,
        _format_gb_label,
        _normalize_drive_id,
        get_active_operation,
        get_all_generated_images_dirs,
        get_drive_disk_usage,
        get_models_dir,
        get_selected_drive,
        get_storage_status,
        move_storage,
        set_storage_drive,
    )
else:
    import generator as image_generator
    import installer
    from catalog import CATALOG_MODELS, catalog_with_disk_status, ensure_model_dirs
    from model_manager import delete_all_models, delete_model, download_model
    from storage import (
        MOVE_SAFETY_BUFFER_BYTES,
        _format_gb_label,
        _normalize_drive_id,
        get_active_operation,
        get_all_generated_images_dirs,
        get_drive_disk_usage,
        get_models_dir,
        get_selected_drive,
        get_storage_status,
        move_storage,
        set_storage_drive,
    )


image_gen_blueprint = Blueprint("image_gen", __name__, url_prefix="/api/image-gen")
ALLOWED_IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
LOCAL_ORIGIN_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _parse_bool_flag(value) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return False


@image_gen_blueprint.route("/generate", methods=["POST"])
def generate():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request"}), 400
    if not str(data.get("prompt") or "").strip():
        return jsonify({"error": "Prompt is required"}), 400

    raw_request_id = data.get("request_id")
    request_id = str(raw_request_id).strip() if raw_request_id is not None else None
    request_id = request_id or None
    client_socket = request.environ.get("werkzeug.socket")

    try:
        if __package__:
            from .generator import GenerationCancelledError, generate_image, generation_request_scope
        else:
            from generator import GenerationCancelledError, generate_image, generation_request_scope
        with generation_request_scope(request_id=request_id, client_socket=client_socket):
            return jsonify(generate_image(data)), 200
    except GenerationCancelledError as error:
        return jsonify({"error": str(error) or "Image generation was cancelled", "cancelled": True}), 499
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Image generation failed"}), 500


@image_gen_blueprint.route("/generate/cancel", methods=["POST"])
def cancel_generate():
    data = request.get_json(silent=True)
    if data is not None and not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request"}), 400

    request_id = None
    if isinstance(data, dict) and data.get("request_id") is not None:
        request_id = str(data.get("request_id")).strip() or None

    if __package__:
        from .generator import cancel_generation_request
    else:
        from generator import cancel_generation_request

    cancelled = cancel_generation_request(request_id)
    response = {"cancelled": cancelled}
    if request_id is not None:
        response["request_id"] = request_id
    return jsonify(response), 200


def _is_allowed_local_origin() -> bool:
    origin = request.headers.get("Origin")
    if not origin:
        return True
    try:
        origin_host = (urlsplit(origin).hostname or "").lower()
    except ValueError:
        return False
    return origin_host in LOCAL_ORIGIN_HOSTS


def _extract_safe_image_filename(raw_ref: str) -> str:
    cleaned = str(raw_ref or "").strip()
    if not cleaned:
        raise ValueError("Invalid image filename")

    if "://" in cleaned:
        parsed = urlsplit(cleaned)
        if (parsed.hostname or "").lower() not in LOCAL_ORIGIN_HOSTS:
            raise ValueError("Only local image references are supported")
        cleaned = parsed.path

    if cleaned.startswith("/api/image-gen/images/"):
        cleaned = cleaned[len("/api/image-gen/images/"):]

    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError("Invalid image filename")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", cleaned) or cleaned in {".", ".."}:
        raise ValueError("Invalid image filename")
    if Path(cleaned).suffix.lower() not in ALLOWED_IMAGE_SUFFIXES:
        raise ValueError("Invalid image file type")
    return cleaned


def _get_image_search_dirs() -> list[Path]:
    return image_generator._get_generated_image_search_dirs()


def _delete_generated_image_file(filename: str) -> bool:
    deleted = False
    for candidate_dir in _get_image_search_dirs():
        if not candidate_dir.is_dir():
            continue
        output_dir = candidate_dir.resolve()
        target = (output_dir / filename).resolve()
        if target.parent == output_dir and target.is_file():
            target.unlink()
            deleted = True
    return deleted


@image_gen_blueprint.route("/images/<path:filename>", methods=["GET"])
def generated_image(filename):
    allowed_suffixes = {".png", ".jpg", ".webp"}
    if not filename or "/" in filename or "\\" in filename:
        return jsonify({"error": "Invalid image filename"}), 400
    if Path(filename).suffix.lower() not in allowed_suffixes:
        return jsonify({"error": "Invalid image file type"}), 400

    for candidate_dir in _get_image_search_dirs():
        output_dir = candidate_dir.resolve()
        target = (output_dir / filename).resolve()
        if target.parent == output_dir and target.is_file():
            return send_from_directory(
                str(output_dir),
                target.name,
                mimetype="image/png" if target.suffix.lower() == ".png" else None,
            )

    return jsonify({"error": "Image not found"}), 404


@image_gen_blueprint.route("/images/<path:filename>", methods=["DELETE"])
def delete_generated_image_route(filename):
    if not _is_allowed_local_origin():
        return jsonify({"error": "Image deletion is available only to the local application."}), 403

    try:
        safe_name = _extract_safe_image_filename(filename)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    if _delete_generated_image_file(safe_name):
        return jsonify({"deleted": True, "fileName": safe_name}), 200
    return jsonify({"error": "Image not found"}), 404


@image_gen_blueprint.route("/images/delete", methods=["POST"])
def delete_generated_images_batch_route():
    if not _is_allowed_local_origin():
        return jsonify({"error": "Image deletion is available only to the local application."}), 403

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request"}), 400

    raw_images = data.get("images")
    if not isinstance(raw_images, list):
        return jsonify({"error": "'images' must be a list of image references"}), 400

    filenames: list[str] = []
    seen: set[str] = set()
    try:
        for item in raw_images:
            if not isinstance(item, str):
                raise ValueError("Image reference must be a string")
            safe_name = _extract_safe_image_filename(item)
            if safe_name not in seen:
                seen.add(safe_name)
                filenames.append(safe_name)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    deleted: list[str] = []
    not_found: list[str] = []
    for safe_name in filenames:
        if _delete_generated_image_file(safe_name):
            deleted.append(safe_name)
        else:
            not_found.append(safe_name)

    return jsonify({
        "deleted": deleted,
        "notFound": not_found,
        "deletedCount": len(deleted),
    }), 200


@image_gen_blueprint.route("/status", methods=["GET"])
def status():
    return jsonify(installer.get_status())


@image_gen_blueprint.route("/storage", methods=["POST"])
def update_storage():
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not str(data.get("drive") or "").strip():
        return jsonify({"error": "Target drive is required"}), 400

    active_op = get_active_operation()
    if active_op:
        return jsonify({"error": f"Cannot change drive while {active_op} is in progress."}), 409

    try:
        set_storage_drive(str(data["drive"]))
        return jsonify(installer.get_status()), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except RuntimeError as error:
        return jsonify({"error": str(error)}), 409
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to update storage drive"}), 500


@image_gen_blueprint.route("/storage/move", methods=["POST"])
def move_storage_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not str(data.get("drive") or "").strip():
        return jsonify({"error": "Target drive is required"}), 400

    active_op = get_active_operation()
    if active_op:
        return jsonify({"error": f"Cannot move files while {active_op} is in progress."}), 409

    try:
        target_drive = _normalize_drive_id(str(data["drive"]))
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    current_drive = get_selected_drive()
    if target_drive == current_drive:
        return jsonify({"error": f"Image generation files are already on {target_drive}."}), 400

    current_storage = get_storage_status()
    total_to_move = int(current_storage.get("totalUsedBytes") or 0)
    free_bytes, total_drive_bytes = get_drive_disk_usage(target_drive)
    if total_drive_bytes <= 0:
        return jsonify({"error": f"Target drive {target_drive} is not accessible."}), 400
    required_bytes = total_to_move + MOVE_SAFETY_BUFFER_BYTES
    if total_to_move > 0 and free_bytes < required_bytes:
        return jsonify({
            "error": (
                f"Not enough free disk space on {target_drive}. "
                f"Need {_format_gb_label(required_bytes)}, only {_format_gb_label(free_bytes)} available."
            )
        }), 400

    def events():
        try:
            for state in stream_move_storage(target_drive):
                yield f"data: {json.dumps(state)}\n\n"
        except Exception as error:
            state = {
                "status": "error",
                "stage": "error",
                "percent": 100,
                "currentItem": "",
                "copiedBytes": 0,
                "totalBytes": 0,
                "message": str(error),
                "error": str(error),
            }
            yield f"data: {json.dumps(state)}\n\n"

    return Response(
        events(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


def stream_move_storage(target_drive: str):
    states = queue.Queue()
    sentinel = object()

    def callback(state):
        states.put(state)

    def run_move():
        try:
            move_storage(target_drive, callback)
        except Exception as error:
            states.put({
                "status": "error",
                "stage": "error",
                "percent": 100,
                "currentItem": "",
                "copiedBytes": 0,
                "totalBytes": 0,
                "message": str(error),
                "error": str(error),
            })
        finally:
            states.put(sentinel)

    threading.Thread(target=run_move, daemon=True).start()
    while True:
        state = states.get()
        if state is sentinel:
            break
        yield state


@image_gen_blueprint.route("/install", methods=["POST"])
def install():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        data = {}
    backend = data.get("backend", "auto")
    allowed = {"auto", "cuda", "vulkan", "metal", "cpu"}
    if backend not in allowed:
        return jsonify({"error": "Invalid image generation backend"}), 400

    hardware = installer.detect_hardware()
    if backend not in hardware["availableBackends"]:
        return jsonify({"error": f"Backend '{backend}' is not available on this platform"}), 400

    active_op = get_active_operation()
    if active_op:
        return jsonify({"error": f"Cannot install while {active_op} is in progress."}), 409

    target_drive = data.get("drive")
    if target_drive is not None and str(target_drive).strip():
        try:
            normalized_target = _normalize_drive_id(str(target_drive))
        except ValueError as error:
            return jsonify({"error": str(error)}), 400
        if normalized_target != get_selected_drive() and get_storage_status().get("hasInstalledData"):
            return jsonify({
                "error": "Uninstall or move the existing image generation installation before changing drives."
            }), 409

    def events():
        try:
            for state in stream_install(backend, target_drive):
                yield f"data: {json.dumps(state)}\n\n"
        except Exception as error:
            state = {
                "status": "error",
                "stage": "error",
                "percent": 100,
                "message": str(error),
                "downloadedBytes": 0,
                "totalBytes": 0,
                "error": str(error),
            }
            yield f"data: {json.dumps(state)}\n\n"

    return Response(
        events(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


def stream_install(backend, target_drive=None):
    states = queue.Queue()
    sentinel = object()

    def callback(state):
        states.put(state)

    def run_install():
        try:
            installer.install(backend, callback, target_drive=target_drive)
        except Exception as error:
            states.put({
                "status": "error",
                "stage": "error",
                "percent": 100,
                "message": str(error),
                "downloadedBytes": 0,
                "totalBytes": 0,
                "error": str(error),
            })
        finally:
            states.put(sentinel)

    threading.Thread(target=run_install, daemon=True).start()
    while True:
        state = states.get()
        if state is sentinel:
            break
        yield state


@image_gen_blueprint.route("/install", methods=["DELETE"])
def uninstall():
    data = request.get_json(silent=True) or {}
    include_models = _parse_bool_flag(
        data.get("includeModels")
        if "includeModels" in data
        else data.get("include_models")
        if "include_models" in data
        else request.args.get("includeModels", request.args.get("include_models", False))
    )
    active_op = get_active_operation()
    if active_op:
        return jsonify({"error": f"Cannot uninstall while {active_op} is in progress."}), 409

    try:
        updated_status = installer.uninstall(include_models=include_models)
        return jsonify({"success": True, "status": updated_status})
    except RuntimeError as error:
        return jsonify({"error": str(error)}), 409
    except Exception as error:
        return jsonify({"error": str(error)}), 500


@image_gen_blueprint.route("/models", methods=["GET"])
def models():
    models_dir = get_models_dir()
    should_create = installer.find_binary() is not None or models_dir.is_dir()
    if should_create:
        ensure_model_dirs()
    model_entries = catalog_with_disk_status(create_dirs=should_create)
    return jsonify({
        "models": model_entries,
        "modelsDir": str(models_dir),
        "installedCount": sum(1 for model in model_entries if model["installed"]),
    })


@image_gen_blueprint.route("/models", methods=["DELETE"])
def delete_all_models_route():
    active_op = get_active_operation()
    if active_op:
        return jsonify({"error": f"Cannot delete models while {active_op} is in progress."}), 409
    try:
        deleted_files = delete_all_models()
        return jsonify({
            "deleted": True,
            "deletedFiles": deleted_files,
            "status": installer.get_status(),
        })
    except RuntimeError as error:
        return jsonify({"error": str(error)}), 409
    except Exception as error:
        return jsonify({"error": str(error)}), 500


@image_gen_blueprint.route("/models/<model_id>/download", methods=["POST"])
def download_model_route(model_id):
    if not any(model["id"] == model_id for model in CATALOG_MODELS):
        return jsonify({"error": "Unknown image model"}), 404

    def events():
        try:
            for progress in download_model(model_id):
                yield f"data: {json.dumps(progress)}\n\n"
        except Exception as error:
            state = {
                "modelId": model_id,
                "stage": "error",
                "fileIndex": 1,
                "totalFiles": 0,
                "fileName": "",
                "percent": 100,
                "downloadedBytes": 0,
                "totalBytes": 0,
                "message": str(error),
                "error": str(error),
            }
            yield f"data: {json.dumps(state)}\n\n"

    return Response(
        events(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


@image_gen_blueprint.route("/models/<model_id>", methods=["DELETE"])
def delete_model_route(model_id):
    try:
        deleted = delete_model(model_id)
        if not deleted:
            return jsonify({"error": "Image model not found"}), 404
        return jsonify({"deleted": True, "modelId": model_id})
    except RuntimeError as error:
        return jsonify({"error": str(error)}), 409
    except Exception as error:
        return jsonify({"error": str(error)}), 500


def register_image_gen_routes(app):
    app.register_blueprint(image_gen_blueprint)
