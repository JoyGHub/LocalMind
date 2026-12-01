import unittest
from unittest.mock import patch

import httpx

from backend import llm_api, web_search


def _response(payload=None, text=None, status_code=200):
  request = httpx.Request("GET", "https://example.test")
  return httpx.Response(status_code, json=payload, request=request) if payload is not None else httpx.Response(status_code, text=text or "", request=request)


class WebSearchProviderTests(unittest.TestCase):
  def test_tavily_uses_key_and_normalizes_results(self):
    with patch("backend.web_search.httpx.post", return_value=_response({
      "answer": "A concise answer",
      "results": [{"title": "Docs", "url": "https://docs.example.com/page", "content": "Useful details", "score": 0.9}],
    })) as post:
      result = web_search.search_web({
        "provider": "tavily",
        "api_key": "test-key",
        "query": "local search",
        "include_domains": ["example.com"],
      })

    self.assertEqual(result["aiAnswer"], "A concise answer")
    self.assertEqual(result["results"][0]["snippet"], "Useful details")
    self.assertEqual(post.call_args.kwargs["json"]["api_key"], "test-key")
    self.assertEqual(post.call_args.kwargs["json"]["include_domains"], ["example.com"])

  def test_brave_maps_web_results_and_applies_filters(self):
    with patch("backend.web_search.httpx.get", return_value=_response({
      "web": {"results": [
        {"title": "Included", "url": "https://news.example.com/a", "description": "First"},
        {"title": "Excluded", "url": "https://blocked.test/a", "description": "Second"},
      ]},
    })) as get:
      result = web_search.search_web({
        "provider": "brave",
        "api_key": "brave-key",
        "query": "news",
        "include_domains": ["example.com"],
        "time_range": "week",
      })

    self.assertEqual([item["title"] for item in result["results"]], ["Included"])
    self.assertEqual(get.call_args.kwargs["headers"]["X-Subscription-Token"], "brave-key")
    self.assertEqual(get.call_args.kwargs["params"]["freshness"], "pw")

  def test_serper_maps_organic_results_and_answer_box(self):
    with patch("backend.web_search.httpx.post", return_value=_response({
      "answerBox": {"answer": "Answer"},
      "organic": [{"title": "Result", "link": "https://example.com", "snippet": "Snippet"}],
    })) as post:
      result = web_search.search_web({"provider": "serper", "api_key": "serper-key", "query": "facts"})

    self.assertEqual(result["aiAnswer"], "Answer")
    self.assertEqual(result["results"][0]["url"], "https://example.com")
    self.assertEqual(post.call_args.kwargs["headers"]["X-API-KEY"], "serper-key")

  def test_searxng_supports_optional_bearer_auth_and_time_range(self):
    with patch("backend.web_search.httpx.get", return_value=_response({
      "answers": ["Local answer"],
      "results": [{"title": "Result", "url": "https://example.com", "content": "Snippet"}],
    })) as get:
      result = web_search.search_web({
        "provider": "searxng",
        "endpoint": "http://localhost:8080/",
        "api_key": "searx-token",
        "query": "facts",
        "time_range": "day",
      })

    self.assertEqual(result["aiAnswer"], "Local answer")
    self.assertEqual(get.call_args.args[0], "http://localhost:8080/search")
    self.assertEqual(get.call_args.kwargs["headers"]["Authorization"], "Bearer searx-token")
    self.assertEqual(get.call_args.kwargs["params"]["time_range"], "day")

  def test_duckduckgo_parses_keyless_results(self):
    html = """
      <a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpage">Example page</a>
      <a class="result__snippet">Useful snippet</a>
    """
    with patch("backend.web_search.httpx.get", return_value=_response(text=html)):
      result = web_search.search_web({"provider": "duckduckgo", "query": "facts"})

    self.assertEqual(result["results"][0]["url"], "https://example.com/page")
    self.assertEqual(result["results"][0]["snippet"], "Useful snippet")
    self.assertIsNone(result["aiAnswer"])

  def test_requires_credentials_and_validates_searxng_endpoint(self):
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
    with patch("backend.llm_api.search_web", return_value=mocked_result) as mock_search:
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
