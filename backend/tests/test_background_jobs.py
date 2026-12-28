import io
import json
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.core.background_jobs import FileLockPool, JobRegistry


class _FakeHttpResponse:
    def __init__(self, payload: bytes, gate: threading.Event | None = None, started: threading.Event | None = None):
        self._stream = io.BytesIO(payload)
        self.headers = {"Content-Length": str(len(payload))}
        self._gate = gate
        self._started = started
        self._first_read = True

    def read(self, size: int = -1) -> bytes:
        if self._first_read:
            self._first_read = False
            if self._started is not None:
                self._started.set()
            if self._gate is not None:
                self._gate.wait(timeout=5)
        return self._stream.read(size)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        self._stream.close()
        return False


class BackgroundJobsUnitTests(unittest.TestCase):
    def test_job_registry_deduplicates_and_supports_late_reattach(self):
        registry = JobRegistry()
        gate = threading.Event()
        first_emitted = threading.Event()
        calls = 0

        def worker(emit):
            nonlocal calls
            calls += 1
            emit({"percent": 25, "stage": "downloading"})
            first_emitted.set()
            gate.wait(timeout=5)
            emit({"percent": 100, "stage": "completed"})

        job1, created1 = registry.start_or_attach("item-1", worker, initial_event={"percent": 0, "stage": "downloading"})
        self.assertTrue(created1)
        self.assertTrue(first_emitted.wait(timeout=5))

        job2, created2 = registry.start_or_attach("item-1", worker, initial_event={"percent": 0, "stage": "downloading"})
        self.assertFalse(created2)
        self.assertIs(job1, job2)
        self.assertEqual(calls, 1)

        # Late subscriber simulating F5 re-attach should get snapshot (25%) then 100%
        reattached_events = []

        def consume():
            reattached_events.extend(job2.iter_events())

        consumer = threading.Thread(target=consume)
        consumer.start()
        time.sleep(0.05)
        gate.set()
        consumer.join(timeout=5)

        self.assertGreaterEqual(len(reattached_events), 2)
        self.assertEqual(reattached_events[0]["percent"], 25)
        self.assertEqual(reattached_events[-1]["stage"], "completed")
        self.assertFalse(registry.is_active("item-1"))

    def test_file_lock_pool_serializes_same_path(self):
        pool = FileLockPool()
        order = []
        entered_first = threading.Event()
        release_first = threading.Event()

        with tempfile.TemporaryDirectory() as tmp:
            target = Path(tmp) / "shared.safetensors"

            def worker_a():
                with pool.lock_path(target):
                    order.append("a-enter")
                    entered_first.set()
                    release_first.wait(timeout=5)
                    order.append("a-exit")

            def worker_b():
                entered_first.wait(timeout=5)
                with pool.lock_path(target):
                    order.append("b-enter")
                    order.append("b-exit")

            t1 = threading.Thread(target=worker_a)
            t2 = threading.Thread(target=worker_b)
            t1.start()
            t2.start()
            self.assertTrue(entered_first.wait(timeout=5))
            time.sleep(0.05)
            release_first.set()
            t1.join(timeout=5)
            t2.join(timeout=5)

        self.assertEqual(order, ["a-enter", "a-exit", "b-enter", "b-exit"])


