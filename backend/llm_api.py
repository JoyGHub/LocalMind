from flask import Flask
from flask_cors import CORS

from backend.core.http_security import (
  CORS_ALLOWED_HEADERS,
  CORS_ALLOWED_METHODS,
  LOCAL_ORIGIN_PATTERN,
  enforce_flask_local_request,
)
from backend.core.routes import register_core_routes
from backend.files.routes import register_files_routes
from backend.image_gen.routes import register_image_gen_routes
from backend.ollama.routes import register_ollama_routes
from backend.pdf_gen.routes import register_pdf_routes
from backend.printing.routes import register_printing_routes
from backend.searxng.routes import register_searxng_routes
from backend.tools.routes import register_tools_routes
from backend.upscaler.routes import register_upscaler_routes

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

register_core_routes(app)
register_ollama_routes(app)
register_tools_routes(app)
register_files_routes(app)
register_image_gen_routes(app)
register_pdf_routes(app)
register_printing_routes(app)
register_searxng_routes(app)
register_upscaler_routes(app)

if __name__ == "__main__":
  app.run(host="127.0.0.1", port=5000)
