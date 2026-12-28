from __future__ import annotations

import base64
import threading
import time
from typing import Any, Dict, List, Optional

from backend.core.secrets_store import get_secret
from backend.image_gen.providers.base import (
    DEFAULT_HTTP_TIMEOUT,
    MODEL_ID_SAFE_RE,
    QUICK_HTTP_TIMEOUT,
    ImageGenInput,
    ImageGenOutput,
    decode_base64_image,
    extract_http_error,
    normalize_aspect_ratio,
    run_cancellable_http,
)

GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
GEMINI_SUPPORTED_ASPECT_RATIOS = (
    "1:1",
    "16:9",
    "9:16",
    "4:3",
    "3:4",
    "3:2",
    "2:3",
    "4:5",
    "5:4",
    "21:9",
)
_MODELS_CACHE_TTL_SECONDS = 600.0

CURATED_GEMINI_MODELS: List[Dict[str, Any]] = [
    {
        "id": "gemini-3.1-flash-image",
        "name": "Gemini 3.1 Flash Image",
        "supportsText2Img": True,
        "supportsRefEdit": True,
    },
    {
        "id": "gemini-3.1-flash-lite-image",
        "name": "Gemini 3.1 Flash Lite Image",
        "supportsText2Img": True,
        "supportsRefEdit": True,
    },
    {
        "id": "gemini-3-pro-image",
        "name": "Gemini 3 Pro Image",
        "supportsText2Img": True,
        "supportsRefEdit": True,
    },
    {
        "id": "gemini-2.5-flash-image",
        "name": "Gemini 2.5 Flash Image (retires Mar 2027)",
        "supportsText2Img": True,
        "supportsRefEdit": True,
    },
]


def _normalize_gemini_model_id(raw_model_id: str) -> str:
    cleaned = str(raw_model_id or "").strip()
    if cleaned.startswith("models/"):
        cleaned = cleaned[len("models/"):]
    if not cleaned or not MODEL_ID_SAFE_RE.fullmatch(cleaned):
        raise ValueError(f"Invalid Gemini model ID: {raw_model_id!r}")
    return cleaned


