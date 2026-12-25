# Windows Drive-Prefix Path Escape & Arbitrary `.onnx` Model Loading in `tts/catalog.py`

- **Severity:** High
- **Category:** Path Traversal / Arbitrary Model File Loading (CWE-22, CWE-73)
- **Affected Files:**
  - `backend/tts/catalog.py` (lines 209–231)
  - `backend/tts/voice_manager.py` (lines 177–204)
  - `backend/tts_api.py` (lines 131–141)

---

## Summary

`resolve_voice_model_path()` only checks for `/`, `\`, and `..` in `voice_id` and does not verify that the resolved path stays inside `MODELS_DIR` or `DEFAULT_MODEL_DIR`. On Windows, a drive-prefixed identifier such as `D:modelname` passes those substring checks and causes `pathlib.Path` to discard `MODELS_DIR`, escaping the directory boundary to load arbitrary `.onnx` files from another drive—directly reachable via the unprotected `GET /tts` endpoint.

---

## Root Cause

1. **Incomplete Path-Traversal Check (`backend/tts/catalog.py:213-227`):**
   - `resolve_voice_model_path()` validates `cleaned = voice_id.strip()` using only:
     ```python
     if cleaned and "/" not in cleaned and "\\" not in cleaned and ".." not in cleaned:
         user_onnx = MODELS_DIR / f"{cleaned}.onnx"
         user_json = MODELS_DIR / f"{cleaned}.onnx.json"
     ```
   - On Windows, `Path("C:/.../models/tts") / "D:evil.onnx"` resolves to `Path("D:evil.onnx")` (a drive-relative path on drive `D:`), completely discarding `MODELS_DIR`.
   - `resolve_voice_model_path()` never calls `.resolve()` and never asserts `user_onnx.resolve().parent == MODELS_DIR.resolve()`.
2. **Incomplete Character Check in `delete_voice()` (`backend/tts/voice_manager.py:182`):**
   - `delete_voice()` similarly only checks `"/" in voice_id or "\\" in voice_id or ".." in voice_id` (though it does check `onnx_path.parent != models_root` afterward, relying on that check alone instead of rejecting `:` and non-allowlisted characters upfront is inconsistent and fragile).
3. **Unauthenticated, Cross-Origin Accessible `GET /tts` (`backend/tts_api.py:131-141`):**
   - `GET /tts` accepts `voice` and `voiceId` query parameters with wildcard CORS (`allow_credentials=True`) and zero origin validation, allowing any webpage to invoke `resolve_voice_model_path()` and trigger `PiperVoice.load(str(model_path))` (which loads ONNX Runtime graphs and parses adjacent `.onnx.json` configs).

---

## Security Impact

- **Directory Containment Bypass on Windows:** An attacker can escape `models/tts/` and `backend/default_voice_model/` to load arbitrary `.onnx` + `.onnx.json` files located in the current working directory of any other Windows drive (e.g., removable media or a shared/downloads drive).
- **Cross-Drive File-Existence Oracle & ONNX Parsing Attack Surface:** Probing `GET /tts?voice=D:name` distinguishes whether `D:name.onnx` + `D:name.onnx.json` exist, and forces ONNX Runtime to parse untrusted model binaries outside LocalMind's managed directory.

---

## How to Fix

### 1. Enforce a Strict Allowlist Regex & Resolved Parent Check (`backend/tts/catalog.py` & `backend/tts/voice_manager.py`)
- Define a shared constant:
  ```python
  SAFE_VOICE_ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
  ```
- In `resolve_voice_model_path()`:
  - Require `SAFE_VOICE_ID_RE.fullmatch(cleaned)` and `cleaned not in {".", ".."}` (rejecting `:`, `/`, `\`, whitespace, control chars, and glob characters).
  - Resolve both candidate paths and enforce strict directory containment:
    ```python
    models_root = MODELS_DIR.resolve()
    user_onnx = (models_root / f"{cleaned}.onnx").resolve()
    user_json = (models_root / f"{cleaned}.onnx.json").resolve()
    if user_onnx.parent == models_root and user_json.parent == models_root and ...:
        return cleaned, user_onnx
    ```
  - Apply the exact same `.resolve()` and `.parent == DEFAULT_MODEL_DIR.resolve()` check for `default_onnx`.
- In `delete_voice()`:
  - Enforce `SAFE_VOICE_ID_RE.fullmatch(voice_id)` upfront before touching the filesystem, and reject symlinks (`not path.is_symlink()`).

### 2. Lock Down `tts_api.py` Origin & CORS Rules
- Enforce centralized local-origin, `Host`, and session-token validation on `GET /tts` and `/api/tts/*` (see finding `05`).

---

## Verification & Tests

- Add unit tests in `backend/test_tts_voices.py` asserting that drive-prefixed IDs (`"D:evil"`, `"C:foo"`), paths with colons/slashes/dots (`"../x"`, `"a:b"`), and symlinks are rejected or safely fall back without ever resolving outside `MODELS_DIR` or `DEFAULT_MODEL_DIR`.
