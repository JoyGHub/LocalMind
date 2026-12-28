from __future__ import annotations

from dataclasses import dataclass, field
from html.parser import HTMLParser
import ipaddress
import json
import math
import re
import socket
import time
from typing import Any
from urllib.parse import urljoin, urlsplit

import httpx

if __package__:
  from .network_security import (
    PinnedIPTransport,
    ResolvedTarget,
    is_disallowed_public_ip,
    resolve_and_validate_url,
  )
else:
  from network_security import (
    PinnedIPTransport,
    ResolvedTarget,
    is_disallowed_public_ip,
    resolve_and_validate_url,
  )

DEFAULT_TIMEOUT_SECONDS = 15.0
MAX_TIMEOUT_SECONDS = 30.0
DEFAULT_MAX_LENGTH = 12_000
MIN_MAX_LENGTH = 500
MAX_MAX_LENGTH = 50_000
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_REDIRECTS = 5
MAX_HTML_DEPTH = 128
MAX_RETRY_AFTER_WAIT_SECONDS = 3.0
USER_AGENT = (
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
  "AppleWebKit/537.36 (KHTML, like Gecko) "
  "Chrome/131.0.0.0 Safari/537.36"
)
ACCEPT_HEADER = (
  "text/html,application/xhtml+xml,application/xml;q=0.9,"
  "text/markdown,text/plain;q=0.8,application/json;q=0.7,*/*;q=0.5"
)

_IGNORED_TAGS = frozenset({"script", "style", "noscript", "svg", "template", "iframe", "head"})
_CHROME_TAGS = frozenset({"nav", "aside", "footer"})
_BLOCK_TAGS = frozenset(
  {
    "address",
    "article",
    "aside",
    "blockquote",
    "dd",
    "details",
    "dialog",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "hgroup",
    "hr",
    "li",
    "main",
    "nav",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "tr",
    "ul",
  }
)
_VOID_TAGS = frozenset(
  {
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "param",
    "source",
    "track",
    "wbr",
  }
)


@dataclass
class _HtmlNode:
  tag: str
  attrs: dict[str, str] = field(default_factory=dict)
  children: list[_HtmlNode | str] = field(default_factory=list)


class _SimpleTreeBuilder(HTMLParser):
  def __init__(self, max_depth: int = MAX_HTML_DEPTH) -> None:
    super().__init__(convert_charrefs=True)
    self.root = _HtmlNode(tag="document")
    self._stack: list[_HtmlNode] = [self.root]
    self._max_depth = max_depth

  def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
    lowered = tag.lower()
    attr_map = {k.lower(): (v if v is not None else "") for k, v in attrs}
    node = _HtmlNode(tag=lowered, attrs=attr_map)
    self._stack[-1].children.append(node)
    if lowered not in _VOID_TAGS and len(self._stack) < self._max_depth:
      self._stack.append(node)

  def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
    lowered = tag.lower()
    attr_map = {k.lower(): (v if v is not None else "") for k, v in attrs}
    self._stack[-1].children.append(_HtmlNode(tag=lowered, attrs=attr_map))

  def handle_endtag(self, tag: str) -> None:
    lowered = tag.lower()
    for idx in range(len(self._stack) - 1, 0, -1):
      if self._stack[idx].tag == lowered:
        del self._stack[idx:]
        break

  def handle_data(self, data: str) -> None:
    if data:
      self._stack[-1].children.append(data)


def _is_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
  return is_disallowed_public_ip(ip_obj)


def _validate_public_url(raw_url: str) -> ResolvedTarget:
  return resolve_and_validate_url(
    raw_url,
    allow_private_lan=False,
    allow_loopback=False,
    resolve_fn=socket.getaddrinfo,
  )


