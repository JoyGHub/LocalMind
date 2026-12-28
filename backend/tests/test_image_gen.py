import base64
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import zipfile
from pathlib import Path
from unittest.mock import patch

from backend.image_gen import catalog, installer, model_manager, storage
from backend.image_gen.catalog import CATALOG_MODELS, catalog_with_disk_status
from backend.image_gen.generator import (
  GenerationCancelledError,
  cancel_generation_request,
  generate_image,
  generation_request_scope,
)


class _FakePopenProcess:
  def __init__(self, returncode: int = 0, stdout: bytes = b"", stderr: bytes = b""):
    self._returncode = returncode
    self.stdout = io.BytesIO(stdout)
    self.stderr = io.BytesIO(stderr)

  def poll(self):
    return self._returncode

  def wait(self, timeout=None):
    return self._returncode

  def terminate(self):
    pass

  def kill(self):
    pass


def make_png_bytes(width: int, height: int) -> bytes:
  ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
  return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr + b"\x00\x00\x00\x00"


def make_jpeg_bytes(width: int, height: int) -> bytes:
  sof0 = b"\xff\xc0" + struct.pack(">HBHH", 8, 8, height, width) + b"\x01\x11\x00"
  return b"\xff\xd8" + sof0 + b"\xff\xd9"


def make_webp_vp8_bytes(width: int, height: int) -> bytes:
  vp8_header = b"\x00\x00\x00\x9d\x01\x2a" + struct.pack("<HH", width, height)
  chunk = b"VP8 " + struct.pack("<I", len(vp8_header)) + vp8_header
  return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


