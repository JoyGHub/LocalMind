"""Ollama local & cloud model catalog loader, scraper, and lazy tag resolver.

Two-JSON architecture:
- Bundled seed (committed to Git): backend/ollama_catalog.json
- Runtime cache (gitignored):      data/ollama_catalog_cache.json
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import logging
import os
from pathlib import Path
import re
import sys
import tempfile
import threading
import time
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

logger = logging.getLogger(__name__)

# Dual-import convention: preserve compatibility both as package module and script.
if __package__:
  _PACKAGE_MODE = True
else:
  _PACKAGE_MODE = False
  _BACKEND_DIR = str(Path(__file__).resolve().parent)
  if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

SCHEMA_VERSION = 1

OLLAMA_BASE_URL = "https://ollama.com"
OLLAMA_SEARCH_URL = f"{OLLAMA_BASE_URL}/search"
OLLAMA_LIBRARY_URL = f"{OLLAMA_BASE_URL}/library"
OLLAMA_API_TAGS_URL = f"{OLLAMA_BASE_URL}/api/tags"

USER_AGENT = "LocalMind"
DEFAULT_TIMEOUT_SECONDS = 20.0
CLOUD_API_TIMEOUT_SECONDS = 8.0
DEFAULT_MAX_PAGES = 40
PAGE_DELAY_SECONDS = 0.05
REFRESH_COOLDOWN_SECONDS = 30.0
TAGS_CACHE_TTL_SECONDS = 300.0  # 5 minutes

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_BUNDLED_PATH = Path(__file__).resolve().parent / "ollama_catalog.json"
DEFAULT_CACHE_PATH = REPO_ROOT / "data" / "ollama_catalog_cache.json"

_SLUG_RE = re.compile(r"^[a-zA-Z0-9._-]+(?:/[a-zA-Z0-9._-]+)?$")
_PAGE_PARAM_RE = re.compile(r"[?&]page=(\d+)")
_TAG_COUNT_RE = re.compile(r"(\d+)\s+tags?\b", re.IGNORECASE)
_SIZE_VALUE_RE = re.compile(r"^\s*(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB)\s*$", re.IGNORECASE)
_SIZE_UNITS = {
  "B": 1,
  "KB": 1000,
  "MB": 1000**2,
  "GB": 1000**3,
  "TB": 1000**4,
}

_refresh_lock = threading.Lock()
_last_refresh_monotonic: float | None = None

_tags_cache_lock = threading.Lock()
_tags_cache: dict[str, tuple[float, list[dict[str, Any]]]] = {}


class CatalogError(Exception):
  """Base error for Ollama catalog operations."""


class CatalogCooldownError(CatalogError):
  """Raised when refresh_catalog() is called before the cooldown expires."""

  def __init__(self, remaining_seconds: float) -> None:
    self.remaining_seconds = max(0.0, float(remaining_seconds))
    super().__init__(
      f"Catalog refresh is on cooldown. Please wait {self.remaining_seconds:.1f}s."
    )


class CatalogValidationError(CatalogError):
  """Raised when catalog data fails schema validation."""


def _utc_now_iso() -> str:
  return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _normalize_str_list(values: Any, lowercase: bool = False) -> list[str]:
  if not isinstance(values, list):
    return []
  result: list[str] = []
  seen: set[str] = set()
  for item in values:
    if not isinstance(item, str):
      continue
    cleaned = item.strip()
    if lowercase:
      cleaned = cleaned.lower()
    if cleaned and cleaned not in seen:
      seen.add(cleaned)
      result.append(cleaned)
  return result


def _merge_str_lists(first: list[str], second: list[str], lowercase: bool = False) -> list[str]:
  return _normalize_str_list([*first, *second], lowercase=lowercase)


def is_valid_slug(slug: str) -> bool:
  """Return True if slug is a safe Ollama library slug."""
  if not isinstance(slug, str):
    return False
  cleaned = slug.strip()
  if not cleaned or ".." in cleaned or "?" in cleaned or "#" in cleaned or "://" in cleaned:
    return False
  return bool(_SLUG_RE.fullmatch(cleaned))


def parse_size_bytes(size_label: str) -> int | None:
  """Convert a human-readable size label like '37GB' or '4.8 GB' into bytes."""
  if not isinstance(size_label, str):
    return None
  match = _SIZE_VALUE_RE.match(size_label)
  if not match:
    return None
  value = float(match.group(1))
  unit = match.group(2).upper()
  multiplier = _SIZE_UNITS.get(unit)
  if multiplier is None:
    return None
  return int(round(value * multiplier))


def validate_catalog_payload(payload: Any) -> dict[str, Any]:
  """Validate a catalog JSON document and return its normalized form."""
  if not isinstance(payload, dict):
    raise CatalogValidationError("Catalog payload must be a JSON object.")

  models = payload.get("models")
  if not isinstance(models, list) or len(models) == 0:
    raise CatalogValidationError("Catalog 'models' must be a non-empty list.")

  normalized_models: list[dict[str, Any]] = []
  seen_slugs: set[str] = set()

  for idx, entry in enumerate(models):
    if not isinstance(entry, dict):
      raise CatalogValidationError(f"Catalog entry at index {idx} must be an object.")
    slug = entry.get("slug")
    name = entry.get("name")
    if not isinstance(slug, str) or not slug.strip():
      raise CatalogValidationError(f"Catalog entry at index {idx} is missing a valid 'slug'.")
    if not isinstance(name, str) or not name.strip():
      raise CatalogValidationError(f"Catalog entry at index {idx} is missing a valid 'name'.")
    slug_clean = slug.strip()
    if slug_clean in seen_slugs:
      continue
    seen_slugs.add(slug_clean)

    tag_count_raw = entry.get("tagCount", 0)
    try:
      tag_count = max(0, int(tag_count_raw))
    except (TypeError, ValueError):
      tag_count = 0

    normalized_models.append(
      {
        "slug": slug_clean,
        "name": name.strip(),
        "description": str(entry.get("description") or "").strip(),
        "capabilities": _normalize_str_list(entry.get("capabilities"), lowercase=True),
        "parameterPills": _normalize_str_list(entry.get("parameterPills"), lowercase=True),
        "hasLocal": bool(entry.get("hasLocal", False)),
        "hasCloud": bool(entry.get("hasCloud", False)),
        "cloudTags": _normalize_str_list(entry.get("cloudTags"), lowercase=False),
        "pulls": str(entry.get("pulls") or "").strip(),
        "tagCount": tag_count,
        "updatedLabel": str(entry.get("updatedLabel") or "").strip(),
        "url": str(entry.get("url") or f"{OLLAMA_LIBRARY_URL}/{slug_clean}").strip(),
      }
    )

  if not normalized_models:
    raise CatalogValidationError("Catalog contains no valid model entries.")

  updated_at = payload.get("updatedAt")
  if not isinstance(updated_at, str) or not updated_at.strip():
    updated_at = _utc_now_iso()

  schema_version = payload.get("schemaVersion", SCHEMA_VERSION)
  try:
    schema_version_int = int(schema_version)
  except (TypeError, ValueError):
    schema_version_int = SCHEMA_VERSION

  return {
    "schemaVersion": schema_version_int,
    "updatedAt": updated_at.strip(),
    "models": normalized_models,
  }


def _atomic_write_json(target_path: Path, payload: dict[str, Any]) -> None:
  """Validate and atomically write a catalog JSON payload to target_path."""
  validated = validate_catalog_payload(payload)
  target_path.parent.mkdir(parents=True, exist_ok=True)
  serialized = json.dumps(validated, indent=2, ensure_ascii=False) + "\n"

  fd, tmp_name = tempfile.mkstemp(
    prefix=f".{target_path.name}.",
    suffix=".tmp",
    dir=str(target_path.parent),
  )
  try:
    with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as handle:
      handle.write(serialized)
      handle.flush()
      os.fsync(handle.fileno())
    # Re-parse the written temp file to guarantee validity before replacing.
    with open(tmp_name, "r", encoding="utf-8") as verify_handle:
      reloaded = json.load(verify_handle)
    validate_catalog_payload(reloaded)
    os.replace(tmp_name, target_path)
  except Exception:
    try:
      if os.path.exists(tmp_name):
        os.unlink(tmp_name)
    except OSError:
      pass
    raise


def load_catalog(
  cache_path: Path | None = None,
  bundled_path: Path | None = None,
) -> dict[str, Any]:
  """Load catalog from runtime cache first, falling back to the bundled seed JSON."""
  effective_cache = Path(cache_path) if cache_path is not None else DEFAULT_CACHE_PATH
  effective_bundled = Path(bundled_path) if bundled_path is not None else DEFAULT_BUNDLED_PATH

  if effective_cache.is_file():
    try:
      raw = json.loads(effective_cache.read_text(encoding="utf-8"))
      validated = validate_catalog_payload(raw)
      return {
        "models": validated["models"],
        "source": "cache",
        "updatedAt": validated["updatedAt"],
        "count": len(validated["models"]),
      }
    except Exception as exc:
      logger.warning("Ignoring invalid Ollama catalog cache %s: %s", effective_cache, exc)

  if effective_bundled.is_file():
    try:
      raw = json.loads(effective_bundled.read_text(encoding="utf-8"))
      validated = validate_catalog_payload(raw)
      return {
        "models": validated["models"],
        "source": "bundled",
        "updatedAt": validated["updatedAt"],
        "count": len(validated["models"]),
      }
    except Exception as exc:
      logger.warning("Failed to load bundled Ollama catalog %s: %s", effective_bundled, exc)

  return {
    "models": [],
    "source": "bundled",
    "updatedAt": "",
    "count": 0,
  }


def _http_get_text(
  url: str,
  timeout: float = DEFAULT_TIMEOUT_SECONDS,
  headers: dict[str, str] | None = None,
) -> str:
  req_headers = {"User-Agent": USER_AGENT}
  if headers:
    req_headers.update(headers)
  request = Request(url, headers=req_headers, method="GET")
  with urlopen(request, timeout=timeout) as response:
    charset = response.headers.get_content_charset() or "utf-8"
    return response.read().decode(charset, errors="replace")


class _SearchPageParser(HTMLParser):
  """Parse model cards and next-page HTMX sentinel from ollama.com/search HTML."""

  def __init__(self) -> None:
    super().__init__(convert_charrefs=True)
    self.models: list[dict[str, Any]] = []
    self.next_page: int | None = None

    self._li_depth = 0
    self._current: dict[str, Any] | None = None
    self._in_card_link = False
    self._in_h2 = False
    self._in_description = False
    self._in_updated = False
    self._in_downloads = False
    self._in_span_tag: str | None = None
    self._text_buf: list[str] = []
    self._span_stack: list[tuple[str, str]] = []  # (tag_kind, classes)

  def _append_text(self, target: list[str], data: str) -> None:
    if data:
      target.append(data)

  def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
    attr_map = {k.lower(): (v or "") for k, v in attrs}
    classes = attr_map.get("class", "")

    if tag == "li":
      self._li_depth += 1
      hx_get = attr_map.get("hx-get", "")
      if hx_get and "/search" in hx_get:
        match = _PAGE_PARAM_RE.search(hx_get)
        if match:
          page_num = int(match.group(1))
          if self.next_page is None or page_num > self.next_page:
            self.next_page = page_num
      return

    if tag == "a" and self._li_depth > 0 and not self._in_card_link:
      href = attr_map.get("href", "")
      if href.startswith("/library/"):
        raw_slug = href[len("/library/"):].split("?", 1)[0].split("#", 1)[0].strip("/")
        if raw_slug and is_valid_slug(raw_slug):
          self._in_card_link = True
          self._current = {
            "slug": raw_slug,
            "name": "",
            "description": "",
            "capabilities": [],
            "parameterPills": [],
            "hasCloudBadge": False,
            "pulls": "",
            "tagCount": 0,
            "updatedLabel": "",
            "url": f"{OLLAMA_LIBRARY_URL}/{raw_slug}",
          }
      return

    if not self._in_card_link or self._current is None:
      return

    if tag == "h2":
      self._in_h2 = True
      self._text_buf = []
      title = attr_map.get("title", "").strip()
      if title and not self._current["name"]:
        self._current["name"] = title
      return

    if tag == "p" and "line-clamp-2" in classes:
      self._in_description = True
      self._text_buf = []
      return

    if tag == "span":
      title = attr_map.get("title", "")
      kind = "plain"
      if title.startswith("Updated "):
        kind = "updated"
      elif "downloads" in title.lower():
        kind = "downloads"
      elif "bg-indigo-50" in classes:
        kind = "capability"
      elif "bg-cyan-50" in classes:
        kind = "cloud_badge"
      elif "bg-[#ddf4ff]" in classes or "text-blue-600" in classes:
        kind = "param_pill"
      elif "tabular-nums" in classes:
        kind = "stat"

      self._span_stack.append((kind, classes))
      if kind in ("updated", "downloads", "capability", "cloud_badge", "param_pill", "stat"):
        self._text_buf = []
        self._in_span_tag = kind

  def handle_data(self, data: str) -> None:
    if not self._in_card_link or self._current is None:
      return
    if self._in_h2 or self._in_description:
      self._append_text(self._text_buf, data)
      return
    if self._span_stack:
      # Accumulate text for the innermost tracked span or inside downloads/stat.
      self._append_text(self._text_buf, data)

  def handle_endtag(self, tag: str) -> None:
    if tag == "h2" and self._in_h2 and self._current is not None:
      text = " ".join("".join(self._text_buf).split())
      if text:
        self._current["name"] = text
      self._in_h2 = False
      self._text_buf = []
      return

    if tag == "p" and self._in_description and self._current is not None:
      text = " ".join("".join(self._text_buf).split())
      if text:
        self._current["description"] = text
      self._in_description = False
      self._text_buf = []
      return

    if tag == "span" and self._span_stack and self._current is not None:
      kind, _classes = self._span_stack.pop()
      text = " ".join("".join(self._text_buf).split())
      if kind == "updated" and text:
        self._current["updatedLabel"] = text
        self._text_buf = []
      elif kind == "downloads" and text:
        self._current["pulls"] = text
        self._text_buf = []
      elif kind == "capability" and text:
        cap = text.lower()
        if cap == "cloud":
          self._current["hasCloudBadge"] = True
        elif cap not in self._current["capabilities"]:
          self._current["capabilities"].append(cap)
        self._text_buf = []
      elif kind == "cloud_badge" and text:
        if text.lower() == "cloud":
          self._current["hasCloudBadge"] = True
        self._text_buf = []
      elif kind == "param_pill" and text:
        pill = text.lower()
        if pill not in self._current["parameterPills"]:
          self._current["parameterPills"].append(pill)
        self._text_buf = []
      elif kind == "stat" and text:
        match = _TAG_COUNT_RE.search(text)
        if match:
          self._current["tagCount"] = int(match.group(1))
        self._text_buf = []
      if not self._span_stack:
        self._in_span_tag = None
      return

    if tag == "a" and self._in_card_link:
      if self._current is not None:
        if not self._current["name"]:
          self._current["name"] = self._current["slug"]
        self.models.append(self._current)
      self._current = None
      self._in_card_link = False
      self._in_h2 = False
      self._in_description = False
      self._span_stack.clear()
      self._text_buf = []
      return

    if tag == "li" and self._li_depth > 0:
      self._li_depth -= 1


def parse_search_page_html(html: str) -> tuple[list[dict[str, Any]], int | None]:
  """Parse a single ollama.com/search HTML page or HTMX fragment."""
  parser = _SearchPageParser()
  parser.feed(html or "")
  parser.close()
  return parser.models, parser.next_page


def _scrape_scope_pages(
  scope: str,
  max_pages: int = DEFAULT_MAX_PAGES,
  timeout: float = DEFAULT_TIMEOUT_SECONDS,
  page_delay: float = PAGE_DELAY_SECONDS,
) -> tuple[list[dict[str, Any]], int]:
  """Scrape all pages for a single unfiltered scope ('local' or 'cloud')."""
  results: list[dict[str, Any]] = []
  seen_slugs: set[str] = set()
  page = 1
  pages_fetched = 0

  while page <= max_pages:
    query = urlencode({"c": scope, "page": page})
    url = f"{OLLAMA_SEARCH_URL}?{query}"
    headers = {"HX-Request": "true"} if page > 1 else None
    try:
      html = _http_get_text(url, timeout=timeout, headers=headers)
    except (HTTPError, URLError, TimeoutError, OSError) as exc:
      if pages_fetched == 0:
        raise CatalogError(f"Failed to fetch Ollama {scope} catalog page {page}: {exc}") from exc
      logger.warning("Stopping %s scrape at page %d due to network error: %s", scope, page, exc)
      break

    pages_fetched += 1
    page_models, next_page = parse_search_page_html(html)
    new_count = 0
    for model in page_models:
      slug = model["slug"]
      if slug in seen_slugs:
        continue
      seen_slugs.add(slug)
      results.append(model)
      new_count += 1

    if new_count == 0 or next_page is None or next_page <= page:
      break

    page = next_page
    if page_delay > 0:
      time.sleep(page_delay)

  return results, pages_fetched


def _fetch_cloud_api_tags(timeout: float = CLOUD_API_TIMEOUT_SECONDS) -> list[dict[str, Any]]:
  """Non-fatally fetch cloud model metadata from https://ollama.com/api/tags."""
  try:
    raw_text = _http_get_text(OLLAMA_API_TAGS_URL, timeout=timeout)
    payload = json.loads(raw_text)
    if not isinstance(payload, dict) or not isinstance(payload.get("models"), list):
      logger.warning("Unexpected schema from %s; ignoring cloud API enrichment.", OLLAMA_API_TAGS_URL)
      return []
    return [item for item in payload["models"] if isinstance(item, dict)]
  except Exception as exc:
    logger.warning("Cloud API enrichment failed (%s): %s", OLLAMA_API_TAGS_URL, exc)
    return []


