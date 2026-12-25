from __future__ import annotations

from urllib.parse import urlsplit
from flask import Blueprint, Flask, jsonify, request, send_from_directory

if __package__:
    from . import storage
else:
    import storage


files_blueprint = Blueprint("files", __name__, url_prefix="/api/files")


def _is_allowed_local_origin() -> bool:
    origin = request.headers.get("Origin")
    if not origin:
        return True
    try:
        origin_host = (urlsplit(origin).hostname or "").lower()
    except ValueError:
        return False
    return origin_host in storage.LOCAL_ORIGIN_HOSTS


def _extract_delete_ref(raw_ref: str) -> str:
    cleaned = str(raw_ref or "").strip()
    if not cleaned:
        raise ValueError("Invalid file reference.")

    if "://" in cleaned:
        parsed = urlsplit(cleaned)
        if (parsed.hostname or "").lower() not in storage.LOCAL_ORIGIN_HOSTS:
            raise ValueError("Only local file references are supported.")
        cleaned = parsed.path

    return storage.extract_safe_filename(cleaned, allow_bare_prefix=True)


@files_blueprint.route("/upload", methods=["POST"])
def upload_file_route():
    if not _is_allowed_local_origin():
        return jsonify({"error": "File uploads are available only to the local application."}), 403

    uploaded = request.files.get("file")
    if uploaded is None or not uploaded.filename:
        return jsonify({"error": "A multipart 'file' field is required."}), 400

    try:
        _, _, max_bytes = storage.validate_upload_metadata(uploaded.filename)
        raw_bytes = uploaded.stream.read(max_bytes + 1)
        result = storage.save_staged_file_bytes(
            raw_bytes,
            original_name=uploaded.filename,
            mime_type=uploaded.mimetype,
        )
        return jsonify(result), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to upload file."}), 500


@files_blueprint.route("/<path:filename>", methods=["GET"])
def serve_file_route(filename: str):
    if not _is_allowed_local_origin():
        return jsonify({"error": "File access is available only to the local application."}), 403

    try:
        safe_name = storage.extract_safe_filename(filename, allow_bare_prefix=False)
        target = storage.resolve_staged_file_path(safe_name)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except FileNotFoundError:
        return jsonify({"error": "File not found."}), 404

    response = send_from_directory(
        str(target.parent),
        target.name,
        as_attachment=True,
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@files_blueprint.route("/<path:filename>", methods=["DELETE"])
def delete_file_route(filename: str):
    if not _is_allowed_local_origin():
        return jsonify({"error": "File deletion is available only to the local application."}), 403

    try:
        safe_name = storage.extract_safe_filename(filename, allow_bare_prefix=False)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    if storage.delete_staged_file(safe_name):
        return jsonify({"deleted": True, "fileName": safe_name}), 200
    return jsonify({"error": "File not found."}), 404


@files_blueprint.route("/delete", methods=["POST"])
def delete_files_batch_route():
    if not _is_allowed_local_origin():
        return jsonify({"error": "File deletion is available only to the local application."}), 403

    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400

    raw_files = data.get("files")
    if not isinstance(raw_files, list):
        return jsonify({"error": "'files' must be a list."}), 400

    names: list[str] = []
    seen: set[str] = set()
    for item in raw_files:
        if not isinstance(item, str):
            continue
        try:
            name = _extract_delete_ref(item)
        except ValueError:
            continue
        if name not in seen:
            seen.add(name)
            names.append(name)

    deleted: list[str] = []
    not_found: list[str] = []
    for name in names:
        if storage.delete_staged_file(name):
            deleted.append(name)
        else:
            not_found.append(name)

    return jsonify({
        "deleted": deleted,
        "notFound": not_found,
        "deletedCount": len(deleted),
    }), 200


def register_files_routes(app: Flask) -> None:
    app.register_blueprint(files_blueprint)
