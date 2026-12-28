"""Unit tests for backend/ollama_catalog.py."""

from __future__ import annotations

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend.ollama import catalog as ollama_catalog


SAMPLE_LOCAL_SEARCH_PAGE_1 = """
<ul role="list">
  <li class="border-t-[0.5px]">
    <a href="/library/medgemma2" class="group grid">
      <div class="flex">
        <h2 title="medgemma2"><span>medgemma2</span></h2>
        <span class="flex-none tabular-nums text-muted" title="Updated December 1, 2026">2w</span>
      </div>
      <div class="order-last">
        <span class="rounded-md bg-indigo-50 text-indigo-600">vision</span>
        <span class="rounded-md bg-indigo-50 text-indigo-600">tools</span>
        <span class="rounded-md bg-indigo-50 text-indigo-600">thinking</span>
        <span class="rounded-md bg-indigo-50 text-indigo-600">audio</span>
      </div>
      <p class="mt-1 line-clamp-2 text-[15px]">Health AI open model.</p>
      <div class="mt-3">
        <span class="tabular-nums text-ink" title="87,200 downloads"><span>87.2K</span></span>
        <span class="tabular-nums text-ink"><span>18 tags</span></span>
        <span class="rounded-md bg-[#ddf4ff] text-blue-600">e4b</span>
        <span class="rounded-md bg-[#ddf4ff] text-blue-600">26b</span>
      </div>
    </a>
  </li>
  <li class="border-t-[0.5px]">
    <a href="/library/hybrid-model" class="group grid">
      <div class="flex">
        <h2 title="hybrid-model"><span>hybrid-model</span></h2>
        <span class="flex-none tabular-nums text-muted" title="Updated December 10, 2026">1w</span>
      </div>
      <div class="order-last">
        <span class="rounded-md bg-indigo-50 text-indigo-600">decision</span>
      </div>
      <p class="mt-1 line-clamp-2 text-[15px]">Runs local and cloud.</p>
      <div class="mt-3">
        <span class="tabular-nums text-ink" title="12,300 downloads"><span>12.3K</span></span>
        <span class="tabular-nums text-ink"><span>4 tags</span></span>
      </div>
    </a>
  </li>
  <li hx-get="/search?page=2" hx-trigger="revealed"></li>
</ul>
"""

SAMPLE_LOCAL_SEARCH_PAGE_2 = """
<li class="border-t-[0.5px]">
  <a href="/library/local-p2" class="group grid">
    <div class="flex">
      <h2 title="local-p2"><span>local-p2</span></h2>
      <span class="flex-none tabular-nums text-muted" title="Updated December 19, 2026">3d</span>
    </div>
    <p class="mt-1 line-clamp-2 text-[15px]">Second page local model.</p>
    <div class="mt-3">
      <span class="tabular-nums text-ink" title="1,500 downloads"><span>1.5K</span></span>
      <span class="tabular-nums text-ink"><span>2 tags</span></span>
      <span class="rounded-md bg-[#ddf4ff] text-blue-600">9b</span>
    </div>
  </a>
</li>
"""

SAMPLE_CLOUD_SEARCH_PAGE_1 = """
<ul role="list">
  <li class="border-t-[0.5px]">
    <a href="/library/hybrid-model" class="group grid">
      <div class="flex">
        <h2 title="hybrid-model"><span>hybrid-model</span></h2>
        <span class="flex-none tabular-nums text-muted" title="Updated December 10, 2026">1w</span>
      </div>
      <div class="order-last">
        <span class="rounded-md bg-indigo-50 text-indigo-600">tools</span>
        <span class="rounded-md bg-cyan-50 text-cyan-500">cloud</span>
      </div>
      <p class="mt-1 line-clamp-2 text-[15px]">Runs local and cloud.</p>
    </a>
  </li>
  <li class="border-t-[0.5px]">
    <a href="/library/cloud-only" class="group grid">
      <div class="flex">
        <h2 title="cloud-only"><span>cloud-only</span></h2>
        <span class="flex-none tabular-nums text-muted" title="Updated November 1, 2026">1mo</span>
      </div>
      <div class="order-last">
        <span class="rounded-md bg-indigo-50 text-indigo-600">vision</span>
        <span class="rounded-md bg-cyan-50 text-cyan-500">cloud</span>
      </div>
      <p class="mt-1 line-clamp-2 text-[15px]">Hosted cloud frontier model.</p>
    </a>
  </li>
</ul>
"""

