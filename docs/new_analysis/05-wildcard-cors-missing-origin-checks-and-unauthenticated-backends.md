# Wildcard CORS, Missing Local-Origin Checks on 25+ Routes & Unauthenticated Local Backends

- **Severity:** Critical
- **Category:** Cross-Origin Resource Sharing Misconfiguration / Cross-Site Request Forgery / Missing Authentication (CWE-942, CWE-352, CWE-306)
- **Affected Files:**
  - `backend/llm_api.py` (lines 90, 535–615, 814–888, 1008–1016, 1066–1079)
  - `backend/tts_api.py` (lines 33–39, 128–250)
  - `backend/tts/routes.py` (lines 28–100)
  - `backend/image_gen/routes.py` (lines 60–111, 161–180, 246–534)
  - `backend/upscaler/routes.py` (lines 99–226, 336–378)
  - `backend/files/routes.py` (lines 15–23)
  - `backend/searxng/routes.py` (lines 21–28)

---

## Summary

Both the Flask API (`localhost:5000`) and FastAPI speech service (`localhost:8000`) configure permissive wildcard CORS, omit local-origin validation across more than 25 mutating and destructive routes, fail to validate `Sec-Fetch-Site`/`Referer`/`Host` headers, and implement no authentication token between the frontend and backend. Any malicious webpage open in the user's browser can silently interact with LocalMind's local APIs to delete models, trigger multi-GB downloads, move storage directories, run GPU inference, or read local data.

---

## Root Cause

1. **Permissive Wildcard CORS (`backend/llm_api.py:90`, `backend/tts_api.py:33-39`):**
   - `llm_api.py` calls `CORS(app)` with default wildcard `Access-Control-Allow-Origin: *`, allowing any website to read responses and issue preflighted requests with custom headers.
   - `tts_api.py` configures `CORSMiddleware` with `allow_origins=["*"]` **and** `allow_credentials=True`. In Starlette/FastAPI, this combination reflects **any** incoming `Origin` header along with `Access-Control-Allow-Credentials: true`.
2. **25+ Unprotected Mutating/Destructive Routes:**
   - **`backend/llm_api.py`:** No origin checks on `POST /api/chat`, `POST /api/tools/search_nearby_places`, `POST /api/tools/search_place_by_query`, `GET /api/models`, `POST /api/models/pull`, `DELETE /api/models`, `POST /api/show`, and `POST /api/open-explorer`.
   - **`backend/image_gen/routes.py`:** Only image-deletion routes check origin. No origin checks exist on `POST /generate`, `POST /generate/cancel`, `GET /images/<filename>`, `GET /status`, `POST /storage`, `POST /storage/move`, `POST /install`, `DELETE /install`, `GET /models`, `DELETE /models` (deletes ALL image models!), `POST /models/<id>/download`, or `DELETE /models/<id>`.
   - **`backend/upscaler/routes.py`:** Only file-deletion routes check origin. No origin checks exist on `POST /install`, `DELETE /install`, `POST /models/<id>/download`, `DELETE /models/<id>`, `POST /upload`, `GET /uploads/<filename>`, `GET /images/<filename>`, `POST /run`, or `POST /run/cancel`.
   - **`backend/tts_api.py` & `backend/tts/routes.py`:** Zero routes check origin, including `GET /tts`, `POST /api/transcribe`, `POST /api/transcribe/models/download`, `DELETE /api/transcribe/models/{model_id}`, `POST /api/transcribe/preload`, `POST /api/transcribe/unload`, `POST /api/tts/voices/{id}/download`, and `DELETE /api/tts/voices/{id}`.
3. **Weak Inline Origin Checks & Missing `Host`/`Sec-Fetch-Site` Validation:**
   - The duplicated `_is_local_request_origin()` helpers (`llm_api.py:1008`, `files/routes.py:15`, `image_gen/routes.py:114`, `upscaler/routes.py:24`, `searxng/routes.py:21`) immediately return `True` when `Origin` is absent, do not check `Sec-Fetch-Site` or `Referer`, do not verify `Origin` scheme (`http`/`https`), and never validate the HTTP `Host` header (enabling DNS rebinding against `GET` and unprotected routes).
4. **No Backend Authentication:**
   - Neither backend requires a per-session secret token, meaning any local untrusted process (including code executed via `execute_code`) or cross-site caller bypassing/lacking origin checks has full administrative control over both APIs.
5. **Implicit Bind Address (`backend/llm_api.py:1079`, `package.json:38`):**
   - `app.run(port=5000)` and `uvicorn tts_api:app --port 8000` rely on framework defaults instead of explicitly binding `127.0.0.1`.

