import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import backend.llm_api as llm_api
import backend.speech.stt.routes as stt_routes
import backend.tts_api as tts_api


class FlaskHttpSecurityTests(unittest.TestCase):
    def setUp(self):
        self.client = llm_api.app.test_client()

    def test_cross_origin_rejected_across_flask_routes_and_blueprints(self):
        cases = [
            ("POST", "/api/chat", {"model": "llama3", "messages": []}),
            ("GET", "/api/models", None),
            ("POST", "/api/models/pull", {"model": "llama3"}),
            ("DELETE", "/api/models", {"model": "llama3"}),
            ("POST", "/api/show", {"model": "llama3"}),
            ("POST", "/api/open-explorer", {"path": "C:\\Windows\\notepad.exe"}),
            ("POST", "/api/models/reveal", {"model": "llama3"}),
            ("POST", "/api/tools/execute_code", {"language": "python", "code": "print(1)"}),
            ("POST", "/api/tools/install_code_module", {"language": "python", "package": "pytest", "approved": True}),
            ("POST", "/api/tools/search_nearby_places", {"latitude": 0, "longitude": 0, "category": "cafe"}),
            ("POST", "/api/tools/search_place_by_query", {"query": "Paris"}),
            ("GET", "/api/image-gen/status", None),
            ("POST", "/api/image-gen/generate", {"prompt": "cat"}),
            ("DELETE", "/api/image-gen/models", None),
            ("GET", "/api/upscale/status", None),
            ("POST", "/api/upscale/install", None),
            ("POST", "/api/upscale/run", {}),
            ("POST", "/api/files/delete", {"files": []}),
            ("GET", "/api/searxng/status", None),
            ("POST", "/api/searxng/install", None),
            ("GET", "/api/cloud/balance", None),
        ]

        for method, path, payload in cases:
            with self.subTest(method=method, path=path):
                resp = self.client.open(
                    path,
                    method=method,
                    json=payload,
                    headers={"Origin": "https://evil.example"},
                )
                self.assertEqual(resp.status_code, 403)
                self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))

    def test_sec_fetch_site_cross_site_and_dns_rebinding_host_rejected(self):
        cross_site = self.client.get(
            "/api/models",
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(cross_site.status_code, 403)

        rebinding = self.client.get(
            "/api/models",
            headers={"Host": "attacker.example:5000"},
        )
        self.assertEqual(rebinding.status_code, 403)

        bad_referer = self.client.get(
            "/api/models",
            headers={"Referer": "https://evil.example/exploit.html"},
        )
        self.assertEqual(bad_referer.status_code, 403)

        null_origin = self.client.post(
            "/api/open-explorer",
            json={"path": "x"},
            headers={"Origin": "null"},
        )
        self.assertEqual(null_origin.status_code, 403)

    def test_valid_local_origin_gets_scoped_cors_without_credentials(self):
        resp = self.client.get(
            "/api/image-gen/status",
            headers={"Origin": "http://localhost:3333", "Host": "localhost:5000"},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "http://localhost:3333")
        self.assertNotEqual((resp.headers.get("Access-Control-Allow-Credentials") or "").lower(), "true")

    def test_session_token_enforced_when_configured(self):
        with patch.dict(os.environ, {"LOCALMIND_API_TOKEN": "test-secret-token-123"}):
            missing = self.client.get(
                "/api/image-gen/status",
                headers={"Origin": "http://localhost:3333", "Host": "localhost:5000"},
            )
            self.assertEqual(missing.status_code, 403)

            wrong = self.client.get(
                "/api/image-gen/status",
                headers={
                    "Origin": "http://localhost:3333",
                    "Host": "localhost:5000",
                    "X-LocalMind-Token": "wrong-token",
                },
            )
            self.assertEqual(wrong.status_code, 403)

            valid = self.client.get(
                "/api/image-gen/status",
                headers={
                    "Origin": "http://localhost:3333",
                    "Host": "localhost:5000",
                    "X-LocalMind-Token": "test-secret-token-123",
                },
            )
            self.assertEqual(valid.status_code, 200)

            preflight = self.client.options(
                "/api/image-gen/status",
                headers={
                    "Origin": "http://localhost:3333",
                    "Host": "localhost:5000",
                    "Access-Control-Request-Method": "GET",
                    "Access-Control-Request-Headers": "X-LocalMind-Token",
                },
            )
            self.assertIn(preflight.status_code, {200, 204})
            self.assertEqual(preflight.headers.get("Access-Control-Allow-Origin"), "http://localhost:3333")


class FastApiHttpSecurityTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(tts_api.app, base_url="http://localhost:8000")

    def test_cross_origin_and_rebinding_rejected_on_fastapi_routes(self):
        routes = [
            ("GET", "/health"),
            ("GET", "/tts?text=hello"),
            ("GET", "/api/tts/voices"),
            ("POST", "/api/tts/voices/unknown/download"),
            ("DELETE", "/api/tts/voices/unknown"),
            ("GET", "/api/transcribe/status"),
            ("GET", "/api/transcribe/models"),
            ("POST", "/api/transcribe/models/download"),
            ("DELETE", "/api/transcribe/models/small"),
            ("POST", "/api/transcribe/preload"),
            ("POST", "/api/transcribe/unload"),
        ]

        for method, path in routes:
            with self.subTest(method=method, path=path):
                resp = self.client.request(
                    method,
                    path,
                    headers={"Origin": "https://evil.example", "Host": "localhost:8000"},
                )
                self.assertEqual(resp.status_code, 403)
                self.assertIsNone(resp.headers.get("access-control-allow-origin"))

        rebinding = self.client.get("/health", headers={"Host": "attacker.example:8000"})
        self.assertEqual(rebinding.status_code, 403)

        cross_site = self.client.get(
            "/health",
            headers={"Host": "localhost:8000", "Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(cross_site.status_code, 403)

    def test_valid_local_origin_and_token_on_fastapi(self):
        resp = self.client.get(
            "/health",
            headers={"Origin": "http://localhost:3333", "Host": "localhost:8000"},
        )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get("access-control-allow-origin"), "http://localhost:3333")
        self.assertNotEqual((resp.headers.get("access-control-allow-credentials") or "").lower(), "true")

        with patch.dict(os.environ, {"LOCALMIND_API_TOKEN": "tts-secret-token"}):
            blocked = self.client.post(
                "/api/transcribe/unload",
                headers={"Origin": "http://localhost:3333", "Host": "localhost:8000"},
            )
            self.assertEqual(blocked.status_code, 403)

            with patch.object(stt_routes.whisper_manager, "unload", return_value={"unloaded": True}):
                ok = self.client.post(
                    "/api/transcribe/unload",
                    headers={
                        "Origin": "http://localhost:3333",
                        "Host": "localhost:8000",
                        "X-LocalMind-Token": "tts-secret-token",
                    },
                )
                self.assertEqual(ok.status_code, 200)


if __name__ == "__main__":
    unittest.main()
