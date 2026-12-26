from html.parser import HTMLParser
import json
import re
import socket
from urllib.parse import parse_qs, urlsplit

import httpx

if __package__:
  from .network_security import (
    BLOCKED_LOCALMIND_PORTS,
    PinnedIPTransport,
    resolve_and_validate_url,
  )
else:
  from network_security import (
    BLOCKED_LOCALMIND_PORTS,
    PinnedIPTransport,
    resolve_and_validate_url,
  )


PROVIDERS = {"tavily", "brave", "serper", "searxng", "duckduckgo"}
TIME_RANGES = {"day", "week", "month", "year"}
REQUEST_TIMEOUT = 20
MAX_RESULTS = 10
MAX_RESPONSE_BYTES = 2 * 1024 * 1024  # 2 MB cap on search provider responses


class SearchProviderError(Exception):
  pass


class _DuckDuckGoParser(HTMLParser):
  def __init__(self):
    super().__init__()
    self.results = []
    self._current_result = None
    self._collecting_title = False
    self._collecting_snippet = False

  def handle_starttag(self, tag, attrs):
    attributes = dict(attrs)
    classes = attributes.get("class", "").split()
    if tag == "a" and "result__a" in classes:
      self._current_result = {"title": "", "url": attributes.get("href", ""), "snippet": ""}
      self._collecting_title = True
    elif "result__snippet" in classes:
      if self.results:
        self._current_result = self.results[-1]
      self._collecting_snippet = True

  def handle_data(self, data):
    if self._current_result is None:
      return
    if self._collecting_title:
      self._current_result["title"] += data
    elif self._collecting_snippet:
      self._current_result["snippet"] += data

  def handle_endtag(self, tag):
    if tag == "a" and self._collecting_title:
      if self._current_result and self._current_result.get("url"):
        self.results.append(self._current_result)
      self._current_result = None
      self._collecting_title = False
    elif tag in {"a", "div", "td"}:
      self._collecting_snippet = False
      self._current_result = None


def _domains(values):
  if not isinstance(values, list):
    return []
  return [value.strip().lower().lstrip("*.") for value in values if isinstance(value, str) and value.strip()]


def _domain_matches(hostname, domains):
  return any(hostname == domain or hostname.endswith(f".{domain}") for domain in domains)


def _query_with_domain_filters(query, include_domains, exclude_domains):
  clauses = [f"site:{domain}" for domain in include_domains]
  clauses.extend(f"-site:{domain}" for domain in exclude_domains)
  return f"{query} {' '.join(clauses)}" if clauses else query


def _clean_snippet(value):
  if not isinstance(value, str):
    return ""
  cleaned = " ".join(value.split())
  return cleaned[:400].rstrip()


def _normalize_results(results, max_results, include_domains, exclude_domains):
  normalized = []
  for index, result in enumerate(results):
    if not isinstance(result, dict):
      continue
    title = result.get("title")
    url = result.get("url")
    if not isinstance(title, str) or not isinstance(url, str):
      continue
    try:
      parsed_url = urlsplit(url)
    except ValueError:
      continue
    if parsed_url.scheme not in {"http", "https"} or not parsed_url.hostname:
      continue
    hostname = parsed_url.hostname.lower()
    if include_domains and not _domain_matches(hostname, include_domains):
      continue
    if exclude_domains and _domain_matches(hostname, exclude_domains):
      continue
    score = result.get("score")
    if not isinstance(score, (int, float)):
      score = max(0.5, 1 - index * 0.05)
    normalized.append({
      "title": title.strip(),
      "url": url,
      "snippet": _clean_snippet(result.get("snippet", result.get("content", result.get("description", "")))),
      "score": min(1, max(0, float(score))),
    })
    if len(normalized) >= max_results:
      break
  return normalized