class GeminiImageProvider:
    id = "gemini"
    name = "Google Gemini"
    is_local = False
    supports_ref_edit = True
    secret_key = "image_gen_gemini_api_key"
    default_model = "gemini-3.1-flash-image"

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
            raise ValueError("Google Gemini API key is not configured. Add it in Settings \u2192 Image Generation.")
        return stored

    def generate(self, req: ImageGenInput, cancel_event: Optional[threading.Event] = None) -> ImageGenOutput:
        api_key = self._resolve_api_key()
        model_id = _normalize_gemini_model_id(req.model_id or self.default_model)

        parts: List[Dict[str, Any]] = []
        for raw, mime, _size in req.input_images:
            parts.append({
                "inlineData": {
                    "mimeType": mime,
                    "data": base64.b64encode(raw).decode("ascii"),
                }
            })
        parts.append({"text": req.prompt})

        generation_config: Dict[str, Any] = {
            "responseModalities": ["TEXT", "IMAGE"],
        }
        aspect_ratio = normalize_aspect_ratio(
            req.aspect_ratio,
            req.width,
            req.height,
            allowed=GEMINI_SUPPORTED_ASPECT_RATIOS,
        )
        if aspect_ratio:
            generation_config["imageConfig"] = {"aspectRatio": aspect_ratio}

        body: Dict[str, Any] = {
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": generation_config,
        }

        def _call(client):
            # Pass API key via header (never query string) so it cannot leak into URL logs.
            return client.post(
                f"{GEMINI_BASE_URL}/models/{model_id}:generateContent",
                headers={
                    "x-goog-api-key": api_key,
                    "Content-Type": "application/json",
                },
                json=body,
            )

        response = run_cancellable_http(_call, cancel_event=cancel_event, timeout=DEFAULT_HTTP_TIMEOUT)
        if response.status_code >= 400:
            raise RuntimeError(f"Gemini image generation failed ({extract_http_error(response, api_key)}).")

        payload = response.json()
        if not isinstance(payload, dict):
            raise RuntimeError("Gemini returned an unexpected response format.")

        candidates = payload.get("candidates")
        if not isinstance(candidates, list) or not candidates:
            prompt_feedback = payload.get("promptFeedback")
            raise RuntimeError(
                f"Gemini returned no candidates ({prompt_feedback})." if prompt_feedback else "Gemini returned no candidates."
            )

        text_notes: List[str] = []
        for candidate in candidates:
            if not isinstance(candidate, dict):
                continue
            content = candidate.get("content") if isinstance(candidate.get("content"), dict) else {}
            cand_parts = content.get("parts") if isinstance(content.get("parts"), list) else []
            for part in cand_parts:
                if not isinstance(part, dict):
                    continue
                inline = part.get("inlineData") or part.get("inline_data")
                if isinstance(inline, dict):
                    raw_b64 = inline.get("data")
                    if isinstance(raw_b64, str) and raw_b64.strip():
                        mime_hint = str(inline.get("mimeType") or inline.get("mime_type") or "image/png").strip().lower()
                        prefix = f"data:{mime_hint};base64," if not raw_b64.strip().startswith("data:") else ""
                        image_bytes, mime_type = decode_base64_image(f"{prefix}{raw_b64.strip()}")
                        return ImageGenOutput(
                            image_bytes=image_bytes,
                            mime_type=mime_type,
                            model_id=model_id,
                            model_name=model_id,
                            mode="ref_edit" if req.input_images else "txt2img",
                        )
                text_val = part.get("text")
                if isinstance(text_val, str) and text_val.strip():
                    text_notes.append(text_val.strip())

        finish_reason = candidates[0].get("finishReason") if isinstance(candidates[0], dict) else None
        reason_bits = []
        if finish_reason:
            reason_bits.append(f"finishReason={finish_reason}")
        if text_notes:
            reason_bits.append(" ".join(text_notes)[:240])
        suffix = f" ({'; '.join(reason_bits)})" if reason_bits else ""
        raise RuntimeError(f"Gemini returned no image output{suffix}.")

    def list_models(self, refresh: bool = False) -> List[Dict[str, Any]]:
        now = time.monotonic()
        if not refresh:
            with self._cache_lock:
                if self._models_cache is not None and (now - self._models_cache_at) < _MODELS_CACHE_TTL_SECONDS:
                    return [dict(item) for item in self._models_cache]

        merged: Dict[str, Dict[str, Any]] = {item["id"]: dict(item) for item in CURATED_GEMINI_MODELS}
        stored = get_secret(self.secret_key)
        if stored:
            try:
                response = run_cancellable_http(
                    lambda client: client.get(
                        f"{GEMINI_BASE_URL}/models",
                        headers={"x-goog-api-key": stored},
                    ),
                    timeout=QUICK_HTTP_TIMEOUT,
                )
                if response.status_code < 400:
                    payload = response.json()
                    raw_models = payload.get("models") if isinstance(payload, dict) else None
                    if isinstance(raw_models, list):
                        for item in raw_models:
                            if not isinstance(item, dict):
                                continue
                            raw_name = str(item.get("name") or "").strip()
                            model_id = raw_name[len("models/"):] if raw_name.startswith("models/") else raw_name
                            if not model_id or not MODEL_ID_SAFE_RE.fullmatch(model_id):
                                continue
                            methods = item.get("supportedGenerationMethods") or []
                            if "image" not in model_id.lower() or "generateContent" not in methods:
                                continue
                            if model_id not in merged:
                                merged[model_id] = {
                                    "id": model_id,
                                    "name": str(item.get("displayName") or model_id).strip(),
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
                f"{GEMINI_BASE_URL}/models",
                headers={"x-goog-api-key": api_key},
            ),
            timeout=QUICK_HTTP_TIMEOUT,
        )
        if response.status_code >= 400:
            raise RuntimeError(f"Gemini authentication failed ({extract_http_error(response, api_key)}).")
        return {"ok": True, "message": "Connected to Google Gemini."}
