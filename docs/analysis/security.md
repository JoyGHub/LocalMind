# LocalMind — Security Analysis

This document catalogs security vulnerabilities and privacy gaps identified across LocalMind's frontend (`src/`), Flask API (`backend/llm_api.py` and blueprints), and FastAPI speech service (`backend/tts_api.py`). Every finding includes exact file paths, line numbers, attack vectors, concrete remediation steps, and test recommendations so another agent can implement the fix directly.

---

## Table of Contents

1. [Critical Vulnerabilities](#1-critical-vulnerabilities)
2. [High-Severity Vulnerabilities](#2-high-severity-vulnerabilities)
3. [Medium-Severity Vulnerabilities](#3-medium-severity-vulnerabilities)
4. [Low-Severity & Privacy Hygiene](#4-low-severity--privacy-hygiene)

---

## 1. Critical Vulnerabilities

### SEC-01: Stored XSS via Unsanitized Markdown & Code Block Rendering (Escalates to Local RCE)
- **Area:** Frontend (`src/services/markdown.service.ts`, `src/components/localmind-message/localmind-message.tsx`)
- **Locations:**
  - `src/services/markdown.service.ts:36-45` (`mathExtension.renderer`)
  - `src/services/markdown.service.ts:51-74` (`renderer.code`)
  - `src/services/markdown.service.ts:82-85` (`MarkdownService.render`)
  - `src/components/localmind-message/localmind-message.tsx:445` (`innerHTML={MarkdownService.render(part.content)}`)
- **Root Cause:**
  1. `MarkdownService.render()` returns raw `marked.parse(markdown).toString()` with **no HTML sanitization** (even though `dompurify` `^3.4.16` is already installed in `package.json`). `marked` v18 passes raw HTML (`<img src=x onerror=...>`, `<svg onload=...>`, `<iframe srcdoc=...>`) and `javascript:` links straight into `innerHTML`.
  2. In `renderer.code`:
     - `language` and `fileExt` are interpolated unescaped into `<span class="language-tag">${language}</span>`, `extension="${fileExt}"`, and `<code class="hljs ${language}">`. A fenced code block like ```` ```"><img src=x onerror=alert(1)> ```` breaks out of the attribute.
     - `text.replace(/"/g, '&quot;')` (line 69) does not escape `&`, `<`, `>`, or `'`.
     - If `hljs.highlight` / `hljs.highlightAuto` throws, `highlighted` falls back to raw unescaped `text` inside `<code>${highlighted}</code>`.
  3. In `mathExtension.renderer`, the `catch` block returns raw unescaped `token.raw`.
- **Attack Scenario:** A prompt-injected webpage fetched via `fetch_web_page`, a malicious project source, or LLM output emits an XSS payload. Because JavaScript running in LocalMind's origin (`http://localhost:3333`) passes local-origin checks on `http://localhost:5000/api/tools/execute_code` and can read `localStorage` (`localmind_user_settings`), **XSS escalates directly to arbitrary local Python/Node code execution (RCE) and API key theft**.
- **How to Fix:**
  1. Add an `escapeHtml(value: string)` helper in `src/services/markdown.service.ts` escaping `&`, `<`, `>`, `"`, and `'`. Use it for `language`, `fileExt`, `value` in `<sl-copy-button>`, fallback `highlighted` text, and `token.raw` in `mathExtension.renderer`.
  2. Sanitize the final HTML in `MarkdownService.render()` with `DOMPurify.sanitize(html, { ... })`:
     - Allow only the required custom web components (`localmind-code-download`, `sl-copy-button`) and KaTeX MathML tags/attributes via `ADD_TAGS` / `ADD_ATTR`.
     - Explicitly forbid `script`, `iframe`, `object`, `embed`, `form`, `style`.
     - Add a `DOMPurify.addHook('afterSanitizeAttributes', ...)` hook that enforces `href` schemes in `{http:, https:, mailto:}` and sets `target="_blank"` and `rel="noopener noreferrer"` on all `<a>` elements.
  3. Remove the system prompt instruction in `src/constants/prompts.ts:8` asking the LLM to output raw HTML link attributes.
- **Verification:** Add unit tests in `src/services/markdown.service.spec.ts` verifying `<img src=x onerror=...>`, `<svg onload=...>`, `[x](javascript:alert(1))`, and malicious code fence languages are neutralized while KaTeX, syntax highlighting, `<sl-copy-button>`, and `<localmind-code-download>` still render properly.

---

### SEC-02: Command Injection, Arbitrary File/UNC Launch & Existence Oracle in `/api/open-explorer`
- **Area:** Backend (`backend/llm_api.py`)
- **Location:** `backend/llm_api.py:372-384` (`open_explorer`)
- **Root Cause:**
  1. `subprocess.Popen(f'explorer /select,"{file_path}"')` (line 380) interpolates untrusted `file_path` into a command string without escaping, enabling argument/command injection.
  2. `os.path.exists(file_path)` (line 377) accepts any local path or Windows UNC path (`\\attacker\share\file`), acting as a filesystem-existence oracle and triggering outbound SMB connections (leaking Windows NTLM hashes).
  3. The endpoint has **no `Origin` check** and `CORS(app)` is wildcard `*`, so any website the user visits can trigger it.
  4. `data = request.json` (line 374) crashes on non-JSON or non-dict payloads.
- **How to Fix:**
  1. Enforce centralized local-origin validation (see SEC-03).
  2. Parse JSON via `request.get_json(silent=True)` and verify `isinstance(data, dict)` and `isinstance(file_path, str)`.
  3. Reject UNC paths (`file_path.startswith("\\\\")` or `file_path.startswith("//")`). Resolve `target = Path(file_path).resolve()` and verify `target.is_relative_to(root.resolve())` against an explicit allowlist of LocalMind directories (`generated_images`, `uploads`, `data`, `models`).
  4. Pass an argv list with `shell=False`: `subprocess.Popen(["explorer.exe", f"/select,{target}"])` on Windows (`open -R` on macOS, `xdg-open` on Linux).
- **Verification:** Add backend unittest cases rejecting UNC paths, paths outside LocalMind directories, quote injection strings, and cross-origin requests.

---

### SEC-03: Wildcard CORS & Missing Local-Origin Checks on 25+ Mutating/Destructive Routes
- **Area:** Backend (`backend/llm_api.py`, `backend/tts_api.py`, `backend/image_gen/routes.py`, `backend/upscaler/routes.py`, `backend/tts/routes.py`)
- **Locations:**
  - `backend/llm_api.py:42` (`CORS(app)`) and unprotected routes at lines `184` (`/api/chat`), `205` (`/api/tools/search_nearby_places`), `225` (`/api/tools/search_place_by_query`), `296` (`/api/models`), `322` (`/api/models/pull`), `344` (`DELETE /api/models`), `358` (`/api/show`), `372` (`/api/open-explorer`).
  - `backend/tts_api.py:33-39` (`CORSMiddleware` with `allow_origins=["*"]` + `allow_credentials=True` — Starlette reflects **any** `Origin` with `Allow-Credentials: true`) and all routes at lines `128-248`.
  - `backend/image_gen/routes.py`: Missing origin checks on `POST /generate`, `POST /generate/cancel`, `POST /storage`, `POST /storage/move`, `POST /install`, `DELETE /install`, `DELETE /models`, `POST /models/<id>/download`, `DELETE /models/<id>` (only image delete routes check origin).
  - `backend/upscaler/routes.py`: Missing origin checks on `POST /install`, `DELETE /install`, `POST /models/<id>/download`, `DELETE /models/<id>`, `POST /upload`, `POST /run`, `POST /run/cancel`.
  - `backend/tts/routes.py`: Missing origin checks on `POST /voices/{id}/download` and `DELETE /voices/{id}`.
- **Attack Scenario:** Any malicious webpage open in the user's browser can silently call `http://localhost:5000` and `http://localhost:8000` to delete Ollama/Whisper/SD/Upscaler/TTS models, fill disk with multi-GB downloads, move storage directories, unload VRAM, or run inference.
- **How to Fix:**
  1. Create a shared `backend/http_security.py` module defining:
     - Allowed local origin regex: `r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$"`.
     - Strict `is_allowed_local_request(headers)` checking:
       - If `Origin` is present: `urlsplit(origin).scheme in {"http", "https"}` and `hostname in {"localhost", "127.0.0.1", "::1"}`.
       - If `Sec-Fetch-Site` is present: reject `"cross-site"`.
       - If `Origin` is absent and `Referer` is present: validate `Referer` host/scheme similarly.
  2. Configure `CORS(app, origins=LOCAL_ORIGIN_REGEX, supports_credentials=False)` in `llm_api.py`, and `CORSMiddleware(allow_origin_regex=LOCAL_ORIGIN_REGEX, allow_credentials=False, ...)` in `tts_api.py`.
  3. Register a centralized `@app.before_request` hook in `llm_api.py` and an HTTP middleware in `tts_api.py` that rejects disallowed cross-origin requests with HTTP `403` across **all** blueprints/routes (removing the duplicated inline origin checks).

---

## 2. High-Severity Vulnerabilities

### SEC-04: DNS Rebinding (TOCTOU) & Proxy-Bypass SSRF in `web_fetch.py`
- **Area:** Backend (`backend/web_fetch.py`)
- **Location:** `backend/web_fetch.py:122-184, 650-709` (`_is_disallowed_ip`, `_validate_public_url`, `fetch_web_page`)
- **Root Cause:**
  1. `_validate_public_url()` resolves DNS via `socket.getaddrinfo()` (line 167), checks the IPs, and returns the original URL. `client.stream("GET", current_url)` (line 667) then performs a **second DNS lookup**, allowing a 0-TTL DNS rebinding attack to resolve to `127.0.0.1` or `169.254.169.254`.
  2. Lines 176–180 catch `ValueError` on `ipaddress.ip_address(...)` and `continue` (fail-open).
  3. `httpx.Client(...)` (line 660) defaults to `trust_env=True`, honoring `HTTP_PROXY`/`HTTPS_PROXY` and bypassing local DNS validation.
  4. `_is_disallowed_ip()` handles `ipv4_mapped` but not `sixtofour`, `teredo`, or NAT64 (`64:ff9b::/96`).
- **How to Fix:**
  1. Return `(url, pinned_ip)` from `_validate_public_url()` and pin `httpx` to `pinned_ip` (via a custom `httpcore.NetworkBackend` or pinned-IP URL + `Host` header + `extensions={"sni_hostname": hostname}` for TLS).
  2. Fail closed (`raise ValueError(...)`) on unparseable resolved IPs.
  3. Pass `trust_env=False` to `httpx.Client(...)`.
  4. Reject `sixtofour`, `teredo` inner IPv4 addresses if disallowed, and `64:ff9b::/96`.

---

### SEC-05: SSRF via Arbitrary SearXNG Endpoint in `web_search.py`
- **Area:** Backend (`backend/web_search.py`)
- **Location:** `backend/web_search.py:229-256` (`_searxng_url`, `_search_searxng`)
- **Root Cause:** `_searxng_url()` allows any `http`/`https` host, including cloud metadata (`169.254.169.254`), link-local/multicast IPs, or LocalMind's own backend ports (`127.0.0.1:5000`, `8000`, `11434`), and forwards caller-supplied `Authorization: Bearer` headers.
- **How to Fix:**
  1. Resolve the hostname and block link-local, multicast, unspecified, and reserved IPs.
  2. For loopback hosts, reject LocalMind's own backend ports (`5000`, `8000`) or restrict to the configured SearXNG port.
  3. Pass `follow_redirects=False` and `trust_env=False` to `httpx.get(...)`.

---

### SEC-06: Glob-Injection Arbitrary File Deletion in `image_gen/model_manager.py`
- **Area:** Backend (`backend/image_gen/model_manager.py`)
- **Location:** `backend/image_gen/model_manager.py:165-177` (`delete_model`)
- **Root Cause:** For `model_id` starting with `"custom:"`, `filename = model_id[len("custom:"):]...` is passed directly to `models_dir.rglob(filename)` (line 172). Passing `DELETE /api/image-gen/models/custom:*` or `custom:*.safetensors` matches and deletes arbitrary files in `models_dir`.
- **How to Fix:** Validate `re.fullmatch(r"[A-Za-z0-9._-]+", filename)` and `Path(filename).suffix.lower() in MODEL_EXTENSIONS`, and replace `models_dir.rglob(filename)` with iterating `models_dir.rglob("*")` checking exact equality `candidate.name == filename`.

---

### SEC-07: Windows Drive-Prefix Path Escape in `tts/catalog.py`
- **Area:** Backend (`backend/tts/catalog.py`, `backend/tts/voice_manager.py`)
- **Location:** `backend/tts/catalog.py:209-231` (`resolve_voice_model_path`), `backend/tts/voice_manager.py:182` (`delete_voice`)
- **Root Cause:** Line 215 only checks `"/" not in cleaned and "\\" not in cleaned and ".." not in cleaned`. On Windows, `Path("C:/.../models/tts") / "D:evil.onnx"` evaluates to `Path("D:evil.onnx")`, escaping `MODELS_DIR` and loading an arbitrary `.onnx` file from another drive.
- **How to Fix:** Enforce `re.fullmatch(r"[A-Za-z0-9._-]+", cleaned)` in both `resolve_voice_model_path()` and `delete_voice()`, and assert `resolved_path.parent == MODELS_DIR.resolve()` (and `DEFAULT_MODEL_DIR.resolve()`).

---

### SEC-08: Arbitrary Filesystem Path Selection on Linux/macOS in `image_gen/storage.py`
- **Area:** Backend (`backend/image_gen/storage.py`)
- **Location:** `backend/image_gen/storage.py:46-50, 507-537` (`_normalize_drive_id`, `set_storage_drive`)
- **Root Cause:** On non-Windows OSes, `_normalize_drive_id` accepts any absolute path, allowing `set_storage_drive` / `move_storage` to write/move files into `<arbitrary_path>/LocalMind/image-gen`.
- **How to Fix:** Restrict `drive_id` on non-Windows platforms to the discovered mount roots returned by `list_drives()` (or `PROJECT_ROOT`).

---

### SEC-09: Arbitrary Hugging Face Repo Download / Local Path Loading in `whisper_stt.py`
- **Area:** Backend (`backend/whisper_stt.py`, `backend/tts_api.py`)
- **Location:** `backend/whisper_stt.py:150-154, 247-313, 324-374` (`load_model`, `preload`, `transcribe_file`)
- **Root Cause:** Unlike `download_model_by_id()` and `delete_model_by_id()`, `load_model()` does not validate `req_model in _MODELS_BY_ID`. Passing `model="arbitrary/repo"` or a local path to `/api/transcribe` or `/api/transcribe/preload` causes `WhisperModel(...)` to download arbitrary Hugging Face repos or load arbitrary local directories.
- **How to Fix:** Validate `req_model` against `_MODELS_BY_ID` (plus `DEFAULT_WHISPER_MODEL` env override) inside `load_model()`, raising `ValueError`, and map `ValueError` to HTTP `400` in `tts_api.py`.

---

### SEC-10: Host Environment Secret Leakage in `code_execution.py`
- **Area:** Backend (`backend/code_execution.py`)
- **Location:** `backend/code_execution.py:196-206` (`_execution_env`)
- **Root Cause:** `env = os.environ.copy()` exposes every host environment variable—including `OLLAMA_API_KEY`, cloud credentials, and proxy secrets—to LLM-generated Python/JavaScript code.
- **How to Fix:** Construct a minimal allowlisted environment dict (`PATH`, `SYSTEMROOT`/`WINDIR`/`COMSPEC`/`PATHEXT` on Windows, `HOME`/`TMP`/`TEMP` pointed at the execution temp dir, `LANG`/`LC_ALL`, UTF-8/color flags) instead of copying `os.environ`.

---

### SEC-11: Unsanitized Mermaid SVG Assigned to `innerHTML`
- **Area:** Frontend (`src/services/diagram.service.ts`, `src/components/localmind-fullscreen-diagram/localmind-fullscreen-diagram.tsx`, `src/components/localmind-message/localmind-message.tsx`)
- **Location:** `src/services/diagram.service.ts:29-33`, `localmind-fullscreen-diagram.tsx:38`, `localmind-message.tsx:189`
- **Root Cause:** Mermaid `10.9.3` SVG output is injected directly into `innerHTML` without defense-in-depth DOMPurify sanitization, and `localmind-fullscreen-diagram` renders any `svg` prop directly.
- **How to Fix:** Sanitize SVGs via `DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ['script'] })` in both `renderDiagram()` and `localmind-fullscreen-diagram.tsx`.

---

### SEC-12: Overly Broad External URL Acceptance in `generate-image.tool.ts`
- **Area:** Frontend (`src/services/tools/generate-image.tool.ts`)
- **Location:** `src/services/tools/generate-image.tool.ts:15-22` (`isDirectImagePayload`)
- **Root Cause:** Regex `/^https?:\/\/.+\/api\/image-gen\/images\/[^/]+$/i` matches **any** external host containing that path, not just local backend origins.
- **How to Fix:** Replace the URL regex with `Boolean(normalizeLocalServerImagePath(trimmed))` from `src/utils/conversation-images.ts` (keeping `trimmed.startsWith('data:image/')`).

---

## 3. Medium-Severity Vulnerabilities

### SEC-13: Prompt Injection Boundary Gaps (Project Sources, Uploaded Files, & Fetched Web Content)
- **Locations:**
  - `src/services/chat.service.ts:130-149` (`projectSourceMessage`): Unescaped `</project_sources>` in a project source breaks out of the XML boundary.
  - `src/services/chat.service.ts:190-192` & `src/services/attachment.service.ts:20`: Uploaded file text (`msg.hiddenContext`) is concatenated directly into user prompts without untrusted-data delimiters.
  - `src/services/tools/fetch-web-page.tool.ts:122-125` & `src/services/tools/search-web.tool.ts:52-59`: Web content is returned raw without untrusted-data framing.
- **How to Fix:** Escape closing delimiter tags (or use a per-request nonce tag) for project sources, and wrap `hiddenContext`, `fetch_web_page`, and `search_web` outputs in explicit untrusted-data blocks with a system reminder to treat them as data, not instructions.

### SEC-14: Unbounded Uploads, Decompression Bombs, & Uncapped Generation Parameters
- **Locations & Fixes:**
  1. `backend/tts_api.py:145-182` (`transcribe_audio`): `await file.read()` buffers unbounded bytes in RAM and accepts arbitrary `file.filename` suffixes. **Fix:** Stream in 64 KB chunks up to `50 MB` (returning HTTP `413` if exceeded) and allowlist audio extensions (`{".wav", ".mp3", ".m4a", ".ogg", ".opus", ".flac", ".webm", ".mp4"}`).
  2. `backend/upscaler/routes.py:207-209` (`upload_route`): `uploaded.read()` buffers unbounded multipart uploads before checking `MAX_INPUT_IMAGE_BYTES`. **Fix:** Read at most `MAX_INPUT_IMAGE_BYTES + 1` bytes.
  3. `backend/upscaler/runner.py:553-623`: No upper bound on input/output pixel dimensions (small PNG upscaled 8x can reach gigapixels and OOM Pillow). **Fix:** Enforce input cap (e.g., 4096×4096 / 25 MP) and output cap (e.g., 16384×16384 / 100 MP).
  4. `backend/image_gen/generator.py:389-413, 514-521`: No upper bounds on `width`, `height`, `steps`, or `math.isfinite` check on `cfg_scale`; non-numeric types raise `TypeError` (HTTP 500). **Fix:** Validate types (raise `ValueError` -> 400), cap `width`/`height` (`64..4096`), `steps` (`1..150`), and `0.0 <= cfg_scale <= 30.0`.

### SEC-15: Zip Extraction Hardening & Unvalidated Installer Download URLs
- **Locations:**
  - `backend/image_gen/installer.py:249-257, 271, 289` (`safe_extract`, `download_asset`)
  - `backend/upscaler/installer.py:166-174, 185, 192` (`safe_extract`, `_download_archive`)
  - `backend/searxng/installer.py:167` (unpinned `master` clone)
- **Root Cause:** `safe_extract` does not block zip-encoded symlinks or enforce an uncompressed total size cap (zip bomb); `browser_download_url` is not verified as `https://` on GitHub hosts; `asset_name` is not sanitized before joining with `temp_dir`; downloaded archives/models lack SHA-256 verification.
- **How to Fix:** Extract a shared `backend/archive_utils.py:safe_extract_zip()` that rejects symlinks (`0o120000`), drive/absolute paths, and total uncompressed size > 2 GB; validate `https://` + GitHub host allowlist + `[A-Za-z0-9._-]+` `asset_name`; add SHA-256 digests for static catalog files where feasible.

### SEC-16: `cmd.exe /c` Metacharacter Hazard in `code_execution.py`
- **Location:** `backend/code_execution.py:145-152` (`install_code_module`)
- **Root Cause:** Windows fallback passes `subprocess.list2cmdline(...)` to `cmd.exe /d /s /c`, which does not escape `cmd.exe` metacharacters (`&`, `%`, `^`, `!`, `|`).
- **How to Fix:** Invoke `[npm, *npm_args]` directly with `shell=False` (resolving `npm.cmd` or `npm-cli.js`) without wrapping in `cmd.exe /c`.

### SEC-17: Unescaped `icon` in `AlertService.notify` & `mathjs` Unbounded Expressions
- **`src/services/alert.service.ts:36-47`**: `icon` is interpolated into `innerHTML`. **Fix:** Build `<sl-icon>` and `document.createTextNode(message)` via DOM APIs instead of `innerHTML`.
- **`src/services/tools/calculator.tool.ts:19-29`**: Global `mathjs.evaluate` allows `import`/`createUnit`/`ones(10000, 10000)` tab DoS and crashes if result is `undefined`. **Fix:** Use a sandboxed `create(all)` instance disabling `import`/`createUnit`/`evaluate`/`parse`, cap expression length (500 chars), and guard `undefined`.
- **`src/services/settings.service.ts:144-146`**: Validate `webSearchSearxngEndpoint` with `new URL(...)` allowing only `http:`/`https:`.

---

## 4. Low-Severity & Privacy Hygiene

### SEC-18: External CDN Leakage in a Local-First Application
- **Locations:**
  - `src/global/app.ts:30`: Loads Shoelace icons from `cdn.jsdelivr.net`.
  - `src/components/localmind-message/localmind-message.css:1`: `@import url('https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css')` fires on every message shadow root.
  - `src/index.html:9, 12, 17-18`: Loads Shoelace CSS, KaTeX CSS, and Google Fonts from external CDNs.
  - `src/utils/pdf-themes.ts:169-180` (`ensureFonts`): Injects `https://fonts.googleapis.com` `<link>` tags into `document.head`.
- **How to Fix:** Bundle Shoelace assets/themes, `highlight.js` CSS, KaTeX CSS/fonts, and local font fallbacks via `stencil.config.ts` `copy` rules (Shoelace assets are already copied to `/assets/shoelace`!) and make external font loading opt-in.

### SEC-19: Minor Backend & Utility Hardening
- **`backend/llm_api.py:387-388`**: Explicitly bind `app.run(host="127.0.0.1", port=5000)`.
- **`backend/searxng/installer.py:118-132`**: Set `os.chmod(SETTINGS_PATH, 0o600)` on non-Windows so `secret_key` is not world-readable.
- **`backend/image_gen/routes.py:163-180` & `backend/upscaler/routes.py:84-96`**: Add explicit `re.fullmatch(r"[A-Za-z0-9._-]+", filename)` validation on image-serving routes (and align `.jpeg` in `image_gen/routes.py:164` with `ALLOWED_IMAGE_SUFFIXES`).
- **`backend/image_gen/generator.py:345-354`**: Verify `parsed.hostname in LOCAL_ORIGIN_HOSTS` before extracting `/api/image-gen/images/<name>`.
- **`src/utils/pdf-themes.ts:138-144`**: Escape single quotes (`'` -> `&#39;`) in `escapeHtml`.
