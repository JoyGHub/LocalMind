from __future__ import annotations

from dataclasses import dataclass
import ipaddress
import socket
from typing import Callable, Iterable, Iterator
from urllib.parse import urlsplit

import httpcore
import httpx


_NAT64_WELL_KNOWN = ipaddress.IPv6Network("64:ff9b::/96")
_NAT64_LOCAL_USE = ipaddress.IPv6Network("64:ff9b:1::/48")
_CGNAT_V4 = ipaddress.IPv4Network("100.64.0.0/10")
_BENCHMARK_V4 = ipaddress.IPv4Network("198.18.0.0/15")

# LocalMind's own backend, frontend dev server, and Ollama default ports.
BLOCKED_LOCALMIND_PORTS = frozenset({3333, 5000, 8000, 11434})


@dataclass(frozen=True)
class ResolvedTarget:
  url: str
  scheme: str
  hostname: str
  port: int
  pinned_ip: str
  is_loopback: bool


def _iter_embedded_ips(
  ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> Iterator[ipaddress.IPv4Address | ipaddress.IPv6Address]:
  """Yield ip_obj and any embedded IPv4 addresses inside IPv6 transition mechanisms."""
  yield ip_obj
  if not isinstance(ip_obj, ipaddress.IPv6Address):
    return

  if ip_obj.ipv4_mapped is not None:
    yield ip_obj.ipv4_mapped
  if ip_obj.sixtofour is not None:
    yield ip_obj.sixtofour
  if ip_obj.teredo is not None:
    server_ip, client_ip = ip_obj.teredo
    yield server_ip
    yield client_ip
  if ip_obj in _NAT64_WELL_KNOWN:
    embedded = ipaddress.IPv4Address(int(ip_obj) & 0xFFFFFFFF)
    yield embedded


def is_disallowed_public_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
  """Return True if ip_obj (or any embedded IPv4 form) is not a globally routable public IP."""
  if isinstance(ip_obj, ipaddress.IPv6Address):
    if ip_obj in _NAT64_WELL_KNOWN or ip_obj in _NAT64_LOCAL_USE:
      return True

  for candidate in _iter_embedded_ips(ip_obj):
    if isinstance(candidate, ipaddress.IPv4Address):
      if candidate in _CGNAT_V4 or candidate in _BENCHMARK_V4:
        return True
    if (
      candidate.is_private
      or candidate.is_loopback
      or candidate.is_link_local
      or candidate.is_multicast
      or candidate.is_reserved
      or candidate.is_unspecified
      or not candidate.is_global
    ):
      return True
  return False


def is_always_disallowed_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
  """Return True for IPs that must never be contacted even for self-hosted services (e.g., SearXNG)."""
  if isinstance(ip_obj, ipaddress.IPv6Address):
    if ip_obj in _NAT64_WELL_KNOWN or ip_obj in _NAT64_LOCAL_USE:
      return True

  for candidate in _iter_embedded_ips(ip_obj):
    if (
      candidate.is_link_local
      or candidate.is_multicast
      or candidate.is_unspecified
      or candidate.is_reserved
    ):
      return True
  return False


def _is_loopback_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
  return any(candidate.is_loopback for candidate in _iter_embedded_ips(ip_obj))


def resolve_and_validate_url(
  raw_url: str,
  *,
  allow_private_lan: bool = False,
  allow_loopback: bool = False,
  blocked_loopback_ports: Iterable[int] = (),
  disallow_query_or_fragment: bool = False,
  resolve_fn: Callable[..., list] | None = None,
) -> ResolvedTarget:
  """Validate a URL and resolve/validate every DNS record, returning a pinned IP target."""
  if not isinstance(raw_url, str) or not raw_url.strip():
    raise ValueError("A non-empty URL is required.")

  url = raw_url.strip()
  try:
    parsed = urlsplit(url)
    port_opt = parsed.port
  except ValueError as exc:
    raise ValueError(f"Invalid URL: {exc}") from exc

  scheme = parsed.scheme.lower()
  if scheme not in {"http", "https"}:
    raise ValueError("Only http:// and https:// URLs are supported.")

  if parsed.username is not None or parsed.password is not None:
    raise ValueError("URLs with embedded credentials are not supported.")

  if disallow_query_or_fragment and (parsed.query or parsed.fragment):
    raise ValueError("URL must not include a query string or fragment.")

  hostname = (parsed.hostname or "").strip().rstrip(".").lower()
  if not hostname:
    raise ValueError("URL must include a valid hostname.")

  port = port_opt or (443 if scheme == "https" else 80)
  blocked_ports = frozenset(blocked_loopback_ports)

  if not allow_loopback:
    if hostname == "localhost" or hostname.endswith(".localhost") or hostname.endswith(".local"):
      raise ValueError("Fetching local or private network URLs is not allowed.")

  def _validate_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    is_loop = _is_loopback_ip(ip_obj)
    if not allow_private_lan and not allow_loopback:
      if is_disallowed_public_ip(ip_obj):
        raise ValueError("Fetching local or private network addresses is not allowed.")
      return False

    if is_always_disallowed_ip(ip_obj):
      raise ValueError("Target IP address is not allowed (link-local, metadata, multicast, or reserved).")

    if is_loop:
      if not allow_loopback:
        raise ValueError("Loopback addresses are not allowed.")
      if port in blocked_ports:
        raise ValueError(f"Connecting to local port {port} is not allowed.")
      return True

    if not allow_private_lan and is_disallowed_public_ip(ip_obj):
      raise ValueError("Private network addresses are not allowed.")
    return False

  try:
    ip_literal = ipaddress.ip_address(hostname)
  except ValueError:
    ip_literal = None

  if ip_literal is not None:
    is_loop = _validate_ip(ip_literal)
    return ResolvedTarget(
      url=url,
      scheme=scheme,
      hostname=hostname,
      port=port,
      pinned_ip=str(ip_literal),
      is_loopback=is_loop,
    )

  resolver = resolve_fn or socket.getaddrinfo
  try:
    addr_info = resolver(hostname, port, type=socket.SOCK_STREAM)
  except socket.gaierror as exc:
    raise ValueError(f"Could not resolve hostname '{hostname}': {exc}") from exc

  if not addr_info:
    raise ValueError(f"Could not resolve hostname '{hostname}'.")

  validated_ips: list[tuple[ipaddress.IPv4Address | ipaddress.IPv6Address, bool]] = []
  for info in addr_info:
    if not isinstance(info, (tuple, list)) or len(info) < 5:
      raise ValueError("Resolved IP address could not be validated.")
    sockaddr = info[4]
    if not sockaddr or not isinstance(sockaddr[0], str) or not sockaddr[0].strip():
      raise ValueError("Resolved IP address could not be validated.")
    resolved_ip_raw = sockaddr[0].split("%", 1)[0]
    try:
      resolved_ip = ipaddress.ip_address(resolved_ip_raw)
    except ValueError as exc:
      raise ValueError("Resolved IP address could not be validated.") from exc
    is_loop = _validate_ip(resolved_ip)
    validated_ips.append((resolved_ip, is_loop))

  if not validated_ips:
    raise ValueError(f"Could not resolve hostname '{hostname}'.")

  pinned_ip_obj, pinned_is_loopback = validated_ips[0]
  return ResolvedTarget(
    url=url,
    scheme=scheme,
    hostname=hostname,
    port=port,
    pinned_ip=str(pinned_ip_obj),
    is_loopback=pinned_is_loopback,
  )


class PinnedDNSBackend(httpcore.SyncBackend):
  """httpcore backend that always connects TCP sockets to a pre-validated IP address."""

  def __init__(self, pinned_ip: str, expected_host: str | None = None) -> None:
    super().__init__()
    self.pinned_ip = pinned_ip
    self.expected_host = (expected_host or "").strip().rstrip(".").lower()

  def connect_tcp(
    self,
    host: str,
    port: int,
    timeout: float | None = None,
    local_address: str | None = None,
    socket_options=None,
  ):
    normalized_host = (host or "").strip().rstrip(".").lower()
    if self.expected_host and normalized_host != self.expected_host:
      raise ValueError(f"Refused connection to unexpected host '{host}' (expected '{self.expected_host}').")
    return super().connect_tcp(
      self.pinned_ip,
      port,
      timeout=timeout,
      local_address=local_address,
      socket_options=socket_options,
    )


class PinnedIPTransport(httpx.HTTPTransport):
  """httpx transport pinned to a pre-validated IP while preserving TLS SNI and hostname verification."""

  def __init__(
    self,
    pinned_ip: str,
    expected_host: str | None = None,
    verify: bool = True,
  ) -> None:
    super().__init__(verify=verify, trust_env=False)
    self.pinned_ip = pinned_ip
    self.expected_host = (expected_host or "").strip().rstrip(".").lower()
    self._network_backend = PinnedDNSBackend(pinned_ip=pinned_ip, expected_host=self.expected_host)
    old_pool = self._pool
    ssl_context = getattr(old_pool, "_ssl_context", None)
    self._pool = httpcore.ConnectionPool(
      ssl_context=ssl_context,
      max_connections=10,
      max_keepalive_connections=2,
      http1=True,
      http2=False,
      network_backend=self._network_backend,
    )
    old_pool.close()
