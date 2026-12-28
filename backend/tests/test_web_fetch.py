import contextlib
import socket
import unittest
from unittest.mock import MagicMock, patch

import httpx

from backend import llm_api
from backend.tools import web_fetch


def _public_addrinfo(*_args, **_kwargs):
  return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]


def _make_stream_response(
  url: str,
  status_code: int = 200,
  headers: dict[str, str] | None = None,
  chunks: list[bytes] | None = None,
  encoding: str = "utf-8",
):
  response = MagicMock(spec=httpx.Response)
  response.url = httpx.URL(url)
  response.status_code = status_code
  response.is_redirect = status_code in {301, 302, 303, 307, 308}
  response.headers = httpx.Headers(headers or {"content-type": "text/html; charset=utf-8"})
  response.encoding = encoding
  response.iter_bytes.return_value = iter(chunks or [])
  return contextlib.nullcontext(response)


class WebFetchExtractionTests(unittest.TestCase):
  def test_extract_html_to_markdown_strips_scripts_and_prefers_main(self):
    html = """
    <html>
      <head>
        <title>LocalMind Docs</title>
        <meta name="description" content="How LocalMind works locally." />
        <script>alert('ignore me');</script>
        <style>.hidden { display: none; }</style>
      </head>
      <body>
        <nav><a href="/home">Home</a> | <a href="/about">About</a></nav>
        <main>
          <h1>Getting Started</h1>
          <p>Welcome to <strong>LocalMind</strong>! Read the <a href="/guide">full guide</a>.</p>
          <ul>
            <li>Install <code>Python</code></li>
            <li>Run Ollama locally</li>
          </ul>
          <pre><code class="language-python">print("hello")</code></pre>
          <blockquote>Local-first AI chat.</blockquote>
        </main>
        <footer>Copyright 2026</footer>
      </body>
    </html>
    """
    extracted = web_fetch.extract_html_content(html, "https://example.com/docs/intro", output_format="markdown")

    self.assertEqual(extracted["title"], "LocalMind Docs")
    self.assertEqual(extracted["description"], "How LocalMind works locally.")
    content = extracted["content"]
    self.assertIn("# Getting Started", content)
    self.assertIn("**LocalMind**", content)
    self.assertIn("[full guide](https://example.com/guide)", content)
    self.assertIn("- Install `Python`", content)
    self.assertIn("```python\nprint(\"hello\")\n```", content)
    self.assertIn("> Local-first AI chat.", content)
    self.assertNotIn("alert('ignore me')", content)
    self.assertNotIn("Copyright 2026", content)
    self.assertNotIn("Home", content)

  def test_extract_html_to_plain_text(self):
    html = "<html><head><title>Plain</title></head><body><h1>Hello</h1><p>Visit <a href='https://example.com'>our site</a>.</p></body></html>"
    extracted = web_fetch.extract_html_content(html, "https://example.com", output_format="text")

    self.assertEqual(extracted["title"], "Plain")
    self.assertEqual(extracted["content"], "Hello\n\nVisit our site.")


