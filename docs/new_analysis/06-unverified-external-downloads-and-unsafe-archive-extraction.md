# Unverified External Binary/Model/Code Downloads, Pipe-to-Shell Setup & Unsafe Zip Extraction

- **Severity:** Critical
- **Category:** Download of Code Without Integrity Check / Supply Chain Compromise / Unsafe Archive Extraction (CWE-494, CWE-22, CWE-409)
- **Affected Files:**
  - `scripts/setup.mjs` (lines 62–81)
  - `backend/image_gen/installer.py` (lines 48, 250–296, 305–336)
  - `backend/upscaler/installer.py` (lines 39, 250–303)
  - `backend/upscaler/runner.py` (lines 517–527 — silent auto-install)
  - `backend/searxng/installer.py` (lines 21, 25–52, 165–210)
  - `backend/image_gen/model_manager.py` (lines 72–112) & `backend/image_gen/catalog.py`
  - `backend/upscaler/catalog.py` (lines 22–23, 354–403)
  - `backend/tts/voice_manager.py` (lines 100–143) & `backend/tts/catalog.py` (line 8)
  - `backend/requirements.txt` (lines 1–22)

---

## Summary

LocalMind downloads and executes native binaries (`sd-cli`/`sd-server`, `upscayl-bin`), installs Python source code (`searxng`), executes remote bootstrap scripts (`uv` installer), and downloads multi-GB model files from mutable external URLs (`/releases/latest`, `main`/`master` branches) with **zero cryptographic hash (SHA-256) or signature verification**. Additionally, archive extraction in `image_gen` and `upscaler` lacks symlink and zip-bomb protections, and `searxng` disables Git's NTFS path safety check on Windows.

---

## Root Cause

1. **Unverified Pipe-to-Shell Setup (`scripts/setup.mjs:67-75`):**
   - On Windows, `installUv()` runs `powershell -NoProfile -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"`.
   - On macOS/Linux, it runs `sh -c "curl -LsSf https://astral.sh/uv/install.sh | sh"`.
   - Neither downloads a pinned version nor verifies a SHA-256 digest before execution.
2. **Unpinned, Unverified Native Binary Downloads (`backend/image_gen/installer.py:48, 271-296`, `backend/upscaler/installer.py:39, 260-303`):**
   - Both installers query GitHub `/releases/latest` (a mutable pointer), trust `asset["browser_download_url"]` without verifying that the scheme is `https://` or that the host is an official GitHub download domain, join raw `asset_name` directly with `temp_dir` without sanitizing path separators, extract the archive, and execute the resulting native binaries (`sd-cli`, `upscayl-bin`) on the host.
   - `upscaler/runner.py:517-527` even triggers `installer.ensure_installed()` **automatically** by default (`auto_install=True`) when the LLM invokes `upscale_image`.
   - No SHA-256 digest or cryptographic signature is checked against a pinned manifest.
3. **Unsafe Zip Extraction (`backend/image_gen/installer.py:250-268`, `backend/upscaler/installer.py:250-258`):**
   - `safe_extract()` checks member path prefixes via `(destination / member.filename).resolve()` before calling `archive.extractall(destination)`, **but**:
     - It does **not** reject zip-encoded symbolic links (`stat.S_ISLNK(member.external_attr >> 16)`), which can allow a crafted archive to create a symlink inside `destination` and then write through it to arbitrary host locations.
     - It does **not** enforce an uncompressed size cap, entry-count cap, or compression-ratio check (zip bomb DoS).
     - `image_gen/installer.py:263` blindly applies archive-supplied POSIX permission bits (`os.chmod(target, unix_mode)`), which could set unexpected permissions (note `& 0o777` masks setuid/setgid, which is good, though explicit permission masks are safer).
4. **Unpinned Mutable Source Execution & Disabled NTFS Protection (`backend/searxng/installer.py:21, 31-51, 165-210`):**
   - Clones `https://github.com/searxng/searxng.git` at mutable `HEAD` (`git clone --depth 1` and `git pull --ff-only`), then runs `pip install --use-pep517 --no-build-isolation -e <REPO_DIR>`, executing arbitrary build/setup code from upstream.
   - On Windows (`line 46`), it passes `-c core.protectNTFS=false`, disabling Git's built-in protection against NTFS-specific path traversal / `.git` overwrite tricks.