class ImageGenDownloadConcurrencyTests(unittest.TestCase):
    def setUp(self):
        from backend.llm_api import app

        self.app = app

    def test_duplicate_model_download_reattaches_without_winerror32_and_streams_active_state(self):
        from backend.image_gen import catalog, model_manager

        gate = threading.Event()
        started = threading.Event()
        url_calls = []

        def fake_open(url, headers=None, timeout=60):
            url_calls.append(url)
            return _FakeHttpResponse(b"model-weight-bytes", gate=gate, started=started)

        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "models"
            with (
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(model_manager, "open_safe_url", side_effect=fake_open),
                patch.object(model_manager, "get_catalog_file_sha256", return_value=None),
            ):
                results = {}

                def run_client(name, method, path):
                    client = self.app.test_client()
                    resp = client.open(path, method=method)
                    results[name] = (resp.status_code, resp.get_data(as_text=True))

                t1 = threading.Thread(
                    target=run_client, args=("first", "POST", "/api/image-gen/models/sd-turbo/download")
                )
                t1.start()
                self.assertTrue(started.wait(timeout=5))

                # Status and models endpoints must report the active download
                check_client = self.app.test_client()
                models_resp = check_client.get("/api/image-gen/models")
                self.assertEqual(models_resp.status_code, 200)
                self.assertIn("sd-turbo", models_resp.get_json()["activeDownloads"])

                status_resp = check_client.get("/api/image-gen/status")
                self.assertEqual(status_resp.status_code, 200)
                self.assertIn("sd-turbo", status_resp.get_json()["activeDownloads"])

                # Second POST + F5 GET /stream must both re-attach cleanly without WinError 32
                t2 = threading.Thread(
                    target=run_client, args=("second", "POST", "/api/image-gen/models/sd-turbo/download")
                )
                t3 = threading.Thread(
                    target=run_client, args=("reattach", "GET", "/api/image-gen/models/sd-turbo/download/stream")
                )
                t2.start()
                t3.start()
                time.sleep(0.05)
                gate.set()

                t1.join(timeout=5)
                t2.join(timeout=5)
                t3.join(timeout=5)

                # Only one actual HTTP download should have happened
                self.assertEqual(len(url_calls), 1)
                for label in ("first", "second", "reattach"):
                    code, body = results[label]
                    self.assertEqual(code, 200, f"{label} failed: {body}")
                    self.assertIn('"stage": "completed"', body)
                    self.assertNotIn('"stage": "error"', body)

                # Once complete, stream endpoint returns 204
                idle_stream = check_client.get("/api/image-gen/models/sd-turbo/download/stream")
                self.assertEqual(idle_stream.status_code, 204)

    def test_concurrent_models_sharing_artifact_serialize_without_collision(self):
        from backend.image_gen import catalog, model_manager

        shared_gate = threading.Event()
        shared_started = threading.Event()
        shared_downloads = []

        def fake_open(url, headers=None, timeout=60):
            if "qwen_3_4b.safetensors" in url:
                shared_downloads.append(url)
                return _FakeHttpResponse(b"shared-encoder", gate=shared_gate, started=shared_started)
            return _FakeHttpResponse(b"unique-artifact")

        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "models"
            with (
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(model_manager, "open_safe_url", side_effect=fake_open),
                patch.object(model_manager, "get_catalog_file_sha256", return_value=None),
            ):
                outputs = {}

                def run_dl(model_id):
                    outputs[model_id] = list(model_manager.download_model(model_id))

                t1 = threading.Thread(target=run_dl, args=("flux2-klein-4b",))
                t2 = threading.Thread(target=run_dl, args=("z-image-turbo",))
                t1.start()
                t2.start()
                self.assertTrue(shared_started.wait(timeout=5))
                time.sleep(0.05)
                shared_gate.set()
                t1.join(timeout=5)
                t2.join(timeout=5)

                # Shared qwen_3_4b.safetensors should only be downloaded ONCE
                self.assertEqual(len(shared_downloads), 1)
                self.assertEqual(outputs["flux2-klein-4b"][-1]["stage"], "completed")
                self.assertEqual(outputs["z-image-turbo"][-1]["stage"], "completed")


