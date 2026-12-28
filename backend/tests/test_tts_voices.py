import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from fastapi import HTTPException

from backend.speech.tts import catalog, routes, voice_manager


def _run_coro_sync(coro):
    try:
        coro.send(None)
    except StopIteration as exc:
        return exc.value
    raise AssertionError("Coroutine did not complete synchronously")


class TestTtsVoices(unittest.TestCase):
    def test_catalog_voices_uninstalled_by_default(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            with patch.object(catalog, "MODELS_DIR", tmp_dir):
                entries = catalog.catalog_with_disk_status()
                hfc = next(e for e in entries if e["id"] == "en_US-hfc_female-medium")
                self.assertFalse(hfc["installed"])
                self.assertNotIn("builtIn", hfc)

                amy = next(e for e in entries if e["id"] == "en_US-amy-medium")
                self.assertFalse(amy["installed"])

    def test_custom_and_installed_voices_detected_on_disk(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            (tmp_dir / "en_US-amy-medium.onnx").write_bytes(b"onnx-data")
            (tmp_dir / "en_US-amy-medium.onnx.json").write_bytes(b"{}")
            (tmp_dir / "my_custom_voice.onnx").write_bytes(b"custom-onnx")
            (tmp_dir / "my_custom_voice.onnx.json").write_bytes(b"{}")
            # Incomplete pair should not be marked installed
            (tmp_dir / "en_US-ryan-medium.onnx").write_bytes(b"only-onnx")

            with patch.object(catalog, "MODELS_DIR", tmp_dir):
                entries = catalog.catalog_with_disk_status()
                by_id = {e["id"]: e for e in entries}

                self.assertTrue(by_id["en_US-amy-medium"]["installed"])
                self.assertFalse(by_id["en_US-ryan-medium"]["installed"])
                self.assertIn("my_custom_voice", by_id)
                self.assertTrue(by_id["my_custom_voice"]["installed"])

    def test_resolve_voice_model_path_fallback_and_empty_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            with patch.object(catalog, "MODELS_DIR", tmp_dir):
                with self.assertRaises(ValueError):
                    catalog.resolve_voice_model_path(None)
                with self.assertRaises(ValueError):
                    catalog.resolve_voice_model_path("en_US-hfc_female-medium")

            amy_onnx = tmp_dir / "en_US-amy-medium.onnx"
            amy_onnx.write_bytes(b"onnx-data")
            (tmp_dir / "en_US-amy-medium.onnx.json").write_bytes(b"{}")

            with patch.object(catalog, "MODELS_DIR", tmp_dir):
                resolved_id, resolved_path = catalog.resolve_voice_model_path("en_US-amy-medium")
                self.assertEqual(resolved_id, "en_US-amy-medium")
                self.assertEqual(resolved_path, amy_onnx)

                fallback_id, fallback_path = catalog.resolve_voice_model_path("nonexistent-voice")
                self.assertEqual(fallback_id, "en_US-amy-medium")
                self.assertEqual(fallback_path, amy_onnx)

                default_id, default_path = catalog.resolve_voice_model_path(None)
                self.assertEqual(default_id, "en_US-amy-medium")
                self.assertEqual(default_path, amy_onnx)

    def test_piper_voice_cache_and_delete_eviction(self) -> None:
        voice_manager._voice_cache.clear()
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            onnx = tmp_dir / "en_US-amy-medium.onnx"
            json_file = tmp_dir / "en_US-amy-medium.onnx.json"
            onnx.write_bytes(b"onnx")
            json_file.write_bytes(b"{}")

            mock_instance = MagicMock()
            with patch.object(voice_manager, "MODELS_DIR", tmp_dir), \
                 patch.object(voice_manager.PiperVoice, "load", return_value=mock_instance) as mock_load:
                v1 = voice_manager.get_piper_voice("en_US-amy-medium", onnx)
                v2 = voice_manager.get_piper_voice("en_US-amy-medium", onnx)
                self.assertIs(v1, mock_instance)
                self.assertIs(v2, mock_instance)
                mock_load.assert_called_once_with(str(onnx))

                deleted = voice_manager.delete_voice("en_US-amy-medium")
                self.assertTrue(deleted)
                self.assertFalse(onnx.exists())
                self.assertFalse(json_file.exists())
                self.assertNotIn("en_US-amy-medium", voice_manager._voice_cache)

    def test_hfc_female_voice_can_be_deleted_when_installed(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            (tmp_dir / "en_US-hfc_female-medium.onnx").write_bytes(b"onnx")
            (tmp_dir / "en_US-hfc_female-medium.onnx.json").write_bytes(b"{}")
            with patch.object(voice_manager, "MODELS_DIR", tmp_dir):
                res = _run_coro_sync(routes.delete_tts_voice("en_US-hfc_female-medium"))
                self.assertTrue(res["deleted"])
                self.assertEqual(res["voiceId"], "en_US-hfc_female-medium")

            with patch.object(voice_manager, "MODELS_DIR", tmp_dir):
                with self.assertRaises(HTTPException) as ctx:
                    _run_coro_sync(routes.delete_tts_voice("en_US-hfc_female-medium"))
                self.assertEqual(ctx.exception.status_code, 404)

    def test_catalog_excludes_missing_ro_irina_and_includes_real_irina(self) -> None:
        ids = {voice["id"] for voice in catalog.CATALOG_VOICES}
        self.assertNotIn("ro_RO-irina-medium", ids)
        self.assertIn("ru_RU-irina-medium", ids)
        self.assertIn("ro_RO-mihai-medium", ids)
        self.assertIn("en_US-hfc_female-medium", ids)
        self.assertGreaterEqual(len(catalog.CATALOG_VOICES), 40)
        self.assertEqual(len(ids), len(catalog.CATALOG_VOICES))

    def test_rejects_windows_drive_prefix_and_traversal_voice_ids(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            with patch.object(catalog, "MODELS_DIR", tmp_dir), \
                 patch.object(voice_manager, "MODELS_DIR", tmp_dir):
                for bad_id in ["D:evil", "C:foo", "a:b", "../escape", "..", ".", "foo/bar", "foo\\bar", "voice*glob"]:
                    with self.subTest(bad_id=bad_id):
                        with self.assertRaises(ValueError):
                            catalog.resolve_voice_model_path(bad_id)
                        with self.assertRaises(ValueError):
                            voice_manager.delete_voice(bad_id)


if __name__ == "__main__":
    unittest.main()
