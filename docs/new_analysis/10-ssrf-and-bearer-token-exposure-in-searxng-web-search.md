# SSRF & Bearer Token Exposure via Arbitrary SearXNG Endpoint in `web_search.py`

- **Severity:** High
- **Category:** Server-Side Request Forgery (SSRF) / Credential Forwarding (CWE-918, CWE-200)
- **Affected Files:**
  - `backend/web_search.py` (lines 229–256)
  - `backend/llm_api.py` (lines 479–498)
  - `src/services/settings.service.ts` (lines 231–232)

---

## Summary

When the `searxng` web search provider is invoked via `POST /api/tools/search_web`, the backend accepts an arbitrary caller-supplied `endpoint` URL and makes an outbound HTTP `GET` request to `<endpoint>/search` with no IP/host/port restrictions, with environment proxies enabled (`trust_env=True`), and forwards any caller-supplied `Authorization: Bearer <token>` header.

---

## Root Cause

1. **Unrestricted Target Host & Port (`backend/web_search.py:229-239`):**
   - `_searxng_url()` only checks that `endpoint` is a syntactically valid `http://` or `https://` URL with a hostname and no embedded credentials/query/fragment.
   - It performs **zero** validation on the resolved IP address or port:
     - Cloud metadata and link-local addresses (`169.254.169.254`, `fe80::/10`), multicast, and unspecified (`0.0.0.0`) addresses are accepted.
     - Loopback addresses targeting LocalMind's own backend services (`127.0.0.1:5000`, `127.0.0.1:8000`, `127.0.0.1:11434`) or arbitrary local ports are accepted.
     - Arbitrary private LAN hosts and ports are accepted.
2. **Insecure `httpx.get()` Configuration (`backend/web_search.py:252`):**
   - `httpx.get(f"{endpoint}/search", params=params, headers=headers, timeout=REQUEST_TIMEOUT)` does not pass `follow_redirects=False` or `trust_env=False`, and does not pin DNS resolution.
   - If a configured SearXNG instance redirects, `Authorization: Bearer <token>` could be exposed or redirected to an unintended target (note `httpx` disables redirects by default, which helps, but `follow_redirects=False` and `trust_env=False` should be explicit).
3. **Unvalidated Endpoint Setting on Frontend (`src/services/settings.service.ts:231-232`):**
   - `webSearchSearxngEndpoint` accepts any arbitrary string without validating scheme or format.

---

## Security Impact

- **Internal Network & Localhost SSRF:** Any caller that can reach `POST /api/tools/search_web` (e.g., via XSS, misconfigured settings, or a malicious local process) can probe internal ports, hit cloud metadata endpoints, or issue requests against localhost services (`:5000`, `:8000`, `:11434`) and observe HTTP status codes and error messages.
- **Credential Exposure:** If `webSearchSearxngEndpoint` is pointed at an attacker-controlled or unintended HTTP endpoint (or MITM'd over plain `http://` to a remote host), the configured SearXNG bearer token is sent in cleartext.

---

## How to Fix

### 1. Restrict SearXNG Endpoints & Block Dangerous IPs/Ports (`backend/web_search.py`)
- Reuse the IP-validation and DNS-pinning helper recommended for `web_fetch.py`, with a narrow, intentional exception for local/self-hosted SearXNG:
  - Always block link-local (`169.254.0.0/16`, `fe80::/10`), multicast, unspecified (`0.0.0.0`, `::`), and reserved IP ranges.
  - When the resolved IP is loopback (`127.0.0.1`, `::1`), **reject LocalMind's own backend and Ollama ports** (e.g., `5000`, `8000`, `11434`, `3333`) or restrict loopback connections strictly to the managed SearXNG port (`8888`, or explicitly allowlisted user ports such as `8080`/`8888`).
  - For non-loopback hosts, require `https://` whenever a Bearer `api_key` is attached so tokens are never transmitted over plaintext HTTP on remote networks.
  - Pin the resolved IP on the outbound connection (no TOCTOU DNS rebinding).

### 2. Harden the HTTP Client Call
- Use `httpx.Client(follow_redirects=False, trust_env=False, timeout=REQUEST_TIMEOUT)` explicitly for `_search_searxng()` (and for all other providers in `web_search.py`).
- Enforce a maximum response body size (e.g., `2 MB`) before calling `response.json()` so a malicious or misconfigured endpoint cannot OOM the backend.

### 3. Validate `webSearchSearxngEndpoint` in Settings (`src/services/settings.service.ts`)
- Parse `webSearchSearxngEndpoint` with `new URL(...)`, requiring `protocol` in `['http:', 'https:']`, no username/password, and falling back to default if invalid.

---

## Verification & Tests

- Add tests in `backend/test_web_search.py` confirming `_search_searxng` rejects:
  - Cloud metadata/link-local IPs (`http://169.254.169.254`, `http://[fe80::1]`).
  - LocalMind's own ports (`http://127.0.0.1:5000`, `http://127.0.0.1:8000`, `http://127.0.0.1:11434`).
  - Plaintext `http://` remote endpoints when an `api_key` bearer token is supplied.
  - Redirect responses (`302`) without following them.