---

## Security Impact

- **Drive-By Model/Data Destruction:** A malicious webpage can issue `DELETE` requests to wipe all installed Ollama models, Stable Diffusion checkpoints, upscaler models, Whisper models, and Piper TTS voices.
- **Drive-By Disk Exhaustion & Malware/Binary Installs:** A malicious webpage can trigger `POST /api/image-gen/install`, `POST /api/upscale/install`, `POST /api/models/pull`, and model downloads to fill the user's disk with tens of gigabytes of files or move storage directories (`/api/image-gen/storage/move`).
- **Drive-By Compute Abuse & Data Leakage:** A malicious webpage can run `POST /api/chat`, `POST /api/image-gen/generate`, `POST /api/upscale/run`, or `POST /api/transcribe` on the user's GPU, and read model inventories, statuses, and locally generated/uploaded images (`GET /api/image-gen/images/...`, `GET /api/upscale/uploads/...`) across origins.
- **DNS Rebinding Bypass:** Without `Host` header validation and a session token, a malicious domain resolving temporarily to `127.0.0.1` can interact with endpoints directly as a same-origin page.

---

## How to Fix

### 1. Create a Shared `backend/http_security.py` Module
Centralize all HTTP security enforcement in one module shared by Flask and FastAPI:
- Define strict allowlists:
  - `LOCAL_ORIGIN_REGEX = r"^https?://(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$"`
  - `ALLOWED_HOSTS = {"localhost", "127.0.0.1", "::1"}`
- Implement `validate_local_request(headers, host)`:
  1. **Validate `Host` header:** Parse `Host` and reject any request whose hostname is not in `ALLOWED_HOSTS` (blocks DNS rebinding completely).
  2. **Validate `Sec-Fetch-Site`:** If present and equal to `"cross-site"`, reject with `403`.
  3. **Validate `Origin`:** If present, require `scheme in {"http", "https"}` and `hostname in ALLOWED_HOSTS`.
  4. **Validate `Referer` (fallback when `Origin` is absent on mutating requests):** If `Origin` is absent and `Referer` is present, require `Referer` scheme in `{"http", "https"}` and `hostname in ALLOWED_HOSTS`.
  5. **Require `Origin` or custom header on state-changing requests (`POST`, `PUT`, `DELETE`, `PATCH`):** Reject browser-like mutating requests that lack both a valid local `Origin` and the session token.

### 2. Lock Down CORS on Both Backends
- **Flask (`backend/llm_api.py`):** Replace `CORS(app)` with:
  ```python
  CORS(app, resources={r"/api/*": {"origins": re.compile(LOCAL_ORIGIN_REGEX)}}, supports_credentials=False)
  ```
- **FastAPI (`backend/tts_api.py`):** Replace `allow_origins=["*"]` and `allow_credentials=True` with:
  ```python
  app.add_middleware(
      CORSMiddleware,
      allow_origin_regex=LOCAL_ORIGIN_REGEX,
      allow_credentials=False,
      allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
      allow_headers=["Content-Type", "X-LocalMind-Token"],
  )
  ```

### 3. Register Global Request Guards (Eliminate Per-Route Duplication)
- Register an `@app.before_request` hook in `backend/llm_api.py` and an `@app.middleware("http")` middleware in `backend/tts_api.py` that enforce `validate_local_request()` on **every** route (including all registered blueprints: `files`, `image_gen`, `searxng`, `upscaler`, `tts`), allowing `OPTIONS` preflight requests only for matching local origins.
- Remove the inconsistent per-route `_is_local_request_origin()` helpers once centralized middleware is active.

### 4. Introduce a Per-Session Local Auth Token (Defense in Depth)
- Generate a cryptographically random token (`secrets.token_urlsafe(32)`) on app startup (e.g., passed by `npm run start` or served only to the local UI origin) and require `X-LocalMind-Token` on all mutating and sensitive endpoints.
- Explicit loopback binding: set `app.run(host="127.0.0.1", port=5000)` in `llm_api.py` and `--host 127.0.0.1 --port 8000` in `package.json`'s `start:tts` script.

---

## Verification & Tests

- Add automated tests covering **every** Flask blueprint route and FastAPI route asserting:
  - Cross-origin requests (`Origin: https://evil.example`) return HTTP `403` and no `Access-Control-Allow-Origin` header.
  - Requests with `Sec-Fetch-Site: cross-site` return HTTP `403`.
  - Requests with a spoofed `Host: attacker.example:5000` (DNS rebinding simulation) return HTTP `403`.
  - Valid requests from `http://localhost:3333` with matching `Host: localhost:5000` succeed.
