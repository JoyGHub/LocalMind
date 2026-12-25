# Arbitrary Hugging Face Repo Download & Local Directory Loading in `whisper_stt.py`

- **Severity:** High
- **Category:** Uncontrolled Model Loading / Untrusted External Download / Path Traversal (CWE-494, CWE-22, CWE-829)
- **Affected Files:**
  - `backend/whisper_stt.py` (lines 150–154, 247–313, 315–374)
  - `backend/tts_api.py` (lines 143–182, 225–242)
  - `backend/files/media.py` (lines 322–360, 412–418)

---

## Summary

While `download_model_by_id()` and `delete_model_by_id()` validate `model_id` against the curated `_MODELS_BY_ID` catalog, `WhisperSTTManager.load_model()` performs **no validation** on `model_id`. Any caller—including a cross-origin website hitting `POST /api/transcribe` or `POST /api/transcribe/preload`, or a prompt-injected LLM calling the `transcribe_media` tool—can force `faster-whisper` to download arbitrary untrusted Hugging Face repositories or load arbitrary local directories from disk.

---

## Root Cause

1. **Unvalidated Pass-Through in `resolve_repo_id()` & `load_model()` (`backend/whisper_stt.py:150-154, 247-313`):**
   - `resolve_repo_id(model_id)` checks `if model_id in _MODELS_BY_ID`, and otherwise returns `model_id` **unchanged**.
   - `load_model()` passes `repo_or_size = resolve_repo_id(req_model)` straight into `WhisperModel(repo_or_size, device=..., compute_type=...)` without checking whether `req_model` is in `_MODELS_BY_ID`.
   - `faster_whisper.WhisperModel` treats any unknown string containing `/` as a Hugging Face `owner/repo` identifier (automatically downloading the repository into `HF_HUB_CACHE`) or, if it matches a path on disk, loads model/tokenizer files directly from that local directory.
2. **Multiple Unprotected Entry Points:**
   - `POST /api/transcribe` (`backend/tts_api.py:143-182`) accepts `model: Optional[str] = Form(None)` with wildcard CORS and zero origin checks.
   - `POST /api/transcribe/preload` (`backend/tts_api.py:225-242`) accepts `payload.model` with wildcard CORS and zero origin checks.
   - `POST /api/tools/transcribe_media` (`backend/files/media.py:377, 412`) forwards the LLM/caller-supplied `model` parameter directly to `http://127.0.0.1:8000/api/transcribe`.

---

## Security Impact

- **Untrusted External Downloads & Disk Exhaustion:** Any cross-origin webpage or prompt-injected LLM call can trigger multi-gigabyte downloads from arbitrary third-party Hugging Face repositories (`attacker/giant-repo`) into the user's Hugging Face cache, filling disk space and consuming bandwidth.
- **Arbitrary Local Path Probing & Model Loading:** Passing local filesystem paths (or Windows UNC paths `\\attacker\share\model`) as `model` lets attackers probe local directories, leak NTLM credentials via UNC paths on Windows, or load untrusted CTranslate2/tokenizer artifacts from arbitrary locations.
- **VRAM/Memory DoS:** Loading arbitrarily large Whisper checkpoints via `preload` or `transcribe` can crash the FastAPI process or exhaust GPU VRAM.

---

## How to Fix

### 1. Enforce Catalog Allowlist Validation Inside `load_model()` (`backend/whisper_stt.py`)
- Create a strict validator `_validate_model_id(model_id: str) -> str`:
  - Allow only IDs present in `_MODELS_BY_ID` (and, if explicitly configured via the `WHISPER_MODEL` environment variable at startup, validate that env override too or explicitly allowlist only `DEFAULT_WHISPER_MODEL` when it matches a safe catalog/size identifier).
  - Raise `ValueError(f"Unknown Whisper model: {model_id}")` for any other value.
- Call `_validate_model_id(req_model)` at the start of `load_model()` AND inside `resolve_repo_id()` so no code path can bypass the allowlist.
- Also validate `device` against `{"auto", "cpu", "cuda"}` and `compute_type` against `{"auto", "int8", "int8_float16", "float16", "int8_float32", "float32"}`.

### 2. Return HTTP `400` on Validation Errors (`backend/tts_api.py`)
- Catch `ValueError` in `transcribe_audio()` and `preload_transcribe_model()` and return `HTTPException(status_code=400, detail=str(e))` instead of `500`.

### 3. Validate `model` in `backend/files/media.py` & Enforce Origin/Auth Checks
- Validate `model` against the curated allowlist (or reject unknown models) before forwarding to port 8000, and apply centralized CORS/origin/Host enforcement to `tts_api.py` (finding `05`).

---

## Verification & Tests

- Add unit tests in `backend/test_whisper_stt.py` verifying that `load_model()`, `preload()`, and `transcribe_file()` raise `ValueError` (and `tts_api.py` returns HTTP `400`) when given:
  - An arbitrary Hugging Face repo ID (e.g., `"some-org/untrusted-model"`).
  - A local path (`"C:\\Temp\\model"`, `"/tmp/model"`, `"../models"`).
  - A Windows UNC path (`"\\\\server\\share\\model"`).
- Verify valid catalog IDs (`"tiny"`, `"base"`, `"small"`, `"distil-large-v3"`, `"medium"`, `"large-v3-turbo"`) continue to work.