def _normalize_options(
  output_format: Any = "markdown",
  max_length: Any = DEFAULT_MAX_LENGTH,
  start_index: Any = 0,
) -> tuple[str, int, int]:
  fmt = str(output_format or "markdown").strip().lower()
  if fmt not in {"markdown", "text"}:
    fmt = "markdown"

  if isinstance(max_length, bool) or not isinstance(max_length, (int, float)) or not math.isfinite(max_length):
    resolved_max_length = DEFAULT_MAX_LENGTH
  else:
    resolved_max_length = max(MIN_MAX_LENGTH, min(MAX_MAX_LENGTH, int(max_length)))

  if isinstance(start_index, bool) or not isinstance(start_index, (int, float)) or not math.isfinite(start_index):
    resolved_start = 0
  else:
    resolved_start = max(0, int(start_index))

  return fmt, resolved_max_length, resolved_start


def _collapse_inline_ws(text: str) -> str:
  return re.sub(r"[ \t\r\n]+", " ", text)


def _node_plain_text(node: _HtmlNode | str) -> str:
  if isinstance(node, str):
    return node
  if node.tag in _IGNORED_TAGS:
    return ""
  if node.tag == "br":
    return "\n"
  parts = [_node_plain_text(child) for child in node.children]
  joined = "".join(parts)
  if node.tag in _BLOCK_TAGS:
    return f"\n{joined}\n"
  return joined


def _find_first(node: _HtmlNode, tag: str) -> _HtmlNode | None:
  if node.tag == tag:
    return node
  for child in node.children:
    if isinstance(child, _HtmlNode):
      found = _find_first(child, tag)
      if found is not None:
        return found
  return None


def _find_all(node: _HtmlNode, tags: set[str]) -> list[_HtmlNode]:
  matches: list[_HtmlNode] = []
  if node.tag in tags:
    matches.append(node)
  for child in node.children:
    if isinstance(child, _HtmlNode):
      matches.extend(_find_all(child, tags))
  return matches


def _extract_metadata(root: _HtmlNode) -> tuple[str | None, str | None, str | None]:
  title_node = _find_first(root, "title")
  title = _collapse_inline_ws(_node_plain_text(title_node)).strip() if title_node else None
  if title == "":
    title = None

  description: str | None = None
  canonical_url: str | None = None
  for meta in _find_all(root, {"meta", "link"}):
    if meta.tag == "meta":
      name = (meta.attrs.get("name") or meta.attrs.get("property") or "").strip().lower()
      content = (meta.attrs.get("content") or "").strip()
      if content and name in {"description", "og:description", "twitter:description"} and description is None:
        description = _collapse_inline_ws(content).strip()
    elif meta.tag == "link":
      rel = (meta.attrs.get("rel") or "").strip().lower().split()
      href = (meta.attrs.get("href") or "").strip()
      if "canonical" in rel and href and canonical_url is None:
        canonical_url = href

  return title, description, canonical_url


def _render_children(
  children: list[_HtmlNode | str],
  base_url: str,
  as_markdown: bool,
  skip_chrome: bool,
  list_depth: int = 0,
  in_pre: bool = False,
) -> str:
  return "".join(
    _render_node(
      child,
      base_url=base_url,
      as_markdown=as_markdown,
      skip_chrome=skip_chrome,
      list_depth=list_depth,
      in_pre=in_pre,
    )
    for child in children
  )


def _extract_code_language(node: _HtmlNode) -> str:
  classes = node.attrs.get("class", "").split()
  for cls in classes:
    for prefix in ("language-", "lang-"):
      if cls.startswith(prefix) and len(cls) > len(prefix):
        return cls[len(prefix) :]
  return ""


def _render_table(table_node: _HtmlNode, base_url: str, as_markdown: bool, skip_chrome: bool) -> str:
  rows: list[tuple[bool, list[str]]] = []
  for tr in _find_all(table_node, {"tr"}):
    cells: list[str] = []
    has_header = False
    for child in tr.children:
      if isinstance(child, _HtmlNode) and child.tag in {"th", "td"}:
        if child.tag == "th":
          has_header = True
        cell_text = _collapse_inline_ws(
          _render_children(child.children, base_url, as_markdown=False, skip_chrome=skip_chrome)
        ).strip()
        cells.append(cell_text.replace("|", "\\|"))
    if cells:
      rows.append((has_header, cells))

  if not rows:
    return ""

  col_count = max(len(cells) for _, cells in rows)
  normalized_rows = [(is_hdr, cells + [""] * (col_count - len(cells))) for is_hdr, cells in rows]

  if not as_markdown:
    lines = [" | ".join(cells).strip() for _, cells in normalized_rows]
    return "\n\n" + "\n".join(line for line in lines if line) + "\n\n"

  lines: list[str] = []
  first_is_header, first_cells = normalized_rows[0]
  lines.append("| " + " | ".join(first_cells) + " |")
  if first_is_header or len(normalized_rows) > 1:
    lines.append("| " + " | ".join(["---"] * col_count) + " |")
  for _, cells in normalized_rows[1:]:
    lines.append("| " + " | ".join(cells) + " |")
  return "\n\n" + "\n".join(lines) + "\n\n"


