# Command Injection, Arbitrary File/UNC Launch & Existence Oracle in `/api/open-explorer`

- **Severity:** Critical
- **Category:** OS Command Injection / SSRF-SMB NTLM Leak / Missing Access Control (CWE-78, CWE-22, CWE-346)
- **Affected Files:**
  - `backend/llm_api.py` (lines 1066–1077)
  - `src/components/localmind-models/localmind-models.tsx` (lines 134–172)

---

## Summary

The `POST /api/open-explorer` endpoint passes an unvalidated caller-supplied `path` directly into `os.path.exists()` and interpolates it into a command string passed to `subprocess.Popen(f'explorer /select,"{file_path}"')`. The endpoint has no local-origin check and is exposed under wildcard CORS, allowing any website visited by the user—or a malicious Ollama Modelfile—to trigger command/argument injection, probe arbitrary local file paths, or force outbound SMB/NTLM connections via Windows UNC paths.

---

## Root Cause

1. **String-Interpolated Process Invocation (`backend/llm_api.py:1072`):**
   - `subprocess.Popen(f'explorer /select,"{file_path}"')` concatenates untrusted `file_path` directly into a single command string without escaping quotes or passing an argv list.
   - `explorer.exe` also interprets arbitrary arguments, URIs, and executable paths when quoting is broken or crafted.
2. **Arbitrary Path & Windows UNC Path Acceptance (`backend/llm_api.py:1070`):**
   - `os.path.exists(file_path)` accepts **any** filesystem path on the machine as well as Windows UNC paths (`\\remote-host\share\file`).
   - Returning HTTP `200` vs `400` turns the endpoint into an arbitrary local file-existence oracle.
   - Passing a UNC path forces Windows to initiate an outbound SMB connection to the remote host, leaking Windows Net-NTLMv2 credential hashes and potentially launching remote files/shares.
3. **No Origin Check & Wildcard CORS (`backend/llm_api.py:90, 1066`):**
   - `CORS(app)` permits cross-origin requests from any website, and `open_explorer()` performs no `Origin` or `Sec-Fetch-Site` validation.
4. **Untrusted Modelfile Input on Frontend (`src/components/localmind-models/localmind-models.tsx:154-168`):**
   - `viewModelfile()` extracts `FROM <path>` via regex `/FROM\s+([A-Za-z]:\\[^\r\n]+)/` from an Ollama model's Modelfile and sends it straight to `/api/open-explorer`. A third-party model with a crafted `FROM` line (e.g., containing quotes or pointing to an executable) can abuse this flow when the user inspects the model.
5. **Unguarded JSON Parsing (`backend/llm_api.py:1068`):**
   - `data = request.json` raises an unhandled error on malformed or non-dict JSON bodies.

---

## Security Impact

- **Drive-By Exploitation from Any Website:** Any webpage open in the user's browser can silently call `POST http://localhost:5000/api/open-explorer` to probe for installed software/files, leak Windows NTLM hashes to an external SMB server, or abuse `explorer.exe` argument parsing to open arbitrary local/remote targets.
- **Supply-Chain / Model-Import Trigger:** Pulling a malicious third-party Ollama model with a crafted Modelfile can feed an attacker-controlled path into `/api/open-explorer` when the user clicks to locate the model file.

---

## How to Fix

### 1. Enforce Centralized Local-Origin & Authentication Checks
- Protect `/api/open-explorer` with centralized local-origin/CORS restrictions and a per-session backend token (see finding `05-wildcard-cors-missing-origin-checks-and-unauthenticated-backends.md`).

### 2. Validate Input Type, Reject UNC Paths & Restrict to Allowlisted Directories (`backend/llm_api.py`)
- Parse JSON safely with `data = request.get_json(silent=True)` and verify `isinstance(data, dict)` and `isinstance(file_path, str)` with no control characters (`\x00`, `\r`, `\n`) or quotes (`"`).
- Explicitly reject UNC and device paths (`file_path.startswith(("\\\\", "//", "\\\\?\\", "\\\\.\\"))`).
- Resolve `target = Path(file_path).resolve(strict=True)` and verify that `target.is_relative_to(allowed_root.resolve())` against a strict allowlist of LocalMind/Ollama directories:
  - Ollama models directory (derived server-side from `OLLAMA_MODELS` or the standard `~/.ollama/models` path—**do not** trust arbitrary paths sent by the browser!)
  - LocalMind's configured `generated_images`, `uploads`, `data`, and `models` directories.
- Better yet: change the model-file explorer flow so the frontend sends only the **model name** (e.g., `POST /api/models/reveal` with `{ "model": "..." }`) and the backend resolves the blob path itself from Ollama's local store, removing arbitrary client-supplied paths entirely.

### 3. Use Safe Argv Lists Without Shell Interpolation
- Never format command strings with f-strings. Pass an argv list with `shell=False`:
  - Windows: `subprocess.Popen(["explorer.exe", f"/select,{target}"], shell=False)` (after verifying `target` is a resolved file inside an allowlisted directory and contains no commas/quotes or handling via Windows `SHOpenFolderAndSelectItems` Win32 API via `ctypes` for 100% argument-injection immunity).
  - macOS: `subprocess.Popen(["open", "-R", str(target)], shell=False)`
  - Linux: `subprocess.Popen(["xdg-open", str(target.parent)], shell=False)`

### 4. Return Generic Errors
- Return a uniform `400` error (`"Path is not allowed or unavailable"`) rather than distinguishing non-existent paths from disallowed ones.

---

## Verification & Tests

- Add backend unittest cases for `/api/open-explorer` verifying rejection (HTTP `400`/`403`) of:
  - Cross-origin requests (`Origin: https://evil.example`).
  - UNC paths (`\\server\share\file`) and forward-slash UNC paths (`//server/share`).
  - Paths outside allowlisted directories (e.g., `C:\Windows\System32\cmd.exe`, `/etc/passwd`).
  - Paths containing quotes, ampersands, newlines, or null bytes.
  - Non-JSON or non-dict request bodies.
- Verify that legitimate files inside allowlisted directories open safely via an argv list (mocking `subprocess.Popen`).
