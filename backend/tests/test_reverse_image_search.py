import base64
import io
import os
import unittest
from unittest.mock import MagicMock, patch

import httpx
from PIL import Image

from backend import llm_api
from backend.tools import reverse_image_search, routes as tools_routes


def _make_png_data_uri(width=240, height=160, mode="RGB", color=(120, 180, 240)) -> str:
    img = Image.new(mode, (width, height), color)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def _make_large_png_bytes(width=900, height=900) -> bytes:
    raw = os.urandom(width * height * 3)
    img = Image.frombytes("RGB", (width, height), raw)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def _response(payload=None, status_code=200):
    request = httpx.Request("GET", "https://serpapi.com/test")
    return httpx.Response(status_code, json=payload, request=request)


class ReverseImageSearchTests(unittest.TestCase):
    def test_prepare_image_passes_through_small_png_and_compresses_oversized_image(self):
        small_uri = _make_png_data_uri()
        small_bytes = reverse_image_search.upscaler_runner.decode_base64_image(small_uri)
        out_bytes, filename, mime, width, height, reencoded = reverse_image_search._prepare_image_for_serpapi(small_bytes)
        self.assertEqual(out_bytes, small_bytes)
        self.assertEqual(filename, "image.png")
        self.assertEqual(mime, "image/png")
        self.assertEqual((width, height), (240, 160))
        self.assertFalse(reencoded)

        large_bytes = _make_large_png_bytes()
        self.assertGreater(len(large_bytes), reverse_image_search.SERPAPI_MAX_UPLOAD_BYTES)
        comp_bytes, comp_name, comp_mime, _cw, _ch, comp_reencoded = reverse_image_search._prepare_image_for_serpapi(
            large_bytes
        )
        self.assertLessEqual(len(comp_bytes), reverse_image_search.SERPAPI_MAX_UPLOAD_BYTES)
        self.assertTrue(comp_reencoded)
        self.assertIn(comp_mime, {"image/jpeg", "image/webp"})
        self.assertTrue(comp_name.endswith((".jpg", ".webp")))

    def test_prepare_image_flattens_rgba_when_reencoding(self):
        img = Image.new("RGBA", (300, 300), (10, 20, 30, 128))
        buf = io.BytesIO()
        img.save(buf, format="GIF")
        out_bytes, _name, mime, width, height, reencoded = reverse_image_search._prepare_image_for_serpapi(
            buf.getvalue()
        )
        self.assertTrue(reencoded)
        self.assertEqual(mime, "image/jpeg")
        self.assertEqual((width, height), (300, 300))
        self.assertLessEqual(len(out_bytes), reverse_image_search.SERPAPI_MAX_UPLOAD_BYTES)

    def test_validation_rejects_missing_key_and_bad_options(self):
        small_uri = _make_png_data_uri()
        with self.assertRaisesRegex(ValueError, "API key is required"):
            reverse_image_search.search_image_with_serpapi({"image_base64": small_uri})
        with self.assertRaisesRegex(ValueError, "search_type"):
            reverse_image_search.search_image_with_serpapi(
                {"api_key": "k", "image_base64": small_uri, "search_type": "invalid"}
            )
        with self.assertRaisesRegex(ValueError, "language"):
            reverse_image_search.search_image_with_serpapi(
                {"api_key": "k", "image_base64": small_uri, "language": "english;drop"}
            )
        with self.assertRaisesRegex(ValueError, "country"):
            reverse_image_search.search_image_with_serpapi(
                {"api_key": "k", "image_base64": small_uri, "country": "usa"}
            )
        with self.assertRaisesRegex(ValueError, "max_results"):
            reverse_image_search.search_image_with_serpapi(
                {"api_key": "k", "image_base64": small_uri, "max_results": 99}
            )
        with self.assertRaisesRegex(ValueError, "source_image_id or image_base64"):
            reverse_image_search.search_image_with_serpapi({"api_key": "k"})

    def test_two_step_serpapi_lens_flow_normalizes_results(self):
        upload_resp = _response({"image_id": "temp-img-123"})
        search_resp = _response(
            {
                "search_metadata": {"google_lens_url": "https://lens.google.com/search?p=abc"},
                "knowledge_graph": [
                    {
                        "title": "Sample Character",
                        "subtitle": "Fictional character",
                        "type": "Character",
                        "description": "Appears in Example Series.",
                        "link": "https://example.com/character",
                        "source": {"name": "Wiki", "link": "https://en.wikipedia.org/wiki/Sample"},
                    }
                ],
                "exact_matches": [
                    {
                        "position": 1,
                        "title": "Official Poster",
                        "link": "https://example.org/poster",
                        "source": "Example Org",
                        "thumbnail": "https://example.org/thumb.jpg",
                    }
                ],
                "visual_matches": [
                    {
                        "position": 1,
                        "title": "Matching Figure",
                        "link": "https://shop.example.com/figure",
                        "source": "Shop",
                        "domain": "shop.example.com",
                        "price": {"value": "$49.99"},
                    },
                    {
                        "position": 2,
                        "title": "Unsafe Link",
                        "link": "javascript:alert(1)",
                    },
                ],
                "related_content": [{"text": "Example Series characters"}],
                "related_searches": [{"query": "Example Series cast", "link": "https://google.com/search?q=cast"}],
            }
        )

        mock_client = MagicMock()
        mock_client.__enter__ = MagicMock(return_value=mock_client)
        mock_client.__exit__ = MagicMock(return_value=False)
        mock_client.post.return_value = upload_resp
        mock_client.get.return_value = search_resp

        with patch("backend.tools.reverse_image_search.httpx.Client", return_value=mock_client) as client_cls:
            result = reverse_image_search.search_image_with_serpapi(
                {
                    "api_key": "secret-serpapi-key",
                    "image_base64": _make_png_data_uri(),
                    "search_type": "all",
                    "language": "en",
                    "country": "us",
                    "safe": "active",
                    "max_results": 5,
                    "no_cache": True,
                }
            )

        self.assertFalse(client_cls.call_args.kwargs["trust_env"])
        self.assertFalse(client_cls.call_args.kwargs["follow_redirects"])
        self.assertEqual(mock_client.post.call_args.args[0], "https://serpapi.com/image")
        self.assertEqual(mock_client.post.call_args.kwargs["data"], {"api_key": "secret-serpapi-key"})
        self.assertIn("image", mock_client.post.call_args.kwargs["files"])

        self.assertEqual(mock_client.get.call_args.args[0], "https://serpapi.com/search.json")
        self.assertEqual(
            mock_client.get.call_args.kwargs["params"],
            {
                "engine": "google_lens",
                "image_id": "temp-img-123",
                "api_key": "secret-serpapi-key",
                "type": "all",
                "safe": "active",
                "hl": "en",
                "country": "us",
                "no_cache": "true",
            },
        )

        self.assertEqual(result["status"], "success")
        self.assertEqual(result["provider"], "serpapi")
        self.assertEqual(result["engine"], "google_lens")
        self.assertEqual(result["knowledgeGraph"][0]["title"], "Sample Character")
        self.assertEqual(result["knowledgeGraph"][0]["sourceName"], "Wiki")
        self.assertEqual(len(result["exactMatches"]), 1)
        self.assertEqual(len(result["visualMatches"]), 1)
        self.assertEqual(result["visualMatches"][0]["price"], "$49.99")
        self.assertEqual(result["relatedContent"], ["Example Series characters"])
        self.assertEqual(result["relatedSearches"][0]["query"], "Example Series cast")
        self.assertEqual(result["googleLensUrl"], "https://lens.google.com/search?p=abc")
        self.assertEqual(result["totalMatches"], 2)
        self.assertIn("untrusted", result["note"].lower())
        self.assertNotIn("secret-serpapi-key", str(result))

    def test_error_messages_redact_api_key(self):
        err_resp = _response({"error": "Invalid key secret-123 in https://serpapi.com/search.json?api_key=other-secret&q=1"}, status_code=400)
        mock_client = MagicMock()
        mock_client.__enter__ = MagicMock(return_value=mock_client)
        mock_client.__exit__ = MagicMock(return_value=False)
        mock_client.post.return_value = err_resp
        with patch("backend.tools.reverse_image_search.httpx.Client", return_value=mock_client):
            with self.assertRaises(reverse_image_search.SerpApiError) as ctx:
                reverse_image_search.search_image_with_serpapi(
                    {"api_key": "secret-123", "image_base64": _make_png_data_uri()}
                )
        self.assertNotIn("secret-123", str(ctx.exception))
        self.assertNotIn("other-secret", str(ctx.exception))
        self.assertIn("[REDACTED]", str(ctx.exception))

    def test_get_serpapi_account_maps_quota_fields(self):
        acct_resp = _response(
            {
                "account_status": "Active",
                "plan_name": "Free Plan",
                "searches_per_month": 250,
                "this_month_usage": 12,
                "plan_searches_left": 238,
                "extra_credits": 0,
                "total_searches_left": 238,
                "account_rate_limit_per_hour": 50,
                "plan_renewal_date": "2027-01-25",
            }
        )
        mock_client = MagicMock()
        mock_client.__enter__ = MagicMock(return_value=mock_client)
        mock_client.__exit__ = MagicMock(return_value=False)
        mock_client.get.return_value = acct_resp
        with patch("backend.tools.reverse_image_search.httpx.Client", return_value=mock_client):
            info = reverse_image_search.get_serpapi_account("acct-key")

        self.assertEqual(mock_client.get.call_args.args[0], "https://serpapi.com/account.json")
        self.assertEqual(info["planName"], "Free Plan")
        self.assertEqual(info["totalSearchesLeft"], 238)
        self.assertEqual(info["hourlyRateLimit"], 50)
        self.assertNotIn("acct-key", str(info))