def _read_limited_body(response, provider):
  if response.is_redirect:
    raise SearchProviderError(f"{provider} returned an unexpected redirect (HTTP {response.status_code}).")
  try:
    response.raise_for_status()
  except httpx.HTTPStatusError as error:
    raise SearchProviderError(f"{provider} returned HTTP {error.response.status_code}. Check the provider credentials and settings.") from error

  content_length = response.headers.get("content-length") if hasattr(response, "headers") else None
  if content_length:
    try:
      if int(content_length) > MAX_RESPONSE_BYTES:
        raise SearchProviderError(f"{provider} response exceeded the {MAX_RESPONSE_BYTES // (1024 * 1024)} MB size limit.")
    except ValueError:
      pass

  chunks = []
  total = 0
  for chunk in response.iter_bytes():
    if not chunk:
      continue
    total += len(chunk)
    if total > MAX_RESPONSE_BYTES:
      raise SearchProviderError(f"{provider} response exceeded the {MAX_RESPONSE_BYTES // (1024 * 1024)} MB size limit.")
    chunks.append(chunk)
  return b"".join(chunks)


def _response_json(response, provider):
  raw = _read_limited_body(response, provider)
  try:
    payload = json.loads(raw.decode(response.encoding or "utf-8", errors="replace"))
  except ValueError as error:
    raise SearchProviderError(f"{provider} returned an invalid response.") from error
  if not isinstance(payload, dict):
    raise SearchProviderError(f"{provider} returned an invalid response.")
  return payload


def _send_limited_request(method, url, provider, *, transport=None, **kwargs):
  client_kwargs = {
    "follow_redirects": False,
    "trust_env": False,
    "timeout": REQUEST_TIMEOUT,
  }
  if transport is not None:
    client_kwargs["transport"] = transport
  with httpx.Client(**client_kwargs) as client:
    with client.stream(method, url, **kwargs) as response:
      return _read_limited_body(response, provider), (response.encoding or "utf-8")


def _request_json(method, url, provider, *, transport=None, **kwargs):
  raw, encoding = _send_limited_request(method, url, provider, transport=transport, **kwargs)
  try:
    payload = json.loads(raw.decode(encoding, errors="replace"))
  except ValueError as error:
    raise SearchProviderError(f"{provider} returned an invalid response.") from error
  if not isinstance(payload, dict):
    raise SearchProviderError(f"{provider} returned an invalid response.")
  return payload


def _contains_error_object(value):
  if isinstance(value, str):
    try:
      value = json.loads(value)
    except ValueError:
      return re.search(r"""["']?error["']?\s*:\s*\{""", value, re.IGNORECASE) is not None
  if isinstance(value, list):
    return any(_contains_error_object(item) for item in value)
  if isinstance(value, dict):
    return any(
      (key.lower() == "error" and isinstance(nested, (dict, list))) or _contains_error_object(nested)
      for key, nested in value.items()
    )
  return False


def _resolve_provider_api_key(config, provider_id):
  key = config.get("api_key")
  if isinstance(key, str) and key.strip():
    return key.strip()
  secret_key = f"web_search_{provider_id}"
  try:
    if __package__:
      from .secrets_store import ALLOWED_SECRET_KEYS, get_secret
    else:
      from secrets_store import ALLOWED_SECRET_KEYS, get_secret
    if secret_key in ALLOWED_SECRET_KEYS:
      stored = get_secret(secret_key)
      if isinstance(stored, str) and stored.strip():
        return stored.strip()
  except Exception:
    pass
  return ""


def _check_api_key(config, provider, provider_id=None):
  resolved_id = provider_id or provider.lower().split()[0]
  key = _resolve_provider_api_key(config, resolved_id)
  if not key:
    raise ValueError(f"{provider} API key is required. Add it in Web Search settings.")
  return key


def _time_range(config):
  value = config.get("time_range")
  if value in (None, "", "any"):
    return None
  if not isinstance(value, str) or value not in TIME_RANGES:
    raise ValueError("time_range must be any, day, week, month, or year.")
  return value