5. **Mutable Branch Model Downloads & Unpinned Python Dependencies:**
   - Image generation models (`huggingface.co/.../resolve/main/...`), TTS voices (`huggingface.co/rhasspy/piper-voices/resolve/main/...`), and upscaler models (`raw.githubusercontent.com/upscayl/upscayl/main/...`) all pull from mutable `main` branches with no commit-SHA pinning and no SHA-256 integrity checks.
   - `backend/requirements.txt` has completely unpinned versions for almost all packages (`Flask`, `fastapi`, `httpx`, `duckdb`, `rapidocr`, etc.) with no lockfile or hashes.

---

## Security Impact

- **Upstream / Account Compromise -> Silent Host RCE:** If any upstream GitHub release (`leejet/stable-diffusion.cpp`, `upscayl/upscayl-ncnn`), GitHub repo (`searxng/searxng`), or `astral.sh` endpoint is compromised—or intercepted via a malicious proxy/MITM—LocalMind automatically downloads and executes attacker binaries or Python code with full user privileges.
- **Symlink Escape & Zip Bomb DoS:** A malicious release archive can overwrite files outside `modules/` via zip symlinks or exhaust disk space via a zip bomb.
- **Unintended Auto-Downloads:** Because `upscaler/runner.py` defaults to `auto_install=True`, a prompt-injected LLM call to `upscale_image` can silently download and execute an external binary without user consent.

---

## How to Fix

### 1. Pin Release Versions & Verify SHA-256 Digests for All External Downloads
- Replace mutable `/releases/latest` and `/resolve/main/` URLs with **explicitly pinned release tags / commit SHAs** and a committed **SHA-256 checksum manifest** (e.g., `backend/checksums.json`) for:
  - `stable-diffusion.cpp` release zip assets (per OS/backend)
  - `upscayl-ncnn` release zip assets (per OS)
  - `CATALOG_MODELS` (image gen & upscaler) and `CATALOG_VOICES` (Piper TTS)
  - `searxng` pinned release commit SHA (verify `git rev-parse HEAD` matches the pinned commit before running `pip install`)
- Stream downloads to a `.part` file while computing `hashlib.sha256()`, and **abort and delete** the file if the digest does not match before extracting or replacing the target file.
- For `scripts/setup.mjs`: pin a specific `uv` release version, download the release archive directly from GitHub Releases, verify its SHA-256 checksum locally in Node.js, and extract it—never pipe `curl`/`irm` directly into `sh`/`iex`.

### 2. Validate Download URLs & Asset Filenames
- Before calling `urlopen()` on any release asset URL:
  - Verify `urlsplit(url).scheme == "https"` and `hostname` is in an explicit allowlist (`{"github.com", "objects.githubusercontent.com", "release-assets.githubusercontent.com", "huggingface.co", "raw.githubusercontent.com"}`).
  - Disable unsafe redirects to non-HTTPS or disallowed hosts.
  - Validate `asset_name` against `re.fullmatch(r"[A-Za-z0-9._-]+", asset_name)` before constructing `temp_dir / asset_name`.

### 3. Build a Shared, Hardened `backend/archive_utils.py:safe_extract_zip()`
Replace both `safe_extract()` implementations with a single shared helper that:
- Rejects any member with absolute paths, Windows drive prefixes (`C:`), `..` segments, or null bytes.
- Rejects any symlink (`stat.S_ISLNK(member.external_attr >> 16)`).
- Enforces maximum member count (e.g., `2,000`), maximum total uncompressed size (e.g., `2 GB`), and maximum compression ratio (`100:1` for files > 1 MB).
- Extracts members manually via `archive.open(member)` streaming with byte counting rather than calling `archive.extractall()`, writing only regular files to verified resolved paths inside `destination`.

### 4. Harden SearXNG & Python Dependencies
- Remove `-c core.protectNTFS=false` in `backend/searxng/installer.py` (use sparse-checkout exclusions before checkout instead of disabling NTFS safety).
- Pin exact versions and hashes in a `requirements.lock` (generated via `uv pip compile --generate-hashes`) and install with `--require-hashes` in `scripts/setup.mjs`.
- Disable silent `auto_install` by default in `backend/upscaler/runner.py` (require explicit user action in Settings to install external binaries).

---

## Verification & Tests

- Add tests for `safe_extract_zip()` verifying rejection of zip-slip paths, zip-encoded symlinks, drive-prefixed paths, and oversized/high-ratio zip bombs.
- Add installer unit tests verifying:
  - SHA-256 mismatch aborts installation and deletes the `.part` file without modifying `install_dir`.
  - Non-HTTPS or disallowed-host `browser_download_url` values are rejected.
  - Path traversal characters in `asset_name` are rejected.
