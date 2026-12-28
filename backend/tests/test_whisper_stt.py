import inspect
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

from backend.speech.stt.routes import (
    delete_transcribe_model,
    list_transcribe_models,
    transcribe_status,
    unload_transcribe_model,
)
from backend.speech.stt.whisper import WHISPER_MODELS, WhisperSTTManager, resolve_repo_id


class TestWhisperSTTManager(unittest.TestCase):
    def setUp(self) -> None:
        self.manager = WhisperSTTManager()

    @patch("backend.speech.stt.whisper.ctranslate2")
    def test_resolve_runtime_prefers_cuda_int8_float16(self, mock_ct2: MagicMock) -> None:
        mock_ct2.get_cuda_device_count.return_value = 1
        mock_ct2.get_supported_compute_types.return_value = {"int8_float16", "float16", "int8"}

        device, compute, reason = self.manager._resolve_target_runtime("auto", "auto")
        self.assertEqual(device, "cuda")
        self.assertEqual(compute, "int8_float16")
        self.assertIsNone(reason)

    @patch("backend.speech.stt.whisper.ctranslate2")
    def test_resolve_runtime_falls_back_to_cpu_int8_with_reason(self, mock_ct2: MagicMock) -> None:
        mock_ct2.get_cuda_device_count.return_value = 0

        device, compute, reason = self.manager._resolve_target_runtime("auto", "auto")
        self.assertEqual(device, "cpu")
        self.assertEqual(compute, "int8")
        self.assertIsNotNone(reason)
        self.assertIn("No CUDA", reason)

    @patch("backend.speech.stt.whisper.WhisperModel")
    @patch("backend.speech.stt.whisper.ctranslate2")
    def test_cuda_init_failure_falls_back_to_cpu(
        self, mock_ct2: MagicMock, mock_whisper_cls: MagicMock
    ) -> None:
        mock_ct2.get_cuda_device_count.return_value = 1
        mock_ct2.get_supported_compute_types.return_value = {"int8_float16", "float16", "int8"}

        cpu_instance = MagicMock()
        mock_whisper_cls.side_effect = [RuntimeError("cublas64_12.dll not found"), cpu_instance]

        loaded = self.manager.load_model("small", "auto", "auto")
        self.assertIs(loaded, cpu_instance)
        status = self.manager.get_status()
        self.assertEqual(status["actualDevice"], "cpu")
        self.assertEqual(status["computeType"], "int8")
        self.assertIn("cublas64_12.dll", status["fallbackReason"])
        self.assertTrue(status["isLoaded"])

    @patch("backend.speech.stt.whisper.WhisperModel")
    @patch("backend.speech.stt.whisper.ctranslate2")
    def test_transcribe_passes_low_latency_kwargs_and_language(
        self, mock_ct2: MagicMock, mock_whisper_cls: MagicMock
    ) -> None:
        mock_ct2.get_cuda_device_count.return_value = 1
        mock_ct2.get_supported_compute_types.return_value = {"int8_float16", "float16", "int8"}

        model_instance = MagicMock()
        model_instance.transcribe.return_value = (
            [SimpleNamespace(text=" Hello "), SimpleNamespace(text="world ")],
            SimpleNamespace(language="en"),
        )
        mock_whisper_cls.return_value = model_instance

        result = self.manager.transcribe_file("dummy.wav", model_id="small", language="en")
        self.assertEqual(result["text"], "Hello world")
        self.assertEqual(result["device"], "cuda")
        self.assertEqual(result["model"], "small")
        self.assertIsInstance(result["durationMs"], int)

        _, kwargs = model_instance.transcribe.call_args
        self.assertEqual(kwargs["beam_size"], 1)
        self.assertEqual(kwargs["best_of"], 1)
        self.assertEqual(kwargs["temperature"], 0.0)
        self.assertTrue(kwargs["without_timestamps"])
        self.assertFalse(kwargs["condition_on_previous_text"])
        self.assertTrue(kwargs["vad_filter"])
        self.assertEqual(kwargs["vad_parameters"], {"min_silence_duration_ms": 300})
        self.assertEqual(kwargs["language"], "en")

    @patch("backend.speech.stt.whisper.WhisperModel")
    @patch("backend.speech.stt.whisper.ctranslate2")
    def test_transcribe_omits_language_for_auto(
        self, mock_ct2: MagicMock, mock_whisper_cls: MagicMock
    ) -> None:
        mock_ct2.get_cuda_device_count.return_value = 0
        model_instance = MagicMock()
        model_instance.transcribe.return_value = ([], SimpleNamespace())
        mock_whisper_cls.return_value = model_instance

        self.manager.transcribe_file("dummy.wav", model_id="tiny", language="auto")
        _, kwargs = model_instance.transcribe.call_args
        self.assertNotIn("language", kwargs)

    def test_curated_models_list_contains_expected_ids(self) -> None:
        ids = [m["id"] for m in WHISPER_MODELS]
        self.assertEqual(
            ids,
            ["tiny", "base", "small", "distil-large-v3", "medium", "large-v3-turbo"],
        )

    def test_large_v3_turbo_resolves_to_available_huggingface_repo(self) -> None:
        self.assertEqual(resolve_repo_id("large-v3-turbo"), "dropbox-dash/faster-whisper-large-v3-turbo")

    @patch("backend.speech.stt.whisper.WhisperModel")
    def test_rejects_arbitrary_hf_repos_local_paths_and_unc_paths(self, mock_whisper_cls: MagicMock) -> None:
        for bad_model in [
            "some-org/untrusted-model",
            "C:\\Temp\\model",
            "/tmp/model",
            "../models",
            "\\\\server\\share\\model",
            "nonexistent-size",
        ]:
            with self.subTest(bad_model=bad_model):
                with self.assertRaises(ValueError):
                    resolve_repo_id(bad_model)
                with self.assertRaises(ValueError):
                    self.manager.load_model(model_id=bad_model)
                with self.assertRaises(ValueError):
                    self.manager.preload(model_id=bad_model)
                with self.assertRaises(ValueError):
                    self.manager.transcribe_file("dummy.wav", model_id=bad_model)
        mock_whisper_cls.assert_not_called()

    @patch("backend.speech.stt.whisper.WhisperModel")
    def test_rejects_invalid_device_and_compute_type(self, mock_whisper_cls: MagicMock) -> None:
        with self.assertRaises(ValueError):
            self.manager.load_model(model_id="small", device="tpu")
        with self.assertRaises(ValueError):
            self.manager.load_model(model_id="small", compute_type="bfloat999")
        mock_whisper_cls.assert_not_called()

    def test_preload_endpoint_returns_400_on_unknown_model(self) -> None:
        from fastapi.testclient import TestClient
        from backend.tts_api import app

        client = TestClient(app, base_url="http://localhost:8000")
        resp = client.post("/api/transcribe/preload", json={"model": "attacker/evil-repo"})
        self.assertEqual(resp.status_code, 400)
        self.assertIn("Unknown Whisper model", resp.json()["detail"])


