# DNS Rebinding (TOCTOU), Fail-Open IP Checks & Proxy-Bypass SSRF in `web_fetch.py`

- **Severity:** High
- **Category:** Server-Side Request Forgery (SSRF) / Time-of-Check to Time-of-Use (CWE-918, CWE-367)
- **Affected Files:**
  - `backend/web_fetch.py` (lines 122–184, 650–709)
  - `backend/llm_api.py` (lines 454–477)

---

## Summary

Although `backend/web_fetch.py` attempts to block SSRF by validating resolved IP addresses in `_validate_public_url()`, four flaws allow the protection to be bypassed: a TOCTOU DNS rebinding window between validation and connection, a fail-open `ValueError` handler on resolved IPs, inherited environment proxy settings (`trust_env=True`), and incomplete IPv6 transition-address checks.

---

## Root Cause

1. **TOCTOU DNS Rebinding (`backend/web_fetch.py:167-184, 667`):**
   - `_validate_public_url()` resolves the hostname via `socket.getaddrinfo()`, checks each returned IP, and returns only the original **URL string** (discarding the validated IP).
   - Moments later, `client.stream("GET", current_url, ...)` performs a **second, independent DNS resolution**.
   - An attacker controlling a domain with a 0-second TTL can return a benign public IP on the first lookup (passing `_validate_public_url`) and return `127.0.0.1` or `169.254.169.254` on the second lookup (`httpx` connects directly to the internal target).
2. **Fail-Open IP Parsing (`backend/web_fetch.py:176-180`):**
   - When iterating `addr_info`, if `ipaddress.ip_address(resolved_ip_raw)` raises `ValueError`, the code executes `continue` (silently skipping validation) instead of failing closed.
3. **Proxy Bypass via `trust_env=True` (`backend/web_fetch.py:660`):**
   - `httpx.Client(follow_redirects=False, timeout=timeout)` leaves `trust_env=True` (the default). If `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` is set in the environment, `httpx` routes the request through the proxy, which performs its own DNS resolution and can reach internal hosts or bypass local IP checks.
4. **Incomplete IPv6 Transition/Embedding Checks (`backend/web_fetch.py:122-133`):**
   - `_is_disallowed_ip()` unwraps `ip_obj.ipv4_mapped`, but does not unwrap `ip_obj.sixtofour` (`2002::/16`), `ip_obj.teredo` (`2001:0000::/32`), or NAT64 (`64:ff9b::/96` and `64:ff9b:1::/48`) embedded IPv4 addresses.

---

## Security Impact

- **Internal Localhost & LAN Reconnaissance / Data Access:** An attacker (via prompt injection steering the LLM to call `fetch_web_page`, or via cross-origin/local access to `/api/tools/fetch_web_page`) can force the LocalMind backend to fetch internal services running on `127.0.0.1` (e.g., Ollama on `:11434`, FastAPI on `:8000`, SearXNG on `:8888`, local dev databases/dashboards) or private RFC 1918 LAN devices, and return the extracted page content straight into the chat response.
- **Cloud Metadata Access:** If LocalMind runs on a cloud VM or workstation with cloud metadata routing, DNS rebinding or proxy bypass can reach link-local metadata endpoints (`169.254.169.254`).

---

## How to Fix

### 1. Pin DNS Resolution to the Validated IP (Eliminate TOCTOU)
- Change `_validate_public_url()` to return a validated tuple `(normalized_url, hostname, port, pinned_ip_str)` after verifying that **all** resolved A/AAAA records are public (or picking a validated IP and connecting exclusively to that IP).
- Enforce the pinned IP inside `httpx` using one of two clean approaches:
  - **Custom `httpcore.SyncBackend` / `httpx.HTTPTransport`:** Override `connect_tcp(host, port, ...)` so the socket always connects to `pinned_ip_str` while preserving `hostname` for TLS SNI and certificate hostname verification (`server_hostname=hostname`).
  - **Or IP-pinned request URL:** Replace the URL host with `pinned_ip_str` (bracketed for IPv6), set `Host: <original-host>` explicitly, and pass `extensions={"sni_hostname": hostname}` so TLS validates the certificate against `hostname`.
- Apply the same pinned validation on **every** redirect hop.

### 2. Fail Closed & Disable Environment Proxies
- In `_validate_public_url()`, replace the `except ValueError: continue` block with `raise ValueError("Resolved IP address could not be validated.")` and reject empty/unparseable `sockaddr` entries.
- Pass `trust_env=False` to `httpx.Client(follow_redirects=False, timeout=timeout, trust_env=False)`.

### 3. Harden `_is_disallowed_ip()` for All IPv6 Embedded Forms
- Extend `_is_disallowed_ip()` to:
  - Unwrap and recursively check `ip_obj.ipv4_mapped`, `ip_obj.sixtofour`, and both addresses in `ip_obj.teredo` (server & client).
  - Explicitly block NAT64 prefixes (`ipaddress.IPv6Network("64:ff9b::/96")` and `ipaddress.IPv6Network("64:ff9b:1::/48")`), CGNAT (`100.64.0.0/10`), and carrier/benchmark ranges not already covered by `not ip_obj.is_global`.

---

## Verification & Tests

- Add unit tests in `backend/test_web_fetch.py` verifying:
  - Changing `socket.getaddrinfo` results between the first call and a hypothetical second call cannot cause `httpx` to connect to `127.0.0.1` (asserting the transport connects directly to the validated pinned IP).
  - Unparseable `sockaddr` values raise `ValueError` (fail closed).
  - `httpx.Client` is instantiated with `trust_env=False`.
  - `64:ff9b::127.0.0.1`, `2002:7f00:0001::`, Teredo addresses, and `::ffff:127.0.0.1` are all rejected.
