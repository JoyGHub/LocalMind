import base64
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx

from backend.core import secrets_store
from backend.core.network_security import ResolvedTarget
from backend.image_gen import catalog, generator
from backend.image_gen.providers import get_provider
from backend.image_gen.providers.base import ImageGenInput, extract_http_error
from backend.image_gen.providers.gemini import GeminiImageProvider
from backend.image_gen.providers.openai_provider import OpenAIImageProvider
from backend.image_gen.providers.openrouter import OpenRouterImageProvider


def _make_png(width: int = 1024, height: int = 768) -> bytes:
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr + b"\x00\x00\x00\x00"


def _make_response(status_code: int, payload: dict) -> httpx.Response:
    return httpx.Response(
        status_code=status_code,
        headers={"content-type": "application/json"},
        content=json.dumps(payload).encode("utf-8"),
    )


class CloudImageGenProvidersTests(unittest.TestCase):
    def test_secrets_allowlist_includes_image_gen_provider_keys(self):
        for key in (
            "image_gen_openrouter_api_key",
            "image_gen_openai_api_key",
            "image_gen_gemini_api_key",
        ):
            self.assertIn(key, secrets_store.ALLOWED_SECRET_KEYS)

    def test_catalog_relabels_qwen_image_and_exposes_capabilities_and_local_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            models_dir = Path(tmp) / "models"
            ckpt = models_dir / "checkpoints" / "sd_turbo.safetensors"
            ckpt.parent.mkdir(parents=True, exist_ok=True)
            ckpt.write_bytes(b"weights")

            custom_file = models_dir / "checkpoints" / "my-custom-klein.safetensors"
            custom_file.write_bytes(b"custom")

            with patch.object(catalog, "MODELS_DIR", models_dir):
                entries = catalog.catalog_with_disk_status(create_dirs=False)

        by_id = {entry["id"]: entry for entry in entries}
        qwen = by_id["qwen-image-2.1"]
        self.assertEqual(qwen["name"], "Qwen-Image")
        self.assertNotIn("2.1", qwen["name"])
        self.assertIn("Qwen-Image 1.0", qwen["description"])
        self.assertTrue(qwen["supportsText2Img"])
        self.assertTrue(qwen["supportsImg2Img"])
        self.assertFalse(qwen["supportsRefEdit"])
        self.assertNotIn("localPath", qwen)

        sd_turbo = by_id["sd-turbo"]
        self.assertTrue(sd_turbo["installed"])
        self.assertEqual(Path(sd_turbo["localPath"]), ckpt.resolve())

        custom = by_id["custom:my-custom-klein.safetensors"]
        self.assertTrue(custom["supportsText2Img"])
        self.assertTrue(custom["supportsRefEdit"])
        self.assertEqual(Path(custom["localPath"]), custom_file.resolve())

    def test_openrouter_txt2img_and_ref_edit_payload_and_cost(self):
        provider = OpenRouterImageProvider()
        png_bytes = _make_png(1024, 1024)
        png_b64 = base64.b64encode(png_bytes).decode("ascii")
        captured = {}

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            def post(url, headers=None, json=None):
                captured["url"] = url
                captured["headers"] = headers
                captured["json"] = json
                return _make_response(200, {
                    "data": [{"b64_json": png_b64}],
                    "usage": {"cost": 0.042},
                })
            client.post.side_effect = post
            return fn(client)

        with (
            patch("backend.image_gen.providers.openrouter.get_secret", return_value="sk-or-test-key"),
            patch("backend.image_gen.providers.openrouter.run_cancellable_http", side_effect=fake_http),
        ):
            out = provider.generate(
                ImageGenInput(
                    prompt="make it sunset",
                    model_id="google/gemini-3.1-flash-image",
                    aspect_ratio="16:9",
                    input_images=[(png_bytes, "image/png", (1024, 1024))],
                )
            )

        self.assertEqual(captured["url"], "https://openrouter.ai/api/v1/images")
        self.assertEqual(captured["headers"]["Authorization"], "Bearer sk-or-test-key")
        self.assertEqual(captured["json"]["aspect_ratio"], "16:9")
        self.assertEqual(captured["json"]["input_references"], [
            {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{png_b64}"}}
        ])
        self.assertEqual(out.mode, "ref_edit")
        self.assertEqual(out.cost_usd, 0.042)
        self.assertEqual(out.image_bytes, png_bytes)

    def test_openrouter_url_fallback_validates_ssrf_and_downloads(self):
        provider = OpenRouterImageProvider()
        png_bytes = _make_png(512, 512)

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            client.post.return_value = _make_response(200, {
                "data": [{"url": "https://cdn.openrouter.ai/out.png"}],
                "usage": {"cost": 0.015},
            })
            return fn(client)

        with (
            patch("backend.image_gen.providers.openrouter.get_secret", return_value="sk-or-test"),
            patch("backend.image_gen.providers.openrouter.run_cancellable_http", side_effect=fake_http),
            patch(
                "backend.image_gen.providers.openrouter.download_safe_image_url",
                return_value=(png_bytes, "image/png"),
            ) as mock_dl,
        ):
            out = provider.generate(ImageGenInput(prompt="cat", model_id="black-forest-labs/flux.2-pro"))

        mock_dl.assert_called_once()
        self.assertEqual(out.cost_usd, 0.015)
        self.assertEqual(out.mode, "txt2img")

        # Real download_safe_image_url rejects private/loopback URLs
        from backend.image_gen.providers.base import download_safe_image_url
        with self.assertRaises(ValueError):
            download_safe_image_url("http://127.0.0.1:5000/secret.png")

    def test_openrouter_list_models_parses_modalities_and_tests_key_endpoint(self):
        provider = OpenRouterImageProvider()
        calls = []

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            def get(url, headers=None):
                calls.append((url, headers))
                if url.endswith("/images/models"):
                    return _make_response(200, {
                        "data": [
                            {
                                "id": "vendor/edit-model",
                                "name": "Edit Model",
                                "architecture": {"input_modalities": ["text", "image"]},
                            },
                            {
                                "id": "vendor/txt-model",
                                "name": "Text Only Model",
                                "architecture": {"input_modalities": ["text"]},
                            },
                        ]
                    })
                return _make_response(200, {"data": {"label": "LocalMind"}})
            client.get.side_effect = get
            return fn(client)

        with (
            patch("backend.image_gen.providers.openrouter.get_secret", return_value="sk-or-test"),
            patch("backend.image_gen.providers.openrouter.run_cancellable_http", side_effect=fake_http),
        ):
            models = provider.list_models(refresh=True)
            test_res = provider.test_connection()

        by_id = {m["id"]: m for m in models}
        self.assertTrue(by_id["vendor/edit-model"]["supportsRefEdit"])
        self.assertFalse(by_id["vendor/txt-model"]["supportsRefEdit"])
        self.assertTrue(test_res["ok"])
        self.assertIn("LocalMind", test_res["message"])
        self.assertTrue(any(url.endswith("/api/v1/key") for url, _ in calls))

    def test_openai_generations_and_single_vs_multi_edits_omit_response_format(self):
        provider = OpenAIImageProvider()
        png_bytes = _make_png(1024, 1024)
        png_b64 = base64.b64encode(png_bytes).decode("ascii")
        captured_calls = []

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            def post(url, headers=None, json=None, data=None, files=None):
                captured_calls.append({"url": url, "json": json, "data": data, "files": files})
                return _make_response(200, {"data": [{"b64_json": png_b64}]})
            client.post.side_effect = post
            return fn(client)

        with (
            patch("backend.image_gen.providers.openai_provider.get_secret", return_value="sk-openai-test"),
            patch("backend.image_gen.providers.openai_provider.run_cancellable_http", side_effect=fake_http),
        ):
            provider.generate(ImageGenInput(prompt="mountain", model_id="gpt-image-2.6-flare", aspect_ratio="16:9"))
            provider.generate(
                ImageGenInput(
                    prompt="edit one",
                    model_id="gpt-image-2.6-flare",
                    input_images=[(png_bytes, "image/png", (1024, 1024))],
                )
            )
            provider.generate(
                ImageGenInput(
                    prompt="combine two",
                    model_id="gpt-image-2.6-sunburst",
                    input_images=[
                        (png_bytes, "image/png", (1024, 1024)),
                        (png_bytes, "image/png", (1024, 1024)),
                    ],
                )
            )

        self.assertEqual(captured_calls[0]["url"], "https://api.openai.com/v1/images/generations")
        self.assertNotIn("response_format", captured_calls[0]["json"])
        self.assertEqual(captured_calls[0]["json"]["size"], "1536x1024")

        self.assertEqual(captured_calls[1]["url"], "https://api.openai.com/v1/images/edits")
        self.assertNotIn("response_format", captured_calls[1]["data"])
        self.assertEqual([item[0] for item in captured_calls[1]["files"]], ["image"])

        self.assertEqual(captured_calls[2]["url"], "https://api.openai.com/v1/images/edits")
        self.assertEqual([item[0] for item in captured_calls[2]["files"]], ["image[]", "image[]"])

    def test_openai_list_models_excludes_retired_models(self):
        provider = OpenAIImageProvider()

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            client.get.return_value = _make_response(200, {
                "data": [
                    {"id": "dall-e-3"},
                    {"id": "gpt-image-1"},
                    {"id": "gpt-image-1.5"},
                    {"id": "gpt-image-2.6-flare"},
                    {"id": "gpt-image-3-beta"},
                ]
            })
            return fn(client)

        with (
            patch("backend.image_gen.providers.openai_provider.get_secret", return_value="sk-openai-test"),
            patch("backend.image_gen.providers.openai_provider.run_cancellable_http", side_effect=fake_http),
        ):
            ids = [m["id"] for m in provider.list_models(refresh=True)]

        self.assertIn("gpt-image-2.6-flare", ids)
        self.assertIn("gpt-image-3-beta", ids)
        self.assertNotIn("dall-e-3", ids)
        self.assertNotIn("gpt-image-1", ids)
        self.assertNotIn("gpt-image-1.5", ids)

    def test_gemini_uses_header_auth_inline_data_and_validates_model_id(self):
        provider = GeminiImageProvider()
        png_bytes = _make_png(1024, 1024)
        png_b64 = base64.b64encode(png_bytes).decode("ascii")
        captured = {}

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            def post(url, headers=None, json=None):
                captured["url"] = url
                captured["headers"] = headers
                captured["json"] = json
                return _make_response(200, {
                    "candidates": [{
                        "content": {
                            "parts": [
                                {"text": "Done"},
                                {"inlineData": {"mimeType": "image/png", "data": png_b64}},
                            ]
                        }
                    }]
                })
            client.post.side_effect = post
            return fn(client)

        with (
            patch("backend.image_gen.providers.gemini.get_secret", return_value="gm-secret-xyz"),
            patch("backend.image_gen.providers.gemini.run_cancellable_http", side_effect=fake_http),
        ):
            out = provider.generate(
                ImageGenInput(
                    prompt="turn into oil painting",
                    model_id="gemini-3.1-flash-image",
                    aspect_ratio="4:3",
                    input_images=[(png_bytes, "image/png", (1024, 1024))],
                )
            )

        self.assertNotIn("key=", captured["url"])
        self.assertEqual(captured["headers"]["x-goog-api-key"], "gm-secret-xyz")
        self.assertEqual(captured["json"]["generationConfig"]["responseModalities"], ["TEXT", "IMAGE"])
        self.assertEqual(captured["json"]["generationConfig"]["imageConfig"]["aspectRatio"], "4:3")
        self.assertEqual(captured["json"]["contents"][0]["parts"][0]["inlineData"]["mimeType"], "image/png")
        self.assertEqual(out.mode, "ref_edit")

        with patch("backend.image_gen.providers.gemini.get_secret", return_value="gm-secret-xyz"):
            with self.assertRaises(ValueError):
                provider.generate(ImageGenInput(prompt="bad", model_id="../../etc/passwd"))

    def test_error_extraction_redacts_secret_keys(self):
        resp = _make_response(401, {"error": {"message": "Invalid key sk-super-secret-12345"}})
        message = extract_http_error(resp, "sk-super-secret-12345")
        self.assertNotIn("sk-super-secret-12345", message)
        self.assertIn("[REDACTED]", message)

    def test_cloud_generation_skips_ollama_unload_and_sdcpp_binary_and_saves_locally(self):
        png_bytes = _make_png(1024, 576)
        png_b64 = base64.b64encode(png_bytes).decode("ascii")

        def fake_http(fn, cancel_event=None, timeout=None):
            client = MagicMock()
            client.post.return_value = _make_response(200, {
                "data": [{"b64_json": png_b64}],
                "usage": {"cost": 0.031},
            })
            return fn(client)

        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "generated_images"
            with (
                patch("backend.image_gen.generator.GENERATED_IMAGES_DIR", out_dir),
                patch("backend.image_gen.generator._unload_ollama") as mock_unload,
                patch("backend.image_gen.generator._find_binary") as mock_find_bin,
                patch("backend.image_gen.providers.openrouter.get_secret", return_value="sk-or-test"),
                patch("backend.image_gen.providers.openrouter.run_cancellable_http", side_effect=fake_http),
            ):
                result = generator.generate_image({
                    "provider": "openrouter",
                    "model_id": "google/gemini-3.1-flash-image",
                    "prompt": "a quiet snowy cabin",
                    "unload_ollama": True,
                    "ollama_model": "gemma4",
                    "aspect_ratio": "16:9",
                })

            saved_path = out_dir / result["fileName"]
            self.assertTrue(saved_path.is_file())
            self.assertEqual(saved_path.read_bytes(), png_bytes)

        mock_unload.assert_not_called()
        mock_find_bin.assert_not_called()
        self.assertEqual(result["provider"], "openrouter")
        self.assertEqual(result["costUsd"], 0.031)
        self.assertEqual(result["width"], 1024)
        self.assertEqual(result["height"], 576)
        self.assertTrue(result["imageUrl"].startswith("/api/image-gen/images/"))

    def test_provider_endpoints(self):
        from backend.llm_api import app

        client = app.test_client()
        providers_resp = client.get("/api/image-gen/providers")
        self.assertEqual(providers_resp.status_code, 200)
        ids = [item["id"] for item in providers_resp.get_json()["providers"]]
        self.assertEqual(ids, ["local_sdcpp", "openrouter", "openai", "gemini"])

        unknown_models = client.get("/api/image-gen/providers/nonexistent/models")
        self.assertEqual(unknown_models.status_code, 404)

        with patch.object(get_provider("openai"), "test_connection", return_value={"ok": True, "message": "Connected to OpenAI."}) as mock_test:
            test_resp = client.post("/api/image-gen/providers/openai/test", json={"api_key": "sk-draft"})
        self.assertEqual(test_resp.status_code, 200)
        self.assertTrue(test_resp.get_json()["ok"])
        mock_test.assert_called_once_with(api_key_override="sk-draft")

        with patch.object(
            get_provider("gemini"),
            "list_models",
            return_value=[{"id": "gemini-3.1-flash-image", "name": "Gemini 3.1 Flash Image"}],
        ):
            models_resp = client.get("/api/image-gen/providers/gemini/models?refresh=true")
        self.assertEqual(models_resp.status_code, 200)
        self.assertEqual(models_resp.get_json()["provider"], "gemini")


if __name__ == "__main__":
    unittest.main()