def _merge_model_entry(
  existing: dict[str, Any],
  incoming: dict[str, Any],
  *,
  has_local: bool = False,
  has_cloud: bool = False,
) -> dict[str, Any]:
  existing["hasLocal"] = bool(existing.get("hasLocal") or has_local)
  existing["hasCloud"] = bool(existing.get("hasCloud") or has_cloud or incoming.get("hasCloudBadge"))
  existing["capabilities"] = _merge_str_lists(
    existing.get("capabilities", []),
    incoming.get("capabilities", []),
    lowercase=True,
  )
  existing["parameterPills"] = _merge_str_lists(
    existing.get("parameterPills", []),
    incoming.get("parameterPills", []),
    lowercase=True,
  )
  for field in ("name", "description", "pulls", "updatedLabel", "url"):
    val = incoming.get(field)
    if isinstance(val, str) and val.strip() and not str(existing.get(field) or "").strip():
      existing[field] = val.strip()
  incoming_tags = incoming.get("tagCount", 0)
  if isinstance(incoming_tags, int) and incoming_tags > int(existing.get("tagCount", 0)):
    existing["tagCount"] = incoming_tags
  return existing


def _new_model_entry(
  item: dict[str, Any],
  *,
  has_local: bool = False,
  has_cloud: bool = False,
) -> dict[str, Any]:
  slug = item["slug"]
  return {
    "slug": slug,
    "name": (item.get("name") or slug).strip(),
    "description": (item.get("description") or "").strip(),
    "capabilities": _normalize_str_list(item.get("capabilities"), lowercase=True),
    "parameterPills": _normalize_str_list(item.get("parameterPills"), lowercase=True),
    "hasLocal": bool(has_local),
    "hasCloud": bool(has_cloud or item.get("hasCloudBadge")),
    "cloudTags": _normalize_str_list(item.get("cloudTags"), lowercase=False),
    "pulls": (item.get("pulls") or "").strip(),
    "tagCount": max(0, int(item.get("tagCount") or 0)),
    "updatedLabel": (item.get("updatedLabel") or "").strip(),
    "url": (item.get("url") or f"{OLLAMA_LIBRARY_URL}/{slug}").strip(),
  }


