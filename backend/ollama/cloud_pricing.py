"""Ollama Cloud model pricing resolver with 4-tier fallback and disk caching.

Tiers:
1. Cached live fetch from https://ollama.com/pricing and https://ollama.com/library/<model>
2. Structured JSON fallback from https://models.dev/api.json (ollama-cloud provider)
3. Bundled static snapshot in backend/data/cloud_pricing_fallback.json
4. (Applied on frontend) User custom rate overrides in Settings
"""

from __future__ import annotations

from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import threading
import time
from typing import Any, Iterable

import httpx

OLLAMA_PRICING_URL = "https://ollama.com/pricing"
OLLAMA_LIBRARY_BASE_URL = "https://ollama.com/library"
MODELS_DEV_URL = "https://models.dev/api.json"

CACHE_TTL_SECONDS = 24 * 60 * 60  # 24 hours
HTTP_TIMEOUT_SECONDS = 10.0

REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_CACHE_PATH = REPO_ROOT / "data" / "cloud_pricing_cache.json"
DEFAULT_FALLBACK_PATH = Path(__file__).resolve().parents[1] / "data" / "cloud_pricing_fallback.json"

_PRICE_VALUE_RE = re.compile(r"\$\s*(\d+(?:\.\d+)?)")
_TAG_STRIP_RE = re.compile(r"<[^>]+>")
_SAFE_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9._:/-]+$")

_cache_lock = threading.Lock()


def _utc_now_iso() -> str:
  return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def normalize_cloud_model_key(model_name: str) -> str:
  """Normalize an Ollama cloud model identifier for lookup.

  Examples:
    'beam:cloud' -> 'beam'
    'qwen3-coder:480b-cloud' -> 'qwen3-coder:480b'
    'deepseek-v3.1:671b-cloud' -> 'deepseek-v3.1:671b'
  """
  if not isinstance(model_name, str):
    return ""
  cleaned = model_name.strip().lower()
  if cleaned.endswith(":cloud"):
    return cleaned[: -len(":cloud")]
  if cleaned.endswith("-cloud"):
    return cleaned[: -len("-cloud")]
  return cleaned


def get_base_model_name(model_name: str) -> str:
  """Return the library base name (before ':') for a model identifier."""
  normalized = normalize_cloud_model_key(model_name)
  return normalized.split(":", 1)[0].strip()


def candidate_lookup_keys(model_name: str) -> list[str]:
  """Return ordered lookup keys from most specific to most general."""
  if not isinstance(model_name, str):
    return []
  raw = model_name.strip().lower()
  if not raw:
    return []
  normalized = normalize_cloud_model_key(raw)
  base = get_base_model_name(raw)
  keys: list[str] = []
  for key in (raw, normalized, base):
    if key and key not in keys:
      keys.append(key)
  return keys


def is_cloud_model_name(model_name: str) -> bool:
  if not isinstance(model_name, str):
    return False
  lower = model_name.strip().lower()
  return lower.endswith(":cloud") or lower.endswith("-cloud")


def _build_entry(
  model: str,
  input_rate: float,
  output_rate: float,
  cached_rate: float | None = None,
  source: str = "ollama",
  updated_at: str | None = None,
) -> dict[str, Any]:
  entry: dict[str, Any] = {
    "model": model,
    "inputPerMillion": round(float(input_rate), 6),
    "outputPerMillion": round(float(output_rate), 6),
    "source": source,
    "updatedAt": updated_at or _utc_now_iso(),
  }
  if cached_rate is not None:
    entry["cachedInputPerMillion"] = round(float(cached_rate), 6)
  return entry


def parse_ollama_model_page_html(html: str, model_key: str, updated_at: str | None = None) -> dict[str, Any] | None:
  """Parse a model's 'Cost /1M tokens' card from an ollama.com/library/<model> page."""
  if not isinstance(html, str) or not html:
    return None

  text = _TAG_STRIP_RE.sub(" ", html)
  text = re.sub(r"\s+", " ", text)

  # Look for a "Cost /1M tokens" section followed by dollar figures and labels.
  cost_match = re.search(
    r"Cost\s*/\s*1M\s*tokens(.{0,260})",
    text,
    flags=re.IGNORECASE,
  )
  if not cost_match:
    return None

  snippet = cost_match.group(1)

  input_match = re.search(r"\$\s*(\d+(?:\.\d+)?)\s*(?:input|uncached)", snippet, flags=re.IGNORECASE)
  cached_match = re.search(r"\$\s*(\d+(?:\.\d+)?)\s*(?:cached|cache\s*read)", snippet, flags=re.IGNORECASE)
  output_match = re.search(r"\$\s*(\d+(?:\.\d+)?)\s*output", snippet, flags=re.IGNORECASE)

  if input_match and output_match:
    return _build_entry(
      model=model_key,
      input_rate=float(input_match.group(1)),
      cached_rate=float(cached_match.group(1)) if cached_match else None,
      output_rate=float(output_match.group(1)),
      source="ollama",
      updated_at=updated_at,
    )

  return None


