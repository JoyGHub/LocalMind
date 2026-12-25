# Unbounded Uploads, Image Decompression Bombs & Uncapped Inference/SQL Resource Exhaustion

- **Severity:** High
- **Category:** Uncontrolled Resource Consumption / Denial of Service (CWE-400, CWE-770, CWE-409)
- **Affected Files:**
  - `backend/tts_api.py` (lines 144–162)
  - `backend/upscaler/routes.py` (lines 204–215)
  - `backend/upscaler/runner.py` (lines 285–310, 554–623)
  - `backend/image_gen/generator.py` (lines 389–413, 514–521)
  - `backend/files/tabular.py` (lines 240–272, 424–539)
  - `backend/files/readers.py` & `backend/files/inspector.py` (`openpyxl` / `python-docx` / `python-pptx` without `defusedxml`)

---

## Summary

Multiple backend endpoints accept unbounded file uploads into RAM, lack upper bounds on image pixel dimensions and generation parameters, and run unconstrained DuckDB/SQLite queries on LLM-generated SQL. Because several of these routes are exposed without origin validation (and others are directly invokable by an LLM), a malicious website or prompt-injected tool call can rapidly exhaust host RAM, VRAM, CPU, or disk space and crash the local services.

---

## Root Cause

1. **Unbounded Upload Buffering in RAM & Untrusted Filename Suffix (`backend/tts_api.py:144-162`):**
   - `POST /api/transcribe` calls `contents = await file.read()` with **no size limit**, buffering arbitrarily large uploads into memory before writing them to disk.
   - `suffix = Path(file.filename).suffix or ".wav"` uses an arbitrary, unvalidated extension from the uploaded filename (not restricted to known audio formats).
2. **Unbounded Multipart Upload Buffering Before Limit Check (`backend/upscaler/routes.py:204-215`):**
   - `POST /api/upscale/upload` calls `raw_bytes = uploaded.read()` completely into RAM before `save_uploaded_image_bytes()` checks `MAX_INPUT_IMAGE_BYTES` (25 MB).
