from __future__ import annotations

from flask import Blueprint, Flask, jsonify, request

from backend.core.http_security import enforce_flask_local_request
from backend.printing import image_to_stl, mesh_utils, search


printing_blueprint = Blueprint("printing", __name__, url_prefix="/api/printing")
printing_blueprint.before_request(enforce_flask_local_request)


@printing_blueprint.route("/inspect", methods=["POST"])
def inspect_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    try:
        return jsonify(mesh_utils.inspect_3d_model(data)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except FileNotFoundError:
        return jsonify({"error": "Staged 3D model file not found."}), 404
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to inspect 3D model."}), 500


@printing_blueprint.route("/image-to-stl", methods=["POST"])
def image_to_stl_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    try:
        return jsonify(image_to_stl.convert_image_to_stl(data)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to convert image to STL."}), 500


@printing_blueprint.route("/search", methods=["POST"])
def search_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    try:
        return jsonify(search.search_3d_models(data)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to search 3D models."}), 500


@printing_blueprint.route("/thingiverse/test", methods=["POST"])
def thingiverse_test_route():
    data = request.get_json(silent=True)
    if data is not None and not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request."}), 400
    api_key = None
    if isinstance(data, dict) and data.get("api_key") is not None:
        if not isinstance(data.get("api_key"), str):
            return jsonify({"error": "api_key must be a string."}), 400
        api_key = data["api_key"].strip() or None
    try:
        return jsonify(search.test_thingiverse_token(api_key)), 200
    except ValueError as error:
        return jsonify({"ok": False, "error": str(error)}), 400
    except Exception as error:
        return jsonify({"ok": False, "error": str(error) or "Thingiverse token verification failed."}), 502


def register_printing_routes(app: Flask) -> None:
    app.register_blueprint(printing_blueprint)
