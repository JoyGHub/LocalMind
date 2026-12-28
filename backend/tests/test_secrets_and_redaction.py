import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend import llm_api
from backend.core import secrets_store
from backend.files import readers, search, storage
from backend.searxng import installer as searxng_installer


class SecretsStoreAndRedactionTests(unittest.TestCase):
  def test_secrets_file_fallback_and_api_never_returns_raw_values(self):
    client = llm_api.app.test_client()
    with tempfile.TemporaryDirectory() as tmp:
      secrets_path = Path(tmp) / "data" / "secrets.json"
      with patch.object(secrets_store, "SECRETS_FILE", secrets_path), \
           patch.object(secrets_store, "_try_keyring", return_value=None):
        put_resp = client.put(
          "/api/secrets",
          json={"secrets": {"ollama_cloud_api_key": "olc-super-secret-9876", "serpapi_api_key": "serp-key-4321"}},
          headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(put_resp.status_code, 200)
        body = put_resp.get_json()
        self.assertEqual(body["backend"], "file")
        self.assertTrue(body["secrets"]["ollama_cloud_api_key"]["configured"])
        self.assertEqual(body["secrets"]["ollama_cloud_api_key"]["last4"], "9876")
        self.assertNotIn("olc-super-secret-9876", str(body))
        self.assertNotIn("serp-key-4321", str(body))

        # GET /api/secrets only returns masked status
        get_resp = client.get("/api/secrets")
        self.assertEqual(get_resp.status_code, 200)
        self.assertNotIn("olc-super-secret-9876", get_resp.get_data(as_text=True))

        # Backend consumers can retrieve raw secret server-side
        self.assertEqual(secrets_store.get_secret("ollama_cloud_api_key"), "olc-super-secret-9876")
        self.assertEqual(secrets_store.get_secret("serpapi_api_key"), "serp-key-4321")

        # Unknown secret key rejected with 400
        bad_resp = client.put("/api/secrets", json={"secrets": {"arbitrary_key": "val"}})
        self.assertEqual(bad_resp.status_code, 400)

        # DELETE removes the secret
        del_resp = client.delete("/api/secrets/serpapi_api_key")
        self.assertEqual(del_resp.status_code, 200)
        self.assertFalse(del_resp.get_json()["secrets"]["serpapi_api_key"]["configured"])
        self.assertIsNone(secrets_store.get_secret("serpapi_api_key"))

        if os.name != "nt":
          mode = stat.S_IMODE(secrets_path.stat().st_mode)
          self.assertEqual(mode, 0o600)

  def test_read_document_and_search_document_redact_env_and_ini_values_by_default(self):
    with tempfile.TemporaryDirectory() as tmp:
      staged_dir = Path(tmp) / "files"
      with patch.object(storage, "FILES_DIR", staged_dir):
        env_saved = storage.save_staged_file_bytes(
          b"# Database config\nAPI_KEY=sk-live-secret-12345\nexport DB_PASSWORD=super-secret-pw\n",
          ".env",
        )
        ini_saved = storage.save_staged_file_bytes(
          b"[auth]\ntoken = ini-secret-token-999\n# comment\n",
          "app.ini",
        )

        env_doc = readers.read_document({"file_id": env_saved["fileName"], "original_name": ".env"})
        self.assertTrue(env_doc.get("valuesRedacted"))
        self.assertIn("API_KEY=[REDACTED]", env_doc["content"])
        self.assertIn("export DB_PASSWORD=[REDACTED]", env_doc["content"])
        self.assertNotIn("sk-live-secret-12345", env_doc["content"])
        self.assertNotIn("super-secret-pw", env_doc["content"])

        ini_doc = readers.read_document({"file_id": ini_saved["fileName"], "original_name": "app.ini"})
        self.assertTrue(ini_doc.get("valuesRedacted"))
        self.assertIn("[auth]", ini_doc["content"])
        self.assertNotIn("ini-secret-token-999", ini_doc["content"])

        # search_document cannot probe or match redacted secret values
        search_secret = search.search_documents({
          "query": "sk-live-secret-12345",
          "files": [{"id": "file_1", "file_id": env_saved["fileName"], "original_name": ".env"}],
        })
        self.assertEqual(search_secret["matchCount"], 0)

        search_key = search.search_documents({
          "query": "API_KEY",
          "files": [{"id": "file_1", "file_id": env_saved["fileName"], "original_name": ".env"}],
        })
        self.assertEqual(search_key["matchCount"], 1)
        self.assertNotIn("sk-live-secret-12345", str(search_key))

  def test_searxng_settings_written_with_0o600_permissions(self):
    with tempfile.TemporaryDirectory() as tmp:
      install_dir = Path(tmp) / "searxng"
      settings_path = install_dir / "settings.yml"
      meta_path = install_dir / "install_meta.json"
      open_modes = []
      real_open = os.open

      def tracking_open(path, flags, mode=0o777):
        if Path(path) == settings_path:
          open_modes.append(mode)
        return real_open(path, flags, mode)

      with patch.object(searxng_installer, "INSTALL_DIR", install_dir), \
           patch.object(searxng_installer, "SETTINGS_PATH", settings_path), \
           patch.object(searxng_installer, "META_PATH", meta_path), \
           patch.object(searxng_installer, "REPO_DIR", install_dir / "repo"), \
           patch("backend.searxng.installer.os.open", side_effect=tracking_open):
        searxng_installer._write_config_and_metadata()

      self.assertEqual(open_modes, [0o600])
      self.assertTrue(settings_path.is_file())
      if os.name != "nt":
        self.assertEqual(stat.S_IMODE(settings_path.stat().st_mode), 0o600)


if __name__ == "__main__":
  unittest.main()