class ReverseImageSearchRouteTests(unittest.TestCase):
    def setUp(self):
        self.client = llm_api.app.test_client()

    def test_reverse_image_search_route_checks_origin_and_errors(self):
        forbidden = self.client.post(
            "/api/tools/reverse_image_search",
            json={"api_key": "k", "image_base64": _make_png_data_uri()},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(forbidden.status_code, 403)

        bad_body = self.client.post("/api/tools/reverse_image_search", data="nope", content_type="text/plain")
        self.assertEqual(bad_body.status_code, 400)

        with patch.object(
            tools_routes,
            "search_image_with_serpapi",
            side_effect=reverse_image_search.SerpApiError("Quota exceeded"),
        ):
            upstream = self.client.post(
                "/api/tools/reverse_image_search",
                json={"api_key": "k", "image_base64": _make_png_data_uri()},
                headers={"Origin": "http://localhost:3333"},
            )
        self.assertEqual(upstream.status_code, 502)

        with patch.object(
            tools_routes,
            "search_image_with_serpapi",
            return_value={"status": "success", "totalMatches": 1},
        ):
            ok = self.client.post(
                "/api/tools/reverse_image_search",
                json={"api_key": "k", "image_base64": _make_png_data_uri()},
                headers={"Origin": "http://localhost:3333"},
            )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.get_json(), {"status": "success", "totalMatches": 1})

    def test_serpapi_account_route_checks_origin_and_returns_info(self):
        forbidden = self.client.post(
            "/api/tools/serpapi/account",
            json={"api_key": "k"},
            headers={"Origin": "https://evil.example"},
        )
        self.assertEqual(forbidden.status_code, 403)

        with patch.object(
            tools_routes,
            "get_serpapi_account",
            return_value={"status": "success", "planName": "Free Plan", "totalSearchesLeft": 250},
        ):
            ok = self.client.post(
                "/api/tools/serpapi/account",
                json={"api_key": "k"},
                headers={"Origin": "http://localhost:3333"},
            )
        self.assertEqual(ok.status_code, 200)
        self.assertEqual(ok.get_json()["planName"], "Free Plan")


if __name__ == "__main__":
    unittest.main()
