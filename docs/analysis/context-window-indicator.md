# Context Window Indicator — Research, Architecture & UI/UX Design

This document explains how context windows work in **Ollama** and **LocalMind**, walks through every user lifecycle scenario (new chats, switching chats, switching models, retries, projects, etc.), and proposes a clean, intuitive UI/UX design and implementation plan for showing context window usage to the user.

---

## Table of Contents

1. [Plain-English Mental Model](#1-plain-english-mental-model)
2. [How Ollama Handles Context Windows](#2-how-ollama-handles-context-windows)
3. [How LocalMind Currently Works](#3-how-localmind-currently-works)
4. [What Happens in Every User Scenario](#4-what-happens-in-every-user-scenario)
5. [UI/UX Design Recommendations](#5-uiux-design-recommendations)
6. [Concrete Implementation Blueprint](#6-concrete-implementation-blueprint)

---

## 1. Plain-English Mental Model

Think of a model's **context window** as its **short-term working desk** measured in **tokens** (roughly 1 token ≈ 3–4 English characters, or ~¾ of a word).

Everything the model needs to see in order to answer your next message must fit on that desk at the same time:

1. **System instructions** (your custom instructions + memory rules)
2. **Tool definitions** (if the model supports tools, LocalMind sends the JSON schema of every enabled tool)
3. **Conversation history** (every user message, assistant reply, and hidden tool result in *this* chat)
4. **Attached files, images, and project sources**
5. **The model's next reply** (including thinking/reasoning tokens, if enabled)

### The Single Most Important Fact: Ollama Is Stateless

Ollama's `/api/chat` endpoint **does not store conversations**. It has no concept of "Chat A" vs. "Chat B".

Every single time you hit Send in LocalMind, LocalMind gathers the full `messages[]` array for the active conversation and sends it to Ollama from scratch.

```mermaid
flowchart LR
    DB[(IndexedDB\nConversation History)] --> ChatSvc[chat.service.ts\nBuilds full messages array]
    Settings[Settings\ncontextWindow = num_ctx\ninstructions + tools] --> ChatSvc
    ChatSvc -->|POST /api/chat\nfull history + options.num_ctx| Flask[backend/llm_api.py]
    Flask -->|ollama.chat| Ollama[Ollama Runtime]
    Ollama -->|Final chunk:\nprompt_eval_count + eval_count| Flask
    Flask -->|SSE stream| ChatSvc
    ChatSvc -->|Saves generationStats\non assistant Message| DB
```

Because of this:
- **Each chat has its own independent context usage.** Switching chats does *not* mix or carry over context from another chat.
- **A brand-new chat starts with zero conversation history** (only the fixed baseline overhead of system instructions and enabled tool schemas).
- **The longer one chat gets, the fuller its desk becomes.** Once it exceeds the limit, Ollama silently drops older tokens off the desk so the newest message can fit.

---

## 2. How Ollama Handles Context Windows

### 2.1 The Three Context Numbers (Why People Get Confused)

There are three different context-length numbers in Ollama, and showing the wrong one will mislead the user:

| Number | Where It Comes From | What It Means |
| --- | --- | --- |
| **1. Model's Native Max** | `POST /api/show` → `modelinfo["<arch>.context_length"]` (e.g. `gemma3.context_length: 131072`) | The maximum context length the model architecture was trained to support. |
| **2. Configured `num_ctx`** | Passed in `options.num_ctx` on `/api/chat` (in LocalMind, `settingsState.contextWindow`, default `32000`) | The context window LocalMind *asks* Ollama to allocate for the request. |
| **3. Actual Runtime Context** | `GET /api/ps` → `models[].context` (only while model is loaded in VRAM/RAM) | What Ollama actually allocated. If `num_ctx` is omitted, Ollama auto-scales by VRAM (e.g., 4k under 24 GiB VRAM, 32k for 24–48 GiB, up to 256k for 48+ GiB). When `num_ctx` *is* passed, Ollama allocates `min(num_ctx, model_native_max)`. |

> **Effective Context Limit Formula for LocalMind:**
> Because LocalMind always sends `options.num_ctx = settingsState.contextWindow`, the true effective limit for a given model is:
>
> `effectiveLimit = modelNativeMax ? Math.min(settingsState.contextWindow, modelNativeMax) : settingsState.contextWindow`
>
> **Important UX catch:** If a user sets Context Length to `128k` in Settings, but picks a small model whose native max is `8k` or `32k`, Ollama will cap it at the model's native max. LocalMind should use `effectiveLimit` as the denominator and show a subtle note if the configured setting exceeds the selected model's maximum.

### 2.2 What Ollama Returns After Each Reply

In the final streaming chunk (`done: true`) of `/api/chat`, Ollama returns exact token counts from the model's real tokenizer:

- **`prompt_eval_count`**: The **total** number of tokens in the entire input prompt (system instructions + tool schemas + all history + images + latest user message). Even when Ollama reuses its VRAM prefix KV cache for speed, `prompt_eval_count` still reflects the full prompt size.
- **`eval_count`**: The number of tokens the model generated in its reply (including any thinking tokens).

Therefore, right after an assistant reply finishes:

```text
Context currently occupied by this chat = prompt_eval_count + eval_count
```

*(Note: On the very next user turn, the new `prompt_eval_count` will equal roughly the previous `prompt_eval_count + eval_count` + the new user message, minus any thinking text that LocalMind does not resend in `messages[]`.)*

### 2.3 Silent Truncation (Why the Indicator Matters)

When the total prompt exceeds `num_ctx`, **Ollama does not return an HTTP error**. Instead, it silently truncates the input (logging `msg="truncating input prompt"` on the server) to fit inside `num_ctx`.

When silent truncation happens:
- Earlier messages — or even system instructions — quietly disappear from the model's view.
- The model appears to "forget" things you told it earlier in the chat.
- Prefix KV caching breaks, making responses noticeably slower because Ollama has to re-evaluate the shifted prompt.

Surfacing context usage *before* the user hits 100% directly prevents this confusing failure mode.

---

## 3. How LocalMind Currently Works

Good news: **LocalMind already has ~70% of the plumbing needed.**

### 3.1 What Already Exists in the Codebase

1. **Context window setting (`num_ctx`) is already wired end-to-end:**
   - Default value: `contextWindow: 32000` in `src/services/settings.service.ts:21`.
   - UI dropdown: `4k`, `8k`, `16k`, `32k`, `64k`, `128k`, `256k` in `src/components/localmind-settings/localmind-settings-model/localmind-settings-model.tsx:108-119`.
   - Sent on every chat call: `num_ctx: settingsState.contextWindow` in `src/services/chat.service.ts:289` → `src/services/ollama.service.ts:44` → `backend/llm_api.py:173`.
2. **Exact Ollama token metrics are already streamed, parsed, and saved to IndexedDB:**
   - `backend/llm_api.py:229-232` forwards `prompt_eval_count`, `eval_count`, `prompt_eval_duration`, `eval_duration`, `total_duration`, `done`, and `done_reason`.
   - `src/services/chat.service.ts:487-501` parses them into `inputTokens`, `outputTokens`, and `totalTokens = inputTokens + outputTokens`.
   - `src/services/chat.service.ts:316-326` persists `generationStats` onto every assistant `Message` in IndexedDB (`LocalMindDB`).
   - `src/components/localmind-message-stats/localmind-message-stats.tsx` already displays per-message `Input`, `Output`, and `Total` tokens on hover!
3. **Model metadata is already fetched at startup:**
   - `src/components/localmind-app/localmind-app.tsx:449-459` calls `ollamaService.getModelInfo(model.model)` (`POST /api/show`) for every installed model.
   - Right now, it only keeps `info?.capabilities` and discards `info?.modelinfo` (where `<arch>.context_length` lives!).

### 3.2 Hidden Context Consumers Unique to LocalMind

When designing the indicator, it is important to understand what LocalMind sends behind the scenes that the user does not see as chat bubbles:

| Source | Where in Code | Why It Matters |
| --- | --- | --- |
| **System instructions + memory rules** | `src/constants/prompts.ts` + `src/services/chat.service.ts:144-169` | Sent as a `system` message on every turn (~250–500 tokens + any user custom instructions). |
| **Tool JSON schemas** | `src/services/tools/index.ts` (`AVAILABLE_TOOLS`, up to 24 tools) | Sent on every turn when the model has the `tools` capability. **This alone can consume ~2,500–4,500 tokens on turn 1** — even in a brand-new chat! |
| **Tool result messages (`role: 'tool'`)** | `src/services/chat.service.ts` + `src/components/localmind-app/localmind-app.tsx:467` | Hidden from the visible chat feed (`if (message.role === 'tool') continue`), but **still stored in `state.activeMessages` and resent to Ollama on every later turn**. A single `fetch_web_page` call can add up to 12,000 characters (~3,000 tokens). |
| **Attached file text (`hiddenContext`)** | `src/components/localmind-app/localmind-app.tsx:66-74` + `src/services/chat.service.ts:223-225` | Extracted PDF/text file content is stored in `msg.hiddenContext` and prepended to the user message on every turn. |
| **Project sources (`<project_sources>`)** | `src/services/chat.service.ts:170-192` | Injected as a `system` message **only on the first assistant turn** of a project chat (`!state.activeMessages.some(m => m.role === 'assistant')`). On turn 2+, it is not re-injected. |
| **Multi-round tool workflows** | `src/services/chat.service.ts:199-396` (up to 5 rounds) | Each round calls Ollama with the growing history. The **last** assistant message in the workflow has the authoritative `generationStats.totalTokens` for the whole conversation up to that point. |
| **Thinking tokens** | `src/services/ollama.service.ts:25-31` | Included in `eval_count` for the turn that generated them, **not** sent back in `cleanedMessages` on the next turn (only `content`, `tool_calls`, `name`, `images` are sent). |

> **Subtle Codebase Detail on `totalTokens`:**
> Because `thinking` text is included in `eval_count` during generation, `prompt_eval_count + eval_count` on a thinking-enabled turn slightly overstates what will be sent on the *next* turn (by the length of the thinking block). That is actually a **safe conservative upper bound** (the model did use those tokens during that turn!), and the next turn's `prompt_eval_count` automatically self-corrects to the exact carried-over size.

---

## 4. What Happens in Every User Scenario

This table directly answers *"What happens to the context window when..."*:

| User Action | What Happens Under the Hood | What the Context Indicator Should Show |
| --- | --- | --- |
| **1. Create a New Chat** (`storeService.startNewChat()`) | `state.activeMessages` becomes `[]`. No history exists yet. When the user sends turn 1, LocalMind will send system instructions + tool schemas (if model supports tools) + user prompt. | **Baseline / Empty state**: `0%` (or a subtle baseline estimate like `~3.1k / 32k` inside the popover labeled *"System & tools overhead"*). Keep the main pill calm (`0%` or `Ready · 32k`). |
| **2. Start a Temporary Chat** (`storeService.startTempChat()`) | Same as a regular chat — completely independent context window — just never written to IndexedDB. Leaving or starting a new temp chat clears `state.activeMessages`. | Identical behavior to a normal chat; resets immediately when the temp chat is closed or restarted. |
| **3. Type a Message or Attach Files (Before Sending)** | Draft text and attached files are in `localmind-composer` state, not yet sent to Ollama. | Optional live preview: show current usage + a subtle `(+~X draft)` estimate in the popover (or a lighter stacked segment on the bar) so users know *before* hitting Send if a huge PDF will overflow the window. |
| **4. Streaming / Tool Calls in Progress** | `chat.service.ts` may run 1–5 Ollama rounds. Exact `prompt_eval_count` and `eval_count` arrive at the end of each round. | Update smoothly after each round finishes (no jarring flicker during streaming). Once the workflow completes, snap to the exact `totalTokens` from the last assistant message. |
| **5. Switch Between Saved Chats** (`storeService.switchConversation()`) | IndexedDB loads that conversation's `messages[]` into `state.activeMessages`. Ollama is stateless, so each chat's usage depends *only* on its own messages. | **Instantly updates** to the last assistant message's `generationStats.totalTokens` in the newly selected chat (divided by the active model's effective context limit). |
| **6. Switch Models Mid-Chat** (`handleModelSelectedEvent`) | History stays the same, but: (a) the new model may have a different native max context, (b) its tokenizer may differ slightly, and (c) it may or may not support `tools` / `vision`. | **Denominator updates immediately** to `min(settingsState.contextWindow, newModel.maxContextLength)`. Mark the used count as approximate (`~`) until the next reply returns exact counts from the new model. If used > new limit, immediately show the **Over Limit** warning! |
| **7. Change Context Length in Settings** | `settingsState.contextWindow` updates immediately in the Stencil store; Ollama will apply the new `num_ctx` on the next request. | **Denominator and percentage recalculate immediately** for the active chat. |
| **8. Edit a User Message or Retry a Reply** | `storeService.removeMessagesFrom()` deletes trailing messages, then re-runs the workflow. | Immediately rolls back to the previous remaining assistant message's `generationStats.totalTokens` (or baseline if turn 1), then updates when the new reply finishes. |
| **9. Open an Older Chat (Saved Before `generationStats` Existed)** | Messages exist in IndexedDB, but `generationStats` is `undefined`. | Fall back to a lightweight character-based estimate (`Math.ceil(totalChars / 4)` + baseline overhead), clearly marked with `~` and *"Estimated — exact count updates on next message"*. |
| **10. Project Chat with Project Sources** | On turn 1, `<project_sources>` JSON is injected as a system message. On turn 2+, `chat.service.ts` does not re-inject it. | Before turn 1 in a project view, include an estimate of `state.activeProjectSources` so the user sees if their project sources are very large relative to `contextWindow`. After turn 1, Ollama's `prompt_eval_count` reflects what was actually sent. |

---

## 5. UI/UX Design Recommendations

### 5.1 Core Design Principles

1. **Progressive Disclosure (Calm by Default, Rich on Demand)**
   - Never clutter the chat screen with a permanent wall of token math (`13,440 / 32,000 tokens · 42% · 18,560 left`).
   - Show a **single tiny, glanceable indicator** by default. Reveal the full breakdown and explanation only when the user clicks or hovers it.
2. **Human-Readable First**
   - Most users intuitively grasp a **circular fill ring + percentage** (`42%`) or `"13.4k / 32k"` far faster than raw 5-digit numbers.
   - Include a one-line plain-English explanation inside the popover (*"Context is the model's working memory for this chat."*) so non-technical users immediately understand what the meter means.
3. **Calm-to-Urgent Color Semantics**
   - Stay visually quiet when everything is fine; only attract attention when action is actually needed.

   | Fill Level | State | Color | Behavior |
   | --- | --- | --- | --- |
   | **0% – 59%** | Healthy | Muted neutral (`--sl-color-neutral-500` / subtle accent) | Quiet, blends with composer controls |
   | **60% – 84%** | Filling up | Warm amber (`#d97706`) | Gentle visual cue that the chat is getting long |
   | **85% – 99%** | Near limit | Deep orange / coral (`#ea580c`) | Suggests starting a new chat or raising limit in popover |
   | **100%+** | Full / Truncating | Red (`#dc2626`) | Clear warning: *"Context limit reached — older messages are being trimmed by Ollama"* + 1-click **New chat** action |

4. **Be Honest About Exact vs. Estimated**
   - Prefix estimated values with `~` (e.g., `~14.2k / 32k`) and add a tiny badge/caption (*"Exact from Ollama"* vs. *"Estimated"*).
   - Once Ollama responds, snap to the exact count without `~`.

### 5.2 Recommended Placement in LocalMind

Let's compare the two natural places in LocalMind's layout:

| Placement Option | Pros | Cons |
| --- | --- | --- |
| **A. Inside `localmind-composer` footer** (right next to the model dropdown in `.input-footer-right`, or next to Thinking Level in `.input-footer-left`) | - Sits directly beside the **Model selector** (changing models updates context right next to it).<br>- Sits directly beside the **textarea & file attachments**.<br>- Automatically works in **both** normal chats and `localmind-project-view` (`inline={true}`).<br>- Keeps the top `.chat-toolbar` uncluttered. | - Slightly tighter horizontal space in `.input-footer` (solved by using a compact 28px–58px ring+percent pill). |
| **B. Top-right `.chat-toolbar`** (next to the "Temporary chat" button in `localmind-app.tsx:524`) | - Lots of breathing room. | - Visually disconnected from the model selector and composer.<br>- Not rendered in `localmind-project-view`.<br>- Competes with the floating "Temporary chat" button. |

**Recommendation: Option A — Place a compact Context Pill inside `localmind-composer`'s `.input-footer-right`, immediately to the left of the model dropdown.**

*(When the chat is empty on the welcome screen, either hide the pill until messages/attachments exist, or show a very subtle muted ring `0%` so users can still click it to see their configured limit, e.g. `32k`.)*

### 5.3 Visual Design & Popover Mockup

#### Compact Trigger Pill (in `.input-footer-right`)

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Ask anything                                                            │
│                                                                         │
│ [📎] [🎓 Off ▾]               [◔ 42%]  [ gemma4:26b | 16.2 GB ▾ ] [🎤] [➤] │
└─────────────────────────────────────────────────────────────────────────┘
```

- **SVG circular ring** (16×16px, `stroke-dasharray` / `stroke-dashoffset` smoothly animated) + compact percentage (`42%`).
- Uses `role="button"`, `aria-label="Context window usage: 42 percent"`, and opens a Shoelace `<sl-dropdown placement="top-end" hoist>` on click (works cleanly for mouse, keyboard, and touch — avoiding the hover-only accessibility issue noted in `docs/analysis/ui-ux-improvements.md`).

#### Popover Card (on Click)

```text
┌──────────────────────────────────────────────┐
│ Context Window                        42%    │
│ █████████████░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░ │
│ 13.4k / 32k tokens          18.6k remaining  │
│                                              │
│ ──────────────────────────────────────────── │
│ Active model        gemma4:26b               │
│ Configured limit    32k  (Model max: 128k)   │
│ Source              Exact (last Ollama turn) │
│                                              │
│ ── Estimated breakdown ───────────────────── │
│ System & tools      ~3.1k                    │
│ Chat & files        ~10.3k                   │
│                                              │
│ Context is the model's working memory for    │
│ this chat. Switching chats resets to that    │
│ chat's own usage.                            │
└──────────────────────────────────────────────┘
```

#### Near-Limit / Full State (`>= 85%`)

When usage reaches **85%+**, the popover adds a concise action bar at the bottom:

```text
┌──────────────────────────────────────────────┐
│ ⚠ Approaching context limit (91%)            │
│ Older messages will soon be trimmed so new   │
│ messages can fit.                            │
│                                              │
│ [ + New chat ]        [ Adjust in Settings ] │
└──────────────────────────────────────────────┘
```

#### Configured Limit Exceeds Model Max (Edge Case)

If `settingsState.contextWindow` is `128k` but the selected model only supports `32k` natively:

```text
│ Configured limit    128k (capped at 32k by   │
│                     this model)              │
```

The progress ring and percentage automatically calculate against **`32k`** (the real effective limit), preventing false confidence.

---

## 6. Concrete Implementation Blueprint

### 6.1 Extract Each Model's Native Context Length (`POST /api/show`)

In `src/types/interfaces.ts`:
- Add `contextLength?: number;` to `OllamaModel`.

In `src/components/localmind-app/localmind-app.tsx` (`getInstalledModels()`, lines 449–460):
- `ollamaService.getModelInfo(model.model)` is **already called** for every installed model!
- Extract the native max context length from `info?.modelinfo` (or `info?.model_info` for defensive compatibility with Ollama SDK versions):

```ts
function extractModelContextLength(info: OllamaModelInfoResponse | null): number | undefined {
  const modelInfo = info?.modelinfo ?? (info as any)?.model_info;
  if (!modelInfo || typeof modelInfo !== 'object') return undefined;

  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith('.context_length') && typeof value === 'number' && value > 0) {
      return value;
    }
  }
  return undefined;
}
```

*(Bonus: Also check `info?.parameters` for `num_ctx <number>` if a custom Modelfile overrides it.)*

### 6.2 Create a Pure Calculation Utility (`src/utils/context-window.ts`)

Keep all context math in a pure, unit-testable helper so Stencil components stay clean:

```ts
export interface ContextUsageSummary {
  usedTokens: number;
  limitTokens: number;
  configuredLimit: number;
  modelMaxContext?: number;
  isCappedByModel: boolean;
  remainingTokens: number;
  percent: number;          // 0..100+ (uncapped for overflow detection)
  clampedPercent: number;   // 0..100 (for ring & progress bar)
  isEstimated: boolean;
  isTruncatedRisk: boolean; // usedTokens >= limitTokens
  severity: 'normal' | 'warning' | 'high' | 'danger';
  draftEstimateTokens: number;
  baselineEstimateTokens: number;
}
```

**How `usedTokens` is computed:**

1. **Find the last assistant message with `generationStats.totalTokens`** in `state.activeMessages`.
2. **Case A — Exact match (same model, no newer messages after it):**
   - `usedTokens = lastStats.totalTokens`
   - `isEstimated = false`
3. **Case B — Model switched mid-chat (or extra messages exist after the last stats):**
   - Start from `lastStats.totalTokens` (or `0` if none) + `estimateTokens(newerMessages)`.
   - `isEstimated = true`
4. **Case C — Brand-new empty chat (`messages.length === 0`):**
   - `usedTokens = 0` (show `0%` on the pill; show `baselineEstimateTokens` for system instructions + enabled tool schemas inside the popover so the user understands why turn 1 immediately jumps to ~3k tokens).
   - `isEstimated = true`
5. **Optional Draft Preview:**
   - Estimate `draftText` + attached text files with `Math.ceil(chars / 4)` (and ~256–1024 tokens per attached image for vision models) and display it in the popover as `+~X draft` without mutating the committed count.

### 6.3 Build a Dedicated Component (`localmind-context-indicator`)

Create `src/components/localmind-context-indicator/`:
- `localmind-context-indicator.tsx`
- `localmind-context-indicator.css`
- `localmind-context-indicator.spec.tsx`

Props:
- `messages: Message[]`
- `selectedModel?: OllamaModel`
- `contextWindow: number` (`settingsState.contextWindow`)
- `draftText?: string`
- `attachedFiles?: File[]`
- `projectSources?: ProjectSource[]`

Events:
- `newChatRequested`: emitted when the user clicks **New chat** inside the near-limit warning.
- `openModelSettingsRequested`: emitted when the user clicks **Adjust in Settings** (optional Phase 2).

Uses already-registered Shoelace components from `src/global/app.ts` (`sl-dropdown`, `sl-progress-bar`, `sl-icon`, `sl-button`, `sl-divider`, `sl-tooltip`) — **zero new dependencies required**.

### 6.4 Wire Into `localmind-composer` and `localmind-settings-model`

1. **`localmind-composer.tsx`**:
   - Render `<localmind-context-indicator>` inside `.input-footer-right` just before `<sl-select class="models-dropdown">`.
   - Hide it while `isRecordingOrTranscribing` is true (matching the model dropdown's behavior).
2. **`localmind-settings-model.tsx`** (nice UX polish):
   - In the **Context Length** setting description, display the selected default model's native max context length (e.g., *"Selected model supports up to 128k tokens. Higher values use more VRAM."*) so users understand the VRAM trade-off when changing the setting.

### 6.5 Optional Backend Enhancement (Phase 2)

Add a lightweight `GET /api/ps` proxy route in `backend/llm_api.py` wrapping `ollama.ps()`.
- **Why it's optional (not required for MVP):** Because LocalMind explicitly passes `options.num_ctx = settingsState.contextWindow`, `min(settingsState.contextWindow, modelNativeMax)` is already accurate in almost all cases.
- **When `/api/ps` helps:** It can confirm the *exact* VRAM-allocated `context` and GPU/CPU offload split (`size_vram` vs `size`) if Ollama clamped `num_ctx` due to low VRAM or a custom Modelfile, which can be shown as an extra detail row in the popover.

---

## Summary of Recommended Rollout

| Phase | Scope | Effort |
| --- | --- | --- |
| **Phase 1 (MVP)** | Extract `contextLength` from `/api/show` → create `src/utils/context-window.ts` → build `<localmind-context-indicator>` with circular ring + click popover → mount in `localmind-composer` next to the model dropdown. | Small, frontend-only, zero new dependencies |
| **Phase 2 (Polish)** | Live draft & attached-file token preview before sending; 1-click **"Start new chat"** / **"Open Model Settings"** actions at ≥ 85%; show native model max in Settings → Model; optional `GET /api/ps` verification. | Small–Medium |