def _render_list(list_node: _HtmlNode, base_url: str, as_markdown: bool, skip_chrome: bool, depth: int) -> str:
  ordered = list_node.tag == "ol"
  indent = "  " * depth
  items: list[str] = []
  index = 1
  for child in list_node.children:
    if not isinstance(child, _HtmlNode) or child.tag != "li":
      continue
    marker = f"{index}." if ordered else "-"
    index += 1
    body_parts: list[str] = []
    nested_parts: list[str] = []
    for li_child in child.children:
      if isinstance(li_child, _HtmlNode) and li_child.tag in {"ul", "ol"}:
        nested_rendered = _render_list(li_child, base_url, as_markdown, skip_chrome, depth + 1).strip("\n")
        if nested_rendered:
          nested_parts.append(nested_rendered)
      else:
        body_parts.append(
          _render_node(li_child, base_url=base_url, as_markdown=as_markdown, skip_chrome=skip_chrome, list_depth=depth + 1)
        )
    text = _collapse_inline_ws("".join(body_parts)).strip()
    if text:
      items.append(f"{indent}{marker} {text}")
    for nested in nested_parts:
      items.append(nested)

  if not items:
    return ""
  prefix = "\n" if depth > 0 else "\n\n"
  suffix = "" if depth > 0 else "\n\n"
  return prefix + "\n".join(items) + suffix