class TestWhisperEndpoints(unittest.TestCase):
    @patch("backend.speech.stt.routes.whisper_manager")
    def test_status_endpoint(self, mock_mgr: MagicMock) -> None:
        mock_mgr.get_status.return_value = {
            "backendOnline": True,
            "activeModel": "small",
            "actualDevice": "cuda",
            "gpuName": "NVIDIA GeForce RTX 3060",
            "computeType": "int8_float16",
            "fallbackReason": None,
            "isLoaded": True,
        }
        resp = transcribe_status()
        self.assertEqual(resp["gpuName"], "NVIDIA GeForce RTX 3060")

    @patch("backend.speech.stt.routes.whisper_manager")
    def test_models_endpoint(self, mock_mgr: MagicMock) -> None:
        mock_mgr.get_models.return_value = [{"id": "small", "installed": True}]
        resp = list_transcribe_models()
        self.assertEqual(resp["models"][0]["id"], "small")

    def test_blocking_whisper_endpoints_are_sync_for_threadpool_execution(self) -> None:
        for fn in (
            transcribe_status,
            list_transcribe_models,
            delete_transcribe_model,
            unload_transcribe_model,
        ):
            self.assertFalse(
                inspect.iscoroutinefunction(fn),
                f"{fn.__name__} should be a sync def so FastAPI runs it in its threadpool",
            )


if __name__ == "__main__":
    unittest.main()
