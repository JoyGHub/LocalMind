# LocalMind — Proposed New Features

This document outlines practical, high-value new features that have **not yet been implemented** for LocalMind's local-first architecture (StencilJS + Dexie/IndexedDB + Flask/Ollama + FastAPI Whisper/Piper + local SD/Upscaler/SearXNG). Each proposal includes motivation, exact touchpoints, implementation steps, and test expectations so another agent can build it cleanly.

---

## Table of Contents

1. [Wire Accent Color Setting Into Theme Tokens](#1-wire-accent-color-setting-into-theme-tokens)
2. [Local-First IndexedDB LLM Tools (`search_conversations` & `search_project_sources`)](#2-local-first-indexeddb-llm-tools-search_conversations--search_project_sources)
3. [Per-Chat JSON Export & Full Local Backup/Restore](#3-per-chat-json-export--full-local-backuprestore)
4. [Non-Destructive Conversation Branching](#4-non-destructive-conversation-branching)
5. [Global Command Palette & Keyboard Shortcuts (`Ctrl/Cmd+K`)](#5-global-command-palette--keyboard-shortcuts-ctrlcmdk)
6. [Per-Project Model, System Prompt & Sampling Presets](#6-per-project-model-system-prompt--sampling-presets)
7. [Per-Tool Timeout & Unified Tool Execution Middleware](#7-per-tool-timeout--unified-tool-execution-middleware)

---

## 1. Wire Accent Color Setting Into Theme Tokens
- **Why:** Light/Dark/System theme switching (`theme.service.ts`, semantic `--lm-*` tokens in `src/global/app.css`, Mermaid theme syncing in `diagram.service.ts`, and `highlight.js` theme tokens) is already implemented, and Appearance settings expose an accent color preset palette (`localmind-settings-appearance.tsx`), but `settingsState.accentColor` is not yet applied to the live CSS accent variables.
- **Touchpoints:**
  - `src/services/theme.service.ts`
  - `src/services/settings.service.ts`
  - `src/global/app.css`
  - `src/components/localmind-settings/localmind-settings-appearance/localmind-settings-appearance.tsx`
- **Implementation Steps:**
  1. Add `applyAccentColor(accentColor)` in `ThemeService` (invoked on app boot, theme change, and settings save) to derive and set `--lm-accent-primary`, `--lm-accent-primary-hover`, `--lm-accent-primary-active`, `--lm-accent-text`, `--lm-accent-soft-bg`, `--lm-accent-soft-hover`, `--lm-focus-ring`, and related send/primary button tokens on `document.documentElement`.
  2. Handle both light and dark effective themes so accent text and soft backgrounds retain readable contrast.
  3. Reset to the default stylesheet palette when the user picks the default preset.
- **Testing:** Add unit tests in `src/services/theme.service.spec.ts` verifying preset application across light and dark modes and cleanup on reset.

---

## 2. Local-First IndexedDB LLM Tools (`search_conversations` & `search_project_sources`)
- **Why:** `src/services/tools/index.ts:69-71` already notes the opportunity for local search tools. Currently, project sources are injected into prompt context for the project conversation, and the LLM cannot search across past conversations unless details were explicitly saved to Memories.
- **Touchpoints:**
  - `src/services/tools/search-conversations.tool.ts` (new)
  - `src/services/tools/search-project-sources.tool.ts` (new)
  - `src/services/tools/index.ts` (register tools + cloud/local feature gate)
  - `src/services/database.service.ts` (query helpers)
- **Implementation Steps:**
  1. **`search_conversations`**: Accepts `{ query: string, limit?: number, exclude_current?: boolean }`. Searches `db.conversations` titles and `db.messages` contents (excluding temporary chats), returning matched conversation titles, timestamps, and short snippets around the match.
  2. **`search_project_sources`**: Accepts `{ query: string, limit?: number }`. When inside a project (`state.activeProjectId`), searches `db.projectSources` for that project and returns relevant excerpts wrapped in untrusted-data framing—allowing multi-turn project chats to retrieve specific sources on demand without bloating every turn's prompt.
  3. Add both tools to `CLOUD_LOCAL_RESTRICTED_TOOLS` in `src/services/tools/index.ts` so `blockLocalToolsOnCloud` continues to guard local data.
- **Testing:** Add focused Jest specs mocking `databaseService` and verifying empty, no-project, cloud-restricted, and matching cases.

---

## 3. Per-Chat JSON Export & Full Local Backup/Restore
- **Why:** Single-conversation Markdown export is already implemented (`src/utils/chat-export.ts`, available from history and project views), but LocalMind still stores all chats, projects, project sources, and memories in browser IndexedDB (`LocalMindDB`). Clearing browser site data permanently erases user history, and there is no JSON export or full backup/restore archive yet.
- **Touchpoints:**
  - `src/services/backup.service.ts` (new)
  - `src/utils/chat-export.ts` (optional per-chat JSON helper)
  - `src/components/localmind-history/localmind-history.tsx` (per-chat `.json` export option)
  - `src/components/localmind-settings/localmind-settings-general/localmind-settings-general.tsx` (Data Backup / Import section)
- **Implementation Steps:**
  1. **Single-Conversation JSON Export**: Export one conversation and its raw message array cleanly for archival or tooling.
  2. **Full Local Backup**: Export Dexie tables (`conversations`, `messages`, `projects`, `projectSources`, `memories`) + non-secret settings (explicitly excluding API keys and secrets) as a versioned JSON archive (`schemaVersion: 4`).
  3. **Restore / Import**: Validate schema version and record shapes, support *Merge* (upsert by ID) or *Replace*, and refresh `StoreService` state.
- **Testing:** Add unit tests in `src/services/backup.service.spec.ts` verifying round-trip export/import, malformed file rejection, and API key exclusion by default.

---

## 4. Non-Destructive Conversation Branching
- **Why:** Inline user message editing (`localmind-user-message-edit`, `editAndRegenerate`) and retrying from an earlier assistant turn (with trailing message and server-file cleanup) are already implemented, but both replace the trailing history destructively. Users cannot keep and switch between alternate branches from an edited prompt or regenerated reply.
- **Touchpoints:**
  - `src/types/interfaces.ts` (`Message`: optional `parentId`, active branch metadata)
  - `src/services/database.service.ts` (Dexie migration if indexed)
  - `src/services/chat.service.ts` (branch creation on edit/retry instead of truncating)
  - `src/components/localmind-message/localmind-message-actions/` (branch switcher `< 1 / 2 >`)
- **Implementation Steps:**
  1. Add optional `parentId` links on `Message` records (defaulting linearly for existing conversations without breaking legacy records).
  2. Add a branch-aware projection helper to compute the active root-to-leaf path and sibling counts at each fork point.
  3. Render a compact `< 1 / 2 >` switcher when a turn has multiple siblings, and only delete server-side media refs when an entire branch or conversation is deleted.
- **Testing:** Add unit tests verifying linear legacy histories load cleanly, edits create sibling branches without losing the original path, and switching branches updates the prompt history sent to Ollama.

---

## 5. Global Command Palette & Keyboard Shortcuts (`Ctrl/Cmd+K`)
- **Why:** A dedicated conversation search modal already exists in the sidebar, but power users switching between models, projects, temporary chats, settings, and actions still need multiple clicks and have no global keyboard shortcuts or unified command palette.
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
  2. Build `<localmind-command-palette>` with fuzzy search across recent conversations, projects, installed Ollama models (quick-switch model), and app actions (New Chat, Open Models, Open Settings, Toggle Theme).
- **Testing:** Add a spec verifying keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`), input-focus guards, and action emission.

---

## 6. Per-Project Model, System Prompt & Sampling Presets
- **Why:** Projects already group conversations and project sources (`db.projects`, `db.projectSources`), making them ideal workspaces for distinct tasks (e.g., *Coding*, *Writing*, *Research*), yet every project shares the exact same global model, temperature, and custom instructions.
- **Touchpoints:**
  - `src/types/interfaces.ts` (`Project` interface: optional `defaultModel`, `systemPrompt`, `temperature`)
  - `src/services/database.service.ts` (optional non-indexed fields on `projects`)
  - `src/services/chat.service.ts` (merge project overrides when `state.activeProjectId` is set)
  - `src/components/localmind-project-view/localmind-project-view.tsx` (Project Settings popover/modal)
- **Implementation Steps:**
  1. Extend `Project` with optional `defaultModel?: string`, `systemPrompt?: string`, and `temperature?: number`.
  2. When switching into a project with `defaultModel`, auto-select it if installed; in `ChatService.executeWorkflow`, append `project.systemPrompt` to system instructions and pass `project.temperature` to Ollama options.
  3. Add a compact *"Project Settings"* button in `localmind-project-view` header.

---

## 7. Per-Tool Timeout & Unified Tool Execution Middleware
- **Why:** External API tools (`get_world_time`, `get_weather`, `get_crypto_price`, `get_country_info`, `get_wikipedia_summary`) have no timeout and ignore `context?.signal`. A hung third-party API stalls the entire chat turn indefinitely.
- **Touchpoints:**
  - `src/services/tool.service.ts`
  - `src/services/tools/tool.interface.ts` (optional `timeoutMs?: number` on `ToolDefinition`)
- **Implementation Steps:**
  1. In `ToolService.executeToolCalls`, combine `context.signal` with a per-tool timeout signal (default e.g. `30_000 ms`, longer for `generate_image`/`upscale_image`/`execute_code`) using `AbortSignal.any([context.signal, AbortSignal.timeout(timeoutMs)])` (with a fallback `AbortController` + `setTimeout` for older browsers).
  2. Convert timeout aborts (where the user's `context.signal` is *not* aborted) into a clean tool error JSON (`{ error: "Tool timed out after 30s" }`) so the LLM can apologize or try an alternative tool instead of hanging.
- **Testing:** Add unit tests in `src/services/tool.service.spec.ts` verifying per-tool timeouts return structured error payloads while user-initiated aborts still throw `AbortError`.