class ImageGenTests(unittest.TestCase):
  def _fake_model(self, supports_ref_edit: bool = False):
    return {
      "id": "flux2-klein-4b" if supports_ref_edit else "sd-turbo",
      "name": "FLUX.2 Klein 4B" if supports_ref_edit else "SD Turbo",
      "supportsImg2Img": True,
      "supportsRefEdit": supports_ref_edit,
      "defaultSteps": 4,
      "defaultCfg": 1.0,
      "defaultResolution": "1024x1024" if supports_ref_edit else "512x512",
      "files": [],
    }

  def _mock_subprocess_creating_output(self, captured_args: list):
    def fake_popen(args, **_kwargs):
      captured_args.append(list(args))
      output_idx = args.index("-o") + 1
      Path(args[output_idx]).write_bytes(make_png_bytes(512, 512))
      return _FakePopenProcess(returncode=0)

    return fake_popen

  def test_txt2img_generation_preserves_existing_behavior(self):
    captured_args = []
    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      with (
        patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
        patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model(False)),
        patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
        patch("backend.image_gen.generator.subprocess.Popen", side_effect=self._mock_subprocess_creating_output(captured_args)),
      ):
        result = generate_image({"prompt": "a red fox"})

      self.assertEqual(result["mode"], "txt2img")
      self.assertEqual(result["width"], 512)
      self.assertEqual(result["height"], 512)
      self.assertEqual(result["steps"], 4)
      self.assertNotIn("-i", captured_args[0])
      self.assertNotIn("-r", captured_args[0])

  def test_img2img_with_base64_png_preserves_aspect_and_cleans_temp_file(self):
    captured_args = []
    seen_input_exists = []
    png_b64 = base64.b64encode(make_png_bytes(1920, 1080)).decode("ascii")

    def fake_popen(args, **_kwargs):
      captured_args.append(list(args))
      in_idx = args.index("-i") + 1
      seen_input_exists.append(Path(args[in_idx]).is_file())
      out_idx = args.index("-o") + 1
      Path(args[out_idx]).write_bytes(make_png_bytes(704, 384))
      return _FakePopenProcess(returncode=0)

    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      with (
        patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
        patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model(False)),
        patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
        patch("backend.image_gen.generator.subprocess.Popen", side_effect=fake_popen),
      ):
        result = generate_image({
          "prompt": "watercolor landscape",
          "input_image": f"data:image/png;base64,{png_b64}",
          "strength": 0.5,
        })

    self.assertEqual(result["mode"], "img2img")
    self.assertEqual(result["strength"], 0.5)
    self.assertEqual(result["width"], 704)
    self.assertEqual(result["height"], 384)
    self.assertEqual(result["steps"], 8)
    self.assertTrue(seen_input_exists[0])
    temp_input_path = Path(captured_args[0][captured_args[0].index("-i") + 1])
    self.assertFalse(temp_input_path.exists())

  def test_img2img_parses_jpeg_and_webp_dimensions(self):
    for label, raw in [
      ("jpeg", make_jpeg_bytes(800, 1200)),
      ("webp", make_webp_vp8_bytes(800, 1200)),
    ]:
      with self.subTest(label=label):
        captured_args = []
        b64 = base64.b64encode(raw).decode("ascii")
        with tempfile.TemporaryDirectory() as tmp:
          out_dir = Path(tmp) / "generated_images"
          with (
            patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
            patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model(False)),
            patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
            patch("backend.image_gen.generator.subprocess.Popen", side_effect=self._mock_subprocess_creating_output(captured_args)),
          ):
            result = generate_image({"prompt": "portrait edit", "input_image": b64})
        self.assertGreater(result["height"], result["width"])

  def test_img2img_resolves_existing_generated_image_urls_and_filenames(self):
    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      out_dir.mkdir(parents=True, exist_ok=True)
      source_file = out_dir / "existing-123.png"
      source_file.write_bytes(make_png_bytes(640, 640))

      for ref in [
        "existing-123.png",
        "/api/image-gen/images/existing-123.png",
        "http://localhost:5000/api/image-gen/images/existing-123.png",
      ]:
        captured_args = []
        with (
          patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
          patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model(False)),
          patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
          patch("backend.image_gen.generator.subprocess.Popen", side_effect=self._mock_subprocess_creating_output(captured_args)),
        ):
          result = generate_image({"prompt": "make it night", "input_image": ref})
        self.assertEqual(result["mode"], "img2img")
        in_path = Path(captured_args[0][captured_args[0].index("-i") + 1])
        self.assertEqual(in_path.resolve(), source_file.resolve())

  def test_ref_edit_model_uses_ref_image_flag_for_multiple_inputs(self):
    captured_args = []
    img1 = base64.b64encode(make_png_bytes(1024, 1024)).decode("ascii")
    img2 = base64.b64encode(make_png_bytes(1024, 1024)).decode("ascii")

    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      with (
        patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
        patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model(True)),
        patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
        patch("backend.image_gen.generator.subprocess.Popen", side_effect=self._mock_subprocess_creating_output(captured_args)),
      ):
        result = generate_image({
          "prompt": "combine subjects",
          "input_image": f"data:image/png;base64,{img1}",
          "reference_images": [f"data:image/png;base64,{img2}"],
        })

    self.assertEqual(result["mode"], "ref_edit")
    self.assertNotIn("-i", captured_args[0])
    self.assertEqual(captured_args[0].count("-r"), 2)

  def test_rejects_invalid_inputs_and_path_traversal(self):
    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      out_dir.mkdir(parents=True, exist_ok=True)
      for bad_payload in [
        {"prompt": "edit", "input_image": "../../etc/passwd"},
        {"prompt": "edit", "input_image": "..\\secret.png"},
        {"prompt": "edit", "input_image": "https://example.com/a.png"},
        {"prompt": "edit", "input_image": "data:image/svg+xml;base64,PHN2Zy8+"},
        {"prompt": "edit", "input_image": "missing.png"},
        {"prompt": "edit", "input_image": base64.b64encode(make_png_bytes(512, 512)).decode("ascii"), "strength": 0},
        {"prompt": "edit", "input_image": base64.b64encode(make_png_bytes(512, 512)).decode("ascii"), "strength": 1.5},
        {"prompt": "edit", "input_image": base64.b64encode(make_png_bytes(512, 512)).decode("ascii"), "edit_mode": "invalid"},
      ]:
        with self.subTest(payload=bad_payload):
          with (
            patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
            patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model(False)),
            patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
          ):
            with self.assertRaises(ValueError):
              generate_image(bad_payload)

  def test_catalog_exposes_edit_capabilities(self):
    entries = catalog_with_disk_status()
    klein = next(item for item in entries if item["id"] == "flux2-klein-4b")
    sd_turbo = next(item for item in entries if item["id"] == "sd-turbo")
    self.assertTrue(klein["supportsImg2Img"])
    self.assertTrue(klein["supportsRefEdit"])
    self.assertTrue(sd_turbo["supportsImg2Img"])
    self.assertFalse(sd_turbo["supportsRefEdit"])

  def test_catalog_model_urls_and_filenames_are_consistent(self):
    by_id = {entry["id"]: entry for entry in CATALOG_MODELS}
    for model_id, entry in by_id.items():
      self.assertTrue(entry["files"], f"{model_id} has no files")
      for artifact in entry["files"]:
        self.assertTrue(artifact["url"].startswith("https://huggingface.co/"), artifact["url"])
        self.assertTrue(
          artifact["url"].endswith(f"/{artifact['filename']}"),
          f"{model_id}: URL {artifact['url']} does not match filename {artifact['filename']}",
        )

    klein_files = {item["filename"]: item["url"] for item in by_id["flux2-klein-4b"]["files"]}
    self.assertEqual(
      klein_files,
      {
        "flux-2-klein-4b-Q4_0.gguf": "https://huggingface.co/leejet/FLUX.2-klein-4B-GGUF/resolve/3b1f5a9dc3abb32238b053aeb3d823c30afdacbd/flux-2-klein-4b-Q4_0.gguf",
        "flux2-vae.safetensors": "https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/vae/flux2-vae.safetensors",
        "qwen_3_4b.safetensors": "https://huggingface.co/Comfy-Org/Flux-2-Klein-4B/resolve/5b3abca5c0dc1ecd4eaf3340868d09063fc1c965/split_files/text_encoders/qwen_3_4b.safetensors",
      },
    )

    z_image_files = {item["filename"]: item["url"] for item in by_id["z-image-turbo"]["files"]}
    self.assertEqual(
      z_image_files,
      {
        "z_image_turbo-Q4_K.gguf": "https://huggingface.co/leejet/Z-Image-Turbo-GGUF/resolve/c61c0e422dc8b541b7548cf33a4ef8302b0f8085/z_image_turbo-Q4_K.gguf",
        "ae.safetensors": "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/vae/ae.safetensors",
        "qwen_3_4b.safetensors": "https://huggingface.co/Comfy-Org/z_image_turbo/resolve/6fc90a3b1b653e935a0d175e260736de25b84df5/split_files/text_encoders/qwen_3_4b.safetensors",
      },
    )

  def test_download_model_writes_artifacts_and_skips_existing(self):
    class FakeDownloadResponse:
      def __init__(self, payload: bytes):
        self._bio = io.BytesIO(payload)
        self.headers = {"Content-Length": str(len(payload))}

      def read(self, n=-1):
        return self._bio.read(n)

      def __enter__(self):
        return self

      def __exit__(self, *args):
        return False

    requested_urls = []

    def fake_urlopen(req, headers=None, timeout=60):
      url = req.full_url if hasattr(req, "full_url") else str(req)
      requested_urls.append(url)
      return FakeDownloadResponse(f"weights:{url}".encode("utf-8"))

    with tempfile.TemporaryDirectory() as tmp:
      models_dir = Path(tmp) / "models"
      with (
        patch.object(catalog, "MODELS_DIR", models_dir),
        patch.object(model_manager, "open_safe_url", side_effect=fake_urlopen),
      ):
        events = list(model_manager.download_model("flux2-klein-4b"))
        self.assertEqual(events[-1]["stage"], "completed")
        self.assertEqual(len(requested_urls), 3)
        self.assertTrue((models_dir / "diffusion_models" / "flux-2-klein-4b-Q4_0.gguf").is_file())
        self.assertTrue((models_dir / "vae" / "flux2-vae.safetensors").is_file())
        self.assertTrue((models_dir / "text_encoders" / "qwen_3_4b.safetensors").is_file())
        self.assertEqual(list(models_dir.rglob("*.part")), [])

        requested_urls.clear()
        second_events = list(model_manager.download_model("flux2-klein-4b"))
        self.assertEqual(requested_urls, [])
        self.assertEqual(second_events[-1]["stage"], "completed")
        self.assertTrue(any("already downloaded" in event["message"] for event in second_events))