SAMPLE_TAGS_HTML = """
<div class="group px-4 py-3">
  <div class="hidden md:flex flex-col space-y-[6px]">
    <div class="grid grid-cols-12 items-center">
      <span class="flex items-center font-medium col-span-6 group text-sm">
        <a href="/library/demo:latest" class="group-hover:underline">demo:latest</a>
      </span>
      <p class="col-span-2 text-neutral-500 text-[13px]">4.7GB</p>
      <p class="col-span-2 text-neutral-500 text-[13px]">128K</p>
      <div class="col-span-2 text-neutral-500 text-[13px]">Text</div>
    </div>
    <div class="flex text-neutral-500 text-xs items-center">
      <span class="font-mono text-[11px]">abcd1234</span>&nbsp;·&nbsp;2 weeks ago
    </div>
  </div>
</div>
<div class="group px-4 py-3">
  <div class="hidden md:flex flex-col space-y-[6px]">
    <div class="grid grid-cols-12 items-center">
      <span class="flex items-center font-medium col-span-6 group text-sm">
        <a href="/library/demo:cloud" class="group-hover:underline">demo:cloud</a>
      </span>
      <p class="col-span-2 flex items-center gap-0.5 text-neutral-500 text-[13px]">
        <span class="block h-1 w-4 rounded-full bg-neutral-800"></span>
      </p>
      <p class="col-span-2 text-neutral-500 text-[13px]">1M</p>
      <div class="col-span-2 text-neutral-500 text-[13px]">Text, Image</div>
    </div>
    <div class="flex text-neutral-500 text-xs items-center">
      <span class="font-mono text-[11px]">efgh5678</span>&nbsp;·&nbsp;3 months ago
    </div>
  </div>
</div>
"""