def _render_node(
  node: _HtmlNode | str,
  base_url: str,
  as_markdown: bool,
  skip_chrome: bool,
  list_depth: int = 0,
  in_pre: bool = False,
) -> str:
  if isinstance(node, str):
    return node if in_pre else _collapse_inline_ws(node)

  tag = node.tag
  if tag in _IGNORED_TAGS:
    return ""
  if skip_chrome and tag in _CHROME_TAGS:
    return ""

  if tag == "br":
    return "\n"

  if tag == "hr":
    return "\n\n---\n\n" if as_markdown else "\n\n"

  if tag in {"h1", "h2", "h3", "h4", "h5", "h6"}:
    inner = _collapse_inline_ws(
      _render_children(node.children, base_url, as_markdown=False, skip_chrome=skip_chrome)
    ).strip()
    if not inner:
      return ""
    if as_markdown:
      level = int(tag[1])
      return f"\n\n{'#' * level} {inner}\n\n"
    return f"\n\n{inner}\n\n"

  if tag == "pre":
    code_node = _find_first(node, "code")
    lang = _extract_code_language(code_node or node)
    raw_code = _node_plain_text(code_node or node).strip("\n")
    if not raw_code.strip():
      return ""
    if as_markdown:
      return f"\n\n```{lang}\n{raw_code}\n```\n\n"
    return f"\n\n{raw_code}\n\n"

  if tag == "code":
    inner = _collapse_inline_ws(_node_plain_text(node)).strip()
    if not inner:
      return ""
    return f"`{inner}`" if as_markdown and not in_pre else inner

  if tag == "blockquote":
    inner = _clean_rendered_text(
      _render_children(node.children, base_url, as_markdown=as_markdown, skip_chrome=skip_chrome)
    )
    if not inner:
      return ""
    if as_markdown:
      quoted = "\n".join(f"> {line}" if line else ">" for line in inner.splitlines())
      return f"\n\n{quoted}\n\n"
    return f"\n\n{inner}\n\n"

  if tag in {"ul", "ol"}:
    return _render_list(node, base_url, as_markdown, skip_chrome, list_depth)

  if tag == "table":
    return _render_table(node, base_url, as_markdown, skip_chrome)

  if tag == "a":
    inner = _collapse_inline_ws(
      _render_children(node.children, base_url, as_markdown=False, skip_chrome=skip_chrome)
    ).strip()
    href = (node.attrs.get("href") or "").strip()
    if not inner:
      return ""
    if as_markdown and href and not href.startswith(("#", "javascript:", "mailto:", "tel:")):
      resolved = urljoin(base_url, href)
      if resolved.startswith(("http://", "https://")):
        return f"[{inner}]({resolved})"
    return inner

  if tag == "img":
    alt = _collapse_inline_ws(node.attrs.get("alt") or "").strip()
    if alt:
      return f"[Image: {alt}]"
    return ""

  if tag in {"strong", "b"}:
    inner = _render_children(node.children, base_url, as_markdown=as_markdown, skip_chrome=skip_chrome)
    stripped = inner.strip()
    if not stripped:
      return ""
    if as_markdown:
      lead = " " if inner.startswith(" ") else ""
      trail = " " if inner.endswith(" ") else ""
      return f"{lead}**{stripped}**{trail}"
    return inner

  if tag in {"em", "i"}:
    inner = _render_children(node.children, base_url, as_markdown=as_markdown, skip_chrome=skip_chrome)
    stripped = inner.strip()
    if not stripped:
      return ""
    if as_markdown:
      lead = " " if inner.startswith(" ") else ""
      trail = " " if inner.endswith(" ") else ""
      return f"{lead}*{stripped}*{trail}"
    return inner

  inner = _render_children(
    node.children,
    base_url,
    as_markdown=as_markdown,
    skip_chrome=skip_chrome,
    list_depth=list_depth,
    in_pre=in_pre,
  )
  if tag in _BLOCK_TAGS:
    if not inner.strip():
      return ""
    return f"\n\n{inner.strip()}\n\n"
  return inner


def _clean_rendered_text(text: str) -> str:
  lines = [line.rstrip() for line in text.splitlines()]
  cleaned = "\n".join(lines)
  cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
  return cleaned.strip()


def extract_html_content(
  html_text: str,
  base_url: str,
  output_format: str = "markdown",
) -> dict[str, Any]:
  builder = _SimpleTreeBuilder()
  builder.feed(html_text)
  builder.close()

  root = builder.root
  title, description, canonical_url = _extract_metadata(root)
  as_markdown = output_format == "markdown"

  body = _find_first(root, "body") or root
  main_candidates = _find_all(body, {"main"})
  if not main_candidates:
    main_candidates = _find_all(body, {"article"})

  content = ""
  if main_candidates:
    main_rendered = "\n\n".join(
      _clean_rendered_text(_render_node(candidate, base_url, as_markdown=as_markdown, skip_chrome=True))
      for candidate in main_candidates
    ).strip()
    if len(main_rendered) >= 150:
      content = main_rendered

  if not content:
    body_without_chrome = _clean_rendered_text(
      _render_node(body, base_url, as_markdown=as_markdown, skip_chrome=True)
    )
    if len(body_without_chrome) >= 80:
      content = body_without_chrome
    else:
      content = _clean_rendered_text(
        _render_node(body, base_url, as_markdown=as_markdown, skip_chrome=False)
      )

  return {
    "title": title,
    "description": description,
    "canonical_url": canonical_url,
    "content": content,
  }


def _read_limited_response(
  response: httpx.Response,
  max_bytes: int = MAX_RESPONSE_BYTES,
  deadline: float | None = None,
) -> tuple[bytes, bool]:
  chunks: list[bytes] = []
  total = 0
  truncated_bytes = False
  for chunk in response.iter_bytes():
    if deadline is not None and time.monotonic() > deadline:
      raise httpx.TimeoutException("Request timed out while reading response body.")
    if not chunk:
      continue
    remaining = max_bytes - total
    if remaining <= 0:
      truncated_bytes = True
      break
    if len(chunk) > remaining:
      chunks.append(chunk[:remaining])
      total += remaining
      truncated_bytes = True
      break
    chunks.append(chunk)
    total += len(chunk)
  return b"".join(chunks), truncated_bytes