def _slug_from_api_tag(identifier: str) -> str:
  cleaned = identifier.strip()
  base = cleaned.split(":", 1)[0].strip()
  return base


def _check_and_reserve_refresh(cooldown_seconds: float, bypass_cooldown: bool) -> None:
  global _last_refresh_monotonic
  if bypass_cooldown or cooldown_seconds <= 0:
    return
  now = time.monotonic()
  with _refresh_lock:
    if _last_refresh_monotonic is not None:
      elapsed = now - _last_refresh_monotonic
      if elapsed < cooldown_seconds:
        raise CatalogCooldownError(cooldown_seconds - elapsed)
    _last_refresh_monotonic = now


def refresh_catalog(
  target_path: Path | None = None,
  *,
  max_pages: int = DEFAULT_MAX_PAGES,
  timeout: float = DEFAULT_TIMEOUT_SECONDS,
  cooldown_seconds: float = REFRESH_COOLDOWN_SECONDS,
  bypass_cooldown: bool = False,
) -> dict[str, Any]:
  """Run the two-pass local+cloud scraper, enrich with /api/tags, and atomically save."""
  _check_and_reserve_refresh(cooldown_seconds=cooldown_seconds, bypass_cooldown=bypass_cooldown)

  effective_target = Path(target_path) if target_path is not None else DEFAULT_CACHE_PATH

  local_items, local_pages = _scrape_scope_pages("local", max_pages=max_pages, timeout=timeout)
  cloud_items, cloud_pages = _scrape_scope_pages("cloud", max_pages=max_pages, timeout=timeout)

  merged: dict[str, dict[str, Any]] = {}

  for item in local_items:
    slug = item["slug"]
    if slug in merged:
      _merge_model_entry(merged[slug], item, has_local=True)
    else:
      merged[slug] = _new_model_entry(item, has_local=True, has_cloud=False)

  for item in cloud_items:
    slug = item["slug"]
    if slug in merged:
      _merge_model_entry(merged[slug], item, has_cloud=True)
    else:
      merged[slug] = _new_model_entry(item, has_local=False, has_cloud=True)

  # Non-fatal enrichment from https://ollama.com/api/tags
  api_tags = _fetch_cloud_api_tags(timeout=min(timeout, CLOUD_API_TIMEOUT_SECONDS))
  for entry in api_tags:
    raw_name = entry.get("model") or entry.get("name") or ""
    if not isinstance(raw_name, str) or not raw_name.strip():
      continue
    identifier = raw_name.strip()
    slug = _slug_from_api_tag(identifier)
    if not is_valid_slug(slug):
      continue
    api_caps = _normalize_str_list(entry.get("capabilities"), lowercase=True)
    if slug in merged:
      target_entry = merged[slug]
      target_entry["hasCloud"] = True
      if identifier not in target_entry["cloudTags"]:
        target_entry["cloudTags"].append(identifier)
      if api_caps:
        target_entry["capabilities"] = _merge_str_lists(
          target_entry["capabilities"],
          api_caps,
          lowercase=True,
        )
    else:
      merged[slug] = {
        "slug": slug,
        "name": slug,
        "description": "",
        "capabilities": api_caps,
        "parameterPills": [],
        "hasLocal": False,
        "hasCloud": True,
        "cloudTags": [identifier],
        "pulls": "",
        "tagCount": 0,
        "updatedLabel": "",
        "url": f"{OLLAMA_LIBRARY_URL}/{slug}",
      }

  models_list = list(merged.values())
  if not models_list:
    raise CatalogValidationError("Scraping returned zero models; refusing to overwrite catalog.")

  updated_at = _utc_now_iso()
  payload = validate_catalog_payload(
    {
      "schemaVersion": SCHEMA_VERSION,
      "updatedAt": updated_at,
      "models": models_list,
    }
  )

  _atomic_write_json(effective_target, payload)

  local_only = sum(1 for m in payload["models"] if m["hasLocal"] and not m["hasCloud"])
  cloud_only = sum(1 for m in payload["models"] if m["hasCloud"] and not m["hasLocal"])
  hybrid = sum(1 for m in payload["models"] if m["hasLocal"] and m["hasCloud"])

  return {
    "models": payload["models"],
    "source": "cache" if effective_target == DEFAULT_CACHE_PATH else "bundled",
    "updatedAt": payload["updatedAt"],
    "count": len(payload["models"]),
    "stats": {
      "total": len(payload["models"]),
      "localOnly": local_only,
      "cloudOnly": cloud_only,
      "hybrid": hybrid,
      "localPages": local_pages,
      "cloudPages": cloud_pages,
      "cloudApiCount": len(api_tags),
    },
  }


