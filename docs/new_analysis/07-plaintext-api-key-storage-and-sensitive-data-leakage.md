# Plaintext API Key Storage, Query-String Secret Exposure & Sensitive Data Leakage

- **Severity:** High
- **Category:** Unprotected Storage of Credentials / Sensitive Information in URL / Unauthorized Third-Party Data Exfiltration (CWE-522, CWE-598, CWE-200)
- **Affected Files:**
  - `src/services/settings.service.ts` (lines 61–84, 285, 329)
  - `backend/reverse_image_search.py` (lines 277–293, 381–396, 421–428)
  - `src/services/tools/reverse-image-search.tool.ts` (lines 103–228)
  - `backend/files/readers.py` (lines 1005–1064) vs `backend/files/inspector.py` (lines 926–965)
  - `backend/searxng/installer.py` (lines 118–132)
  - `src/services/ollama.service.ts` (lines 52–57) & `src/services/chat.service.ts` (lines 206–227, 296–300)

---

## Summary

Multiple high-value secrets and sensitive user data paths lack adequate protection: all external API keys are stored in plaintext in browser `localStorage`, SerpApi keys are transmitted in HTTP query strings, `.env`/`.ini` secret redaction in `inspect_file` is completely bypassed by `read_document`, SearXNG's secret key is written without restricted file permissions, and the LLM can autonomously upload private local user images to third-party servers via `reverse_image_search` without per-call consent.

---

## Root Cause

1. **Plaintext API Keys in `localStorage` (`src/services/settings.service.ts:61-84, 329`):**
   - `ollamaCloudApiKey`, `serpapiApiKey`, and all `webSearchApiKeys` (`tavily`, `brave`, `serper`, `searxng`) are serialized together in plaintext JSON under `localStorage['localmind_user_settings']`.
   - Any XSS (see `03-stored-xss-in-markdown-rendering-escalates-to-rce.md`), malicious browser extension, or local script reading browser storage immediately harvests every paid API key.
   - Because `settings.service.ts` persists the entire `settingsState` object into `localStorage`, secrets are also bundled with ordinary UI settings (theme, font, accent color) read synchronously by inline boot scripts (`src/index.html:12`).
2. **API Key Transmitted in URL Query Parameters (`backend/reverse_image_search.py:381-396, 421-428`):**
   - `search_image_with_serpapi()` sends `params={"api_key": api_key, ...}` on `GET https://serpapi.com/search.json`, and `get_serpapi_account()` sends `params={"api_key": api_key}` on `GET https://serpapi.com/account.json`.
   - Query-string secrets are routinely captured in proxy access logs, HTTP middleware traces, crash reports, and upstream server logs.
3. **Autonomous Third-Party Image Upload Without Per-Call Consent (`src/services/tools/reverse-image-search.tool.ts`, `backend/reverse_image_search.py:277-293`):**
   - Once SerpApi is enabled in Settings, any tool-capable model can call `reverse_image_search` on any uploaded or generated image in the conversation, uploading the user's private image bytes to `https://serpapi.com/image` (and Google Lens) with zero per-call user confirmation.
   - Combined with indirect prompt injection, untrusted text can silently exfiltrate private user photos attached to a chat.
4. **Inconsistent Secret Redaction Between `inspect_file` and `read_document` (`backend/files/inspector.py:926-965` vs `backend/files/readers.py:1005-1064`):**
   - `attachment.service.ts:40` and `inspector.py:926-965` intentionally avoid exposing raw `.env` and `.ini` secret values (`valuesRedacted: True`).
   - However, `readers.py:read_document()` does **not** check for `.env` or `.ini` and returns the raw plaintext contents of uploaded `.env`/`.ini` files verbatim to the LLM—including when the active chat model is a **cloud model** (`ollama.com`), sending local credentials off-device.