class WebFetchSecurityAndFetchingTests(unittest.TestCase):
  def test_rejects_invalid_and_private_urls(self):
    for bad_url in [
      "",
      "ftp://example.com/file.txt",
      "http://localhost:5000/api/models",
      "http://127.0.0.1:8080/",
      "http://169.254.169.254/latest/meta-data/",
      "http://192.168.1.1/admin",
      "https://user:pass@example.com/",
    ]:
      result = web_fetch.fetch_web_page(bad_url)
      self.assertFalse(result["success"], msg=f"Expected rejection for {bad_url}")
      self.assertTrue(result["error"])

  def test_rejects_hostname_resolving_to_private_ip(self):
    private_addr = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.5", 80))]
    with patch("backend.tools.web_fetch.socket.getaddrinfo", return_value=private_addr):
      result = web_fetch.fetch_web_page("https://internal.example.com/secret")

    self.assertFalse(result["success"])
    self.assertIn("private", result["error"].lower())

  def test_blocks_redirect_to_localhost(self):
    redirect_resp = _make_stream_response(
      "https://example.com/start",
      status_code=302,
      headers={"location": "http://127.0.0.1:5000/api/models"},
    )
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = redirect_resp

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      result = web_fetch.fetch_web_page("https://example.com/start")

    self.assertFalse(result["success"])
    self.assertIn("private", result["error"].lower())

  def test_fetches_html_and_paginates_content(self):
    body = b"<html><head><title>Article</title></head><body><p>" + (b"A" * 1200) + b"</p></body></html>"
    ok_resp = _make_stream_response("https://example.com/long", status_code=200, chunks=[body])

    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = ok_resp

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      page1 = web_fetch.fetch_web_page("https://example.com/long", max_length=500, start_index=0)

    self.assertTrue(page1["success"])
    self.assertEqual(page1["title"], "Article")
    self.assertEqual(page1["length"], 500)
    self.assertEqual(page1["total_length"], 1200)
    self.assertTrue(page1["truncated"])
    self.assertEqual(page1["next_start_index"], 500)

    ok_resp_2 = _make_stream_response("https://example.com/long", status_code=200, chunks=[body])
    mock_client.stream.return_value = ok_resp_2
    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      page2 = web_fetch.fetch_web_page("https://example.com/long", max_length=1000, start_index=500)

    self.assertTrue(page2["success"])
    self.assertEqual(page2["length"], 700)
    self.assertFalse(page2["truncated"])
    self.assertIsNone(page2["next_start_index"])

  def test_pretty_prints_json_and_rejects_binary_content(self):
    json_resp = _make_stream_response(
      "https://api.example.com/data.json",
      status_code=200,
      headers={"content-type": "application/json"},
      chunks=[b'{"name":"LocalMind","local":true}'],
    )
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = json_resp

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      json_result = web_fetch.fetch_web_page("https://api.example.com/data.json")

    self.assertTrue(json_result["success"])
    self.assertIn('"name": "LocalMind"', json_result["content"])

    pdf_resp = _make_stream_response(
      "https://example.com/doc.pdf",
      status_code=200,
      headers={"content-type": "application/pdf"},
      chunks=[b"%PDF-1.7"],
    )
    mock_client.stream.return_value = pdf_resp

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      pdf_result = web_fetch.fetch_web_page("https://example.com/doc.pdf")

    self.assertFalse(pdf_result["success"])
    self.assertIn("Unsupported content type", pdf_result["error"])

  def test_deeply_nested_html_does_not_raise_recursion_error(self):
    depth = 1500
    html = ("<div>" * depth) + "<p>Deep content</p>" + ("</div>" * depth)
    extracted = web_fetch.extract_html_content(html, "https://example.com/deep", output_format="markdown")
    self.assertIn("Deep content", extracted["content"])

  def test_unknown_charset_falls_back_to_utf8(self):
    resp = _make_stream_response(
      "https://example.com/weird-charset",
      status_code=200,
      headers={"content-type": "text/html; charset=bogus-encoding-999"},
      chunks=[b"<html><body><p>Hello UTF-8</p></body></html>"],
      encoding="bogus-encoding-999",
    )
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = resp

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      result = web_fetch.fetch_web_page("https://example.com/weird-charset")

    self.assertTrue(result["success"])
    self.assertIn("Hello UTF-8", result["content"])

  def test_non_finite_numeric_options_fall_back_safely(self):
    for bad_val in [float("inf"), float("-inf"), float("nan")]:
      fmt, max_len, start_idx = web_fetch._normalize_options("markdown", bad_val, bad_val)
      self.assertEqual(fmt, "markdown")
      self.assertEqual(max_len, web_fetch.DEFAULT_MAX_LENGTH)
      self.assertEqual(start_idx, 0)

  def test_tarpit_deadline_aborts_slow_stream(self):
    resp = _make_stream_response(
      "https://example.com/slow",
      status_code=200,
      chunks=[b"<html><body>", b"still dripping...</body></html>"],
    )
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = resp

    # Monotonic returns: 100.0 (deadline=101.0), 100.1 (before stream), 100.2 (chunk 1), 102.0 (chunk 2 -> past deadline)
    clock_values = iter([100.0, 100.1, 100.2, 102.0])
    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client), \
         patch("backend.tools.web_fetch.time.monotonic", side_effect=lambda: next(clock_values)):
      result = web_fetch.fetch_web_page("https://example.com/slow", timeout_seconds=1.0)

    self.assertFalse(result["success"])
    self.assertIn("timed out", result["error"].lower())

  def test_rejects_ipv6_transition_and_cgnat_addresses(self):
    for bad_ip in [
      "64:ff9b::127.0.0.1",
      "64:ff9b:1::1",
      "2002:7f00:0001::",
      "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
      "::ffff:127.0.0.1",
      "100.64.0.1",
    ]:
      with self.subTest(bad_ip=bad_ip):
        fake_addr = [(socket.AF_INET6 if ":" in bad_ip else socket.AF_INET, socket.SOCK_STREAM, 6, "", (bad_ip, 443))]
        with patch("backend.tools.web_fetch.socket.getaddrinfo", return_value=fake_addr):
          result = web_fetch.fetch_web_page("https://rebind.example.com/")
        self.assertFalse(result["success"])

  def test_fails_closed_on_unparseable_or_empty_sockaddr(self):
    for bad_addrinfo in [
      [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("not-an-ip", 443))],
      [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ())],
    ]:
      with patch("backend.tools.web_fetch.socket.getaddrinfo", return_value=bad_addrinfo):
        result = web_fetch.fetch_web_page("https://broken-dns.example.com/")
      self.assertFalse(result["success"])
      self.assertIn("could not be validated", result["error"].lower())

  def test_pins_validated_ip_and_disables_env_proxies(self):
    from backend.core.network_security import PinnedDNSBackend, PinnedIPTransport

    body = b"<html><body><p>Pinned OK</p></body></html>"
    ok_resp = _make_stream_response("https://example.com/pinned", status_code=200, chunks=[body])
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = ok_resp

    # Simulate DNS rebinding: first call returns public IP, second call would return 127.0.0.1
    dns_calls = iter([
      [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))],
      [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))],
    ])

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=lambda *a, **kw: next(dns_calls)), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client) as mock_client_cls:
      result = web_fetch.fetch_web_page("https://example.com/pinned")

    self.assertTrue(result["success"])
    _, kwargs = mock_client_cls.call_args
    self.assertFalse(kwargs["trust_env"])
    self.assertFalse(kwargs["follow_redirects"])
    transport = kwargs["transport"]
    self.assertIsInstance(transport, PinnedIPTransport)
    self.assertEqual(transport.pinned_ip, "93.184.216.34")
    self.assertEqual(transport.expected_host, "example.com")

    # Verify PinnedDNSBackend always passes the pinned IP (never the hostname) to SyncBackend.connect_tcp
    backend_obj = PinnedDNSBackend(pinned_ip="93.184.216.34", expected_host="example.com")
    with patch("httpcore.SyncBackend.connect_tcp", return_value="fake-stream") as super_connect:
      stream = backend_obj.connect_tcp("example.com", 443)
    self.assertEqual(stream, "fake-stream")
    self.assertEqual(super_connect.call_args.args[0], "93.184.216.34")
    self.assertEqual(super_connect.call_args.args[1], 443)

  def test_sends_browser_headers_and_returns_actionable_403_and_429_errors(self):
    resp_403 = _make_stream_response("https://blocked.example.com/page", status_code=403)
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.return_value = resp_403

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client):
      result_403 = web_fetch.fetch_web_page("https://blocked.example.com/page")

    self.assertFalse(result_403["success"])
    self.assertEqual(result_403["status_code"], 403)
    self.assertIn("HTTP error 403 while fetching page.", result_403["error"])
    self.assertIn("do not retry", result_403["error"].lower())
    sent_headers = mock_client.stream.call_args.kwargs["headers"]
    self.assertIn("Mozilla/5.0", sent_headers["User-Agent"])
    self.assertEqual(sent_headers["Upgrade-Insecure-Requests"], "1")

    resp_429 = _make_stream_response(
      "https://ratelimited.example.com/page",
      status_code=429,
      headers={"content-type": "text/html", "retry-after": "60"},
    )
    mock_client.stream.return_value = resp_429
    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client), \
         patch("backend.tools.web_fetch.time.sleep") as sleep_mock:
      result_429 = web_fetch.fetch_web_page("https://ratelimited.example.com/page")

    self.assertFalse(result_429["success"])
    self.assertEqual(result_429["status_code"], 429)
    self.assertIn("Retry-After: 60", result_429["error"])
    self.assertIn("do not retry", result_429["error"].lower())
    sleep_mock.assert_not_called()

  def test_retries_once_when_429_has_short_retry_after(self):
    resp_429 = _make_stream_response(
      "https://example.com/busy",
      status_code=429,
      headers={"content-type": "text/html", "retry-after": "1"},
    )
    resp_ok = _make_stream_response(
      "https://example.com/busy",
      status_code=200,
      chunks=[b"<html><body><p>Recovered after retry</p></body></html>"],
    )
    mock_client = MagicMock()
    mock_client.__enter__ = MagicMock(return_value=mock_client)
    mock_client.__exit__ = MagicMock(return_value=False)
    mock_client.stream.side_effect = [resp_429, resp_ok]

    with patch("backend.tools.web_fetch.socket.getaddrinfo", side_effect=_public_addrinfo), \
         patch("backend.tools.web_fetch.httpx.Client", return_value=mock_client), \
         patch("backend.tools.web_fetch.time.sleep") as sleep_mock:
      result = web_fetch.fetch_web_page("https://example.com/busy")

    self.assertTrue(result["success"])
    self.assertIn("Recovered after retry", result["content"])
    sleep_mock.assert_called_once_with(1.0)