def parse_ollama_pricing_page_html(html: str, updated_at: str | None = None) -> dict[str, dict[str, Any]]:
  """Parse table rows from https://ollama.com/pricing into a normalized model pricing map."""
  if not isinstance(html, str) or not html:
    return {}

  results: dict[str, dict[str, Any]] = {}
  ts = updated_at or _utc_now_iso()

  for row_html in re.findall(r"<tr[^>]*>(.*?)</tr>", html, flags=re.IGNORECASE | re.DOTALL):
    cells = [
      re.sub(r"\s+", " ", _TAG_STRIP_RE.sub(" ", cell)).strip()
      for cell in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", row_html, flags=re.IGNORECASE | re.DOTALL)
    ]
    if len(cells) < 3:
      continue

    model_cell = cells[0].strip()
    if not model_cell or model_cell.lower() in {"model", "name"}:
      continue

    # Extract dollar amounts from the remaining cells.
    prices: list[float] = []
    for cell in cells[1:]:
      m = _PRICE_VALUE_RE.search(cell)
      if m:
        prices.append(float(m.group(1)))

    if len(prices) < 2:
      continue

    model_key = normalize_cloud_model_key(model_cell.split()[0])
    if not model_key or not _SAFE_MODEL_NAME_RE.match(model_key):
      continue

    if len(prices) >= 3:
      entry = _build_entry(
        model=model_key,
        input_rate=prices[0],
        cached_rate=prices[1],
        output_rate=prices[2],
        source="ollama",
        updated_at=ts,
      )
    else:
      entry = _build_entry(
        model=model_key,
        input_rate=prices[0],
        output_rate=prices[1],
        source="ollama",
        updated_at=ts,
      )

    results[model_key] = entry

  return results


def parse_models_dev_payload(payload: Any, updated_at: str | None = None) -> dict[str, dict[str, Any]]:
  """Extract ollama-cloud pricing from a models.dev/api.json payload."""
  if not isinstance(payload, dict):
    return {}

  provider = payload.get("ollama-cloud")
  if not isinstance(provider, dict):
    return {}

  models = provider.get("models")
  if not isinstance(models, dict):
    return {}

  ts = updated_at or _utc_now_iso()
  results: dict[str, dict[str, Any]] = {}

  for raw_key, info in models.items():
    if not isinstance(raw_key, str) or not isinstance(info, dict):
      continue
    cost = info.get("cost")
    if not isinstance(cost, dict):
      continue
    input_rate = cost.get("input")
    output_rate = cost.get("output")
    if not isinstance(input_rate, (int, float)) or not isinstance(output_rate, (int, float)):
      continue
    cached_rate = cost.get("cache_read")
    model_key = normalize_cloud_model_key(raw_key)
    if not model_key:
      continue
    results[model_key] = _build_entry(
      model=model_key,
      input_rate=float(input_rate),
      cached_rate=float(cached_rate) if isinstance(cached_rate, (int, float)) else None,
      output_rate=float(output_rate),
      source="models.dev",
      updated_at=ts,
    )

  return results


def load_bundled_pricing(fallback_path: Path = DEFAULT_FALLBACK_PATH) -> dict[str, dict[str, Any]]:
  try:
    raw = json.loads(fallback_path.read_text(encoding="utf-8"))
  except Exception:
    return {}

  models = raw.get("models") if isinstance(raw, dict) else None
  if not isinstance(models, dict):
    return {}

  normalized: dict[str, dict[str, Any]] = {}
  for key, value in models.items():
    if isinstance(key, str) and isinstance(value, dict):
      norm_key = normalize_cloud_model_key(key)
      if norm_key and "inputPerMillion" in value and "outputPerMillion" in value:
        normalized[norm_key] = value
  return normalized


