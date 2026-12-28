from __future__ import annotations

import threading
import time
from typing import Any, Dict, List, Optional

from backend.core.secrets_store import get_secret
from backend.image_gen.providers.base import (
    DEFAULT_HTTP_TIMEOUT,
    EXT_TO_MIME,
    QUICK_HTTP_TIMEOUT,
    ImageGenInput,
    ImageGenOutput,
    decode_base64_image,
    download_safe_image_url,
    extract_http_error,
    run_cancellable_http,
)

OPENAI_BASE_URL = "https://api.openai.com/v1"
_MODELS_CACHE_TTL_SECONDS = 600.0
_MIME_TO_EXT = {v: k for k, v in EXT_TO_MIME.items() if k != ".jpeg"}

# Active GPT-Image lineup as of Dec 2026 (dall-e-2, dall-e-3, gpt-image-1, gpt-image-1-mini, gpt-image-1.5 are retired).
CURATED_OPENAI_MODELS: List[Dict[str, Any]] = [
    {
        "id": "gpt-image-2.6-flare",
        "name": "GPT Image 2.6 Flare",
        "supportsText2Img": True,
        "supportsRefEdit": True,
    },
    {
        "id": "gpt-image-2.6-sunburst",
        "name": "GPT Image 2.6 Sunburst",
        "supportsText2Img": True,
        "supportsRefEdit": True,
    },
]

_RETIRED_OPENAI_MODELS = frozenset({
    "dall-e-2",
    "dall-e-3",
    "gpt-image-1",
    "gpt-image-1-mini",
    "gpt-image-1.5",
    "chatgpt-image-latest",
})


def _resolve_openai_size(req: ImageGenInput) -> str:
    ratio = (req.aspect_ratio or "").strip()
    if ratio == "1:1":
        return "1024x1024"
    if ratio in ("16:9", "4:3", "3:2"):
        return "1536x1024"
    if ratio in ("9:16", "3:4", "2:3"):
        return "1024x1536"
    if req.width and req.height and req.width > 0 and req.height > 0:
        wh_ratio = req.width / req.height
        if wh_ratio > 1.2:
            return "1536x1024"
        if wh_ratio < 0.83:
            return "1024x1536"
        return "1024x1024"
    return "auto" if req.input_images else "1024x1024"


