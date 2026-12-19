# LocalMind — Performance Optimization Analysis & Implementation Guide

This document provides a full-stack performance engineering audit of LocalMind (`src/` StencilJS frontend, `backend/llm_api.py` Flask API, and `backend/tts_api.py` FastAPI speech service) approached with a **game-optimization mindset**: minimal cold-boot payload, zero main-thread stalls, strict 16.6 ms (60 fps) frame budgets during token streaming, viewport culling for long chats, lazy resource loading, and lean backend startup.

Every recommendation is grounded in the current codebase with exact file paths, line numbers, measured bundle sizes, and step-by-step implementation instructions.

---

## Executive Summary & Measured Baseline

Inspecting the current `www/build/` output and startup/runtime paths reveals four major bottlenecks that dominate load time and frame time:

| Bottleneck | Measured / Observed Cost | Root Cause |
| --- | --- | --- |
| **Massive initial JS payload** | `localmind-app.entry.js`: **4,324 KB**, `localmind-message.entry.js`: **1,572 KB**, `utility-*.js`: **1,042 KB**, `katex-*.js`: **609 KB**, `app-globals-*.js`: **487 KB** (~8+ MB JS parsed up front) | Static top-level imports of `mathjs`, `html2pdf.js`, `maplibre-gl`, full `highlight.js` (~190 languages), `katex`, and 26 Shoelace components on boot. |
| **Blocking boot waterfall** | Splash screen blocks until IndexedDB + `GET /api/models` + **N parallel `POST /api/show`** (each returning full Modelfile/template/license) + `Notification.requestPermission()` all resolve | `localmind-app.tsx:314-366` awaits everything sequentially before setting `isAppReady = true`. |
| **Per-token full-chat re-render storm** | At 60–120 tok/s, **every token** re-clones every message in the chat, re-runs `marked` + `hljs` + `katex`, rebuilds DOM via `innerHTML`, walks every text node with `TreeWalker`, and fires `scrollTo({ behavior: 'smooth' })` | Unthrottled `storeService.updateMessageInUI` (`chat.service.ts:555`) + `getDisplayMessages()` cloning `{ ...message }` on every render (`localmind-app.tsx:379-435`) + `animateTextFrom()` (`localmind-message.tsx:140-170`). |
| **Heavy backend cold start** | `tts_api.py` eagerly imports `ctranslate2`, `faster_whisper`, and `huggingface_hub` at import time and runs with `--reload` watcher | `backend/whisper_stt.py:67-69` + `package.json:37`. |

---

## Table of Contents

