import json
import queue
import re
import threading
from pathlib import Path
from typing import List
from urllib.parse import urlsplit
from flask import Blueprint, Response, jsonify, request, send_from_directory

if __package__:
    from . import catalog, installer, runner
else:
    import catalog
    import installer
    import runner


upscaler_blueprint = Blueprint("upscaler", __name__, url_prefix="/api/upscale")
ALLOWED_SERVED_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp"}
LOCAL_ORIGIN_HOSTS = {"localhost", "127.0.0.1", "::1"}


def _is_allowed_local_origin() -> bool:
    origin = request.headers.get("Origin")
    if not origin:
        return True
    try:
        origin_host = (urlsplit(origin).hostname or "").lower()
    except ValueError:
        return False
    return origin_host in LOCAL_ORIGIN_HOSTS


def _extract_safe_upscale_filename(raw_ref: str, expected_prefixes: tuple[str, ...], allow_bare_id: bool = False) -> str:
    cleaned = str(raw_ref or "").strip()
    if not cleaned:
        raise ValueError("Invalid image filename")

    if "://" in cleaned:
        parsed = urlsplit(cleaned)
        if (parsed.hostname or "").lower() not in LOCAL_ORIGIN_HOSTS:
            raise ValueError("Only local image references are supported")
        cleaned = parsed.path

    for prefix in expected_prefixes:
        if cleaned.startswith(prefix):
            cleaned = cleaned[len(prefix):]
            break

    if not cleaned or "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError("Invalid image filename")
    if not re.fullmatch(r"[A-Za-z0-9._-]+", cleaned) or cleaned in {".", ".."}:
        raise ValueError("Invalid image filename")

    suffix = Path(cleaned).suffix.lower()
    if suffix:
        if suffix not in ALLOWED_SERVED_SUFFIXES:
            raise ValueError("Invalid image file type")
    elif not allow_bare_id:
        raise ValueError("Invalid image file type")

    return cleaned


def _delete_safe_image(directories: List[Path], filename: str, allow_bare_id: bool = False) -> bool:
    has_suffix = Path(filename).suffix.lower() in ALLOWED_SERVED_SUFFIXES
    candidate_names = [filename] if has_suffix else (
        [f"{filename}.png", f"{filename}.jpg", f"{filename}.jpeg", f"{filename}.webp"] if allow_bare_id else []
    )
    deleted = False
    for directory in directories:
        if not directory.is_dir():
            continue
        base_dir = directory.resolve()
        for name in candidate_names:
            target = (base_dir / name).resolve()
            if target.parent == base_dir and target.is_file():
                target.unlink()
                deleted = True
    return deleted


def _serve_safe_image(directory: Path, filename: str):
    if not filename or "/" in filename or "\\" in filename or ".." in filename:
        return jsonify({"error": "Invalid image filename"}), 400
    if Path(filename).suffix.lower() not in ALLOWED_SERVED_SUFFIXES:
        return jsonify({"error": "Invalid image file type"}), 400

    base_dir = directory.resolve()
    target = (base_dir / filename).resolve()
    if target.parent != base_dir or not target.is_file():
        return jsonify({"error": "Image not found"}), 404

    mimetype = "image/png" if target.suffix.lower() == ".png" else None
    return send_from_directory(str(base_dir), target.name, mimetype=mimetype)


@upscaler_blueprint.route("/status", methods=["GET"])
def status():
    return jsonify(installer.get_status()), 200


@upscaler_blueprint.route("/install", methods=["POST"])
def install_route():
    def stream_events():
        states = queue.Queue()
        sentinel = object()

        def callback(state):
            states.put(state)

        def run_install():
            try:
                installer.install(callback)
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
            yield f"data: {json.dumps(state)}\n\n"

    return Response(
        stream_events(),
        mimetype="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform"},
    )


@upscaler_blueprint.route("/install", methods=["DELETE"])
def uninstall_route():
    try:
        updated_status = installer.uninstall()
        return jsonify({"success": True, "status": updated_status}), 200
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to uninstall upscayl-ncnn"}), 500


@upscaler_blueprint.route("/models", methods=["GET"])
def models_route():
    models_dir = catalog._active_models_dir()
    entries = catalog.catalog_with_disk_status(create_dirs=False)
    return jsonify({
        "models": entries,
        "modelsDir": str(models_dir),
        "installedCount": sum(1 for entry in entries if entry.get("installed")),
    }), 200


@upscaler_blueprint.route("/models/<model_id>/download", methods=["POST"])
def download_model_route(model_id: str):
    if not catalog.find_catalog_model(model_id):
        return jsonify({"error": f"Unknown upscaler model: {model_id}"}), 404

    def events():
        try:
            for progress in catalog.download_model(model_id):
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


@upscaler_blueprint.route("/models/<model_id>", methods=["DELETE"])
def delete_model_route(model_id: str):
    try:
        deleted = catalog.delete_model(model_id)
        if not deleted:
            return jsonify({"error": "Upscaler model not found in models/upscale"}), 404
        return jsonify({"deleted": True, "modelId": model_id}), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to delete upscaler model"}), 500


@upscaler_blueprint.route("/upload", methods=["POST"])
def upload_route():
    try:
        if "file" in request.files:
            uploaded = request.files["file"]
            raw_bytes = uploaded.read()
        else:
            data = request.get_json(silent=True)
            if not isinstance(data, dict) or not str(data.get("image_base64") or "").strip():
                return jsonify({"error": "Provide a multipart 'file' or JSON 'image_base64'."}), 400
            raw_bytes = runner.decode_base64_image(str(data["image_base64"]))

        result = runner.save_uploaded_image_bytes(raw_bytes)
        return jsonify(result), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to upload image"}), 500