def _read_disk_cache(cache_path: Path) -> dict[str, Any] | None:
  try:
    if not cache_path.exists():
      return None
    data = json.loads(cache_path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and isinstance(data.get("models"), dict):
      return data
  except Exception:
    return None
  return None


def _write_disk_cache(cache_path: Path, payload: dict[str, Any]) -> None:
  try:
    cache_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = cache_path.with_suffix(".tmp")
    tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    os.replace(tmp_path, cache_path)
  except Exception:
    pass


def fetch_ollama_pricing_page(client: httpx.Client) -> dict[str, dict[str, Any]]:
  response = client.get(OLLAMA_PRICING_URL, timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=True)
  response.raise_for_status()
  return parse_ollama_pricing_page_html(response.text)


def fetch_ollama_model_page(client: httpx.Client, model_name: str) -> dict[str, Any] | None:
  base = get_base_model_name(model_name)
  if not base or not re.match(r"^[A-Za-z0-9._-]+$", base):
    return None
  url = f"{OLLAMA_LIBRARY_BASE_URL}/{base}"
  response = client.get(url, timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=True)
  if response.status_code != 200:
    return None
  return parse_ollama_model_page_html(response.text, normalize_cloud_model_key(model_name))


def fetch_models_dev_pricing(client: httpx.Client) -> dict[str, dict[str, Any]]:
  response = client.get(MODELS_DEV_URL, timeout=HTTP_TIMEOUT_SECONDS, follow_redirects=True)
  response.raise_for_status()
  return parse_models_dev_pricing(response.json())


def get_cloud_pricing(
  models: Iterable[str] | None = None,
  force_refresh: bool = False,
  cache_path: Path = DEFAULT_CACHE_PATH,
  fallback_path: Path = DEFAULT_FALLBACK_PATH,
  cache_ttl_seconds: int = CACHE_TTL_SECONDS,
) -> dict[str, Any]:
  """Return resolved cloud model pricing map with metadata.

  Response shape:
    {
      "models": { "<normalized_key>": { model, inputPerMillion, cachedInputPerMillion?, outputPerMillion, source, updatedAt } },
      "fetchedAt": "<ISO>",
      "cacheHit": bool,
      "sourcesUsed": [ ... ],
    }
  """
  requested_models = [
    m.strip()
    for m in (models or [])
    if isinstance(m, str) and m.strip() and _SAFE_MODEL_NAME_RE.match(m.strip())
  ]

  with _cache_lock:
    cached = _read_disk_cache(cache_path)
    now = time.time()
    cache_fresh = False
    if cached and not force_refresh:
      cached_ts = cached.get("fetchedAtEpoch")
      if isinstance(cached_ts, (int, float)) and (now - cached_ts) < cache_ttl_seconds:
        cache_fresh = True

    bundled = load_bundled_pricing(fallback_path)

    if cache_fresh and cached is not None:
      cached_models: dict[str, dict[str, Any]] = dict(cached.get("models", {}))
      # Check if any explicitly requested cloud model is missing from the fresh cache.
      missing_requested = [
        m for m in requested_models
        if not any(k in cached_models for k in candidate_lookup_keys(m))
      ]
      if not missing_requested:
        merged = {**bundled, **cached_models}
        return {
          "models": merged,
          "fetchedAt": cached.get("fetchedAt"),
          "cacheHit": True,
          "sourcesUsed": cached.get("sourcesUsed", ["cache"]),
        }
    else:
      cached_models = dict(cached.get("models", {})) if cached else {}
      missing_requested = list(requested_models)

    resolved: dict[str, dict[str, Any]] = {}
    sources_used: list[str] = []

    if not cache_fresh or force_refresh:
      with httpx.Client(headers={"User-Agent": "LocalMind/1.0"}) as client:
        # Tier 1a: ollama.com/pricing
        try:
          ollama_rates = fetch_ollama_pricing_page(client)
          if ollama_rates:
            resolved.update(ollama_rates)
            sources_used.append("ollama.com/pricing")
        except Exception:
          pass

        # Tier 2: models.dev structured JSON fallback (used when ollama.com/pricing fails or is empty)
        if not resolved:
          try:
            models_dev_rates = fetch_models_dev_pricing(client)
            if models_dev_rates:
              resolved.update(models_dev_rates)
              sources_used.append("models.dev")
          except Exception:
            pass

        # Tier 1b: Individual ollama.com/library/<model> pages for requested models not yet resolved
        for req_model in requested_models:
          if any(k in resolved for k in candidate_lookup_keys(req_model)):
            continue
          try:
            entry = fetch_ollama_model_page(client, req_model)
            if entry:
              resolved[entry["model"]] = entry
              base = get_base_model_name(req_model)
              if base and base not in resolved:
                resolved[base] = {**entry, "model": base}
              if "ollama.com/library" not in sources_used:
                sources_used.append("ollama.com/library")
          except Exception:
            continue
    else:
      # Cache was fresh, only look up the missing requested models.
      resolved.update(cached_models)
      sources_used = list(cached.get("sourcesUsed", [])) if cached else []
      with httpx.Client(headers={"User-Agent": "LocalMind/1.0"}) as client:
        for req_model in missing_requested:
          try:
            entry = fetch_ollama_model_page(client, req_model)
            if entry:
              resolved[entry["model"]] = entry
              base = get_base_model_name(req_model)
              if base and base not in resolved:
                resolved[base] = {**entry, "model": base}
              if "ollama.com/library" not in sources_used:
                sources_used.append("ollama.com/library")
          except Exception:
            continue

    fetched_at = _utc_now_iso()
    if resolved:
      final_models = {**bundled, **resolved}
      _write_disk_cache(
        cache_path,
        {
          "models": resolved,
          "fetchedAt": fetched_at,
          "fetchedAtEpoch": now,
          "sourcesUsed": sources_used,
        },
      )
      return {
        "models": final_models,
        "fetchedAt": fetched_at,
        "cacheHit": False,
        "sourcesUsed": sources_used,
      }

    # All network fetches failed: serve stale cache if available, otherwise bundled snapshot.
    if cached_models:
      return {
        "models": {**bundled, **cached_models},
        "fetchedAt": cached.get("fetchedAt") if cached else None,
        "cacheHit": True,
        "sourcesUsed": ["stale_cache"] + (["bundled"] if bundled else []),
      }

    return {
      "models": bundled,
      "fetchedAt": None,
      "cacheHit": False,
      "sourcesUsed": ["bundled"] if bundled else [],
    }
