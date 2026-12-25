# Arbitrary Filesystem Storage Path Selection & File Move on Linux/macOS in `image_gen/storage.py`

- **Severity:** High
- **Category:** Arbitrary Path Selection / Unrestricted File Write & Move (CWE-22, CWE-73)
- **Affected Files:**
  - `backend/image_gen/storage.py` (lines 37–53, 513–544, 596–769)
  - `backend/image_gen/routes.py` (lines 251–323, 358–407)

---

## Summary

On Linux and macOS, `_normalize_drive_id()` accepts **any** absolute filesystem path instead of restricting selection to discovered mount points. Because `POST /api/image-gen/storage`, `POST /api/image-gen/storage/move`, and `POST /api/image-gen/install` also lack local-origin protection, any caller (including a cross-origin website) can redirect LocalMind's image-gen binaries, models, and generated images into arbitrary writable directories and move or delete files across the filesystem.

---

## Root Cause

1. **Unrestricted Non-Windows Path Acceptance (`backend/image_gen/storage.py:37-53`):**
   - While Windows restricts `raw_drive` to a single drive letter (`C:\`, `D:\`, etc.), the non-Windows branch simply runs:
     ```python
     path = Path(cleaned).expanduser()
     if not path.is_absolute():
         raise ValueError(f"Invalid storage location: {raw_drive}")
     return str(path.resolve())
     ```
   - Any writable path on Linux/macOS (including `~`, `/tmp`, `/var/tmp`, `~/.config`, or sensitive user directories) is accepted, persisted into `data/image_gen_config.json`, and used as `<drive>/LocalMind/image-gen`.
2. **Unrestricted `knownGeneratedImageDirs` Accumulation & Cleanup (`backend/image_gen/storage.py:194-213, 530-541, 709-755`):**
   - `set_storage_drive()` and `move_storage()` copy/move engine binaries, models, and images to the chosen location, remove directories during cleanup (`_remove_empty_dirs`), and append paths to `knownGeneratedImageDirs` (which are subsequently queried by `GET /api/image-gen/images/<filename>` and `DELETE /api/image-gen/images/<filename>`).
   - `get_active_paths()` (`storage.py:155-171`) also trusts `config.get("storageRoot")` verbatim without re-validating it against allowed mount roots.
3. **Missing Local-Origin & CORS Protection (`backend/image_gen/routes.py:251-323`):**
   - `POST /api/image-gen/storage` and `POST /api/image-gen/storage/move` have no origin validation and run under wildcard `CORS(app)`.

---

## Security Impact

- **Arbitrary Directory Write/Move via Cross-Origin Request:** On Linux/macOS, any webpage open in the user's browser can call `POST /api/image-gen/storage` or `POST /api/image-gen/storage/move` to write executables (`sd-cli`/`sd-server`) and multi-GB files into arbitrary writable paths (such as `/tmp` where other local users may tamper with binaries on multi-user systems, or inside user project/config directories).
- **Config Poisoning & Directory Exposure:** Persisting arbitrary roots into `image_gen_config.json` expands the set of directories served and deleted by `/api/image-gen/images/*`.

---

## How to Fix

### 1. Restrict Non-Windows `drive_id` to Discovered Mount Roots (`backend/image_gen/storage.py`)
- In `_normalize_drive_id()` (or a dedicated `validate_storage_drive_id()` called by `set_storage_drive()`, `move_storage()`, and `install()`):
  - On non-Windows platforms, compute the allowed set of IDs directly from `list_drives()` (i.e., `PROJECT_ROOT.resolve()` plus mounted volumes directly under `/Volumes/*`, `/mnt/*`, `/media/*`).
  - Reject any `raw_drive` whose resolved path is not an exact match in that allowlist with `ValueError("Selected storage drive is not an allowed storage volume.")`.
- Reject world-writable shared directories (`/tmp`, `/var/tmp`) and symlinks.

### 2. Re-Validate Persisted Config Paths on Read
- In `get_active_paths()` and `get_all_generated_images_dirs()`, recompute paths from the validated `drive_id` via `_compute_drive_paths(drive_id)` rather than blindly trusting a raw `storageRoot` string in `image_gen_config.json`, and validate every entry in `knownGeneratedImageDirs`.

### 3. Protect All Storage Routes with Centralized Origin & Auth Middleware
- Enforce centralized local-origin, `Host`, and session-token checks across `/api/image-gen/storage`, `/api/image-gen/storage/move`, and `/api/image-gen/install` (finding `05`).

---

## Verification & Tests

- Add unit tests in `backend/test_image_gen.py` (mocking non-Windows platform + `list_drives()`) asserting that:
  - Passing arbitrary paths (`/tmp`, `/etc`, `/home/user/.ssh`, `~`) to `set_storage_drive()` and `move_storage()` raises `ValueError` (HTTP `400`).
  - Only `PROJECT_ROOT` and mount roots returned by `list_drives()` are accepted.