class OllamaCatalogTests(unittest.TestCase):
  def setUp(self) -> None:
    ollama_catalog._reset_state_for_tests()

  def test_parse_search_page_cards_and_pagination(self) -> None:
    models, next_page = ollama_catalog.parse_search_page_html(SAMPLE_LOCAL_SEARCH_PAGE_1)
    self.assertEqual(next_page, 2)
    self.assertEqual(len(models), 2)

    first = models[0]
    self.assertEqual(first["slug"], "medgemma2")
    self.assertEqual(first["name"], "medgemma2")
    self.assertEqual(first["updatedLabel"], "2w")
    self.assertEqual(first["capabilities"], ["vision", "tools", "thinking", "audio"])
    self.assertEqual(first["parameterPills"], ["e4b", "26b"])
    self.assertEqual(first["pulls"], "87.2K")
    self.assertEqual(first["tagCount"], 18)

    second = models[1]
    self.assertEqual(second["capabilities"], ["decision"])
    self.assertEqual(second["parameterPills"], [])

  def test_load_catalog_prefers_cache_then_falls_back(self) -> None:
    with tempfile.TemporaryDirectory() as tmp:
      cache_path = Path(tmp) / "cache.json"
      bundled_path = Path(tmp) / "bundled.json"

      bundled_payload = {
        "schemaVersion": 1,
        "updatedAt": "2026-01-01T00:00:00Z",
        "models": [{"slug": "b1", "name": "b1", "hasLocal": True, "hasCloud": False}],
      }
      bundled_path.write_text(json.dumps(bundled_payload), encoding="utf-8")

      # No cache -> bundled
      res = ollama_catalog.load_catalog(cache_path=cache_path, bundled_path=bundled_path)
      self.assertEqual(res["source"], "bundled")
      self.assertEqual(res["count"], 1)

      # Valid cache -> cache
      cache_payload = {
        "schemaVersion": 1,
        "updatedAt": "2026-02-01T00:00:00Z",
        "models": [{"slug": "c1", "name": "c1", "hasLocal": False, "hasCloud": True}],
      }
      cache_path.write_text(json.dumps(cache_payload), encoding="utf-8")
      res = ollama_catalog.load_catalog(cache_path=cache_path, bundled_path=bundled_path)
      self.assertEqual(res["source"], "cache")
      self.assertEqual(res["models"][0]["slug"], "c1")

      # Corrupt cache -> silently falls back to bundled
      cache_path.write_text("{not-json", encoding="utf-8")
      res = ollama_catalog.load_catalog(cache_path=cache_path, bundled_path=bundled_path)
      self.assertEqual(res["source"], "bundled")
      self.assertEqual(res["models"][0]["slug"], "b1")

  def test_refresh_catalog_merges_local_cloud_and_api_tags(self) -> None:
    def fake_get(url: str, timeout: float = 20.0, headers: dict | None = None) -> str:
      if "c=local" in url and "page=1" in url:
        return SAMPLE_LOCAL_SEARCH_PAGE_1
      if "c=local" in url and "page=2" in url:
        self.assertEqual((headers or {}).get("HX-Request"), "true")
        return SAMPLE_LOCAL_SEARCH_PAGE_2
      if "c=cloud" in url and "page=1" in url:
        return SAMPLE_CLOUD_SEARCH_PAGE_1
      if url == ollama_catalog.OLLAMA_API_TAGS_URL:
        return json.dumps(
          {
            "models": [
              {"name": "hybrid-model:27b", "capabilities": ["tools", "thinking"]},
              {"name": "api-only-cloud", "capabilities": ["vision"]},
            ]
          }
        )
      raise AssertionError(f"Unexpected URL: {url}")

    with tempfile.TemporaryDirectory() as tmp:
      target = Path(tmp) / "out.json"
      with patch.object(ollama_catalog, "_http_get_text", side_effect=fake_get):
        result = ollama_catalog.refresh_catalog(target_path=target, bypass_cooldown=False)

      self.assertTrue(target.is_file())
      by_slug = {m["slug"]: m for m in result["models"]}
      self.assertIn("medgemma2", by_slug)
      self.assertIn("local-p2", by_slug)
      self.assertIn("hybrid-model", by_slug)
      self.assertIn("cloud-only", by_slug)
      self.assertIn("api-only-cloud", by_slug)

      self.assertTrue(by_slug["medgemma2"]["hasLocal"])
      self.assertFalse(by_slug["medgemma2"]["hasCloud"])

      self.assertTrue(by_slug["cloud-only"]["hasCloud"])
      self.assertFalse(by_slug["cloud-only"]["hasLocal"])

      hybrid = by_slug["hybrid-model"]
      self.assertTrue(hybrid["hasLocal"])
      self.assertTrue(hybrid["hasCloud"])
      self.assertEqual(hybrid["cloudTags"], ["hybrid-model:27b"])
      self.assertIn("decision", hybrid["capabilities"])
      self.assertIn("tools", hybrid["capabilities"])
      self.assertIn("thinking", hybrid["capabilities"])

      self.assertEqual(result["stats"]["localPages"], 2)
      self.assertEqual(result["stats"]["cloudPages"], 1)

      # Cooldown should reject immediate repeat call
      with self.assertRaises(ollama_catalog.CatalogCooldownError) as ctx:
        ollama_catalog.refresh_catalog(target_path=target, bypass_cooldown=False)
      self.assertGreater(ctx.exception.remaining_seconds, 0)

  def test_refresh_catalog_non_fatal_api_failure_and_empty_refusal(self) -> None:
    def fake_get_no_api(url: str, timeout: float = 20.0, headers: dict | None = None) -> str:
      if url == ollama_catalog.OLLAMA_API_TAGS_URL:
        raise OSError("timeout")
      if "c=local" in url:
        return SAMPLE_LOCAL_SEARCH_PAGE_2
      return SAMPLE_CLOUD_SEARCH_PAGE_1

    with tempfile.TemporaryDirectory() as tmp:
      target = Path(tmp) / "out.json"
      with patch.object(ollama_catalog, "_http_get_text", side_effect=fake_get_no_api):
        result = ollama_catalog.refresh_catalog(target_path=target, bypass_cooldown=True)
      self.assertEqual(result["count"], 3)

      # Refuses to overwrite existing file if scrape yields 0 models
      with patch.object(ollama_catalog, "_http_get_text", return_value="<html></html>"):
        with self.assertRaises(ollama_catalog.CatalogValidationError):
          ollama_catalog.refresh_catalog(target_path=target, bypass_cooldown=True)
      saved = json.loads(target.read_text(encoding="utf-8"))
      self.assertEqual(len(saved["models"]), 3)

  def test_fetch_model_tags_validation_parsing_and_cache(self) -> None:
    for bad in ("", "../etc/passwd", "foo?bar=1", "https://ollama.com/library/qwen4", "a/b/c"):
      with self.assertRaises(ValueError):
        ollama_catalog.fetch_model_tags(bad)

    calls = 0

    def fake_get(url: str, timeout: float = 20.0, headers: dict | None = None) -> str:
      nonlocal calls
      calls += 1
      return SAMPLE_TAGS_HTML

    with (
      patch.object(ollama_catalog, "_http_get_text", side_effect=fake_get),
      patch.object(ollama_catalog, "_lookup_catalog_cloud_tags", return_value=["demo:27b-cloud"]),
    ):
      rows1 = ollama_catalog.fetch_model_tags("demo", use_cache=True)
      rows2 = ollama_catalog.fetch_model_tags("demo", use_cache=True)

    self.assertEqual(calls, 1)
    self.assertEqual(len(rows1), 3)
    self.assertEqual(rows1, rows2)

    by_name = {r["name"]: r for r in rows1}
    self.assertFalse(by_name["demo:latest"]["isCloud"])
    self.assertEqual(by_name["demo:latest"]["sizeLabel"], "4.7GB")
    self.assertEqual(by_name["demo:latest"]["sizeBytes"], 4_700_000_000)
    self.assertEqual(by_name["demo:latest"]["contextLength"], "128K")
    self.assertEqual(by_name["demo:latest"]["updatedLabel"], "2 weeks ago")

    self.assertTrue(by_name["demo:cloud"]["isCloud"])
    self.assertIsNone(by_name["demo:cloud"]["sizeBytes"])
    self.assertTrue(by_name["demo:27b-cloud"]["isCloud"])

  def test_bundled_catalog_is_valid_and_has_local_cloud_hybrid(self) -> None:
    catalog = ollama_catalog.load_catalog(cache_path=Path("/nonexistent/ollama_catalog_cache.json"))
    self.assertEqual(catalog["source"], "bundled")
    self.assertGreater(catalog["count"], 0)
    models = catalog["models"]
    self.assertTrue(any(m["hasLocal"] and not m["hasCloud"] for m in models))
    self.assertTrue(any(m["hasCloud"] and not m["hasLocal"] for m in models))
    self.assertTrue(any(m["hasLocal"] and m["hasCloud"] for m in models))


if __name__ == "__main__":
  unittest.main()