class ImageGenEndpointTests(unittest.TestCase):
  def setUp(self):
    from backend.llm_api import app

    self.client = app.test_client()

  def _fake_model(self):
    return {
      "id": "sd-turbo",
      "name": "SD Turbo",
      "supportsImg2Img": True,
      "supportsRefEdit": False,
      "defaultSteps": 4,
      "defaultCfg": 1.0,
      "defaultResolution": "512x512",
      "files": [],
    }

  def test_generate_endpoint_returns_400_on_validation_error(self):
    with patch("backend.image_gen.generator.generate_image", side_effect=ValueError("Invalid input image")):
      response = self.client.post("/api/image-gen/generate", json={"prompt": "edit", "input_image": "bad"})
    self.assertEqual(response.status_code, 400)
    self.assertIn("Invalid input image", response.get_json()["error"])

  def test_generate_endpoint_forwards_img2img_payload(self):
    expected = {
      "imageId": "id-1",
      "fileName": "id-1.png",
      "imageUrl": "/api/image-gen/images/id-1.png",
      "prompt": "make it blue",
      "modelId": "sd-turbo",
      "modelName": "SD Turbo",
      "width": 512,
      "height": 512,
      "steps": 8,
      "seed": -1,
      "mode": "img2img",
      "strength": 0.6,
    }
    with patch("backend.image_gen.generator.generate_image", return_value=expected) as mock_gen:
      response = self.client.post(
        "/api/image-gen/generate",
        json={"prompt": "make it blue", "input_image": "abc.png", "strength": 0.6},
      )
    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.get_json(), expected)
    mock_gen.assert_called_once()

  def test_generate_cancels_real_subprocess_and_cleans_partial_output(self):
    real_popen = subprocess.Popen
    spawned_processes = []
    output_paths = []
    started = threading.Event()

    def launch_sleeping_python(args, **kwargs):
      output_path = Path(args[args.index("-o") + 1])
      output_paths.append(output_path)
      proc = real_popen(
        [
          sys.executable,
          "-c",
          "import pathlib, sys, time; pathlib.Path(sys.argv[1]).write_bytes(b'partial'); time.sleep(30)",
          str(output_path),
        ],
        **kwargs,
      )
      spawned_processes.append(proc)
      started.set()
      return proc

    def cancel_once_running():
      started.wait(timeout=5)
      deadline = time.monotonic() + 5
      while time.monotonic() < deadline and output_paths and not output_paths[0].exists():
        time.sleep(0.02)
      cancel_generation_request("req-real-cancel")

    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      canceller = threading.Thread(target=cancel_once_running, daemon=True)
      canceller.start()
      started_at = time.monotonic()
      with (
        patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
        patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model()),
        patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
        patch("backend.image_gen.generator.subprocess.Popen", side_effect=launch_sleeping_python),
      ):
        with self.assertRaises(GenerationCancelledError):
          generate_image({"prompt": "cancel me", "request_id": "req-real-cancel"})
      elapsed = time.monotonic() - started_at
      canceller.join(timeout=2)

      self.assertLess(elapsed, 5.0)
      self.assertEqual(len(spawned_processes), 1)
      self.assertIsNotNone(spawned_processes[0].poll())
      self.assertFalse(output_paths[0].exists())
      self.assertIsNone(storage.get_active_operation())

  def test_cancel_endpoint_cancels_active_and_pre_cancelled_requests(self):
    entered = threading.Event()
    result_holder = {}
    spawned = []

    def run_slow_generation():
      with tempfile.TemporaryDirectory() as tmp:
        out_dir = Path(tmp) / "generated_images"
        real_popen = subprocess.Popen

        def launch_sleeping_python(args, **kwargs):
          proc = real_popen([sys.executable, "-c", "import time; time.sleep(30)"], **kwargs)
          spawned.append(proc)
          entered.set()
          return proc

        with (
          patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
          patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model()),
          patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
          patch("backend.image_gen.generator.subprocess.Popen", side_effect=launch_sleeping_python),
        ):
          resp = self.client.post(
            "/api/image-gen/generate",
            json={"prompt": "a tree", "request_id": "req-endpoint-1"},
          )
          result_holder["status"] = resp.status_code
          result_holder["json"] = resp.get_json()

    worker = threading.Thread(target=run_slow_generation, daemon=True)
    worker.start()
    self.assertTrue(entered.wait(timeout=5))

    cancel_resp = self.client.post("/api/image-gen/generate/cancel", json={"request_id": "req-endpoint-1"})
    self.assertEqual(cancel_resp.status_code, 200)
    self.assertEqual(cancel_resp.get_json(), {"cancelled": True, "request_id": "req-endpoint-1"})

    worker.join(timeout=5)
    self.assertFalse(worker.is_alive())
    self.assertEqual(result_holder.get("status"), 499)
    self.assertTrue(result_holder.get("json", {}).get("cancelled"))
    self.assertEqual(len(spawned), 1)
    self.assertIsNotNone(spawned[0].poll())

    # Pre-cancellation race: cancel arrives before /generate starts
    pre_cancel_resp = self.client.post("/api/image-gen/generate/cancel", json={"request_id": "req-pre-cancel"})
    self.assertEqual(pre_cancel_resp.status_code, 200)
    self.assertEqual(pre_cancel_resp.get_json(), {"cancelled": False, "request_id": "req-pre-cancel"})

    with (
      patch("backend.image_gen.generator._unload_ollama") as mock_unload,
      patch("backend.image_gen.generator.subprocess.Popen") as mock_popen,
    ):
      gen_resp = self.client.post(
        "/api/image-gen/generate",
        json={"prompt": "too late", "request_id": "req-pre-cancel", "unload_ollama": True},
      )
    self.assertEqual(gen_resp.status_code, 499)
    mock_unload.assert_not_called()
    mock_popen.assert_not_called()

  def test_download_model_endpoint_reports_http_404_with_filename(self):
    def fake_urlopen(req, headers=None, timeout=60):
      url = req.full_url if hasattr(req, "full_url") else str(req)
      err = urllib.error.HTTPError(url, 404, "Not Found", {}, io.BytesIO(b""))
      self.addCleanup(err.close)
      raise err

    with tempfile.TemporaryDirectory() as tmp:
      models_dir = Path(tmp) / "models"
      with (
        patch.object(catalog, "MODELS_DIR", models_dir),
        patch.object(model_manager, "open_safe_url", side_effect=fake_urlopen),
      ):
        resp = self.client.post("/api/image-gen/models/z-image-turbo/download")

      self.assertEqual(resp.status_code, 200)
      body = resp.get_data(as_text=True)
      self.assertIn('"stage": "error"', body)
      self.assertIn("z_image_turbo-Q4_K.gguf", body)
      self.assertIn("HTTP Error 404: Not Found", body)
      self.assertEqual(list(models_dir.rglob("*.part")), [])

  def test_client_socket_disconnect_cancels_generation(self):
    class FakeDisconnectedSocket:
      def fileno(self):
        return 42

      def recv(self, _size, _flags=0):
        return b""

    fake_sock = FakeDisconnectedSocket()
    real_popen = subprocess.Popen

    def launch_sleeping_python(args, **kwargs):
      return real_popen([sys.executable, "-c", "import time; time.sleep(30)"], **kwargs)

    with tempfile.TemporaryDirectory() as tmp:
      out_dir = Path(tmp) / "generated_images"
      with (
        patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
        patch("backend.image_gen.generator._installed_catalog_model", return_value=self._fake_model()),
        patch("backend.image_gen.generator._find_binary", return_value=Path(tmp) / "sd-cli.exe"),
        patch("backend.image_gen.generator.subprocess.Popen", side_effect=launch_sleeping_python),
        patch("backend.image_gen.generator.select.select", return_value=([fake_sock], [], [])),
      ):
        with generation_request_scope(client_socket=fake_sock):
          with self.assertRaises(GenerationCancelledError):
            generate_image({"prompt": "disconnect me"})