@upscaler_blueprint.route("/uploads/<path:filename>", methods=["GET"])
def serve_upload_route(filename: str):
    return _serve_safe_image(catalog._active_uploads_dir(), filename)


@upscaler_blueprint.route("/uploads/<path:filename>", methods=["DELETE"])
def delete_upload_route(filename: str):
    if not _is_allowed_local_origin():
        return jsonify({"error": "Image deletion is available only to the local application."}), 403
    try:
        safe_name = _extract_safe_upscale_filename(filename, ("/api/upscale/uploads/",), allow_bare_id=True)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    if _delete_safe_image([catalog._active_uploads_dir()], safe_name, allow_bare_id=True):
        return jsonify({"deleted": True, "fileName": safe_name}), 200
    return jsonify({"error": "Image not found"}), 404


@upscaler_blueprint.route("/images/<path:filename>", methods=["GET"])
def serve_upscaled_image_route(filename: str):
    return _serve_safe_image(catalog._active_generated_images_dir(), filename)


@upscaler_blueprint.route("/images/<path:filename>", methods=["DELETE"])
def delete_upscaled_image_route(filename: str):
    if not _is_allowed_local_origin():
        return jsonify({"error": "Image deletion is available only to the local application."}), 403
    try:
        safe_name = _extract_safe_upscale_filename(filename, ("/api/upscale/images/",), allow_bare_id=False)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    if _delete_safe_image(catalog.get_all_generated_images_dirs(), safe_name, allow_bare_id=False):
        return jsonify({"deleted": True, "fileName": safe_name}), 200
    return jsonify({"error": "Image not found"}), 404


@upscaler_blueprint.route("/files/delete", methods=["POST"])
def delete_upscale_files_batch_route():
    if not _is_allowed_local_origin():
        return jsonify({"error": "Image deletion is available only to the local application."}), 403

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request"}), 400

    raw_images = data.get("images") or []
    raw_uploads = data.get("uploads") or []
    raw_files = data.get("files") or []
    if not isinstance(raw_images, list) or not isinstance(raw_uploads, list) or not isinstance(raw_files, list):
        return jsonify({"error": "'images', 'uploads', and 'files' must be lists"}), 400

    image_names: list[str] = []
    upload_names: list[str] = []
    seen_images: set[str] = set()
    seen_uploads: set[str] = set()

    try:
        for item in raw_images:
            if not isinstance(item, str):
                raise ValueError("Image reference must be a string")
            name = _extract_safe_upscale_filename(item, ("/api/upscale/images/",), allow_bare_id=False)
            if name not in seen_images:
                seen_images.add(name)
                image_names.append(name)

        for item in raw_uploads:
            if not isinstance(item, str):
                raise ValueError("Upload reference must be a string")
            name = _extract_safe_upscale_filename(item, ("/api/upscale/uploads/",), allow_bare_id=True)
            if name not in seen_uploads:
                seen_uploads.add(name)
                upload_names.append(name)

        for item in raw_files:
            if not isinstance(item, str):
                raise ValueError("File reference must be a string")
            cleaned = item.strip()
            path_part = urlsplit(cleaned).path if "://" in cleaned else cleaned
            if "/api/upscale/uploads/" in path_part:
                name = _extract_safe_upscale_filename(cleaned, ("/api/upscale/uploads/",), allow_bare_id=True)
                if name not in seen_uploads:
                    seen_uploads.add(name)
                    upload_names.append(name)
            else:
                name = _extract_safe_upscale_filename(cleaned, ("/api/upscale/images/",), allow_bare_id=False)
                if name not in seen_images:
                    seen_images.add(name)
                    image_names.append(name)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    deleted: list[str] = []
    not_found: list[str] = []
    gen_dirs = catalog.get_all_generated_images_dirs()
    upload_dirs = [catalog._active_uploads_dir()]

    for name in image_names:
        if _delete_safe_image(gen_dirs, name, allow_bare_id=False):
            deleted.append(name)
        else:
            not_found.append(name)

    for name in upload_names:
        if _delete_safe_image(upload_dirs, name, allow_bare_id=True):
            deleted.append(name)
        else:
            not_found.append(name)

    return jsonify({
        "deleted": deleted,
        "notFound": not_found,
        "deletedCount": len(deleted),
    }), 200


@upscaler_blueprint.route("/run", methods=["POST"])
def run_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request"}), 400

    raw_request_id = data.get("request_id")
    request_id = str(raw_request_id).strip() if raw_request_id is not None else None
    request_id = request_id or None
    client_socket = request.environ.get("werkzeug.socket")

    try:
        with runner.upscale_request_scope(request_id=request_id, client_socket=client_socket):
            return jsonify(runner.run_upscale(data)), 200
    except runner.UpscaleCancelledError as error:
        return jsonify({"error": str(error) or "Image upscaling was cancelled", "cancelled": True}), 499
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Image upscaling failed"}), 500


@upscaler_blueprint.route("/run/cancel", methods=["POST"])
def cancel_run_route():
    data = request.get_json(silent=True)
    if data is not None and not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request"}), 400

    request_id = None
    if isinstance(data, dict) and data.get("request_id") is not None:
        request_id = str(data.get("request_id")).strip() or None

    cancelled = runner.cancel_upscale_request(request_id)
    response = {"cancelled": cancelled}
    if request_id is not None:
        response["request_id"] = request_id
    return jsonify(response), 200


def register_upscaler_routes(app):
    app.register_blueprint(upscaler_blueprint)