class WebFetchRouteTests(unittest.TestCase):
  def setUp(self):
    self.client = llm_api.app.test_client()

  def test_route_rejects_remote_origin_and_non_string_url(self):
    forbidden = self.client.post(
      "/api/tools/fetch_web_page",
      json={"url": "https://example.com"},
      headers={"Origin": "https://evil.example"},
    )
    self.assertEqual(forbidden.status_code, 403)

    bad_url = self.client.post(
      "/api/tools/fetch_web_page",
      json={"url": 123},
      headers={"Origin": "http://localhost:3333"},
    )
    self.assertEqual(bad_url.status_code, 400)

  def test_route_delegates_to_fetch_web_page(self):
    mocked_payload = {
      "url": "https://example.com",
      "final_url": "https://example.com",
      "status_code": 200,
      "content_type": "text/html",
      "title": "Example",
      "description": None,
      "format": "markdown",
      "content": "# Example",
      "length": 9,
      "total_length": 9,
      "start_index": 0,
      "truncated": False,
      "next_start_index": None,
      "success": True,
      "error": None,
    }
    with patch("backend.tools.routes.fetch_web_page", return_value=mocked_payload) as mock_fetch:
      res = self.client.post(
        "/api/tools/fetch_web_page",
        json={"url": "https://example.com", "format": "markdown", "max_length": 5000, "start_index": 0},
        headers={"Origin": "http://localhost:3333"},
      )

    self.assertEqual(res.status_code, 200)
    self.assertEqual(res.get_json(), mocked_payload)
    mock_fetch.assert_called_once_with(
      url="https://example.com",
      output_format="markdown",
      max_length=5000,
      start_index=0,
    )


if __name__ == "__main__":
  unittest.main()
