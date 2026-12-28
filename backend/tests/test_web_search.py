import contextlib
import json
import socket
import unittest
from unittest.mock import MagicMock, patch

import httpx

from backend import llm_api
from backend.tools import web_search
from backend.core.network_security import PinnedIPTransport


def _stream_client(payload=None, text=None, status_code=200, headers=None, chunks=None):
  response = MagicMock(spec=httpx.Response)
  response.status_code = status_code
  response.is_redirect = status_code in {301, 302, 303, 307, 308}
  response.encoding = "utf-8"
  response.headers = httpx.Headers(headers or {})
  if status_code >= 400:
    req = httpx.Request("GET", "https://example.test")
    response.raise_for_status.side_effect = httpx.HTTPStatusError(
      f"HTTP {status_code}",
      request=req,
      response=httpx.Response(status_code, request=req),
    )
  else:
    response.raise_for_status.return_value = None

  if chunks is not None:
    body_chunks = chunks
  elif payload is not None:
    body_chunks = [json.dumps(payload).encode("utf-8")]
  else:
    body_chunks = [(text or "").encode("utf-8")]
  response.iter_bytes.return_value = iter(body_chunks)

  client = MagicMock()
  client.__enter__ = MagicMock(return_value=client)
  client.__exit__ = MagicMock(return_value=False)
  client.stream.return_value = contextlib.nullcontext(response)
  return client