5. **World-Readable SearXNG Secret Key (`backend/searxng/installer.py:118-132`):**
   - `SETTINGS_PATH.write_text(...)` writes the generated `secret_key` with default umask permissions rather than `0o600` on POSIX systems.
6. **Cloud Model Data Boundary Exposure (`src/services/chat.service.ts:206-227`):**
   - When switching to an Ollama Cloud model, local saved memories (via `get_all_memories` / `search_memories`), project sources, and uploaded files are sent to remote cloud inference endpoints without a clear opt-in guard or secret-redaction check.

---

## Security Impact

- **Credential Theft & Financial Abuse:** Compromise of `localStorage` exposes all paid API keys (`ollamaCloudApiKey`, `serpapiApiKey`, Tavily/Brave/Serper keys) at once, allowing attackers to drain account credits or incur billing charges.
- **Private Media & Secret Exfiltration:** A prompt-injected LLM or cloud model session can upload private user images to external SerpApi/Google servers or transmit `.env` secrets and personal memories to remote cloud APIs.
- **Log & Local Multi-User Exposure:** Query-string API keys and world-readable `settings.yml` files risk accidental disclosure through logs or shared-host access.

---

## How to Fix

### 1. Move API Keys Out of `localStorage` into OS Keyring / Protected Backend Storage
- Store secrets (`ollamaCloudApiKey`, `serpapiApiKey`, `webSearchApiKeys`) server-side in the OS credential store via Python `keyring` (Windows Credential Manager, macOS Keychain, Linux Secret Service) or an encrypted local secrets file with `0o600` permissions, rather than browser `localStorage`.
- Never return raw API keys back to the frontend—expose only masked status (`{ configured: true, last4: "ab12" }`) in settings APIs, and let the backend attach credentials to outbound requests itself.
- If any key must remain client-side temporarily, never store it in the same `localStorage` blob read by `src/index.html`, and pair it with strict XSS elimination (finding `03`).

### 2. Minimize Query-String Secret Exposure & Suppress Sensitive Logging
- Where the upstream API supports header-based authentication (e.g., `Authorization: Bearer` or custom auth headers), always pass keys in headers instead of URL query strings.
- If SerpApi requires `api_key` in query params for `GET` endpoints, ensure `httpx` / `httpcore` debug logging is explicitly suppressed or redacts `api_key=...` across all log handlers and exception messages (verify `httpx.RequestError` never leaks full URLs containing `api_key`).

### 3. Enforce Consent Before External Data/Image Uploads
- Require explicit user confirmation (via a confirmation card) before `reverse_image_search` uploads any local user image to SerpApi/Google Lens—or at minimum whenever the image was not explicitly named by the user in the latest turn.
- Add a clear privacy guard / setting when using **Ollama Cloud** models (e.g., option to disable memory tools, `get_system_info`, and file-reading tools on cloud models, plus a visible indicator that data leaves the device).

### 4. Enforce Consistent `.env` / `.ini` Secret Protection in `read_document` & `search_document`
- Apply the same value-redaction logic from `inspector.py` to `readers.py:read_document()` and `readers.py:extract_searchable_units()` for `.env` and `.ini` files by default (returning key names with `[REDACTED]` values unless the user explicitly enables reading secret values).

### 5. Restrict File Permissions on Local Secret Files
- In `backend/searxng/installer.py:_write_config_and_metadata()`, write `settings.yml` using `os.open(..., os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)` (or `os.chmod(SETTINGS_PATH, 0o600)` on POSIX) so `secret_key` is owner-readable only.

---

## Verification & Tests

- Verify `localStorage['localmind_user_settings']` contains zero raw API keys after migrating secrets to backend keyring storage.
- Add backend tests verifying `read_document` and `search_document` redact values in `.env` files by default and do not return raw secrets.
- Add tests confirming `reverse_image_search` error paths never include raw `api_key` strings and that frontend prompts for consent before uploading local images externally.
- On POSIX CI, assert `modules/searxng/settings.yml` mode is `0o600`.