def _search_tavily(query, config, max_results, search_depth, time_range, include_domains, exclude_domains, include_answer):
  key = _check_api_key(config, "Tavily")
  payload = _request_json(
    "POST",
    "https://api.tavily.com/search",
    "Tavily",
    json={
      "api_key": key,
      "query": query,
      "search_depth": search_depth,
      "include_images": False,
      "include_answer": include_answer,
      "max_results": max_results,
      **({"time_range": time_range} if time_range else {}),
      **({"include_domains": include_domains} if include_domains else {}),
      **({"exclude_domains": exclude_domains} if exclude_domains else {}),
    },
  )
  answer = payload.get("answer") if include_answer and isinstance(payload.get("answer"), str) else None
  results = payload.get("results", [])
  if not isinstance(results, list):
    results = []
  results = [
    result for result in results
    if isinstance(result, dict)
    and not _contains_error_object(result.get("content"))
    and not _contains_error_object(result.get("error"))
    and isinstance(result.get("score"), (int, float))
    and result["score"] >= 0.5
  ]
  results.sort(key=lambda result: result["score"], reverse=True)
  return results, answer


def _search_brave(query, config, max_results, time_range, include_domains, exclude_domains):
  key = _check_api_key(config, "Brave Search")
  params = {
    "q": _query_with_domain_filters(query, include_domains, exclude_domains),
    "count": max_results,
    "result_filter": "web",
  }
  freshness = {"day": "pd", "week": "pw", "month": "pm", "year": "py"}
  if time_range:
    params["freshness"] = freshness[time_range]
  payload = _request_json(
    "GET",
    "https://api.search.brave.com/res/v1/web/search",
    "Brave Search",
    params=params,
    headers={"X-Subscription-Token": key, "Accept": "application/json"},
  )
  web_results = payload.get("web", {}).get("results", []) if isinstance(payload.get("web"), dict) else []
  return [
    {"title": item.get("title"), "url": item.get("url"), "snippet": item.get("description")}
    for item in web_results if isinstance(item, dict)
  ], None


def _search_serper(query, config, max_results, time_range, include_domains, exclude_domains, include_answer):
  key = _check_api_key(config, "Serper")
  time_filter = {"day": "qdr:d", "week": "qdr:w", "month": "qdr:m", "year": "qdr:y"}
  body = {
    "q": _query_with_domain_filters(query, include_domains, exclude_domains),
    "num": max_results,
  }
  if time_range:
    body["tbs"] = time_filter[time_range]
  payload = _request_json(
    "POST",
    "https://google.serper.dev/search",
    "Serper",
    json=body,
    headers={"X-API-KEY": key, "Content-Type": "application/json"},
  )
  answer_box = payload.get("answerBox")
  answer = None
  if include_answer and isinstance(answer_box, dict):
    answer = answer_box.get("answer") or answer_box.get("snippet")
    if not isinstance(answer, str):
      answer = None
  organic = payload.get("organic", [])
  results = [
    {"title": item.get("title"), "url": item.get("link"), "snippet": item.get("snippet")}
    for item in organic if isinstance(item, dict)
  ] if isinstance(organic, list) else []
  return results, answer


def _searxng_target(config):
  endpoint = config.get("endpoint")
  if not isinstance(endpoint, str) or not endpoint.strip():
    raise ValueError("SearXNG instance URL is required.")
  try:
    parsed = urlsplit(endpoint.strip())
    parsed.port
  except ValueError as error:
    raise ValueError("SearXNG instance URL must be a valid HTTP(S) URL.") from error
  if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
    raise ValueError("SearXNG instance URL must be an HTTP(S) URL without credentials, query, or fragment.")
  target = resolve_and_validate_url(
    endpoint.strip().rstrip("/"),
    allow_private_lan=True,
    allow_loopback=True,
    blocked_loopback_ports=BLOCKED_LOCALMIND_PORTS,
    disallow_query_or_fragment=True,
    resolve_fn=socket.getaddrinfo,
  )
  token = _resolve_provider_api_key(config, "searxng")
  has_token = bool(token)
  if has_token and not target.is_loopback and target.scheme != "https":
    raise ValueError("SearXNG API tokens require an https:// URL for non-loopback endpoints.")
  return target


def _searxng_url(config):
  return _searxng_target(config).url


