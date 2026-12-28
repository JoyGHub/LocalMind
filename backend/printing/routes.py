from __future__ import annotations

from flask import Blueprint, Flask, jsonify, request

from backend.core.http_security import enforce_flask_local_request
from backend.printing import image_to_stl, mesh_utils, search, slicers


printing_blueprint = Blueprint("printing", __name__, url_prefix="/api/printing")
printing_blueprint.before_request(enforce_flask_local_request)


def _load_profiles_response(
    slicer_id: str | None,
    custom_path: str | None,
    flatpak_app_id: str | None,
    force_refresh: bool,
):
    provider, info = slicers.resolve_active_slicer(
        slicer_id=slicer_id,
        custom_path=custom_path,
        flatpak_app_id=flatpak_app_id,
        require_cli=False,
    )
    if provider is None or info is None or not info.available:
        return {
            "available": False,
            "slicerId": info.id if info else None,
            "slicerName": info.display_name if info else None,
            "supportsProfileIndex": False,
            "brands": {},
            "filaments": [],
            "processes": [],
            "counts": {"brands": 0, "machines": 0, "filaments": 0, "processes": 0},
            "error": (info.install_hint if info and info.install_hint else "No installed slicer detected."),
        }
    if not info.supports_profile_index:
        return {
            "available": True,
            "slicerId": info.id,
            "slicerName": info.display_name,
            "supportsProfileIndex": False,
            "brands": {},
            "filaments": [],
            "processes": [],
            "counts": {"brands": 0, "machines": 0, "filaments": 0, "processes": 0},
            "error": f"{info.display_name} does not expose indexed profiles (GUI handoff only).",
        }

    indexed = slicers.load_or_refresh_profiles(provider, info, force_refresh=force_refresh)
    return {
        "available": True,
        "supportsProfileIndex": True,
        **indexed,
    }


@printing_blueprint.route("/slicers", methods=["GET"])
def list_slicers_route():
    slicer_id = (request.args.get("slicer_id") or "").strip() or None
    custom_path = (request.args.get("custom_path") or "").strip() or None
    flatpak_app_id = (request.args.get("flatpak_app_id") or "").strip() or None
    try:
        return jsonify(
            slicers.detect_all_slicers(
                custom_path=custom_path,
                preferred_slicer_id=slicer_id,
                flatpak_app_id=flatpak_app_id,
            )
        ), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to detect slicers."}), 500


@printing_blueprint.route("/profiles", methods=["GET"])
def get_profiles_route():
    slicer_id = (request.args.get("slicer_id") or "").strip() or None
    custom_path = (request.args.get("custom_path") or "").strip() or None
    flatpak_app_id = (request.args.get("flatpak_app_id") or "").strip() or None
    try:
        return jsonify(_load_profiles_response(slicer_id, custom_path, flatpak_app_id, force_refresh=False)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to load slicer profiles."}), 500


@printing_blueprint.route("/profiles/refresh", methods=["POST"])
def refresh_profiles_route():
    data = request.get_json(silent=True)
    if data is not None and not isinstance(data, dict):
        return jsonify({"error": "Invalid JSON request body."}), 400
    body = data or {}
    slicer_id = body.get("slicer_id") if isinstance(body.get("slicer_id"), str) else None
    custom_path = body.get("custom_path") if isinstance(body.get("custom_path"), str) else None
    flatpak_app_id = body.get("flatpak_app_id") if isinstance(body.get("flatpak_app_id"), str) else None
    try:
        return jsonify(_load_profiles_response(slicer_id, custom_path, flatpak_app_id, force_refresh=True)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to refresh slicer profiles."}), 500


@printing_blueprint.route("/slice", methods=["POST"])
def slice_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    try:
        return jsonify(slicers.slice_3d_model(data)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except FileNotFoundError as error:
        return jsonify({"error": str(error) or "Staged 3D model file not found."}), 404
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to slice 3D model."}), 500


@printing_blueprint.route("/3mf/inspect", methods=["POST"])
def inspect_3mf_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    try:
        return jsonify(slicers.inspect_3mf_metadata(data)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except FileNotFoundError:
        return jsonify({"error": "Staged 3MF file not found."}), 404
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to inspect 3MF metadata."}), 500


@printing_blueprint.route("/3mf/patch", methods=["POST"])
def patch_3mf_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    try:
        return jsonify(slicers.patch_3mf_settings(data)), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except FileNotFoundError:
        return jsonify({"error": "Staged 3MF file not found."}), 404
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to patch 3MF settings."}), 500


@printing_blueprint.route("/open-in-slicer", methods=["POST"])
def open_in_slicer_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400
    file_ref = data.get("file_ref") or data.get("file_id")
    slicer_id = data.get("slicer_id") if isinstance(data.get("slicer_id"), str) else None
    custom_path = data.get("custom_path") if isinstance(data.get("custom_path"), str) else None
    flatpak_app_id = data.get("flatpak_app_id") if isinstance(data.get("flatpak_app_id"), str) else None
    try:
        return jsonify(
            slicers.open_file_in_slicer(
                file_ref=file_ref,
                slicer_id=slicer_id,
                custom_path=custom_path,
                flatpak_app_id=flatpak_app_id,
            )
        ), 200
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    except FileNotFoundError as error:
        return jsonify({"error": str(error) or "File or slicer not found."}), 404
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to open file in slicer."}), 500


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
