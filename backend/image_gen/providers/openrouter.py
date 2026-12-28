from __future__ import annotations

import base64
import threading
import time
from typing import Any, Dict, List, Optional

from backend.core.secrets_store import get_secret
from backend.image_gen.providers.base import (
    DEFAULT_HTTP_TIMEOUT,
    QUICK_HTTP_TIMEOUT,
    ImageGenInput,
    ImageGenOutput,
    decode_base64_image,
    download_safe_image_url,
    extract_http_error,
    normalize_aspect_ratio,
    parse_positive_cost_usd,
    run_cancellable_http,
)

OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
OPENROUTER_SUPPORTED_ASPECT_RATIOS = (
    "1:1",
    "16:9",
    "9:16",
    "4:3",
    "3:4",
    "3:2",
    "2:3",
    "21:9",
    "9:21",
    "4:5",
    "5:4",
)
_MODELS_CACHE_TTL_SECONDS = 600.0

CURATED_OPENROUTER_MODELS: List[Dict[str, Any]] = [
    {
        "id": "google/gemini-3.1-flash-image",
        "name": "Google: Gemini 3.1 Flash Image",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
    {
        "id": "google/gemini-3.1-flash-lite-image",
        "name": "Google: Gemini 3.1 Flash Lite Image",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
    {
        "id": "google/gemini-3-pro-image",
        "name": "Google: Gemini 3 Pro Image",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
    {
        "id": "openai/gpt-image-2.6-flare",
        "name": "OpenAI: GPT Image 2.6 Flare",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
    {
        "id": "openai/gpt-image-2.6-sunburst",
        "name": "OpenAI: GPT Image 2.6 Sunburst",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
    {
        "id": "black-forest-labs/flux.2-pro",
        "name": "FLUX.2 Pro",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
    {
        "id": "bytedance-seed/seedream-4.5",
        "name": "ByteDance: Seedream 4.5",
        "supportsRefEdit": True,
        "supportsText2Img": True,
    },
]


class OpenRouterImageProvider:
    id = "openrouter"
    name = "OpenRouter"
    is_local = False
    supports_ref_edit = True
    secret_key = "image_gen_openrouter_api_key"
    default_model = "google/gemini-3.1-flash-image"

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
            raise ValueError("OpenRouter API key is not configured. Add it in Settings \u2192 Image Generation.")
        return stored

    def generate(self, req: ImageGenInput, cancel_event: Optional[threading.Event] = None) -> ImageGenOutput:
        api_key = self._resolve_api_key()
        model_id = (req.model_id or self.default_model).strip()
        if not model_id:
            raise ValueError("An OpenRouter image model ID is required.")

        body: Dict[str, Any] = {
            "model": model_id,
            "prompt": req.prompt,
        }
        aspect_ratio = normalize_aspect_ratio(
            req.aspect_ratio,
            req.width,
            req.height,
            allowed=OPENROUTER_SUPPORTED_ASPECT_RATIOS,
        )
        if aspect_ratio:
            body["aspect_ratio"] = aspect_ratio

        if req.input_images:
            body["input_references"] = [
                {
                    "type": "image_url",
                    "image_url": {
                        "url": f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}",
                    },
                }
                for raw, mime, _size in req.input_images
            ]

        def _call(client):
            return client.post(
                f"{OPENROUTER_BASE_URL}/images",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json=body,
            )

        response = run_cancellable_http(_call, cancel_event=cancel_event, timeout=DEFAULT_HTTP_TIMEOUT)
        if response.status_code >= 400:
            raise RuntimeError(f"OpenRouter image generation failed ({extract_http_error(response, api_key)}).")

        payload = response.json()
        if not isinstance(payload, dict):
            raise RuntimeError("OpenRouter returned an unexpected response format.")

        data_items = payload.get("data")
        if not isinstance(data_items, list) or not data_items or not isinstance(data_items[0], dict):
            raise RuntimeError("OpenRouter returned no generated image data.")

        first = data_items[0]
        b64_data = first.get("b64_json")
        image_url = first.get("url")
        if isinstance(b64_data, str) and b64_data.strip():
            image_bytes, mime_type = decode_base64_image(b64_data)
        elif isinstance(image_url, str) and image_url.strip():
            image_bytes, mime_type = download_safe_image_url(image_url, cancel_event=cancel_event)
        else:
            raise RuntimeError("OpenRouter response contained neither b64_json nor image url.")

        usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
        cost_usd = parse_positive_cost_usd(usage.get("cost"))

        return ImageGenOutput(
            image_bytes=image_bytes,
            mime_type=mime_type,
            model_id=model_id,
            model_name=model_id,
            mode="ref_edit" if req.input_images else "txt2img",
            cost_usd=cost_usd,
        )

    def list_models(self, refresh: bool = False) -> List[Dict[str, Any]]:
        now = time.monotonic()
        if not refresh:
            with self._cache_lock:
                if self._models_cache is not None and (now - self._models_cache_at) < _MODELS_CACHE_TTL_SECONDS:
                    return [dict(item) for item in self._models_cache]

        headers: Dict[str, str] = {}
        stored = get_secret(self.secret_key)
        if stored:
            headers["Authorization"] = f"Bearer {stored}"

        try:
            response = run_cancellable_http(
                lambda client: client.get(f"{OPENROUTER_BASE_URL}/images/models", headers=headers),
                timeout=QUICK_HTTP_TIMEOUT,
            )
            if response.status_code >= 400:
                return [dict(item) for item in CURATED_OPENROUTER_MODELS]
            payload = response.json()
            raw_models = payload.get("data") if isinstance(payload, dict) else None
            if not isinstance(raw_models, list):
                return [dict(item) for item in CURATED_OPENROUTER_MODELS]

            parsed: List[Dict[str, Any]] = []
            seen: set[str] = set()
            for item in raw_models:
                if not isinstance(item, dict):
                    continue
                model_id = str(item.get("id") or "").strip()
                if not model_id or model_id in seen:
                    continue
                seen.add(model_id)
                arch = item.get("architecture") if isinstance(item.get("architecture"), dict) else {}
                input_modalities = arch.get("input_modalities") if isinstance(arch.get("input_modalities"), list) else []
                supported_params = item.get("supported_parameters") if isinstance(item.get("supported_parameters"), dict) else {}
                supports_ref = ("image" in input_modalities) or ("input_references" in supported_params)
                parsed.append({
                    "id": model_id,
                    "name": str(item.get("name") or model_id).strip(),
                    "supportsText2Img": True,
                    "supportsRefEdit": bool(supports_ref),
                })

            if parsed:
                parsed.sort(key=lambda m: m["name"].lower())
                with self._cache_lock:
                    self._models_cache = [dict(item) for item in parsed]
                    self._models_cache_at = now
                return parsed
        except Exception:
            pass

        return [dict(item) for item in CURATED_OPENROUTER_MODELS]

    def test_connection(self, api_key_override: Optional[str] = None) -> Dict[str, Any]:
        api_key = self._resolve_api_key(api_key_override)
        response = run_cancellable_http(
            lambda client: client.get(
                f"{OPENROUTER_BASE_URL}/key",
                headers={"Authorization": f"Bearer {api_key}"},
            ),
            timeout=QUICK_HTTP_TIMEOUT,
        )
        if response.status_code >= 400:
            raise RuntimeError(f"OpenRouter authentication failed ({extract_http_error(response, api_key)}).")
        label = ""
        try:
            payload = response.json()
            if isinstance(payload, dict) and isinstance(payload.get("data"), dict):
                label = str(payload["data"].get("label") or "").strip()
        except Exception:
            pass
        message = f"Connected to OpenRouter ({label})." if label else "Connected to OpenRouter."
        return {"ok": True, "message": message}
