from __future__ import annotations

from typing import Any, Dict, List

from backend.core.secrets_store import get_secret, mask_secret_status
from backend.image_gen.providers.gemini import GeminiImageProvider
from backend.image_gen.providers.local_sdcpp import LocalSdcppProvider
from backend.image_gen.providers.openai_provider import OpenAIImageProvider
from backend.image_gen.providers.openrouter import OpenRouterImageProvider

_PROVIDERS = {
    "local_sdcpp": LocalSdcppProvider(),
    "openrouter": OpenRouterImageProvider(),
    "openai": OpenAIImageProvider(),
    "gemini": GeminiImageProvider(),
}


def get_provider(provider_id: str):
    normalized = str(provider_id or "local_sdcpp").strip().lower()
    provider = _PROVIDERS.get(normalized)
    if provider is None:
        raise ValueError(f"Unsupported image generation provider: {provider_id!r}")
    return provider


def list_provider_descriptors() -> List[Dict[str, Any]]:
    descriptors: List[Dict[str, Any]] = []
    for provider in _PROVIDERS.values():
        secret_key = getattr(provider, "secret_key", None)
        status = mask_secret_status(get_secret(secret_key)) if secret_key else {"configured": True, "last4": ""}
        descriptors.append({
            "id": provider.id,
            "name": provider.name,
            "isLocal": bool(provider.is_local),
            "supportsRefEdit": bool(provider.supports_ref_edit),
            "secretKey": secret_key,
            "configured": bool(status["configured"]),
            "last4": str(status["last4"]),
            "defaultModel": str(provider.default_model),
        })
    return descriptors