3. **Image Decompression Bomb & Uncapped Upscale Output Dimensions (`backend/upscaler/runner.py:285-310, 554-623`):**
   - A small PNG (under 25 MB) can decompress to ~89 million pixels (Pillow's default `MAX_IMAGE_PIXELS`), and upscaling by `8x` produces up to **5.7 billion pixels** (~22 GB raw RGBA buffer), immediately OOMing Pillow or filling disk space.
   - Neither input nor target output dimensions are capped.
4. **Uncapped Image Generation Parameters & Type-Error 500s (`backend/image_gen/generator.py:389-413, 514-521`):**
   - `width`, `height`, and `steps` only check `> 0`, with **no upper bounds** (e.g., `width=65536, height=65536, steps=100000` is accepted and passed straight to `sd-cli`).
   - `cfg_scale` has no `math.isfinite()` or range check; non-numeric values in `width`, `height`, `steps`, `cfg_scale`, or `seed` raise `TypeError` (HTTP `500`) instead of `ValueError` (HTTP `400`).
5. **Unbounded LLM SQL Execution (`backend/files/tabular.py:240-272, 424-539`):**
   - `query_tabular_data` executes LLM-supplied `SELECT` / `WITH` queries against DuckDB and SQLite with **no memory limit**, **no thread limit**, and **no execution timeout**.
   - A recursive CTE or multi-way Cartesian join can pin 100% CPU, exhaust host RAM, or permanently hang Flask worker threads.
6. **XML Entity Expansion Risk in Office Document Parsers (`backend/requirements.txt`, `backend/files/readers.py`):**
   - While custom XML parsing uses `_ENTITY_GUARD_RE`, `openpyxl`, `python-docx`, and `python-pptx` parse Office XML directly without `defusedxml` installed, leaving `.xlsx`/`.docx`/`.pptx` parsing exposed to internal XML entity-expansion ("billion laughs") memory bombs if a malicious file is uploaded.

---

## Security Impact

- **Host OOM / Disk Exhaustion / Backend Crash:** A cross-origin request to `/api/transcribe`, `/api/upscale/upload`, `/api/upscale/run`, or `/api/image-gen/generate`—or a single malformed/prompt-injected LLM tool call to `query_tabular_data`, `upscale_image`, or `generate_image`—can exhaust gigabytes of RAM/VRAM or freeze the local backend until manually killed.

---

## How to Fix

### 1. Stream & Cap All Multipart Uploads (`backend/tts_api.py`, `backend/upscaler/routes.py`)
- **`tts_api.py` (`transcribe_audio`):**
  - Stream `file.read(65536)` in chunks directly to `tmp_path`, tracking total bytes and aborting with HTTP `413` if it exceeds `50 * 1024 * 1024` (50 MB), deleting `tmp_path` in `finally`.
  - Allowlist `suffix.lower()` against `{".wav", ".mp3", ".m4a", ".ogg", ".opus", ".flac", ".webm", ".mp4"}` (defaulting to `.wav` or rejecting unknown extensions with HTTP `400`).
- **`upscaler/routes.py` (`upload_route`):**
  - Read at most `MAX_INPUT_IMAGE_BYTES + 1` bytes (`uploaded.stream.read(MAX_INPUT_IMAGE_BYTES + 1)`) and immediately return HTTP `413` if exceeded.
  - Also configure `app.config["MAX_CONTENT_LENGTH"]` on Flask (e.g., `210 * 1024 * 1024` to accommodate the 200 MB video upload tier while capping all other endpoints with per-route streaming caps).

### 2. Enforce Strict Pixel & Generation Parameter Bounds
- **`backend/upscaler/runner.py` & `backend/ocr.py`:**
  - Set `Image.MAX_IMAGE_PIXELS` conservatively (e.g., `25_000_000`) and explicitly validate:
    - Input dimensions: `orig_width <= 4096`, `orig_height <= 4096`, and `orig_width * orig_height <= 16_777_216` (16 MP).
    - Output dimensions after scaling: `target_width <= 16384`, `target_height <= 16384`, and `target_width * target_height <= 100_000_000` (100 MP).
- **`backend/image_gen/generator.py`:**
  - Safely parse `width`, `height`, `steps`, `cfg_scale`, `seed` (rejecting `bool` and non-numeric types with `ValueError` -> HTTP `400`).
  - Enforce hard bounds: `64 <= width <= 4096`, `64 <= height <= 4096`, `width * height <= 16_777_216`, `1 <= steps <= 150`, and `math.isfinite(cfg_scale)` with `0.0 <= cfg_scale <= 30.0`.

### 3. Constrain DuckDB & SQLite Query Execution (`backend/files/tabular.py`)
- In `_open_locked_duckdb()`:
  - Set `con.execute("SET memory_limit = '512MB'")`, `con.execute("SET threads = 2")`, and `con.execute("SET temp_directory = ''")` (or disallow unbounded temp spilling) BEFORE `SET lock_configuration = true`.
  - Use a watchdog timer thread (`threading.Timer(10.0, con.interrupt)`) around `con.execute(validated)` / `fetchmany()` so runaway SQL queries abort cleanly after 10 seconds.
- In `_query_sqlite()`:
  - Install a `con.set_progress_handler(...)` callback that checks `time.monotonic() > deadline` and returns non-zero to interrupt long-running SQLite queries after 10 seconds.

### 4. Add `defusedxml` for Office Document Safety
- Add `defusedxml` to `backend/requirements.txt` (which `openpyxl` automatically uses when present!) and pre-validate XML members inside `.docx`/`.pptx`/`.xlsx` zip containers against `DOCTYPE`/`ENTITY` declarations and zip-bomb ratios before passing them to third-party parsers.

---

## Verification & Tests

- Add backend unit tests confirming:
  - `/api/transcribe` rejects uploads > 50 MB with HTTP `413` and rejects arbitrary suffixes (e.g., `.exe`, `.py`).
  - `/api/upscale/upload` rejects uploads > 25 MB without reading unbounded streams, and `run_upscale()` rejects inputs whose scaled output exceeds the pixel cap.
  - `generate_image()` returns `ValueError` (HTTP `400`) for `width=100000`, `steps=9999`, `cfg_scale=NaN`, or string/bool values.
  - `query_tabular_data()` interrupts a recursive CTE / long query within the timeout without hanging the server.