def _is_cloud_tag_name(name: str, tag: str, has_size: bool) -> bool:
  lower_name = name.strip().lower()
  lower_tag = tag.strip().lower()
  if lower_tag == "cloud" or lower_name.endswith(":cloud") or lower_name.endswith("-cloud"):
    return True
  return not has_size


class _TagsPageParser(HTMLParser):
  """Parse desktop tag rows from https://ollama.com/library/<slug>/tags."""

  def __init__(self) -> None:
    super().__init__(convert_charrefs=True)
    self.rows: list[dict[str, Any]] = []

    self._desktop_depth = 0
    self._grid_depth = 0
    self._col_index = 0
    self._in_meta_row = False
    self._meta_depth = 0
    self._in_tag_link = False
    self._in_cell = False
    self._cell_tag = ""
    self._cell_buf: list[str] = []
    self._meta_buf: list[str] = []
    self._current: dict[str, Any] | None = None

  def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
    attr_map = {k.lower(): (v or "") for k, v in attrs}
    classes = attr_map.get("class", "")

    if tag == "div":
      if self._desktop_depth == 0 and "hidden" in classes and "md:flex" in classes and "flex-col" in classes:
        self._desktop_depth = 1
        return
      if self._desktop_depth > 0:
        self._desktop_depth += 1
        if self._grid_depth == 0 and "grid-cols-12" in classes:
          self._grid_depth = 1
          self._col_index = 0
          self._current = {
            "name": "",
            "sizeLabel": "",
            "contextLength": "",
            "updatedLabel": "",
          }
          return
        if self._grid_depth > 0:
          self._grid_depth += 1
          if self._grid_depth == 2 and "col-span-2" in classes:
            self._col_index += 1
            self._in_cell = True
            self._cell_tag = "div"
            self._cell_buf = []
          return
        if self._current is not None and not self._in_meta_row and "text-neutral-500" in classes and "text-xs" in classes:
          self._in_meta_row = True
          self._meta_depth = 1
          self._meta_buf = []
          return
        if self._in_meta_row:
          self._meta_depth += 1
          return

    if self._grid_depth > 0:
      if tag == "a" and "/library/" in attr_map.get("href", "") and self._current is not None:
        self._in_tag_link = True
        self._cell_buf = []
        return
      if tag == "p" and "col-span-2" in classes:
        self._col_index += 1
        self._in_cell = True
        self._cell_tag = "p"
        self._cell_buf = []

  def handle_data(self, data: str) -> None:
    if self._in_tag_link:
      self._cell_buf.append(data)
    elif self._in_cell:
      self._cell_buf.append(data)
    elif self._in_meta_row:
      self._meta_buf.append(data)

  def handle_endtag(self, tag: str) -> None:
    if tag == "a" and self._in_tag_link and self._current is not None:
      text = " ".join("".join(self._cell_buf).split())
      if text:
        self._current["name"] = text
      self._in_tag_link = False
      self._cell_buf = []
      return

    if self._in_cell and tag == self._cell_tag and self._current is not None:
      text = " ".join("".join(self._cell_buf).split())
      if self._col_index == 1:
        self._current["sizeLabel"] = text
      elif self._col_index == 2:
        self._current["contextLength"] = text
      self._in_cell = False
      self._cell_tag = ""
      self._cell_buf = []

    if tag == "div" and self._desktop_depth > 0:
      if self._in_meta_row:
        self._meta_depth -= 1
        if self._meta_depth == 0:
          self._in_meta_row = False
          meta_text = " ".join("".join(self._meta_buf).split())
          if self._current is not None:
            parts = [p.strip() for p in re.split(r"[·•]", meta_text) if p.strip()]
            if len(parts) >= 2:
              self._current["updatedLabel"] = parts[-1]
            self._finalize_current()
          self._meta_buf = []
      elif self._grid_depth > 0:
        self._grid_depth -= 1
        if self._grid_depth == 0:
          self._col_index = 0

      self._desktop_depth -= 1
      if self._desktop_depth == 0 and self._current is not None:
        self._finalize_current()

  def _finalize_current(self) -> None:
    if self._current is None:
      return
    name = self._current.get("name", "").strip()
    if name:
      tag = name.split(":", 1)[1].strip() if ":" in name else ""
      size_label = self._current.get("sizeLabel", "").strip()
      size_bytes = parse_size_bytes(size_label)
      has_size = size_bytes is not None
      is_cloud = _is_cloud_tag_name(name, tag, has_size=has_size)
      self.rows.append(
        {
          "name": name,
          "tag": tag,
          "sizeLabel": size_label if has_size else "",
          "sizeBytes": size_bytes,
          "contextLength": self._current.get("contextLength", "").strip(),
          "updatedLabel": self._current.get("updatedLabel", "").strip(),
          "isCloud": is_cloud,
        }
      )
    self._current = None