1. [Startup & Critical-Path Boot (Fast Cold Load)](#1-startup--critical-path-boot-fast-cold-load)
2. [Bundle Splitting & Lazy Asset Loading (Small Initial Payload)](#2-bundle-splitting--lazy-asset-loading-small-initial-payload)
3. [60 fps Streaming & Render-Loop Optimization (Frame Budget)](#3-60-fps-streaming--render-loop-optimization-frame-budget)
4. [Long-Conversation Culling, DOM & GPU Memory](#4-long-conversation-culling-dom--gpu-memory)
5. [IndexedDB, State & Image Storage Efficiency](#5-indexeddb-state--image-storage-efficiency)
6. [Backend Cold-Start, Caching & Streaming Throughput](#6-backend-cold-start-caching--streaming-throughput)
7. [Build Pipeline & Dev-Loop Speed](#7-build-pipeline--dev-loop-speed)
8. [Implementation Roadmap & Verification Benchmarks](#8-implementation-roadmap--verification-benchmarks)

---

## 1. Startup & Critical-Path Boot (Fast Cold Load)

### PERF-01: Unblock First Paint — Decouple Splash Screen from Ollama Model Discovery
- **Impact:** Critical | **Effort:** Low
- **Affected Files:**
  - `src/components/localmind-app/localmind-app.tsx:314-377`
  - `src/store/store.ts:24-28`
- **Current Bottleneck:**
  `initializeLocalMind()` (`localmind-app.tsx:314-332`) runs:
  1. `await storeService.initApp()` (which itself awaits `loadConversations()` and then sequentially awaits `loadProjects()` in `store.ts:25-26`).
  2. `await this.getInstalledModels()` (`localmind-app.tsx:355-377`), which fetches `/api/models` and then fires **N separate `POST /api/show` requests** for every installed model. If Ollama is cold, busy, or offline (connection refused / timeout), the splash screen stays frozen.
  3. `await NotificationService.requestPermission()`, which can block on browser permission prompts.
  4. Only after all of the above finishes does `isAppReady = true` run.
- **How to Implement:**
  1. Parallelize `storeService.initApp()` (`store.ts:24-28`):
     ```ts
     async initApp() {
       await Promise.all([this.loadConversations(), this.loadProjects()]);
       void imageCleanupService.flushPendingDeletions();
     }
     ```
  2. Render the shell immediately after `storeService.initApp()` resolves (typically <30 ms from local IndexedDB). Set `this.isAppReady = true; this.showSplash = false;` right away—or remove the artificial `setTimeout(..., 0)` nesting (`localmind-app.tsx:326-331`).
  3. Load `this.getInstalledModels()` in the background (`void this.getInstalledModels()`), showing a small inline loading state in the model selector until models arrive.
  4. Cache the last known model list + capabilities (keyed by `model + digest`) in `localStorage` so the UI immediately displays the user's `defaultModel` on boot and reconciles in the background once `/api/models` responds.
  5. Defer `NotificationService.requestPermission()` until the first time the user actually sends a prompt (or clicks a settings toggle), never on cold boot.

### PERF-02: Eliminate Render-Blocking External CDNs & CSS `@import`
- **Impact:** High | **Effort:** Low
- **Affected Files:**
  - `src/index.html:9-20`
  - `src/global/app.ts:30`
  - `src/components/localmind-message/localmind-message.css:1`
  - `stencil.config.ts:21-41`
- **Current Bottleneck:**
  1. `src/index.html:9,12` loads Shoelace `light.css` and KaTeX `katex.min.css` synchronously from `cdn.jsdelivr.net` (blocking first paint on DNS + TLS + network RTT, or hanging when offline).
  2. `src/index.html:17-18` uses `@import url('https://fonts.googleapis.com/...')` inside `<style>`, which is the slowest possible way to load fonts (prevents preload scanner discovery and downloads full variable font ranges `100..900` for two font families).
  3. `localmind-message.css:1` has `@import url('https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.9.0/styles/github.min.css')` inside a Shadow DOM stylesheet—triggering a stylesheet sub-resource check for every shadow root instance.
  4. `src/global/app.ts:30` points `setBasePath(...)` to `cdn.jsdelivr.net` even though `stencil.config.ts:27-30` already copies `@shoelace-style/shoelace/dist/assets` to `www/assets/shoelace`!
- **How to Implement:**
  1. Copy `@shoelace-style/shoelace/dist/themes/light.css` (and `dark.css`), `katex/dist/katex.min.css` + `katex/dist/fonts/`, and `highlight.js/styles/github.min.css` into `www/assets/` via `stencil.config.ts`.
  2. Point `src/global/app.ts:30` to `setBasePath('/assets/shoelace')`.
  3. Replace the CDN `<link>` tags in `src/index.html` with local `/assets/...` paths, and lazy-load `katex.min.css` only when math syntax (`$`) is actually rendered (see `PERF-04`).
  4. Self-host only the needed Inter weights (`400`, `500`, `600`, `700`) as WOFF2 in `src/assets/fonts/` with `font-display: swap`, or use the native system UI font stack (`system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`) for zero font-download latency.
  5. Replace `localmind-message.css:1`'s remote `@import` with a local `/assets/hljs-github.min.css` (or inline the ~2 KB highlight token rules directly into `localmind-message.css` so zero extra HTTP requests occur).

---

## 2. Bundle Splitting & Lazy Asset Loading (Small Initial Payload)

In game terms, this is **asset streaming**: never load boss-level textures (PDF generator, 190 syntax grammars, WebGL map engine, computer algebra system) on the title screen.

### PERF-03: Dynamic-Import Heavy Tool Dependencies (`mathjs`, `html2pdf.js`, `dompurify`)
- **Impact:** Critical (~3.0–3.5 MB shaved off `localmind-app.entry.js`) | **Effort:** Low
- **Affected Files:**
  - `src/services/tools/calculator.tool.ts:2` (`import { evaluate } from 'mathjs'`)
  - `src/services/tools/convert-units.tool.ts:2` (`import { unit } from 'mathjs'`)
  - `src/services/tools/generate-pdf.tool.ts:2-4` (`import { marked }`, `import DOMPurify`, `import html2pdf from 'html2pdf.js'`)
  - `src/services/tools/index.ts`
- **Current Bottleneck:**
  `localmind-app.tsx` imports `chatService` → `toolService` → `tools/index.ts`, which statically imports every tool file. Because `calculator.tool.ts`, `convert-units.tool.ts`, and `generate-pdf.tool.ts` statically import `mathjs` and `html2pdf.js` (`html2canvas` + `jspdf` + `canvg`), Rollup bundles all ~3.5 MB directly into `localmind-app.entry.js` (**4,324 KB**).
- **How to Implement:**
  Follow the exact lazy-loader pattern already used in `src/services/diagram.service.ts` (`mermaid`) and `src/services/attachment.service.ts` (`pdfjs-dist`):
  1. In `calculator.tool.ts` and `convert-units.tool.ts`, move `mathjs` behind a cached dynamic import inside `execute()`:
     ```ts
     let mathjsPromise: Promise<typeof import('mathjs')> | undefined;
     const getMathjs = () => (mathjsPromise ??= import('mathjs'));
     ```
     *(Bonus: import only `create` + minimal factories or use `evaluate`/`unit` dynamically so `mathjs` lives in its own on-demand chunk.)*
  2. In `generate-pdf.tool.ts`, dynamically import `marked`, `dompurify`, and `html2pdf.js` inside `execute()` via `Promise.all([import('marked'), import('dompurify'), import('html2pdf.js')])`.
  3. Keep tool metadata (`name`, `description`, `parameters`) synchronous so `getOllamaToolsSchema()` remains zero-latency and synchronous, while heavy execution libraries load only if and when the LLM invokes that specific tool.

### PERF-04: Replace Full `highlight.js` & Eager `katex` with Core + On-Demand Loading
- **Impact:** High (~1.4 MB shaved off `localmind-message.entry.js`) | **Effort:** Medium
- **Affected Files:**
  - `src/services/markdown.service.ts:1-3, 37, 56-57`
  - `src/components/localmind-message/localmind-message.tsx:2, 342-352`
- **Current Bottleneck:**
  1. Both `markdown.service.ts:3` and `localmind-message.tsx:2` do `import hljs from 'highlight.js'`, pulling in all ~190 language grammars (~1 MB minified) and running `hljs.highlightAuto(text)` (which tests the snippet against dozens of grammars!) whenever a code block has no language tag.
  2. `markdown.service.ts:2` statically imports `katex` (**608.5 KB**) even when a conversation contains zero math.
- **How to Implement:**
  1. Switch to `highlight.js/lib/core` and register only the ~15–20 common languages (`javascript`, `typescript`, `python`, `json`, `bash`, `css`, `xml`/`html`, `sql`, `java`, `cpp`, `csharp`, `go`, `rust`, `yaml`, `markdown`, `diff`).
  2. For unrecognized languages, either dynamically import `highlight.js/lib/languages/${lang}` on demand or render escaped plain code instead of calling `hljs.highlightAuto()` (which is both huge and slow).
  3. Share a single `highlightCode()` helper from `markdown.service.ts` and remove the duplicate `import hljs` from `localmind-message.tsx:2`.
  4. Lazy-load `katex` only when `markdown` actually contains `$`:
     - On first math token, trigger `import('katex')` + inject local `katex.min.css` once, then re-render the affected message (or preload `katex` asynchronously in `requestIdleCallback` after initial paint).

### PERF-05: Isolate `maplibre-gl` Out of `src/utils/utility.ts`
- **Impact:** High (~1.0 MB isolated to `<localmind-map>` only) | **Effort:** Low
- **Affected Files:**
  - `src/utils/utility.ts:1` (`import maplibregl, ... from 'maplibre-gl'`)
  - `src/components/localmind-map/localmind-map.tsx:2`
- **Current Bottleneck:**
  `utility-*.js` is **1,041.8 KB** because `src/utils/utility.ts:1` statically imports `maplibre-gl`. Any module importing a runtime helper from `utility.ts` drags the entire WebGL map engine into its dependency graph.
- **How to Implement:**
  1. Split `MapWidgetData` / `MapWidgetEventDetail` types into `src/types/map.types.ts` (pure TypeScript types—zero runtime bytes).
  2. Move the MapLibre runtime helpers into `src/services/map-renderer.service.ts` and load `maplibre-gl` via `await import('maplibre-gl')` inside `localmind-map.tsx`'s `componentDidLoad()`.
  3. Result: `maplibre-gl` (1 MB+) is only downloaded and parsed when an assistant message actually renders a map widget.

### PERF-06: Trim & Defer Shoelace Registration in `src/global/app.ts`
- **Impact:** Medium (~150–300 KB off initial parse) | **Effort:** Low
- **Affected Files:**
  - `src/global/app.ts:1-30`
- **Current Bottleneck:**
  1. Duplicate side-effect imports exist on lines 12 & 14 (`button.js`), 7 & 18 (`menu.js`), and 8 & 19 (`menu-item.js`).
  2. Heavy, rarely-opened modal/settings-only Shoelace components (`color-picker.js`, `qr-code.js`, `range.js`, `switch.js`, `checkbox.js`, `card.js`, `progress-bar.js`, `details.js`, `copy-button.js`) are eagerly loaded into `app-globals-*.js` (**486.5 KB**) before first paint.
- **How to Implement:**
  1. Remove duplicate imports immediately.
  2. Keep only first-paint shell components (`button`, `icon`, `icon-button`, `select`, `option`, `dropdown`, `menu`, `menu-item`, `tooltip`, `textarea`, `alert`, `spinner`) in `src/global/app.ts`.
  3. Dynamically import modal/settings-only Shoelace components (`color-picker`, `qr-code`, `range`, `switch`, `checkbox`, `progress-bar`) inside the `componentWillLoad()` of `localmind-settings`, `localmind-message-share-card`, and `localmind-models` (or preload them in `requestIdleCallback` after the app is interactive).

---

## 3. 60 fps Streaming & Render-Loop Optimization (Frame Budget)

During LLM generation, local GPU models frequently emit **50–150 tokens/second**. Treating token streaming like a game loop (fixed 60 Hz frame tick, dirty-flagging only the active entity, zero per-frame garbage collection of static entities) eliminates UI lag and CPU spikes.

### PERF-07: Coalesce Streaming Tokens to `requestAnimationFrame` (16 ms Frame Batching)
- **Impact:** Critical | **Effort:** Low
- **Affected Files:**
  - `src/services/chat.service.ts:535-556, 691-715`
- **Current Bottleneck:**
  In `readChatStream()` (`chat.service.ts:535-556`), every single SSE `data:` line calls `storeService.updateMessageInUI(assistantMessageId, updates)` and `this.scrollToBottom()`.
  - At 100 tok/s, this triggers 100 store mutations, 100 Stencil re-renders of `localmind-app`, and 100 `scrollTo({ behavior: 'smooth' })` calls per second.
  - Calling `scrollTo({ behavior: 'smooth' })` on every token repeatedly restarts the browser's smooth-scroll animation, causing jittery scroll stutter and forced synchronous layout (`scrollHeight` / `clientHeight` reads).
- **How to Implement:**
  1. Buffer incoming `thinkingText`, `responseText`, and `messageParts` in local variables inside `readChatStream()`.
  2. Schedule at most **one** `requestAnimationFrame` flush per frame (`flushScheduled` flag) that calls `storeService.updateMessageInUI(assistantMessageId, pendingUpdates)` once per frame (~60 Hz max, or throttle to 30–50 ms for long Markdown responses).
  3. Always flush synchronously right before returning from `readChatStream()` (and when `tool_calls` arrive) so no trailing tokens are ever delayed or lost.
  4. During streaming, use `messagesContainer.scrollTop = messagesContainer.scrollHeight` (instant snap, zero animation fighting) instead of `behavior: 'smooth'`; reserve `behavior: 'smooth'` only for discrete user actions (sending a new prompt).

### PERF-08: Memoize `getDisplayMessages()` & Stabilize Props in `localmind-app.tsx`
- **Impact:** Critical | **Effort:** Medium
- **Affected Files:**
  - `src/components/localmind-app/localmind-app.tsx:379-435, 468-484`
  - `src/store/store.ts:242-244`
- **Current Bottleneck:**
  1. `localmind-app.tsx:439` calls `this.getDisplayMessages()` inside `render()`. For every message in `state.activeMessages`, it executes `displayMessages.push({ ...message })` (`line 431`)—allocating a **brand-new object reference** for every historical message on every single frame!
  2. `localmind-app.tsx:474-480` computes `executionMessages={message.workflowId ? state.activeMessages.filter(...) : []}` inline, creating a **brand-new array reference** for every message on every render.
  3. Because Stencil compares `@Prop()` by reference (`===`), **every `<localmind-message>` in the entire conversation re-renders on every streamed token**, re-running `MarkdownService.render()`, `hljs.highlight()`, `katex.renderToString()`, and `componentDidRender()`.
- **How to Implement:**
  1. Compute derived `displayMessages` and a `Map<string, Message[]>` of `executionMessagesByWorkflowId` only when `state.activeMessages` changes, and **preserve object identity** for any message/workflow whose source `Message` references did not change (a simple WeakMap/Map cache keyed by `message.id` or `workflowId` + source message references).
  2. Use a shared frozen `EMPTY_ARRAY: Message[] = []` constant for messages without `workflowId` or execution messages so Stencil sees `oldProp === newProp` and skips re-rendering untouched messages completely.
  3. Only pass `history` to `<localmind-message>` when the message actually contains an `ask_user` tool call (or look up the pending question state in `localmind-app`), so historical messages don't invalidate when `state.activeMessages` grows.

### PERF-09: Cache Parsed Markdown HTML & Remove O(N) `TreeWalker` DOM Mutation on Every Token
- **Impact:** Critical | **Effort:** Medium
- **Affected Files:**
  - `src/services/markdown.service.ts:83-86`
  - `src/components/localmind-message/localmind-message.tsx:140-170, 212-233, 474`
- **Current Bottleneck:**
  1. `MarkdownService.render(part.content)` re-parses the entire accumulated Markdown string from byte 0 on every render, including re-running `hljs.highlight()` on already-completed code blocks and `katex.renderToString()` on already-completed equations.
  2. `localmind-message.tsx:140-170` (`componentDidRender`) reads `content.textContent` across all `.assistant-response-content` nodes, then runs `animateTextFrom()` (`lines 212-233`), which creates a `TreeWalker` over **every text node** in the rendered HTML, splits text nodes, and wraps them in `<span class="assistant-response-token">`—only for Stencil's next `innerHTML` assignment to destroy and recreate the entire subtree 16 ms later!
- **How to Implement:**
  1. Add a bounded LRU cache (e.g., 200 entries) in `MarkdownService.render(markdown)` keyed by the exact string so completed messages and unchanged text parts hit O(1) cache instantly.
  2. **Incremental block rendering during streaming**: Split `part.content` into completed top-level Markdown blocks (paragraphs, closed fenced code blocks, lists) vs the single active trailing block using `marked.lexer(content)`.
     - Completed blocks are rendered once and cached by `(block.raw)`—their DOM nodes and syntax highlighting are **never** re-parsed or replaced while subsequent blocks stream in!
     - Only the final active block re-parses as tokens arrive.
  3. Replace `animateTextFrom()`'s `TreeWalker` DOM-splitting with either:
     - A lightweight CSS opacity fade on the newly appended trailing block (zero `TreeWalker`, zero `splitText` layout thrashing), OR
     - Only run `animateTextFrom` on the single active trailing block container, never on completed blocks or historical messages.
  4. Avoid `hljs.highlight()` inside streaming unclosed code fences until the fence closes (or throttle highlighting to every 150 ms while streaming a code block).

### PERF-10: Optimize Wheel Forwarding & Scroll Listeners
- **Impact:** Low–Medium | **Effort:** Low
- **Affected Files:**
  - `src/components/localmind-app/localmind-app.tsx:189-203`
  - `src/services/chat.service.ts:696-707`
- **Current Bottleneck:**
  1. `handleMainWheel()` (`localmind-app.tsx:189-203`) calls `getComputedStyle(target)` and reads `scrollHeight`/`clientHeight` on ancestors inside a non-passive wheel handler on every mouse wheel tick, forcing synchronous style recalculation.
  2. `chat.service.ts:698` attaches a `scroll` listener without `{ passive: true }`.
- **How to Implement:**
  1. Short-circuit `handleMainWheel()` immediately if the wheel event already originated inside `.messages` (the 95% case—let the browser's compositor thread handle native scrolling without JS involvement!).
  2. Add `{ passive: true }` to the `scroll` listener in `chat.service.ts:698`.

---

## 4. Long-Conversation Culling, DOM & GPU Memory

In games, off-screen geometry is frustum-culled and distant LODs are simplified. In a 100-message chat with code blocks, Mermaid SVGs, images, and WebGL maps, rendering everything live consumes hundreds of MB of RAM and stalls layout.

### PERF-11: Viewport Culling via `content-visibility: auto` (and Optional Virtualization)
- **Impact:** High (for long chats) | **Effort:** Low
- **Affected Files:**
  - `src/components/localmind-message/localmind-message.css`
  - `src/components/localmind-app/localmind-app.css`
- **Current Bottleneck:**
  Every `<localmind-message>` in `state.activeMessages` stays fully laid out and painted in the browser's render tree even when scrolled thousands of pixels above the viewport.
- **How to Implement:**
  1. Add CSS containment to `<localmind-message>` host / `.message`:
     ```css
     :host {
       display: block;
       content-visibility: auto;
       contain-intrinsic-size: auto 180px;
     }
     ```
     This instructs Chromium/Blink to skip layout, style, and paint for all off-screen messages automatically while preserving native Ctrl+F search and scrollbars.
  2. For extreme conversations (>150 messages), add windowed rendering (render the latest 40 messages + a "Load earlier messages" sentinel via `IntersectionObserver`).

### PERF-12: Lazy Image Decoding & WebGL Context Budget for `<localmind-map>`
- **Impact:** Medium–High | **Effort:** Low
- **Affected Files:**
  - `src/components/localmind-message/localmind-message.tsx:512-515, 582`
  - `src/components/localmind-map/localmind-map.tsx`
- **Current Bottleneck:**
  1. User-attached images and generated image previews (`localmind-message.tsx:512, 582`) decode eagerly on the main thread.
  2. Browsers cap active WebGL contexts at ~8–16 per tab. Multiple `<localmind-map>` widgets in a single conversation each spin up a full MapLibre GL WebGL context simultaneously, risking context loss and high GPU memory usage.
- **How to Implement:**
  1. Add `loading="lazy" decoding="async"` to all `<img>` tags in `localmind-message.tsx`.
  2. In `localmind-map.tsx`, use an `IntersectionObserver` (`rootMargin: '200px'`) to initialize the MapLibre GL instance only when scrolled near the viewport, and optionally unmount/snapshot off-screen maps if more than 4 maps exist in a conversation.
  3. Ensure `map.remove()` is always called in `disconnectedCallback()` to release GPU buffers immediately.

### PERF-13: Stop Background `requestAnimationFrame` Loops When Hidden/Idle
- **Impact:** Low–Medium (battery & CPU) | **Effort:** Low
- **Affected Files:**
  - `src/components/localmind-audio-visualizer/localmind-audio-visualizer.tsx:148`
  - `src/components/localmind-listen-card/localmind-listen-card.tsx:170, 214`
  - `src/services/tts.service.ts:43-45`
- **Current Bottleneck:**
  Audio visualizers and TTS progress loops run `requestAnimationFrame` continuously while active without pausing when `document.hidden` is true.
- **How to Implement:**
  Guard visualizer loops with `if (document.hidden) return;` and resume on `visibilitychange`, and double-check that every `cancelAnimationFrame` runs in `disconnectedCallback()` and on stop/pause.

---

## 5. IndexedDB, State & Image Storage Efficiency

### PERF-14: Add Compound Dexie Indexes & Avoid Full-Table Scans
- **Impact:** Medium | **Effort:** Low
- **Affected Files:**
  - `src/services/database.service.ts:40-48, 53-64, 149-151`
- **Current Bottleneck:**
  1. `getSavedConversations()` (`database.service.ts:54-60`) iterates the entire `conversations` table via `orderBy('updatedAt').reverse()` and JS-filters `c.isTemporary === false && !c.projectId`.
  2. `getMessagesForConversation()` (`database.service.ts:149-151`) fetches all rows matching `conversationId` and sorts in memory via `.sortBy('timestamp')` instead of using a compound index `[conversationId+timestamp]`.
  3. `getProjectConversations()` (`database.service.ts:62-65`) fetches by `projectId` and sorts in JS instead of using `[projectId+updatedAt]`.
- **How to Implement:**
  Bump Dexie schema to `version(5)` in `database.service.ts`:
  ```ts
  this.version(5).stores({
    conversations: 'id, updatedAt, isTemporary, projectId, [projectId+updatedAt]',
    messages: 'id, conversationId, timestamp, [conversationId+timestamp]',
    settings: 'key',
    memories: 'id, createdAt',
    projects: 'id, updatedAt',
    projectSources: 'id, projectId, createdAt, [projectId+createdAt]',
  });
  ```
  Query messages with `db.messages.where('[conversationId+timestamp]').between([conversationId, Dexie.minKey], [conversationId, Dexie.maxKey]).toArray()` for indexed range reads with zero JS sorting.

### PERF-15: Downscale / Blob-Store Uploaded Images Instead of Raw Base64 in Message Rows
- **Impact:** High (IndexedDB read/write speed & memory) | **Effort:** Medium
- **Affected Files:**
  - `src/services/attachment.service.ts:9-15, 79-86`
  - `src/components/localmind-app/localmind-app.tsx:66-108`
- **Current Bottleneck:**
  1. `attachmentService.processAttachments()` processes files **sequentially** (`for (const file of files)`) instead of concurrently, and encodes full-resolution PNG/JPEG uploads into raw Base64 strings stored directly inside `Message.images` in IndexedDB. A single 4K screenshot adds ~8–12 MB of Base64 string to the conversation row, bloating JSON serialization on every `ollamaService.chat()` call and slowing down `switchConversation()`.
  2. When `upscalerEnabled` is true, images are also uploaded to Flask, duplicating the payload.
- **How to Implement:**
  1. Process attachments in parallel with `Promise.all(files.map(...))` (preserving original order).
  2. For chat-vision display thumbnails, store a compressed WebP/JPEG blob or downscaled copy (e.g., max 1536 px on long edge for vision models) while keeping the full-resolution staged file on the backend for upscaling/img2img.
  3. Use `URL.createObjectURL(blob)` (revoked on `disconnectedCallback`) instead of giant inline `data:image/...;base64,...` attributes in DOM `<img>` tags, which avoids duplicating multi-megabyte strings in the DOM and V8 heap.

---

## 6. Backend Cold-Start, Caching & Streaming Throughput

### PERF-16: Lazy-Import `ctranslate2`, `faster_whisper`, and `huggingface_hub` in `tts_api.py`
- **Impact:** High (cuts `tts_api.py` cold boot from ~3–5 s to <0.4 s and saves ~150–250 MB idle RAM) | **Effort:** Low
- **Affected Files:**
  - `backend/whisper_stt.py:67-69`
  - `package.json:37` (`start:tts`)
- **Current Bottleneck:**
  1. `backend/whisper_stt.py:67-69` imports `ctranslate2`, `faster_whisper`, and `huggingface_hub` at module top level, so merely importing `tts_api.py` initializes CUDA DLL paths, loads native C++ libraries, and scans Hugging Face cache—even if the user only uses chat or Piper TTS.
  2. `package.json:37` runs `uvicorn tts_api:app --reload --port 8000`. `--reload` spawns a second supervisor process watching the entire `backend/` tree (including `tts_cache/`, `tmp/`, `voice_models/`), wasting CPU and memory during normal use.
- **How to Implement:**
  1. Move `register_cuda_dll_directories()`, `import ctranslate2`, `from faster_whisper import ...`, and `HF_HUB_CACHE` behind a lazy `_ensure_whisper_runtime()` helper inside `WhisperManager` called only when `get_status()`, `transcribe_file()`, `preload()`, or `download_model()` is invoked.
  2. Split scripts in `package.json`: keep `start:tts` without `--reload` for fast normal execution, and add `start:tts:dev` with `--reload --reload-dir . --reload-exclude "tts_cache/*" --reload-exclude "tmp/*"` for active backend development.

### PERF-17: Eliminate N+1 `/api/show` Waterfall & Slim Down Model Metadata
- **Impact:** High (cuts model-list load time by 5–10×) | **Effort:** Low
- **Affected Files:**
  - `backend/llm_api.py:296-318, 355-367`
  - `src/components/localmind-app/localmind-app.tsx:355-377`
- **Current Bottleneck:**
  1. Frontend calls `GET /api/models`, then fires **N** `POST /api/show` requests.
  2. `show_model()` (`backend/llm_api.py:355-367`) returns `res.model_dump()`, which includes massive `license`, `modelfile`, `template`, and `modelinfo` blobs (often 50–200 KB per model!) when `localmind-app.tsx:365` only reads `info?.capabilities`!
  3. There is no server-side cache, so every page reload or model refresh re-queries Ollama for unchanged models.
- **How to Implement:**
  1. Add an in-memory cache in `backend/llm_api.py` keyed by `(model_name, digest)` storing `{ capabilities, details }` (invalidated on `DELETE /api/models` or `POST /api/models/pull`).
  2. Add an optional query param `GET /api/models?include_capabilities=1` that enriches each model with its cached `capabilities` in a single HTTP round-trip (fetching uncached models concurrently via `ThreadPoolExecutor(max_workers=4)`).
  3. On `POST /api/show`, support `?fields=capabilities` (or default to returning full info only when requested by the Models Inspector UI) to slash JSON payload size by >95%.

### PERF-18: Production-Grade WSGI/ASGI Serving & Persistent Ollama HTTP Client
- **Impact:** Medium | **Effort:** Low–Medium
- **Affected Files:**
  - `backend/llm_api.py:42, 259, 387-388`
- **Current Bottleneck:**
  1. `app.run(port=5000)` (`llm_api.py:388`) uses Flask's development server.
  2. Top-level `ollama.chat(...)` / `ollama.list()` creates/uses the default client without explicit connection-pool tuning, and SSE streaming in `stream_ollama_response()` (`llm_api.py:259-294`) calls `message_obj.model_dump()` on every single token chunk (Pydantic reflection overhead on every token).
- **How to Implement:**
  1. Serve `llm_api.py` with `waitress` (Windows-native, zero-config multi-threaded WSGI server: `waitress.serve(app, host='127.0.0.1', port=5000, threads=8)`) or migrate `llm_api.py` to FastAPI/Uvicorn (matching `tts_api.py`, as already noted in `# TODO` on `llm_api.py:40`).
  2. In `stream_ollama_response()`, construct the minimal dict directly (`{"content": message_obj.content, "thinking": message_obj.thinking, ...}`) instead of calling full `model_dump()` on every token chunk, and use `json.dumps(event, separators=(',', ':'))` to shrink SSE wire payload.
  3. Reuse a single `ollama.Client()` instance to keep TCP connections to `localhost:11434` warm across requests.

---

## 7. Build Pipeline & Dev-Loop Speed

### PERF-19: Trim Unnecessary Stencil Output Targets During Local Dev
- **Impact:** Medium (2–3× faster `npm run start:ui` cold start & hot rebuilds) | **Effort:** Low
- **Affected Files:**
  - `stencil.config.ts:8-42`
- **Current Bottleneck:**
  `stencil.config.ts` unconditionally emits four output targets (`dist`, `dist-custom-elements`, `docs-readme`, and `www`) on every build, including `npm run start:ui` (`stencil build --dev --watch --serve`), even though the browser app only serves `www/`.
- **How to Implement:**
  Guard library/docs output targets behind `process.env.BUILD_LIB === 'true'` (or `!process.argv.includes('--dev')`), so `npm run start:ui` only builds `www` while production/release builds can still emit all targets when needed.

---

## 8. Implementation Roadmap & Verification Benchmarks

Implement in three prioritized waves so each wave delivers immediately measurable gains:

| Wave | Items | Target Outcome |
| --- | --- | --- |
| **Wave 1 — Instant Boot & Lean Payload** | `PERF-01`, `PERF-02`, `PERF-03`, `PERF-05`, `PERF-06`, `PERF-16`, `PERF-17` | Initial JS drops from **~8 MB → <1.2 MB**; splash screen disappears in **<150 ms**; offline boot works with 0 CDN requests; `tts_api.py` boots in **<0.5 s**. |
| **Wave 2 — Locked 60 fps Streaming** | `PERF-04`, `PERF-07`, `PERF-08`, `PERF-09`, `PERF-10`, `PERF-18` | Zero dropped frames at 100+ tok/s; CPU usage during streaming drops by **70–85%**; smooth scrolling with zero jitter. |
| **Wave 3 — Scale & Memory Polish** | `PERF-11`, `PERF-12`, `PERF-13`, `PERF-14`, `PERF-15`, `PERF-19` | 200-message chats stay responsive with flat RAM/GPU footprint; instant conversation switching; 2–3× faster dev rebuilds. |

### How to Measure & Verify
1. **Bundle size check:** After `npm run build`, inspect `www/build/*.js` sizes (target: `localmind-app.entry.js` < 400 KB, `localmind-message.entry.js` < 300 KB, `mathjs`/`html2pdf`/`maplibre-gl`/`mermaid`/`pdfjs` all in separate lazy chunks).
2. **Cold-boot trace:** Chrome DevTools → Performance + Network (disable cache, Localhost): measure **First Contentful Paint (FCP)**, **Time to Interactive (TTI)**, and confirm **0 external CDN requests**.
3. **Streaming frame-budget test:** Stream a 1,000-word response with 3 code blocks and math in a 50-message conversation while recording Chrome DevTools Performance; verify long tasks (>50 ms) are eliminated and frame times stay ≤16.6 ms.
4. **Backend startup timing:** Time `python backend/llm_api.py` and `python -m uvicorn tts_api:app --port 8000` until `/health` and `/api/models` respond; measure RSS memory before and after lazy-loading Whisper.
