# LocalMind — Code Modularity & Refactoring Plan

This document identifies oversized files, mixed-responsibility modules, and cross-file duplication across `backend/` and `src/`, along with concrete split blueprints (exact target files, responsibilities, props/events, and backward-compatibility notes) so another agent can refactor any item cleanly.

---

## Table of Contents

1. [Cross-Cutting Duplication to Extract First](#1-cross-cutting-duplication-to-extract-first)
2. [Backend Split Candidates](#2-backend-split-candidates)
3. [Frontend Services, Types & Utils Split Candidates](#3-frontend-services-types--utils-split-candidates)
4. [Frontend UI Components & CSS Split Candidates](#4-frontend-ui-components--css-split-candidates)
5. [Dead Files & Boilerplate to Remove](#5-dead-files--boilerplate-to-remove)

---

## 1. Cross-Cutting Duplication to Extract First

### MOD-01: Shared Backend Cancellable Subprocess Runner (`backend/cancellable_process.py`)
- **Duplicated In:** `backend/image_gen/generator.py:55-243` and `backend/upscaler/runner.py:42-231` (~180 identical lines).
- **What to Extract:**
  - `RequestCancellationRegistry` (`request_scope`, `cancel_request`, `_prune_cancelled`)
  - `_is_client_disconnected`, `_terminate_process`, `run_cancellable_command` (with bounded output buffering and safe pipe closing).
- **Integration:** Import from `backend/cancellable_process.py` (using the dual-import pattern `if __package__:` per `AGENTS.md`) in both `image_gen/generator.py` and `upscaler/runner.py`.

### MOD-02: Shared Backend HTTP Security Helpers (`backend/http_security.py`)
- **Duplicated In:** `backend/llm_api.py` (5 copies), `backend/image_gen/routes.py`, `backend/upscaler/routes.py`, `backend/searxng/routes.py`.
- **What to Extract:**
  - `LOCAL_ORIGIN_HOSTS`, `LOCAL_ORIGIN_REGEX`, `is_allowed_local_origin(headers)` (checking `Origin`, `Sec-Fetch-Site`, and `Referer`).
  - `SAFE_FILENAME_RE` (`r"[A-Za-z0-9._-]+"`) and `resolve_safe_child(base_dir, filename)`.

### MOD-03: Shared Backend Safe Zip Extraction (`backend/archive_utils.py`)
- **Duplicated In:** `backend/image_gen/installer.py:249-257` and `backend/upscaler/installer.py:166-174`.
- **What to Extract:** `safe_extract_zip(archive_path, dest_dir, max_uncompressed_bytes=...)` with symlink rejection, path-traversal guards, zip-bomb cap, and Unix `+x` permission restoration from `zip_info.external_attr`.

### MOD-04: Centralized Frontend Backend URLs (`src/constants/api.ts`)
- **Duplicated In:** 8 services hardcode `http://localhost:5000` and `http://localhost:8000` (`ollama.service.ts`, `image-gen.service.ts`, `upscaler.service.ts`, `image-cleanup.service.ts`, `searxng.service.ts`, `web-search.service.ts`, `tts.service.ts`, `speech-recognition.service.ts`).
- **What to Extract:** Export `LLM_API_BASE_URL = 'http://localhost:5000'` and `SPEECH_API_BASE_URL = 'http://localhost:8000'` (with optional override hook for testing/custom ports).

### MOD-05: Shared Frontend DOM Event Binding & Pan/Zoom Helpers
- **`src/utils/dom-events.ts`**: Extract `bindElementEvent(currentEl, nextEl, eventName, handler)` — currently duplicated across 5 settings components (`image-gen`, `upscaler`, `voice`, `web-search-provider`, `tts`) and needed to fix `onSlChange` across 6 more components.
- **`src/utils/pan-zoom-controller.ts`**: Extract ~65 lines of duplicated wheel/pointer pan & zoom math from `localmind-fullscreen-image.tsx` (138 lines) and `localmind-fullscreen-diagram.tsx` (118 lines), adding `reset()`, `zoomIn()`, `zoomOut()`, and `Escape` handling.

---

## 2. Backend Split Candidates

### MOD-06: `backend/image_gen/generator.py` (659 lines)
- **Current Responsibilities:** Cancellation registry, subprocess runner, binary discovery, JPEG/WebP header parsing, input image resolution, dimension rounding, Ollama VRAM unload, CLI arg construction (`_generate_image_impl` is ~215 lines), and execution.
- **Proposed Split:**
  1. Move cancellation/subprocess code to `backend/cancellable_process.py` (MOD-01).
  2. Create `backend/image_gen/input_images.py`: `_parse_jpeg_size`, `_parse_webp_size`, `_inspect_image_bytes`, `_resolve_generated_image_filename`, `_resolve_input_image`, `_round_dim`, `_resolve_dimensions`, `_collect_raw_inputs`.
  3. Keep `backend/image_gen/generator.py` (~250 lines) for model resolution, extracted `_build_sd_cli_args()`, `_unload_ollama()`, and `generate_image()`.

### MOD-07: `backend/image_gen/storage.py` (642 lines)
- **Current Responsibilities:** Win32 ctypes drive/volume discovery, disk usage/writability checks, config JSON I/O, operation locking, and multi-file storage migration with rollback.
- **Proposed Split:**
  1. `backend/image_gen/drives.py`: `_normalize_drive_id`, Win32 ctypes helpers, `list_drives`, `get_drive_disk_usage`, `is_path_writable`, `_check_drive_writable`, `calculate_dir_size`.
  2. `backend/image_gen/storage_migration.py`: `_iter_files_for_move`, `_remove_empty_dirs`, `_update_moved_meta`, `move_storage`.
  3. Keep `backend/image_gen/storage.py` (~250 lines) for config I/O, active path getters, `operation_guard`/`shared_operation`, `get_storage_status`, and `set_storage_drive`. Re-export moved symbols from `storage.py` so `backend/test_image_gen.py` stays green.

### MOD-08: `backend/web_fetch.py` (640 lines) -> `backend/web_fetch/` package
- **Current Responsibilities:** SSRF IP/URL validation, custom HTML tree builder, metadata extraction, Markdown/table/list renderer, and HTTP streaming/pagination.
- **Proposed Split:**
  1. `backend/web_fetch/url_guard.py`: `_is_disallowed_ip`, `_validate_public_url`, pinned-IP transport helper.
  2. `backend/web_fetch/html_parser.py`: `_HtmlNode`, `_SimpleTreeBuilder`, `_find_first`, `_find_all`, `_extract_metadata`, tag sets.
  3. `backend/web_fetch/renderer.py`: `_collapse_inline_ws`, `_node_plain_text`, `_render_children`, `_render_table`, `_render_list`, `_render_node`, `_clean_rendered_text`, `extract_html_content`.
  4. `backend/web_fetch/fetcher.py`: `_normalize_options`, `_read_limited_response`, `_is_text_content_type`, `_slice_content`, `fetch_web_page`.
  5. `backend/web_fetch/__init__.py`: Re-export public API (`fetch_web_page`, `extract_html_content`, constants) for zero-breakage compatibility with `llm_api.py` and `test_web_fetch.py`.

### MOD-09: `backend/upscaler/runner.py` (532 lines)
- **Proposed Split:**
  1. Move cancellation/subprocess runner to `backend/cancellable_process.py` (MOD-01).
  2. Create `backend/upscaler/image_io.py`: `decode_base64_image`, `_normalize_and_save_png`, `save_uploaded_image_bytes`, `_extract_safe_image_ref`, `_resolve_source_image_path`, `_resolve_input_image`, `_save_final_image`.
  3. Keep `backend/upscaler/runner.py` (~220 lines) for parameter validation, `_resolve_model`, and `upscayl-bin` invocation.

### MOD-10: `backend/system_info.py` (496 lines) -> `backend/system_info/` package
- **Proposed Split:**
  1. `backend/system_info/proc.py`: `_run_cmd`, `_run_powershell`, `_probe_version`.
  2. `backend/system_info/hardware.py`: `_collect_cpu`, `_collect_gpus`, `_collect_memory`, `_collect_storage`, `_collect_displays`, `_collect_graphics_apis`.
  3. `backend/system_info/software.py`: `_get_uptime_seconds`, `_collect_software`.
  4. `backend/system_info/__init__.py`: `ALL_CATEGORIES`, `normalize_system_info_request`, `collect_system_info`, `stream_system_info`.

### MOD-11: `backend/image_gen/routes.py` (452 lines) & `backend/upscaler/catalog.py` (433 lines)
- **`backend/image_gen/routes.py`**: Extract a shared queue-to-SSE helper (deduplicating `stream_move_storage` and `stream_install`) and split handlers into `routes_generation.py`, `routes_storage.py`, and `routes_models.py`, registered onto `image_gen_blueprint` in `routes.py`.
- **`backend/upscaler/catalog.py`**: Keep `CATALOG_MODELS`, path helpers, `scan_installed_pairs`, and `catalog_with_disk_status` in `catalog.py` (~250 lines); extract `download_progress`, `download_model`, and `delete_model` into `backend/upscaler/model_manager.py` (mirroring `backend/image_gen/model_manager.py`).

### MOD-12: `backend/llm_api.py` (340 lines) -> Thin Bootstrap + Blueprints
- **Proposed Split:**
  1. `backend/ollama_routes.py`: Flask Blueprint for `/api/chat`, `/api/models*`, `/api/show`, `format_messages`, `stream_ollama_response`, `stream_ollama_pull`.
  2. `backend/tool_routes.py`: Flask Blueprint for `/api/tools/*` and `/api/open-explorer`.
  3. `backend/llm_api.py`: App factory registering blueprints and centralized `http_security` middleware.

---

## 3. Frontend Services, Types & Utils Split Candidates

### MOD-13: `src/services/chat.service.ts` (580 lines)
- **Current Responsibilities:** Workflow orchestration, system/image/project prompt assembly, SSE stream reading & token speed metrics, `ask_user` flow, and DOM auto-scrolling (`scrollToBottom`, `trackedScrollContainers`).
- **Proposed Split:**
  1. `src/services/chat-context.builder.ts`: `buildInstructionMessage`, `buildProjectSourceMessage`, `buildImageContextMessage`, `mapMessagesForOllama`, `isProgressOnlyResponse`.
  2. `src/services/chat-stream.reader.ts`: `readChatStream`, `ChatStreamResult`, TTFT/token-per-second calculation.
  3. `src/utils/auto-scroll.ts`: Move DOM scroll tracking (`scrollToBottom`, `trackedScrollContainers`, `autoScrollEnabled`) out of the service layer.
  4. `src/services/chat.service.ts` (~200 lines): Thin workflow orchestrator.

### MOD-14: `src/types/interfaces.ts` (497 lines)
- **Proposed Split** (keep `src/types/interfaces.ts` as a `export * from ...` barrel so zero existing imports break):
  - `src/types/chat.types.ts` (messages, parts, attachments, conversations, projects, memories, store state)
  - `src/types/settings.types.ts` (user settings, web search, SearXNG, alerts)
  - `src/types/ollama.types.ts` (Ollama models & metadata)
  - `src/types/speech.types.ts` (TTS & Whisper types)
  - `src/types/media.types.ts` (ImageGen & Upscaler types)

### MOD-15: Speech, Image-Gen, & Utility File Splits
- **`src/services/tts.service.ts` (307 lines)**: Extract `src/services/tts-voices.service.ts` (backend HTTP calls: `isPiperAvailable`, `getVoices`, `downloadVoice` reusing `sse-client.ts`, `deleteVoice`), leaving playback/caching/browser-fallback in `tts.service.ts`.
- **`src/services/image-gen.service.ts` (285 lines)**: Remove 5 redundant 1-line private wrappers around `sse-client.ts` (lines 33–51); split into `image-gen-manager.service.ts` (install/storage/models) and `image-gen.service.ts` (`generateImage`, `cancelGeneration`).
- **`src/services/speech-recognition.service.ts` (276 lines)**: Split into `src/services/whisper.service.ts` (HTTP client for port 8000 `/api/transcribe*`) and `src/services/audio-recorder.service.ts` (`MediaRecorder`, `AudioContext`, `AnalyserNode`, Web Speech API).
- **`src/utils/pdf-themes.ts` (293 lines)**: Split into `src/utils/pdf-theme-catalog.ts` (static theme definitions) and `src/utils/pdf-template.ts` (`buildCover`, `buildCss`, `ensureFonts`, HTML helpers).
- **`src/utils/utility.ts` (276 lines) & `src/utils/utils.ts` (113 lines)**: Rename `utility.ts` -> `src/utils/map-widget.ts` (100% MapLibre/map-stream logic) and `utils.ts` -> `src/utils/format.ts` (deduplicating `bytesToGbMb` vs `formatBytes`).

---

## 4. Frontend UI Components & CSS Split Candidates

### MOD-16: `localmind-settings-image-gen` (889 lines TSX + 467 lines CSS)
- **Path:** `src/components/localmind-settings/localmind-settings-image-gen/`
- **Proposed Sub-Components:**
  1. `localmind-image-gen-storage`: `@Prop()` `storage`, `selectedDrive`, `isBusy`, `moveProgress`; `@Event()` `driveChange`, `moveRequested`, `deleteRemainingModels`.
  2. `localmind-image-gen-engine-card`: `@Prop()` `status`, `installing`, `uninstalling`, `confirmUninstall`; `@Event()` `install`, `uninstall`, `backendChange`.
  3. `localmind-image-gen-models-list`: `@Prop()` `models`, `modelsDir`, `loading`, `downloadingModels`, `defaultModelId`, `driveFreeBytes`; `@Event()` `download`, `delete`, `setDefault`, `refresh`.
- Keep `localmind-settings-image-gen` as the state/API coordinator (~200 lines) and split its 467-line CSS file across the sub-components.

### MOD-17: `localmind-settings-upscaler` (641 lines TSX + 334 lines CSS)
- **Path:** `src/components/localmind-settings/localmind-settings-upscaler/`
- **Proposed Sub-Components:**
  1. `localmind-upscaler-engine-card`: `@Prop()` `status`, `installing`, `uninstalling`; `@Event()` `install`, `uninstall`.
  2. `localmind-upscaler-preferences`: `@Prop()` `scale`, `format`, `tileSize`, `gpuId`; `@Event()` `preferenceChange`.
  3. `localmind-upscaler-models-list`: `@Prop()` `models`, `defaultModelId`, `downloadingModels`, `loading`; `@Event()` `download`, `delete`, `setDefault`, `refresh`.

### MOD-18: `localmind-message` (582 lines TSX + 632 lines CSS)
- **Path:** `src/components/localmind-message/`
- **Proposed Split:**
  1. `src/utils/tool-status.ts`: Extract `getToolStatus()` (~90 lines of pure tool status label/icon mapping).
  2. `localmind-code-execution-block`: `@Prop()` `call`, `executionResult`, `open`; `@Event()` `toggleOpen`.
  3. `localmind-generated-image-card`: `@Prop()` `attachment`; `@Event()` `openFullscreen`. Owns the `sl-select` download menu ref cleanly (also fixes BUG-17).
  4. `localmind-diagram-card`: `@Prop()` `diagram`, `messageId`; `@Event()` `openFullscreen`. Owns async Mermaid rendering & cancellation token.
  5. Split `localmind-message.css` (632 lines) along those same component boundaries.

### MOD-19: `localmind-composer` (487 lines TSX + 322 lines CSS)
- **Path:** `src/components/localmind-composer/`
- **Proposed Split:**
  1. `src/utils/file-attachment-validator.ts`: Deduplicate the ~75 lines of file validation shared between `processDroppedFiles` and `onFilesSelected`.
  2. `localmind-dictation-bar`: `@Prop()` `isListening`, `isTranscribing`, `usesBrowserSpeechRecognition`, `elapsedTime`, `analyser`; `@Event()` `cancelRecording`, `doneRecording`.

### MOD-20: `localmind-app` (484 lines TSX)
- **Path:** `src/components/localmind-app/localmind-app.tsx`
- **Proposed Split:**
  1. `src/utils/display-messages.ts`: Extract the pure `getDisplayMessages(messages)` workflow-grouping logic (~65 lines) for easy unit testing.
  2. `localmind-chat-view`: Extract the `.chat-layout` shell (toolbar, message list, scroll container, composer) receiving `models`, `selectedModel`, `requestIsPending`, `isWritingAnswer`, `thinkingLevel`, and `ollamaRunning` as props.

### MOD-21: Remaining Large Settings Components
- **`localmind-settings-voice.tsx` (458 lines)**: Split into `localmind-whisper-status-card` and `localmind-whisper-models-grid`, keeping performance dropdowns in parent.
- **`localmind-settings-web-search-provider.tsx` (450 lines)**: Extract `localmind-searxng-manager` (~230 self-contained lines for local SearXNG install/start/stop/restart/uninstall; `@Prop() endpoint`, `@Event() useLocalEndpoint`, `clearLocalEndpoint`).
- **`localmind-settings-tts.tsx` (397 lines)**: Extract `localmind-tts-voice-table` (`@Prop() mode: 'installed' | 'available'`, `voices`, `defaultVoiceId`, `downloadingVoices`, `previewingVoiceId`, `deletingVoiceId`; `@Event() preview`, `setDefault`, `install`, `delete`).

---

## 5. Dead Files & Boilerplate to Remove

- **0-byte empty component files:**
  - `src/components/localmind-attached-file-card/localmind-attached-file-card.tsx` & `.css`
  - `src/components/localmind-citation/localmind-citation.tsx` & `.css`
  - `src/components/localmind-image-preview/localmind-image-preview.tsx` & `.css`
  - `src/components/localmind-code-download/localmind-code-download.css`
- **Dead CSS block:** `src/components/localmind-app/localmind-app.css:124-197` (marked `/* To clean up: */`).
- **Starter boilerplate:** `package.json:17-20` (`"./my-component"` export pointing to nonexistent component).
