from __future__ import annotations

from flask import Blueprint, Flask, jsonify, request

if __package__ and "." in __package__:
    from ..http_security import enforce_flask_local_request
    from .browser import get_pdf_browser_status
    from .renderer import PdfGenerationError, generate_pdf
elif __package__:
    from http_security import enforce_flask_local_request
    from .browser import get_pdf_browser_status
    from .renderer import PdfGenerationError, generate_pdf
else:
    from http_security import enforce_flask_local_request
    from browser import get_pdf_browser_status
    from renderer import PdfGenerationError, generate_pdf


pdf_blueprint = Blueprint("pdf", __name__, url_prefix="/api/pdf")
pdf_blueprint.before_request(enforce_flask_local_request)


@pdf_blueprint.route("/status", methods=["GET"])
def pdf_status_route():
    browser_path = request.args.get("browser_path", type=str)
    return jsonify(get_pdf_browser_status(custom_path=browser_path)), 200


@pdf_blueprint.route("/generate", methods=["POST"])
def pdf_generate_route():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify({"error": "A JSON request body is required."}), 400

    try:
        result = generate_pdf(
            mode=data.get("mode", "html"),
            html=data.get("html") or "",
            css=data.get("css") or "",
            pages=data.get("pages", 1),
            filename=data.get("filename"),
            page_size=data.get("page_size", "A4"),
            orientation=data.get("orientation", "portrait"),
            margins=data.get("margins"),
            print_background=data.get("print_background", True),
            image_map=data.get("image_map"),
            browser_path=data.get("browser_path"),
        )
        return jsonify(result), 200
    except PdfGenerationError as error:
        return jsonify({"error": str(error)}), 400
    except Exception as error:
        return jsonify({"error": str(error) or "Failed to generate PDF."}), 500


def register_pdf_routes(app: Flask) -> None:
    app.register_blueprint(pdf_blueprint)