def _is_text_content_type(content_type: str) -> bool:
  mime = content_type.split(";", 1)[0].strip().lower()
  if not mime:
    return True
  if mime.startswith("text/"):
    return True
  if mime in {
    "application/json",
    "application/xml",
    "application/xhtml+xml",
    "application/javascript",
    "application/x-javascript",
    "application/rss+xml",
    "application/atom+xml",
  }:
    return True
  if mime.endswith("+json") or mime.endswith("+xml"):
    return True
  return False


def _parse_retry_after_seconds(raw_value: str | None) -> float | None:
  if not raw_value:
    return None
  trimmed = raw_value.strip()
  if not trimmed:
    return None
  try:
    seconds = float(trimmed)
  except ValueError:
    return None
  if not math.isfinite(seconds) or seconds <= 0:
    return None
  return seconds


def _http_status_error_message(status_code: int, retry_after: str | None = None) -> str:
  base = f"HTTP error {status_code} while fetching page."
  if status_code == 401:
    return f"{base} This page requires authentication and cannot be fetched automatically."
  if status_code == 403:
    return (
      f"{base} This website blocked automated access; "
      "do not retry this URL—try a different source from search_web instead."
    )
  if status_code == 404:
    return f"{base} Page not found; try a different URL."
  if status_code == 429:
    retry_note = f" (Retry-After: {retry_after.strip()})" if retry_after and retry_after.strip() else ""
    return (
      f"{base} This website is rate-limiting requests{retry_note}; "
      "do not retry this URL right now—try a different source from search_web instead."
    )
  return base


def _slice_content(content: str, start_index: int, max_length: int) -> dict[str, Any]:
  total_length = len(content)
  if start_index >= total_length:
    sliced = ""
  else:
    sliced = content[start_index : start_index + max_length]
  end_index = start_index + len(sliced)
  truncated = end_index < total_length
  return {
    "content": sliced,
    "length": len(sliced),
    "total_length": total_length,
    "start_index": start_index,
    "truncated": truncated,
    "next_start_index": end_index if truncated else None,
  }


