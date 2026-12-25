# Glob-Injection Arbitrary File Deletion in `image_gen/model_manager.py`

- **Severity:** High
- **Category:** Path / Glob Injection / Unauthorized File Deletion (CWE-22, CWE-73)
- **Affected Files:**
  - `backend/image_gen/model_manager.py` (lines 165–177)
  - `backend/image_gen/routes.py` (lines 523–534)

---

## Summary

The `DELETE /api/image-gen/models/<model_id>` endpoint passes user-controlled `custom:<filename>` suffixes directly to `Path.rglob(filename)` without rejecting glob metacharacters (`*`, `?`, `[...]`) or validating the filename against a strict allowlist regex and model extension check. Combined with the missing local-origin check on this route, a single crafted request can match and delete arbitrary files under `models_dir`.

---

## Root Cause

1. **Direct Interpolation into `Path.rglob()` (`backend/image_gen/model_manager.py:165-177`):**
   - For `model_id` starting with `"custom:"`, the code extracts:
     ```python
     filename = model_id[len("custom:"):].replace("/", "_").replace("\\", "_")
     ```
   - If the file is not directly at `models_dir / filename`, line 172 executes:
     ```python
     for candidate in models_dir.rglob(filename):
         resolved = candidate.resolve()
         if resolved.is_file() and models_root in resolved.parents:
             resolved.unlink()
             return True
     ```
   - `rglob()` treats `*`, `?`, and `[...]` as wildcard patterns. Sending `custom:*`, `custom:*.safetensors`, or `custom:*.gguf` matches arbitrary files inside `models_dir` and its subdirectories (including catalog model weights, non-model files, or `.part` files), deleting them immediately.
2. **No Extension or Character Allowlist:**
   - Unlike `upscaler/catalog.py:456`, `delete_model()` does not validate `filename` against `^[A-Za-z0-9._-]+$` or check that `Path(filename).suffix.lower() in MODEL_EXTENSIONS`.
3. **No Local-Origin Protection (`backend/image_gen/routes.py:523-534`):**
   - `DELETE /api/image-gen/models/<model_id>` has no origin validation and runs under wildcard `CORS(app)`, making it reachable from any cross-origin webpage.

---

## Security Impact

- **Arbitrary Model/File Deletion:** A cross-site webpage or malformed caller can delete arbitrary multi-GB image generation weights or other files stored under `models_dir` without knowing their filenames.
- **Symlink Follow Risk:** Because `resolved = candidate.resolve()` is checked against `models_root in resolved.parents`, deleting a symlink inside `models_dir` whose target is also inside `models_dir` deletes the target file rather than rejecting symlinks.

---

## How to Fix

### 1. Enforce Strict Filename & Extension Validation (`backend/image_gen/model_manager.py`)
- Validate `filename` extracted from `custom:<filename>` before touching the filesystem:
  - Require `re.fullmatch(r"[A-Za-z0-9._-]+", filename)` and `filename not in {".", ".."}` (this automatically blocks `*`, `?`, `[`, `]`, `/`, `\`, `:`, and whitespace).
  - Require `Path(filename).suffix.lower() in MODEL_EXTENSIONS` (`.safetensors`, `.gguf`, `.ckpt`).
  - Raise `ValueError("Invalid custom model identifier.")` on failure and map `ValueError` to HTTP `400` in `routes.py`.

### 2. Replace `models_dir.rglob(filename)` with Exact-Name Matching
- Never pass untrusted input as a glob pattern. Iterate `models_dir.rglob("*")` (or use `os.walk` with `followlinks=False`) and check exact string equality:
  ```python
  if candidate.is_file() and not candidate.is_symlink() and candidate.name == filename:
      resolved = candidate.resolve()
      if models_root in resolved.parents:
          resolved.unlink()
          return True
  ```

### 3. Protect the Route with Centralized Origin/Auth Middleware
- Apply centralized local-origin, `Host`, and session-token validation across all `/api/image-gen/*` routes (see finding `05`).

---

## Verification & Tests

- Add unit tests in `backend/test_image_gen.py` verifying that `delete_model("custom:*")`, `delete_model("custom:*.safetensors")`, `delete_model("custom:?.gguf")`, and `delete_model("custom:notes.txt")` fail with `ValueError` / return `400` and leave all files in `models_dir` untouched.
- Verify that deleting a legitimate custom `.safetensors` file by exact name still succeeds.
