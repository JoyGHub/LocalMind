# LocalMind — Problems & Bugs Analysis

This document catalogs concrete bugs, race conditions, memory/resource leaks, cross-platform defects, and reliability issues identified across LocalMind's backend (`backend/`) and frontend (`src/`). Each item includes exact file paths, line numbers, symbols, root causes, and actionable fix steps so another agent can implement and verify the fix directly.

---

## Table of Contents

1. [Critical Bugs](#1-critical-bugs)
2. [High-Severity Bugs](#2-high-severity-bugs)
3. [Medium-Severity Bugs](#3-medium-severity-bugs)
4. [Low-Severity Bugs & Dead Code](#4-low-severity-bugs--dead-code)

---

## 1. Critical Bugs

### BUG-01: Broken Stencil JSX `onSlChange` / `onSlInput` Event Bindings
- **Area:** Frontend (`src/components/`)
- **Files & Lines:**
  - `src/components/localmind-delete-modal/localmind-delete-modal.tsx:106` (`render`)
  - `src/components/localmind-settings/localmind-settings-tts/localmind-settings-tts.tsx:397, 214` (`render`, `commitCurrentValues`)
  - `src/components/localmind-settings/localmind-settings-general/localmind-settings-general.tsx:77` (`render`)
  - `src/components/localmind-settings/localmind-settings-appearance/localmind-settings-appearance.tsx:86` (`render`)
  - `src/components/localmind-settings/localmind-settings-model/localmind-settings-model.tsx:80, 108, 137` (`render`)
  - `src/components/localmind-project-sources-modal/localmind-project-sources-modal.tsx:237, 255` (`render`)
- **Root Cause:** In Stencil JSX, `onSlChange` registers a listener for camelCase `slChange` rather than Shoelace's kebab-case `sl-change` event (and `onSlInput` listens for `slInput` instead of `sl-input`).
- **Impact:**
  - Checking *"Delete all chats in this project"* in `localmind-delete-modal` never updates `this.deleteChats` (it stays `false`).
  - Changing the Default Voice dropdown in `localmind-settings-tts` never updates `this.activeDefaultVoice` (and `commitCurrentValues()` reads `this.activeDefaultVoice` instead of `this.ttsSelectEl?.value`, so the change is lost even on Save).
  - Language, theme, and model dropdowns fail to fire live change handlers.
- **How to Fix:**
  1. Remove `onSlChange` / `onSlInput` JSX attributes on `<sl-checkbox>`, `<sl-select>`, and `<sl-input>`.
  2. Attach `sl-change` / `sl-input` listeners via `ref` callbacks (following the pattern in `src/components/localmind-composer/localmind-composer.tsx:64-70`), detaching any previous element listener when `el` changes or becomes `null`.
  3. Remove all attached listeners in `disconnectedCallback()`.
  4. In `localmind-settings-tts.tsx:214` (`commitCurrentValues`), also fall back to `this.ttsSelectEl?.value` when committing the selected voice.
- **Verification:** Add/update Stencil unit specs that dispatch `new CustomEvent('sl-change', { bubbles: true })` on the Shoelace elements and assert state updates; run `npx.cmd stencil test --spec`.

---

### BUG-02 (fixed): `move_storage` Rollback Causes Permanent Data Loss on Post-Commit Cleanup Error
- **Area:** Backend (`backend/image_gen/storage.py`)
- **Location:** `backend/image_gen/storage.py:689-745` (`move_storage`)
- **Root Cause:** `_write_config()` commits the new storage drive at lines 689–694 and deletes source files at lines 707–711, all inside the same `try ... except Exception:` block. If an error occurs after source files have been deleted (e.g., during the second `_write_config()` at lines 726–731 or `_remove_empty_dirs`), the `except Exception:` rollback handler (lines 733–745) unlinks all newly copied destination files (`created_dest_files`), destroying both copies.
- **How to Fix:**
  1. Introduce `committed = False` before the `try` block and set `committed = True` immediately after `_write_config()` commits the new drive at line 694 (before deleting any source files).
  2. In `except Exception:`, only unlink `created_dest_files` and revert config if `not committed`.
  3. Move post-commit source cleanup (`unlink` + `_remove_empty_dirs`) into a separate non-destructive cleanup phase that logs/reports warnings rather than rolling back destination files.
- **Verification:** Add a unit test in `backend/test_image_gen.py` that mocks `_remove_empty_dirs` or the second `_write_config` to raise `OSError` and asserts destination files remain intact. Run `python -m unittest backend.test_image_gen`.

---

### BUG-03 (fixed): Infinite Hang & Grandchild Process Leak in `stream_code_execution`
- **Area:** Backend (`backend/code_execution.py`)
- **Location:** `backend/code_execution.py:215-328` (`stream_code_execution`)
- **Root Cause:**
  1. On timeout (lines 285–290) and in `finally` (lines 315–320), only `process.kill()` is called. Any grandchild processes spawned by user/LLM code inherit stdout/stderr pipe file descriptors and stay alive.
  2. Because the read loop waits `while len(finished_streams) < 2:` (line 284), a surviving grandchild holding a pipe open prevents EOF forever—hanging the loop so `finally:` is never reached.
  3. `output[name] += text` (line 300) has no size limit (memory exhaustion on noisy loops).
  4. Closing `process.stdout`/`process.stderr` in `finally` (lines 324–325) while `read_pipe` is blocked in `pipe.read(4096)` raises an uncaught `ValueError`/`OSError` in the daemon thread.
  5. `tempfile.TemporaryDirectory(..., dir=execution_root)` (line 215) creates temp dirs inside `CODE_PACKAGES_DIR / language` (which is on `sys.path`). On Windows, lingering handles raise `PermissionError` in `__exit__` before yielding the `complete` event.
- **How to Fix:**
  1. Spawn the subprocess in a new process group (`start_new_session=True` on POSIX; `CREATE_NEW_PROCESS_GROUP` + Windows Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` or `taskkill /F /T /PID <pid>` on Windows) and kill the entire process tree on timeout/cancel.
  2. After `timed_out = True` and killing the process tree, allow a brief drain grace period (e.g., 0.5s) and then `break` out of the read loop.
  3. Cap accumulated `output[name]` (e.g., 1 MB per stream, appending a truncation notice) and validate `len(code) <= 256 * 1024`.
  4. Catch `(OSError, ValueError)` inside `read_pipe()`.
  5. Create temp dirs in the OS temp directory (outside `CODE_PACKAGES_DIR / language`) and pass `ignore_cleanup_errors=True` (supported in Python 3.10+).
- **Verification:** Add tests in `backend/test_code_execution.py` for grandchild spawning + timeout and excessive stdout output. Run `python -m unittest backend.test_code_execution`.

---

### BUG-04 (fixed): `image_gen` Broken on Linux/macOS (`sd-cli` Not Executable & Wrong Fallback Binary)
- **Area:** Backend (`backend/image_gen/`)
- **Location:**
  - `backend/image_gen/installer.py:114-122, 380-381` (`find_binary`, `install`)
  - `backend/image_gen/generator.py:259-267` (`_find_binary`)
  - `backend/image_gen/storage.py:637-667` (`move_storage`)
- **Root Cause:**
  1. `zipfile.ZipFile.extractall()` strips Unix execute bits. `installer.py:380-381` only runs `os.chmod(..., | 0o111)` on `sd-server`, never on `sd-cli`, causing `PermissionError` when `generator.py` invokes `sd-cli` on Linux/macOS.
  2. `generator.py:263` falls back to `sd-server` if `sd-cli` is missing, then passes `sd-cli` flags (`-p`, `-o`, `-W`, `-H`), which `sd-server` does not execute as a one-shot CLI.
  3. `storage.py:637-667` copies files via raw `open("rb")`/`open("wb")` without `shutil.copymode()`, stripping `+x` from binaries during storage moves on Linux/macOS.
- **How to Fix:**
  1. In `installer.py`, `chmod +x` both `sd-cli` and `sd-server` (or restore Unix mode bits from `zip_info.external_attr >> 16` inside `safe_extract`).
  2. In `generator.py:_find_binary()`, search only for `sd-cli.exe` / `sd-cli` and verify `sd-cli` is present in `installer.py`.
  3. In `storage.py:move_storage()`, call `shutil.copymode(src_file, part_file)` before `os.replace(part_file, dst_file)`.
- **Verification:** Add unit tests in `backend/test_image_gen.py` asserting `_find_binary` does not return `sd-server` and `move_storage` preserves mode bits.

---

## 2. High-Severity Bugs

### BUG-05 (fixed): Unhandled Tool Exceptions Crash Chat Workflow & Leave Stuck `running: true` Tool Cards
- **Area:** Frontend (`src/services/tool.service.ts`)
- **Location:** `src/services/tool.service.ts:20-91` (`ToolService.executeToolCalls`)
- **Root Cause:**
  1. `await targetTool.execute(...)` (line 50) has no `try/catch`. Any tool that throws (`execute_code`, `install_code_module`, `get_system_info`, `fetch_web_page`, `add_memory`, `search_memories`, `get_all_memories`, `search_nearby_places`, `search_place_by_query`) aborts the entire `ChatService.executeWorkflow` instead of returning a tool error payload for the LLM to handle.
  2. If `publishProgress` (line 28) already pushed a `toolMessage` with `running: true` before `execute` threw, that card remains permanently stuck spinning in the UI.
  3. If the LLM hallucinates an unknown tool name, `if (targetTool)` (line 21) silently skips it without emitting a `role: 'tool'` message, breaking Ollama tool-call/result pairing.
- **How to Fix:**
  1. Wrap `targetTool.execute(...)` in `try/catch`. Re-throw only when `context?.signal?.aborted || (error instanceof Error && error.name === 'AbortError')`.
  2. For all other errors, serialize `{ error: message, running: false }`, update the existing progress `toolMessage` (or push a new one), and commit it to DB.
  3. When `!targetTool`, push and commit a `role: 'tool'` message with `JSON.stringify({ error: \`Unknown tool "${call.function.name}"\` })`.
- **Verification:** Add specs in `src/services/chat.service.spec.ts` (or a new `tool.service.spec.ts`) covering a throwing tool with prior progress and an unknown tool name.

---

### BUG-06 (fixed): Streaming, Abort, and Conversation-Switch Race Conditions in `ChatService`
- **Area:** Frontend (`src/services/chat.service.ts`)
- **Location:** `src/services/chat.service.ts:79-407, 410-532, 547-570` (`executeWorkflow`, `readChatStream`, `addMessage`, `attachToLastMessage`)
- **Root Cause:**
  1. `executeWorkflow` (lines 97–98) overwrites `this.chatController = controller` without aborting any previously active `this.chatController`, allowing overlapping streams to interleave mutations on `state.activeMessages`.
  2. UI mutations (`pushMessageToUI`/`updateMessageInUI` at lines 264, 279, 300, 340, 362, 379) do not verify `state.activeConversationId === conversationId`, and the `catch` block calls `this.addMessage(...)` (line 371) which reads global `state.activeConversationId!` (line 550), writing errors into a newly switched conversation.
  3. `readChatStream` (lines 410–532) never calls `reader.cancel()` / `reader.releaseLock()` in a `finally` block on abort or error, leaking the stream lock and keeping the backend HTTP connection open.
  4. `attachToLastMessage` (lines 564–570) does not `await` or catch `storeService.commitMessageToDB(...)`.
- **How to Fix:**
  1. Call `this.chatController?.abort()` at the start of `executeWorkflow` before assigning the new `AbortController`.
  2. Guard every UI state mutation with `if (state.activeConversationId === conversationId)` and pass explicit `conversationId` into `addMessage()`.
  3. In `readChatStream`, bind `const onAbort = () => void reader.cancel(); signal?.addEventListener('abort', onAbort, { once: true });` and clean up `signal?.removeEventListener('abort', onAbort); reader.releaseLock();` in `finally`.
  4. Make `attachToLastMessage` `async` and `await` `storeService.commitMessageToDB(...)`.
- **Verification:** Add tests in `src/services/chat.service.spec.ts` for switching conversations mid-stream and aborting an active stream.

---

### BUG-07 (fixed): Multi-Round Tool Calls Attach Map Widgets to Wrong Message & Overwrite Earlier Attachments
- **Area:** Frontend (`src/services/tool.service.ts`, `src/services/chat.service.ts`)
- **Location:**
  - `src/services/tool.service.ts:17, 23-25, 67` (`executeToolCalls`)
  - `src/services/chat.service.ts:101, 291, 313, 337` (`executeWorkflow`)
- **Root Cause:**
  1. `state.activeMessages.find(m => m.role === 'assistant' && m.workflowId === workflowId)` (line 23) finds the **first** assistant message of the workflow instead of the **latest**, attaching round 2–5 map widgets to round 1's message.
  2. `detectedAttachment` is a single scalar. If a workflow invokes `generate_image` twice or `generate_image` + `render_diagram`, the first attachment is overwritten and its generated image file is orphaned on disk.
- **How to Fix:**
  1. Change `.find(...)` at `tool.service.ts:23` to `[...state.activeMessages].reverse().find(...)`.
  2. Support `attachments?: MessageAttachment[]` on `Message` (keeping `attachment` for backward compatibility) or attach each round's attachment to that round's assistant message.

---

### BUG-08 (fixed): `StoreService` Races on `startTempChat`, `deleteConversation`, and `commitMessageToDB`
- **Area:** Frontend (`src/store/store.ts`)
- **Location:** `src/store/store.ts:125-131, 222-232, 287-294` (`startTempChat`, `deleteConversation`, `commitMessageToDB`)
- **Root Cause:**
  1. `startTempChat` does not clear `state.activeProjectId`, `state.projectConversations`, or `state.activeProjectSources`, nor increment `this.projectSelectionId`.
  2. `deleteConversation` does not increment `this.conversationSelectionId` when deleting the active conversation, allowing an in-flight `switchConversation` to repopulate `state.activeMessages`.
  3. `commitMessageToDB` checks global `state.isTemporaryChat` instead of whether `message.conversationId` is temporary, and calls `await this.loadConversations()` on every single message write (8–10 full DB queries per multi-tool turn).
- **How to Fix:**
  1. In `startTempChat`, reset `activeProjectId = null`, `projectConversations = []`, `activeProjectSources = []`, and increment `this.projectSelectionId`.
  2. In `deleteConversation`, increment `this.conversationSelectionId` when `state.activeConversationId === id`.
  3. Track `temporaryConversationId` (or check `!message.conversationId`) in `commitMessageToDB`, and update `state.conversations` `updatedAt`/ordering in memory rather than reloading the entire table on every intermediate tool message.

---

### BUG-09 (fixed): FastAPI Event-Loop Blocking in `tts_api.py`
- **Area:** Backend (`backend/tts_api.py`)
- **Location:** `backend/tts_api.py:162, 185-193, 199, 211-221, 229, 244-248` (`transcribe_status`, `list_transcribe_models`, `delete_transcribe_model`, `unload_transcribe_model`)
- **Root Cause:** All four routes are `async def` yet call synchronous blocking methods directly on the asyncio event loop (`self._lock` acquisition blocked during long transcriptions, `subprocess.run(["nvidia-smi"])`, 6 synchronous `download_model(..., local_files_only=True)` calls, `shutil.rmtree()` on up to 1.6 GB, and `gc.collect()`). This freezes `/health`, `/tts`, and all concurrent requests. Additionally, lines 162, 199, and 229 use deprecated `asyncio.get_event_loop()`.
- **How to Fix:**
  1. Convert those 4 routes to synchronous `def` (so FastAPI runs them in its threadpool) or wrap each call with `await asyncio.to_thread(...)`.
  2. Replace `asyncio.get_event_loop()` with `asyncio.get_running_loop()`.
- **Verification:** Run `python -m unittest backend.test_whisper_stt` and `python -m unittest backend.test_tts_voices`.

---

### BUG-10 (fixed): Unhandled `RecursionError`, `LookupError`, `OverflowError`, and Tarpit Timeout in `web_fetch.py`
- **Area:** Backend (`backend/web_fetch.py`)
- **Location:** `backend/web_fetch.py:92-120, 194-207, 222-511, 568-587, 659-712` (`_SimpleTreeBuilder`, `_normalize_options`, `_render_node`, `_read_limited_response`, `fetch_web_page`)
- **Root Cause:**
  1. Deeply nested HTML (>1000 tags) triggers unhandled `RecursionError` (HTTP 500) during recursive tree traversal/rendering.
  2. `response_bytes.decode(response_encoding, errors="replace")` (line 712) is outside the `try` block and crashes with `LookupError` on unknown `charset` headers.
  3. `int(max_length)` / `int(start_index)` (lines 201, 206) crash with `OverflowError`/`ValueError` on `float('inf')`/`float('nan')`.
  4. `timeout` is applied per-read rather than as a total deadline across redirects and streaming chunks, enabling slow-drip tarpit DoS.
- **How to Fix:**
  1. Cap HTML nesting depth (e.g., `MAX_HTML_DEPTH = 128`) in `_SimpleTreeBuilder.handle_starttag()`.
  2. Catch `LookupError` around `.decode(response_encoding, ...)` and fall back to `"utf-8"`.
  3. Validate `math.isfinite(...)` before casting `max_length` / `start_index` to `int`.
  4. Track `deadline = time.monotonic() + timeout` across redirects and check `time.monotonic() > deadline` inside `_read_limited_response()`.
- **Verification:** Add edge-case tests in `backend/test_web_fetch.py` and run `python -m unittest backend.test_web_fetch`.

---

### BUG-11 (fixed): 32-bit Integer Overflow in Windows Uptime & Locale Decode Failures in `system_info.py`
- **Area:** Backend (`backend/system_info.py`)
- **Location:** `backend/system_info.py:47-61, 389-404` (`_run_cmd`, `_get_uptime_seconds`)
- **Root Cause:**
  1. `ctypes.windll.kernel32.GetTickCount64()` (line 394) does not set `restype = ctypes.c_ulonglong`. `ctypes` defaults to signed 32-bit `c_int`, causing `uptime_seconds` to overflow to negative numbers after 24.8 days of uptime.
  2. `_run_cmd()` (line 51) uses `text=True` without `encoding="utf-8", errors="replace"`, raising `UnicodeDecodeError` on non-UTF-8 Windows codepages.
- **How to Fix:**
  1. Set `get_tick = ctypes.windll.kernel32.GetTickCount64; get_tick.restype = ctypes.c_ulonglong; ms = get_tick()`.
  2. Pass `encoding="utf-8", errors="replace"` to `subprocess.run()` in `_run_cmd()`.

---

### BUG-12: Destructive Wipe Before Download & Broken Platform Selection in Engine Installers
- **Area:** Backend (`backend/image_gen/installer.py`, `backend/upscaler/installer.py`)
- **Location:**
  - `backend/image_gen/installer.py:72-101, 222-245, 349` (`detect_hardware`, `select_assets`, `install`)
  - `backend/upscaler/installer.py:276-288` (`_install_unlocked`)
- **Root Cause:**
  1. Both installers delete `install_dir` **before** downloading the new release zip. A network drop, GitHub rate limit, or disk-full error destroys the previously working engine.
  2. In `image_gen/installer.py:222-235`, the macOS `cpu` and `else` branches contain identical `*bin-darwin-macos-*-arm64.zip` matching, breaking Intel Macs (`x86_64`).
  3. On Linux (`installer.py:96-101, 236-245`), `detect_hardware()` never checks `nvidia-smi` yet advertises `"cuda"`, while `select_assets()` has no Linux CUDA branch—silently downloading Vulkan while recording `"backend": "cuda"`.
- **How to Fix:**
  1. Download and extract into a staging directory (`temp_dir / "staging"`), verify the binary exists, then atomically swap (`install_dir` -> backup, staging -> `install_dir`, remove backup).
  2. Differentiate macOS `x86_64` vs `arm64` asset patterns, and either add Linux `nvidia-smi` detection + CUDA asset matching or remove `"cuda"` from Linux `availableBackends`.

---

### BUG-13: Orphaned `.part` Files on SSE Client Disconnect (`GeneratorExit`)
- **Area:** Backend (`image_gen`, `upscaler`, `tts`, `searxng`)
- **Locations:**
  - `backend/image_gen/model_manager.py:113` (`download_model`)
  - `backend/upscaler/catalog.py:424` (`download_model`)
  - `backend/tts/voice_manager.py:157` (`download_voice`)
  - `backend/searxng/routes.py:72-96` (`install`)
- **Root Cause:** Cleanup (`part.unlink(missing_ok=True)` and `_install_state` reset) lives inside `except Exception:`. When an SSE client disconnects mid-stream, Python raises `GeneratorExit` (a `BaseException`, **not** an `Exception`), bypassing cleanup—leaving multi-GB `.part` files on disk and `_install_state` stuck at `"installing"` forever.
- **How to Fix:** Track `completed = False`, set `completed = True` after atomic `os.replace(part, target)`, and clean up `part` (and reset `_install_state` if still `"installing"`) inside a `finally:` block whenever `not completed`.

---

### BUG-14: Concurrency Race Conditions & Missing Locks Across Media Backends
- **Area:** Backend (`whisper_stt.py`, `image_gen/`, `upscaler/`, `tts/`)
- **Locations & Fixes:**
  1. **`backend/whisper_stt.py:236-240, 352-364, 412-429`**: `shutil.rmtree(cache_dir)` in `delete_model_by_id()` runs outside `self._lock`, racing with `load_model()`/`download_model_by_id()`. `_unload_unlocked()` also fails to reset `self._actual_device = None` and `self._actual_compute_type = None`. **Fix:** Perform `shutil.rmtree` under `self._lock`, guard concurrent downloads, and reset device state in `_unload_unlocked()`.
  2. **`backend/image_gen/storage.py:163-169, 507-537`**: `set_storage_drive()` does not acquire `operation_guard` (TOCTOU gap), and `_write_config()` uses a fixed `.tmp` filename without a lock. **Fix:** Wrap public `set_storage_drive()` in `operation_guard` and write config via `tempfile.NamedTemporaryFile(dir=CONFIG_FILE.parent, delete=False)` + `os.replace`.
  3. **`backend/tts/voice_manager.py:23-36, 74-204`**: Concurrent downloads collide on `<voice>.part`, and `delete_voice()` races with `get_piper_voice()` (which loads `PiperVoice` outside `_voice_cache_lock`, allowing a deleted voice to be inserted into `_voice_cache`). **Fix:** Add a per-`voice_id` lock and re-check `model_path.is_file()` under `_voice_cache_lock` before caching.
  4. **`backend/upscaler/catalog.py:356-493`, `upscaler/installer.py:48-51, 345-363`, `upscaler/routes.py:105-138`**: Missing concurrency locks between downloads/deletes/uninstalls/upscale runs; `_INSTALL_STATE` mutated without a lock; second concurrent `POST /install` queues behind `_INSTALL_LOCK` and runs a duplicate install instead of returning `409 Conflict`. **Fix:** Add an operation guard + `_STATE_LOCK` and return `409` if an install is already active.
  5. **`backend/image_gen/generator.py:608` & `backend/upscaler/runner.py:598`**: Unlimited concurrent `sd-cli` / `upscayl-bin` GPU processes can OOM VRAM. **Fix:** Serialize GPU inference with a `threading.Semaphore(1)` (or lock).

---

### BUG-15: Memory Leaks in UI Components (`URL.createObjectURL`, `TtsService.onStateChange`, 60fps Re-Render)
- **Area:** Frontend (`src/components/`, `src/services/`)
- **Locations & Fixes:**
  1. **`src/components/localmind-attached-files/localmind-attached-files.tsx:28`**: Calls `URL.createObjectURL(file)` inside `render()` and never revokes it, leaking a `blob:` URL on every re-render. **Fix:** Maintain a `Map<File, string>` updated in `@Watch('files')`, reuse URLs, revoke removed entries, revoke all in `disconnectedCallback()`, and add a stable `key` to `.file-card`.
  2. **`src/components/localmind-listen-card/localmind-listen-card.tsx:12, 43, 61-87, 125, 177-207`**:
     - Sets `TtsService.onStateChange` and never clears it in `disconnectedCallback()`.
     - Mutates non-mutable `@Prop() content` in `show()`.
     - `renderVisualizer` mutates `@State() visualizerLevels` at **60fps**, triggering a full Shadow DOM re-render (re-creating hundreds of word `<span>`s) 60 times/sec.
     - Untracked `setTimeout(..., 50)` in `handleSliderChange` and uncleaned `bindRangeElement(null)`.
     - **Fix:** Support multi-subscriber `subscribe/unsubscribe` on `TtsService`, make `content` `@Prop({ mutable: true })` (or `@State()`), update visualizer bars imperatively via refs or `<canvas>` (reusing `Uint8Array` buffers), clear timers, and handle `el === null` in `bindRangeElement`.
  3. **`src/components/localmind-settings/localmind-settings-tts/localmind-settings-tts.tsx:31-51`**: `disconnectedCallback()` checks `if (this.previousTtsStateChange)` before restoring `TtsService.onStateChange` — when `previousTtsStateChange` was `undefined`, the callback is never cleared. **Fix:** Unconditionally restore `TtsService.onStateChange = this.previousTtsStateChange` (or use `subscribe/unsubscribe`).
  4. **`src/services/tools/generate-pdf.tool.ts:257` & `src/services/llm-attachment.service.ts:16-18`**: `URL.createObjectURL(blob)` created for generated PDFs is converted to base64 but never revoked via `URL.revokeObjectURL`. **Fix:** Revoke `blobUrl` in a `finally` block inside `LlmAttachmentService.processGeneratedAttachment`.

---

### BUG-16: `retryMessage` Has No `try/catch/finally` & `getInstalledModels` Fails Atomically
- **Area:** Frontend (`src/components/localmind-app/localmind-app.tsx`)
- **Location:** `src/components/localmind-app/localmind-app.tsx:275-332, 376-413` (`retryMessage`, `applyDefaultModel`, `getInstalledModels`)
- **Root Cause:**
  1. `retryMessage` calls `await chatService.retryAssistantResponse(...)` without `try/catch/finally`. If it throws, `this.requestIsPending` and `this.isWritingAnswer` stay `true` forever, locking the composer.
  2. `getInstalledModels` uses `Promise.all(models.map(m => ollamaService.getModelInfo(m.model)))` with no per-model `catch`. One failing `/api/show` rejects the whole list, falsely setting `this.ollamaRunning = false` and clearing `this.models = []`.
  3. `applyDefaultModel()` does not clear `this.selectedModel` when `this.models` is empty.
  4. Line 411 passes raw `error` object to `Alert.error(error)` instead of a string message.
- **How to Fix:** Wrap `retryMessage` in `try/catch/finally` guarded by `requestId === this.requestId`; catch per-model `getModelInfo` errors individually (defaulting `capabilities: []`); clear `this.selectedModel` when `models.length === 0`; stringify errors before `Alert.error(...)`.

---

### BUG-17: `localmind-message` Download Format Menu Never Works for Live-Generated Images
- **Area:** Frontend (`src/components/localmind-message/localmind-message.tsx`)
- **Location:** `src/components/localmind-message/localmind-message.tsx:58-64` (`componentDidLoad`)
- **Root Cause:** `sl-select` is attached to `this.downloadMenuEl` only once in `componentDidLoad()`. When `generate_image` finishes during live streaming and attaches `message.attachment` to an already-mounted message component, `this.downloadMenuEl` did not exist at `componentDidLoad()`, so the download format menu never fires until page reload.
- **How to Fix:** Replace the `componentDidLoad()` attachment with a `setDownloadMenuElement(el)` `ref` callback that detaches any old listener and attaches `sl-select` to the new element, and clean up in `disconnectedCallback()`.

---

### BUG-18: `TtsService` Cache Corruption, Overlapping Requests, & Infinite `rAF` Loop
- **Area:** Frontend (`src/services/tts.service.ts`)
- **Location:** `src/services/tts.service.ts:38-46, 68-85, 103-112, 142-174, 192-258`
- **Root Cause:**
  1. `cachedText` and `cachedCacheKey` are updated *before* `generateAndPlayPiperAudio` succeeds. On failure/abort, `cachedCacheKey` points to the new text while `cachedUrl` still points to the old audio—causing future calls to play the wrong clip.
  2. `await this.isPiperAvailable()` is unguarded by a monotonic request ID, allowing rapid `speak()` calls to race and overwrite `this.abortController` without aborting the first fetch.
  3. `startSmoothUIUpdate` reschedules `requestAnimationFrame` unconditionally even when `currentAudio` is paused or `null` (runs forever if `play()` rejects).
  4. `downloadVoice` duplicates SSE parsing and does not reject on `stage === 'error'`.
- **How to Fix:** Only update cache fields after `response.blob()` succeeds; guard `speak()`/`previewVoice()` with a monotonic `speakRequestId`; only re-schedule `rAF` while `this.currentAudio && !this.currentAudio.paused`; reuse `readSseStream` in `downloadVoice` and throw on `stage === 'error'`.

---

## 3. Medium-Severity Bugs

### BUG-19: `AudioRecorderService` Stream Leaks, Hanging `stopRecording`, & `finally` Error Masking
- **Location:** `src/services/speech-recognition.service.ts:97-224` (`startRecording`, `stopRecording`, `cancelRecording`, `cleanup`, `transcribeAudio`)
- **Root Cause:** `startRecording` does not clean up an active recording first; `stopRecording` lacks an `onerror` handler (can hang forever); `cancelRecording` does not clear `onstop` before calling `stop()`; `transcribeAudio`'s `finally` awaits `this.unloadModel()` without `try/catch` (masking the real result/error if unload fails); `audioContext.close()` rejection is unhandled.
- **Fix:** Call `this.cancelRecording()` at the top of `startRecording`; clear `onstop`/`onerror`/`ondataavailable` in `cancelRecording`; reject on `onerror` in `stopRecording`; wrap `unloadModel()` in `try/catch` inside `finally`; use `void this.audioContext.close().catch(() => {})`.

### BUG-20: Composer Dictation Race Conditions, IME Enter Bug, & Global Drop Intercept
- **Location:** `src/components/localmind-composer/localmind-composer.tsx:24, 224-255, 282-323, 415, 456`
- **Root Cause:**
  1. No session counter/in-flight guard on `toggleMicrophone()` / `finishRecordingAndTranscribe()`: cancelling or unmounting during transcription still mutates `this.promptText` and can auto-submit.
  2. Line 456 uses deprecated `onKeyPress` without `event.isComposing`, submitting prompts prematurely during CJK IME composition.
  3. `@Listen('drop', { target: 'document' })` intercepts file drops even when a modal (e.g., `localmind-project-sources-modal`) is open.
  4. `attachedFiles!: File[]` has no default `= []`.
- **Fix:** Add a `recordingSessionId` checked after every `await`; switch to `onKeyDown` with `if (event.isComposing) return;`; ignore document drops when another modal is open; initialize `attachedFiles: File[] = []`.

### BUG-21: `ImageCleanupService` Loses Failed `keepalive` Deletions on Page Unload
- **Location:** `src/services/image-cleanup.service.ts:72-127, 142-179` (`postDeleteBatch`, `deleteImageRefs`, `flushPendingDeletions`)
- **Root Cause:** When `keepalive: true` is used on `beforeunload`/`pagehide`, the tab may close before `await Promise.all(...)` finishes, so `enqueuePending(failedPaths)` never runs. Also `postDeleteBatch` only retries `>= 500` (dropping `408`/`429`), and `flushPendingDeletions` does not re-check for items enqueued mid-flush.
- **Fix:** For `keepalive: true` + `queueOnFailure: true`, synchronously enqueue `normalizedRefs` *before* firing `fetch`, then remove succeeded paths when the promise settles. Retry `408` and `429`, and loop `flushPendingDeletions` if new items arrived mid-flush.

### BUG-22: `SearXNG` Triggers Live Upstream Searches on Every Status Poll & Holds Lock for 15s
- **Location:** `backend/searxng/process_manager.py:18, 46-88` (`HEALTH_URL`, `health_check`, `start`) and `backend/searxng/installer.py:162-173, 238`
- **Root Cause:**
  1. `HEALTH_URL` hits `/search?q=test&format=json`, executing real upstream Google/Bing/DDG queries on every `GET /api/searxng/status` poll.
  2. `start()` holds `_process_lock` across the entire 15s polling loop (blocking all status requests), discards stderr to `DEVNULL`, and hardcodes `"within 15 seconds"`.
  3. `existing_repo = REPO_DIR.exists()` fails permanently after an interrupted clone; `shutil.rmtree(..., onerror=...)` is deprecated in Python 3.12+.
- **Fix:** Point `HEALTH_URL` to `/healthz` (or `/`); release `_process_lock` while polling `health_check()`; capture stderr for diagnostics; check `(REPO_DIR / ".git").is_dir()`; use `onexc` on Python >= 3.12.

### BUG-23: `geo_tools.py` Overpass Pagination Returns Arbitrary Unsorted Places & `null` Param Crashes
- **Location:** `backend/geo_tools.py:35-46, 71-81, 144-158, 176-182, 222-286, 369` & `backend/llm_api.py:211-238`
- **Root Cause:**
  1. Line 226 requests `out center tags {min(offset + limit + 1, 1000)};` from Overpass, which returns arbitrary unsorted nodes—so `limit=10` in a 20 km radius can miss nearby places.
  2. `llm_api.py:212, 237` uses `data.get("radius", DEFAULT)` which returns `None` if JSON sends `{"radius": null}`, raising `OutOfRangeError`.
  3. `_address()`/`_photon_address()` crash if OSM/Photon tags contain `int` values; `_unique_places()` crashes if `name` is non-string; `_prepare_results()` does not check `math.isfinite(rating)`.
  4. `_request_json()` reads unbounded bytes via `urlopen` without `errors="replace"`, and `search_place_by_query()` leaks raw `urllib` exceptions.
- **Fix:** Request a larger Overpass sample (`min(max(offset + limit + 1, 200), 1000)`) before distance-sorting; handle explicit `None` defaults in `llm_api.py`; coerce `str(value)` and check `math.isfinite`; switch `_request_json()` to `httpx` with a 5 MB cap and clean error wrapping.

### BUG-24: `llm_api.py` JSON Type Crashes, Unclosed Ollama Streams, & SDK Mismatch
- **Location:** `backend/llm_api.py:178-203, 243-294, 324-369`
- **Root Cause:**
  1. `data = request.get_json(silent=True) or {}` crashes with `AttributeError` if JSON body is a list/primitive instead of a dict.
  2. `format_messages()` crashes with `TypeError` if `history` is not a list of dicts.
  3. `stream_ollama_response()` and `stream_ollama_pull()` do not close the Ollama `stream` in `finally:` on client disconnect, leaving Ollama generating tokens after abort.
  4. `show_model()` calls `res.model_dump()` unconditionally; `stream_ollama_pull()` calls `dict(chunk)`; SSE responses omit `Cache-Control: no-cache, no-transform`; `search_web_route()` lacks a generic `except Exception` JSON 500 handler.
- **Fix:** Validate `isinstance(data, dict)` and `isinstance(history, list)`; close Ollama streams in `finally:`; support both `model_dump()` and `dict()`; add `Cache-Control: no-cache, no-transform` to SSE responses; wrap `search_web_route()` errors in JSON.

### BUG-25: `tts_api.py` Temp-File Leak, Cache-Key Collision, Unbounded Cache, & Shared Future Cancel
- **Location:** `backend/tts_api.py:70-125, 132-143, 224-241`
- **Root Cause:** `run_piper()` leaks `tmp_path` on failure and `cleanup_cache()` never cleans `TMP_DIR`; `text_hash()` concatenates `text + voice` with no separator; `cleanup_cache()` only runs once at startup; disconnecting caller #1 can cancel `inflight[key]` for caller #2; `tts_endpoint()` returns `500` instead of `400` on `ValueError`.
- **Fix:** Unlink `tmp_path` on failure and prune `TMP_DIR` + cache periodically with a size/count cap; add `b"\x00"` separator in `text_hash()`; wrap shared futures with `asyncio.shield(future)`; map `ValueError` to HTTP `400`.

### BUG-26: `web_search.py` Premature Slicing, Parser Bug, & Non-Finite Scores
- **Location:** `backend/web_search.py:19-60, 80-110, 175, 256, 260-291, 303-310`
- **Root Cause:** `_domains()` keeps empty strings from `"*."`; `_search_duckduckgo()` and `_search_searxng()` slice `[:max_results]` *before* domain filtering; `_DuckDuckGoParser` stops snippet capture on nested `<a>`/`<div>`/`<td>` and never calls `parser.close()`; `_decode_duckduckgo_url` uses `endswith("duckduckgo.com")` (matches `evilduckduckgo.com`); `bool`/`NaN`/`Inf` pass `isinstance(..., (int, float))`.
- **Fix:** Filter empty domains; remove premature `[:max_results]` slices; track tag depth and call `parser.close()`; check exact host or `.duckduckgo.com`; validate `not isinstance(v, bool) and math.isfinite(v)`.

### BUG-27: Subprocess Pipe-Close Deadlock & Unbounded Output in `image_gen` & `upscaler`
- **Location:** `backend/image_gen/generator.py:194-243, 274`, `backend/upscaler/runner.py:182-231`, `backend/image_gen/installer.py:143-149`, `backend/upscaler/routes.py:242-244`, `backend/tts/voice_manager.py:15`
- **Root Cause:**
  1. `_drain_pipe` reads unbounded output into RAM and `finally:` closes pipes even if daemon reader threads are still blocked (can deadlock `pipe.close()` on Windows).
  2. `image_gen/installer.py:143-149` hardcodes `installState.status = "idle"` even during active installs.
  3. `image_gen/generator.py:274` hardcodes `http://localhost:11434/api/generate` instead of respecting `OLLAMA_HOST`.
  4. `upscaler/routes.py:242-244` serves upscaled images only from `_active_generated_images_dir()` while delete checks `get_all_generated_images_dirs()`.
  5. `tts/voice_manager.py:15` `_voice_cache` grows unboundedly (~100–200 MB per ONNX voice).
- **Fix:** Cap drained output (e.g., last 64 KB) and join reader threads after process termination before closing pipes; track live install state in `image_gen/installer.py`; read `OLLAMA_HOST`; align upscaler serve/delete dir lookup; make `_voice_cache` an LRU `OrderedDict` (max 3–4 voices).

### BUG-28: Frontend Tool Fetch Robustness, Missing `upscale_image` `image_id`, & `ImageGenService.downloadModel` Silent Failure
- **Locations:**
  - `src/services/image-gen.service.ts:285-298`: `downloadModel` does not check `lastProgress?.stage === 'error'` and silently resolves on download failure.
  - `src/services/tools/upscale-image.tool.ts:51-72, 80`: `execute` reads `args?.image_id`, but `parameters.properties` omits `image_id`, preventing models from targeting earlier images.
  - `src/services/tools/install-code-module.tool.ts:46-52`, `execute-code.tool.ts:24`, `search-web.tool.ts:44-45`, `get-weather.tool.ts:21,106-114,132-135` (also has a duplicate `fetchCoordinates(city)` call at line 108 and missing `if (!weatherRes.ok)` at line 133), `get-crypto-price.tool.ts:29`, `get-world-time.tool.ts:28`, `get-wikipedia.tool.ts:28`, `get-country-info.tool.ts:62`: missing `context?.signal`, unvalidated string args, and unsafe `await response.json()` on non-JSON error responses.
  - `src/utils/utility.ts:212-275` (`readMapToolStream`): missing `try/finally { reader.releaseLock(); }`, `reader.cancel()` on abort, and `try/catch` around `JSON.parse`.
- **Fix:** Throw on `stage === 'error'` in `ImageGenService.downloadModel`; add `image_id` to `upscaleImageTool` schema; pass `context?.signal` and use `parseApiErrorResponse` across all tools; remove duplicate geocoding in `get-weather.tool.ts`; add `try/finally` stream cleanup in `readMapToolStream`.

### BUG-29: PDF.js Worker Leak & `ACCEPTED_FILE_EXTENSIONS` Mismatch
- **Location:** `src/services/attachment.service.ts:32-44, 63-79` & `src/constants/constants.ts:28-137`
- **Root Cause:** `extractPdfText` never calls `await pdf.destroy()` in `finally` (leaking PDF.js workers). `ACCEPTED_FILE_EXTENSIONS` advertises `.docx`, `.xlsx`, `.pptx`, `.epub`, `.mp3`, `.mp4`, etc., which `extractTextFromFile` immediately rejects.
- **Fix:** Call `await pdf.destroy()` in a `finally` block; derive `ACCEPTED_FILE_EXTENSIONS` from the actually supported text extensions + `pdf`.

### BUG-30: UI Component Bugs (`localmind-map`, `localmind-models`, `localmind-settings`, `localmind-message-actions`, `localmind-attachment-overlay`)
- **`src/components/localmind-map/localmind-map.tsx:18-33, 58`**: Missing `@Watch('mapData')` (map never updates when prop changes) and unguarded `this.mapData.places.length` in `render()`. **Fix:** Add `@Watch('mapData')` and `if (!this.mapData) return null;`.
- **`src/components/localmind-models/localmind-models.tsx:119, 136`**: `viewModelfile()` calls `http://localhost:11434/api/show` directly instead of `ollamaService.getModelInfo()` (port 5000 proxy), and regex `/FROM\s+([A-Za-z]:\\[^\r\n]+)/` only matches Windows paths. **Fix:** Route through `ollamaService.getModelInfo()` and match POSIX + Windows paths.
- **`src/components/localmind-models/localmind-model-download-section.tsx:36-45`**: Uses `onInput` (misses Shoelace `sl-clear` button) and lacks `Enter` key submit.
- **`src/components/localmind-settings/localmind-settings.tsx:55-57`**: `handleSave` selector omits `localmind-settings-web-search`.
- **`src/components/localmind-settings/localmind-settings-general/localmind-settings-general.tsx:15, 31-41, 97`**: `instructionInputEls` array is never truncated on delete, causing stale ref reads.
- **`src/components/localmind-settings/localmind-settings-image-gen/localmind-settings-image-gen.tsx:100-120, 794`** & **`localmind-settings-upscaler.tsx:153-171`** & **`localmind-settings-voice.tsx:106-120`**: Async methods lack `isDisconnected` guard and `try/catch` around `getStatus()`/`getModels()`; download button in `image-gen` does not disable on `this.isBusy`.
- **`src/components/localmind-message-actions/localmind-message-actions.tsx:47`**: `<sl-copy-button from={this.message.id} value={this.message.content}>` references an ID inside the parent's Shadow DOM (unreachable). **Fix:** Remove `from={this.message.id}`.
- **`src/components/localmind-attachment-overlay/localmind-attachment-overlay.tsx:13-32`**: Triggers on text drags (not just files) and `dragCounter` can go negative. **Fix:** Check `event.dataTransfer?.types?.includes('Files')` and clamp `Math.max(0, this.dragCounter - 1)`.

---

## 4. Low-Severity Bugs & Dead Code

### BUG-31: Non-Functional Appearance Settings & Empty `src/global/app.css`
- **Location:** `src/global/app.css` (0 bytes), `src/index.html:35`, `src/components/localmind-settings/localmind-settings-appearance/localmind-settings-appearance.tsx`
- **Root Cause:** `src/index.html` hardcodes `<body class="sl-theme-light">`, `app.css` is empty, and `theme` / `accentColor` settings are persisted to `localStorage` but never applied to the DOM.
- **Fix:** Implement CSS custom properties and theme/accent application in `src/global/app.css` and `SettingsService` (also covered in `ui-ux-improvements.md` and `new-features.md`).

### BUG-32: `src/global/app.ts` Missing `<sl-skeleton>`, Duplicate Imports, & CDN Version Mismatch
- **Location:** `src/global/app.ts:7-19, 30`
- **Root Cause:** `<sl-skeleton>` is used in `localmind-settings-image-gen.tsx:881-882` but never registered in `app.ts`. `button.js`, `menu.js`, and `menu-item.js` are imported twice. `setBasePath` pins `@shoelace-style/shoelace@2.15.0` while `package.json` installs `^2.20.1`.
- **Fix:** Register `skeleton.js`, remove duplicate imports, and point `setBasePath` to local `/assets/shoelace` (already copied by `stencil.config.ts:28-31`!).

### BUG-33: `image-download.ts` Missing `response.ok`, Sync `revokeObjectURL`, & Unsupported Canvas Formats
- **Location:** `src/utils/image-download.ts:28-74`
- **Fix:** Check `if (!response.ok)`, defer `URL.revokeObjectURL(downloadUrl)` with `setTimeout(..., 1000)`, and restrict `ImageDownloadFormat` to browser-supported canvas formats (`png`, `jpg`, `webp`).

### BUG-34: `system_info.py` Sequential Blocking, Drive-Letter Hang, & Linux/macOS Gaps
- **Location:** `backend/system_info.py:147-262, 299-313, 324-350, 389-436`
- **Fix:** Parallelize independent hardware/software probes with `ThreadPoolExecutor` and avoid calling `nvidia-smi` twice; filter `A:\–Z:\` with `GetDriveTypeW == DRIVE_FIXED` on Windows; fall back to `python3`/`sys.executable` on Linux/macOS; add `sysctl`/`vm_stat` fallbacks on macOS.

### BUG-35: `code_execution.py` Import-Time `node` Lookup & Unsynchronized Module Installs
- **Location:** `backend/code_execution.py:54-56, 110-193`
- **Fix:** Resolve `shutil.which("node")` dynamically in `JavaScriptRunner.command()`, and protect `install_code_module()` with a per-language `threading.Lock`.

### BUG-36: `localmind-welcome` Untracked Timers, Unused Dexie `settings` Table, & Dead Files
- **`src/components/localmind-welcome/localmind-welcome.tsx:27-33`**: Store `setTimeout` IDs and clear them in `disconnectedCallback()`.
- **`src/components/localmind-app/localmind-app.tsx:36, 348-358`**: Remove unused `pollInterval` and track startup timers.
- **`src/services/database.service.ts:9, 173`**: Guard `updatedAt` with `Math.max(existing?.updatedAt ?? 0, message.timestamp)` in `addMessage`; remove or use the unused `db.settings` table.
- **Dead 0-byte component files**: Delete empty stub files `src/components/localmind-attached-file-card/`, `src/components/localmind-citation/`, `src/components/localmind-image-preview/`, `src/components/localmind-code-download/localmind-code-download.css`, dead CSS block in `src/components/localmind-app/localmind-app.css:124-197`, and leftover `"./my-component"` export in `package.json:17-20`.
