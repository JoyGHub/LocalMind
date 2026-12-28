import io
import json
import unittest
from unittest.mock import MagicMock, patch

from backend import llm_api


class LlmApiOllamaStatusTests(unittest.TestCase):
  def setUp(self):
    self.client = llm_api.app.test_client()

  def test_rejects_non_local_origin(self):
    res = self.client.get("/api/ollama/status", headers={"Origin": "https://example.com"})
    self.assertEqual(res.status_code, 403)

  def test_returns_running_status_with_stats(self):
    fake_resp = MagicMock()
    fake_resp.read.return_value = json.dumps({"version": "0.12.3"}).encode("utf-8")
    fake_resp.__enter__.return_value = fake_resp
    fake_resp.__exit__.return_value = False

    fake_models = {
      "models": [
        {"model": "gemma3:12b", "size": 1000},
        {"model": "gpt-oss:120b-cloud", "size": 0},
      ]
    }
    fake_ps = {
      "models": [
        {
          "name": "gemma3:12b",
          "model": "gemma3:12b",
          "size": 2000,
          "size_vram": 1500,
          "context_length": 8192,
          "expires_at": "2026-12-23T01:00:00Z",
          "details": {
            "family": "gemma3",
            "parameter_size": "12B",
            "quantization_level": "Q4_K_M",
          },
        }
      ]
    }

    with (
      patch("backend.ollama.routes.urlopen", return_value=fake_resp),
      patch("backend.ollama.routes.ollama.list", return_value=fake_models),
      patch("backend.ollama.routes.ollama.ps", return_value=fake_ps),
      patch("backend.ollama.routes.shutil.which", return_value=None),
    ):
      res = self.client.get("/api/ollama/status", headers={"Origin": "http://localhost:3333"})

    self.assertEqual(res.status_code, 200)
    data = res.get_json()
    self.assertTrue(data["running"])
    self.assertEqual(data["version"], "0.12.3")
    self.assertEqual(data["installedModelsCount"], 2)
    self.assertEqual(data["localModelsCount"], 1)
    self.assertEqual(data["cloudModelsCount"], 1)
    self.assertEqual(data["totalModelsSizeBytes"], 1000)
    self.assertEqual(data["runningModelsCount"], 1)
    self.assertEqual(data["totalLoadedSizeBytes"], 2000)
    self.assertEqual(data["totalVramBytes"], 1500)
    self.assertEqual(data["runningModels"][0]["quantizationLevel"], "Q4_K_M")

  def test_returns_disconnected_status_when_unreachable(self):
    with (
      patch("backend.ollama.routes.urlopen", side_effect=OSError("Connection refused")),
      patch("backend.ollama.routes.shutil.which", return_value=None),
    ):
      res = self.client.get("/api/ollama/status")

    self.assertEqual(res.status_code, 200)
    data = res.get_json()
    self.assertFalse(data["running"])
    self.assertIn("Connection refused", data["error"])
    self.assertEqual(data["runningModels"], [])
    self.assertFalse(data["installedBinary"])


if __name__ == "__main__":
  unittest.main()
