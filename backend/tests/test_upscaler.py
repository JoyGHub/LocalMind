import base64
import io
import json
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

from PIL import Image

from backend.upscaler import catalog, installer, runner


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


def _make_png_bytes(width: int, height: int, color=(120, 60, 200)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (width, height), color).save(buf, format="PNG")
    return buf.getvalue()


def _make_rgba_png_bytes(width: int, height: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGBA", (width, height), (120, 60, 200, 128)).save(buf, format="PNG")
    return buf.getvalue()


class UpscalerTests(unittest.TestCase):
    def setUp(self):
        from backend.llm_api import app

        self.client = app.test_client()

    def test_catalog_detects_bundled_downloadable_and_custom_models(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            install_dir = root / "modules" / "upscaler" / "upscayl-ncnn"
            bundled_dir = install_dir / "models"
            models_dir = root / "models" / "upscale"
            bundled_dir.mkdir(parents=True)
            models_dir.mkdir(parents=True)

            (bundled_dir / "realesrgan-x4plus.param").write_text("param", encoding="utf-8")
            (bundled_dir / "realesrgan-x4plus.bin").write_bytes(b"bin")
            (models_dir / "my-custom-x2.param").write_text("param", encoding="utf-8")
            (models_dir / "my-custom-x2.bin").write_bytes(b"bin")
            # Incomplete pair (missing .bin) should not be marked installed
            (models_dir / "4x-UltraSharp.param").write_text("param", encoding="utf-8")

            with (
                patch.object(catalog, "INSTALL_DIR", install_dir),
                patch.object(catalog, "BUNDLED_MODELS_DIR", bundled_dir),
                patch.object(catalog, "MODELS_DIR", models_dir),
            ):
                entries = catalog.catalog_with_disk_status()

            by_id = {entry["id"]: entry for entry in entries}
            self.assertTrue(by_id["realesrgan-x4plus"]["installed"])
            self.assertFalse(by_id["realesrgan-x4plus-anime"]["installed"])
            self.assertFalse(by_id["4x-UltraSharp"]["installed"])
            self.assertIn("my-custom-x2", by_id)
            self.assertTrue(by_id["my-custom-x2"]["isCustom"])
            self.assertEqual(by_id["my-custom-x2"]["scale"], 2)

    def test_installer_selects_os_asset_extracts_binary_and_uninstall_preserves_custom_models(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            install_dir = root / "modules" / "upscaler" / "upscayl-ncnn"
            bundled_dir = install_dir / "models"
            models_dir = root / "models" / "upscale"
            models_dir.mkdir(parents=True)
            (models_dir / "4x-UltraSharp.param").write_text("p", encoding="utf-8")
            (models_dir / "4x-UltraSharp.bin").write_bytes(b"b")

            zip_buf = io.BytesIO()
            with zipfile.ZipFile(zip_buf, "w") as zf:
                zf.writestr("upscayl-bin-20251207-windows/upscayl-bin.exe", b"exe")
                zf.writestr("upscayl-bin-20251207-windows/models/realesrgan-x4plus.param", b"p1")
                zf.writestr("upscayl-bin-20251207-windows/models/realesrgan-x4plus.bin", b"b1")
                zf.writestr("upscayl-bin-20251207-windows/models/realesrgan-x4plus-anime.param", b"p2")
                zf.writestr("upscayl-bin-20251207-windows/models/realesrgan-x4plus-anime.bin", b"b2")
            zip_bytes = zip_buf.getvalue()

            release_json = {
                "tag_name": "20251207-174704",
                "assets": [
                    {"name": "upscayl-bin-20251207-linux.zip", "size": 100, "browser_download_url": "https://github.com/upscayl/upscayl-ncnn/releases/download/20251207-174704/linux.zip"},
                    {"name": "upscayl-bin-20251207-macos.zip", "size": 100, "browser_download_url": "https://github.com/upscayl/upscayl-ncnn/releases/download/20251207-174704/macos.zip"},
                    {"name": "upscayl-bin-20251207-windows.zip", "size": len(zip_bytes), "browser_download_url": "https://github.com/upscayl/upscayl-ncnn/releases/download/20251207-174704/win.zip"},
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
            import backend.core.archive_utils as archive_utils
            zip_sha256 = hashlib.sha256(zip_bytes).hexdigest()

            def fake_urlopen(req, headers=None, timeout=60):
                url = req.full_url if hasattr(req, "full_url") else str(req)
                if "api.github.com" in url:
                    return FakeResp(json.dumps(release_json).encode("utf-8"))
                return FakeResp(zip_bytes)

            with (
                patch.object(catalog, "INSTALL_DIR", install_dir),
                patch.object(catalog, "BUNDLED_MODELS_DIR", bundled_dir),
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(installer, "detect_platform", return_value="windows"),
                patch.object(installer, "get_expected_asset_sha256", return_value=zip_sha256),
                patch.object(installer, "open_safe_url", side_effect=fake_urlopen),
                patch.object(archive_utils, "open_safe_url", side_effect=fake_urlopen),
            ):
                events = []
                status = installer.install(events.append)
                self.assertTrue(status["installed"])
                self.assertEqual(status["version"], "20251207-174704")
                self.assertTrue((install_dir / "install_meta.json").is_file())
                self.assertEqual(events[-1]["stage"], "completed")

                uninstalled = installer.uninstall()
                self.assertFalse(uninstalled["installed"])
                self.assertFalse(install_dir.exists())
                self.assertTrue((models_dir / "4x-UltraSharp.param").is_file())
                self.assertTrue((models_dir / "4x-UltraSharp.bin").is_file())

    def test_upload_and_upscale_runner_resizes_lanczos_and_supports_formats(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            install_dir = root / "modules" / "upscaler" / "upscayl-ncnn"
            bundled_dir = install_dir / "models"
            models_dir = root / "models" / "upscale"
            uploads_dir = root / "data" / "uploads"
            generated_dir = root / "data" / "generated_images"
            bundled_dir.mkdir(parents=True)
            models_dir.mkdir(parents=True)

            binary = install_dir / "upscayl-bin.exe"
            binary.write_bytes(b"exe")
            (bundled_dir / "realesrgan-x4plus.param").write_text("p", encoding="utf-8")
            (bundled_dir / "realesrgan-x4plus.bin").write_bytes(b"b")
            (bundled_dir / "realesrgan-x4plus-anime.param").write_text("p", encoding="utf-8")
            (bundled_dir / "realesrgan-x4plus-anime.bin").write_bytes(b"b")

            src_bytes = _make_rgba_png_bytes(100, 50)
            captured_cmds = []

            def fake_popen(args, **_kwargs):
                captured_cmds.append(list(args))
                out_path = Path(args[args.index("-o") + 1])
                # Emulate a 4x NCNN model output (400x200)
                out_path.write_bytes(_make_rgba_png_bytes(400, 200))
                return _FakePopenProcess(returncode=0)

            with (
                patch.object(catalog, "INSTALL_DIR", install_dir),
                patch.object(catalog, "BUNDLED_MODELS_DIR", bundled_dir),
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(catalog, "UPLOADS_DIR", uploads_dir),
                patch.object(catalog, "GENERATED_IMAGES_DIR", generated_dir),
                patch.object(installer, "detect_platform", return_value="windows"),
                patch.object(runner.subprocess, "Popen", side_effect=fake_popen),
            ):
                upload_resp = self.client.post(
                    "/api/upscale/upload",
                    data={"file": (io.BytesIO(src_bytes), "sprite.png")},
                    content_type="multipart/form-data",
                )
                self.assertEqual(upload_resp.status_code, 200)
                uploaded = upload_resp.get_json()
                self.assertEqual(uploaded["width"], 100)
                self.assertEqual(uploaded["height"], 50)

                # Request 2x anime upscale with GPU 0 and jpg output -> 400x200 resized to 200x100 RGB JPG
                run_resp = self.client.post(
                    "/api/upscale/run",
                    json={
                        "source_image_id": uploaded["imageId"],
                        "scale": 2,
                        "style": "anime",
                        "tile_size": 64,
                        "gpu_id": "0",
                        "output_format": "jpg",
                    },
                )
                self.assertEqual(run_resp.status_code, 200)
                result = run_resp.get_json()
                self.assertEqual(result["originalWidth"], 100)
                self.assertEqual(result["originalHeight"], 50)
                self.assertEqual(result["width"], 200)
                self.assertEqual(result["height"], 100)
                self.assertEqual(result["scale"], 2)
                self.assertEqual(result["modelName"], "realesrgan-x4plus-anime")
                self.assertTrue(result["fileName"].endswith(".jpg"))

                cmd = captured_cmds[0]
                self.assertIn("-g", cmd)
                self.assertEqual(cmd[cmd.index("-g") + 1], "0")
                self.assertEqual(cmd[cmd.index("-t") + 1], "64")
                self.assertEqual(cmd[cmd.index("-n") + 1], "realesrgan-x4plus-anime")

                saved_file = generated_dir / result["fileName"]
                self.assertTrue(saved_file.is_file())
                with Image.open(saved_file) as final_img:
                    self.assertEqual(final_img.size, (200, 100))

                # Serving endpoints
                served_up = self.client.get(uploaded["imageUrl"])
                self.assertEqual(served_up.status_code, 200)
                served_up.close()

                served_out = self.client.get(result["imageUrl"])
                self.assertEqual(served_out.status_code, 200)
                served_out.close()

    def test_auto_install_bootstrap_runs_when_binary_missing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            install_dir = root / "modules" / "upscaler" / "upscayl-ncnn"
            bundled_dir = install_dir / "models"
            models_dir = root / "models" / "upscale"
            uploads_dir = root / "data" / "uploads"
            generated_dir = root / "data" / "generated_images"

            def fake_ensure_installed():
                bundled_dir.mkdir(parents=True, exist_ok=True)
                (install_dir / "upscayl-bin.exe").write_bytes(b"exe")
                (bundled_dir / "realesrgan-x4plus.param").write_text("p", encoding="utf-8")
                (bundled_dir / "realesrgan-x4plus.bin").write_bytes(b"b")
                return installer.get_status()

            def fake_popen(args, **_kwargs):
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_bytes(_make_png_bytes(160, 160))
                return _FakePopenProcess(returncode=0)

            b64 = base64.b64encode(_make_png_bytes(40, 40)).decode("ascii")
            with (
                patch.object(catalog, "INSTALL_DIR", install_dir),
                patch.object(catalog, "BUNDLED_MODELS_DIR", bundled_dir),
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(catalog, "UPLOADS_DIR", uploads_dir),
                patch.object(catalog, "GENERATED_IMAGES_DIR", generated_dir),
                patch.object(installer, "detect_platform", return_value="windows"),
                patch.object(installer, "ensure_installed", side_effect=fake_ensure_installed) as mock_bootstrap,
                patch.object(runner.subprocess, "Popen", side_effect=fake_popen),
            ):
                result = runner.run_upscale({"image_base64": b64, "scale": 1.0, "auto_install": True})

            mock_bootstrap.assert_called_once()
            # scale 1.0 should clamp to minimum 1.5 -> 40 * 1.5 = 60
            self.assertEqual(result["scale"], 1.5)
            self.assertEqual(result["width"], 60)
            self.assertEqual(result["height"], 60)

    def test_download_and_delete_model_and_reject_path_traversal(self):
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

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            models_dir = root / "models" / "upscale"
            uploads_dir = root / "data" / "uploads"
            generated_dir = root / "data" / "generated_images"
            uploads_dir.mkdir(parents=True)
            generated_dir.mkdir(parents=True)

            with (
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(catalog, "UPLOADS_DIR", uploads_dir),
                patch.object(catalog, "GENERATED_IMAGES_DIR", generated_dir),
                patch.object(catalog, "open_safe_url", side_effect=lambda req, headers=None, timeout=60: FakeResp(b"model-data")),
            ):
                dl_resp = self.client.post("/api/upscale/models/4x-UltraSharp/download")
                self.assertEqual(dl_resp.status_code, 200)
                self.assertIn('"stage": "completed"', dl_resp.get_data(as_text=True))
                self.assertTrue((models_dir / "4x-UltraSharp.param").is_file())
                self.assertTrue((models_dir / "4x-UltraSharp.bin").is_file())

                del_resp = self.client.delete("/api/upscale/models/4x-UltraSharp")
                self.assertEqual(del_resp.status_code, 200)
                self.assertFalse((models_dir / "4x-UltraSharp.param").exists())
                self.assertFalse((models_dir / "4x-UltraSharp.bin").exists())

                for bad_path in ["/api/upscale/images/../secret.png", "/api/upscale/uploads/foo.exe"]:
                    resp = self.client.get(bad_path)
                    self.assertIn(resp.status_code, (400, 404))

                with self.assertRaises(ValueError):
                    runner._resolve_source_image_path("../../etc/passwd")

    def test_cancel_upscale_terminates_subprocess(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            install_dir = root / "modules" / "upscaler" / "upscayl-ncnn"
            bundled_dir = install_dir / "models"
            models_dir = root / "models" / "upscale"
            uploads_dir = root / "data" / "uploads"
            generated_dir = root / "data" / "generated_images"
            bundled_dir.mkdir(parents=True)
            models_dir.mkdir(parents=True)
            uploads_dir.mkdir(parents=True)

            (install_dir / "upscayl-bin.exe").write_bytes(b"exe")
            (bundled_dir / "realesrgan-x4plus.param").write_text("p", encoding="utf-8")
            (bundled_dir / "realesrgan-x4plus.bin").write_bytes(b"b")
            (uploads_dir / "test.png").write_bytes(_make_png_bytes(32, 32))

            entered = threading.Event()
            spawned = []
            real_popen = subprocess.Popen

            def launch_sleeper(args, **kwargs):
                proc = real_popen([sys.executable, "-c", "import time; time.sleep(30)"], **kwargs)
                spawned.append(proc)
                entered.set()
                return proc

            holder = {}

            def run_call():
                with (
                    patch.object(catalog, "INSTALL_DIR", install_dir),
                    patch.object(catalog, "BUNDLED_MODELS_DIR", bundled_dir),
                    patch.object(catalog, "MODELS_DIR", models_dir),
                    patch.object(catalog, "UPLOADS_DIR", uploads_dir),
                    patch.object(catalog, "GENERATED_IMAGES_DIR", generated_dir),
                    patch.object(installer, "detect_platform", return_value="windows"),
                    patch.object(runner.subprocess, "Popen", side_effect=launch_sleeper),
                ):
                    resp = self.client.post(
                        "/api/upscale/run",
                        json={"source_image_id": "test.png", "request_id": "upscale-cancel-1"},
                    )
                    holder["status"] = resp.status_code
                    holder["json"] = resp.get_json()

            worker = threading.Thread(target=run_call, daemon=True)
            worker.start()
            self.assertTrue(entered.wait(timeout=5))

            cancel_resp = self.client.post("/api/upscale/run/cancel", json={"request_id": "upscale-cancel-1"})
            self.assertEqual(cancel_resp.status_code, 200)
            self.assertTrue(cancel_resp.get_json()["cancelled"])

            worker.join(timeout=5)
            self.assertEqual(holder.get("status"), 499)
            self.assertTrue(holder.get("json", {}).get("cancelled"))
            self.assertIsNotNone(spawned[0].poll())

    def test_base64_upscale_does_not_leak_uploads_and_delete_endpoints_clean_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            install_dir = root / "modules" / "upscaler" / "upscayl-ncnn"
            bundled_dir = install_dir / "models"
            models_dir = root / "models" / "upscale"
            uploads_dir = root / "data" / "uploads"
            generated_dir = root / "data" / "generated_images"
            bundled_dir.mkdir(parents=True)
            models_dir.mkdir(parents=True)

            (install_dir / "upscayl-bin.exe").write_bytes(b"exe")
            (bundled_dir / "realesrgan-x4plus.param").write_text("p", encoding="utf-8")
            (bundled_dir / "realesrgan-x4plus.bin").write_bytes(b"b")

            def fake_popen(args, **_kwargs):
                out_path = Path(args[args.index("-o") + 1])
                out_path.write_bytes(_make_png_bytes(128, 128))
                return _FakePopenProcess(returncode=0)

            b64 = base64.b64encode(_make_png_bytes(32, 32)).decode("ascii")
            with (
                patch.object(catalog, "PROJECT_ROOT", root),
                patch.object(catalog, "INSTALL_DIR", install_dir),
                patch.object(catalog, "BUNDLED_MODELS_DIR", bundled_dir),
                patch.object(catalog, "MODELS_DIR", models_dir),
                patch.object(catalog, "UPLOADS_DIR", uploads_dir),
                patch.object(catalog, "GENERATED_IMAGES_DIR", generated_dir),
                patch.object(installer, "detect_platform", return_value="windows"),
                patch.object(runner.subprocess, "Popen", side_effect=fake_popen),
            ):
                # Upscaling with image_base64 must not leave an unreferenced copy in data/uploads/
                result = runner.run_upscale({"image_base64": b64, "scale": 2})
                self.assertFalse(uploads_dir.exists())
                upscaled_file = generated_dir / result["fileName"]
                self.assertTrue(upscaled_file.is_file())
                self.assertTrue((root / "data" / ".gitignore").is_file())

                # Stage an explicit upload too
                uploaded = runner.save_uploaded_image_bytes(_make_png_bytes(40, 40))
                staged_file = uploads_dir / uploaded["fileName"]
                self.assertTrue(staged_file.is_file())

                # Reject non-local Origin and traversal
                forbidden = self.client.post(
                    "/api/upscale/files/delete",
                    json={"files": [result["imageUrl"]]},
                    headers={"Origin": "https://evil.example"},
                )
                self.assertEqual(forbidden.status_code, 403)
                self.assertTrue(upscaled_file.is_file())

                bad_ref = self.client.post(
                    "/api/upscale/files/delete",
                    json={"uploads": ["../../secret.png"]},
                )
                self.assertEqual(bad_ref.status_code, 400)

                # Batch delete removes both upscaled output and staged upload
                batch = self.client.post(
                    "/api/upscale/files/delete",
                    json={
                        "images": [f"http://localhost:5000{result['imageUrl']}"],
                        "uploads": [uploaded["imageId"]],
                    },
                    headers={"Origin": "http://localhost:3333"},
                )
                self.assertEqual(batch.status_code, 200)
                self.assertEqual(batch.get_json()["deletedCount"], 2)
                self.assertFalse(upscaled_file.exists())
                self.assertFalse(staged_file.exists())

    def test_parse_and_detect_vulkan_gpus(self):
        sample = """ERROR: [Loader Message] Code 0 : failed to open EOSOverlayVkLayer-Win64.json
==========
VULKANINFO
==========

Devices:
========
GPU0:
\tdeviceType         = PHYSICAL_DEVICE_TYPE_DISCRETE_GPU
\tdeviceName         = NVIDIA GeForce RTX 3060
GPU1:
\tdeviceType         = PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU
\tdeviceName         = AMD Radeon(TM) Graphics
"""
        self.assertEqual(
            installer.parse_vulkan_gpus(sample),
            [
                {"id": "0", "name": "NVIDIA GeForce RTX 3060", "type": "discrete"},
                {"id": "1", "name": "AMD Radeon(TM) Graphics", "type": "integrated"},
            ],
        )

        # Stops cleanly before any unexpected trailing section
        trailing = sample + "\nOtherSection:\n\tdeviceName = Ignored\n"
        self.assertEqual(len(installer.parse_vulkan_gpus(trailing)), 2)

        with patch.object(installer.shutil, "which", return_value=None):
            self.assertEqual(installer.detect_vulkan_gpus(), [])

        with (
            patch.object(installer.shutil, "which", return_value="vulkaninfo"),
            patch.object(
                installer.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(["vulkaninfo", "--summary"], 0, stdout=sample, stderr=""),
            ),
        ):
            gpus = installer.detect_vulkan_gpus()
            self.assertEqual(gpus[0]["name"], "NVIDIA GeForce RTX 3060")
            resp = self.client.get("/api/upscale/status")
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.get_json()["gpus"], gpus)


if __name__ == "__main__":
    unittest.main()