class UpscalerDownloadConcurrencyTests(unittest.TestCase):
    def setUp(self):
        from backend.llm_api import app

        self.app = app

    def test_duplicate_upscaler_model_download_reattaches_and_blocks_delete(self):
        from backend.upscaler import catalog

        gate = threading.Event()
        started = threading.Event()
        url_calls = []

        def fake_open(url, headers=None, timeout=60):
            url_calls.append(url)
            return _FakeHttpResponse(b"ncnn-weights", gate=gate, started=started)

        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "upscale"
            with (
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(catalog, "open_safe_url", side_effect=fake_open),
                patch.object(catalog, "get_catalog_file_sha256", return_value=None),
            ):
                results = {}

                def run_client(name, method, path):
                    client = self.app.test_client()
                    resp = client.open(path, method=method)
                    results[name] = (resp.status_code, resp.get_data(as_text=True))

                t1 = threading.Thread(
                    target=run_client, args=("first", "POST", "/api/upscale/models/4x-UltraSharp/download")
                )
                t1.start()
                self.assertTrue(started.wait(timeout=5))

                check_client = self.app.test_client()
                models_resp = check_client.get("/api/upscale/models")
                self.assertIn("4x-UltraSharp", models_resp.get_json()["activeDownloads"])

                # Deleting while downloading returns 409
                del_resp = check_client.delete("/api/upscale/models/4x-UltraSharp")
                self.assertEqual(del_resp.status_code, 409)

                t2 = threading.Thread(
                    target=run_client, args=("reattach", "GET", "/api/upscale/models/4x-UltraSharp/download/stream")
                )
                t2.start()
                time.sleep(0.05)
                gate.set()
                t1.join(timeout=5)
                t2.join(timeout=5)

                # 2 artifacts (.param + .bin), downloaded once each
                self.assertEqual(len(url_calls), 2)
                self.assertEqual(results["first"][0], 200)
                self.assertIn('"stage": "completed"', results["first"][1])
                self.assertEqual(results["reattach"][0], 200)
                self.assertIn('"stage": "completed"', results["reattach"][1])

    def test_duplicate_upscaler_engine_install_reattaches_instead_of_queuing_second_install(self):
        from backend.upscaler import installer

        gate = threading.Event()
        started = threading.Event()
        install_calls = 0

        def fake_install(callback=None):
            nonlocal install_calls
            install_calls += 1
            if callback:
                callback({"status": "installing", "stage": "downloading", "percent": 50, "message": "Halfway", "error": None})
            started.set()
            gate.wait(timeout=5)
            if callback:
                callback({"status": "idle", "stage": "completed", "percent": 100, "message": "Done", "error": None})
            return {"installed": True}

        with patch.object(installer, "install", side_effect=fake_install):
            results = {}

            def run_client(name, method, path):
                client = self.app.test_client()
                resp = client.open(path, method=method)
                results[name] = (resp.status_code, resp.get_data(as_text=True))

            t1 = threading.Thread(target=run_client, args=("first", "POST", "/api/upscale/install"))
            t1.start()
            self.assertTrue(started.wait(timeout=5))

            t2 = threading.Thread(target=run_client, args=("second", "POST", "/api/upscale/install"))
            t3 = threading.Thread(target=run_client, args=("stream", "GET", "/api/upscale/install/stream"))
            t2.start()
            t3.start()
            time.sleep(0.05)
            gate.set()
            t1.join(timeout=5)
            t2.join(timeout=5)
            t3.join(timeout=5)

            self.assertEqual(install_calls, 1)
            for key in ("first", "second", "stream"):
                self.assertEqual(results[key][0], 200)
                self.assertIn('"stage": "completed"', results[key][1])