def parse_model_tags_html(html: str) -> list[dict[str, Any]]:
  """Parse tag rows from an ollama.com/library/<slug>/tags HTML page."""
  parser = _TagsPageParser()
  parser.feed(html or "")
  parser.close()

  deduped: list[dict[str, Any]] = []
  seen: set[str] = set()
  for row in parser.rows:
    name = row["name"]
    if name not in seen:
      seen.add(name)
      deduped.append(row)
  return deduped


def _lookup_catalog_cloud_tags(slug: str) -> list[str]:
  catalog = load_catalog()
  for model in catalog.get("models", []):
    if model.get("slug") == slug:
      return _normalize_str_list(model.get("cloudTags"), lowercase=False)
  return []


def fetch_model_tags(
  slug: str,
  *,
  timeout: float = DEFAULT_TIMEOUT_SECONDS,
  use_cache: bool = True,
  cache_ttl: float = TAGS_CACHE_TTL_SECONDS,
) -> list[dict[str, Any]]:
  """Fetch and parse tags for a single Ollama library model slug."""
  if not isinstance(slug, str):
    raise ValueError("Invalid model slug.")
  cleaned_slug = slug.strip()
  if not is_valid_slug(cleaned_slug):
    raise ValueError(f"Invalid model slug: {slug!r}")

  now = time.monotonic()
  if use_cache:
    with _tags_cache_lock:
      cached = _tags_cache.get(cleaned_slug)
      if cached is not None and (now - cached[0]) < cache_ttl:
        return [dict(item) for item in cached[1]]

  url = f"{OLLAMA_LIBRARY_URL}/{cleaned_slug}/tags"
  rows: list[dict[str, Any]] = []
  try:
    html = _http_get_text(url, timeout=timeout)
    rows = parse_model_tags_html(html)
  except (HTTPError, URLError, TimeoutError, OSError) as exc:
    logger.warning("Failed to fetch tags page for %s: %s", cleaned_slug, exc)

  # Merge any known cloudTags from the loaded catalog entry so cloud-only models still work.
  known_cloud_tags = _lookup_catalog_cloud_tags(cleaned_slug)
  existing_names = {r["name"] for r in rows}
  for cloud_id in known_cloud_tags:
    if cloud_id not in existing_names:
      tag = cloud_id.split(":", 1)[1].strip() if ":" in cloud_id else ""
      rows.append(
        {
          "name": cloud_id,
          "tag": tag,
          "sizeLabel": "",
          "sizeBytes": None,
          "contextLength": "",
          "updatedLabel": "",
          "isCloud": True,
        }
      )
      existing_names.add(cloud_id)

  if use_cache and rows:
    with _tags_cache_lock:
      _tags_cache[cleaned_slug] = (now, [dict(item) for item in rows])

  return rows