class OpenAIImageProvider:
    id = "openai"
    name = "OpenAI"
    is_local = False
    supports_ref_edit = True
    secret_key = "image_gen_openai_api_key"
    default_model = "gpt-image-2.6-flare"

    def __init__(self) -> None:
        self._cache_lock = threading.Lock()
        self._models_cache: Optional[List[Dict[str, Any]]] = None
        self._models_cache_at = 0.0

    def _resolve_api_key(self, override: Optional[str] = None) -> str:
        cleaned = (override or "").strip()
        if cleaned:
            return cleaned
        stored = get_secret(self.secret_key)
        if not stored:
            raise ValueError("OpenAI API key is not configured. Add it in Settings \u2192 Image Generation.")
        return stored

    def generate(self, req: ImageGenInput, cancel_event: Optional[threading.Event] = None) -> ImageGenOutput:
        api_key = self._resolve_api_key()
        model_id = (req.model_id or self.default_model).strip()
        if not model_id:
            raise ValueError("An OpenAI image model ID is required.")

        size = _resolve_openai_size(req)
        headers = {"Authorization": f"Bearer {api_key}"}

        if req.input_images:
            # GPT-Image models return b64_json by default; do NOT pass response_format (can return 400).
            # Use 'image' for a single file and 'image[]' for multiple files (never mix both).
            field_name = "image" if len(req.input_images) == 1 else "image[]"
            files = []
            for idx, (raw, mime, _size) in enumerate(req.input_images):
                ext = _MIME_TO_EXT.get(mime, ".png")
                files.append((field_name, (f"input_{idx}{ext}", raw, mime)))
            form_data = {
                "model": model_id,
                "prompt": req.prompt,
                "size": size,
            }

            def _call_edit(client):
                return client.post(
                    f"{OPENAI_BASE_URL}/images/edits",
                    headers=headers,
                    data=form_data,
                    files=files,
                )

            response = run_cancellable_http(_call_edit, cancel_event=cancel_event, timeout=DEFAULT_HTTP_TIMEOUT)
        else:
            body: Dict[str, Any] = {
                "model": model_id,
                "prompt": req.prompt,
                "size": size,
            }

            def _call_gen(client):
                return client.post(
                    f"{OPENAI_BASE_URL}/images/generations",
                    headers={**headers, "Content-Type": "application/json"},
                    json=body,
                )

            response = run_cancellable_http(_call_gen, cancel_event=cancel_event, timeout=DEFAULT_HTTP_TIMEOUT)

        if response.status_code >= 400:
            raise RuntimeError(f"OpenAI image generation failed ({extract_http_error(response, api_key)}).")

        payload = response.json()
        if not isinstance(payload, dict):
            raise RuntimeError("OpenAI returned an unexpected response format.")

        data_items = payload.get("data")
        if not isinstance(data_items, list) or not data_items or not isinstance(data_items[0], dict):
            raise RuntimeError("OpenAI returned no generated image data.")

        first = data_items[0]
        b64_data = first.get("b64_json")
        image_url = first.get("url")
        if isinstance(b64_data, str) and b64_data.strip():
            image_bytes, mime_type = decode_base64_image(b64_data)
        elif isinstance(image_url, str) and image_url.strip():
            image_bytes, mime_type = download_safe_image_url(image_url, cancel_event=cancel_event)
        else:
            raise RuntimeError("OpenAI response contained neither b64_json nor image url.")

        return ImageGenOutput(
            image_bytes=image_bytes,
            mime_type=mime_type,
            model_id=model_id,
            model_name=model_id,
            mode="ref_edit" if req.input_images else "txt2img",
        )

    def list_models(self, refresh: bool = False) -> List[Dict[str, Any]]:
        now = time.monotonic()
        if not refresh:
            with self._cache_lock:
                if self._models_cache is not None and (now - self._models_cache_at) < _MODELS_CACHE_TTL_SECONDS:
                    return [dict(item) for item in self._models_cache]

        merged: Dict[str, Dict[str, Any]] = {item["id"]: dict(item) for item in CURATED_OPENAI_MODELS}
        stored = get_secret(self.secret_key)
        if stored:
            try:
                response = run_cancellable_http(
                    lambda client: client.get(
                        f"{OPENAI_BASE_URL}/models",
                        headers={"Authorization": f"Bearer {stored}"},
                    ),
                    timeout=QUICK_HTTP_TIMEOUT,
                )
                if response.status_code < 400:
                    payload = response.json()
                    raw_models = payload.get("data") if isinstance(payload, dict) else None
                    if isinstance(raw_models, list):
                        for item in raw_models:
                            if not isinstance(item, dict):
                                continue
                            model_id = str(item.get("id") or "").strip()
                            if not model_id or model_id in _RETIRED_OPENAI_MODELS:
                                continue
                            lower = model_id.lower()
                            if lower.startswith("gpt-image") and model_id not in merged:
                                merged[model_id] = {
                                    "id": model_id,
                                    "name": model_id,
                                    "supportsText2Img": True,
                                    "supportsRefEdit": True,
                                }
            except Exception:
                pass

        result = list(merged.values())
        with self._cache_lock:
            self._models_cache = [dict(item) for item in result]
            self._models_cache_at = now
        return result

    def test_connection(self, api_key_override: Optional[str] = None) -> Dict[str, Any]:
        api_key = self._resolve_api_key(api_key_override)
        response = run_cancellable_http(
            lambda client: client.get(
                f"{OPENAI_BASE_URL}/models",
                headers={"Authorization": f"Bearer {api_key}"},
            ),
            timeout=QUICK_HTTP_TIMEOUT,
        )
        if response.status_code >= 400:
            raise RuntimeError(f"OpenAI authentication failed ({extract_http_error(response, api_key)}).")
        return {"ok": True, "message": "Connected to OpenAI."}
