import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from backend.ollama import cloud_pricing


class CloudPricingTests(unittest.TestCase):
  def test_normalization_and_candidates(self):
    self.assertEqual(cloud_pricing.normalize_cloud_model_key("beam:cloud"), "beam")
    self.assertEqual(cloud_pricing.normalize_cloud_model_key("qwen3-coder:480b-cloud"), "qwen3-coder:480b")
    self.assertEqual(cloud_pricing.get_base_model_name("qwen3-coder:480b-cloud"), "qwen3-coder")
    self.assertEqual(
      cloud_pricing.candidate_lookup_keys("qwen3-coder:480b-cloud"),
      ["qwen3-coder:480b-cloud", "qwen3-coder:480b", "qwen3-coder"],
    )
    self.assertTrue(cloud_pricing.is_cloud_model_name("beam:cloud"))
    self.assertTrue(cloud_pricing.is_cloud_model_name("deepseek-v3.1:671b-cloud"))
    self.assertFalse(cloud_pricing.is_cloud_model_name("gemma3:12b"))

  def test_parse_ollama_model_page_html(self):
    html = """
    <div class="pricing-card">
      <div>Cost /1M tokens</div>
      <div><span>$0.125</span><span>input</span></div>
      <div><span>$0.015</span><span>cached</span></div>
      <div><span>$0.40</span><span>output</span></div>
    </div>
    """
    entry = cloud_pricing.parse_ollama_model_page_html(html, "beam", updated_at="2026-12-19T00:00:00Z")
    self.assertIsNotNone(entry)
    self.assertEqual(entry["model"], "beam")
    self.assertEqual(entry["inputPerMillion"], 0.125)
    self.assertEqual(entry["cachedInputPerMillion"], 0.015)
    self.assertEqual(entry["outputPerMillion"], 0.4)
    self.assertEqual(entry["source"], "ollama")

  def test_parse_ollama_pricing_page_html(self):
    html = """
    <table>
      <tr><th>Model</th><th>Input</th><th>Cached</th><th>Output</th></tr>
      <tr><td>beam:cloud</td><td>$0.125</td><td>$0.015</td><td>$0.40</td></tr>
      <tr><td>glm-4.6:cloud</td><td>$0.50</td><td>$1.20</td></tr>
    </table>
    """
    parsed = cloud_pricing.parse_ollama_pricing_page_html(html, updated_at="2026-12-19T00:00:00Z")
    self.assertIn("beam", parsed)
    self.assertEqual(parsed["beam"]["cachedInputPerMillion"], 0.015)
    self.assertIn("glm-4.6", parsed)
    self.assertNotIn("cachedInputPerMillion", parsed["glm-4.6"])
    self.assertEqual(parsed["glm-4.6"]["outputPerMillion"], 1.2)

  def test_parse_models_dev_payload(self):
    payload = {
      "ollama-cloud": {
        "models": {
          "qwen3-coder:480b": {
            "cost": {"input": 0.45, "cache_read": 0.09, "output": 1.8},
          }
        }
      }
    }
    parsed = cloud_pricing.parse_models_dev_payload(payload, updated_at="2026-12-19T00:00:00Z")
    self.assertEqual(parsed["qwen3-coder:480b"]["source"], "models.dev")
    self.assertEqual(parsed["qwen3-coder:480b"]["cachedInputPerMillion"], 0.09)

  def test_disk_cache_and_fallback_flow(self):
    with tempfile.TemporaryDirectory() as tmpdir:
      cache_path = Path(tmpdir) / "pricing_cache.json"
      fallback_path = Path(tmpdir) / "fallback.json"
      fallback_path.write_text(
        json.dumps(
          {
            "models": {
              "beam": {
                "model": "beam",
                "inputPerMillion": 0.125,
                "cachedInputPerMillion": 0.015,
                "outputPerMillion": 0.4,
                "source": "bundled",
                "updatedAt": "2026-12-19T00:00:00Z",
              }
            }
          }
        ),
        encoding="utf-8",
      )

      with (
        patch.object(cloud_pricing, "fetch_ollama_pricing_page", side_effect=RuntimeError("offline")),
        patch.object(cloud_pricing, "fetch_models_dev_pricing", return_value={"alpha": {"model": "alpha", "inputPerMillion": 1.0, "outputPerMillion": 2.0, "source": "models.dev", "updatedAt": "2026-12-19T00:00:00Z"}}),
      ):
        result = cloud_pricing.get_cloud_pricing(
          force_refresh=True,
          cache_path=cache_path,
          fallback_path=fallback_path,
        )
      self.assertFalse(result["cacheHit"])
      self.assertIn("models.dev", result["sourcesUsed"])
      self.assertIn("alpha", result["models"])
      self.assertIn("beam", result["models"])
      self.assertTrue(cache_path.exists())

      # Second call hits disk cache without calling fetchers
      with (
        patch.object(cloud_pricing, "fetch_ollama_pricing_page", side_effect=AssertionError("should not fetch")),
        patch.object(cloud_pricing, "fetch_models_dev_pricing", side_effect=AssertionError("should not fetch")),
      ):
        cached = cloud_pricing.get_cloud_pricing(
          force_refresh=False,
          cache_path=cache_path,
          fallback_path=fallback_path,
        )
      self.assertTrue(cached["cacheHit"])
      self.assertIn("alpha", cached["models"])


if __name__ == "__main__":
  unittest.main()