def _reset_state_for_tests() -> None:
  global _last_refresh_monotonic
  with _refresh_lock:
    _last_refresh_monotonic = None
  with _tags_cache_lock:
    _tags_cache.clear()


def main(argv: list[str] | None = None) -> int:
  parser = argparse.ArgumentParser(description="LocalMind Ollama model catalog tool.")
  parser.add_argument(
    "--update-bundled",
    action="store_true",
    help="Scrape ollama.com local + cloud catalogs and atomically update backend/ollama_catalog.json.",
  )
  parser.add_argument(
    "--max-pages",
    type=int,
    default=DEFAULT_MAX_PAGES,
    help=f"Maximum pages to fetch per scope pass (default: {DEFAULT_MAX_PAGES}).",
  )
  args = parser.parse_args(argv)

  logging.basicConfig(level=logging.INFO, format="%(levelname)s: %(message)s")

  if args.update_bundled:
    result = refresh_catalog(
      target_path=DEFAULT_BUNDLED_PATH,
      max_pages=args.max_pages,
      bypass_cooldown=True,
    )
    stats = result["stats"]
    print(f"Updated bundled catalog: {DEFAULT_BUNDLED_PATH}")
    print(f"  Updated at:   {result['updatedAt']}")
    print(f"  Total models: {stats['total']}")
    print(f"  Local-only:   {stats['localOnly']}")
    print(f"  Cloud-only:   {stats['cloudOnly']}")
    print(f"  Hybrid:       {stats['hybrid']}")
    print(f"  Local pages:  {stats['localPages']}")
    print(f"  Cloud pages:  {stats['cloudPages']}")
    print(f"  Cloud API:    {stats['cloudApiCount']} entries")
    return 0

  catalog = load_catalog()
  print(f"Loaded {catalog['count']} models from {catalog['source']} (updatedAt={catalog['updatedAt']}).")
  return 0


if __name__ == "__main__":
  raise SystemExit(main())