class ImageGenStorageTests(unittest.TestCase):
  def _build_storage_patch(self, tmp_path: Path):
    project_root = tmp_path / "app"
    project_root.mkdir(parents=True, exist_ok=True)
    drive_e_root = tmp_path / "drive_e"
    drive_e_root.mkdir(parents=True, exist_ok=True)

    default_install = project_root / "modules" / "image-gen" / "sdcpp"
    default_models = project_root / "models" / "image"
    default_generated = project_root / "data" / "generated_images"
    default_temp = project_root / "modules" / "image-gen" / "tmp"
    config_file = project_root / "data" / "image_gen_config.json"

    def fake_compute_paths(drive_id: str):
      if drive_id == "D:\\":
        return {
          "storageMode": "default",
          "storageRoot": project_root,
          "installDir": default_install,
          "modelsDir": default_models,
          "generatedImagesDir": default_generated,
          "tempDir": default_temp,
        }
      root = drive_e_root / "LocalMind" / "image-gen"
      return {
        "storageMode": "custom",
        "storageRoot": root,
        "installDir": root / "sdcpp",
        "modelsDir": root / "models",
        "generatedImagesDir": root / "generated_images",
        "tempDir": root / "tmp",
      }

    def fake_list_drives():
      return [
        {
          "id": "D:\\",
          "label": "D:\\ — App Folder (150 GB free)",
          "volumeName": "",
          "driveType": "fixed",
          "isAppDrive": True,
          "storageRoot": str(project_root),
          "freeBytes": 150 * 1024 ** 3,
          "totalBytes": 500 * 1024 ** 3,
        },
        {
          "id": "E:\\",
          "label": "E:\\ — Local Disk (850 GB free)",
          "volumeName": "",
          "driveType": "fixed",
          "isAppDrive": False,
          "storageRoot": str(drive_e_root / "LocalMind" / "image-gen"),
          "freeBytes": 850 * 1024 ** 3,
          "totalBytes": 1000 * 1024 ** 3,
        },
      ]

    return {
      "project_root": project_root,
      "drive_e_root": drive_e_root,
      "default_install": default_install,
      "default_models": default_models,
      "default_generated": default_generated,
      "default_temp": default_temp,
      "config_file": config_file,
      "fake_compute_paths": fake_compute_paths,
      "fake_list_drives": fake_list_drives,
    }

  def test_set_storage_drive_switches_when_empty_and_blocks_when_installed(self):
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(850 * 1024 ** 3, 1000 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
      ):
        updated = storage.set_storage_drive("E:\\")
        self.assertEqual(updated["selectedDrive"], "E:\\")
        self.assertEqual(updated["storageMode"], "custom")
        self.assertEqual(Path(updated["installDir"]), env["drive_e_root"] / "LocalMind" / "image-gen" / "sdcpp")

        # Simulate an installed model file on E:\ -> switching back to D:\ must fail
        model_file = Path(updated["modelsDir"]) / "checkpoints" / "sd_turbo.safetensors"
        model_file.parent.mkdir(parents=True, exist_ok=True)
        model_file.write_bytes(b"weights")

        with self.assertRaises(RuntimeError):
          storage.set_storage_drive("D:\\")

  def test_move_storage_migrates_files_updates_meta_and_rolls_back_on_error(self):
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(850 * 1024 ** 3, 1000 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
        patch.object(installer, "PROJECT_ROOT", env["project_root"]),
      ):
        env["default_install"].mkdir(parents=True, exist_ok=True)
        binary_path = env["default_install"] / "sd-server.exe"
        binary_path.write_bytes(b"sd-server")
        (env["default_install"] / "install_meta.json").write_text(
          json.dumps({"version": "v1", "backend": "cuda", "binaryPath": "modules/image-gen/sdcpp/sd-server.exe"}),
          encoding="utf-8",
        )

        model_path = env["default_models"] / "checkpoints" / "sd_turbo.safetensors"
        model_path.parent.mkdir(parents=True, exist_ok=True)
        model_path.write_bytes(b"model-bytes-12345")

        env["default_generated"].mkdir(parents=True, exist_ok=True)
        gen_img = env["default_generated"] / "pic.png"
        gen_img.write_bytes(make_png_bytes(512, 512))

        events = []
        moved_status = storage.move_storage("E:\\", events.append)
        self.assertEqual(moved_status["selectedDrive"], "E:\\")
        self.assertEqual(events[-1]["stage"], "completed")

        dst_root = env["drive_e_root"] / "LocalMind" / "image-gen"
        self.assertTrue((dst_root / "sdcpp" / "sd-server.exe").is_file())
        self.assertTrue((dst_root / "models" / "checkpoints" / "sd_turbo.safetensors").is_file())
        self.assertTrue((dst_root / "generated_images" / "pic.png").is_file())
        self.assertFalse(binary_path.exists())
        self.assertFalse(model_path.exists())
        self.assertFalse(gen_img.exists())

        moved_meta = json.loads((dst_root / "sdcpp" / "install_meta.json").read_text(encoding="utf-8"))
        self.assertNotIn("modules/image-gen/sdcpp/sd-server.exe", moved_meta["binaryPath"])
        self.assertTrue(moved_meta["binaryPath"].endswith("sdcpp/sd-server.exe"))

        # Check rollback when target drive has insufficient disk space
        with patch.object(storage, "get_drive_disk_usage", return_value=(100, 1000)):
          with self.assertRaises(ValueError):
            storage.move_storage("D:\\", lambda _: None)
        # Source files remain untouched on E:\
        self.assertTrue((dst_root / "sdcpp" / "sd-server.exe").is_file())
        self.assertTrue((dst_root / "models" / "checkpoints" / "sd_turbo.safetensors").is_file())

  def test_uninstall_with_and_without_models_preserves_generated_images(self):
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(150 * 1024 ** 3, 500 * 1024 ** 3)),
        patch.object(installer, "PROJECT_ROOT", env["project_root"]),
      ):
        env["default_install"].mkdir(parents=True, exist_ok=True)
        (env["default_install"] / "sd-server.exe").write_bytes(b"exe")
        model_file = env["default_models"] / "checkpoints" / "sd_turbo.safetensors"
        model_file.parent.mkdir(parents=True, exist_ok=True)
        model_file.write_bytes(b"model")
        env["default_generated"].mkdir(parents=True, exist_ok=True)
        gen_file = env["default_generated"] / "keep.png"
        gen_file.write_bytes(make_png_bytes(512, 512))

        status_engine_only = installer.uninstall(include_models=False)
        self.assertFalse(status_engine_only["installed"])
        self.assertTrue(model_file.is_file())
        self.assertTrue(gen_file.is_file())

        # Re-create engine and uninstall everything including models
        env["default_install"].mkdir(parents=True, exist_ok=True)
        (env["default_install"] / "sd-server.exe").write_bytes(b"exe")
        status_full = installer.uninstall(include_models=True)
        self.assertFalse(status_full["installed"])
        self.assertFalse(model_file.exists())
        self.assertEqual(status_full["storage"]["modelsSizeBytes"], 0)
        self.assertTrue(gen_file.is_file())

  def test_install_uses_target_drive_temp_dir_and_supports_custom_models_outside_project(self):
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      zip_buf = io.BytesIO()
      with zipfile.ZipFile(zip_buf, "w") as zf:
        zf.writestr("sd-server.exe", b"server-bin")
        zf.writestr("sd-cli.exe", b"cli-bin")
      zip_bytes = zip_buf.getvalue()

      release_json = {
        "tag_name": "master-test",
        "assets": [
          {
            "name": "sd-master-bin-win-cpu-x64.zip",
            "size": len(zip_bytes),
            "browser_download_url": "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-test/sd-cpu.zip",
          }
        ],
      }

      class FakeResp:
        def __init__(self, payload: bytes):
          self._bio = io.BytesIO(payload)
          self.headers = {"Content-Length": str(len(payload))}
        def read(self, n=-1):
          return self._bio.read(n)
        def __enter__(self):
          return self
        def __exit__(self, *args):
          return False

      import hashlib
      zip_sha256 = hashlib.sha256(zip_bytes).hexdigest()

      def fake_urlopen(req, headers=None, timeout=60):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        if "api.github.com" in url:
          return FakeResp(json.dumps(release_json).encode("utf-8"))
        return FakeResp(zip_bytes)

      import backend.core.archive_utils as archive_utils
      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(850 * 1024 ** 3, 1000 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
        patch.object(installer, "PROJECT_ROOT", env["project_root"]),
        patch.object(installer, "detect_hardware", return_value={"detectedBackend": "cpu", "availableBackends": ["auto", "cpu"], "platform": "windows"}),
        patch.object(installer, "get_expected_asset_sha256", return_value=zip_sha256),
        patch.object(installer, "open_safe_url", side_effect=fake_urlopen),
        patch.object(archive_utils, "open_safe_url", side_effect=fake_urlopen),
      ):
        events = []
        status = installer.install("cpu", events.append, target_drive="E:\\")
        self.assertTrue(status["installed"])
        self.assertEqual(status["storage"]["selectedDrive"], "E:\\")
        custom_root = env["drive_e_root"] / "LocalMind" / "image-gen"
        self.assertTrue((custom_root / "sdcpp" / "sd-server.exe").is_file())
        self.assertFalse((custom_root / "tmp").exists())

        # Custom weight outside PROJECT_ROOT should list cleanly without relative_to ValueError
        custom_weight = custom_root / "models" / "checkpoints" / "my-custom-klein.safetensors"
        custom_weight.parent.mkdir(parents=True, exist_ok=True)
        custom_weight.write_bytes(b"weights")
        entries = catalog_with_disk_status(create_dirs=False)
        custom_entry = next(item for item in entries if item["id"] == "custom:my-custom-klein.safetensors")
        self.assertTrue(custom_entry["installed"])
        self.assertTrue(custom_entry["supportsRefEdit"])

  def test_storage_and_image_fallback_endpoints(self):
    from backend.llm_api import app

    client = app.test_client()
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      env["default_generated"].mkdir(parents=True, exist_ok=True)
      legacy_png = make_png_bytes(512, 512)
      (env["default_generated"] / "legacy.png").write_bytes(legacy_png)

      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(850 * 1024 ** 3, 1000 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
        patch.object(installer, "PROJECT_ROOT", env["project_root"]),
      ):
        resp = client.post("/api/image-gen/storage", json={"drive": "E:\\"})
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.get_json()["storage"]["selectedDrive"], "E:\\")

        # Legacy generated image on D:\ should still be served after switching to E:\
        img_resp = client.get("/api/image-gen/images/legacy.png")
        self.assertEqual(img_resp.status_code, 200)
        self.assertEqual(img_resp.data, legacy_png)
        img_resp.close()

        # Switch back to D:\, create engine + model, move via SSE endpoint to E:\, then uninstall with models
        client.post("/api/image-gen/storage", json={"drive": "D:\\"})
        env["default_install"].mkdir(parents=True, exist_ok=True)
        (env["default_install"] / "sd-server.exe").write_bytes(b"exe")
        model_file = env["default_models"] / "checkpoints" / "sd_turbo.safetensors"
        model_file.parent.mkdir(parents=True, exist_ok=True)
        model_file.write_bytes(b"weights")

        move_resp = client.post("/api/image-gen/storage/move", json={"drive": "E:\\"})
        self.assertEqual(move_resp.status_code, 200)
        move_body = move_resp.get_data(as_text=True)
        self.assertIn('"stage": "completed"', move_body)

        del_resp = client.delete("/api/image-gen/install?includeModels=true")
        self.assertEqual(del_resp.status_code, 200)
        del_json = del_resp.get_json()
        self.assertTrue(del_json["success"])
        self.assertFalse(del_json["status"]["installed"])
        self.assertEqual(del_json["status"]["storage"]["modelsSizeBytes"], 0)

  def test_windows_system_drive_uses_local_appdata_and_checks_deepest_existing_ancestor(self):
    with tempfile.TemporaryDirectory() as tmp:
      fake_local_appdata = Path(tmp) / "Users" / "tester" / "AppData" / "Local"
      fake_local_appdata.mkdir(parents=True, exist_ok=True)
      fake_project = Path(tmp) / "Projects" / "LocalMind"
      fake_project.mkdir(parents=True, exist_ok=True)

      with (
        patch.object(storage, "_is_windows", return_value=True),
        patch.object(storage, "PROJECT_ROOT", fake_project),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_get_windows_system_drive_id", return_value="C:\\"),
        patch.dict(os.environ, {"LOCALAPPDATA": str(fake_local_appdata)}, clear=False),
        patch.object(storage, "_normalize_drive_id", side_effect=lambda value: "C:\\" if str(value).upper().startswith("C") else f"{str(value)[0].upper()}:\\"),
      ):
        # Force base_dir.drive to look like C: by mocking Path.drive via a custom object or testing the path when LOCALAPPDATA starts with C:
        with patch.object(storage.Path, "drive", new="C:", create=True):
          paths = storage._compute_drive_paths("C:\\")
          self.assertEqual(paths["storageRoot"], fake_local_appdata / "LocalMind" / "image-gen")

      # _check_drive_writable must probe deepest existing ancestor (fake_local_appdata), not drive root
      target = fake_local_appdata / "LocalMind" / "image-gen"
      self.assertFalse(target.exists())
      self.assertTrue(storage.is_path_writable(target))
      storage._check_drive_writable(target)
      self.assertFalse(target.exists())

  def test_delete_single_and_batch_generated_images_and_enforce_security(self):
    from backend.llm_api import app

    client = app.test_client()
    with tempfile.TemporaryDirectory() as tmp:
      root = Path(tmp)
      out_dir = root / "data" / "generated_images"
      out_dir.mkdir(parents=True, exist_ok=True)
      img1 = out_dir / "chat-img-1.png"
      img2 = out_dir / "chat-img-2.png"
      img3 = out_dir / "chat-img-3.png"
      img1.write_bytes(make_png_bytes(64, 64))
      img2.write_bytes(make_png_bytes(64, 64))
      img3.write_bytes(make_png_bytes(64, 64))

      with (
        patch.object(storage, "PROJECT_ROOT", root),
        patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
      ):
        # Reject non-local Origin
        forbidden = client.delete("/api/image-gen/images/chat-img-1.png", headers={"Origin": "https://evil.example"})
        self.assertEqual(forbidden.status_code, 403)
        self.assertTrue(img1.is_file())

        # Reject path traversal
        traversal = client.post("/api/image-gen/images/delete", json={"images": ["../secret.png"]})
        self.assertEqual(traversal.status_code, 400)

        # Delete single image
        del_single = client.delete("/api/image-gen/images/chat-img-1.png", headers={"Origin": "http://localhost:3333"})
        self.assertEqual(del_single.status_code, 200)
        self.assertFalse(img1.exists())

        # Deleting missing returns 404
        del_missing = client.delete("/api/image-gen/images/chat-img-1.png")
        self.assertEqual(del_missing.status_code, 404)

        # Batch delete accepts URLs, paths, and bare filenames
        batch = client.post(
          "/api/image-gen/images/delete",
          json={
            "images": [
              "http://localhost:5000/api/image-gen/images/chat-img-2.png",
              "/api/image-gen/images/chat-img-3.png",
              "already-gone.png",
            ],
          },
          headers={"Origin": "http://localhost:3333"},
        )
        self.assertEqual(batch.status_code, 200)
        payload = batch.get_json()
        self.assertEqual(payload["deletedCount"], 2)
        self.assertEqual(set(payload["deleted"]), {"chat-img-2.png", "chat-img-3.png"})
        self.assertEqual(payload["notFound"], ["already-gone.png"])
        self.assertFalse(img2.exists())
        self.assertFalse(img3.exists())

        # ensure_data_gitignore writes data/.gitignore when targeting PROJECT_ROOT/data
        storage.ensure_data_gitignore(out_dir)
        gitignore_file = root / "data" / ".gitignore"
        self.assertTrue(gitignore_file.is_file())
        self.assertIn("*", gitignore_file.read_text(encoding="utf-8"))

  def test_move_storage_post_commit_cleanup_error_preserves_destination_files(self):
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      env["default_install"].mkdir(parents=True, exist_ok=True)
      (env["default_install"] / "sd-cli.exe").write_bytes(b"cli-binary")
      model_file = env["default_models"] / "checkpoints" / "model.safetensors"
      model_file.parent.mkdir(parents=True, exist_ok=True)
      model_file.write_bytes(b"model-weights")

      write_calls = {"count": 0}
      real_write_config = storage._write_config

      def failing_second_write(cfg):
        write_calls["count"] += 1
        if write_calls["count"] >= 2:
          raise OSError("Simulated config write failure during post-commit cleanup")
        return real_write_config(cfg)

      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(850 * 1024 ** 3, 1000 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
        patch.object(storage, "_remove_empty_dirs", side_effect=OSError("Simulated cleanup failure")),
        patch.object(storage, "_write_config", side_effect=failing_second_write),
      ):
        events = []
        status = storage.move_storage("E:\\", events.append)
        self.assertEqual(status["selectedDrive"], "E:\\")
        custom_root = env["drive_e_root"] / "LocalMind" / "image-gen"
        self.assertTrue((custom_root / "sdcpp" / "sd-cli.exe").is_file())
        self.assertEqual((custom_root / "models" / "checkpoints" / "model.safetensors").read_bytes(), b"model-weights")

  def test_find_binary_does_not_fallback_to_sd_server(self):
    from backend.image_gen import generator

    with tempfile.TemporaryDirectory() as tmp:
      install_dir = Path(tmp) / "sdcpp"
      install_dir.mkdir(parents=True, exist_ok=True)
      (install_dir / "sd-server").write_bytes(b"server")
      (install_dir / "sd-server.exe").write_bytes(b"server-exe")

      with patch.object(generator, "INSTALL_DIR", install_dir):
        self.assertIsNone(generator._find_binary())

        cli_path = install_dir / "sd-cli"
        cli_path.write_bytes(b"cli")
        self.assertEqual(generator._find_binary(), cli_path)

  def test_move_storage_preserves_file_mode_bits(self):
    with tempfile.TemporaryDirectory() as tmp:
      env = self._build_storage_patch(Path(tmp))
      env["default_install"].mkdir(parents=True, exist_ok=True)
      src_bin = env["default_install"] / "sd-cli"
      src_bin.write_bytes(b"cli-binary")

      copymode_calls = []
      real_copymode = storage.shutil.copymode

      def tracking_copymode(src, dst):
        copymode_calls.append((Path(src), Path(dst)))
        return real_copymode(src, dst)

      with (
        patch.object(storage, "PROJECT_ROOT", env["project_root"]),
        patch.object(storage, "CONFIG_FILE", env["config_file"]),
        patch.object(storage, "DEFAULT_INSTALL_DIR", env["default_install"]),
        patch.object(storage, "DEFAULT_MODELS_DIR", env["default_models"]),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", env["default_generated"]),
        patch.object(storage, "DEFAULT_TEMP_DIR", env["default_temp"]),
        patch.object(storage, "_get_app_drive_id", return_value="D:\\"),
        patch.object(storage, "_compute_drive_paths", side_effect=env["fake_compute_paths"]),
        patch.object(storage, "list_drives", side_effect=env["fake_list_drives"]),
        patch.object(storage, "get_drive_disk_usage", return_value=(850 * 1024 ** 3, 1000 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
        patch.object(storage.shutil, "copymode", side_effect=tracking_copymode),
      ):
        storage.move_storage("E:\\", lambda _event: None)
        self.assertTrue(any(src.name == "sd-cli" for src, _ in copymode_calls))

  def test_delete_custom_model_rejects_glob_injection_and_non_model_files(self):
    from backend.llm_api import app

    client = app.test_client()
    with tempfile.TemporaryDirectory() as tmp:
      models_dir = Path(tmp) / "models"
      (models_dir / "checkpoints").mkdir(parents=True, exist_ok=True)
      legit = models_dir / "checkpoints" / "my_custom.safetensors"
      other = models_dir / "checkpoints" / "catalog_model.gguf"
      notes = models_dir / "notes.txt"
      legit.write_bytes(b"weights1")
      other.write_bytes(b"weights2")
      notes.write_text("keep me", encoding="utf-8")

      with patch.object(catalog, "MODELS_DIR", models_dir):
        for bad_id in [
          "custom:*",
          "custom:*.safetensors",
          "custom:?.gguf",
          "custom:[a-z]*.safetensors",
          "custom:notes.txt",
          "custom:../escape.safetensors",
        ]:
          with self.subTest(bad_id=bad_id):
            with self.assertRaises(ValueError):
              model_manager.delete_model(bad_id)
            resp = client.delete(f"/api/image-gen/models/{bad_id}")
            self.assertIn(resp.status_code, (400, 404))

        self.assertTrue(legit.is_file())
        self.assertTrue(other.is_file())
        self.assertTrue(notes.is_file())

        # Exact legitimate custom model name succeeds without touching other files
        self.assertTrue(model_manager.delete_model("custom:my_custom.safetensors"))
        self.assertFalse(legit.exists())
        self.assertTrue(other.is_file())
        self.assertTrue(notes.is_file())

  def test_non_windows_storage_restricts_drive_selection_to_discovered_mounts(self):
    with tempfile.TemporaryDirectory() as tmp:
      root = Path(tmp)
      project_root = root / "app"
      allowed_mount = root / "mnt" / "data_vol"
      project_root.mkdir(parents=True, exist_ok=True)
      allowed_mount.mkdir(parents=True, exist_ok=True)

      fake_drives = [
        {"id": str(project_root.resolve()), "isAppDrive": True},
        {"id": str(allowed_mount.resolve()), "isAppDrive": False},
      ]

      with (
        patch.object(storage, "_is_windows", return_value=False),
        patch.object(storage, "PROJECT_ROOT", project_root),
        patch.object(storage, "CONFIG_FILE", project_root / "data" / "image_gen_config.json"),
        patch.object(storage, "DEFAULT_INSTALL_DIR", project_root / "modules" / "image-gen" / "sdcpp"),
        patch.object(storage, "DEFAULT_MODELS_DIR", project_root / "models" / "image"),
        patch.object(storage, "DEFAULT_GENERATED_IMAGES_DIR", project_root / "data" / "generated_images"),
        patch.object(storage, "DEFAULT_TEMP_DIR", project_root / "modules" / "image-gen" / "tmp"),
        patch.object(storage, "list_drives", return_value=fake_drives),
        patch.object(storage, "get_drive_disk_usage", return_value=(100 * 1024 ** 3, 200 * 1024 ** 3)),
        patch.object(storage, "_check_drive_writable", return_value=None),
      ):
        for bad_path in ["/tmp", "/var/tmp", "/etc", "/home/user/.ssh", "~/Desktop", str(root / "arbitrary")]:
          with self.subTest(bad_path=bad_path):
            with self.assertRaises(ValueError):
              storage.set_storage_drive(bad_path)
            with self.assertRaises(ValueError):
              storage.move_storage(bad_path, lambda _: None)

        # Allowed discovered mount succeeds
        status = storage.set_storage_drive(str(allowed_mount))
        self.assertEqual(status["selectedDrive"], str(allowed_mount.resolve()))


if __name__ == "__main__":
  unittest.main()