class TtsWhisperSearxngOllamaConcurrencyTests(unittest.TestCase):
    def test_tts_voice_download_deduplicates_and_blocks_delete(self):
        from fastapi.testclient import TestClient
        from backend.speech.tts import voice_manager
        from backend.tts_api import app as tts_app

        gate = threading.Event()
        started = threading.Event()
        url_calls = []

        def fake_open(url, headers=None, timeout=60):
            url_calls.append(url)
            return _FakeHttpResponse(b"voice-bytes", gate=gate, started=started)

        with tempfile.TemporaryDirectory() as tmp:
            voices_dir = Path(tmp) / "tts"
            voices_dir.mkdir(parents=True, exist_ok=True)
            with (
                patch.object(voice_manager, "MODELS_DIR", voices_dir),
                patch.object(voice_manager, "ensure_models_dir", return_value=voices_dir),
                patch.object(voice_manager, "open_safe_url", side_effect=fake_open),
                patch.object(voice_manager, "get_catalog_file_sha256", return_value=None),
            ):
                results = {}

                def run_req(name, method, path):
                    client = TestClient(tts_app, base_url="http://localhost:8000")
                    resp = client.request(method, path)
                    results[name] = (resp.status_code, resp.text)

                t1 = threading.Thread(target=run_req, args=("first", "POST", "/api/tts/voices/en_US-ryan-medium/download"))
                t1.start()
                self.assertTrue(started.wait(timeout=5))

                check_client = TestClient(tts_app, base_url="http://localhost:8000")
                voices_resp = check_client.get("/api/tts/voices")
                self.assertIn("en_US-ryan-medium", voices_resp.json()["activeDownloads"])

                del_resp = check_client.delete("/api/tts/voices/en_US-ryan-medium")
                self.assertEqual(del_resp.status_code, 409)

                t2 = threading.Thread(
                    target=run_req, args=("stream", "GET", "/api/tts/voices/en_US-ryan-medium/download/stream")
                )
                t2.start()
                time.sleep(0.05)
                gate.set()
                t1.join(timeout=5)
                t2.join(timeout=5)

                self.assertEqual(len(url_calls), 2)
                self.assertEqual(results["first"][0], 200)
                self.assertIn('"stage": "completed"', results["first"][1])
                self.assertEqual(results["stream"][0], 200)
                self.assertIn('"stage": "completed"', results["stream"][1])

    def test_whisper_download_deduplicates_reports_active_and_blocks_delete(self):
        from fastapi.testclient import TestClient
        from backend.speech.stt import whisper as whisper_stt
        from backend.tts_api import app as tts_app

        gate = threading.Event()
        started = threading.Event()
        download_calls = []

        def fake_hf_download(repo_id, local_files_only=False):
            if local_files_only:
                raise FileNotFoundError("not installed")
            download_calls.append(repo_id)
            started.set()
            gate.wait(timeout=5)
            return "/fake/path"

        with patch.object(whisper_stt, "download_model", side_effect=fake_hf_download):
            results = {}

            def run_post(name):
                client = TestClient(tts_app, base_url="http://localhost:8000")
                resp = client.post("/api/transcribe/models/download", json={"modelId": "tiny"})
                results[name] = resp.status_code

            def run_stream():
                client = TestClient(tts_app, base_url="http://localhost:8000")
                resp = client.get("/api/transcribe/models/tiny/download/stream")
                results["stream"] = (resp.status_code, resp.text)

            t1 = threading.Thread(target=run_post, args=("first",))
            t1.start()
            self.assertTrue(started.wait(timeout=5))

            check_client = TestClient(tts_app, base_url="http://localhost:8000")
            models_resp = check_client.get("/api/transcribe/models")
            self.assertIn("tiny", models_resp.json()["activeDownloads"])
            tiny_entry = next(m for m in models_resp.json()["models"] if m["id"] == "tiny")
            self.assertTrue(tiny_entry["downloading"])

            del_resp = check_client.delete("/api/transcribe/models/tiny")
            self.assertEqual(del_resp.status_code, 409)

            t2 = threading.Thread(target=run_post, args=("second",))
            t3 = threading.Thread(target=run_stream)
            t2.start()
            t3.start()
            time.sleep(0.05)
            gate.set()
            t1.join(timeout=5)
            t2.join(timeout=5)
            t3.join(timeout=5)

            self.assertEqual(len(download_calls), 1)
            self.assertEqual(results["first"], 200)
            self.assertEqual(results["second"], 200)
            self.assertEqual(results["stream"][0], 200)
            self.assertIn('"stage": "completed"', results["stream"][1])

    def test_searxng_install_reattaches_via_stream_and_post(self):
        from backend.llm_api import app
        from backend.searxng import installer as searxng_installer

        gate = threading.Event()
        started = threading.Event()
        install_calls = 0

        def fake_install():
            nonlocal install_calls
            install_calls += 1
            yield {"status": "installing", "stage": "cloning", "percent": 30, "message": "Cloning..."}
            started.set()
            gate.wait(timeout=5)
            yield {"status": "completed", "stage": "completed", "percent": 100, "message": "Ready"}

        with patch.object(searxng_installer, "install_searxng", side_effect=fake_install):
            results = {}

            def run_req(name, method, path):
                client = app.test_client()
                resp = client.open(path, method=method)
                results[name] = (resp.status_code, resp.get_data(as_text=True))

            t1 = threading.Thread(target=run_req, args=("first", "POST", "/api/searxng/install"))
            t1.start()
            self.assertTrue(started.wait(timeout=5))

            t2 = threading.Thread(target=run_req, args=("stream", "GET", "/api/searxng/install/stream"))
            t2.start()
            time.sleep(0.05)
            gate.set()
            t1.join(timeout=5)
            t2.join(timeout=5)

            self.assertEqual(install_calls, 1)
            self.assertEqual(results["first"][0], 200)
            self.assertIn('"status": "completed"', results["first"][1])
            self.assertEqual(results["stream"][0], 200)
            self.assertIn('"status": "completed"', results["stream"][1])

    def test_ollama_pull_deduplicates_reports_active_reattaches_and_blocks_delete(self):
        from backend import llm_api
        from backend.ollama import routes as ollama_routes

        gate = threading.Event()
        started = threading.Event()
        pull_calls = []

        def fake_pull(model, stream=True):
            pull_calls.append(model)
            yield {"status": "pulling layer", "completed": 50, "total": 100}
            started.set()
            gate.wait(timeout=5)
            yield {"status": "success"}

        with patch.object(ollama_routes.ollama, "pull", side_effect=fake_pull):
            results = {}

            def run_req(name, method, path, body=None):
                client = llm_api.app.test_client()
                resp = client.open(path, method=method, json=body)
                results[name] = (resp.status_code, resp.get_data(as_text=True))

            t1 = threading.Thread(
                target=run_req, args=("first", "POST", "/api/models/pull", {"model": "gemma4:12b"})
            )
            t1.start()
            self.assertTrue(started.wait(timeout=5))

            check_client = llm_api.app.test_client()
            pulls_resp = check_client.get("/api/models/pulls")
            self.assertEqual(pulls_resp.status_code, 200)
            active = pulls_resp.get_json()["activePulls"]
            self.assertIn("gemma4:12b", active)
            self.assertEqual(active["gemma4:12b"]["progress"], 50.0)

            del_resp = check_client.delete("/api/models", json={"model": "gemma4:12b"})
            self.assertEqual(del_resp.status_code, 409)

            t2 = threading.Thread(
                target=run_req, args=("stream", "GET", "/api/models/pull/stream?model=gemma4:12b")
            )
            t2.start()
            time.sleep(0.05)
            gate.set()
            t1.join(timeout=5)
            t2.join(timeout=5)

            self.assertEqual(pull_calls, ["gemma4:12b"])
            self.assertEqual(results["first"][0], 200)
            self.assertIn('"status": "success"', results["first"][1])
            self.assertEqual(results["stream"][0], 200)
            self.assertIn('"status": "success"', results["stream"][1])

            idle = check_client.get("/api/models/pull/stream?model=gemma4:12b")
            self.assertEqual(idle.status_code, 204)


if __name__ == "__main__":
    unittest.main()