def fetch_web_page(
  url: str,
  output_format: Any = "markdown",
  max_length: Any = DEFAULT_MAX_LENGTH,
  start_index: Any = 0,
  timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS,
) -> dict[str, Any]:
  raw_url = url.strip() if isinstance(url, str) else ""
  fmt, resolved_max_length, resolved_start = _normalize_options(output_format, max_length, start_index)
  if isinstance(timeout_seconds, bool) or not isinstance(timeout_seconds, (int, float)) or not math.isfinite(timeout_seconds):
    timeout = DEFAULT_TIMEOUT_SECONDS
  else:
    timeout = max(1.0, min(MAX_TIMEOUT_SECONDS, float(timeout_seconds)))

  def error_payload(message: str, status_code: int | None = None, final_url: str | None = None, content_type: str | None = None) -> dict[str, Any]:
    return {
      "url": raw_url,
      "final_url": final_url or raw_url,
      "status_code": status_code,
      "content_type": content_type,
      "title": None,
      "description": None,
      "format": fmt,
      "content": "",
      "length": 0,
      "total_length": 0,
      "start_index": resolved_start,
      "truncated": False,
      "next_start_index": None,
      "success": False,
      "error": message,
    }

  try:
    current_target = _validate_public_url(raw_url)
  except ValueError as exc:
    return error_payload(str(exc))

  current_url = current_target.url

  headers = {
    "User-Agent": USER_AGENT,
    "Accept": ACCEPT_HEADER,
    "Accept-Language": "en-US,en;q=0.9",
    "Upgrade-Insecure-Requests": "1",
  }

  deadline = time.monotonic() + timeout

  try:
    response_bytes = b""
    response_status = 0
    response_content_type = ""
    response_encoding = "utf-8"
    final_url = current_url
    redirects = 0
    retried_rate_limit = False

    while True:
      remaining_timeout = deadline - time.monotonic()
      if remaining_timeout <= 0:
        raise httpx.TimeoutException("Request timed out.")
      transport = PinnedIPTransport(
        pinned_ip=current_target.pinned_ip,
        expected_host=current_target.hostname,
      )
      retry_delay: float | None = None
      with httpx.Client(
        follow_redirects=False,
        timeout=remaining_timeout,
        trust_env=False,
        transport=transport,
      ) as client:
        with client.stream("GET", current_url, headers=headers, timeout=remaining_timeout) as response:
          if response.is_redirect:
            location = response.headers.get("location")
            if not location:
              return error_payload("Redirect response missing Location header.", status_code=response.status_code, final_url=str(response.url))
            redirects += 1
            if redirects > MAX_REDIRECTS:
              return error_payload(f"Exceeded maximum redirect limit ({MAX_REDIRECTS}).", status_code=response.status_code, final_url=str(response.url))
            next_url = urljoin(str(response.url), location)
            current_target = _validate_public_url(next_url)
            current_url = current_target.url
            continue

          response_status = response.status_code
          final_url = str(response.url)
          response_content_type = response.headers.get("content-type", "")
          response_encoding = response.encoding or "utf-8"

          if response_status == 429 and not retried_rate_limit:
            parsed_delay = _parse_retry_after_seconds(response.headers.get("retry-after"))
            if (
              parsed_delay is not None
              and parsed_delay <= MAX_RETRY_AFTER_WAIT_SECONDS
              and (deadline - time.monotonic()) > parsed_delay + 0.5
            ):
              retried_rate_limit = True
              retry_delay = parsed_delay

          if retry_delay is None:
            if response_status >= 400:
              return error_payload(
                _http_status_error_message(response_status, response.headers.get("retry-after")),
                status_code=response_status,
                final_url=final_url,
                content_type=response_content_type.split(";", 1)[0].strip() or None,
              )

            if not _is_text_content_type(response_content_type):
              mime = response_content_type.split(";", 1)[0].strip() or "unknown"
              return error_payload(
                f"Unsupported content type '{mime}'. Only HTML, text, Markdown, JSON, and XML pages can be read.",
                status_code=response_status,
                final_url=final_url,
                content_type=mime,
              )

            response_bytes, _ = _read_limited_response(response, MAX_RESPONSE_BYTES, deadline=deadline)
            break

      if retry_delay is not None:
        time.sleep(retry_delay)
        continue
  except ValueError as exc:
    return error_payload(str(exc), final_url=current_url)
  except httpx.TimeoutException:
    return error_payload(f"Request timed out after {int(timeout)} seconds.", final_url=current_url)
  except httpx.HTTPError as exc:
    return error_payload(f"Failed to fetch web page: {exc}", final_url=current_url)

  mime = response_content_type.split(";", 1)[0].strip().lower() or "text/plain"
  try:
    decoded_text = response_bytes.decode(response_encoding, errors="replace")
  except LookupError:
    decoded_text = response_bytes.decode("utf-8", errors="replace")

  title: str | None = None
  description: str | None = None

  if mime in {"text/html", "application/xhtml+xml"} or (
    mime == "text/plain" and "<html" in decoded_text[:512].lower()
  ):
    extracted = extract_html_content(decoded_text, final_url, output_format=fmt)
    title = extracted["title"]
    description = extracted["description"]
    extracted_content = extracted["content"]
  elif mime == "application/json" or mime.endswith("+json"):
    try:
      parsed_json = json.loads(decoded_text)
      extracted_content = json.dumps(parsed_json, indent=2, ensure_ascii=False)
    except json.JSONDecodeError:
      extracted_content = decoded_text.strip()
  else:
    extracted_content = _clean_rendered_text(decoded_text)

  sliced = _slice_content(extracted_content, resolved_start, resolved_max_length)
  return {
    "url": raw_url,
    "final_url": final_url,
    "status_code": response_status,
    "content_type": mime,
    "title": title,
    "description": description,
    "format": fmt,
    **sliced,
    "success": True,
    "error": None,
  }
