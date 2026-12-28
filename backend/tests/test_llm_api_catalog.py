"""Unit tests for Ollama catalog routes in backend/llm_api.py."""

from __future__ import annotations

import unittest
from unittest.mock import patch

from backend import llm_api
from backend.ollama import routes as ollama_routes
from backend.ollama.catalog import CatalogCooldownError, CatalogError


class LlmApiCatalogRoutesTests(unittest.TestCase):
  def setUp(self) -> None:
    self.client = llm_api.app.test_client()

  def test_catalog_get_returns_disk_catalog(self) -> None:
    fake_catalog = {
      "models": [{"slug": "gemma4", "name": "gemma4", "hasLocal": True, "hasCloud": False}],
      "source": "bundled",
      "updatedAt": "2026-12-01T00:00:00Z",
      "count": 1,
    }
    with patch.object(ollama_routes, "load_catalog", return_value=fake_catalog) as mock_load:
      response = self.client.get("/api/models/catalog")

    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.get_json(), fake_catalog)
    mock_load.assert_called_once_with()

  def test_catalog_routes_reject_non_local_origin(self) -> None:
    headers = {"Origin": "https://evil.example.com"}

    res_get = self.client.get("/api/models/catalog", headers=headers)
    res_refresh = self.client.post("/api/models/catalog/refresh", headers=headers)
    res_tags = self.client.get("/api/models/catalog/gemma4/tags", headers=headers)

    self.assertEqual(res_get.status_code, 403)
    self.assertEqual(res_refresh.status_code, 403)
    self.assertEqual(res_tags.status_code, 403)

  def test_catalog_refresh_success_cooldown_and_upstream_error(self) -> None:
    refreshed = {
      "models": [{"slug": "gemma4", "name": "gemma4", "hasLocal": True, "hasCloud": False}],
      "source": "cache",
      "updatedAt": "2026-12-23T00:00:00Z",
      "count": 1,
      "stats": {"total": 1},
    }
    with patch.object(ollama_routes, "refresh_catalog", return_value=refreshed):
      ok_res = self.client.post("/api/models/catalog/refresh")

    self.assertEqual(ok_res.status_code, 200)
    self.assertEqual(
      ok_res.get_json(),
      {
        "models": refreshed["models"],
        "source": "cache",
        "updatedAt": "2026-12-23T00:00:00Z",
        "count": 1,
      },
    )

    with patch.object(ollama_routes, "refresh_catalog", side_effect=CatalogCooldownError(12.5)):
      cd_res = self.client.post("/api/models/catalog/refresh")

    self.assertEqual(cd_res.status_code, 429)
    cd_json = cd_res.get_json()
    self.assertIn("error", cd_json)
    self.assertEqual(cd_json["retryAfter"], 12.5)

    with patch.object(ollama_routes, "refresh_catalog", side_effect=CatalogError("network down")):
      err_res = self.client.post("/api/models/catalog/refresh")

    self.assertEqual(err_res.status_code, 502)
    self.assertEqual(err_res.get_json(), {"error": "network down"})

  def test_catalog_tags_validates_slug_supports_namespace_and_fallback(self) -> None:
    bad_res = self.client.get("/api/models/catalog/a/b/c/tags")
    self.assertEqual(bad_res.status_code, 400)
    self.assertIn("error", bad_res.get_json())

    live_tags = [
      {
        "name": "owner/model:latest",
        "tag": "latest",
        "sizeLabel": "4.7GB",
        "sizeBytes": 4_700_000_000,
        "contextLength": "128K",
        "updatedLabel": "2 weeks ago",
        "isCloud": False,
      }
    ]
    with (
      patch.object(ollama_routes, "fetch_model_tags", return_value=live_tags) as mock_fetch,
      patch.object(ollama_routes, "load_catalog", return_value={"models": []}),
    ):
      live_res = self.client.get("/api/models/catalog/owner/model/tags")

    self.assertEqual(live_res.status_code, 200)
    mock_fetch.assert_called_once_with("owner/model")
    self.assertEqual(
      live_res.get_json(),
      {
        "slug": "owner/model",
        "tags": live_tags,
        "source": "live",
      },
    )

    fallback_tags = [
      {
        "name": "cloud-model:671b-cloud",
        "tag": "671b-cloud",
        "sizeLabel": "",
        "sizeBytes": None,
        "contextLength": "",
        "updatedLabel": "",
        "isCloud": True,
      }
    ]
    with (
      patch.object(ollama_routes, "fetch_model_tags", return_value=fallback_tags),
      patch.object(
        ollama_routes,
        "load_catalog",
        return_value={"models": [{"slug": "cloud-model", "cloudTags": ["cloud-model:671b-cloud"]}]},
      ),
    ):
      fb_res = self.client.get("/api/models/catalog/cloud-model/tags")

    self.assertEqual(fb_res.status_code, 200)
    fb_json = fb_res.get_json()
    self.assertEqual(fb_json["source"], "fallback")
    self.assertEqual(fb_json["tags"], fallback_tags)
    self.assertIn("warning", fb_json)

    with (
      patch.object(ollama_routes, "fetch_model_tags", return_value=[]),
      patch.object(ollama_routes, "load_catalog", return_value={"models": []}),
    ):
      empty_res = self.client.get("/api/models/catalog/unknown-model/tags")

    self.assertEqual(empty_res.status_code, 502)
    self.assertIn("error", empty_res.get_json())


if __name__ == "__main__":
  unittest.main()
