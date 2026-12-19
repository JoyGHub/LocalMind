# LocalMind — Proposed New Features

This document outlines practical, high-value new features designed specifically for LocalMind's local-first architecture (StencilJS + Dexie/IndexedDB + Flask/Ollama + FastAPI Whisper/Piper + local SD/Upscaler/SearXNG). Each proposal includes motivation, exact touchpoints, implementation steps, and test expectations so another agent can build it cleanly.

---

## Table of Contents

1. [End-to-End Theme Engine (Dark Mode + Custom Accent)](#1-end-to-end-theme-engine-dark-mode--custom-accent)
2. [Multi-Attachment Assistant Turns](#2-multi-attachment-assistant-turns)
3. [Context Window Budgeting & Live Token Meter](#3-context-window-budgeting--live-token-meter)
4. [Local-First IndexedDB LLM Tools (`search_conversations` & `search_project_sources`)](#4-local-first-indexeddb-llm-tools-search_conversations--search_project_sources)
5. [Full Conversation Export & Local Backup/Restore](#5-full-conversation-export--local-backuprestore)
6. [User Message Editing & Conversation Branching / Regenerate From Any Turn](#6-user-message-editing--conversation-branching--regenerate-from-any-turn)
7. [Global Command Palette & Keyboard Shortcuts (`Ctrl/Cmd+K`)](#7-global-command-palette--keyboard-shortcuts-ctrlcmdk)
8. [Per-Project Model, System Prompt & Sampling Presets](#8-per-project-model-system-prompt--sampling-presets)
9. [Per-Tool Timeout & Unified Tool Execution Middleware](#9-per-tool-timeout--unified-tool-execution-middleware)
10. [Expanded Local Document Parsing (`.docx`, `.xlsx`, `.pptx`, `.csv`)](#10-expanded-local-document-parsing-docx-xlsx-pptx-csv)

---

## 1. End-to-End Theme Engine (Dark Mode + Custom Accent)
- **Why:** The UI already exposes Theme (`light`/`dark`/`system`) and Accent Color in `localmind-settings-appearance.tsx`, and `src/global/app.css` is already wired in `stencil.config.ts`, but theming is not yet implemented.
- **Touchpoints:**
  - `src/global/app.css`
  - `src/index.html`
  - `src/services/settings.service.ts`
  - `src/services/diagram.service.ts` (Mermaid theme)
  - `src/components/localmind-message/localmind-message.css` (`highlight.js` light/dark theme)
- **Implementation Steps:**
  1. Define semantic CSS tokens (`--lm-bg`, `--lm-surface`, `--lm-surface-hover`, `--lm-border`, `--lm-text`, `--lm-text-muted`, `--lm-accent`, `--lm-code-bg`) under `:root, .sl-theme-light` and `.sl-theme-dark` in `src/global/app.css`.
  2. Bundle both `@shoelace-style/shoelace/dist/themes/light.css` and `dark.css` (and local `highlight.js` `github.min.css` + `github-dark.min.css`).
  3. Add `applyAppearanceTheme(theme, accentColor)` in `SettingsService`, invoked on app boot and settings save, with a `matchMedia('(prefers-color-scheme: dark)')` listener for `system`.
  4. Sync Mermaid `theme: isDark ? 'dark' : 'default'` in `diagram.service.ts`.
- **Testing:** Verify light/dark/system toggling updates `document.documentElement.classList` and CSS variables in unit tests.

---

## 2. Multi-Attachment Assistant Turns
- **Why:** Currently `Message.attachment` is a single optional object (`src/types/interfaces.ts`), so calling `generate_image` twice or combining `generate_image` + `render_diagram` / `generate_pdf_report` in one workflow silently overwrites earlier attachments and orphans files on disk.
- **Touchpoints:**
  - `src/types/interfaces.ts` (`Message`)
  - `src/services/tool.service.ts` (`executeToolCalls`)
  - `src/services/chat.service.ts` (`executeWorkflow`)
  - `src/services/image-cleanup.service.ts` (extracting all image refs from a message)
  - `src/components/localmind-message/localmind-message.tsx`
- **Implementation Steps:**
  1. Add `attachments?: MessageAttachment[]` to `Message` (preserving legacy `attachment?: MessageAttachment` reads for existing IndexedDB records).
  2. Accumulate all tool-produced attachments into an array in `ToolService.executeToolCalls` and persist them on the assistant message.
  3. Update `ImageCleanupService` and `conversation-images.ts` to inspect both `message.attachment` and `message.attachments`.
  4. Render all attachments in a clean grid/stack inside `localmind-message`.
- **Testing:** Add unit tests in `src/services/chat.service.spec.ts` and `conversation-images.spec.ts` verifying 2+ generated images in one turn are all persisted, indexed (`img_1`, `img_2`), and cleaned up on deletion.

---

## 3. Context Window Budgeting & Live Token Meter
- **Why:** `ChatService.executeWorkflow` currently sends the entire `state.activeMessages` array to Ollama without estimating token usage against `settingsState.contextWindow`. Long chats or large PDF/file attachments (`hiddenContext`) silently overflow `num_ctx`, causing Ollama to drop system instructions and memories.
- **Touchpoints:**
  - `src/services/chat-context.builder.ts` (or `src/services/chat.service.ts`)
  - `src/components/localmind-composer/localmind-composer.tsx`
- **Implementation Steps:**
  1. Add a lightweight token estimator (~4 chars/token for text, plus fixed overhead for images) combined with exact `prompt_eval_count` from the last assistant turn's `generationStats`.
  2. In `mapMessagesForOllama()`, reserve budget for system prompt + tool definitions + project sources + latest user message, and gracefully trim oldest history turns (or warn) before exceeding `settingsState.contextWindow`.
  3. Display a subtle pill/progress ring in `localmind-composer` (e.g., `~3.2k / 8k ctx`, turning amber >80% and red >95%) with a tooltip showing the breakdown.
- **Testing:** Unit-test context trimming preserves system prompt, project sources, and the most recent turns under tight budgets.

---

## 4. Local-First IndexedDB LLM Tools (`search_conversations` & `search_project_sources`)
- **Why:** `src/services/tools/index.ts:51-55` already notes the opportunity for local search tools. Currently, project sources are only injected on turn 1, and the LLM cannot recall information from previous conversations unless explicitly saved to Memories.
- **Touchpoints:**
  - `src/services/tools/search-conversations.tool.ts` (new)
  - `src/services/tools/search-project-sources.tool.ts` (new)
  - `src/services/tools/index.ts` (register tools + optional feature gate)
  - `src/services/database.service.ts` (query helpers)
- **Implementation Steps:**
  1. **`search_conversations`**: Accepts `{ query: string, limit?: number, exclude_current?: boolean }`. Searches `db.conversations` titles and `db.messages` contents (excluding temporary chats), returning matched conversation titles, timestamps, and short snippets around the match.
  2. **`search_project_sources`**: Accepts `{ query: string, limit?: number }`. When inside a project (`state.activeProjectId`), searches `db.projectSources` for that project and returns relevant excerpts wrapped in untrusted-data framing—allowing multi-turn project chats to retrieve specific sources on demand without bloating every turn's prompt.
- **Testing:** Add focused Jest specs mocking `databaseService` and verifying empty/no-project/matching cases.

---

## 5. Full Conversation Export & Local Backup/Restore
- **Why:** Because LocalMind stores all chats, projects, project sources, and memories in browser IndexedDB (`LocalMindDB`), clearing browser site data permanently erases user history. Users also frequently want to export a conversation to Markdown.
- **Touchpoints:**
  - `src/services/backup.service.ts` (new)
  - `src/components/localmind-history/localmind-history.tsx` (per-chat Export `.md` / `.json` action)
  - `src/components/localmind-settings/localmind-settings-general/localmind-settings-general.tsx` (Data Backup / Import section)
- **Implementation Steps:**
  1. **Single-Conversation Export**: Format a conversation's messages (including thinking blocks as collapsible `<details>`, code blocks, and timestamps) into a downloadable `.md` or `.json` file.
  2. **Full Local Backup**: Export Dexie tables (`conversations`, `messages`, `projects`, `projectSources`, `memories`) + non-secret settings (explicitly excluding `webSearchApiKeys` unless opted in) as a versioned JSON archive (`schemaVersion: 4`).
  3. **Restore / Import**: Validate schema version and record shapes, support *Merge* (upsert by ID) or *Replace*, and refresh `StoreService` state.
- **Testing:** Add unit tests in `src/services/backup.service.spec.ts` verifying round-trip export/import and API key exclusion by default.

---

## 6. User Message Editing & Conversation Branching / Regenerate From Any Turn
- **Why:** Currently users can only retry the very last assistant message (`localmind-app.tsx:275`). If a typo or bad prompt happened 2 turns ago, they must start a new chat.
- **Touchpoints:**
  - `src/components/localmind-message/localmind-message.tsx` & `localmind-message-actions.tsx`
  - `src/services/chat.service.ts`
  - `src/services/database.service.ts`
  - `src/services/image-cleanup.service.ts`
- **Implementation Steps:**
  1. Add an **Edit** button on user messages (`localmind-message-actions`) that switches the user bubble into an inline `<sl-textarea>` with **Save & Regenerate** and **Cancel**.
  2. On Save (or Retry on any earlier assistant message):
     - Collect all messages after the edited/retried turn.
     - Collect their server image refs and delete them via `imageCleanupService.deleteImageRefs(...)`.
     - Delete those trailing messages from Dexie and `state.activeMessages`.
     - Update the user message content in Dexie and re-run `chatService.executeWorkflow(...)`.
  3. (Phase 2) Optionally store `parentId` / `siblings` on messages for non-destructive tree branching (`< 1 / 2 >`).
- **Testing:** Verify trailing messages and their generated/staged images are cleanly deleted before regenerating.

---

## 7. Global Command Palette & Keyboard Shortcuts (`Ctrl/Cmd+K`)
- **Why:** Power users switching between models, projects, temporary chats, and history currently need multiple clicks across the sidebar and composer.
- **Touchpoints:**
  - `src/components/localmind-command-palette/localmind-command-palette.tsx` (new)
  - `src/components/localmind-app/localmind-app.tsx` (`@Listen('keydown', { target: 'document' })`)
- **Implementation Steps:**
  1. Register global shortcuts (ignoring events when focus is inside inputs unless `Ctrl/Cmd` modifier is held):
     - `Ctrl/Cmd+K`: Open Command Palette
     - `Ctrl/Cmd+Shift+N`: New Chat
     - `Ctrl/Cmd+Shift+T`: Toggle Temporary Chat
     - `Ctrl/Cmd+B`: Toggle Sidebar
     - `Ctrl/Cmd+,`: Open Settings
  2. Build `<localmind-command-palette>` with fuzzy search across: recent conversations, projects, installed Ollama models (quick-switch model), and app actions (New Chat, Open Models, Open Settings, Toggle Theme).
- **Testing:** Add spec verifying keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`) and action emission.

---

## 8. Per-Project Model, System Prompt & Sampling Presets
- **Why:** Projects already group conversations and project sources (`db.projects`, `db.projectSources`), making them ideal workspaces for distinct tasks (e.g., *Coding*, *Writing*, *Research*), yet every project shares the exact same global model, temperature, and custom instructions.
- **Touchpoints:**
  - `src/types/interfaces.ts` (`Project` interface: optional `defaultModel`, `systemPrompt`, `temperature`)
  - `src/services/database.service.ts` (Dexie v5 optional fields on `projects`—no index change required if non-indexed)
  - `src/services/chat.service.ts` (merge project overrides when `state.activeProjectId` is set)
  - `src/components/localmind-project-view/localmind-project-view.tsx` (Project Settings popover/modal)
- **Implementation Steps:**
  1. Extend `Project` with optional `defaultModel?: string`, `systemPrompt?: string`, and `temperature?: number`.
  2. When switching into a project with `defaultModel`, auto-select it if installed; in `ChatService.executeWorkflow`, append `project.systemPrompt` to system instructions and pass `project.temperature` to Ollama options.
  3. Add a compact *"Project Settings"* button in `localmind-project-view` header.

---

## 9. Per-Tool Timeout & Unified Tool Execution Middleware
- **Why:** External API tools (`get_world_time`, `get_weather`, `get_crypto_price`, `get_country_info`, `get_wikipedia_summary`) have no timeout and ignore `context?.signal`. A hung third-party API stalls the entire chat turn indefinitely.
- **Touchpoints:**
  - `src/services/tool.service.ts`
  - `src/services/tools/tool.interface.ts` (optional `timeoutMs?: number` on `ToolDefinition`)
- **Implementation Steps:**
  1. In `ToolService.executeToolCalls`, combine `context.signal` with a per-tool timeout signal (default e.g. `30_000 ms`, longer for `generate_image`/`upscale_image`/`execute_code`) using `AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)])` (with a fallback `AbortController` + `setTimeout` for older browsers).
  2. Convert timeout aborts (where the user's `context.signal` is *not* aborted) into a clean tool error JSON (`{ error: "Tool timed out after 30s" }`) so the LLM can apologize or try an alternative tool instead of hanging.

---

## 10. Expanded Local Document Parsing (`.docx`, `.xlsx`, `.pptx`, `.csv`)
- **Why:** `src/constants/constants.ts` already lists `.docx`, `.xlsx`, `.pptx`, etc. in `ACCEPTED_FILE_EXTENSIONS`, and users naturally expect to attach Office documents to chats and project sources.
- **Touchpoints:**
  - `backend/llm_api.py` (or new `backend/document_parser.py` + `POST /api/tools/extract-document`)
  - `src/services/attachment.service.ts`
  - `src/constants/constants.ts`
- **Implementation Steps:**
  1. Add a lightweight, pure-Python local extraction route (`POST /api/extract-document` with local-origin check and 25 MB upload cap) using `zipfile` + `xml.etree.ElementTree` (or optional `python-docx` / `openpyxl` / `python-pptx`) to extract text from `.docx`, `.xlsx`, and `.pptx` cleanly without external cloud APIs.
  2. Route non-plain-text Office uploads in `AttachmentService.extractTextFromFile` to that local endpoint and keep `ACCEPTED_FILE_EXTENSIONS` strictly synchronized with supported parsers.