class WebSearchProviderTests(unittest.TestCase):
  def test_tavily_uses_key_and_normalizes_results(self):
    mock_client = _stream_client({
      "answer": "A concise answer",
      "results": [{"title": "Docs", "url": "https://docs.example.com/page", "content": "Useful details", "score": 0.9}],
    })
    with patch("backend.tools.web_search.httpx.Client", return_value=mock_client) as client_cls:
      result = web_search.search_web({
        "provider": "tavily",
        "api_key": "test-key",
        "query": "local search",
        "include_domains": ["example.com"],
      })

    self.assertEqual(result["aiAnswer"], "A concise answer")
    self.assertEqual(result["results"][0]["snippet"], "Useful details")
    self.assertFalse(client_cls.call_args.kwargs["trust_env"])
    self.assertFalse(client_cls.call_args.kwargs["follow_redirects"])
    self.assertEqual(mock_client.stream.call_args.kwargs["json"]["api_key"], "test-key")
    self.assertEqual(mock_client.stream.call_args.kwargs["json"]["include_domains"], ["example.com"])

  def test_brave_maps_web_results_and_applies_filters(self):
    mock_client = _stream_client({
      "web": {"results": [
        {"title": "Included", "url": "https://news.example.com/a", "description": "First"},
        {"title": "Excluded", "url": "https://blocked.test/a", "description": "Second"},
      ]},
    })
    with patch("backend.tools.web_search.httpx.Client", return_value=mock_client):
      result = web_search.search_web({
        "provider": "brave",
        "api_key": "brave-key",
        "query": "news",
        "include_domains": ["example.com"],
        "time_range": "week",
      })

    self.assertEqual([item["title"] for item in result["results"]], ["Included"])
    self.assertEqual(mock_client.stream.call_args.kwargs["headers"]["X-Subscription-Token"], "brave-key")
    self.assertEqual(mock_client.stream.call_args.kwargs["params"]["freshness"], "pw")

  def test_serper_maps_organic_results_and_answer_box(self):
    mock_client = _stream_client({
      "answerBox": {"answer": "Answer"},
      "organic": [{"title": "Result", "link": "https://example.com", "snippet": "Snippet"}],
    })
    with patch("backend.tools.web_search.httpx.Client", return_value=mock_client):
      result = web_search.search_web({"provider": "serper", "api_key": "serper-key", "query": "facts"})

    self.assertEqual(result["aiAnswer"], "Answer")
    self.assertEqual(result["results"][0]["url"], "https://example.com")
    self.assertEqual(mock_client.stream.call_args.kwargs["headers"]["X-API-KEY"], "serper-key")

  def test_searxng_supports_optional_bearer_auth_and_time_range(self):
    mock_client = _stream_client({
      "answers": ["Local answer"],
      "results": [{"title": "Result", "url": "https://example.com", "content": "Snippet"}],
    })
    loopback_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 8080))]
    with patch("backend.tools.web_search.socket.getaddrinfo", return_value=loopback_addr), \
         patch("backend.tools.web_search.httpx.Client", return_value=mock_client) as client_cls:
      result = web_search.search_web({
        "provider": "searxng",
        "endpoint": "http://localhost:8080/",
        "api_key": "searx-token",
        "query": "facts",
        "time_range": "day",
      })

    self.assertEqual(result["aiAnswer"], "Local answer")
    self.assertEqual(mock_client.stream.call_args.args[1], "http://localhost:8080/search")
    self.assertEqual(mock_client.stream.call_args.kwargs["headers"]["Authorization"], "Bearer searx-token")
    self.assertEqual(mock_client.stream.call_args.kwargs["params"]["time_range"], "day")
    self.assertIsInstance(client_cls.call_args.kwargs["transport"], PinnedIPTransport)
    self.assertEqual(client_cls.call_args.kwargs["transport"].pinned_ip, "127.0.0.1")

  def test_searxng_rejects_metadata_localmind_ports_and_plaintext_remote_token(self):
    # Cloud metadata & link-local IPs
    for bad_endpoint in [
      "http://169.254.169.254",
      "http://[fe80::1]:8080",
      "http://0.0.0.0:8080",
    ]:
      with self.subTest(bad_endpoint=bad_endpoint):
        with self.assertRaises(ValueError):
          web_search.search_web({"provider": "searxng", "endpoint": bad_endpoint, "query": "facts"})

    # LocalMind's own backend and Ollama ports on loopback
    for blocked_port in (3333, 5000, 8000, 11434):
      with self.subTest(blocked_port=blocked_port):
        with self.assertRaisesRegex(ValueError, "port"):
          web_search.search_web({
            "provider": "searxng",
            "endpoint": f"http://127.0.0.1:{blocked_port}",
            "query": "facts",
          })

    # Plaintext http:// remote endpoint with Bearer token must be rejected
    public_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 80))]
    with patch("backend.tools.web_search.socket.getaddrinfo", return_value=public_addr):
      with self.assertRaisesRegex(ValueError, "https://"):
        web_search.search_web({
          "provider": "searxng",
          "endpoint": "http://searx.example.com",
          "api_key": "secret-bearer-token",
          "query": "facts",
        })

  def test_searxng_rejects_redirects_and_oversized_responses(self):
    loopback_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 8888))]

    redirect_client = _stream_client(status_code=302, headers={"location": "https://evil.example/steal"})
    with patch("backend.tools.web_search.socket.getaddrinfo", return_value=loopback_addr), \
         patch("backend.tools.web_search.httpx.Client", return_value=redirect_client):
      with self.assertRaisesRegex(web_search.SearchProviderError, "redirect"):
        web_search.search_web({"provider": "searxng", "endpoint": "http://127.0.0.1:8888", "query": "facts"})

    oversized_client = _stream_client(chunks=[b"x" * (web_search.MAX_RESPONSE_BYTES + 1)])
    with patch("backend.tools.web_search.socket.getaddrinfo", return_value=loopback_addr), \
         patch("backend.tools.web_search.httpx.Client", return_value=oversized_client):
      with self.assertRaisesRegex(web_search.SearchProviderError, "size limit"):
        web_search.search_web({"provider": "searxng", "endpoint": "http://127.0.0.1:8888", "query": "facts"})

  def test_duckduckgo_parses_keyless_results(self):
    html = """
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpage">Example page</a>
      <a class="result__snippet">Useful snippet</a>
    """
    mock_client = _stream_client(text=html)
    with patch("backend.tools.web_search.httpx.Client", return_value=mock_client):
      result = web_search.search_web({"provider": "duckduckgo", "query": "facts"})

    self.assertEqual(result["results"][0]["url"], "https://example.com/page")
    self.assertEqual(result["results"][0]["snippet"], "Useful snippet")
    self.assertIsNone(result["aiAnswer"])

  def test_requires_credentials_and_validates_searxng_endpoint(self):
    with patch("backend.core.secrets_store.get_secret", return_value=None):
      with self.assertRaisesRegex(ValueError, "API key is required"):
        web_search.search_web({"provider": "tavily", "query": "facts"})
    with self.assertRaisesRegex(ValueError, "HTTP\\(S\\) URL"):
      web_search.search_web({"provider": "searxng", "endpoint": "http://user:pass@localhost:8080", "query": "facts"})


class WebSearchRouteTests(unittest.TestCase):
  def setUp(self):
    self.client = llm_api.app.test_client()

  def test_route_rejects_remote_origins_and_invalid_requests(self):
    forbidden = self.client.post(
      "/api/tools/search_web",
      json={"provider": "duckduckgo", "query": "facts"},
      headers={"Origin": "https://evil.example"},
    )
    invalid = self.client.post(
      "/api/tools/search_web",
      json={"provider": "unknown", "query": "facts"},
      headers={"Origin": "http://localhost:3333"},
    )

    self.assertEqual(forbidden.status_code, 403)
    self.assertEqual(invalid.status_code, 400)

  def test_route_returns_provider_results(self):
    mocked_result = {"query": "facts", "source": "DuckDuckGo", "results": [], "aiAnswer": None}
    with patch("backend.tools.routes.search_web", return_value=mocked_result) as mock_search:
      response = self.client.post(
        "/api/tools/search_web",
        json={"provider": "duckduckgo", "query": "facts"},
        headers={"Origin": "http://localhost:3333"},
      )

    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.get_json(), mocked_result)
    mock_search.assert_called_once_with({"provider": "duckduckgo", "query": "facts"})


if __name__ == "__main__":
  unittest.main()