def _search_searxng(query, config, max_results, time_range, include_domains, exclude_domains, include_answer):
  target = _searxng_target(config)
  params = {
    "q": _query_with_domain_filters(query, include_domains, exclude_domains),
    "format": "json",
    "categories": "general",
  }
  if time_range:
    params["time_range"] = time_range
  headers = {"Accept": "application/json"}
  token = _resolve_provider_api_key(config, "searxng")
  if token:
    headers["Authorization"] = f"Bearer {token}"
  transport = PinnedIPTransport(pinned_ip=target.pinned_ip, expected_host=target.hostname)
  payload = _request_json(
    "GET",
    f"{target.url}/search",
    "SearXNG",
    transport=transport,
    params=params,
    headers=headers,
  )
  results = payload.get("results", [])
  answers = payload.get("answers")
  answer = answers[0] if include_answer and isinstance(answers, list) and answers and isinstance(answers[0], str) else None
  return results[:max_results] if isinstance(results, list) else [], answer


def _decode_duckduckgo_url(url):
  try:
    parsed = urlsplit(url)
  except ValueError:
    return url
  if parsed.hostname and parsed.hostname.endswith("duckduckgo.com") and parsed.path == "/l/":
    return parse_qs(parsed.query).get("uddg", [url])[0]
  return url


def _search_duckduckgo(query, max_results, time_range, include_domains, exclude_domains):
  params = {"q": _query_with_domain_filters(query, include_domains, exclude_domains)}
  date_filter = {"day": "d", "week": "w", "month": "m", "year": "y"}
  if time_range:
    params["df"] = date_filter[time_range]
  raw, encoding = _send_limited_request(
    "GET",
    "https://html.duckduckgo.com/html/",
    "DuckDuckGo",
    params=params,
    headers={"User-Agent": "LocalMind/1.0 (local web search)", "Accept": "text/html"},
  )
  parser = _DuckDuckGoParser()
  parser.feed(raw.decode(encoding, errors="replace"))
  results = [
    {
      **item,
      "url": _decode_duckduckgo_url(item["url"]),
      "score": max(0.5, 1 - index * 0.05),
    }
    for index, item in enumerate(parser.results[:max_results])
  ]
  return results, None


def search_web(config):
  if not isinstance(config, dict):
    raise ValueError("A JSON request body is required.")
  provider = config.get("provider")
  if not isinstance(provider, str) or provider not in PROVIDERS:
    raise ValueError("provider must be one of: " + ", ".join(sorted(PROVIDERS)) + ".")
  query = config.get("query")
  if not isinstance(query, str) or len(query.strip()) < 2:
    raise ValueError("query must contain at least 2 characters.")
  query = query.strip()[:500]
  if isinstance(config.get("max_results", 5), bool):
    raise ValueError("max_results must be an integer from 1 to 10.")
  try:
    max_results = int(config.get("max_results", 5))
  except (TypeError, ValueError) as error:
    raise ValueError("max_results must be an integer from 1 to 10.") from error
  if max_results < 1 or max_results > MAX_RESULTS:
    raise ValueError("max_results must be an integer from 1 to 10.")
  search_depth = config.get("search_depth", "basic")
  if not isinstance(search_depth, str) or search_depth not in {"basic", "advanced"}:
    raise ValueError("search_depth must be basic or advanced.")
  time_range = _time_range(config)
  include_domains = _domains(config.get("include_domains"))
  exclude_domains = _domains(config.get("exclude_domains"))
  include_answer = config.get("include_answer", True) is True

  try:
    if provider == "tavily":
      results, answer = _search_tavily(query, config, max_results, search_depth, time_range, include_domains, exclude_domains, include_answer)
    elif provider == "brave":
      results, answer = _search_brave(query, config, max_results, time_range, include_domains, exclude_domains)
    elif provider == "serper":
      results, answer = _search_serper(query, config, max_results, time_range, include_domains, exclude_domains, include_answer)
    elif provider == "searxng":
      results, answer = _search_searxng(query, config, max_results, time_range, include_domains, exclude_domains, include_answer)
    else:
      results, answer = _search_duckduckgo(query, max_results, time_range, include_domains, exclude_domains)
  except httpx.RequestError as error:
    raise SearchProviderError(f"Could not connect to {provider}. Check your network and provider settings.") from error

  if not isinstance(results, list):
    results = []
  return {
    "query": query,
    "source": {"duckduckgo": "DuckDuckGo", "searxng": "SearXNG"}.get(provider, provider.title() + " Search"),
    "results": _normalize_results(results, max_results, include_domains, exclude_domains),
    "aiAnswer": answer,
  }
